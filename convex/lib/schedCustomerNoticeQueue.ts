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
import {
  type ActClassification,
  CUSTOMER_NOTICE_DELAY_MS,
  CUSTOMER_NOTICE_EVENT_LABEL,
  CUSTOMER_NOTICE_REASON_LABEL,
  type CustomerNoticeEvent,
  type CustomerNoticeSkipReason,
  classifyStaffAct,
  customerNoticeDedupeKey,
  resolveCustomerNotices,
} from "./schedCustomerNotice";

type AppointmentLike = Pick<
  Doc<"schedAppointments">,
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
    appointmentId: Id<"schedAppointments">;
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
      : `Cliente não avisado da ${what}: ${CUSTOMER_NOTICE_REASON_LABEL[args.reason ?? "superseded"]}`,
    severity: "low",
    createdAt: args.now,
  });
}

/**
 * ENTRADA ÚNICA de "mensagem da agenda ao cliente" (também a do lembrete, quando existir: outro `event`). Grava a linha de
 * idempotência (`dedupeKey`: repetir o mesmo ato, reexecutar o scheduler ou o OCC não cria um segundo aviso) e agenda o
 * envio. Evento desligado na org: grava `skipped` (`event_disabled`) e não agenda. Devolve a linha (nova ou existente) ou
 * `null` quando a org não deu o aceite (nada é escrito).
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
  const { appointment: a, classification: c, now } = args;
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
  if (existing) return existing._id;
  const eventOn = cn.events[c.event];
  const previousAppointmentId = c.previousAppointmentId ? ctx.db.normalizeId("schedAppointments", c.previousAppointmentId) : null;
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
    ...(args.actorMemberId ? { actorMemberId: args.actorMemberId } : {}),
    actorVia: args.actorVia,
    status: eventOn ? "pending" : "skipped",
    ...(eventOn ? {} : { reason: "event_disabled" as const, decidedAt: now }),
    createdAt: now,
  });
  if (!eventOn) {
    await recordCustomerNoticeAudit(ctx, {
      organizationId: a.organizationId, appointmentId: a._id, noticeId, event: c.event, sent: false, reason: "event_disabled", now,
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
    appointment: Doc<"schedAppointments">;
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
