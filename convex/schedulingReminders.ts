/**
 * Agenda v2 — lembrete ao CLIENTE antes do horário (melhorias B2, item 9). Funções finas; a regra mora em
 * `lib/schedReminder.ts` (puro: janelas pelo fuso da org, motivos, texto) e `lib/schedReminderOps.ts` (decisão e envio
 * idempotente). Docs: docs/architecture/agenda.md ("Lembrete ao cliente").
 *
 * Passada: `schedulingJobs.internalOutcomePendingOrg` (a HORÁRIA) agenda `internalRemindersOrg` SÓ para a org que ligou o
 * lembrete (com o aceite) e com o interruptor de emergência `AGENDA_REMINDERS_DISABLED` desligado: org sem lembrete = nenhuma
 * leitura a mais. A passada lê as faixas de início por `by_organization_and_status_and_start` (uma
 * faixa (janela × estado) por invocação, `.paginate()` em série), cada item numa subtransação (falha isolada, só o tipo do
 * erro no log) e para ao chegar nos tetos de tratados/lidos por passada.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, query, type QueryCtx } from "./_generated/server";
import { cronsDisabled } from "./lib/cronGuard";
import { modulesOf } from "./lib/orgModules";
import {
  buildReminderText,
  REMINDER_CONTACT_DETAIL_REASONS,
  REMINDER_REASON_LABEL,
  REMINDER_SCAN_PAGE,
  REMINDER_MAX_PAGES_PER_SCAN,
  REMINDERS_PER_ORG_PER_PASS,
  reminderDedupeKey,
  type ReminderKind,
  reminderKindValidator,
  reminderSkipReasonValidator,
  reminderWindows,
  remindersDisabledByEnv,
} from "./lib/schedReminder";
import { confirmPresenceFromReplyCore, REMINDER_STATUSES, sendReminderCore } from "./lib/schedReminderOps";
import { noticeDeliveryOf } from "./lib/schedCustomerNoticeOps";
import { deliveryValidator } from "./lib/schedCustomerNotice";
import { appointmentVisibility, isSchedulingOn, personResourceIdsOf, resolveAgendaReader, withMemberScope } from "./lib/schedRead";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { addLocalDays, assertValidTimezone, atLocalMinutes, localDateOf } from "./lib/schedTime";

const runValidator = v.object({
  /** Faixa (janela × estado) desta invocação; uma faixa por invocação, em série. */
  scanIndex: v.number(),
  cursor: v.union(v.string(), v.null()),
  /** Lembretes tratados (enviados ou registrados como não enviados) até aqui na cadeia. */
  handled: v.number(),
  /** Páginas já lidas NESTA faixa (zera ao trocar de faixa): o teto de páginas faz a cadeia terminar. */
  pages: v.number(),
});

/** Tick mais velho que isto (a cadeia atrasou, o scheduler travou) não envia mais: a próxima passada horária refaz. */
const STALE_TICK_MS = 30 * 60 * 1000;

/**
 * UMA org (agendada pela passada horária). Uma FAIXA (tipo × estado) por invocação, paginada (`.paginate()` uma por
 * função), com a continuação em série. Reler a mesma página é idempotente (a chave de idempotência está no envio). Quem já
 * tem linha em `schedReminders` é pulado ANTES da subtransação (uma leitura por índice).
 */
export const internalRemindersOrg = internalMutation({
  args: { organizationId: v.id("organizations"), now: v.number(), run: v.optional(runValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (cronsDisabled() || remindersDisabledByEnv()) return null;
    if (Date.now() - args.now > STALE_TICK_MS) return null;
    const org = await ctx.db.get(args.organizationId);
    if (!org || !modulesOf(org).scheduling) return null;
    const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).first();
    const rem = resolveSchedSettings(settingsDoc).reminders;
    if (!rem.enabled) return null;
    let tz: string;
    try {
      tz = assertValidTimezone(org.settings.timezone);
    } catch {
      return null; // fuso inválido: não envia, sem erro a cada hora
    }
    const windows = reminderWindows({ now: args.now, tz, dayBefore: rem.dayBefore, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore });
    const scans = windows.flatMap((w) => REMINDER_STATUSES.map((status) => ({ w, status })));
    const run = args.run ?? { scanIndex: 0, cursor: null, handled: 0, pages: 0 };
    if (run.scanIndex >= scans.length || run.handled >= REMINDERS_PER_ORG_PER_PASS) return null;
    const { w, status } = scans[run.scanIndex];

    const page = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_status_and_start", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", w.from).lte("startTime", w.to),
      )
      .paginate({ numItems: REMINDER_SCAN_PAGE, cursor: run.cursor });
    let handled = run.handled;
    const failed: string[] = [];
    const errorTypes = new Set<string>();
    for (const row of page.page) {
      if (handled >= REMINDERS_PER_ORG_PER_PASS) break;
      if (row.needsAttention) continue;
      // Barato: quem já tem a linha deste tipo não precisa de subtransação.
      const key = reminderDedupeKey({ appointmentId: row._id, partyKey: row.partyKey, startTime: row.startTime, kind: w.kind });
      const done = await ctx.db.query("schedReminders").withIndex("by_organization_and_dedupe_key", (q) => q.eq("organizationId", args.organizationId).eq("dedupeKey", key)).first();
      if (done) continue; // já lembrado: NÃO conta no teto de envios (a passada seguinte alcança os pendentes)
      try {
        const outcome: "sent" | "skipped" | "noop" = await ctx.runMutation(internal.schedulingReminders.internalReminderItem, {
          organizationId: args.organizationId,
          appointmentId: row._id,
          kind: w.kind,
          now: args.now,
        });
        if (outcome !== "noop") handled += 1;
      } catch (e) {
        failed.push(row._id);
        errorTypes.add(e instanceof ConvexError ? "ConvexError" : e instanceof Error ? e.name : typeof e);
      }
    }
    if (failed.length > 0) {
      // Sem dado pessoal: ids, contagem e o TIPO do erro. O item volta na próxima passada que ainda o cobre.
      console.error(`[sched-reminder-job] org=${args.organizationId} failed=${failed.length}/${page.page.length} errors=${[...errorTypes].join(",")} appointments=${failed.slice(0, 10).join(",")}`);
    }
    if (handled >= REMINDERS_PER_ORG_PER_PASS) {
      // O resto sai na passada seguinte (as já lembradas saem pelo índice). Só contagem e id da org: nada de dado pessoal.
      console.warn(`[sched-reminder-job] teto de ${REMINDERS_PER_ORG_PER_PASS} lembretes por passada atingido org=${args.organizationId} tratados=${handled}`);
      return null;
    }
    if (!page.isDone && run.pages + 1 >= REMINDER_MAX_PAGES_PER_SCAN) {
      console.warn(`[sched-reminder-job] teto de ${REMINDER_MAX_PAGES_PER_SCAN} páginas por faixa atingido org=${args.organizationId} tratados=${handled}`);
    }
    // Faixa esgotada ou no teto de páginas: passa para a próxima (zera as páginas); senão continua do cursor.
    const nextRun =
      page.isDone || run.pages + 1 >= REMINDER_MAX_PAGES_PER_SCAN
        ? { scanIndex: run.scanIndex + 1, cursor: null, pages: 0 }
        : { scanIndex: run.scanIndex, cursor: page.continueCursor, pages: run.pages + 1 };
    if (nextRun.scanIndex < scans.length) {
      await ctx.scheduler.runAfter(0, internal.schedulingReminders.internalRemindersOrg, { organizationId: args.organizationId, now: args.now, run: { ...nextRun, handled } });
    }
    return null;
  },
});

/** Um lembrete (subtransação da passada): se lançar, as escritas parciais dele desfazem sem derrubar a página. */
export const internalReminderItem = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), kind: reminderKindValidator, now: v.number() },
  returns: v.union(v.literal("sent"), v.literal("skipped"), v.literal("noop")),
  handler: async (ctx, args) => {
    // Interruptor de emergência e tick velho (a cadeia atrasou): nada sai. O envio também confere o interruptor.
    if (cronsDisabled() || remindersDisabledByEnv() || Date.now() - args.now > STALE_TICK_MS) return "noop";
    return await sendReminderCore(ctx, args);
  },
});

/**
 * Bloco 3: a resposta do cliente ao lembrete com a pergunta canônica. Agendada por `conversations.internalReceiveMessage` SÓ quando a
 * leitura (`planPresenceConfirm`) já disse que confirma; nesse caso o recebimento NÃO enfileira o Atendente para esta mensagem. Aqui
 * tudo é relido numa SUBTRANSAÇÃO (`internalConfirmPresenceAttempt`): a equipe pode ter cancelado/remarcado no intervalo. Se não
 * confirmou (ou lançou), a mensagem volta ao fluxo normal: o Atendente é enfileirado como seria (`enqueueAi`).
 */
export const internalConfirmPresenceFromReply = internalMutation({
  args: { organizationId: v.id("organizations"), messageId: v.id("messages"), enqueueAi: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    let outcome: string;
    try {
      outcome = await ctx.runMutation(internal.schedulingReminders.internalConfirmPresenceAttempt, { organizationId: args.organizationId, messageId: args.messageId });
    } catch (e) {
      // Só ids e o tipo do erro (nunca o texto do cliente).
      console.error(`[sched-presence] org=${args.organizationId} message=${args.messageId} error=${e instanceof ConvexError ? "ConvexError" : e instanceof Error ? e.name : typeof e}`);
      outcome = "error";
    }
    // O cliente ouviu a resposta do servidor (confirmado agora, já confirmado pela equipe, ou resposta já dada): a IA não responde a este
    // "sim". Qualquer outro resultado (não confirmou, confirmou sem conseguir responder na mesma conversa, erro) segue ao Atendente.
    if (outcome !== "confirmed" && outcome !== "already_confirmed" && outcome !== "already_replied" && args.enqueueAi) {
      await ctx.scheduler.runAfter(0, internal.attendant.internalEnqueueFromInbound, { messageId: args.messageId });
    }
    return null;
  },
});

/** Subtransação da confirmação: se lançar, as escritas parciais desfazem e o chamador devolve a mensagem ao Atendente. */
export const internalConfirmPresenceAttempt = internalMutation({
  args: { organizationId: v.id("organizations"), messageId: v.id("messages") },
  returns: v.union(
    v.literal("confirmed"),
    v.literal("already_confirmed"),
    v.literal("already_replied"),
    v.literal("confirmed_no_reply"),
    v.literal("not_an_answer"),
    v.literal("off"),
    v.literal("not_a_reply_to_prompt"),
    v.literal("not_eligible"),
  ),
  handler: async (ctx, args) => {
    return await confirmPresenceFromReplyCore(ctx, { ...args, now: Date.now() });
  },
});

export const reminderPreviewValidator = v.object({ serviceName: v.string(), dayBefore: v.string(), hoursBefore: v.string() });

/**
 * Pré-visualização EXATA do que o cliente recebe (o mesmo `buildReminderText`): um serviço da org, amanhã 10:00 (véspera) e
 * hoje 15:00 (N horas antes), no fuso da org. Só `agenda: manage`.
 */
export const previewReminderTexts = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.union(v.null(), reminderPreviewValidator),
  handler: async (ctx, args) => {
    const reader = await resolveAgendaReader(ctx, args.organizationId, "manage");
    if (!reader) return null;
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    const tz = assertValidTimezone(org.settings.timezone);
    const services = await ctx.db.query("schedServices").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).take(50);
    const serviceName = services.filter((s) => s.active).sort((x, y) => x.sortOrder - y.sortOrder)[0]?.name ?? "Atendimento";
    const today = localDateOf(args.now, tz);
    // Bloco 3: com a confirmação por resposta ligada, a prévia mostra a pergunta canônica no fim (horário de uma pessoa).
    const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).first();
    const presencePrompt = resolveSchedSettings(settingsDoc).reminders.confirmByReply;
    const base = { serviceName, firstName: "Ana", now: args.now, tz, ...(presencePrompt ? { presencePrompt: true } : {}) };
    return {
      serviceName,
      dayBefore: buildReminderText({ ...base, kind: "day_before", startTime: atLocalMinutes(addLocalDays(today, 1), 600, tz) }),
      hoursBefore: buildReminderText({ ...base, kind: "hours_before", startTime: atLocalMinutes(today, 900, tz) }),
    };
  },
});

export const reminderRowValidator = v.object({
  kind: reminderKindValidator,
  status: v.union(v.literal("sent"), v.literal("skipped")),
  /** Só em `status: "sent"` com a mensagem legível: `failed` = o canal recusou ("não entregue"). */
  delivery: v.optional(deliveryValidator),
  reason: v.optional(reminderSkipReasonValidator),
  reasonLabel: v.optional(v.string()),
  channel: v.optional(v.string()),
  createdAt: v.number(),
});

/** Lembretes do agendamento para a linha do tempo ("Cliente lembrado pelo WhatsApp" / "Cliente não lembrado: …"). Até 5. */
export const listForAppointment = query({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments") },
  returns: v.array(reminderRowValidator),
  handler: async (ctx, args) => {
    const reader = await resolveAgendaReader(ctx, args.organizationId, "view_own");
    if (!reader || !(await isSchedulingOn(ctx, args.organizationId))) return [];
    const a = await ctx.db.get(args.appointmentId);
    if (!a || a.organizationId !== args.organizationId) return [];
    // Mesma regra das telas (inclui a carteira por responsável): o restrito não vê lembrete de agendamento que não vê.
    const scoped = await withMemberScope(ctx, reader);
    if (!(await appointmentVisibility(ctx, scoped, await personResourceIdsOf(ctx, reader.member._id))(a))) return [];
    return await reminderRowsFor(ctx, scoped, a);
  },
});

/**
 * Linhas da linha do tempo de lembretes de UM agendamento (até 5, com o lembrete do grupo no mesmo horário), com `delivery`.
 * O chamador JÁ conferiu org, módulo e visibilidade (tela: `listForAppointment`; REST/MCP: `schedulingRest.internalGetAppointment`).
 */
export async function reminderRowsFor(
  ctx: QueryCtx,
  reader: { seesAll: boolean },
  a: Doc<"schedAppointments">
): Promise<Array<typeof reminderRowValidator.type>> {
  const own = await ctx.db.query("schedReminders").withIndex("by_appointment", (q) => q.eq("appointmentId", a._id)).order("desc").take(5);
  // Acompanhante enxerga o lembrete do grupo (a linha fica no titular): busca pela chave do grupo, no mesmo horário.
  const groupKey = a.partyKey;
  const party = groupKey
    ? (await ctx.db.query("schedReminders").withIndex("by_organization_and_group_key", (q) => q.eq("organizationId", a.organizationId).eq("groupKey", groupKey)).order("desc").take(10)).filter(
        (r) => r.startTime === a.startTime
      )
    : [];
  const seen = new Set<string>();
  const rows = [...own, ...party]
    .filter((r) => (seen.has(r._id) ? false : (seen.add(r._id), true)))
    .sort((x, y) => y.createdAt - x.createdAt)
    .slice(0, 5);
  const mine = rows.filter((r) => r.organizationId === a.organizationId);
  const deliveries = await Promise.all(mine.map((r) => noticeDeliveryOf(ctx, r)));
  return mine
    .map((r, i) => {
      const reason = r.reason && (REMINDER_REASON_LABEL as Record<string, string>)[r.reason] ? (r.reason as keyof typeof REMINDER_REASON_LABEL) : undefined;
      return {
        kind: r.kind as ReminderKind,
        status: r.status,
        ...(deliveries[i] !== undefined ? { delivery: deliveries[i] } : {}),
        ...(reason
          ? !reader.seesAll && REMINDER_CONTACT_DETAIL_REASONS.has(reason)
            ? { reasonLabel: "não foi possível lembrar o cliente" }
            : { reason, reasonLabel: REMINDER_REASON_LABEL[reason] }
          : {}),
        ...(r.channel ? { channel: r.channel } : {}),
        createdAt: r.createdAt,
      };
    });
}

