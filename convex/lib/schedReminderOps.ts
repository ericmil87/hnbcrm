/**
 * Agenda v2 — lembrete ao cliente (melhorias B2, item 9): decisão e envio de UM lembrete. Reaproveita do aviso ao cliente (#227)
 * só as peças estáveis: `resolveCustomerChannel` (conversa apta + elegibilidade: não é cliente, opt-out, sem identidade,
 * grupo, janela de 24 h, conector) e a porta de saída `scheduleOutboundDispatch`. Nada da fila/fusão do aviso é usado.
 *
 * IDEMPOTÊNCIA: a linha `schedReminders` (chave `reminderDedupeKey`) nasce NA MESMA transação que grava a mensagem e agenda
 * o despacho; quem acha a linha não faz nada. Dois jobs, continuação reexecutada ou retry de OCC = no máximo um lembrete
 * de cada tipo (a leitura da chave entra no conjunto de leitura da transação: a segunda a confirmar re-executa e acha a linha).
 *
 * A mensagem sai como a do aviso: saída da EMPRESA (`senderType: "human"`, sem `senderId`) com `metadata.schedNotice`
 * (o Atendente a ignora no `humano_respondeu` e no follow-up, a interpretação do C1 também; não conta como primeira resposta,
 * não pausa nem assume a conversa). Este arquivo escreve só `schedReminders`, mensagens e conversa: nunca em agendamentos
 * (guard `schedulingPort.test.ts`).
 *
 * Janela de segundos: a revalidação e a mensagem saem na MESMA transação; o despacho ao bridge é do #227 e não tem gancho de
 * revalidação. FALHA FECHADA: se a conversa escolhida por `resolveCustomerChannel` é da API oficial (ou Instagram/Messenger),
 * grava `official_api_not_supported` sem procurar outra conversa por QR code do mesmo contato.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { AppointmentId } from "./schedBookingOps";
import { lastMessagePatchForId } from "./conversationListFields";
import { getLeadRef } from "./leadRef";
import { withMessageSearch } from "./messageSearch";
import { modulesOf } from "./orgModules";
import { scheduleOutboundDispatch } from "./outboundDispatch";
import { outboundBlockedFor } from "./readOnly";
import { appointmentLabel } from "./schedBookingEffects";
import { resolveCustomerChannel } from "./schedCustomerNoticeOps";
import {
  buildReminderText,
  ACTIVE_HOURS_MIN,
  isActiveHour,
  isLastChance,
  REMINDER_KIND_LABEL,
  REMINDER_RETRYABLE_REASONS,
  REMINDER_REASON_LABEL,
  REMINDER_SKIP_REASONS,
  reminderDedupeKey,
  reminderMoment,
  type ReminderKind,
  type ReminderSkipReason,
  reminderWindows,
  remindersDisabledByEnv,
} from "./schedReminder";
import { readPartyAppointments } from "./schedRead";
import { resolveSchedSettings } from "./schedSettingsDefaults";
import { assertValidTimezone, localDateOf, minutesOfDay } from "./schedTime";
import { scheduleWebhookEvent } from "./webhookDispatch";

/** Tamanho máximo de um grupo lido pelo índice `by_organization_and_partyKey`. */
const PARTY_SCAN = 50;
/** Estados que recebem lembrete (`pending_approval`, cancelado, faltou, atendido, remarcado e chegou ficam de fora). */
export const REMINDER_STATUSES = ["scheduled", "confirmed"] as const;
const isReminderStatus = (s: string) => (REMINDER_STATUSES as readonly string[]).includes(s);

export type ReminderOutcome = "sent" | "skipped" | "noop";

function asReminderReason(reason: string): ReminderSkipReason {
  return (REMINDER_SKIP_REASONS as readonly string[]).includes(reason) ? (reason as ReminderSkipReason) : "channel_unsupported";
}

/**
 * Decide e envia o lembrete `kind` do agendamento. Reconfere TUDO agora (interruptor global, módulo, aceite, tipo ligado,
 * estado, faixa de início da passada, grupo, modo leitura, contato e canal). Só o conector por QR code (`bridge`) envia.
 */
export async function sendReminderCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; appointmentId: AppointmentId; kind: ReminderKind; now: number }
): Promise<ReminderOutcome> {
  const { organizationId, kind, now } = args;
  if (remindersDisabledByEnv()) return "noop";
  const org = await ctx.db.get(organizationId);
  if (!org || !modulesOf(org).scheduling) return "noop";
  const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();
  const rem = resolveSchedSettings(settingsDoc).reminders;
  if (!rem.enabled) return "noop";
  if (kind === "day_before" ? !rem.dayBefore : rem.hoursBefore === undefined) return "noop";

  const appt = await ctx.db.get(args.appointmentId);
  if (!appt || appt.organizationId !== organizationId || !isReminderStatus(appt.status) || appt.needsAttention) return "noop";
  let tz: string;
  try {
    tz = assertValidTimezone(org.settings.timezone);
  } catch {
    return "noop"; // fuso inválido: não envia e não grava (a configuração da org é que precisa de conserto)
  }
  const win = reminderWindows({ now, tz, dayBefore: rem.dayBefore, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore }).find(
    (w) => w.kind === kind && appt.startTime >= w.from && appt.startTime <= w.to
  );
  if (!win) return "noop"; // inclui o horário de silêncio (08:00-21:00): a próxima passada ativa pega

  // Grupo: UM lembrete para o titular (quem tem contato), citando quantas pessoas. Acompanhante sem contato: nada.
  let titular = appt;
  let size = 1;
  if (appt.partyKey) {
    const partyKey = appt.partyKey;
    const rows = await readPartyAppointments(ctx, organizationId, partyKey, PARTY_SCAN);
    const party = rows.filter((r) => r.startTime === appt.startTime && isReminderStatus(r.status) && !r.needsAttention);
    titular = party.find((r) => r.contactId !== undefined) ?? appt;
    size = Math.max(1, party.length);
  }
  const dedupeKey = reminderDedupeKey({ appointmentId: titular._id, partyKey: appt.partyKey, startTime: appt.startTime, kind });
  const existing = await ctx.db.query("schedReminders").withIndex("by_organization_and_dedupe_key", (q) => q.eq("organizationId", organizationId).eq("dedupeKey", dedupeKey)).first();
  if (existing) return "noop";

  const base = {
    organizationId,
    appointmentId: titular._id,
    kind,
    dedupeKey,
    ...(appt.partyKey ? { groupKey: appt.partyKey } : {}),
    startTime: appt.startTime,
    createdAt: now,
  };
  const audit = async (sent: boolean, reminderId: Id<"schedReminders">, extra: { reason?: ReminderSkipReason; channel?: string; conversationId?: Id<"conversations"> }) => {
    const what = REMINDER_KIND_LABEL[kind];
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: "schedAppointment",
      entityId: titular._id,
      action: "update",
      actorType: "system",
      metadata: {
        via: "reminder",
        statusChange: false,
        reminderId,
        reminder: { sent, kind, ...(extra.reason ? { reason: extra.reason } : {}), ...(extra.conversationId ? { conversationId: extra.conversationId } : {}), ...(extra.channel ? { channel: extra.channel } : {}) },
      },
      description: sent ? `Cliente lembrado pelo ${extra.channel ?? "WhatsApp"} (${what})` : `Cliente não lembrado (${what}): ${REMINDER_REASON_LABEL[extra.reason ?? "channel_unsupported"]}`,
      severity: "low",
      createdAt: now,
    });
  };
  const skip = async (reason: ReminderSkipReason): Promise<ReminderOutcome> => {
    // Falha passageira (canal caído, modo leitura) com outra passada pela frente: sem linha, tenta de novo.
    if (
      REMINDER_RETRYABLE_REASONS.has(reason) &&
      !isLastChance({ kind, mode: win.mode, now, startTime: appt.startTime, tz, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore })
    ) {
      return "noop";
    }
    const id = await ctx.db.insert("schedReminders", { ...base, status: "skipped", reason });
    await audit(false, id, { reason });
    return "skipped";
  };

  const moment = reminderMoment({ kind, startTime: appt.startTime, tz, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore });
  // Um lembrete por horário: o OUTRO tipo já saiu (leitura exata pela chave, sem varredura).
  const otherKind: ReminderKind = kind === "day_before" ? "hours_before" : "day_before";
  const other = await ctx.db
    .query("schedReminders")
    .withIndex("by_organization_and_dedupe_key", (q) =>
      q.eq("organizationId", organizationId).eq("dedupeKey", reminderDedupeKey({ appointmentId: titular._id, partyKey: appt.partyKey, startTime: appt.startTime, kind: otherKind }))
    )
    .first();
  // Um lembrete por horário: o outro tipo já saiu. Exceção: o "horas antes" no DIA do atendimento (texto "hoje").
  if (other && other.status === "sent" && !(kind === "hours_before" && localDateOf(now, tz) === localDateOf(appt.startTime, tz))) return await skip("already_reminded");
  if (titular.createdAt > moment) return await skip("booked_after_reminder_time");
  // Nada retroativo: o momento já tinha passado quando o lembrete foi ligado/alterado.
  const from = kind === "day_before" ? rem.dayBeforeFrom : rem.hoursBeforeFrom;
  if (from !== undefined && moment < from) return await skip("before_activation");
  // "N horas antes" com o momento no silêncio só envia na passada `shift` (a última ativa antes dele); numa normal já passou.
  // Exceção: momento entre 07:00 e 08:00 (a passada deslocada não o cobre): a primeira passada da manhã manda.
  if (kind === "hours_before" && win.mode === "normal" && !isActiveHour(moment, tz)) {
    const mm = minutesOfDay(moment, tz);
    if (!(mm >= ACTIVE_HOURS_MIN.from - 60 && mm < ACTIVE_HOURS_MIN.from)) return await skip("quiet_hours");
  }
  if (outboundBlockedFor(org, now)) return await skip("plan_readonly");
  const ch = await resolveCustomerChannel(ctx, { org, contactId: titular.contactId, conversationId: titular.conversationId, now });
  if (!ch.ok) return await skip(asReminderReason(ch.reason));
  // Só o conector por QR code (bridge): fora da janela de 24 h a API oficial exigiria template (não nesta rodada).
  if (ch.transport !== "bridge") return await skip("official_api_not_supported");

  const contact = titular.contactId ? await ctx.db.get(titular.contactId) : null;
  const content = buildReminderText({
    kind,
    ...(contact?.firstName ? { firstName: contact.firstName } : {}),
    serviceName: appt.serviceName,
    startTime: appt.startTime,
    partySize: size,
    now,
    tz,
  });
  const conversation: Doc<"conversations"> = ch.conversation;
  const messageId = await ctx.db.insert(
    "messages",
    withMessageSearch({
      organizationId: conversation.organizationId,
      conversationId: conversation._id,
      leadId: conversation.leadId,
      direction: "outbound",
      senderType: "human",
      content,
      contentType: "text",
      isInternal: false,
      metadata: { schedNotice: { event: `reminder_${kind}`, appointmentId: titular._id }, scheduled: true },
      createdAt: now,
    })
  );
  await ctx.db.patch(conversation._id, {
    lastMessageAt: now,
    messageCount: conversation.messageCount + 1,
    updatedAt: now,
    // Como o aviso: não é resposta da equipe; se a última mensagem era do cliente, a prévia/direção da lista não muda.
    ...(conversation.lastMessageDirection === "inbound" ? {} : await lastMessagePatchForId(ctx, conversation, messageId)),
  });
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead && lead.organizationId === conversation.organizationId) {
    await ctx.db.patch(lead._id, { lastActivityAt: now, updatedAt: now });
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: lead._id,
      type: "message_sent",
      actorType: "system",
      content: `Cliente lembrado pelo ${ch.channel}: horário ${appointmentLabel(titular, tz)}`,
      metadata: { conversationId: conversation._id, appointmentId: titular._id, schedNotice: true },
      createdAt: now,
    });
  }
  await scheduleWebhookEvent(ctx, {
    organizationId: conversation.organizationId,
    event: "message.sent",
    payload: {
      messageId,
      conversationId: conversation._id,
      ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
      channel: conversation.channel,
      senderType: "human",
      automated: "agenda_reminder",
    },
  });
  await scheduleOutboundDispatch(ctx, conversation, messageId, { org });
  const reminderId = await ctx.db.insert("schedReminders", { ...base, status: "sent", conversationId: conversation._id, messageId, channel: ch.channel });
  await audit(true, reminderId, { channel: ch.channel, conversationId: conversation._id });
  return "sent";
}
