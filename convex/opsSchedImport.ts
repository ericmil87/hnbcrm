/**
 * Ops: importação ÚNICA de horários de outra agenda (regra em `lib/schedImportOps.ts`). Um dia por transação: se um dia falhar, os outros
 * ficam, e rodar de novo só cria o que falta. `dryRun` padrão TRUE: a simulação executa a importação de verdade do dia numa SUBtransação que
 * termina lançando o relatório, e por isso é desfeita inteira: conta as vagas como a real contaria e não grava nada.
 *
 * A importação não manda mensagem a cliente nem notificação à equipe. Depois dela o horário é como outro qualquer: com `lembretesLigados`, quem
 * ficou ligado a um contato recebe o lembrete na hora dele. `dias` = datas a conferir mesmo sem linha (um dia que saiu inteiro da lista). Webhook `appointment.created` sai como em toda marcação (só se a org tiver um ativo):
 * por isso o relatório mostra `webhooksAtivos`. O relatório traz nomes de clientes: é para quem opera conferir, não vai a log.
 *
 *   npx convex run opsSchedImport:internalImportAgenda "$(cat lista.json)"
 *   lista.json = {"organizationId":"…","serviceId":"…","operator":"…","itens":[{"data":"2026-01-10","hora":"10:00","nomes":["Ana","Davi"],"sinalPago":70}]}
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { emptyImportReport, IMPORT_DAY_ENTITY, importAgendaDayCore, importDayEntityId, type ImportDayReport, type ImportLine } from "./lib/schedImportOps";
import { assertModule } from "./lib/orgModules";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";

const MAX_LINES = 500;
const DRY_RUN = "import_dry_run";

const lineFields = {
  hora: v.string(),
  nomes: v.array(v.string()),
  /** Em reais, como está na agenda antiga. */
  sinalPago: v.optional(v.number()),
  observacao: v.optional(v.string()),
  bloqueio: v.optional(v.boolean()),
  /** Só com `bloqueio`: hora do fim. Ausente = a duração do serviço. */
  ate: v.optional(v.string()),
};
const refV = v.object({ data: v.string(), hora: v.string(), nomes: v.array(v.string()), motivo: v.optional(v.string()) });
const reportFields = {
  criados: v.number(),
  bloqueiosCriados: v.number(),
  jaImportados: v.number(),
  divergentes: v.array(refV),
  jaNaAgenda: v.array(refV),
  passados: v.array(refV),
  conflitos: v.array(refV),
  avisos: v.array(refV),
  semContato: v.array(refV),
  foraDaLista: v.array(refV),
};
const failedDayV = v.object({ data: v.string(), motivo: v.string() });

const dayFields = { organizationId: v.id("organizations"), serviceId: v.id("schedServices"), data: v.string(), itens: v.array(v.object(lineFields)) };

/** Metade da simulação: importa o dia e SEMPRE lança o relatório (é o que desfaz tudo). Só `internalImportDay` chama. */
export const internalSimulateDay = internalMutation({
  args: dayFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertModule(ctx, args.organizationId, "scheduling");
    throw new ConvexError({ code: DRY_RUN, report: (await importAgendaDayCore(ctx, { ...args, now: Date.now() })).report });
  },
});

/** Um dia, uma transação. */
export const internalImportDay = internalMutation({
  args: { ...dayFields, operator: v.string(), dryRun: v.optional(v.boolean()) },
  returns: v.object(reportFields),
  handler: async (ctx, args): Promise<ImportDayReport> => {
    const { operator, dryRun, ...day } = args;
    if (dryRun !== false) {
      try {
        await ctx.runMutation(internal.opsSchedImport.internalSimulateDay, day);
      } catch (e) {
        const info = errorData(e) as { code?: string; report?: ImportDayReport } | string | undefined;
        if (typeof info === "object" && info?.code === DRY_RUN && info.report) return info.report;
        throw e;
      }
      throw new ConvexError("A simulação não terminou.");
    }
    await assertModule(ctx, args.organizationId, "scheduling");
    const now = Date.now();
    const { report, blocks } = await importAgendaDayCore(ctx, { ...day, now });
    if (report.criados + report.bloqueiosCriados > 0) {
      await ctx.db.insert("auditLogs", {
        organizationId: args.organizationId,
        entityType: IMPORT_DAY_ENTITY,
        entityId: importDayEntityId(args.organizationId, args.data),
        action: "create",
        actorType: "system",
        metadata: { op: "internalImportAgenda", operator, localDate: args.data, created: report.criados, blocks, conflicts: report.conflitos.length },
        description: `Operação importou a agenda de ${args.data} (por ${operator})`,
        severity: "high",
        createdAt: now,
      });
    }
    return report;
  },
});

/** O que pode sair da org por causa destes horários: webhook na hora e lembrete depois. */
export const internalImportContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ webhooksAtivos: v.number(), lembretesLigados: v.boolean() }),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("webhooks")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(100);
    const settings = await ctx.db
      .query("schedSettings")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    return {
      webhooksAtivos: rows.filter((w) => w.isActive && (w.events.includes("*") || w.events.includes("appointment.created"))).length,
      lembretesLigados: resolveSchedSettings(settings).reminders.enabled,
    };
  },
});

/** `data` do erro: objeto em produção, texto JSON no `convex-test`. */
function errorData(e: unknown): unknown {
  if (!(e instanceof ConvexError)) return undefined;
  if (typeof e.data !== "string") return e.data;
  try {
    return JSON.parse(e.data);
  } catch {
    return e.data;
  }
}

export const internalImportAgenda = internalAction({
  args: {
    organizationId: v.id("organizations"),
    serviceId: v.id("schedServices"),
    /** Quem rodou (vai na auditoria; sem dado de cliente). */
    operator: v.string(),
    itens: v.array(v.object({ data: v.string(), ...lineFields })),
    dias: v.optional(v.array(v.string())),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({ dryRun: v.boolean(), dias: v.number(), webhooksAtivos: v.number(), lembretesLigados: v.boolean(), ...reportFields, diasComErro: v.array(failedDayV) }),
  handler: async (ctx, args): Promise<{ dryRun: boolean; dias: number; webhooksAtivos: number; lembretesLigados: boolean; diasComErro: { data: string; motivo: string }[] } & ImportDayReport> => {
    const dryRun = args.dryRun !== false;
    const operator = args.operator.trim().slice(0, 60);
    if (operator === "") throw new ConvexError("Informe quem está rodando (operator).");
    if (args.itens.length < 1 || args.itens.length > MAX_LINES) throw new ConvexError(`Informe de 1 a ${MAX_LINES} linhas.`);
    const byDay = new Map<string, ImportLine[]>();
    for (const { data, ...line } of args.itens) byDay.set(data, [...(byDay.get(data) ?? []), line]);
    for (const data of (args.dias ?? []).slice(0, 62)) if (!byDay.has(data)) byDay.set(data, []);
    const total = emptyImportReport();
    const diasComErro: { data: string; motivo: string }[] = [];
    const context: { webhooksAtivos: number; lembretesLigados: boolean } = await ctx.runQuery(internal.opsSchedImport.internalImportContext, { organizationId: args.organizationId });
    for (const data of [...byDay.keys()].sort()) {
      let day: ImportDayReport;
      try {
        day = await ctx.runMutation(internal.opsSchedImport.internalImportDay, { organizationId: args.organizationId, serviceId: args.serviceId, operator, data, itens: byDay.get(data)!, dryRun });
      } catch (e) {
        const info = errorData(e);
        diasComErro.push({ data, motivo: typeof info === "string" ? info : e instanceof Error ? e.message.slice(0, 300) : "Erro desconhecido" });
        continue;
      }
      total.criados += day.criados;
      total.bloqueiosCriados += day.bloqueiosCriados;
      total.jaImportados += day.jaImportados;
      for (const k of ["divergentes", "jaNaAgenda", "passados", "conflitos", "avisos", "semContato", "foraDaLista"] as const) total[k].push(...day[k]);
    }
    return { dryRun, dias: byDay.size, ...context, ...total, diasComErro };
  },
});
