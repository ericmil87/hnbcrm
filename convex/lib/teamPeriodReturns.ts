/**
 * Equipe no período: os validators de retorno e a montagem campo a campo (o `convex-test` não valida `returns` e o
 * runtime recusa campo a mais). As consultas estão em `convex/team.ts`; as contas, em `lib/teamPeriod.ts`.
 */
import { v, type Infer } from "convex/values";
import { REPLY_TIME_BUCKETS } from "./metricsCatalog";
import {
  buildPeriodRow,
  buildPeriodRows,
  classifyPeriod,
  countPeriod,
  isReceived,
  lossReasons,
  periodMedian,
  receivedByWeek,
  type PeriodCounts,
  type PeriodKey,
  type PeriodMedian,
  type PeriodRow,
  type TimeStats,
} from "./teamPeriod";
import type { PeriodSource } from "./teamNotMeasured";
import type { LoadedPeriod, PeriodTruncated } from "./teamPeriodDb";

const orNull = <T extends ReturnType<typeof v.string> | ReturnType<typeof v.number>>(x: T) => v.union(x, v.null());

/** Faixa de `REPLY_TIME_BUCKETS`. */
export const replyBucketValidator = v.union(
  v.literal("lt1m"), v.literal("lt5m"), v.literal("lt15m"), v.literal("lt1h"), v.literal("lt4h"), v.literal("lt24h"), v.literal("gte24h"),
);
type Assert<T extends true> = T;
/** Faixa nova em `REPLY_TIME_BUCKETS` sem par aqui não compila. */
export type ReplyBucketsMatch = Assert<
  (typeof REPLY_TIME_BUCKETS)[number]["key"] extends Infer<typeof replyBucketValidator> ? true : false
>;
export const currencyTotalValidator = v.object({ currency: v.string(), total: v.number() });

const timeStatsValidator = v.object({
  count: v.number(),
  medianMs: orNull(v.number()),
  meanMs: orNull(v.number()),
  /** 7 contagens, na ordem de `REPLY_TIME_BUCKETS`. */
  buckets: v.array(v.number()),
});
const COUNT_FIELDS = {
  messages: v.object({ app: v.number(), device: v.number() }),
  reply: v.object({
    count: v.number(),
    meanMs: orNull(v.number()),
    buckets: v.array(v.number()),
    medianBucket: v.union(replyBucketValidator, v.null()),
  }),
  received: v.number(),
  firstReply: timeStatsValidator,
  answeredByOther: v.number(),
  answeredByDevice: v.number(),
  noReplyLeft: v.number(),
  closedNoReply: v.number(),
  stillWaiting: orNull(v.number()),
  selfStarted: v.number(),
  requestToReply: timeStatsValidator,
  requestToAccept: timeStatsValidator,
  won: v.number(),
  lost: v.number(),
  wonValue: v.array(currencyTotalValidator),
  wonListed: v.number(),
  lostListed: v.number(),
  cohort: v.object({ total: v.number(), won: v.number(), lost: v.number(), open: v.number() }),
};
const countsValidator = v.object(COUNT_FIELDS);
const rowValidator = v.object({
  key: v.union(v.id("teamMembers"), v.literal("shared"), v.literal("none"), v.literal("device")),
  kind: v.union(v.literal("person"), v.literal("removed"), v.literal("shared"), v.literal("none"), v.literal("device")),
  memberId: v.union(v.id("teamMembers"), v.null()),
  name: orNull(v.string()),
  role: v.union(v.literal("admin"), v.literal("manager"), v.literal("agent"), v.literal("ai"), v.null()),
  ...COUNT_FIELDS,
});
export const periodMedianValidator = v.object({
  received: v.number(),
  messages: v.number(),
  won: v.number(),
  firstReplyMs: orNull(v.number()),
  replyBucket: v.union(replyBucketValidator, v.null()),
});
const PERIOD_FIELDS = {
  fromDay: v.string(),
  toDay: v.string(),
  /** Há linha refeita por backfill (atribuições / rollup): mostre "aproximado". */
  approx: v.object({ assignments: v.boolean(), metrics: v.boolean() }),
  truncated: v.object({
    assignments: v.boolean(),
    metrics: v.boolean(),
    closures: v.boolean(),
    cohort: v.boolean(),
    waiting: v.boolean(),
    people: v.boolean(),
  }),
};
/** Só no período anterior. */
const PREVIOUS_FIELDS = {
  /** "No mesmo ponto": até este instante valem atribuições, respostas, fechamentos (`wonListed`, `lostListed`, `loss`) e coorte. */
  asOf: v.number(),
  /**
   * `true` = mensagens, tempo de resposta, `won`, `lost` e `wonValue` vão além de `asOf` (o rollup só tem dia inteiro):
   * avise na tela, ou compare ganhos e perdidos por `wonListed`/`lostListed`.
   */
  wholeDays: v.boolean(),
};
const measuredSinceValidator = v.object({
  /** Primeira atribuição, inclusive as refeitas do passado. */
  assignments: orNull(v.string()),
  metrics: orNull(v.string()),
  /**
   * Primeira atribuição registrada na hora (`via` diferente de "backfill"); `null` = nenhuma. Só dali em diante se medem a
   * espera, os "sem resposta" e os tempos até responder.
   */
  assignmentsLive: v.optional(orNull(v.string())),
});
const teamPeriodValidator = v.object({
  ...PERIOD_FIELDS,
  rows: v.array(rowValidator),
  totals: countsValidator,
  median: v.union(periodMedianValidator, v.null()),
});
const memberPeriodValidator = v.object({
  ...PERIOD_FIELDS,
  member: rowValidator,
  weeks: v.array(v.object({ fromDay: v.string(), toDay: v.string(), received: v.number() })),
  loss: v.object({
    reasons: v.array(v.object({ key: orNull(v.string()), text: orNull(v.string()), count: v.number() })),
    others: v.number(),
    noReason: v.number(),
  }),
});

export const teamPeriodReturns = v.object({
  access: v.literal("team"),
  now: v.number(),
  current: teamPeriodValidator,
  /** `null` sem `compare: true`. */
  previous: v.union(teamPeriodValidator.extend(PREVIOUS_FIELDS), v.null()),
  measuredSince: measuredSinceValidator,
});
export const memberPeriodReturns = v.object({
  access: v.union(v.literal("team"), v.literal("self")),
  now: v.number(),
  isSelf: v.boolean(),
  current: memberPeriodValidator,
  previous: v.union(memberPeriodValidator.extend(PREVIOUS_FIELDS), v.null()),
  measuredSince: measuredSinceValidator,
});
/** `null` em `received`, `messages` ou `won` = a fonte não foi medida no período (coleta desligada ou começou depois dele). */
const comparisonMedianValidator = v.object({
  received: orNull(v.number()),
  messages: orNull(v.number()),
  won: orNull(v.number()),
  firstReplyMs: orNull(v.number()),
  replyBucket: v.union(replyBucketValidator, v.null()),
});
type MeasuredMedian = Infer<typeof comparisonMedianValidator>;
export const myComparisonReturns = v.object({
  /** Pessoas ativas com dado suficientes: 5 para `self`, 3 para a gestão. `false` = nenhum número. */
  enough: v.boolean(),
  median: v.union(comparisonMedianValidator, v.null()),
  truncated: v.boolean(),
});
export const periodLeadsReturns = v.object({
  access: v.union(v.literal("team"), v.literal("self")),
  items: v.array(
    v.object({
      leadId: v.id("leads"),
      title: v.string(),
      contactName: orNull(v.string()),
      boardId: v.id("boards"),
      stageId: v.id("stages"),
      value: v.number(),
      currency: v.string(),
      assignedTo: v.union(v.id("teamMembers"), v.null()),
      assigneeName: orNull(v.string()),
      closedType: v.union(v.literal("won"), v.literal("lost"), v.null()),
      closedAt: orNull(v.number()),
      since: v.number(),
    }),
  ),
  /** O número do cartão: inclui os ocultos. */
  total: v.number(),
  /** Desta página: contados, mas excluídos ou hoje fora da carteira de quem lê. Nada deles sai. Some as páginas. */
  hidden: v.number(),
  nextCursor: orNull(v.string()),
  truncated: v.boolean(),
  /** Como em `getTeamPeriod`. `won` e `lost` saem dos próprios leads: não dependem de nenhuma das duas datas. */
  measuredSince: v.optional(measuredSinceValidator),
});

// ── Montagem ────────────────────────────────────────────────────────────────

const toStats = (s: TimeStats) => ({ count: s.count, medianMs: s.medianMs, meanMs: s.meanMs, buckets: s.buckets });
function toCounts(c: PeriodCounts): Infer<typeof countsValidator> {
  return {
    messages: { app: c.messages.app, device: c.messages.device },
    reply: { count: c.reply.count, meanMs: c.reply.meanMs, buckets: c.reply.buckets, medianBucket: c.reply.medianBucket },
    received: c.received,
    firstReply: toStats(c.firstReply),
    answeredByOther: c.answeredByOther,
    answeredByDevice: c.answeredByDevice,
    noReplyLeft: c.noReplyLeft,
    closedNoReply: c.closedNoReply,
    stillWaiting: c.stillWaiting,
    selfStarted: c.selfStarted,
    requestToReply: toStats(c.requestToReply),
    requestToAccept: toStats(c.requestToAccept),
    won: c.won,
    lost: c.lost,
    wonValue: c.wonValue.map((x) => ({ currency: x.currency, total: x.total })),
    wonListed: c.wonListed,
    lostListed: c.lostListed,
    cohort: { total: c.cohort.total, won: c.cohort.won, lost: c.cohort.lost, open: c.cohort.open },
  };
}
const toRow = (r: PeriodRow): Infer<typeof rowValidator> => ({
  key: r.key, kind: r.kind, memberId: r.memberId, name: r.name, role: r.role, ...toCounts(r),
});
export const toMedian = (m: PeriodMedian): Infer<typeof periodMedianValidator> => ({
  received: m.received, messages: m.messages, won: m.won, firstReplyMs: m.firstReplyMs, replyBucket: m.replyBucket,
});
/** A mediana de `getMyComparison`: o campo cuja fonte não foi medida sai `null`, não 0. */
export const toMeasuredMedian = (m: PeriodMedian, measured: Record<PeriodSource, boolean>): MeasuredMedian => ({
  received: measured.assignments ? m.received : null,
  messages: measured.metrics ? m.messages : null,
  won: measured.metrics ? m.won : null,
  firstReplyMs: measured.replies ? m.firstReplyMs : null,
  replyBucket: measured.metrics ? m.replyBucket : null,
});
const toTruncated = (t: PeriodTruncated) => ({
  assignments: t.assignments, metrics: t.metrics, closures: t.closures, cohort: t.cohort, waiting: t.waiting, people: t.people,
});
function toPeriodFields({ input, truncated }: LoadedPeriod) {
  return {
    fromDay: input.range.fromDay,
    toDay: input.range.toDay,
    approx: {
      assignments: input.assignments.some((row) => row.approx === true && isReceived(row)),
      metrics: input.metrics.some((row) => row.approx === true),
    },
    truncated: toTruncated(truncated),
  };
}

export const toPrevious = <P>(period: P, { asOf, range }: { asOf: number; range: { end: number } }) => ({
  ...period, asOf, wholeDays: range.end > asOf + 1,
});

export function toTeamPeriod(loaded: LoadedPeriod): Infer<typeof teamPeriodValidator> {
  const period = classifyPeriod(loaded.input);
  const rows = buildPeriodRows(period);
  const median = periodMedian(rows);
  return { ...toPeriodFields(loaded), rows: rows.map(toRow), totals: toCounts(countPeriod(period, "all")), median: median && toMedian(median) };
}

export function toMemberPeriod(
  loaded: LoadedPeriod,
  { key, timeZone, freeText }: { key: PeriodKey; timeZone: string; freeText: boolean },
): Infer<typeof memberPeriodValidator> {
  const period = classifyPeriod(loaded.input);
  const { reasons, others, noReason } = lossReasons(period, key, freeText);
  return {
    ...toPeriodFields(loaded),
    member: toRow(buildPeriodRow(period, key)),
    weeks: receivedByWeek(period, key, timeZone).map((w) => ({ fromDay: w.fromDay, toDay: w.toDay, received: w.received })),
    loss: { reasons: reasons.map((r) => ({ key: r.key, text: r.text, count: r.count })), others, noReason },
  };
}
