/**
 * Chamados de suporte — núcleo com `ctx` compartilhado por `support.ts` (lado do cliente) e
 * `supportAdmin.ts` (lado do suporte): visibilidade dentro da org, rate limit, anexos, numeração,
 * auditoria, aviso ao autor e alerta ao dono. Regras puras em `lib/supportTickets.ts`.
 */
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getActiveMembership } from "./auth";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";
import { evaluateFixedWindow } from "./onboardingBudget";
import { validateFileUpload } from "./fileValidation";
import { deleteFileRow, insertFileRow } from "./storageUsage";
import { deleteBlobIfUnreferenced } from "./fileRefs";
import { createNotification } from "./notify";
import { resolveEntityNotifications } from "./notificationResolve";
import { notificationCopy } from "./notificationCopy";
import { platformAlert, type PlatformAlertInput } from "./platformAlert";
import { appUrl } from "./appUrl";
import {
  SUPPORT_ATTACHMENT_MAX_BYTES,
  SUPPORT_ATTACHMENT_MIME_TYPES,
  SUPPORT_ALERT_KINDS,
  SUPPORT_ALERT_THROTTLE_MS,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_ERRORS,
  SUPPORT_LIMITS,
  SUPPORT_ORPHAN_ATTACHMENT_MS,
  SUPPORT_ORPHAN_SWEEP_BATCH,
  SUPPORT_PAGE_MAX,
  SUPPORT_RATE_LIMITS,
  SUPPORT_STATUS_LABELS,
  statusChangeText,
  supportRateKey,
  supportRateMessage,
  supportReplyCoalesceKey,
  type SupportAlertEvent,
  type SupportRateKind,
  type SupportStatus,
} from "./supportTickets";

type ReadCtx = QueryCtx | MutationCtx;

export const SUPPORT_DISPLAY_NAME = "Suporte HNBCRM";

// ── Visibilidade dentro da org ──────────────────────────────────────────────

/** Admin da org para o suporte: `settings: manage` (vê todos os chamados da org). */
export function isOrgSupportAdmin(member: Pick<Doc<"teamMembers">, "role" | "permissions">): boolean {
  const perms = resolvePermissions(member.role as Role, (member.permissions ?? undefined) as Permissions | undefined);
  return hasPermission(perms, "settings", "manage");
}

/** É o autor? Pelo membro ou pelo usuário (reconvidado depois de removido continua dono). */
export function isTicketAuthor(
  member: Pick<Doc<"teamMembers">, "_id" | "userId">,
  ticket: Pick<Doc<"supportTickets">, "createdByMemberId" | "createdByUserId">,
): boolean {
  return ticket.createdByMemberId === member._id || (!!member.userId && ticket.createdByUserId === member.userId);
}

export function canSeeTicket(
  member: Pick<Doc<"teamMembers">, "_id" | "userId" | "organizationId" | "role" | "permissions">,
  ticket: Doc<"supportTickets">,
): boolean {
  if (ticket.organizationId !== member.organizationId) return false;
  return isTicketAuthor(member, ticket) || isOrgSupportAdmin(member);
}

/**
 * Para QUERIES de detalhe: chamado + membro, ou null para quem não pode ver (anônimo, outra org,
 * removido, membro comum que não é o autor). Nunca lança.
 */
export async function loadVisibleTicket(
  ctx: ReadCtx,
  ticketId: Id<"supportTickets">,
): Promise<{ ticket: Doc<"supportTickets">; member: Doc<"teamMembers"> } | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const ticket = await ctx.db.get(ticketId);
  if (!ticket) return null;
  const member = await getActiveMembership(ctx, ticket.organizationId, userId);
  if (!member || !canSeeTicket(member, ticket)) return null;
  return { ticket, member };
}

/** Para MUTATIONS: mesmo corte, mas lança (anônimo = "Not authenticated"; demais = "não encontrado"). */
export async function requireVisibleTicket(
  ctx: MutationCtx,
  ticketId: Id<"supportTickets">,
): Promise<{ ticket: Doc<"supportTickets">; member: Doc<"teamMembers"> }> {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new Error("Not authenticated");
  const found = await loadVisibleTicket(ctx, ticketId);
  if (!found) throw new ConvexError(SUPPORT_ERRORS.notFound);
  return found;
}

/** Teto da página nas listas de chamados (como `assertPageSize` do painel da plataforma). */
export function assertSupportPageSize(opts: { numItems: number }): void {
  if (!Number.isInteger(opts.numItems) || opts.numItems < 1 || opts.numItems > SUPPORT_PAGE_MAX) {
    throw new ConvexError(`Tamanho de página inválido (1 a ${SUPPORT_PAGE_MAX}).`);
  }
}

// ── Rate limit (mesma tabela/janela fixa do onboarding e do teste de voz) ────

/**
 * Consome uma unidade das janelas de `kind` (recusa = ConvexError PT-BR, nada consumido).
 * `peek: true` só confere (sem consumir): usado ao gerar URL de upload, porque quem conta o anexo
 * é o `saveAttachment` (um blob subido por outra URL também passa por ele).
 */
export async function consumeSupportRate(
  ctx: MutationCtx,
  kind: SupportRateKind,
  userId: Id<"users">,
  now: number,
  opts: { peek?: boolean } = {},
): Promise<void> {
  const plan: Array<{ key: string; doc: Doc<"onboardingRateLimits"> | null; next: { windowStart: number; count: number } }> = [];
  for (const spec of SUPPORT_RATE_LIMITS[kind]) {
    const key = supportRateKey(kind, userId, spec.name);
    const doc = await ctx.db
      .query("onboardingRateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const res = evaluateFixedWindow(doc ? { windowStart: doc.windowStart, count: doc.count } : null, now, spec);
    if (!res.allowed) throw new ConvexError(supportRateMessage(kind, res.retryAfterMs));
    plan.push({ key, doc, next: res.next });
  }
  if (opts.peek) return;
  // Duas fases: recusa não consome nada.
  for (const p of plan) {
    if (p.doc) await ctx.db.patch(p.doc._id, p.next);
    else await ctx.db.insert("onboardingRateLimits", { key: p.key, ...p.next });
  }
}

// ── Anexos ──────────────────────────────────────────────────────────────────

function baseMime(mimeType: string): string {
  return (mimeType.split(";")[0] ?? "").trim().toLowerCase();
}

/** Valida tipo (subconjunto do suporte) e tamanho (`lib/fileValidation.ts`); lança ConvexError PT-BR. */
export function assertSupportAttachment(args: { mimeType: string; size: number; name: string }): void {
  if (!SUPPORT_ATTACHMENT_MIME_TYPES.includes(baseMime(args.mimeType))) throw new ConvexError(SUPPORT_ERRORS.fileType);
  try {
    validateFileUpload({ mimeType: baseMime(args.mimeType), size: Math.min(args.size, Number.MAX_SAFE_INTEGER), name: args.name });
  } catch (e) {
    throw new ConvexError(e instanceof Error ? e.message : SUPPORT_ERRORS.invalidFile);
  }
  if (args.size > SUPPORT_ATTACHMENT_MAX_BYTES) {
    throw new ConvexError("Arquivo muito grande para o suporte. O limite é de 10 MB.");
  }
}

/**
 * Registra um upload recém-feito como `files` (`fileType: "support_attachment"`). O tamanho vem do
 * `_storage` (não do cliente); blob que já tem linha em `files` é recusado (ninguém "adota" o
 * arquivo de outra pessoa/org pelo `storageId`).
 */
export async function registerSupportAttachment(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    storageId: string;
    name: string;
    mimeType: string;
    uploadedBy?: Id<"teamMembers">;
    supportUserId?: Id<"users">;
    now: number;
  },
): Promise<{ fileId: Id<"files">; name: string; mimeType: string; size: number }> {
  const storageId = ctx.db.system.normalizeId("_storage", args.storageId);
  const meta = storageId ? await ctx.db.system.get(storageId) : null;
  if (!storageId || !meta) throw new ConvexError(SUPPORT_ERRORS.invalidFile);
  const reused = await ctx.db
    .query("files")
    .withIndex("by_storage_id", (q) => q.eq("storageId", args.storageId))
    .first();
  if (reused) throw new ConvexError(SUPPORT_ERRORS.invalidFile);
  const name = args.name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200) || "anexo";
  const mimeType = baseMime(args.mimeType);
  assertSupportAttachment({ mimeType, size: meta.size, name });
  const fileId = await insertFileRow(ctx, {
    organizationId: args.organizationId,
    storageId: args.storageId,
    name,
    mimeType,
    size: meta.size,
    fileType: "support_attachment",
    ...(args.uploadedBy ? { uploadedBy: args.uploadedBy } : {}),
    metadata: args.supportUserId ? { kind: "support", bySupport: true } : { kind: "support" },
    createdAt: args.now,
  });
  // Pendente até uma mensagem usar; a faxina apaga os que passam de 24 h sem uso.
  await ctx.db.insert("supportPendingAttachments", { fileId, organizationId: args.organizationId, createdAt: args.now });
  return { fileId, name, mimeType, size: meta.size };
}

/**
 * Anexos de uma mensagem: sem repetição, ≤ 5, da MESMA org do chamado, `support_attachment`, e
 * de quem envia (cliente: `uploadedBy` = ele; suporte: subido pelo suporte). Chamar na mutation
 * que insere a mensagem: tira os arquivos da fila de pendentes (a faxina não os apaga mais).
 */
export async function assertMessageFiles(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    fileIds: Id<"files">[] | undefined;
    sender: { kind: "customer"; memberId: Id<"teamMembers"> } | { kind: "support" };
  },
): Promise<Id<"files">[]> {
  const ids = [...new Set(args.fileIds ?? [])];
  if (ids.length > SUPPORT_LIMITS.filesPerMessage) throw new ConvexError(SUPPORT_ERRORS.tooManyFiles);
  for (const id of ids) {
    const f = await ctx.db.get(id);
    const ownerOk =
      !!f &&
      (args.sender.kind === "customer"
        ? f.uploadedBy === args.sender.memberId
        : f.uploadedBy === undefined && f.metadata?.bySupport === true);
    if (!f || f.organizationId !== args.organizationId || f.fileType !== "support_attachment" || !ownerOk) {
      throw new ConvexError(SUPPORT_ERRORS.invalidFile);
    }
  }
  for (const id of ids) {
    const pending = await ctx.db
      .query("supportPendingAttachments")
      .withIndex("by_file", (q) => q.eq("fileId", id))
      .unique();
    if (pending) await ctx.db.delete(pending._id);
  }
  return ids;
}

/**
 * Faxina dos anexos salvos e nunca usados (> 24 h na fila de pendentes), em lote limitado. Blob só
 * sai pela porta `lib/fileRefs.ts`; a linha de `files` por `deleteFileRow` (que não mexe na cota:
 * anexo de suporte não conta). Devolve quantos examinou/apagou e se ainda há mais.
 */
export async function sweepOrphanSupportAttachments(
  ctx: MutationCtx,
  now: number,
  dryRun: boolean,
): Promise<{ examined: number; deleted: number; more: boolean }> {
  const cutoff = now - SUPPORT_ORPHAN_ATTACHMENT_MS;
  const rows = await ctx.db
    .query("supportPendingAttachments")
    .withIndex("by_created", (q) => q.lt("createdAt", cutoff))
    .take(SUPPORT_ORPHAN_SWEEP_BATCH);
  let deleted = 0;
  for (const row of rows) {
    const file = await ctx.db.get(row.fileId);
    // Só apaga anexo de suporte ainda sem mensagem (a fila é a prova; o tipo é a trava extra).
    const orphan = !!file && file.fileType === "support_attachment";
    if (!dryRun) {
      if (orphan) {
        await deleteBlobIfUnreferenced(ctx, file);
        await deleteFileRow(ctx, file);
      }
      await ctx.db.delete(row._id);
    }
    if (orphan) deleted++;
  }
  return { examined: rows.length, deleted, more: rows.length === SUPPORT_ORPHAN_SWEEP_BATCH };
}

export type SupportFileView = { fileId: Id<"files">; name: string; mimeType: string; size: number; url: string | null };

/** Arquivos das mensagens com URL assinada (só arquivos da org do chamado e do tipo do suporte). */
export async function filesOf(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  fileIds: Id<"files">[],
): Promise<SupportFileView[]> {
  const out: SupportFileView[] = [];
  for (const id of fileIds.slice(0, SUPPORT_LIMITS.filesPerMessage)) {
    const f = await ctx.db.get(id);
    if (!f || f.organizationId !== organizationId || f.fileType !== "support_attachment") continue;
    out.push({ fileId: f._id, name: f.name, mimeType: f.mimeType, size: f.size, url: await ctx.storage.getUrl(f.storageId) });
  }
  return out;
}

// ── Numeração ───────────────────────────────────────────────────────────────

const TICKET_NUMBER_COUNTER = "ticketNumber";

/**
 * Próximo número pelo doc dedicado `supportCounters` ("ticketNumber"), na MESMA mutation que
 * insere: só aberturas simultâneas disputam o OCC (patch em chamado não conflita, como conflitava
 * ler o chamado mais novo). Sem contador ainda (1ª abertura, ou deployment com chamados de antes
 * do contador): inicializa uma vez pelo maior `number` do índice `by_number`.
 */
export async function nextTicketNumber(ctx: MutationCtx, now: number): Promise<number> {
  const counter = await ctx.db
    .query("supportCounters")
    .withIndex("by_name", (q) => q.eq("name", TICKET_NUMBER_COUNTER))
    .unique();
  if (counter) {
    const value = counter.value + 1;
    await ctx.db.patch(counter._id, { value, updatedAt: now });
    return value;
  }
  const last = await ctx.db.query("supportTickets").withIndex("by_number").order("desc").first();
  const value = (last?.number ?? 0) + 1;
  await ctx.db.insert("supportCounters", { name: TICKET_NUMBER_COUNTER, value, updatedAt: now });
  return value;
}

// ── Autor atual ─────────────────────────────────────────────────────────────

/**
 * Membro ATIVO do autor na org do chamado, pelo usuário (`createdByUserId`): reconvidado depois de
 * removido ganha outro `teamMembers` e é esse que recebe o aviso. Sem vínculo ativo = null (pula).
 */
export async function currentAuthorMember(
  ctx: ReadCtx,
  ticket: Pick<Doc<"supportTickets">, "organizationId" | "createdByUserId">,
): Promise<Doc<"teamMembers"> | null> {
  return await getActiveMembership(ctx, ticket.organizationId, ticket.createdByUserId);
}

/** Marca como resolvido o aviso `support_reply` do chamado para um membro (porta única). */
export async function resolveTicketNotifications(
  ctx: MutationCtx,
  ticket: Pick<Doc<"supportTickets">, "_id" | "organizationId">,
  memberId: Id<"teamMembers"> | null | undefined,
  reason: string,
): Promise<void> {
  if (!memberId) return;
  await resolveEntityNotifications(ctx, {
    organizationId: ticket.organizationId,
    target: { coalesceKey: supportReplyCoalesceKey(ticket._id) },
    memberId,
    reason,
  });
}

// ── Efeitos ─────────────────────────────────────────────────────────────────

/** Uma linha de `auditLogs` por transição (sem texto da mensagem nem do assunto). */
export async function writeTicketAudit(
  ctx: MutationCtx,
  args: {
    ticket: Pick<Doc<"supportTickets">, "_id" | "organizationId" | "number" | "category">;
    action: "create" | "update";
    actor: { kind: "member"; member: Pick<Doc<"teamMembers">, "_id"> } | { kind: "support" };
    description: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    now: number;
  },
): Promise<void> {
  await ctx.db.insert("auditLogs", {
    organizationId: args.ticket.organizationId,
    entityType: "supportTicket",
    entityId: args.ticket._id,
    action: args.action,
    ...(args.actor.kind === "member" ? { actorId: args.actor.member._id } : {}),
    actorType: args.actor.kind === "member" ? "human" : "system",
    ...(args.before || args.after ? { changes: { ...(args.before ? { before: args.before } : {}), ...(args.after ? { after: args.after } : {}) } } : {}),
    metadata: {
      ticketNumber: args.ticket.number,
      category: args.ticket.category,
      ...(args.actor.kind === "support" ? { by: "platform_support" } : {}),
    },
    description: args.description,
    severity: "low",
    createdAt: args.now,
  });
}

/**
 * Aviso ao AUTOR (sino + push + e-mail de reserva em 10 min se não lido). Agrupado por chamado:
 * várias respostas antes da leitura viram um aviso só ("(3 mensagens)"), e só a primeira toca.
 */
export async function notifyTicketAuthor(
  ctx: MutationCtx,
  ticket: Doc<"supportTickets">,
  kind: "reply" | "resolved",
): Promise<Id<"notifications"> | null> {
  const author = await currentAuthorMember(ctx, ticket);
  if (!author) return null;
  const org = await ctx.db.get(ticket.organizationId);
  const copyArgs = { type: "support_reply" as const, ticketNumber: ticket.number, subject: ticket.subject, kind };
  return await createNotification(ctx, {
    organizationId: ticket.organizationId,
    memberId: author._id,
    type: "support_reply",
    copyFor: (locale) => notificationCopy(copyArgs, { locale }),
    data: { ticketId: ticket._id, ticketNumber: ticket.number },
    coalesce: {
      key: supportReplyCoalesceKey(ticket._id),
      render: (count, locale) => notificationCopy({ ...copyArgs, count }, { locale }),
    },
    email: {
      eventType: "supportReply",
      templateData: {
        ticketNumber: ticket.number,
        ticketId: ticket._id,
        subject: ticket.subject,
        orgName: org?.name,
        kind,
      },
    },
    org,
  });
}

/**
 * Alerta ao DONO pela porta `platformAlert`, com DOIS kinds globais (`support_new_ticket`,
 * `support_customer_reply`) e janela de 15 min: no máximo 1 e-mail de cada por janela, não importa
 * quantas contas abrem chamados. O primeiro da janela cita org, número, categoria e o link do
 * chamado; os seguintes viram "Mais N ... desde o último aviso" (contagem de suprimidos da porta)
 * no próximo e-mail. Nunca assunto, corpo, nome ou e-mail do cliente.
 */
export async function alertOwnerAboutTicket(
  ctx: MutationCtx,
  args: { ticket: Doc<"supportTickets">; orgName: string; event: SupportAlertEvent },
): Promise<void> {
  await platformAlert(ctx, supportAlertInput(args.ticket, args.orgName, args.event));
}

/** Entrada da porta `platformAlert` (pura, testada). */
export function supportAlertInput(
  ticket: Pick<Doc<"supportTickets">, "_id" | "number" | "category" | "blockingWork">,
  orgName: string,
  event: SupportAlertEvent,
): PlatformAlertInput {
  const ref = `#${ticket.number}`;
  const category = SUPPORT_CATEGORY_LABELS[ticket.category];
  const org = orgName.replace(/[\r\n]+/g, " ").trim().slice(0, 80) || "Organização";
  const inbox = `${appUrl()}/admin/suporte`;
  return {
    kind: SUPPORT_ALERT_KINDS[event],
    severity: event === "created" && ticket.blockingWork ? "critical" : "warning",
    title: event === "created" ? `Suporte: novo chamado ${ref} (${org})` : `Suporte: resposta de cliente no chamado ${ref} (${org})`,
    detail:
      event === "created"
        ? `${org} abriu o chamado ${ref} (${category})${ticket.blockingWork ? ", marcado como impedindo o trabalho" : ""}.`
        : `${org} respondeu no chamado ${ref} (${category}).`,
    howToFix: `Fila completa do suporte: ${inbox}`,
    link: { href: `${inbox}/${ticket._id}`, label: `Abrir o chamado ${ref}` },
    repeatLabel: event === "created" ? "chamado(s) novo(s)" : "resposta(s) de clientes",
    throttleMs: SUPPORT_ALERT_THROTTLE_MS,
  };
}

/** Nome exibido do suporte numa mensagem: nome do super-admin, senão "Suporte HNBCRM". */
export function supportAuthorName(user: Pick<Doc<"users">, "name">): string {
  const name = (user.name ?? "").replace(/\s+/g, " ").trim();
  return name && !name.includes("@") ? name.slice(0, 60) : SUPPORT_DISPLAY_NAME;
}

/** Campos de status que acompanham uma transição (carimbos de resolvido/encerrado). */
export function statusStamps(to: SupportStatus, now: number): Partial<Doc<"supportTickets">> {
  if (to === "resolved") return { status: to, resolvedAt: now };
  if (to === "closed") return { status: to, closedAt: now };
  return { status: to };
}

/**
 * Núcleo ÚNICO de mudança de status (suporte e cliente; `reply` com `setStatus`, `setStatus`,
 * `closeTicket`). Sempre: carimbos, mensagem de sistema visível ao cliente, uma linha de audit;
 * `closed` resolve o aviso pendente do autor; `resolved` pelo suporte avisa o autor. Mesmo status
 * = nada. Devolve o chamado atualizado.
 */
export async function applyTicketStatusChange(
  ctx: MutationCtx,
  args: {
    ticket: Doc<"supportTickets">;
    to: SupportStatus;
    actor: { kind: "member"; member: Pick<Doc<"teamMembers">, "_id"> } | { kind: "support" };
    now: number;
  },
): Promise<Doc<"supportTickets">> {
  const { ticket, to, now } = args;
  if (ticket.status === to) return ticket;
  const by = args.actor.kind === "support" ? "support" : "customer";
  await ctx.db.insert("supportTicketMessages", {
    ticketId: ticket._id,
    organizationId: ticket.organizationId,
    authorType: "system",
    authorName: "HNBCRM",
    body: statusChangeText(to, by),
    internal: false,
    fileIds: [],
    createdAt: now,
  });
  await ctx.db.patch(ticket._id, { ...statusStamps(to, now), messageCount: ticket.messageCount + 1, updatedAt: now });
  await writeTicketAudit(ctx, {
    ticket,
    action: "update",
    actor: args.actor,
    description:
      by === "support"
        ? `Suporte mudou o chamado #${ticket.number} para ${SUPPORT_STATUS_LABELS[to]}`
        : to === "closed"
          ? `Encerrou o chamado de suporte #${ticket.number}`
          : `Mudou o chamado de suporte #${ticket.number} para ${SUPPORT_STATUS_LABELS[to]}`,
    before: { status: ticket.status },
    after: { status: to },
    now,
  });
  const fresh = (await ctx.db.get(ticket._id))!;
  if (to === "closed") {
    const author = await currentAuthorMember(ctx, fresh);
    await resolveTicketNotifications(ctx, fresh, author?._id, "support_ticket_closed");
  } else if (to === "resolved" && by === "support") {
    await notifyTicketAuthor(ctx, fresh, "resolved");
  }
  return fresh;
}
