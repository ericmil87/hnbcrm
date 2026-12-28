/**
 * Agenda v2 (A4): job horário "sem desfecho". Para cada org com o módulo `scheduling` ligado:
 *  1. marca `outcomePendingSince` nos agendamentos `scheduled|confirmed|checked_in` cujo `endTime`
 *     passou há mais que a folga (`schedSettings.outcome.graceMin`, default 120 min), SÓ pela porta
 *     (`markOutcomePendingCore`). Nunca muda status, nunca solta alocação, nunca fala com o cliente
 *     (falta NUNCA é automática);
 *  1b. (A3e, só na passada diária) propostas `pending_approval` cujo horário já passou: marca
 *     `needsAttention: proposal_expired` e solta a alocação (`expireProposalCore`); NÃO cancela;
 *  1c. (melhorias B2, só com `schedSettings.approval.holdHours`, TODA hora) propostas `pending_approval` de horário
 *     FUTURO que esperaram o prazo (desde a criação ou da última mudança de status) vencem pelo mesmo núcleo, com o motivo
 *     `hold_expired` na auditoria. Faixa lida: `by_organization_and_status_and_start`, `startTime >= agora` (os pendentes
 *     futuros da org; os já vencidos que a equipe ainda não recusou são relidos e pulados), com o mesmo teto/continuação.
 *     Sem prazo configurado = nenhuma leitura a mais. Cada passada que venceu algo avisa a equipe UMA vez, com a contagem;
 *     Com o prazo do sinal ligado (`deposit`), a mesma faixa é a rede das tarefas de `schedulingDeposit` que se perderam;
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
import { expireProposalCore, isDepositOverdue, markOutcomePendingCore, PROPOSAL_EXPIRED_CODE, proposalHoldSince } from "./lib/schedBookingOps";
import { notifyProposalsExpired, professionalMemberIds } from "./lib/schedApprovalNotify";
import { OUTCOME_LOOKBACK_DAYS, OUTCOME_NOTICE_CAP, OUTCOME_ORG_PAGE, OUTCOME_SCAN_PAGE } from "./lib/schedConstants";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { AWAITING_OUTCOME_STATUSES } from "./lib/schedStatus";
import { remindersDisabledByEnv } from "./lib/schedReminder";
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
  /** Prazo do pedido sem resposta (horas), lido na primeira invocação; ausente = sem prazo (e, em continuação antiga, sem a varredura do prazo). */
  holdHours: v.optional(v.number()),
  /** Quando o prazo foi LIGADO (`approval.holdFrom`): o prazo conta de `max(pedido, holdFrom)`; ausente = do pedido. */
  holdFrom: v.optional(v.number()),
  /** Prazo do sinal ligado (`deposit.from`): a varredura dos pedidos futuros é também a rede dele. Ausente = desligado. */
  depositFrom: v.optional(v.number()),
  /** Propostas vencidas até aqui na cadeia (o aviso sai da última invocação) e os profissionais dos horários vencidos. */
  expired: v.optional(v.number()),
  expiredPros: v.optional(v.array(v.id("teamMembers"))),
});

const HOUR_MS = 60 * 60 * 1000;
const EXPIRED_PROS_CAP = 25;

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
    let holdHours: number | undefined;
    let holdFrom: number | undefined;
    let depositFrom: number | undefined;
    if (!run) {
      const org = await ctx.db.get(args.organizationId);
      if (!org || !modulesOf(org).scheduling) return null;
      const settingsDoc = await ctx.db
        .query("schedSettings")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .first();
      const resolved = resolveSchedSettings(settingsDoc);
      const { graceMin: g, noticeHour } = resolved.outcome;
      const tz = safeTimezone(org.settings.timezone);
      const hour = Math.floor(minutesOfDay(args.now, tz) / 60);
      const { lastDate } = await loadOutcomeNoticeStamp(ctx, args.organizationId);
      noticeDue = hour >= noticeHour && !noticeAlreadySent(lastDate, localDateOf(args.now, tz));
      graceMin = g;
      full = noticeDue;
      holdHours = resolved.approval.holdHours;
      holdFrom = resolved.approval.holdFrom;
      depositFrom = resolved.deposit?.from;
      // Lembrete ao cliente (melhorias B2, item 9): passada própria, SÓ para a org que ligou (com o aceite). Org sem lembrete
      // = nenhuma leitura a mais; interruptor de emergência `AGENDA_REMINDERS_DISABLED` = nem agenda.
      if (resolved.reminders.enabled && !remindersDisabledByEnv()) {
        await ctx.scheduler.runAfter(0, internal.schedulingReminders.internalRemindersOrg, { organizationId: args.organizationId, now: args.now });
      }
    } else {
      ({ graceMin, full, noticeDue, holdHours, holdFrom, depositFrom } = run);
    }
    const graceMs = graceMin * 60 * 1000;
    const holdMs = holdHours === undefined ? undefined : holdHours * HOUR_MS;
    const from = full ? args.now - OUTCOME_LOOKBACK_DAYS * DAY_MS : args.now - graceMs - DAY_MS;
    // A3e: depois dos status "sem desfecho", na passada diária, as propostas `pending_approval` com horário vencido.
    // B2: com prazo configurado (toda hora, também na diária), as propostas pendentes de horário FUTURO (`pending_hold`).
    // A ordem muda só com `full`/`holdHours`/`depositFrom`, que a cadeia carrega: os índices de `run.statusIndex`/`overflow` seguem válidos.
    const scanKinds = [
      ...AWAITING_OUTCOME_STATUSES,
      ...(full ? (["pending_approval"] as const) : []),
      ...(holdMs !== undefined || depositFrom !== undefined ? (["pending_hold"] as const) : []),
    ];
    type ScanKind = (typeof scanKinds)[number];
    const scan = (kind: ScanKind) =>
      ctx.db.query("schedAppointments").withIndex("by_organization_and_status_and_start", (q) => {
        if (kind === "pending_hold") return q.eq("organizationId", args.organizationId).eq("status", "pending_approval").gte("startTime", args.now);
        const base = q.eq("organizationId", args.organizationId).eq("status", kind).gte("startTime", from);
        return kind === "pending_approval" ? base.lt("startTime", args.now) : base.lte("startTime", args.now - graceMs);
      });
    let expiredCount = run?.expired ?? 0;
    const expiredPros = new Set<Id<"teamMembers">>(run?.expiredPros ?? []);
    // Falha por item: o item que lança é pulado e contado; só o TIPO do erro vai ao log (a mensagem pode ter dado pessoal).
    const processRows = async (kind: ScanKind, rows: Doc<"schedAppointments">[]) => {
      const failedIds: Id<"schedAppointments">[] = [];
      const errorTypes = new Set<string>();
      for (const appt of rows) {
        try {
          if (kind === "pending_approval" || kind === "pending_hold") {
            if (appt.needsAttention?.code === PROPOSAL_EXPIRED_CODE) continue;
            // Sinal sem comprovante no fim do prazo: rede da tarefa agendada na criação (que já avisa a equipe por si).
            if (kind === "pending_hold" && depositFrom !== undefined && appt.createdAt >= depositFrom && isDepositOverdue(appt, args.now)) {
              await ctx.runMutation(internal.schedulingDeposit.internalDue, { appointmentId: appt._id });
              continue;
            }
            // Prazo ainda não esgotado: nada a fazer (o núcleo confere de novo na subtransação).
            if (kind === "pending_hold" && (holdMs === undefined || proposalHoldSince(appt, holdFrom) + holdMs > args.now)) continue;
            // `expireProposalCore` faz várias escritas: só uma subtransação (`runMutation`) desfaz as parciais ao lançar.
            const res: { expired: boolean; professionalIds: Id<"teamMembers">[] } = await ctx.runMutation(internal.schedulingJobs.internalExpireProposalItem, {
              organizationId: args.organizationId,
              appointmentId: appt._id,
              now: args.now,
              ...(kind === "pending_hold" ? { holdMs, ...(holdFrom !== undefined ? { holdFrom } : {}) } : {}),
            });
            if (res.expired) {
              expiredCount += 1;
              for (const id of res.professionalIds) if (expiredPros.size < EXPIRED_PROS_CAP) expiredPros.add(id);
            }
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
        // (horária para a janela de 1 dia e para o prazo; diária para propostas de horário passado e para os 14 dias).
        console.error(
          `[sched-outcome-job] org=${args.organizationId} status=${kind} failed=${failedIds.length}/${rows.length} errors=${[...errorTypes].join(",")} appointments=${failedIds.slice(0, 10).join(",")}`,
        );
      }
    };
    const schedule = (next: { statusIndex: number; cursor: string | null; overflow: number[] }) =>
      ctx.scheduler.runAfter(0, internal.schedulingJobs.internalOutcomePendingOrg, {
        organizationId: args.organizationId,
        now: args.now,
        run: {
          graceMin,
          full,
          noticeDue,
          ...(holdHours !== undefined ? { holdHours } : {}),
          ...(holdFrom !== undefined ? { holdFrom } : {}),
          ...(depositFrom !== undefined ? { depositFrom } : {}),
          ...(expiredCount > 0 ? { expired: expiredCount, expiredPros: [...expiredPros] } : {}),
          ...next,
        },
      });

    if (!run) {
      const overflow: number[] = [];
      for (let i = 0; i < scanKinds.length; i++) {
        const rows = await scan(scanKinds[i]).take(OUTCOME_SCAN_PAGE + 1);
        await processRows(scanKinds[i], rows.slice(0, OUTCOME_SCAN_PAGE));
        if (rows.length > OUTCOME_SCAN_PAGE) overflow.push(i);
      }
      if (overflow.length > 0) {
        await schedule({ statusIndex: overflow[0], cursor: null, overflow: overflow.slice(1) });
        return null;
      }
    } else if (run.statusIndex < scanKinds.length) {
      // Continuação: UMA paginação, de UM status.
      const i = run.statusIndex;
      const overflow = run.overflow ?? Array.from({ length: Math.max(0, scanKinds.length - i - 1) }, (_, k) => i + 1 + k);
      const page = await scan(scanKinds[i]).paginate({ numItems: OUTCOME_SCAN_PAGE, cursor: run.cursor });
      await processRows(scanKinds[i], page.page);
      if (!page.isDone) {
        await schedule({ statusIndex: i, cursor: page.continueCursor, overflow });
        return null;
      }
      if (overflow.length > 0) {
        await schedule({ statusIndex: overflow[0], cursor: null, overflow: overflow.slice(1) });
        return null;
      }
    }
    // Fim da cadeia: UM aviso por org por passada com tudo o que venceu (pelo prazo ou porque o horário passou).
    if (expiredCount > 0) {
      await ctx.scheduler.runAfter(0, internal.schedulingJobs.internalExpiredProposalsNotice, {
        organizationId: args.organizationId,
        count: expiredCount,
        professionalIds: [...expiredPros],
      });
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

/**
 * Uma proposta vencida (subtransação do job): se lança, as escritas parciais dela desfazem sem derrubar a página.
 * `holdMs` presente = vencimento pelo prazo (horário ainda futuro); ausente = só vence se o horário já passou.
 * Devolve também os profissionais do horário (para o aviso da passada).
 */
export const internalExpireProposalItem = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), now: v.number(), holdMs: v.optional(v.number()), holdFrom: v.optional(v.number()) },
  returns: v.object({ expired: v.boolean(), professionalIds: v.array(v.id("teamMembers")) }),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return { expired: false, professionalIds: [] };
    const expired = await expireProposalCore(ctx, args);
    if (!expired) return { expired: false, professionalIds: [] };
    const appt = await ctx.db.get(args.appointmentId);
    return { expired: true, professionalIds: appt ? await professionalMemberIds(ctx, appt) : [] };
  },
});

/** Aviso da passada: UM por org, com a contagem de propostas que venceram sem resposta (flag `agendaApproval`). */
export const internalExpiredProposalsNotice = internalMutation({
  args: { organizationId: v.id("organizations"), count: v.number(), professionalIds: v.array(v.id("teamMembers")) },
  returns: v.number(),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return 0;
    const org = await ctx.db.get(args.organizationId);
    if (!org || !modulesOf(org).scheduling) return 0;
    return await notifyProposalsExpired(ctx, args);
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
