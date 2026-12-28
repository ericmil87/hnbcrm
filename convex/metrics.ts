/**
 * Painel v2: consultas de `metricsDaily` (docs/architecture/dashboard.md).
 *
 * - `getToday` (trilha pulso): as linhas dos dias UTC pedidos (2 dias UTC cobrem o "hoje" local).
 *   Reexecuta a cada evento da conta, por isso só lê linhas de ~300 B.
 * - `getSeries` (trilha história): dias fechados por faixa; o argumento só muda à meia-noite local.
 *
 * As linhas saem em horas UTC; o fuso da conta é aplicado na leitura (`lib/metricsRead.ts`).
 * Permissão `reports:view`. Membro restrito pela carteira recebe `null`: a contagem da conta
 * inteira revelaria o volume dos colegas (mesma regra de `centralAnalytics.getCentralDashboard`).
 * Sem `Date.now()`: os dias vêm do cliente.
 */
import { v, ConvexError, type Infer } from "convex/values";
import { query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";
import { loadMemberScope } from "./lib/memberScopeDb";
import {
  isMetricKey,
  MAX_SERIES_DAYS,
  MAX_SERIES_METRICS,
  MAX_SERIES_ROWS,
  MAX_TODAY_DAYS,
  METRIC_KEYS,
  type MetricKey,
} from "./lib/metricsCatalog";
import { safeMetricsTimezone } from "./lib/metricsRead";
import { readMeasuredSince, readMetricRows } from "./lib/metricsRollup";
import { utcDaySpan, utcDayStart } from "./lib/metricsRules";
import { reportsV2Enabled } from "./lib/reportsAccess";

/** Fonte única das chaves devolvidas (o `convex-test` não valida `returns`; o runtime recusa campo a mais). */
export const METRIC_ROW_FIELDS = {
  day: v.string(),
  metric: v.string(),
  dim: v.string(),
  hours: v.array(v.number()),
  total: v.number(),
};
const rowValidator = v.object(METRIC_ROW_FIELDS);
/** Exportado para o teste de paridade. */
export const seriesReturns = v.union(
  v.null(),
  v.object({
    rows: v.array(rowValidator),
    truncated: v.boolean(),
    /**
     * Dia LOCAL desde o qual TODAS as métricas pedidas são medidas na conta; `null` = coleta desligada ou sem dado ainda.
     * Ausente com `REPORTS_V2` desligada para a conta (e nada a mais é lido).
     */
    measuredSince: v.optional(v.union(v.string(), v.null())),
  }),
);

function toRow(doc: Doc<"metricsDaily">) {
  return { day: doc.day, metric: doc.metric, dim: doc.dim, hours: doc.hours, total: doc.total };
}

function parseMetrics(input: readonly string[] | undefined, max: number): MetricKey[] {
  if (input === undefined) return METRIC_KEYS;
  const unique = [...new Set(input)];
  if (unique.length === 0) throw new ConvexError("Informe ao menos uma métrica");
  if (unique.length > max) throw new ConvexError(`No máximo ${max} métricas por consulta`);
  const unknown = unique.find((m) => !isMetricKey(m));
  if (unknown !== undefined) throw new ConvexError("Métrica desconhecida");
  return unique as MetricKey[];
}

/** Por dia e métrica: as dimensões de um dia são poucas (canais, origens, faixas). */
const TODAY_ROWS_PER_METRIC_DAY = 200;

export const getToday = query({
  args: {
    organizationId: v.id("organizations"),
    /** Dias UTC (AAAA-MM-DD) que cobrem o "hoje" local; no máximo 3. */
    days: v.array(v.string()),
    /** Ausente = todas as métricas do catálogo. */
    metrics: v.optional(v.array(v.string())),
  },
  // null = membro restrito pela carteira (não recebe números da conta inteira).
  returns: v.union(v.null(), v.object({ rows: v.array(rowValidator) })),
  handler: async (ctx, args) => {
    const me = await requirePermission(ctx, args.organizationId, "reports", "view");
    if (!(await loadMemberScope(ctx, me)).all) return null;
    const days = [...new Set(args.days)];
    if (days.length === 0 || days.length > MAX_TODAY_DAYS) throw new ConvexError(`Informe de 1 a ${MAX_TODAY_DAYS} dias`);
    if (days.some((day) => utcDayStart(day) === null)) throw new ConvexError("Dia inválido (use AAAA-MM-DD)");
    const metrics = parseMetrics(args.metrics, METRIC_KEYS.length);
    const pages = await Promise.all(
      metrics.flatMap((metric) =>
        days.map((day) =>
          readMetricRows(ctx, { organizationId: args.organizationId, metric, fromDay: day, toDay: day, limit: TODAY_ROWS_PER_METRIC_DAY })
        )
      )
    );
    return { rows: pages.flat().map(toRow) };
  },
});

export const getSeries = query({
  args: {
    organizationId: v.id("organizations"),
    metrics: v.array(v.string()),
    fromDay: v.string(),
    toDay: v.string(),
  },
  // null = membro restrito pela carteira. `truncated`: a faixa passou do teto de linhas; peça menos.
  returns: seriesReturns,
  handler: async (ctx, args): Promise<Infer<typeof seriesReturns>> => {
    const me = await requirePermission(ctx, args.organizationId, "reports", "view");
    if (!(await loadMemberScope(ctx, me)).all) return null;
    if (utcDayStart(args.fromDay) === null || utcDayStart(args.toDay) === null) {
      throw new ConvexError("Período inválido (use AAAA-MM-DD)");
    }
    if (args.fromDay > args.toDay) throw new ConvexError("Início do período depois do fim");
    if (utcDaySpan(args.fromDay, args.toDay) > MAX_SERIES_DAYS) throw new ConvexError(`Período máximo de ${MAX_SERIES_DAYS} dias`);
    const metrics = parseMetrics(args.metrics, MAX_SERIES_METRICS);

    const rows: Array<ReturnType<typeof toRow>> = [];
    let truncated = false;
    for (const metric of metrics) {
      const remaining = MAX_SERIES_ROWS - rows.length;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const page = await readMetricRows(ctx, {
        organizationId: args.organizationId,
        metric,
        fromDay: args.fromDay,
        toDay: args.toDay,
        limit: remaining + 1,
      });
      if (page.length > remaining) truncated = true;
      for (const doc of page.slice(0, remaining)) rows.push(toRow(doc));
    }
    if (!reportsV2Enabled(args.organizationId)) return { rows, truncated };
    const org = await ctx.db.get(args.organizationId);
    const timeZone = safeMetricsTimezone(org?.settings.timezone);
    const measuredSince = await readMeasuredSince(ctx, { organizationId: args.organizationId, metrics, timeZone });
    return { rows, truncated, measuredSince };
  },
});
