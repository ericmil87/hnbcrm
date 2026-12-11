/**
 * Painel v2: ops de `metricsDaily` (`dryRun` padrão TRUE; saída só com contagens).
 *
 * `internalBackfillMetrics`: recalcula uma FAMÍLIA de métricas, um (conta, dia UTC) por vez, a
 * partir da tabela de origem e SUBSTITUI as linhas daquele dia (idempotente). `beforeDay`
 * (obrigatório) é o DIA DE CORTE: o dia UTC em que a env `METRICS_ROLLUP` foi ligada para a conta.
 * Só são aceitos dias anteriores a ele (`toDay < beforeDay`, e `beforeDay` no máximo hoje): do
 * corte em diante vale o incremento ao vivo, que é a contagem exata dos eventos, e o backfill a
 * trocaria por uma aproximação da origem. `metric` é a família:
 *   - `leads_created`  → leads_created (pela origem do lead; importação antiga não é distinguível)
 *   - `leads_closed`   → leads_won, leads_lost, won_value
 *   - `handoffs`       → handoffs (por origem)
 *   - `messages`       → messages_in/out, media_in, group_messages_in/out, conv_*, reply_time
 * `pageSize` é o teto de documentos lidos na origem por execução (padrão 4000, máximo 6000); no
 * máximo 31 dias por execução. Um dia que sozinho passa do teto é PULADO (status `skipped_too_big`),
 * nunca gravado pela metade. A execução real exige a env `METRICS_ROLLUP` ligada para a conta
 * (a porta recusa escrever sem ela) e se reagenda pelo cursor; o dry run devolve `nextCursor`
 * para a próxima chamada.
 *
 * `internalVerifyMetrics`: compara UM dia do rollup com a contagem direta na origem e devolve as
 * divergências (métrica, dimensão, valor no rollup, valor na origem). Não escreve nada.
 * `stage_moves`/`stage_days` não têm origem recontável e ficam fora das duas ops.
 *
 *   npx convex run opsMetrics:internalBackfillMetrics '{"organizationId":"…","metric":"leads_created","fromDay":"2026-11-10","toDay":"2026-12-09","beforeDay":"2026-12-10"}'
 *   npx convex run opsMetrics:internalBackfillMetrics '{"organizationId":"…","metric":"messages","fromDay":"2026-11-10","toDay":"2026-12-09","beforeDay":"2026-12-10","dryRun":false}'
 *   npx convex run opsMetrics:internalVerifyMetrics '{"organizationId":"…","day":"2026-12-09"}'
 */
import { v, ConvexError } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { FAMILY_METRICS, METRIC_FAMILIES, type MetricFamily } from "./lib/metricsCatalog";
import { metricsRollupEnabled, readMetricRows, replaceMetricsDay, type MetricDayRow } from "./lib/metricsRollup";
import { computeDayFromSource } from "./lib/metricsSource";
import { addUtcDays, utcDay, utcDaySpan, utcDayStart } from "./lib/metricsRules";

const DEFAULT_PAGE_SIZE = 4000;
const MAX_PAGE_SIZE = 6000;
const MAX_DAYS_PER_RUN = 31;
const MAX_RANGE_DAYS = 400;
const MAX_DIVERGENCES = 100;

const familyValidator = v.union(
  v.literal("leads_created"),
  v.literal("leads_closed"),
  v.literal("handoffs"),
  v.literal("messages")
);

function clampPageSize(pageSize: number | undefined): number {
  if (pageSize === undefined) return DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new ConvexError("pageSize inválido");
  return Math.min(pageSize, MAX_PAGE_SIZE);
}

const rowTotal = (row: MetricDayRow): number => row.hours.reduce((sum, n) => sum + n, 0);
const round = (n: number): number => Math.round(n * 1e6) / 1e6;

export const internalBackfillMetrics = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    metric: familyValidator,
    fromDay: v.string(),
    toDay: v.string(),
    /** Dia de corte (AAAA-MM-DD, UTC): o dia em que a env foi ligada para a conta. `toDay` tem de ser anterior. */
    beforeDay: v.string(),
    dryRun: v.optional(v.boolean()),
    /** Dia (AAAA-MM-DD) de onde continuar; ausente = `fromDay`. */
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    rollupEnabled: v.boolean(),
    metric: v.string(),
    days: v.array(
      v.object({
        day: v.string(),
        status: v.union(v.literal("planned"), v.literal("replaced"), v.literal("skipped_too_big")),
        sourceDocs: v.number(),
        rows: v.number(),
        deleted: v.number(),
      })
    ),
    /** Soma por métrica nos dias desta execução. */
    totals: v.record(v.string(), v.number()),
    sourceDocs: v.number(),
    nextCursor: v.union(v.string(), v.null()),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const pageSize = clampPageSize(args.pageSize);
    if (utcDayStart(args.fromDay) === null || utcDayStart(args.toDay) === null) {
      throw new ConvexError("Período inválido (use AAAA-MM-DD)");
    }
    if (args.fromDay > args.toDay) throw new ConvexError("Início do período depois do fim");
    if (utcDaySpan(args.fromDay, args.toDay) > MAX_RANGE_DAYS) throw new ConvexError(`Período máximo de ${MAX_RANGE_DAYS} dias`);
    if (utcDayStart(args.beforeDay) === null) throw new ConvexError("beforeDay inválido (use AAAA-MM-DD)");
    if (args.beforeDay > utcDay(Date.now())) throw new ConvexError("beforeDay não pode ser depois de hoje (UTC)");
    if (args.toDay >= args.beforeDay) {
      throw new ConvexError("toDay precisa ser anterior a beforeDay (o dia em que a env foi ligada): do corte em diante vale o incremento ao vivo");
    }
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Conta não encontrada");
    const rollupEnabled = metricsRollupEnabled(args.organizationId);
    if (!dryRun && !rollupEnabled) {
      throw new ConvexError("METRICS_ROLLUP desligada para esta conta: ligue a env antes do backfill real");
    }
    let day = args.cursor ?? args.fromDay;
    if (utcDayStart(day) === null || day < args.fromDay) throw new ConvexError("cursor inválido");

    const family: MetricFamily = args.metric;
    const metrics = FAMILY_METRICS[family];
    const days: Array<{ day: string; status: "planned" | "replaced" | "skipped_too_big"; sourceDocs: number; rows: number; deleted: number }> = [];
    const totals: Record<string, number> = {};
    let budget = pageSize;
    let sourceDocs = 0;

    while (day <= args.toDay && days.length < MAX_DAYS_PER_RUN) {
      const result = await computeDayFromSource(ctx, { organizationId: args.organizationId, day, family, maxDocs: budget });
      if (result.truncated) {
        // Orçamento parcial: o dia fica para a próxima execução. Orçamento cheio: o dia não cabe, pula.
        if (budget < pageSize) break;
        days.push({ day, status: "skipped_too_big", sourceDocs: result.sourceDocs, rows: 0, deleted: 0 });
        sourceDocs += result.sourceDocs;
        day = addUtcDays(day, 1);
        break;
      }
      let deleted = 0;
      if (!dryRun) {
        deleted = (await replaceMetricsDay(ctx, { organizationId: args.organizationId, day, metrics, rows: result.rows })).deleted;
      }
      for (const row of result.rows) totals[row.metric] = round((totals[row.metric] ?? 0) + rowTotal(row));
      days.push({ day, status: dryRun ? "planned" : "replaced", sourceDocs: result.sourceDocs, rows: result.rows.length, deleted });
      sourceDocs += result.sourceDocs;
      budget -= result.sourceDocs;
      day = addUtcDays(day, 1);
      if (budget <= 0) break;
    }

    const done = day > args.toDay;
    const nextCursor = done ? null : day;
    if (!dryRun && nextCursor) {
      await ctx.scheduler.runAfter(0, internal.opsMetrics.internalBackfillMetrics, {
        organizationId: args.organizationId,
        metric: args.metric,
        fromDay: args.fromDay,
        toDay: args.toDay,
        beforeDay: args.beforeDay,
        dryRun: false,
        cursor: nextCursor,
        pageSize,
      });
    }
    return { dryRun, rollupEnabled, metric: family, days, totals, sourceDocs, nextCursor, done };
  },
});

export const internalVerifyMetrics = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    day: v.string(),
    /** Família a conferir; ausente = todas. */
    metric: v.optional(familyValidator),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    day: v.string(),
    ok: v.boolean(),
    families: v.array(v.object({ family: v.string(), sourceDocs: v.number(), truncated: v.boolean(), compared: v.number() })),
    divergences: v.array(
      v.object({
        metric: v.string(),
        /** `*` = soma de todas as dimensões (leads_created: a origem não separa importação). */
        dim: v.string(),
        rollup: v.number(),
        source: v.number(),
        /** Totais iguais, mas distribuídos em horas diferentes. */
        hoursDiffer: v.boolean(),
      })
    ),
    divergencesTruncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const pageSize = clampPageSize(args.pageSize);
    if (utcDayStart(args.day) === null) throw new ConvexError("Dia inválido (use AAAA-MM-DD)");
    const families = args.metric ? [args.metric] : METRIC_FAMILIES;
    const report: Array<{ family: string; sourceDocs: number; truncated: boolean; compared: number }> = [];
    const divergences: Array<{ metric: string; dim: string; rollup: number; source: number; hoursDiffer: boolean }> = [];

    for (const family of families) {
      const source = await computeDayFromSource(ctx, { organizationId: args.organizationId, day: args.day, family, maxDocs: pageSize });
      if (source.truncated) {
        report.push({ family, sourceDocs: source.sourceDocs, truncated: true, compared: 0 });
        continue;
      }
      // Chave de comparação: (métrica, dimensão); em leads_created as dimensões são somadas.
      const collapse = family === "leads_created";
      const keyOf = (metric: string, dim: string) => `${metric}\u0000${collapse ? "*" : dim}`;
      const sides = new Map<string, { rollup: number[]; source: number[] }>();
      const side = (key: string) => {
        let entry = sides.get(key);
        if (!entry) {
          entry = { rollup: new Array<number>(24).fill(0), source: new Array<number>(24).fill(0) };
          sides.set(key, entry);
        }
        return entry;
      };
      for (const row of source.rows) {
        const entry = side(keyOf(row.metric, row.dim));
        row.hours.forEach((n, h) => (entry.source[h] += n));
      }
      for (const metric of FAMILY_METRICS[family]) {
        const rows = await readMetricRows(ctx, { organizationId: args.organizationId, metric, fromDay: args.day, toDay: args.day, limit: 2000 });
        for (const row of rows) {
          const entry = side(keyOf(row.metric, row.dim));
          row.hours.forEach((n, h) => (entry.rollup[h] += n));
        }
      }
      for (const [key, entry] of sides) {
        const [metric, dim] = key.split("\u0000");
        const rollup = round(entry.rollup.reduce((s, n) => s + n, 0));
        const src = round(entry.source.reduce((s, n) => s + n, 0));
        const hoursDiffer = entry.rollup.some((n, h) => Math.abs(n - entry.source[h]) > 1e-6);
        if (rollup !== src || hoursDiffer) divergences.push({ metric, dim, rollup, source: src, hoursDiffer: rollup === src && hoursDiffer });
      }
      report.push({ family, sourceDocs: source.sourceDocs, truncated: false, compared: sides.size });
    }

    divergences.sort((a, b) => a.metric.localeCompare(b.metric) || a.dim.localeCompare(b.dim));
    return {
      day: args.day,
      ok: divergences.length === 0 && report.every((f) => !f.truncated),
      families: report,
      divergences: divergences.slice(0, MAX_DIVERGENCES),
      divergencesTruncated: divergences.length > MAX_DIVERGENCES,
    };
  },
});
