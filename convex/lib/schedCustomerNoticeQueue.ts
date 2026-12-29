/**
 * Agenda v2 — fila da mensagem da agenda ao cliente (item 8). Roda DENTRO da transação do ato (chamada por
 * `recordAppointmentAudit`, em `lib/schedBookingEffects.ts`, que todo ato da porta usa para todos os atores), então:
 *
 *  - custo zero quando não há o que avisar: ator que não é da equipe, ato que não avisa (classificação pura) ou org sem o
 *    aceite (o padrão de TODA org) saem sem escrever nada; só a org que ligou paga a leitura de `schedSettings`, a
 *    caminhada da cadeia de remarcação, 1 escrita e 1 agendamento por ato que avisa;
 *  - NUNCA derruba o ato: qualquer erro aqui é registrado e engolido; o envio em si é AGENDADO
 *    (`ctx.scheduler.runAfter(CUSTOMER_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver)`) e roda
 *    depois do commit, em outra transação (`lib/schedCustomerNoticeOps.ts`).
 *
 * RECONCILIAÇÃO (o que não é proposta): por cadeia de remarcação existe no máximo UMA linha `pending`. Ela guarda o que o
 * cliente CONHECE (`knownStatus`/`knownStartTime`: o que o último aviso enviado disse, ou o estado anterior ao primeiro
 * ato não avisado) e a escolha do último ato. Todo ato da equipe na janela só atualiza essa linha e reagenda UMA entrega
 * (`version`: a entrega antiga vira no-op). O desfazer não cria nem toca linha: a entrega compara `known` com o estado
 * ATUAL do agendamento vivo da cadeia e diz a diferença (ou nada). Proposta (aprovar/recusar uma remarcação pedida)
 * segue com linha própria e conferência por ato.
 *
 * Este arquivo não escreve em `schedAppointments`/`schedAllocations` (guard `schedulingPort.test.ts`).
 */
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { SchedActor } from "./schedBookingEffects";
import type { AppointmentDoc, AppointmentId } from "./schedBookingOps";
import { normalizeAppointmentId } from "./schedRead";
import { scheduleWebhookEvent } from "./webhookDispatch";
import {
  type ActClassification,
  AI_ACT_NOTICE_DELAY_MS,
  classifyAiAct,
  classifyExpiredAct,
  CUSTOMER_NOTICE_DELAY_MS,
  CUSTOMER_NOTICE_EVENT_LABEL,
  CUSTOMER_NOTICE_REASON_LABEL,
  type CustomerNoticeEvent,
  type CustomerNoticeSkipReason,
  classifyStaffAct,
  customerNoticeDedupeKey,
  knownBeforeAct,
  type NoticeState,
  noticeStatusOf,
  PROPOSAL_EXPIRED_NOTICE_CODE,
  resolveCustomerNotices,
} from "./schedCustomerNotice";

type AppointmentLike = Pick<
  AppointmentDoc,
  "_id" | "organizationId" | "status" | "startTime" | "partyKey" | "rescheduleOfId" | "cancelledFromStatus"
> &
  Partial<Pick<AppointmentDoc, "rescheduledFromId" | "contactId" | "needsAttention">>;

/** Teto da caminhada até o primeiro agendamento da cadeia de remarcação. */
const CHAIN_WALK_MAX = 20;
const CHAIN_ROWS_SCAN = 10;

function actorViaOf(actor: SchedActor): string {
  if (actor.type === "human") return actor.via ?? "app";
  return actor.type === "ai" ? (actor.via ?? "attendant") : actor.via;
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
  // Desfecho único do aviso: só a FALHA vira webhook (escolha deliberada de não avisar não é falha).
  if (!args.sent && args.reason && CUSTOMER_NOTICE_FAILURE_REASONS.has(args.reason)) {
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "appointment.customer_notice_failed",
      payload: {
        appointmentId: args.appointmentId,
        noticeId: args.noticeId,
        noticeEvent: args.event,
        reason: args.reason,
        ...(args.conversationId ? { conversationId: args.conversationId } : {}),
        ...(args.channel ? { channel: args.channel } : {}),
      },
    });
  }
}

/**
 * Motivos de "não avisado" que são FALHA (o aviso devia sair e não pôde): disparam `appointment.customer_notice_failed`.
 * Fora daqui ficam as escolhas (desligado na org/evento, o ator não quis, padrão da API, já dito na conversa, contato
 * marcado como não-cliente, horário passado, substituído/desfeito, cliente trocado, desligado na plataforma).
 */
export const CUSTOMER_NOTICE_FAILURE_REASONS: ReadonlySet<CustomerNoticeSkipReason> = new Set<CustomerNoticeSkipReason>([
  "no_contact",
  "no_conversation",
  "group_conversation",
  "channel_unsupported",
  "channel_disconnected",
  "outside_24h_window",
  "opted_out",
  "not_on_whatsapp",
  "plan_readonly",
  "no_channel_identity",
  "error",
]);

/**
 * Avisos enfileirados ou atualizados NESTA transação (chave = `ctx.db`, um objeto por transação; some com ela). É o que o
 * "Não avisar desta vez" (`suppressCustomerNoticesOfAct`) marca: os ids devolvidos pelo enqueue, nunca uma busca por relógio.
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

/** Primeiro agendamento da cadeia de remarcação (remarcação direta ou proposta): a chave da linha única. */
export async function chainRootOf(ctx: MutationCtx, a: AppointmentLike): Promise<AppointmentId> {
  let id: AppointmentId = a._id;
  let prev: string | undefined = a.rescheduledFromId ?? a.rescheduleOfId;
  for (let i = 0; prev && i < CHAIN_WALK_MAX; i++) {
    const pid = normalizeAppointmentId(ctx.db, prev);
    const doc = pid ? await ctx.db.get(pid) : null;
    if (!doc || doc.organizationId !== a.organizationId) break;
    id = doc._id;
    prev = doc.rescheduledFromId ?? doc.rescheduleOfId;
  }
  return id;
}

export async function chainRows(ctx: MutationCtx, organizationId: Id<"organizations">, chainKey: string): Promise<Doc<"schedCustomerNotices">[]> {
  return await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_organization_and_chain_key", (q) => q.eq("organizationId", organizationId).eq("chainKey", chainKey))
    .order("desc")
    .take(CHAIN_ROWS_SCAN);
}

const EXPIRED_ROWS_SCAN = 20;

/** Quando a linha fechou (enviada/pulada); a pendente nunca entra aqui. */
export const closedAt = (r: Doc<"schedCustomerNotices">): number => r.decidedAt ?? r.lastActAt ?? r.createdAt;

export type ExpiredTold = { at: number; told: NoticeState };

/**
 * O que o aviso de pedido VENCIDO mais recente deste agendamento deixou o cliente sabendo (linha avulsa, sem `chainKey`:
 * a cadeia não a lê). Enviada = o que disse; fechada por "não avisar" na recusa = o que ele soube por outro meio (`told`
 * gravado nos dois casos). Sem isso, vencer → recusar → desfazer → vencer de novo (ou recusar de novo) repetia a mensagem.
 */
export async function lastToldExpired(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  appointmentId: AppointmentId,
  excludeId?: Id<"schedCustomerNotices">
): Promise<ExpiredTold | null> {
  const rows = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId))
    .order("desc")
    .take(EXPIRED_ROWS_SCAN);
  let best: ExpiredTold | null = null;
  for (const r of rows) {
    if (r._id === excludeId || r.organizationId !== organizationId || r.event !== "expired" || r.chainKey !== undefined || r.status === "pending") continue;
    if (!r.toldStatus || r.toldStartTime === undefined) continue;
    const at = closedAt(r);
    if (!best || at > best.at) best = { at, told: { status: r.toldStatus, startTime: r.toldStartTime } };
  }
  return best;
}

/**
 * O que o cliente conhece quando uma linha NOVA nasce: o que a última linha fechada da cadeia deixou (o que foi dito, ou
 * o que ela já herdava, se nada saiu), salvo se o cliente mudou o horário por conta própria depois (`knownResetAt`) ou a
 * última foi uma proposta; senão, o estado anterior a este ato.
 */
function knownForNewRow(rows: Doc<"schedCustomerNotices">[], fallback: NoticeState, expired: ExpiredTold | null = null): NoticeState {
  const last = rows.find((r) => r.status !== "pending");
  // O aviso do pedido vencido (linha avulsa, fora da cadeia) é mais novo que a última linha da cadeia: vale o que ele disse.
  if (expired && (!last || expired.at > closedAt(last))) return expired.told;
  if (!last || last.knownResetAt !== undefined || last.chainKey === undefined) return fallback;
  // O que a última linha (da cadeia OU da proposta) disse ou deixou o cliente saber por outro meio.
  if (last.toldStatus && last.toldStartTime !== undefined) return { status: last.toldStatus, startTime: last.toldStartTime };
  if (last.proposal) return fallback;
  if (last.knownStatus && last.knownStartTime !== undefined) return { status: last.knownStatus, startTime: last.knownStartTime };
  return fallback;
}

/**
 * ENTRADA ÚNICA de "mensagem da agenda ao cliente" (também a do lembrete, quando existir: outro `event`). A `dedupeKey`
 * do ato evita duas escritas pelo mesmo ato (cascata do grupo, scheduler reexecutado, OCC). Ato que não é proposta:
 * atualiza a linha `pending` da cadeia (ou cria uma, com o `known` herdado) e reagenda a entrega única. Proposta: linha
 * própria (evento desligado = `skipped`/`event_disabled` na hora). Devolve a linha ou `null` quando a org não deu o aceite
 * (nada é escrito).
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
    /** Ato da IA a pedido do cliente: a entrega confere se a resposta da IA saiu (ver `aiAct` no schema). */
    aiAct?: { conversationId: Id<"conversations">; status: NoticeState["status"]; startTime: number };
  }
): Promise<Id<"schedCustomerNotices"> | null> {
  const { appointment: a, now } = args;
  const c = args.classification;
  const settingsDoc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId))
    .first();
  const cn = resolveCustomerNotices(settingsDoc?.customerNotices);
  if (!cn.enabled) return null;
  // Pedido vencido: caso opcional (desligado por padrão). Desligado = nada gravado (o vencimento é job em massa).
  if (c.event === "expired" && !cn.events.expired) return null;
  const dedupeKey = customerNoticeDedupeKey({ appointmentId: a._id, partyKey: a.partyKey, event: c.event, actAt: now });
  const existing = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_organization_and_dedupe_key", (q) => q.eq("organizationId", a.organizationId).eq("dedupeKey", dedupeKey))
    .first();
  if (existing) {
    rememberCreated(ctx, existing._id);
    return existing._id;
  }

  const chainKey = (await chainRootOf(ctx, a)) as string;
  const previousAppointmentId = c.previousAppointmentId ? normalizeAppointmentId(ctx.db, c.previousAppointmentId) : null;
  const baseDelay = args.delayMs ?? CUSTOMER_NOTICE_DELAY_MS;
  const actFields = {
    appointmentId: a._id,
    event: c.event,
    dedupeKey,
    ...(a.partyKey ? { groupKey: a.partyKey } : {}),
    startTime: a.startTime,
    ...(args.actorMemberId ? { actorMemberId: args.actorMemberId } : {}),
    actorVia: args.actorVia,
    ...(args.aiAct ? { aiAct: { ...args.aiAct, at: now } } : {}),
  };
  // Linha que já tem um ato da IA esperando a resposta dela: um ato seguinte na janela não antecipa a entrega para antes
  // dessa espera (senão a entrega decidiria "a resposta não saiu" com a rodada da IA ainda em curso).
  const delayFor = (row: Doc<"schedCustomerNotices"> | undefined) =>
    row?.aiAct && !args.aiAct ? Math.max(baseDelay, row.aiAct.at + AI_ACT_NOTICE_DELAY_MS - now) : baseDelay;
  const delay = baseDelay;

  // Pedido vencido pelo prazo: linha AVULSA (fora da cadeia: sem `chainKey`/`version`), conferida por ato na entrega
  // (`stillValid`: ainda vencido, ou recusado depois de vencer). Não é ato da equipe e nada o desfaz: não entra na
  // reconciliação nem na história da cadeia (a recusa posterior de um vencido não avisa, `classifyStaffAct`).
  // Lembrete do sinal: idem, avulso e conferido na entrega (não muda o que o cliente conhece do horário).
  if (c.event === "expired" || c.event === "deposit_reminder") {
    const noticeId = await ctx.db.insert("schedCustomerNotices", {
      organizationId: a.organizationId,
      ...actFields,
      ...(c.proposal ? { proposal: true } : {}),
      ...(previousAppointmentId ? { previousAppointmentId } : {}),
      status: "pending",
      createdAt: now,
    });
    rememberCreated(ctx, noticeId);
    await ctx.scheduler.runAfter(delay, internal.schedulingCustomerNotices.internalDeliver, { noticeId });
    return noticeId;
  }

  const rows = await chainRows(ctx, a.organizationId, chainKey);

  // Proposta (pedido de remarcação): UMA linha pendente POR PROPOSTA, reconciliada na entrega (pedido pendente → aprovado /
  // recusado / de volta a pendente) com a mesma versão e escolha do último ato.
  // Ato sobre a proposta enquanto a linha dela não saiu (aprovar e logo cancelar): a MESMA linha, reconciliada na entrega.
  const pendingProposal = rows.find((r) => r.status === "pending" && r.proposal === true && r.appointmentId === a._id);
  if (c.proposal || pendingProposal) {
    if (pendingProposal) {
      const version = (pendingProposal.version ?? 0) + 1;
      await ctx.db.patch(pendingProposal._id, { ...actFields, prevChoice: pendingProposal.choice ?? "notify", choice: "notify", version, lastActAt: now });
      rememberCreated(ctx, pendingProposal._id);
      await ctx.scheduler.runAfter(delayFor(pendingProposal), internal.schedulingCustomerNotices.internalDeliver, { noticeId: pendingProposal._id, version });
      return pendingProposal._id;
    }
    const lastOfProposal = rows.find((r) => r.status !== "pending" && r.proposal === true && r.appointmentId === a._id);
    const expiredTold = await lastToldExpired(ctx, a.organizationId, a._id);
    // O que a última linha desta proposta deixou o cliente saber (dito, ou herdado e não mudado); o aviso do vencimento,
    // se mais novo (vencer avisado → recusar → desfazer → recusar não repete "o horário de T0 continua marcado").
    const toldBefore =
      expiredTold && (!lastOfProposal || expiredTold.at > closedAt(lastOfProposal))
        ? { knownStatus: expiredTold.told.status, knownStartTime: expiredTold.told.startTime }
        : !lastOfProposal || lastOfProposal.knownResetAt !== undefined
        ? {}
        : lastOfProposal.toldStatus && lastOfProposal.toldStartTime !== undefined
          ? { knownStatus: lastOfProposal.toldStatus, knownStartTime: lastOfProposal.toldStartTime }
          : lastOfProposal.knownStatus && lastOfProposal.knownStartTime !== undefined
            ? { knownStatus: lastOfProposal.knownStatus, knownStartTime: lastOfProposal.knownStartTime }
            : {};
    const noticeId = await ctx.db.insert("schedCustomerNotices", {
      organizationId: a.organizationId,
      ...actFields,
      chainKey,
      proposal: true,
      ...toldBefore,
      ...(previousAppointmentId ? { previousAppointmentId } : {}),
      ...(c.previousStartTime !== undefined ? { previousStartTime: c.previousStartTime } : {}),
      prevChoice: lastOfProposal?.choice ?? "notify",
      choice: "notify",
      version: 1,
      lastActAt: now,
      status: "pending",
      createdAt: now,
    });
    rememberCreated(ctx, noticeId);
    await ctx.scheduler.runAfter(delay, internal.schedulingCustomerNotices.internalDeliver, { noticeId, version: 1 });
    return noticeId;
  }

  const touched = [a._id, ...(previousAppointmentId ? [previousAppointmentId] : [])];
  const pending = rows.find((r) => r.status === "pending" && !r.proposal);
  if (pending) {
    const chainIds = [...(pending.chainIds ?? [pending.appointmentId])];
    for (const id of touched) if (!chainIds.includes(id)) chainIds.push(id);
    const version = (pending.version ?? 0) + 1;
    await ctx.db.patch(pending._id, { ...actFields, chainIds, prevChoice: pending.choice ?? "notify", choice: "notify", version, lastActAt: now });
    rememberCreated(ctx, pending._id);
    await ctx.scheduler.runAfter(delayFor(pending), internal.schedulingCustomerNotices.internalDeliver, { noticeId: pending._id, version });
    return pending._id;
  }

  const known = knownForNewRow(rows, knownBeforeAct(c, a.startTime), await lastToldExpired(ctx, a.organizationId, a._id));
  const lastClosed = rows.find((r) => r.status !== "pending" && !r.proposal && r.chainKey !== undefined);
  const noticeId = await ctx.db.insert("schedCustomerNotices", {
    organizationId: a.organizationId,
    ...actFields,
    ...(c.fromPending ? { fromPending: true } : {}),
    ...(previousAppointmentId ? { previousAppointmentId } : {}),
    ...(c.previousStartTime !== undefined ? { previousStartTime: c.previousStartTime } : {}),
    chainKey,
    chainIds: touched,
    knownStatus: known.status,
    knownStartTime: known.startTime,
    prevChoice: lastClosed?.choice ?? "notify",
    choice: "notify",
    version: 1,
    lastActAt: now,
    status: "pending",
    createdAt: now,
  });
  rememberCreated(ctx, noticeId);
  await ctx.scheduler.runAfter(delay, internal.schedulingCustomerNotices.internalDeliver, { noticeId, version: 1 });
  return noticeId;
}

/**
 * O cliente mudou o horário por conta própria (IA a pedido dele, link público, "o cliente cancelou" registrado pela equipe):
 * ele sabe do estado novo, então a próxima linha da cadeia não herda o `known` da última fechada. Só toca a org que ligou.
 */
async function noteCustomerDrivenChange(ctx: MutationCtx, a: AppointmentLike, now: number): Promise<void> {
  const settingsDoc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId))
    .first();
  if (!resolveCustomerNotices(settingsDoc?.customerNotices).enabled) return;
  const rows = await chainRows(ctx, a.organizationId, (await chainRootOf(ctx, a)) as string);
  // Linha pendente na janela (a equipe mudou e, antes do envio, o cliente mudou de novo): o cliente conhece o estado
  // atual, então a linha fecha sem mensagem (`customer_changed`) e grava esse estado como o conhecido. Só se o agendamento
  // do ato do cliente estiver NA JANELA da linha (`chainIds`): a proposta de remarcação cai na mesma cadeia (aponta ao
  // original por `rescheduleOfId`) mas não é o horário que a linha avisa; cancelar a proposta não diz nada ao cliente
  // sobre o cancelamento de T0 pela equipe, que TEM que sair.
  const inWindowOf = (r: Doc<"schedCustomerNotices">) => {
    const ids = (r.chainIds ?? [r.appointmentId]).map(String);
    return ids.includes(String(a._id)) || (a.rescheduledFromId !== undefined && ids.includes(String(a.rescheduledFromId)));
  };
  // Linha pendente da PRÓPRIA proposta (a equipe aprovou/recusou e, antes do envio, o cliente mexeu nessa proposta: a IA
  // cancela a pedido dele, ele desiste pelo link): ele sabe como ficou, então ela fecha sem mensagem (`customer_changed`).
  // Sem isto saía "Seu horário foi cancelado" repetindo o que ele acabou de fazer (revisão do #227). `knownResetAt`: o
  // que essa linha "conhecia" (o pedido) não vale para a próxima da cadeia.
  const ownProposal = rows.find(
    (r) =>
      r.status === "pending" &&
      r.proposal === true &&
      (String(r.appointmentId) === String(a._id) || (a.rescheduledFromId !== undefined && String(r.appointmentId) === String(a.rescheduledFromId)))
  );
  if (ownProposal) {
    await ctx.db.patch(ownProposal._id, { knownResetAt: now });
    await skipNoticeRow(ctx, (await ctx.db.get(ownProposal._id))!, "customer_changed", now);
    return;
  }
  const pending = rows.find((r) => r.status === "pending" && !r.proposal);
  if (pending && inWindowOf(pending)) {
    const st = noticeStatusOf(a.status);
    if (!st) return; // auditoria do agendamento antigo da remarcação: a do novo (na mesma transação) decide
    await ctx.db.patch(pending._id, { toldStatus: st, toldStartTime: a.startTime, appointmentId: a._id });
    await skipNoticeRow(ctx, (await ctx.db.get(pending._id))!, "customer_changed", now);
    return;
  }
  // Ato do cliente SÓ na proposta (pedido ainda fora de toda janela de linha da cadeia): ele sabe do pedido, não do
  // horário original; então só a última linha DESSA proposta perde o conhecido. Marcar a linha de T0 apagaria o que o
  // cliente sabe de T0 (ex.: cancelamento enviado, desfazer, cancelar de novo = repetiria o cancelamento).
  const proposalOnly = a.rescheduleOfId !== undefined && !rows.some((r) => !r.proposal && inWindowOf(r));
  const last = proposalOnly
    ? rows.find((r) => r.status !== "pending" && r.proposal && String(r.appointmentId) === String(a._id))
    : rows.find((r) => r.status !== "pending");
  if (last && last.knownResetAt === undefined) await ctx.db.patch(last._id, { knownResetAt: now });
}

/**
 * Desfazer a recusa de um pedido vencido: o "não avisar" que a recusa pôs no aviso do vencimento ainda na janela sai da
 * história (volta a `notify`). A entrega confere de novo (o desfazer limpa a marca: sem vencer outra vez = `superseded`).
 */
async function restoreExpiredNoticeChoice(ctx: MutationCtx, a: AppointmentLike): Promise<void> {
  const rows = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", a._id))
    .order("desc")
    .take(EXPIRED_ROWS_SCAN);
  for (const r of rows) {
    if (r.organizationId !== a.organizationId || r.status !== "pending" || r.event !== "expired" || r.chainKey !== undefined) continue;
    if (r.choice !== undefined && r.choice !== "notify") await ctx.db.patch(r._id, { choice: "notify" });
  }
}

/** Linhas já ajustadas por um desfazer NESTA transação (o desfazer da remarcação audita dois agendamentos). */
const undoneInTransaction = new WeakMap<object, Set<string>>();

/**
 * Desfazer da equipe: tira da história o último ato, então a escolha volta à do ato anterior (`prevChoice`) e a entrega
 * única é reagendada para reconciliar com o estado restaurado. Linha pendente na cadeia: só isso. Sem pendente: se a
 * última linha da cadeia SAIU (o cliente já recebeu o aviso), nada (regra de produto: desfazer depois do aviso enviado não
 * manda mensagem; a prévia do desfazer alerta a equipe); se ela fechou sem enviar (nada a dizer, "não avisar", canal),
 * reabre uma linha com o que o cliente conhece e a escolha do ato anterior (ex.: remarcar avisando, voltar ao horário
 * original, entrega sem mensagem, desfazer a volta = o cliente recebe a remarcação).
 */
async function applyUndoToChain(ctx: MutationCtx, a: AppointmentLike, metadata: Record<string, unknown>, now: number): Promise<void> {
  const settingsDoc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId))
    .first();
  if (!resolveCustomerNotices(settingsDoc?.customerNotices).enabled) return;
  await restoreExpiredNoticeChoice(ctx, a);
  const chainKey = (await chainRootOf(ctx, a)) as string;
  const done = undoneInTransaction.get(ctx.db) ?? new Set<string>();
  undoneInTransaction.set(ctx.db, done);
  if (done.has(chainKey)) return;
  done.add(chainKey);
  const rows = await chainRows(ctx, a.organizationId, chainKey);
  const restored = typeof metadata.restoredAppointmentId === "string" ? normalizeAppointmentId(ctx.db, metadata.restoredAppointmentId) : null;
  const touched = [a._id, ...(restored ? [restored] : [])];
  // Linhas que este desfazer pode afetar: as da cadeia e as da PROPOSTA que é este agendamento (desfazer a recusa).
  const relevant = rows.filter((r) => !r.proposal || r.appointmentId === a._id);
  const pending = relevant.find((r) => r.status === "pending");
  if (pending) {
    const chainIds = [...(pending.chainIds ?? [pending.appointmentId])];
    if (!pending.proposal) for (const id of touched) if (!chainIds.includes(id)) chainIds.push(id);
    const version = (pending.version ?? 0) + 1;
    await ctx.db.patch(pending._id, { ...(pending.proposal ? {} : { chainIds }), choice: pending.prevChoice ?? "notify", version });
    await ctx.scheduler.runAfter(CUSTOMER_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver, { noticeId: pending._id, version });
    return;
  }
  const last = relevant.sort((x, y) => (y.lastActAt ?? y.createdAt) - (x.lastActAt ?? x.createdAt))[0];
  // Reabre só quando a última linha fechou SEM enviar e o ato que volta a valer pedia aviso.
  if (!last || last.chainKey === undefined || last.status === "sent" || last.knownResetAt !== undefined || (last.prevChoice ?? "notify") !== "notify") return;
  // Proposta que fechou sem enviar: reabre como proposta, a partir do que o cliente ficou sabendo por outro meio (`told`)
  // ou do pedido (nada dito).
  if (last.proposal) {
    const knownFromLast =
      last.toldStatus && last.toldStartTime !== undefined
        ? { knownStatus: last.toldStatus, knownStartTime: last.toldStartTime }
        : last.knownStatus && last.knownStartTime !== undefined
          ? { knownStatus: last.knownStatus, knownStartTime: last.knownStartTime }
          : {};
    const noticeId = await ctx.db.insert("schedCustomerNotices", {
      organizationId: a.organizationId,
      ...knownFromLast,
      appointmentId: last.appointmentId,
      event: last.event,
      dedupeKey: `undo:${last.appointmentId}:${now}`,
      ...(last.groupKey ? { groupKey: last.groupKey } : {}),
      startTime: a.startTime,
      ...(last.actorMemberId ? { actorMemberId: last.actorMemberId } : {}),
      actorVia: last.actorVia,
      chainKey,
      proposal: true,
      ...(last.previousAppointmentId ? { previousAppointmentId: last.previousAppointmentId } : {}),
      ...(last.previousStartTime !== undefined ? { previousStartTime: last.previousStartTime } : {}),
      prevChoice: "notify",
      choice: "notify",
      version: 1,
      lastActAt: now,
      status: "pending",
      createdAt: now,
    });
    await ctx.scheduler.runAfter(CUSTOMER_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver, { noticeId, version: 1 });
    return;
  }
  const known: NoticeState | null =
    last.toldStatus && last.toldStartTime !== undefined
      ? { status: last.toldStatus, startTime: last.toldStartTime }
      : last.knownStatus && last.knownStartTime !== undefined
        ? { status: last.knownStatus, startTime: last.knownStartTime }
        : null;
  if (!known) return;
  const chainIds = [...(last.chainIds ?? [last.appointmentId, ...(last.previousAppointmentId ? [last.previousAppointmentId] : [])])];
  for (const id of touched) if (!chainIds.includes(id)) chainIds.push(id);
  const noticeId = await ctx.db.insert("schedCustomerNotices", {
    organizationId: a.organizationId,
    appointmentId: restored ?? a._id,
    event: last.event,
    dedupeKey: `undo:${chainKey}:${now}`,
    ...(last.groupKey ? { groupKey: last.groupKey } : {}),
    startTime: a.startTime,
    ...(last.actorMemberId ? { actorMemberId: last.actorMemberId } : {}),
    actorVia: last.actorVia,
    chainKey,
    chainIds,
    knownStatus: known.status,
    knownStartTime: known.startTime,
    choice: last.prevChoice ?? "notify",
    version: 1,
    lastActAt: now,
    status: "pending",
    createdAt: now,
  });
  await ctx.scheduler.runAfter(CUSTOMER_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver, { noticeId, version: 1 });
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
  try {
    const a = args.appointment;
    const md = args.metadata ?? {};
    const changesSlot = md.undo !== true && (md.statusChange === true || typeof md.rescheduledFromId === "string");
    const customerDriven = args.actor.type === "ai" || (args.actor.type === "system" && args.actor.via === "public_link") || (args.actor.type === "human" && md.byClass === "client");
    if (changesSlot && customerDriven) {
      // IA a pedido do cliente: ele só sabe se a resposta da IA daquela rodada SAIR (ela é gravada depois da tool e pode
      // ser descartada: repasse/pausa/teto/lock perdido/erro). A mudança do horário marcado entra na fila como ato da
      // equipe, com espera maior e a conferência da resposta na entrega (`aiAct`); org sem aceite = nada gravado.
      if (args.actor.type === "ai" && !(a.partyKey && !a.contactId)) {
        const aiClass = classifyAiAct({
          action: args.action,
          appointment: { status: a.status, rescheduleOfId: a.rescheduleOfId, cancelledFromStatus: a.cancelledFromStatus, needsAttentionCode: a.needsAttention?.code },
          beforeStatus: typeof args.before?.status === "string" ? args.before.status : undefined,
          beforeStart: typeof args.before?.startTime === "number" ? args.before.startTime : undefined,
          metadata: args.metadata,
        });
        const state = noticeStatusOf(a.status);
        if (aiClass && state) {
          await enqueueAgendaCustomerMessage(ctx, {
            appointment: a,
            classification: aiClass,
            actorVia: actorViaOf(args.actor),
            now: args.now,
            delayMs: AI_ACT_NOTICE_DELAY_MS,
            aiAct: { conversationId: args.actor.conversationId, status: state, startTime: a.startTime },
          });
          return;
        }
      }
      await noteCustomerDrivenChange(ctx, a, args.now);
      return;
    }
    // Grupo: o aviso é do membro COM contato (titular); o acompanhante (sem contato) não grava linha própria. A cascata do
    // ato de grupo passa pelo titular e o "N pessoas" é contado na entrega.
    if (args.actor.type === "system") {
      // Única exceção do sistema: o pedido que venceu PELO PRAZO (job). Caso opcional da org (`customerNotices.expired`).
      const expired = classifyExpiredAct({ actor: args.actor, appointment: a, metadata: args.metadata });
      if (expired && !(a.partyKey && !a.contactId)) {
        await enqueueAgendaCustomerMessage(ctx, { appointment: a, classification: expired, actorVia: actorViaOf(args.actor), now: args.now });
      }
      return;
    }
    if (args.actor.type !== "human") return; // só a equipe avisa; IA, link, mensagem do humano e job: nada
    if (a.partyKey && !a.contactId) return;
    if (md.undo === true && md.statusChange === true) {
      await applyUndoToChain(ctx, a, md, args.now);
      return;
    }
    // Recusa de um pedido JÁ VENCIDO: não avisa de novo; mas o aviso do vencimento ainda na janela passa a ser "deste ato",
    // para o "Não avisar desta vez" da recusa (`suppressCustomerNoticesOfAct`) também segurá-lo (a equipe vai falar com o cliente).
    if (a.status === "cancelled" && a.needsAttention?.code === PROPOSAL_EXPIRED_NOTICE_CODE && md.statusChange === true) {
      const own = await ctx.db.query("schedCustomerNotices").withIndex("by_appointment", (q) => q.eq("appointmentId", a._id)).order("desc").take(5);
      for (const r of own) if (r.organizationId === a.organizationId && r.status === "pending" && r.event === "expired") rememberCreated(ctx, r._id);
    }
    const classification = classifyStaffAct({
      actorClass: "staff",
      action: args.action,
      appointment: { status: a.status, rescheduleOfId: a.rescheduleOfId, cancelledFromStatus: a.cancelledFromStatus, needsAttentionCode: a.needsAttention?.code },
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
    // Só o tipo do erro (a mensagem pode ter dado pessoal).
    console.warn("[schedCustomerNotice] aviso ao cliente não enfileirado:", e instanceof Error ? e.name : typeof e);
  }
}
