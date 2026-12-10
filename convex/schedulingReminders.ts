/**
 * Agenda v2 — lembrete ao CLIENTE antes do horário (melhorias B2, item 9). Funções finas; a regra mora em
 * `lib/schedReminder.ts` (puro: janelas pelo fuso da org, motivos, texto) e `lib/schedReminderOps.ts` (decisão e envio
 * idempotente). Docs: docs/architecture/agenda.md ("Lembrete ao cliente").
 *
 * Passada: `schedulingJobs.internalOutcomePendingOrg` (a HORÁRIA) agenda `internalRemindersOrg` SÓ para a org que ligou o
 * lembrete (com o aceite) e com o interruptor de emergência `AGENDA_REMINDERS_DISABLED` desligado: org sem lembrete = nenhuma
 * leitura a mais. A passada lê as faixas de início por `by_organization_and_status_and_start` (um `.take(PAGE + 1)` por
 * faixa/estado na primeira chamada; o que passa do teto continua EM SÉRIE por `.paginate()`, uma por invocação), cada item
 * numa subtransação (falha isolada, só o tipo do erro no log) e para ao chegar em `REMINDERS_PER_ORG_PER_PASS`.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, query } from "./_generated/server";
import { cronsDisabled } from "./lib/cronGuard";
import { modulesOf } from "./lib/orgModules";
import {
  buildReminderText,
  REMINDER_CONTACT_DETAIL_REASONS,
  REMINDER_REASON_LABEL,
  REMINDER_SCAN_PAGE,
  REMINDERS_PER_ORG_PER_PASS,
  type ReminderKind,
  reminderKindValidator,
  reminderSkipReasonValidator,
  reminderWindows,
  remindersDisabledByEnv,
} from "./lib/schedReminder";
import { REMINDER_STATUSES, sendReminderCore } from "./lib/schedReminderOps";
import { canSeeAppointment, isSchedulingOn, personResourceIdsOf, resolveAgendaReader } from "./lib/schedRead";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { addLocalDays, assertValidTimezone, atLocalMinutes, localDateOf } from "./lib/schedTime";

const runValidator = v.object({
  scanIndex: v.number(),
  cursor: v.union(v.string(), v.null()),
  /** Faixas que ainda faltam depois da atual (em série). */
  overflow: v.array(v.number()),
  /** Lembretes tratados (enviados ou registrados como não enviados) até aqui na cadeia. */
  handled: v.number(),
});

/**
 * UMA org (agendada pela passada horária). Sem `run` = primeira chamada. Reler a mesma página é idempotente (a chave de
 * idempotência está no envio, não aqui).
 */
export const internalRemindersOrg = internalMutation({
  args: { organizationId: v.id("organizations"), now: v.number(), run: v.optional(runValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (cronsDisabled() || remindersDisabledByEnv()) return null;
    const org = await ctx.db.get(args.organizationId);
    if (!org || !modulesOf(org).scheduling) return null;
    const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).first();
    const rem = resolveSchedSettings(settingsDoc).reminders;
    if (!rem.enabled) return null;
    const tz = assertValidTimezone(org.settings.timezone);
    const windows = reminderWindows({ now: args.now, tz, dayBefore: rem.dayBefore, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore });
    const scans = windows.flatMap((w) => REMINDER_STATUSES.map((status) => ({ w, status })));
    if (scans.length === 0) return null;

    let handled = args.run?.handled ?? 0;
    const scan = (i: number) => {
      const { w, status } = scans[i];
      return ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) =>
          q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", w.from).lte("startTime", w.to),
        );
    };
    const process = async (i: number, rows: Doc<"schedAppointments">[]) => {
      const failed: string[] = [];
      const errorTypes = new Set<string>();
      for (const row of rows) {
        if (handled >= REMINDERS_PER_ORG_PER_PASS) break;
        if (row.needsAttention) continue;
        try {
          const outcome: "sent" | "skipped" | "noop" = await ctx.runMutation(internal.schedulingReminders.internalReminderItem, {
            organizationId: args.organizationId,
            appointmentId: row._id,
            kind: scans[i].w.kind,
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
        console.error(`[sched-reminder-job] org=${args.organizationId} failed=${failed.length}/${rows.length} errors=${[...errorTypes].join(",")} appointments=${failed.slice(0, 10).join(",")}`);
      }
    };
    const next = (n: { scanIndex: number; cursor: string | null; overflow: number[] }) =>
      ctx.scheduler.runAfter(0, internal.schedulingReminders.internalRemindersOrg, { organizationId: args.organizationId, now: args.now, run: { ...n, handled } });

    const run = args.run;
    if (!run) {
      const overflow: number[] = [];
      for (let i = 0; i < scans.length; i++) {
        const rows = await scan(i).take(REMINDER_SCAN_PAGE + 1);
        await process(i, rows.slice(0, REMINDER_SCAN_PAGE));
        if (rows.length > REMINDER_SCAN_PAGE) overflow.push(i);
      }
      if (overflow.length > 0 && handled < REMINDERS_PER_ORG_PER_PASS) await next({ scanIndex: overflow[0], cursor: null, overflow: overflow.slice(1) });
    } else if (run.scanIndex < scans.length && handled < REMINDERS_PER_ORG_PER_PASS) {
      const page = await scan(run.scanIndex).paginate({ numItems: REMINDER_SCAN_PAGE, cursor: run.cursor });
      await process(run.scanIndex, page.page);
      if (handled >= REMINDERS_PER_ORG_PER_PASS) return null;
      if (!page.isDone) await next({ scanIndex: run.scanIndex, cursor: page.continueCursor, overflow: run.overflow });
      else if (run.overflow.length > 0) await next({ scanIndex: run.overflow[0], cursor: null, overflow: run.overflow.slice(1) });
    }
    return null;
  },
});

/** Um lembrete (subtransação da passada): se lançar, as escritas parciais dele desfazem sem derrubar a página. */
export const internalReminderItem = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), kind: reminderKindValidator, now: v.number() },
  returns: v.union(v.literal("sent"), v.literal("skipped"), v.literal("noop")),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return "noop";
    return await sendReminderCore(ctx, args);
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
    const base = { serviceName, firstName: "Ana", now: args.now, tz };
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
    if (!canSeeAppointment(reader, a, await personResourceIdsOf(ctx, reader.member._id))) return [];
    const rows = await ctx.db.query("schedReminders").withIndex("by_appointment", (q) => q.eq("appointmentId", args.appointmentId)).order("desc").take(5);
    return rows
      .filter((r) => r.organizationId === args.organizationId)
      .map((r) => {
        const reason = r.reason && (REMINDER_REASON_LABEL as Record<string, string>)[r.reason] ? (r.reason as keyof typeof REMINDER_REASON_LABEL) : undefined;
        return {
          kind: r.kind as ReminderKind,
          status: r.status,
          ...(reason
            ? !reader.seesAll && REMINDER_CONTACT_DETAIL_REASONS.has(reason)
              ? { reasonLabel: "não foi possível lembrar o cliente" }
              : { reason, reasonLabel: REMINDER_REASON_LABEL[reason] }
            : {}),
          ...(r.channel ? { channel: r.channel } : {}),
          createdAt: r.createdAt,
        };
      });
  },
});
