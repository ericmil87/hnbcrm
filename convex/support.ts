/**
 * Chamados de suporte — lado do CLIENTE (modal "Ajuda" do app). Qualquer membro ativo com conta de
 * e-mail abre chamado; o autor vê os seus, o admin da org (`settings: manage`) vê todos da org.
 * Nunca há gate de plano (suporte vale para teste, só leitura e legacy). Notas internas do suporte
 * nunca saem daqui: a leitura usa o índice com `internal: false`.
 * Lado do suporte: `supportAdmin.ts`. Decisões: `docs/architecture/support.md`.
 */
import { v } from "convex/values";
import { ConvexError } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { cronsDisabled } from "./lib/cronGuard";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAccountWithEmail, requireAuth } from "./lib/auth";
import { resolveEntitlements } from "./lib/entitlements";
import { bumpPlatformStat } from "./lib/platformStats";
import {
  SUPPORT_ERRORS,
  SUPPORT_LIMITS,
  bodyProblem,
  cleanBody,
  cleanSubject,
  initialPriority,
  previewOf,
  sanitizeClientContext,
  statusAfterCustomerReply,
  subjectProblem,
  supportAuthorTypeValidator,
  supportClientContextValidator,
  supportLastMessageByValidator,
  supportTicketCategoryValidator,
  supportTicketPriorityValidator,
  supportTicketStatusValidator,
} from "./lib/supportTickets";
import {
  alertOwnerAboutTicket,
  applyTicketStatusChange,
  assertMessageFiles,
  assertSupportPageSize,
  consumeSupportRate,
  filesOf,
  isOrgSupportAdmin,
  isTicketAuthor,
  loadVisibleTicket,
  nextTicketNumber,
  registerSupportAttachment,
  requireVisibleTicket,
  resolveTicketNotifications,
  statusStamps,
  sweepOrphanSupportAttachments,
  writeTicketAudit,
} from "./lib/supportOps";

// ── Validadores de retorno ──────────────────────────────────────────────────

const supportFileValidator = v.object({
  fileId: v.id("files"),
  name: v.string(),
  mimeType: v.string(),
  size: v.number(),
  url: v.union(v.string(), v.null()),
});

const customerTicketValidator = v.object({
  _id: v.id("supportTickets"),
  number: v.number(),
  subject: v.string(),
  category: supportTicketCategoryValidator,
  status: supportTicketStatusValidator,
  priority: supportTicketPriorityValidator,
  blockingWork: v.boolean(),
  lastMessageAt: v.number(),
  lastMessagePreview: v.string(),
  lastMessageBy: supportLastMessageByValidator,
  unreadByCustomer: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  resolvedAt: v.optional(v.number()),
  closedAt: v.optional(v.number()),
  isMine: v.boolean(),
  createdByName: v.string(),
});

const customerMessageValidator = v.object({
  _id: v.id("supportTicketMessages"),
  authorType: supportAuthorTypeValidator,
  authorName: v.string(),
  body: v.string(),
  createdAt: v.number(),
  isMine: v.boolean(),
  files: v.array(supportFileValidator),
});

function toCustomerTicket(
  t: Doc<"supportTickets">,
  member: Pick<Doc<"teamMembers">, "_id" | "userId">,
  createdByName: string,
) {
  return {
    _id: t._id,
    number: t.number,
    subject: t.subject,
    category: t.category,
    status: t.status,
    priority: t.priority,
    blockingWork: t.blockingWork,
    lastMessageAt: t.lastMessageAt,
    lastMessagePreview: t.lastMessagePreview,
    lastMessageBy: t.lastMessageBy,
    unreadByCustomer: t.unreadByCustomer,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    ...(t.resolvedAt !== undefined ? { resolvedAt: t.resolvedAt } : {}),
    ...(t.closedAt !== undefined ? { closedAt: t.closedAt } : {}),
    isMine: isTicketAuthor(member, t),
    createdByName,
  };
}

async function memberNames(ctx: QueryCtx, ids: Id<"teamMembers">[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const id of new Set(ids)) {
    const m = await ctx.db.get(id);
    out.set(id, m?.name ?? "Membro");
  }
  return out;
}

// ── Acesso e anexos ─────────────────────────────────────────────────────────

/** O que a tela pode mostrar: o admin da org (`settings: manage`) vê os chamados de todos. */
export const myAccess = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ canSeeOrgTickets: v.boolean() }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    return { canSeeOrgTickets: isOrgSupportAdmin(member) };
  },
});

/**
 * URL de upload para anexo de chamado. Só `requireAuth` (não exige `leads: edit_own`). Só CONFERE
 * a janela de anexos: quem consome é o `saveAttachment` (um blob subido por outra URL também passa
 * por ele, então o limite vale de qualquer jeito).
 */
export const generateUploadUrl = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const user = await requireAccountWithEmail(ctx, member.userId);
    await consumeSupportRate(ctx, "upload", user._id, Date.now(), { peek: true });
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Registra o arquivo enviado (imagem, PDF ou texto; até 10 MB) para usar em `createTicket`/
 * `replyToTicket`. Consome a janela de anexos. Não conta na cota de armazenamento da org; se não
 * for usado numa mensagem em 24 h, a faxina apaga.
 */
export const saveAttachment = mutation({
  args: {
    organizationId: v.id("organizations"),
    storageId: v.string(),
    name: v.string(),
    mimeType: v.string(),
  },
  returns: v.object({ fileId: v.id("files"), name: v.string(), mimeType: v.string(), size: v.number() }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const user = await requireAccountWithEmail(ctx, member.userId);
    const now = Date.now();
    await consumeSupportRate(ctx, "upload", user._id, now);
    return await registerSupportAttachment(ctx, {
      organizationId: args.organizationId,
      storageId: args.storageId,
      name: args.name,
      mimeType: args.mimeType,
      uploadedBy: member._id,
      now,
    });
  },
});

// ── Chamados ────────────────────────────────────────────────────────────────

export const createTicket = mutation({
  args: {
    organizationId: v.id("organizations"),
    subject: v.string(),
    body: v.string(),
    category: supportTicketCategoryValidator,
    /** "Isso está me impedindo de trabalhar" → prioridade alta. */
    blockingWork: v.optional(v.boolean()),
    fileIds: v.optional(v.array(v.id("files"))),
    context: v.optional(supportClientContextValidator),
  },
  returns: v.object({ ticketId: v.id("supportTickets"), number: v.number() }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const user = await requireAccountWithEmail(ctx, member.userId);
    const subject = cleanSubject(args.subject);
    const body = cleanBody(args.body);
    const problem = subjectProblem(subject) ?? bodyProblem(body);
    if (problem) throw new ConvexError(problem);
    const now = Date.now();
    await consumeSupportRate(ctx, "create", user._id, now);
    const fileIds = await assertMessageFiles(ctx, {
      organizationId: args.organizationId,
      fileIds: args.fileIds,
      sender: { kind: "customer", memberId: member._id },
    });

    const org = await ctx.db.get(args.organizationId);
    const ent = resolveEntitlements(org, now);
    const orgName = (org?.name ?? "").slice(0, 120);
    const number = await nextTicketNumber(ctx, now);
    const blockingWork = args.blockingWork === true;
    const ticketId = await ctx.db.insert("supportTickets", {
      organizationId: args.organizationId,
      createdByMemberId: member._id,
      createdByUserId: user._id,
      number,
      subject,
      category: args.category,
      priority: initialPriority(blockingWork),
      blockingWork,
      status: "open",
      context: {
        ...sanitizeClientContext(args.context),
        ...(orgName ? { orgName } : {}),
        ...(ent.plan ? { planKey: ent.plan } : {}),
        planStatus: ent.status,
        planGated: ent.gated,
      },
      lastMessageAt: now,
      lastMessagePreview: previewOf(body),
      lastMessageBy: "user",
      unreadByCustomer: 0,
      unreadBySupport: 1,
      messageCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("supportTicketMessages", {
      ticketId,
      organizationId: args.organizationId,
      authorType: "user",
      authorMemberId: member._id,
      authorUserId: user._id,
      authorName: member.name.slice(0, 60) || "Membro",
      body,
      internal: false,
      fileIds,
      createdAt: now,
    });
    const ticket = (await ctx.db.get(ticketId))!;
    await writeTicketAudit(ctx, {
      ticket,
      action: "create",
      actor: { kind: "member", member },
      description: `Abriu o chamado de suporte #${number}`,
      after: { status: "open", category: args.category, priority: ticket.priority },
      now,
    });
    await bumpPlatformStat(ctx, "ticketsOpened", 1, now);
    await alertOwnerAboutTicket(ctx, { ticket, orgName: orgName || "Organização", event: "created" });
    return { ticketId, number };
  },
});

/**
 * Lista paginada, mais recentes primeiro (página de 1 a 50). `scope: "org"` só para admin da org
 * (`settings: manage`); para os demais vale "mine" (sem erro, para a tela não quebrar). "Mine" é
 * pelo USUÁRIO na org: reconvidado depois de removido continua vendo os seus.
 */
export const listMyTickets = query({
  args: {
    organizationId: v.id("organizations"),
    paginationOpts: paginationOptsValidator,
    scope: v.optional(v.union(v.literal("mine"), v.literal("org"))),
  },
  returns: paginationResultValidator(customerTicketValidator),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    assertSupportPageSize(args.paginationOpts);
    const orgWide = args.scope === "org" && isOrgSupportAdmin(member);
    const userId = member.userId;
    if (!orgWide && !userId) return { page: [], isDone: true, continueCursor: "" };
    const result = orgWide
      ? await ctx.db
          .query("supportTickets")
          .withIndex("by_organization_and_last_message", (q) => q.eq("organizationId", args.organizationId))
          .order("desc")
          .paginate(args.paginationOpts)
      : await ctx.db
          .query("supportTickets")
          .withIndex("by_organization_and_created_by_user_and_last_message", (q) =>
            q.eq("organizationId", args.organizationId).eq("createdByUserId", userId!),
          )
          .order("desc")
          .paginate(args.paginationOpts);
    const names = await memberNames(ctx, result.page.map((t) => t.createdByMemberId));
    return {
      ...result,
      page: result.page.map((t) => toCustomerTicket(t, member, names.get(t.createdByMemberId) ?? "Membro")),
    };
  },
});

/** Detalhe + as últimas 200 mensagens PÚBLICAS (ordem cronológica). `null` para quem não vê o chamado. */
export const getTicket = query({
  // `organizationId` (opcional, compatível com cliente antigo): a org selecionada na tela. Chamado
  // de OUTRA org do mesmo usuário vira "não encontrado" — senão os anexos da resposta seriam
  // registrados na org errada.
  args: { ticketId: v.id("supportTickets"), organizationId: v.optional(v.id("organizations")) },
  returns: v.union(
    v.null(),
    v.object({
      ticket: customerTicketValidator,
      messages: v.array(customerMessageValidator),
      /** Há mensagens mais antigas que não vieram (acima de 200). */
      truncated: v.boolean(),
      canReply: v.boolean(),
      canClose: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const found = await loadVisibleTicket(ctx, args.ticketId);
    if (!found) return null;
    const { ticket, member } = found;
    if (args.organizationId !== undefined && ticket.organizationId !== args.organizationId) return null;
    // Índice com `internal: false`: nota interna do suporte nunca é lida aqui.
    const rows = await ctx.db
      .query("supportTicketMessages")
      .withIndex("by_ticket_and_internal_and_created", (q) => q.eq("ticketId", ticket._id).eq("internal", false))
      .order("desc")
      .take(SUPPORT_LIMITS.detailMessages + 1);
    const truncated = rows.length > SUPPORT_LIMITS.detailMessages;
    const visible = rows.slice(0, SUPPORT_LIMITS.detailMessages).reverse();
    const messages = [];
    for (const m of visible) {
      messages.push({
        _id: m._id,
        authorType: m.authorType,
        authorName: m.authorName,
        body: m.body,
        createdAt: m.createdAt,
        isMine: m.authorType === "user" && (m.authorMemberId === member._id || (!!member.userId && m.authorUserId === member.userId)),
        files: await filesOf(ctx, ticket.organizationId, m.fileIds),
      });
    }
    const author = await ctx.db.get(ticket.createdByMemberId);
    return {
      ticket: toCustomerTicket(ticket, member, author?.name ?? "Membro"),
      messages,
      truncated,
      canReply: ticket.status !== "closed",
      canClose: ticket.status !== "closed",
    };
  },
});

/** Resposta do cliente. Reabre `waiting_customer`/`resolved` → `open`; chamado encerrado recusa. */
export const replyToTicket = mutation({
  args: {
    ticketId: v.id("supportTickets"),
    body: v.string(),
    fileIds: v.optional(v.array(v.id("files"))),
  },
  returns: v.object({ messageId: v.id("supportTicketMessages"), status: supportTicketStatusValidator }),
  handler: async (ctx, args) => {
    const { ticket, member } = await requireVisibleTicket(ctx, args.ticketId);
    const user = await requireAccountWithEmail(ctx, member.userId);
    const body = cleanBody(args.body);
    const problem = bodyProblem(body);
    if (problem) throw new ConvexError(problem);
    const next = statusAfterCustomerReply(ticket.status);
    if (!next) throw new ConvexError(SUPPORT_ERRORS.closed);
    const now = Date.now();
    await consumeSupportRate(ctx, "reply", user._id, now);
    const fileIds = await assertMessageFiles(ctx, {
      organizationId: ticket.organizationId,
      fileIds: args.fileIds,
      sender: { kind: "customer", memberId: member._id },
    });
    const messageId = await ctx.db.insert("supportTicketMessages", {
      ticketId: ticket._id,
      organizationId: ticket.organizationId,
      authorType: "user",
      authorMemberId: member._id,
      authorUserId: user._id,
      authorName: member.name.slice(0, 60) || "Membro",
      body,
      internal: false,
      fileIds,
      createdAt: now,
    });
    await ctx.db.patch(ticket._id, {
      ...statusStamps(next, now),
      lastMessageAt: now,
      lastMessagePreview: previewOf(body),
      lastMessageBy: "user",
      unreadBySupport: ticket.unreadBySupport + 1,
      messageCount: ticket.messageCount + 1,
      updatedAt: now,
    });
    if (next !== ticket.status) {
      await writeTicketAudit(ctx, {
        ticket,
        action: "update",
        actor: { kind: "member", member },
        description: `Reabriu o chamado de suporte #${ticket.number}`,
        before: { status: ticket.status },
        after: { status: next },
        now,
      });
    }
    const org = await ctx.db.get(ticket.organizationId);
    await alertOwnerAboutTicket(ctx, { ticket, orgName: org?.name ?? "Organização", event: "customer_reply" });
    return { messageId, status: next };
  },
});

/** O autor leu: zera `unreadByCustomer` e marca como lido o aviso `support_reply` do chamado. */
export const markTicketRead = mutation({
  args: { ticketId: v.id("supportTickets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { ticket, member } = await requireVisibleTicket(ctx, args.ticketId);
    if (!isTicketAuthor(member, ticket)) return null;
    if (ticket.unreadByCustomer > 0) await ctx.db.patch(ticket._id, { unreadByCustomer: 0 });
    // O aviso foi para o vínculo ATIVO do autor, que é quem está lendo.
    await resolveTicketNotifications(ctx, ticket, member._id, "support_ticket_read");
    return null;
  },
});

/** O cliente confirma que está resolvido / desiste: `closed` (idempotente). */
export const closeTicket = mutation({
  args: { ticketId: v.id("supportTickets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { ticket, member } = await requireVisibleTicket(ctx, args.ticketId);
    if (ticket.status === "closed") return null;
    await applyTicketStatusChange(ctx, { ticket, to: "closed", actor: { kind: "member", member }, now: Date.now() });
    return null;
  },
});

/** Badge: chamados do próprio membro com resposta do suporte não lida (range de índice, teto 100). */
export const unreadCount = query({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const userId = member.userId;
    if (!userId) return 0;
    const rows = await ctx.db
      .query("supportTickets")
      .withIndex("by_organization_and_created_by_user_and_unread", (q) =>
        q.eq("organizationId", args.organizationId).eq("createdByUserId", userId).gt("unreadByCustomer", 0),
      )
      .take(100);
    return rows.length;
  },
});

/**
 * Faxina dos anexos de suporte salvos e nunca usados em mensagem (> 24 h). Cron de hora em hora,
 * lote limitado; com mais pendentes vencidos, reagenda-se. `dryRun` padrão true (ops).
 */
export const internalSweepOrphanAttachments = internalMutation({
  args: { dryRun: v.optional(v.boolean()) },
  returns: v.object({ examined: v.number(), deleted: v.number(), more: v.boolean(), dryRun: v.boolean() }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && cronsDisabled()) return { examined: 0, deleted: 0, more: false, dryRun };
    const res = await sweepOrphanSupportAttachments(ctx, Date.now(), dryRun);
    if (!dryRun && res.more) {
      await ctx.scheduler.runAfter(0, internal.support.internalSweepOrphanAttachments, { dryRun: false });
    }
    return { ...res, dryRun };
  },
});
