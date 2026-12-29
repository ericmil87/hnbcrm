/**
 * Painel v2: ÚNICA porta de escrita de `metricsDaily` (guard `metricsRollupPort.test.ts`).
 *
 * - `bumpMetric`: incremento ao vivo, na MESMA mutation do evento. Uma leitura por índice + uma
 *   escrita pequena (~300 B). Chamado só pelos ganchos de `lib/metricsHooks.ts`.
 * - `replaceMetricsDay`: troca as linhas de um (conta, dia) pelas recontadas na origem
 *   (`opsMetrics:internalBackfillMetrics`). Idempotente.
 * - `readMetricRows`: leitura por faixa de dias (consultas e conferência).
 * - `readMeasuredSince`: desde que dia a conta tem a coleta das métricas pedidas.
 *
 * Interruptor: env `METRICS_ROLLUP` (`parseMetricsRollupFlag`). Desligada = NENHUMA escrita na
 * tabela, por nenhum caminho (o backfill real também recusa), e nenhuma leitura no incremento.
 * Ver docs/architecture/dashboard.md.
 */
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { FAMILY_METRICS, METRICS, METRIC_KEYS, isMetricKey, type MetricKey } from "./metricsCatalog";
import { localDayHour } from "./metricsRead";
import { parseMetricsRollupFlag, utcDay, utcDayStart, utcHour, DAY_RE } from "./metricsRules";

const INDEX = "by_organization_and_metric_and_day_and_dim";
/** `dim` é montada pelo servidor (ids, canais, faixas); o teto só protege contra uso errado. */
const MAX_DIM_LENGTH = 120;

/** O rollup está ligado para esta conta? */
export function metricsRollupEnabled(organizationId: string): boolean {
  return parseMetricsRollupFlag(process.env.METRICS_ROLLUP, organizationId);
}

/** Soma de contadores não acumula erro; somas de valor/dias ficam com 6 casas. */
function clean(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
const emptyHours = (): number[] => new Array<number>(24).fill(0);

export type BumpMetricArgs = {
  organizationId: Id<"organizations">;
  metric: MetricKey;
  dim: string;
  /** Instante do evento (ms): decide o dia e a hora UTC. */
  at: number;
  by?: number;
};

/** Incrementa `metric`/`dim` na hora UTC de `at`. No-op com a env desligada ou `by` inválido. */
export async function bumpMetric(ctx: MutationCtx, args: BumpMetricArgs): Promise<void> {
  if (!metricsRollupEnabled(args.organizationId)) return;
  const by = args.by ?? 1;
  if (!Number.isFinite(by) || by === 0 || !Number.isFinite(args.at)) return;
  if (!isMetricKey(args.metric) || args.dim.length > MAX_DIM_LENGTH) return;
  const day = utcDay(args.at);
  const hour = utcHour(args.at);
  const row = await ctx.db
    .query("metricsDaily")
    .withIndex(INDEX, (q) =>
      q.eq("organizationId", args.organizationId).eq("metric", args.metric).eq("day", day).eq("dim", args.dim)
    )
    .first();
  if (row) {
    const hours = row.hours.length === 24 ? [...row.hours] : emptyHours();
    hours[hour] = clean(hours[hour] + by);
    await ctx.db.patch(row._id, { hours, total: clean(row.total + by), updatedAt: Date.now() });
    return;
  }
  const hours = emptyHours();
  hours[hour] = clean(by);
  await ctx.db.insert("metricsDaily", {
    organizationId: args.organizationId,
    day,
    metric: args.metric,
    dim: args.dim,
    hours,
    total: clean(by),
    updatedAt: Date.now(),
  });
}

export type MetricDayRow = { metric: MetricKey; dim: string; hours: number[] };

/**
 * Substitui TODAS as linhas de `metrics` no dia pelas de `rows` (as demais métricas do dia ficam
 * como estão). Rodar duas vezes com a mesma origem dá o mesmo resultado. Linha zerada não é gravada.
 */
export async function replaceMetricsDay(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; day: string; metrics: readonly MetricKey[]; rows: readonly MetricDayRow[] }
): Promise<{ deleted: number; inserted: number }> {
  if (!metricsRollupEnabled(args.organizationId)) {
    throw new Error("METRICS_ROLLUP desligada para esta conta: nada é escrito em metricsDaily");
  }
  if (!DAY_RE.test(args.day)) throw new Error("Dia inválido (use AAAA-MM-DD)");
  const allowed = new Set<string>(args.metrics);
  let deleted = 0;
  for (const metric of args.metrics) {
    const existing = await ctx.db
      .query("metricsDaily")
      .withIndex(INDEX, (q) => q.eq("organizationId", args.organizationId).eq("metric", metric).eq("day", args.day))
      .collect();
    for (const row of existing) {
      await ctx.db.delete(row._id);
      deleted++;
    }
  }
  let inserted = 0;
  const now = Date.now();
  for (const row of args.rows) {
    if (!allowed.has(row.metric)) throw new Error(`Métrica ${row.metric} fora do conjunto substituído`);
    if (row.hours.length !== 24 || row.dim.length > MAX_DIM_LENGTH) throw new Error("Linha de métrica inválida");
    const hours = row.hours.map(clean);
    const total = clean(hours.reduce((sum, n) => sum + n, 0));
    if (total === 0 && hours.every((n) => n === 0)) continue;
    await ctx.db.insert("metricsDaily", {
      organizationId: args.organizationId,
      day: args.day,
      metric: row.metric,
      dim: row.dim,
      hours,
      total,
      updatedAt: now,
    });
    inserted++;
  }
  return { deleted, inserted };
}

/** Linhas de UMA métrica numa faixa de dias UTC (inclusive), no máximo `limit`. */
export async function readMetricRows(
  ctx: { db: QueryCtx["db"] },
  args: { organizationId: Id<"organizations">; metric: MetricKey; fromDay: string; toDay: string; limit: number }
): Promise<Doc<"metricsDaily">[]> {
  return await ctx.db
    .query("metricsDaily")
    .withIndex(INDEX, (q) =>
      q.eq("organizationId", args.organizationId).eq("metric", args.metric).gte("day", args.fromDay).lte("day", args.toDay)
    )
    .take(args.limit);
}

/** Sem recontagem na origem (`stage_moves`, `stage_days`): linha delas prova que a coleta ao vivo já corria. */
const LIVE_ONLY_METRICS: readonly MetricKey[] = METRIC_KEYS.filter((key) => METRICS[key].family === null);

/**
 * Dia LOCAL desde o qual TODAS as `metrics` são medidas na conta (pode ser um dia parcial); `null` = coleta desligada
 * (o mesmo critério de `metricsRollupEnabled`) ou ainda sem linha. A origem é a FAMÍLIA, que o backfill refaz junta, e não
 * a métrica: a conta em que a IA só pediu ajuda no segundo mês já era medida no primeiro, com zero. Pelo mesmo motivo vale
 * a primeira linha das métricas só ao vivo. Uma linha por métrica, no máximo o catálogo inteiro (17).
 */
export async function readMeasuredSince(
  ctx: { db: QueryCtx["db"] },
  args: { organizationId: Id<"organizations">; metrics: readonly MetricKey[]; timeZone: string }
): Promise<string | null> {
  if (!metricsRollupEnabled(args.organizationId)) return null;
  const sources = [...new Set(args.metrics.map((key) => METRICS[key].family))].map((family) => [
    ...LIVE_ONLY_METRICS,
    ...(family === null ? [] : FAMILY_METRICS[family]),
  ]);
  const firsts = new Map<MetricKey, number>();
  await Promise.all(
    [...new Set(sources.flat())].map(async (metric) => {
      const row = await ctx.db
        .query("metricsDaily")
        .withIndex(INDEX, (q) => q.eq("organizationId", args.organizationId).eq("metric", metric))
        .first();
      const start = row && utcDayStart(row.day);
      if (!row || start === null) return;
      const hour = Math.max(0, row.hours.findIndex((n) => n !== 0));
      firsts.set(metric, start + hour * 3_600_000);
    })
  );
  const since = sources.map((source) => Math.min(...source.map((metric) => firsts.get(metric) ?? Infinity)));
  const at = Math.max(...since);
  return Number.isFinite(at) ? localDayHour(at, args.timeZone).day : null;
}
