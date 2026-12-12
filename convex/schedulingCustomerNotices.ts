/**
 * Agenda v2 — aviso ao CLIENTE quando a equipe remarca, cancela, aprova ou recusa (item 8). Funções finas; a regra mora em
 * `lib/schedCustomerNotice.ts` (puro: eventos, motivos, texto), `lib/schedCustomerNoticeQueue.ts` (gancho do ato, fila) e
 * `lib/schedCustomerNoticeOps.ts` (canal apto, envio idempotente, "não avisar desta vez").
 * Docs: docs/architecture/agenda.md ("Aviso ao cliente quando a equipe muda o horário").
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, query, type QueryCtx } from "./_generated/server";
import {
  buildCustomerNoticeText,
  CUSTOMER_NOTICE_CONTACT_DETAIL_REASONS,
  CUSTOMER_NOTICE_REASON_LABEL,
  customerNoticeEventValidator,
  customerNoticeSkipReasonValidator,
  deliveryValidator,
} from "./lib/schedCustomerNotice";
import { customerAlreadyNotifiedFor, deliverCustomerNoticeCore, eventForAction, noticeDeliveryOf, planCustomerNotice } from "./lib/schedCustomerNoticeOps";
import { skipNoticeRow } from "./lib/schedCustomerNoticeQueue";
import { appointmentVisibility, isSchedulingOn, personResourceIdsOf, resolveAgendaReader, withMemberScope } from "./lib/schedRead";
import { addLocalDays, assertValidTimezone, atLocalMinutes, localDateOf } from "./lib/schedTime";

/**
 * Envio agendado pelo ato (`enqueueAgendaCustomerMessage`). Idempotente: só a linha `pending` envia. O envio roda numa
 * SUBTRANSAÇÃO (`internalDeliverAttempt`): se ela lançar (fuso inválido, dado quebrado), as escritas parciais dela
 * desfazem e a linha vai a `skipped`/`error` aqui, nunca fica "sai em instantes" para sempre.
 */
export const internalDeliver = internalMutation({
  // `version`: carimbo da entrega agendada (linha da cadeia). Cada ato na janela reagenda; só a última age.
  args: { noticeId: v.id("schedCustomerNotices"), version: v.optional(v.number()) },
  returns: v.union(v.literal("sent"), v.literal("skipped"), v.literal("noop")),
  handler: async (ctx, args): Promise<"sent" | "skipped" | "noop"> => {
    const now = Date.now();
    try {
      const outcome: "sent" | "skipped" | "noop" = await ctx.runMutation(internal.schedulingCustomerNotices.internalDeliverAttempt, {
        noticeId: args.noticeId, now, ...(args.version !== undefined ? { version: args.version } : {}),
      });
      return outcome;
    } catch (e) {
      // Só o TIPO do erro vai ao log (a mensagem pode ter dado pessoal).
      console.warn("[schedCustomerNotice] envio falhou:", e instanceof Error ? e.name : typeof e);
      const row = await ctx.db.get(args.noticeId);
      if (!row || row.status !== "pending" || (row.version !== undefined && row.version !== args.version)) return "noop";
      await skipNoticeRow(ctx, row, "error", now);
      return "skipped";
    }
  },
});

/** Uma tentativa de envio (subtransação de `internalDeliver`). */
export const internalDeliverAttempt = internalMutation({
  args: { noticeId: v.id("schedCustomerNotices"), now: v.number(), version: v.optional(v.number()) },
  returns: v.union(v.literal("sent"), v.literal("skipped"), v.literal("noop")),
  handler: async (ctx, args): Promise<"sent" | "skipped" | "noop"> => {
    return await deliverCustomerNoticeCore(ctx, args.noticeId, args.now, args.version);
  },
});

const channelLabelV = v.union(v.literal("WhatsApp"), v.literal("Instagram"), v.literal("Messenger"));

export const customerNoticePlanValidator = v.object({
  willNotify: v.boolean(),
  channel: v.optional(channelLabelV),
  reason: v.optional(customerNoticeSkipReasonValidator),
  /** Frase PT-BR do motivo ("o contato está marcado como não cliente"). */
  reasonLabel: v.optional(v.string()),
});

/**
 * "O cliente seria avisado?" para a folha de remarcar/cancelar/aprovar/recusar. `null` sem `agenda: edit`, módulo
 * desligado ou agendamento que o leitor não vê. `now` vem da tela (query sem relógio).
 */
export const getCustomerNoticePlan = query({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    action: v.union(v.literal("reschedule"), v.literal("cancel"), v.literal("approve"), v.literal("decline")),
    now: v.number(),
  },
  returns: v.union(v.null(), customerNoticePlanValidator),
  handler: async (ctx, args) => {
    // Leitor com a CARTEIRA aplicada (restrito = `seesAll: false` + escopo), como as outras leituras da agenda.
    const base = await resolveAgendaReader(ctx, args.organizationId, "edit");
    const reader = base ? await withMemberScope(ctx, base) : null;
    if (!reader || !(await isSchedulingOn(ctx, args.organizationId))) return null;
    const a = await ctx.db.get(args.appointmentId);
    if (!a || a.organizationId !== args.organizationId) return null;
    if (!(await appointmentVisibility(ctx, reader, await personResourceIdsOf(ctx, reader.member._id))(a))) return null;
    const plan = await planCustomerNotice(ctx, { appointment: a, event: eventForAction(args.action, a.status), now: args.now });
    return { ...plan, ...(plan.reason ? { reasonLabel: CUSTOMER_NOTICE_REASON_LABEL[plan.reason] } : {}) };
  },
});

export const noticePreviewValidator = v.object({
  serviceName: v.string(),
  rescheduled: v.string(),
  cancelled: v.string(),
  approved: v.string(),
  declined: v.string(),
  /** Pedido que venceu sem resposta (caso opcional, desligado por padrão). */
  expired: v.string(),
});

/**
 * Pré-visualização EXATA do que o cliente recebe (o mesmo `buildCustomerNoticeText` do envio), com um serviço da org e
 * horários de exemplo (amanhã 10:00 → depois de amanhã 14:00, no fuso da org). Só `agenda: manage`.
 */
export const previewNoticeTexts = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.union(v.null(), noticePreviewValidator),
  handler: async (ctx, args) => {
    const reader = await resolveAgendaReader(ctx, args.organizationId, "manage");
    if (!reader) return null;
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    const tz = assertValidTimezone(org.settings.timezone);
    const services = await ctx.db
      .query("schedServices")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(50);
    const serviceName = services.filter((s) => s.active).sort((x, y) => x.sortOrder - y.sortOrder)[0]?.name ?? "Atendimento";
    const today = localDateOf(args.now, tz);
    const from = atLocalMinutes(addLocalDays(today, 1), 600, tz);
    const to = atLocalMinutes(addLocalDays(today, 2), 840, tz);
    const base = { serviceName, now: args.now, tz };
    return {
      serviceName,
      rescheduled: buildCustomerNoticeText({ ...base, event: "rescheduled", startTime: to, previousStartTime: from }),
      cancelled: buildCustomerNoticeText({ ...base, event: "cancelled", startTime: from }),
      approved: buildCustomerNoticeText({ ...base, event: "approved", startTime: from }),
      declined: buildCustomerNoticeText({ ...base, event: "declined", startTime: from }),
      expired: buildCustomerNoticeText({ ...base, event: "expired", startTime: from }),
    };
  },
});

export const noticeRowValidator = v.object({
  event: customerNoticeEventValidator,
  status: v.union(v.literal("pending"), v.literal("sent"), v.literal("skipped")),
  /** Só em `status: "sent"` com a mensagem legível: entregue ao canal, recusada pelo canal ou ainda sem confirmação. */
  delivery: v.optional(deliveryValidator),
  reason: v.optional(customerNoticeSkipReasonValidator),
  reasonLabel: v.optional(v.string()),
  channel: v.optional(v.string()),
  createdAt: v.number(),
  decidedAt: v.optional(v.number()),
});

/**
 * Avisos do agendamento (painel: "Cliente avisado pelo WhatsApp" / "Cliente não avisado: …"). Até 5, mais recentes primeiro.
 * `delivery` (acertos): a linha grava `sent` no insert da mensagem; o canal pode recusar depois. `failed` = "não entregue".
 */
export const listForAppointment = query({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments") },
  returns: v.array(noticeRowValidator),
  handler: async (ctx, args) => {
    // Leitor com a CARTEIRA aplicada (restrito = `seesAll: false` + escopo), como as outras leituras da agenda.
    const base = await resolveAgendaReader(ctx, args.organizationId, "view_own");
    const reader = base ? await withMemberScope(ctx, base) : null;
    if (!reader || !(await isSchedulingOn(ctx, args.organizationId))) return [];
    const a = await ctx.db.get(args.appointmentId);
    if (!a || a.organizationId !== args.organizationId) return [];
    if (!(await appointmentVisibility(ctx, reader, await personResourceIdsOf(ctx, reader.member._id))(a))) return [];
    return await noticeRowsFor(ctx, reader, a);
  },
});

/**
 * Linhas da linha do tempo de avisos de UM agendamento (até 5, mais recentes primeiro), com `delivery`. O chamador JÁ conferiu
 * org, módulo e visibilidade (tela: `listForAppointment`; REST/MCP: `schedulingRest.internalGetAppointment`, mesmo núcleo).
 * `seesAll` falso (abaixo de `view_all` ou restrito pela carteira) troca o motivo que expõe o contato por um rótulo genérico.
 */
export async function noticeRowsFor(
  ctx: QueryCtx,
  reader: { seesAll: boolean },
  a: Doc<"schedAppointments">
): Promise<Array<typeof noticeRowValidator.type>> {
  const rows = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", a._id))
    .order("desc")
    .take(5);
  const mine = rows.filter((r) => r.organizationId === a.organizationId);
  const deliveries = await Promise.all(mine.map((r) => noticeDeliveryOf(ctx, r)));
  return mine.map((r, i) => ({
    event: r.event,
    status: r.status,
    ...(deliveries[i] !== undefined ? { delivery: deliveries[i] } : {}),
    // Abaixo de `view_all`, motivo que expõe algo do CONTATO (tipo, opt-out, número) vira "não avisado" genérico.
    ...(r.reason
      ? !reader.seesAll && CUSTOMER_NOTICE_CONTACT_DETAIL_REASONS.has(r.reason)
        ? { reasonLabel: "não foi possível avisar o cliente" }
        : { reason: r.reason, reasonLabel: CUSTOMER_NOTICE_REASON_LABEL[r.reason] }
      : {}),
    ...(r.channel ? { channel: r.channel } : {}),
    createdAt: r.createdAt,
    ...(r.decidedAt !== undefined ? { decidedAt: r.decidedAt } : {}),
  }));
}

export const customerAlreadyNotifiedValidator = v.object({
  event: customerNoticeEventValidator,
  sentAt: v.number(),
  conversationId: v.optional(v.id("conversations")),
});

/**
 * Contrato da prévia do DESFAZER (tela; o Copiloto usa o mesmo `customerAlreadyNotifiedFor`): o cliente já recebeu o aviso
 * do ato que o desfazer desfaria? O desfazer NUNCA avisa sozinho; com `customerAlreadyNotified`, a tela diz "O cliente já
 * recebeu o aviso de <evento>. Combine com ele pela conversa." `null` sem `agenda: edit`/módulo/visão; `{}` = não avisado.
 */
export const getUndoNoticeState = query({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments") },
  returns: v.union(v.null(), v.object({ customerAlreadyNotified: v.optional(customerAlreadyNotifiedValidator) })),
  handler: async (ctx, args) => {
    const base = await resolveAgendaReader(ctx, args.organizationId, "edit");
    const reader = base ? await withMemberScope(ctx, base) : null;
    if (!reader || !(await isSchedulingOn(ctx, args.organizationId))) return null;
    const a = await ctx.db.get(args.appointmentId);
    if (!a || a.organizationId !== args.organizationId) return null;
    if (!(await appointmentVisibility(ctx, reader, await personResourceIdsOf(ctx, reader.member._id))(a))) return null;
    const notified = await customerAlreadyNotifiedFor(ctx, a);
    return notified ? { customerAlreadyNotified: notified } : {};
  },
});
