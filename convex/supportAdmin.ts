/**
 * Chamados de suporte — lado do SUPORTE (painel `/admin/suporte`). TODA função pública começa com
 * `requirePlatformAdmin` (guard de build sobre `supportAdmin*.ts`). O suporte não é membro da org
 * do cliente: mensagens dele são `authorType: "support"` com o nome do super-admin, sem `teamMembers`.
 * Escritas registram `logPlatformAdminAction` (sem PII nem texto) e, quando mudam o chamado para o
 * cliente, uma linha de `auditLogs` na org. Lado do cliente: `support.ts`.
 */
import { v } from "convex/values";
import { ConvexError } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { logPlatformAdminAction, requirePlatformAdmin } from "./lib/platformAdmin";
import {
  SUPPORT_COUNT_CAP,
  SUPPORT_ERRORS,
  SUPPORT_LIMITS,
  SUPPORT_PRIORITY_LABELS,
  bodyProblem,
  cleanBody,
  cleanSubject,
  previewOf,
  statusAfterSupportReply,
  supportAuthorTypeValidator,
  supportLastMessageByValidator,
  supportTicketCategoryValidator,
  supportTicketContextValidator,
  supportTicketPriorityValidator,
  supportTicketStatusValidator,
  type SupportStatus,
} from "./lib/supportTickets";
import {
  applyTicketStatusChange,
  assertMessageFiles,
  assertSupportPageSize,
  consumeSupportRate,
  currentAuthorMember,
  filesOf,
  notifyTicketAuthor,
  registerSupportAttachment,
  statusStamps,
  supportAuthorName,
  writeTicketAudit,
} from "./lib/supportOps";

// ── Validadores ─────────────────────────────────────────────────────────────

const supportFileValidator = v.object({
  fileId: v.id("files"),
  name: v.string(),
  mimeType: v.string(),
  size: v.number(),
  url: v.union(v.string(), v.null()),
});

const ticketSummaryFields = {
  _id: v.id("supportTickets"),
  number: v.number(),
  organizationId: v.id("organizations"),
  orgName: v.string(),
  subject: v.string(),
  category: supportTicketCategoryValidator,
  priority: supportTicketPriorityValidator,
  blockingWork: v.boolean(),
  status: supportTicketStatusValidator,
  lastMessageAt: v.number(),
  lastMessagePreview: v.string(),
  lastMessageBy: supportLastMessageByValidator,
  unreadBySupport: v.number(),
  unreadByCustomer: v.number(),
  messageCount: v.number(),
  firstResponseAt: v.union(v.number(), v.null()),
  resolvedAt: v.union(v.number(), v.null()),
  closedAt: v.union(v.number(), v.null()),
  createdAt: v.number(),
  updatedAt: v.number(),
  requesterName: v.string(),
  requesterEmail: v.union(v.string(), v.null()),
  planKey: v.union(v.string(), v.null()),
  planStatus: v.union(v.string(), v.null()),
};
const ticketSummaryValidator = v.object(ticketSummaryFields);

const adminMessageValidator = v.object({
  _id: v.id("supportTicketMessages"),
  authorType: supportAuthorTypeValidator,
  authorName: v.string(),
  body: v.string(),
  internal: v.boolean(),
  createdAt: v.number(),
  files: v.array(supportFileValidator),
});

const cannedReplyValidator = v.object({
  _id: v.id("supportCannedReplies"),
  title: v.string(),
  body: v.string(),
  updatedAt: v.number(),
});

type Caches = { orgs: Map<string, Doc<"organizations"> | null>; users: Map<string, Doc<"users"> | null>; members: Map<string, Doc<"teamMembers"> | null> };
const newCaches = (): Caches => ({ orgs: new Map(), users: new Map(), members: new Map() });

async function cached<T>(map: Map<string, T>, key: string, load: () => Promise<T>): Promise<T> {
  if (map.has(key)) return map.get(key) as T;
  const value = await load();
  map.set(key, value);
  return value;
}

async function toSummary(ctx: QueryCtx, t: Doc<"supportTickets">, c: Caches) {
  const org = await cached(c.orgs, t.organizationId, () => ctx.db.get(t.organizationId));
  const member = await cached(c.members, t.createdByMemberId, () => ctx.db.get(t.createdByMemberId));
  const user = await cached(c.users, t.createdByUserId, () => ctx.db.get(t.createdByUserId));
  return {
    _id: t._id,
    number: t.number,
    organizationId: t.organizationId,
    orgName: org?.name ?? t.context.orgName ?? "Organização removida",
    subject: t.subject,
    category: t.category,
    priority: t.priority,
    blockingWork: t.blockingWork,
    status: t.status,
    lastMessageAt: t.lastMessageAt,
    lastMessagePreview: t.lastMessagePreview,
    lastMessageBy: t.lastMessageBy,
    unreadBySupport: t.unreadBySupport,
    unreadByCustomer: t.unreadByCustomer,
    messageCount: t.messageCount,
    firstResponseAt: t.firstResponseAt ?? null,
    resolvedAt: t.resolvedAt ?? null,
    closedAt: t.closedAt ?? null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    requesterName: member?.name ?? user?.name ?? "Membro",
    requesterEmail: user?.email ?? member?.email ?? null,
    planKey: t.context.planKey ?? null,
    planStatus: t.context.planStatus ?? null,
  };
}

async function loadTicketOrThrow(ctx: QueryCtx, ticketId: Id<"supportTickets">): Promise<Doc<"supportTickets">> {
  const ticket = await ctx.db.get(ticketId);
  if (!ticket) throw new ConvexError(SUPPORT_ERRORS.notFound);
  return ticket;
}

// ── Leitura ─────────────────────────────────────────────────────────────────

/** Inbox de todas as orgs, mais recentes primeiro; `status` filtra pelo índice. */
export const listTickets = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(supportTicketStatusValidator),
  },
  returns: paginationResultValidator(ticketSummaryValidator),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    assertSupportPageSize(args.paginationOpts);
    const status = args.status;
    const result = status
      ? await ctx.db
          .query("supportTickets")
          .withIndex("by_status_and_last_message", (q) => q.eq("status", status))
          .order("desc")
          .paginate(args.paginationOpts)
      : await ctx.db.query("supportTickets").withIndex("by_last_message").order("desc").paginate(args.paginationOpts);
    const caches = newCaches();
    const page = [];
    for (const t of result.page) page.push(await toSummary(ctx, t, caches));
    return { ...result, page };
  },
});

/** Tudo do chamado: contexto, solicitante, mensagens (inclusive notas internas) e URLs dos anexos. */
export const getTicket = query({
  args: { ticketId: v.id("supportTickets") },
  returns: v.union(
    v.null(),
    v.object({
      ticket: v.object({ ...ticketSummaryFields, context: supportTicketContextValidator }),
      requester: v.object({
        memberId: v.id("teamMembers"),
        name: v.string(),
        email: v.union(v.string(), v.null()),
        role: v.union(v.string(), v.null()),
        removed: v.boolean(),
      }),
      messages: v.array(adminMessageValidator),
      truncated: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    const ticket = await ctx.db.get(args.ticketId);
    if (!ticket) return null;
    const caches = newCaches();
    const summary = await toSummary(ctx, ticket, caches);
    // Vínculo ATIVO do autor (reconvidado = outro `teamMembers`); sem vínculo = removido.
    const current = await currentAuthorMember(ctx, ticket);
    const member = current ?? caches.members.get(ticket.createdByMemberId) ?? null;
    const rows = await ctx.db
      .query("supportTicketMessages")
      .withIndex("by_ticket_and_created", (q) => q.eq("ticketId", ticket._id))
      .order("desc")
      .take(SUPPORT_LIMITS.detailMessages + 1);
    const truncated = rows.length > SUPPORT_LIMITS.detailMessages;
    const messages = [];
    for (const m of rows.slice(0, SUPPORT_LIMITS.detailMessages).reverse()) {
      messages.push({
        _id: m._id,
        authorType: m.authorType,
        authorName: m.authorName,
        body: m.body,
        internal: m.internal,
        createdAt: m.createdAt,
        files: await filesOf(ctx, ticket.organizationId, m.fileIds),
      });
    }
    return {
      ticket: { ...summary, context: ticket.context },
      requester: {
        memberId: member?._id ?? ticket.createdByMemberId,
        name: member?.name ?? summary.requesterName,
        email: summary.requesterEmail,
        role: member?.role ?? null,
        removed: !current,
      },
      messages,
      truncated,
    };
  },
});

/**
 * Contadores do inbox, por índice com teto (`SUPPORT_COUNT_CAP`; `capped` = há mais). `since`
 * (ms, mandado pelo cliente: a query não lê relógio) conta os chamados aguardando o suporte cuja
 * última mensagem é anterior a ele ("sem resposta há mais de X").
 */
export const inboxCounts = query({
  args: { since: v.optional(v.number()) },
  returns: v.object({
    open: v.number(),
    waitingCustomer: v.number(),
    unansweredSince: v.union(v.number(), v.null()),
    capped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    const count = async (status: SupportStatus, before?: number) => {
      const rows = await ctx.db
        .query("supportTickets")
        .withIndex("by_status_and_last_message", (q) =>
          before === undefined ? q.eq("status", status) : q.eq("status", status).lt("lastMessageAt", before),
        )
        .take(SUPPORT_COUNT_CAP + 1);
      return rows.length;
    };
    const since = args.since !== undefined && Number.isFinite(args.since) && args.since > 0 ? args.since : undefined;
    const open = await count("open");
    const waiting = await count("waiting_customer");
    const unanswered = since === undefined ? null : await count("open", since);
    const cap = (n: number) => Math.min(n, SUPPORT_COUNT_CAP);
    return {
      open: cap(open),
      waitingCustomer: cap(waiting),
      unansweredSince: unanswered === null ? null : cap(unanswered),
      capped: open > SUPPORT_COUNT_CAP || waiting > SUPPORT_COUNT_CAP || (unanswered ?? 0) > SUPPORT_COUNT_CAP,
    };
  },
});

// ── Escrita ─────────────────────────────────────────────────────────────────

/** URL de upload para anexo do suporte (o arquivo é registrado na org do chamado em `saveAttachment`). */
export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const admin = await requirePlatformAdmin(ctx);
    // Só confere a janela: quem consome é o `saveAttachment`.
    await consumeSupportRate(ctx, "upload", admin._id, Date.now(), { peek: true });
    return await ctx.storage.generateUploadUrl();
  },
});

export const saveAttachment = mutation({
  args: {
    ticketId: v.id("supportTickets"),
    storageId: v.string(),
    name: v.string(),
    mimeType: v.string(),
  },
  returns: v.object({ fileId: v.id("files"), name: v.string(), mimeType: v.string(), size: v.number() }),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const ticket = await loadTicketOrThrow(ctx, args.ticketId);
    const now = Date.now();
    await consumeSupportRate(ctx, "upload", admin._id, now);
    return await registerSupportAttachment(ctx, {
      organizationId: ticket.organizationId,
      storageId: args.storageId,
      name: args.name,
      mimeType: args.mimeType,
      supportUserId: admin._id,
      now,
    });
  },
});

/**
 * Resposta do suporte. Pública (padrão): status vai para `waiting_customer` sem linha de sistema,
 * carimba `firstResponseAt`, soma `unreadByCustomer` e avisa o autor (`support_reply`). Nota
 * interna (`internal: true`): só o suporte vê; não avisa, não mexe na prévia nem nos contadores.
 * `setStatus` explícito (pública ou nota) passa pelo núcleo único `applyTicketStatusChange`
 * (linha de sistema, audit, `resolved` avisa, `closed` resolve o aviso pendente).
 */
export const reply = mutation({
  args: {
    ticketId: v.id("supportTickets"),
    body: v.string(),
    internal: v.optional(v.boolean()),
    fileIds: v.optional(v.array(v.id("files"))),
    setStatus: v.optional(supportTicketStatusValidator),
  },
  returns: v.object({ messageId: v.id("supportTicketMessages"), status: supportTicketStatusValidator }),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const ticket = await loadTicketOrThrow(ctx, args.ticketId);
    const body = cleanBody(args.body);
    const problem = bodyProblem(body);
    if (problem) throw new ConvexError(problem);
    const internal = args.internal === true;
    const fileIds = await assertMessageFiles(ctx, {
      organizationId: ticket.organizationId,
      fileIds: args.fileIds,
      sender: { kind: "support" },
    });
    const now = Date.now();
    const messageId = await ctx.db.insert("supportTicketMessages", {
      ticketId: ticket._id,
      organizationId: ticket.organizationId,
      authorType: "support",
      authorUserId: admin._id,
      authorName: supportAuthorName(admin),
      body,
      internal,
      fileIds,
      createdAt: now,
    });
    const explicit = args.setStatus;
    if (internal) {
      await ctx.db.patch(ticket._id, { messageCount: ticket.messageCount + 1, updatedAt: now });
    } else {
      // Transição IMPLÍCITA da resposta pública (padrão `waiting_customer`): sem linha de sistema.
      const implicit = explicit === undefined ? statusAfterSupportReply(undefined) : ticket.status;
      const implicitPatch = implicit !== ticket.status ? statusStamps(implicit, now) : {};
      await ctx.db.patch(ticket._id, {
        ...implicitPatch,
        lastMessageAt: now,
        lastMessagePreview: previewOf(body),
        lastMessageBy: "support",
        unreadByCustomer: ticket.unreadByCustomer + 1,
        unreadBySupport: 0,
        messageCount: ticket.messageCount + 1,
        ...(ticket.firstResponseAt === undefined ? { firstResponseAt: now } : {}),
        updatedAt: now,
      });
      await writeTicketAudit(ctx, {
        ticket,
        action: "update",
        actor: { kind: "support" },
        description: `Suporte respondeu o chamado #${ticket.number}`,
        ...(implicit !== ticket.status ? { before: { status: ticket.status }, after: { status: implicit } } : {}),
        now,
      });
    }
    let current = (await ctx.db.get(ticket._id))!;
    const before = current.status;
    if (explicit !== undefined && explicit !== before) {
      current = await applyTicketStatusChange(ctx, { ticket: current, to: explicit, actor: { kind: "support" }, now });
    }
    const coreNotifiedResolved = explicit === "resolved" && before !== "resolved";
    if (!internal && !coreNotifiedResolved) {
      await notifyTicketAuthor(ctx, current, current.status === "resolved" ? "resolved" : "reply");
    }
    await logPlatformAdminAction(ctx, {
      actorUserId: admin._id,
      action: internal ? "support.internal_note" : "support.reply",
      targetType: "supportTicket",
      targetId: ticket._id,
      summary: `Chamado #${ticket.number}: ${internal ? "nota interna" : "resposta"}${current.status !== ticket.status ? ` (${ticket.status} -> ${current.status})` : ""}`,
      at: now,
    });
    return { messageId, status: current.status };
  },
});

/** Muda o status pelo núcleo único (linha de sistema, audit, `resolved` avisa, `closed` resolve o aviso). */
export const setStatus = mutation({
  args: { ticketId: v.id("supportTickets"), status: supportTicketStatusValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const ticket = await loadTicketOrThrow(ctx, args.ticketId);
    if (ticket.status === args.status) return null;
    const now = Date.now();
    await applyTicketStatusChange(ctx, { ticket, to: args.status, actor: { kind: "support" }, now });
    await logPlatformAdminAction(ctx, {
      actorUserId: admin._id,
      action: "support.set_status",
      targetType: "supportTicket",
      targetId: ticket._id,
      summary: `Chamado #${ticket.number}: ${ticket.status} -> ${args.status}`,
      at: now,
    });
    return null;
  },
});

/** Prioridade é do suporte (o cliente só marca "impedindo de trabalhar"). */
export const setPriority = mutation({
  args: { ticketId: v.id("supportTickets"), priority: supportTicketPriorityValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const ticket = await loadTicketOrThrow(ctx, args.ticketId);
    if (ticket.priority === args.priority) return null;
    const now = Date.now();
    await ctx.db.patch(ticket._id, { priority: args.priority, updatedAt: now });
    await logPlatformAdminAction(ctx, {
      actorUserId: admin._id,
      action: "support.set_priority",
      targetType: "supportTicket",
      targetId: ticket._id,
      summary: `Chamado #${ticket.number}: prioridade ${SUPPORT_PRIORITY_LABELS[ticket.priority]} -> ${SUPPORT_PRIORITY_LABELS[args.priority]}`,
      at: now,
    });
    return null;
  },
});

/** O suporte abriu o chamado: zera `unreadBySupport`. */
export const markRead = mutation({
  args: { ticketId: v.id("supportTickets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    const ticket = await loadTicketOrThrow(ctx, args.ticketId);
    if (ticket.unreadBySupport > 0) await ctx.db.patch(ticket._id, { unreadBySupport: 0 });
    return null;
  },
});

// ── Respostas prontas (tabela da plataforma, sem org) ───────────────────────

export const listCannedReplies = query({
  args: {},
  returns: v.array(cannedReplyValidator),
  handler: async (ctx) => {
    await requirePlatformAdmin(ctx);
    const rows = await ctx.db.query("supportCannedReplies").withIndex("by_title").take(SUPPORT_LIMITS.cannedMax);
    return rows.map((r) => ({ _id: r._id, title: r.title, body: r.body, updatedAt: r.updatedAt }));
  },
});

/** Cria (sem `cannedReplyId`) ou edita uma resposta pronta. */
export const saveCannedReply = mutation({
  args: {
    cannedReplyId: v.optional(v.id("supportCannedReplies")),
    title: v.string(),
    body: v.string(),
  },
  returns: v.id("supportCannedReplies"),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const title = cleanSubject(args.title);
    const body = cleanBody(args.body);
    if (!title) throw new ConvexError("Informe um título.");
    if (title.length > SUPPORT_LIMITS.cannedTitleMax) throw new ConvexError(`O título pode ter até ${SUPPORT_LIMITS.cannedTitleMax} caracteres.`);
    if (!body) throw new ConvexError("Escreva o texto da resposta.");
    if (body.length > SUPPORT_LIMITS.cannedBodyMax) throw new ConvexError(`O texto pode ter até ${SUPPORT_LIMITS.cannedBodyMax} caracteres.`);
    const now = Date.now();
    let id: Id<"supportCannedReplies">;
    if (args.cannedReplyId) {
      const existing = await ctx.db.get(args.cannedReplyId);
      if (!existing) throw new ConvexError("Resposta pronta não encontrada.");
      await ctx.db.patch(existing._id, { title, body, updatedByUserId: admin._id, updatedAt: now });
      id = existing._id;
    } else {
      const count = (await ctx.db.query("supportCannedReplies").take(SUPPORT_LIMITS.cannedMax)).length;
      if (count >= SUPPORT_LIMITS.cannedMax) throw new ConvexError(`Limite de ${SUPPORT_LIMITS.cannedMax} respostas prontas atingido.`);
      id = await ctx.db.insert("supportCannedReplies", { title, body, createdByUserId: admin._id, createdAt: now, updatedAt: now });
    }
    await logPlatformAdminAction(ctx, {
      actorUserId: admin._id,
      action: args.cannedReplyId ? "support.canned_update" : "support.canned_create",
      targetType: "supportCannedReply",
      targetId: id,
      summary: args.cannedReplyId ? "Resposta pronta editada" : "Resposta pronta criada",
      at: now,
    });
    return id;
  },
});

export const deleteCannedReply = mutation({
  args: { cannedReplyId: v.id("supportCannedReplies") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const existing = await ctx.db.get(args.cannedReplyId);
    if (!existing) return null;
    await ctx.db.delete(existing._id);
    await logPlatformAdminAction(ctx, {
      actorUserId: admin._id,
      action: "support.canned_delete",
      targetType: "supportCannedReply",
      targetId: existing._id,
      summary: "Resposta pronta excluída",
    });
    return null;
  },
});
