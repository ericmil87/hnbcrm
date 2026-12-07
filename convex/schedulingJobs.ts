/**
 * Agenda v2 (A4): job horário "sem desfecho". Para cada org com o módulo `scheduling` ligado:
 *  1. marca `outcomePendingSince` nos agendamentos `scheduled|confirmed|checked_in` cujo `endTime`
 *     passou há mais que a folga (`schedSettings.outcome.graceMin`, default 120 min), SÓ pela porta
 *     (`markOutcomePendingCore`). Nunca muda status, nunca solta alocação, nunca fala com o cliente
 *     (falta NUNCA é automática);
 *  1b. (A3e, só na passada diária) propostas `pending_approval` cujo horário já passou: marca
 *     `needsAttention: proposal_expired` e solta a alocação (`expireProposalCore`); NÃO cancela;
 *  2. a partir da hora local configurada (default 8h), uma vez por dia local, avisa a equipe de
 *     quantos atendimentos de ONTEM seguem sem desfecho (`lib/schedOutcomeNotice.ts`). Pendências mais
 *     antigas aparecem na fila, não em novo aviso.
 *
 * Custo por execução: o tick pagina `organizations.by_scheduling_module` (campo aninhado
 * `settings.modules.scheduling`, `eq(true)`): ZERO orgs com o módulo = zero documentos lidos; com N
 * orgs = N documentos por hora. Cada org: 1 mutation que lê a org, 1 `schedSettings` e 1 carimbo
 * (`schedJobState`) UMA vez e lê cada status com `.take(100 + 1)` (`.take` pode repetir; só `.paginate()` é uma
 * por função): caso comum = 1 invocação por org por hora. Só o status que passa de 100 linhas continua, em
 * série, por invocações paginadas agendadas (uma paginação e um status por invocação, contexto nos args). Falha por item é isolada, contada e registrada (`console.error` sem dado pessoal). A passada horária olha só
 * `startTime ∈ [agora − folga − 1 dia, agora − folga]`; a varredura de 14 dias roda 1 vez por dia, junto
 * do aviso. `cronsDisabled()` primeiro em todas as funções. Este arquivo só LÊ `schedAppointments` (as escritas passam pela porta).
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { cronsDisabled } from "./lib/cronGuard";
import { modulesOf } from "./lib/orgModules";
import { safeTimezone } from "./lib/promptDateTime";
import { expireProposalCore, markOutcomePendingCore, PROPOSAL_EXPIRED_CODE } from "./lib/schedBookingOps";
import { OUTCOME_LOOKBACK_DAYS, OUTCOME_NOTICE_CAP, OUTCOME_ORG_PAGE, OUTCOME_SCAN_PAGE } from "./lib/schedConstants";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { AWAITING_OUTCOME_STATUSES } from "./lib/schedStatus";
import { loadOutcomeNoticeStamp, noticeAlreadySent, sendOutcomePendingNotice } from "./lib/schedOutcomeNotice";
import { addLocalDays, dayBounds, localDateOf, minutesOfDay } from "./lib/schedTime";

const DAY_MS = 24 * 60 * 60 * 1000;

const runValidator = v.object({
  graceMin: v.number(),
  /** Passada diária: olha 14 dias (e depois avisa). Senão, só a janela de 1 dia atrás da folga. */
  full: v.boolean(),
  noticeDue: v.boolean(),
  /** Continuação paginada: status atual, cursor e os status que ainda faltam depois dele (em série). */
  statusIndex: v.number(),
  cursor: v.union(v.string(), v.null()),
  /** Opcional: continuação agendada pela versão antiga não trazia; ali significava "este status e todos os seguintes". */
  overflow: v.optional(v.array(v.number())),
});

/** Cron: uma página de orgs COM o módulo (índice aninhado); agenda 1 mutation por org e a próxima página. */
export const internalOutcomePendingTick = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return null;
    const now = args.now ?? Date.now();
    const page = await ctx.db
      .query("organizations")
      .withIndex("by_scheduling_module", (q) => q.eq("settings.modules.scheduling", true))
      .paginate({ numItems: OUTCOME_ORG_PAGE, cursor: args.cursor ?? null });
    for (const org of page.page) {
      await ctx.scheduler.runAfter(0, internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: org._id, now });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.schedulingJobs.internalOutcomePendingTick, { cursor: page.continueCursor, now });
    }
    return null;
  },
});

/**
 * UMA org. Sem `run` é a primeira chamada: lê org, configuração e carimbo uma vez, decide a passada e lê
 * CADA status com `.take(OUTCOME_SCAN_PAGE + 1)` (`.take` pode repetir; só `.paginate()` é uma por função),
 * processando até OUTCOME_SCAN_PAGE de cada. Caso comum = 1 invocação por org por hora. Só o status que
 * passou do teto vira continuação PAGINADA a partir de `cursor: null`; as continuações correm EM SÉRIE
 * (`run.overflow` = status que ainda faltam depois do atual), uma paginação e um status por invocação, e o
 * aviso diário sai da última da cadeia (ou da primeira chamada, se nada passou do teto). Reler a primeira
 * página é idempotente: já marcados saem por `outcomePendingSince`, propostas já vencidas por
 * `needsAttention` e pelo próprio núcleo.
 */
export const internalOutcomePendingOrg = internalMutation({
  args: { organizationId: v.id("organizations"), now: v.number(), run: v.optional(runValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return null;
    const run = args.run;
    let graceMin: number;
    let full: boolean;
    let noticeDue: boolean;
    if (!run) {
      const org = await ctx.db.get(args.organizationId);
      if (!org || !modulesOf(org).scheduling) return null;
      const settingsDoc = await ctx.db
        .query("schedSettings")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .first();
      const { graceMin: g, noticeHour } = resolveSchedSettings(settingsDoc).outcome;
      const tz = safeTimezone(org.settings.timezone);
      const hour = Math.floor(minutesOfDay(args.now, tz) / 60);
      const { lastDate } = await loadOutcomeNoticeStamp(ctx, args.organizationId);
      noticeDue = hour >= noticeHour && !noticeAlreadySent(lastDate, localDateOf(args.now, tz));
      graceMin = g;
      full = noticeDue;
    } else {
      ({ graceMin, full, noticeDue } = run);
    }
    const graceMs = graceMin * 60 * 1000;
    const from = full ? args.now - OUTCOME_LOOKBACK_DAYS * DAY_MS : args.now - graceMs - DAY_MS;
    // A3e: depois dos status "sem desfecho", na passada diária, as propostas `pending_approval` com horário vencido.
    const scanStatuses = full ? [...AWAITING_OUTCOME_STATUSES, "pending_approval" as const] : AWAITING_OUTCOME_STATUSES;
    type ScanStatus = (typeof scanStatuses)[number];
    const scan = (status: ScanStatus) =>
      ctx.db.query("schedAppointments").withIndex("by_organization_and_status_and_start", (q) => {
        const base = q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", from);
        return status === "pending_approval" ? base.lt("startTime", args.now) : base.lte("startTime", args.now - graceMs);
      });
    // Falha por item: o item que lança é pulado e contado; só o TIPO do erro vai ao log (a mensagem pode ter dado pessoal).
    const processRows = async (status: ScanStatus, rows: Doc<"schedAppointments">[]) => {
      const failedIds: Id<"schedAppointments">[] = [];
      const errorTypes = new Set<string>();
      for (const appt of rows) {
        try {
          if (status === "pending_approval") {
            if (appt.needsAttention?.code === PROPOSAL_EXPIRED_CODE) continue;
            // `expireProposalCore` faz várias escritas: só uma subtransação (`runMutation`) desfaz as parciais ao lançar.
            const _expired: boolean = await ctx.runMutation(internal.schedulingJobs.internalExpireProposalItem, {
              organizationId: args.organizationId,
              appointmentId: appt._id,
              now: args.now,
            });
            void _expired;
            continue;
          }
          if (appt.outcomePendingSince !== undefined) continue;
          // `markOutcomePendingCore` só escreve no FIM (um `patch` idempotente de um campo): o catch basta; se algo
          // lançasse depois dele, a marca ficaria gravada (resultado desejado) e o item só seria contado como falha.
          await markOutcomePendingCore(ctx, { organizationId: args.organizationId, appointmentId: appt._id, graceMs, now: args.now });
        } catch (e) {
          failedIds.push(appt._id);
          errorTypes.add(e instanceof ConvexError ? "ConvexError" : e instanceof Error ? e.name : typeof e);
        }
      }
      if (failedIds.length > 0) {
        // Sem dado pessoal: ids de org/agendamento, contagem e tipo do erro. O item volta na próxima passada que o cobre
        // (horária para a janela de 1 dia; diária para propostas e para os 14 dias).
        console.error(
          `[sched-outcome-job] org=${args.organizationId} status=${status} failed=${failedIds.length}/${rows.length} errors=${[...errorTypes].join(",")} appointments=${failedIds.slice(0, 10).join(",")}`,
        );
      }
    };
    const schedule = (next: { statusIndex: number; cursor: string | null; overflow: number[] }) =>
      ctx.scheduler.runAfter(0, internal.schedulingJobs.internalOutcomePendingOrg, {
        organizationId: args.organizationId,
        now: args.now,
        run: { graceMin, full, noticeDue, ...next },
      });

    if (!run) {
      const overflow: number[] = [];
      for (let i = 0; i < scanStatuses.length; i++) {
        const rows = await scan(scanStatuses[i]).take(OUTCOME_SCAN_PAGE + 1);
        await processRows(scanStatuses[i], rows.slice(0, OUTCOME_SCAN_PAGE));
        if (rows.length > OUTCOME_SCAN_PAGE) overflow.push(i);
      }
      if (overflow.length > 0) {
        await schedule({ statusIndex: overflow[0], cursor: null, overflow: overflow.slice(1) });
        return null;
      }
    } else if (run.statusIndex < scanStatuses.length) {
      // Continuação: UMA paginação, de UM status.
      const i = run.statusIndex;
      const overflow = run.overflow ?? Array.from({ length: Math.max(0, scanStatuses.length - i - 1) }, (_, k) => i + 1 + k);
      const page = await scan(scanStatuses[i]).paginate({ numItems: OUTCOME_SCAN_PAGE, cursor: run.cursor });
      await processRows(scanStatuses[i], page.page);
      if (!page.isDone) {
        await schedule({ statusIndex: i, cursor: page.continueCursor, overflow });
        return null;
      }
      if (overflow.length > 0) {
        await schedule({ statusIndex: overflow[0], cursor: null, overflow: overflow.slice(1) });
        return null;
      }
    }
    if (noticeDue) {
      await ctx.scheduler.runAfter(0, internal.schedulingJobs.internalOutcomePendingNotice, {
        organizationId: args.organizationId,
        now: args.now,
      });
    }
    return null;
  },
});

/** Uma proposta vencida (subtransação do job diário): se lança, as escritas parciais dela desfazem sem derrubar a página. */
export const internalExpireProposalItem = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return false;
    return await expireProposalCore(ctx, args);
  },
});

/** Aviso diário de UMA org: conta os de ontem (já marcados) e avisa a equipe, no máximo uma vez por dia local. */
export const internalOutcomePendingNotice = internalMutation({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.object({ count: v.number(), notified: v.number(), skipped: v.boolean() }),
  handler: async (ctx, args) => {
    const skipped = { count: 0, notified: 0, skipped: true };
    if (cronsDisabled()) return skipped;
    const org = await ctx.db.get(args.organizationId);
    if (!org || !modulesOf(org).scheduling) return skipped;
    const tz = safeTimezone(org.settings.timezone);
    const todayKey = localDateOf(args.now, tz);
    const { lastDate } = await loadOutcomeNoticeStamp(ctx, args.organizationId);
    if (noticeAlreadySent(lastDate, todayKey)) return skipped;
    const yesterdayKey = addLocalDays(todayKey, -1);
    const { start, end } = dayBounds(yesterdayKey, tz);
    let total = 0;
    for (const status of AWAITING_OUTCOME_STATUSES) {
      const rows = await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) =>
          q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", start).lt("startTime", end),
        )
        .take(OUTCOME_NOTICE_CAP + 1);
      total += rows.filter((r) => r.outcomePendingSince !== undefined).length;
    }
    const notified = await sendOutcomePendingNotice(ctx, {
      organization: org,
      todayKey,
      yesterdayKey,
      count: Math.min(total, OUTCOME_NOTICE_CAP),
      capped: total > OUTCOME_NOTICE_CAP,
      now: args.now,
    });
    return { count: Math.min(total, OUTCOME_NOTICE_CAP), notified, skipped: false };
  },
});
