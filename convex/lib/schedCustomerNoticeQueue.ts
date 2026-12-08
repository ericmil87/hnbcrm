/**
 * Agenda v2 — fila da mensagem da agenda ao cliente (item 8). Roda DENTRO da transação do ato (chamada por
 * `recordAppointmentAudit`, em `lib/schedBookingEffects.ts`, que todo ato da porta usa para todos os atores), então:
 *
 *  - custo zero quando não há o que avisar: ator que não é da equipe, ato que não avisa (classificação pura) ou org sem o
 *    aceite (o padrão de TODA org) saem sem escrever nada; só a org que ligou paga 1 leitura de `schedSettings` +
 *    1 de idempotência + 1 insert + 1 agendamento por ato que avisa;
 *  - NUNCA derruba o ato: qualquer erro aqui é registrado e engolido; o envio em si é AGENDADO
 *    (`ctx.scheduler.runAfter(CUSTOMER_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver)`) e roda
 *    depois do commit, em outra transação (`lib/schedCustomerNoticeOps.ts`).
 *
 * Este arquivo não escreve em `schedAppointments`/`schedAllocations` (guard `schedulingPort.test.ts`).
 */
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { SchedActor } from "./schedBookingEffects";
import type { AppointmentDoc, AppointmentId } from "./schedBookingOps";
import { normalizeAppointmentId } from "./schedRead";
import {
  type ActClassification,
  CUSTOMER_NOTICE_DELAY_MS,
  CUSTOMER_NOTICE_EVENT_LABEL,
  CUSTOMER_NOTICE_REASON_LABEL,
  type CustomerNoticeEvent,
  type CustomerNoticeSkipReason,
  classifyStaffAct,
  customerNoticeDedupeKey,
  mergeWithPendingNotice,
  resolveCustomerNotices,
} from "./schedCustomerNotice";

type AppointmentLike = Pick<
  AppointmentDoc,
  "_id" | "organizationId" | "status" | "startTime" | "partyKey" | "rescheduleOfId" | "cancelledFromStatus"
>;

function actorViaOf(actor: SchedActor): string {
  if (actor.type === "human") return actor.via ?? "app";
  return actor.type === "ai" ? "attendant" : actor.via;
}

/**
 * Linha de auditoria do DESFECHO do aviso (enviado ou não, com o motivo). Linha PRÓPRIA (não `metadata` do ato): o desfazer
 * e o "quem mudou" leem só auditorias com `metadata.statusChange === true`, e esta tem `false`. Sem texto de mensagem,
 * sem telefone: evento, motivo, conversa e canal.
 */
export async function recordCustomerNoticeAudit(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    appointmentId: AppointmentId;
    noticeId: Id<"schedCustomerNotices">;
    event: CustomerNoticeEvent;
    sent: boolean;
    reason?: CustomerNoticeSkipReason;
    conversationId?: Id<"conversations">;
    channel?: string;
    actorMemberId?: Id<"teamMembers">;
    now: number;
  }
): Promise<void> {
  const what = CUSTOMER_NOTICE_EVENT_LABEL[args.event];
  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "schedAppointment",
    entityId: args.appointmentId,
    action: "update",
    ...(args.actorMemberId ? { actorId: args.actorMemberId } : {}),
    actorType: args.actorMemberId ? "human" : "system",
    metadata: {
      via: "customer_notice",
      statusChange: false,
      noticeId: args.noticeId,
      customerNotice: {
        sent: args.sent,
        event: args.event,
        ...(args.reason ? { reason: args.reason } : {}),
        ...(args.conversationId ? { conversationId: args.conversationId } : {}),
        ...(args.channel ? { channel: args.channel } : {}),
      },
    },
    description: args.sent
      ? `Cliente avisado pelo ${args.channel ?? "WhatsApp"} (${what})`
      : `Cliente não avisado (${what}): ${CUSTOMER_NOTICE_REASON_LABEL[args.reason ?? "superseded"]}`,
    severity: "low",
    createdAt: args.now,
  });
}

/**
 * Avisos enfileirados NESTA transação (chave = `ctx.db`, um objeto por transação; some com ela). É o que o "Não avisar
 * desta vez" (`suppressCustomerNoticesOfAct`) marca: os ids devolvidos pelo enqueue, nunca uma busca por relógio.
 */
const createdInTransaction = new WeakMap<object, Id<"schedCustomerNotices">[]>();

export function noticesCreatedInThisTransaction(ctx: MutationCtx): readonly Id<"schedCustomerNotices">[] {
  return createdInTransaction.get(ctx.db) ?? [];
}

function rememberCreated(ctx: MutationCtx, id: Id<"schedCustomerNotices">): void {
  const list = createdInTransaction.get(ctx.db);
  if (list) {
    if (!list.includes(id)) list.push(id);
  } else createdInTransaction.set(ctx.db, [id]);
}

/** Desfecho "não enviado" de uma linha (status final `skipped` + auditoria própria). */
export async function skipNoticeRow(
  ctx: MutationCtx,
  row: Doc<"schedCustomerNotices">,
  reason: CustomerNoticeSkipReason,
  now: number,
  conversationId?: Id<"conversations">
): Promise<void> {
  await ctx.db.patch(row._id, { status: "skipped", reason, decidedAt: now, ...(conversationId ? { conversationId } : {}) });
  await recordCustomerNoticeAudit(ctx, {
    organizationId: row.organizationId,
    appointmentId: row.appointmentId,
    noticeId: row._id,
    event: row.event,
    sent: false,
    reason,
    ...(conversationId ? { conversationId } : {}),
    // "Não avisar desta vez" é escolha de quem agiu: a auditoria leva o membro.
    ...(reason === "skipped_by_actor" && row.actorMemberId ? { actorMemberId: row.actorMemberId } : {}),
    now,
  });
}

/**
 * Aviso AINDA PENDENTE da MESMA CADEIA que o novo ato torna velho: o do agendamento antigo (remarcação) ou o do próprio
 * agendamento (cancelar logo depois de remarcar ou aprovar). Nunca por grupo: o pendente de OUTRA pessoa do grupo não é o
 * que este cliente conhece (a cascata do mesmo ato já cai na `dedupeKey`). Linha já herdada (`supersededBy`) não entra:
 * quem a representa é a posterior. O mais recente vence.
 */
async function pendingNoticeToReplace(
  ctx: MutationCtx,
  a: AppointmentLike,
  c: ActClassification,
  now: number
): Promise<Doc<"schedCustomerNotices"> | null> {
  const ids = [a._id as string, ...(c.previousAppointmentId ? [c.previousAppointmentId] : [])];
  const found: Doc<"schedCustomerNotices">[] = [];
  for (const raw of ids) {
    const id = normalizeAppointmentId(ctx.db, raw);
    if (!id) continue;
    found.push(...(await ctx.db.query("schedCustomerNotices").withIndex("by_appointment", (q) => q.eq("appointmentId", id)).order("desc").take(5)));
  }
  return (
    found
      .filter((r) => r.organizationId === a.organizationId && r.status === "pending" && r.supersededBy === undefined && r.createdAt < now)
      .sort((x, y) => y.createdAt - x.createdAt)[0] ?? null
  );
}

/**
 * ENTRADA ÚNICA de "mensagem da agenda ao cliente" (também a do lembrete, quando existir: outro `event`). Grava a linha de
 * idempotência (`dedupeKey`: repetir o mesmo ato, reexecutar o scheduler ou o OCC não cria um segundo aviso) e agenda o
 * envio. Se um aviso anterior da mesma cadeia AINDA não saiu, o novo herda o horário que o cliente conhece
 * (`mergeWithPendingNotice`) e o anterior ganha `supersededBy` (continua `pending`; na entrega cala-se se o novo ainda vale
 * e fala se o novo foi desfeito). Horário de volta ao conhecido: o novo nasce `reverted_to_known_time` e nada sai.
 * Evento desligado na org: grava `skipped` (`event_disabled`) e não agenda. Devolve a linha (nova ou existente) ou `null`
 * quando a org não deu o aceite (nada é escrito).
 */
export async function enqueueAgendaCustomerMessage(
  ctx: MutationCtx,
  args: {
    appointment: AppointmentLike;
    classification: ActClassification;
    actorMemberId?: Id<"teamMembers">;
    actorVia: string;
    now: number;
    delayMs?: number;
  }
): Promise<Id<"schedCustomerNotices"> | null> {
  const { appointment: a, now } = args;
  let c = args.classification;
  const settingsDoc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId))
    .first();
  const cn = resolveCustomerNotices(settingsDoc?.customerNotices);
  if (!cn.enabled) return null;
  const dedupeKey = customerNoticeDedupeKey({ appointmentId: a._id, partyKey: a.partyKey, event: c.event, actAt: now });
  const existing = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_organization_and_dedupe_key", (q) => q.eq("organizationId", a.organizationId).eq("dedupeKey", dedupeKey))
    .first();
  if (existing) {
    rememberCreated(ctx, existing._id);
    return existing._id;
  }

  // Dois atos antes do primeiro aviso sair: o cliente só conhece o que estava antes do primeiro.
  // O anterior NÃO é descartado aqui: fica `pending` com `supersededBy` e decide na própria entrega (desfazer este ato
  // antes do envio devolve a palavra a ele; ver `deliverCustomerNoticeCore`).
  let knownStartTime: number | undefined;
  let skipReason: CustomerNoticeSkipReason | null = null;
  const older = await pendingNoticeToReplace(ctx, a, c, now);
  const merge = older ? mergeWithPendingNotice({ classification: c, startTime: a.startTime }, older) : null;
  if (merge) {
    if (merge.kind === "reverted") skipReason = "reverted_to_known_time";
    else if (merge?.kind === "merged") {
      c = merge.classification;
      knownStartTime = merge.knownStartTime;
    }
  }
  if (!skipReason && !cn.events[c.event]) skipReason = "event_disabled";

  const previousAppointmentId = c.previousAppointmentId ? normalizeAppointmentId(ctx.db, c.previousAppointmentId) : null;
  const noticeId = await ctx.db.insert("schedCustomerNotices", {
    organizationId: a.organizationId,
    appointmentId: a._id,
    event: c.event,
    dedupeKey,
    ...(a.partyKey ? { groupKey: a.partyKey } : {}),
    ...(c.proposal ? { proposal: true } : {}),
    ...(c.fromPending ? { fromPending: true } : {}),
    ...(previousAppointmentId ? { previousAppointmentId } : {}),
    startTime: a.startTime,
    ...(c.previousStartTime !== undefined ? { previousStartTime: c.previousStartTime } : {}),
    ...(knownStartTime !== undefined ? { knownStartTime } : {}),
    ...(args.actorMemberId ? { actorMemberId: args.actorMemberId } : {}),
    actorVia: args.actorVia,
    status: skipReason ? "skipped" : "pending",
    ...(skipReason ? { reason: skipReason, decidedAt: now } : {}),
    createdAt: now,
  });
  rememberCreated(ctx, noticeId);
  if (older && merge) await ctx.db.patch(older._id, { supersededBy: noticeId });
  if (skipReason) {
    await recordCustomerNoticeAudit(ctx, {
      organizationId: a.organizationId, appointmentId: a._id, noticeId, event: c.event, sent: false, reason: skipReason, now,
    });
    return noticeId;
  }
  await ctx.scheduler.runAfter(args.delayMs ?? CUSTOMER_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver, { noticeId });
  return noticeId;
}

/**
 * Gancho chamado por `recordAppointmentAudit` com os MESMOS fatos da auditoria do ato. Nunca lança (falha no aviso jamais
 * desfaz a remarcação/cancelamento/aprovação).
 */
export async function maybeQueueCustomerNotice(
  ctx: MutationCtx,
  args: {
    appointment: AppointmentDoc;
    action: "create" | "update";
    actor: SchedActor;
    before?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    now: number;
  }
): Promise<void> {
  if (args.actor.type !== "human") return; // só a equipe avisa; IA, link, mensagem do humano e job: nada
  try {
    const a = args.appointment;
    const classification = classifyStaffAct({
      actorClass: "staff",
      action: args.action,
      appointment: { status: a.status, rescheduleOfId: a.rescheduleOfId, cancelledFromStatus: a.cancelledFromStatus },
      beforeStatus: typeof args.before?.status === "string" ? args.before.status : undefined,
      beforeStart: typeof args.before?.startTime === "number" ? args.before.startTime : undefined,
      metadata: args.metadata,
    });
    if (!classification) return;
    await enqueueAgendaCustomerMessage(ctx, {
      appointment: a,
      classification,
      actorMemberId: args.actor.member._id,
      actorVia: actorViaOf(args.actor),
      now: args.now,
    });
  } catch (e) {
    console.warn("[schedCustomerNotice] aviso ao cliente não enfileirado:", e instanceof Error ? e.message : e);
  }
}
