/**
 * Equipe no período: classificação e contas PURAS (sem `ctx`) da linha da equipe, da ficha e das listas.
 *
 * `classifyPeriod` aplica UMA vez a tabela "Como ler" do registro de atribuição (docs/architecture/leads-pipeline.md)
 * e `periodEntries` monta os baldes: a linha usa o tamanho de cada um e a lista devolve os mesmos itens, por isso
 * número = lista. Não recalcule nenhum balde fora daqui.
 *
 *  - recebidos: cada ATRIBUIÇÃO recebida (o lead que saiu e voltou conta duas vezes);
 *  - coorte: os LEADS distintos desses recebidos, pelo estado de hoje (ganho, perdido, em andamento). As três partes
 *    somam `cohort.total`, então a conversão nunca passa de 100%. Vale o estado do lead, quem quer que o tenha fechado;
 *  - `won`/`lost`/`wonValue`: eventos do rollup `metricsMemberDaily`; `wonListed`/`lostListed`: os leads que hoje
 *    seguem fechados no período. Divergem com lead reaberto, excluído, ou fechado antes da coleta.
 * Tempos corridos, sem horário comercial. Lead arquivado conta (como em `metricsDaily`).
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { isMembershipRevoked } from "./auth";
import type { MemberKey } from "./memberMetrics";
import { REPLY_TIME_BUCKETS, replyTimeBucket, type ReplyTimeBucketKey } from "./metricsCatalog";
import { localDayHour } from "./metricsRead";
import { addLocalDays, atLocalMinutes, diffLocalDays, isValidLocalDate, weekdayOf } from "./schedTime";
import { creditedMember, type ChannelOwners } from "./teamCredit";
import { MIN_PEOPLE_FOR_MEDIAN, compareEntries, median, type SnapshotMember } from "./teamSnapshot";

// ── Período ─────────────────────────────────────────────────────────────────

export const MAX_PERIOD_DAYS = 92;
/** Janelas da ficha livres em qualquer plano, terminando hoje. */
export const FREE_WINDOW_DAYS: readonly number[] = [7, 30];

/** Dias locais da conta (inclusive) e os instantes `[start, end)` deles. */
export type PeriodRange = { fromDay: string; toDay: string; days: number; start: number; end: number };

export function resolvePeriod(fromDay: string, toDay: string, timeZone: string): PeriodRange {
  if (!isValidLocalDate(fromDay) || !isValidLocalDate(toDay) || fromDay < "2000" || toDay >= "2200") {
    throw new ConvexError("Período inválido (use AAAA-MM-DD).");
  }
  if (fromDay > toDay) throw new ConvexError("Início do período depois do fim.");
  const days = diffLocalDays(fromDay, toDay) + 1;
  if (days > MAX_PERIOD_DAYS) throw new ConvexError(`Período máximo de ${MAX_PERIOD_DAYS} dias.`);
  return { fromDay, toDay, days, start: atLocalMinutes(fromDay, 0, timeZone), end: atLocalMinutes(toDay, 1440, timeZone) };
}

/**
 * O período anterior, de mesmo tamanho, e o instante em que ele estava "no mesmo ponto": tantos dias depois do
 * início dele quantos já passaram do início do atual.
 */
export function previousPeriod(range: PeriodRange, now: number, timeZone: string): { range: PeriodRange; asOf: number } {
  const previous = resolvePeriod(addLocalDays(range.fromDay, -range.days), addLocalDays(range.fromDay, -1), timeZone);
  return { range: previous, asOf: now - (range.start - previous.start) };
}

export function isFreeWindow(range: PeriodRange, now: number, timeZone: string): boolean {
  return FREE_WINDOW_DAYS.includes(range.days) && range.toDay === localDayHour(now, timeZone).day;
}

// ── Leads ───────────────────────────────────────────────────────────────────

export type LeadState = "won" | "lost" | "open";
type ClosureFields = Pick<Doc<"leads">, "closedAt" | "closedType">;

/** Estado de hoje; com `asOf`, só vale o que fechou até ali (comparação "no mesmo ponto"). */
export function leadState(lead: ClosureFields | undefined, asOf: number | null): LeadState {
  if (!lead?.closedType) return "open";
  if (asOf !== null && (lead.closedAt === undefined || lead.closedAt > asOf)) return "open";
  return lead.closedType;
}

/** De quem é o lead num relatório: quem o fechou, fixado no fechamento; senão a pessoa de agora. */
export function leadOwner(
  lead: Pick<Doc<"leads">, "closedOwnerId" | "assignedTo" | "channelConfigId">,
  people: { members: readonly SnapshotMember[]; channelOwners: ChannelOwners },
): Id<"teamMembers"> | "shared" | "none" {
  return lead.closedOwnerId ?? creditedMember(lead, people.channelOwners, people.members);
}

// ── Classificação ───────────────────────────────────────────────────────────

/** Pessoa, "shared"/"none" (fechamentos sem pessoa) ou "device" (celular de número sem dono efetivo). */
export type PeriodKey = MemberKey;
export const PERIOD_SPECIAL_KEYS = ["shared", "none", "device"] as const;
type SpecialKey = (typeof PERIOD_SPECIAL_KEYS)[number];
const isSpecialKey = (key: string): key is SpecialKey => (PERIOD_SPECIAL_KEYS as readonly string[]).includes(key);

export type ClosedLead = Pick<
  Doc<"leads">,
  "_id" | "closedAt" | "closedType" | "closedOwnerId" | "assignedTo" | "channelConfigId" | "lossReasonKey" | "closedReason"
>;
type Assignment = Doc<"leadAssignments">;
/** `memberKey` já conferido por quem carrega. */
export type MemberDaily = Omit<Doc<"metricsMemberDaily">, "memberKey"> & { memberKey: PeriodKey };

export type PeriodInput = {
  range: PeriodRange;
  assignments: readonly Assignment[];
  metrics: readonly MemberDaily[];
  /** Leads fechados com `closedAt` DENTRO do período. */
  closures: readonly ClosedLead[];
  /** Todos os fechados conhecidos, do início do período até hoje: o lead recebido que não está aqui está aberto. */
  closedLeads: ReadonlyMap<string, ClosedLead>;
  /** `leads.pendingAssignmentId` dos leads com linha aberta e sem resposta; `null` = não lido. */
  pending: ReadonlySet<string> | null;
  asOf: number | null;
  members: readonly SnapshotMember[];
  channelOwners: ChannelOwners;
};

/** Conta como recebido? Fora: desfeita, sem crédito, e a da op em massa (`assignedAt` = hora da op). */
export function isReceived(row: Assignment): boolean {
  return row.endReason !== "undone" && row.creditFallback === undefined && !(row.via === "handoff_reply" && row.approx === true);
}

/** A pessoa assumiu ou iniciou por conta própria. Aceitar um repasse é reagir a um pedido, não isto. */
function isSelfStarted(row: Assignment): boolean {
  return row.via === "assume" || row.via === "start" || (row.via !== "handoff" && row.via !== "handoff_reply" && row.assignedBy === row.memberId);
}

/** Linha aberta e sem resposta: só espera de verdade se o lead aponta para ela. */
export function maybeWaiting(row: Assignment): boolean {
  return isReceived(row) && row.firstReplyAt === undefined && row.endedAt === undefined;
}

type Received = {
  row: Assignment;
  selfStarted: boolean;
  repliedBy: "self" | "other" | "device" | null;
  left: boolean;
  waiting: boolean;
  /** Tempo A: só a própria resposta a algo que a pessoa RECEBEU. */
  firstReplyMs: number | null;
  requestToReplyMs: number | null;
  requestToAcceptMs: number | null;
};

const elapsed = (from: number | undefined, to: number | undefined): number | null =>
  from === undefined || to === undefined || to < from ? null : to - from;

function classifyReceived(row: Assignment, pending: ReadonlySet<string> | null): Received {
  const repliedBy =
    row.firstReplyAt === undefined ? null : row.firstReplyBy === undefined ? "device" : row.firstReplyBy === row.memberId ? "self" : "other";
  const selfStarted = isSelfStarted(row);
  const byItself = repliedBy === "self";
  return {
    row,
    selfStarted,
    repliedBy,
    left: repliedBy === null && row.endedAt !== undefined,
    waiting: maybeWaiting(row) && pending !== null && pending.has(row._id),
    firstReplyMs: byItself && !selfStarted && row.via !== "handoff_reply" ? elapsed(row.assignedAt, row.firstReplyAt) : null,
    requestToReplyMs: byItself ? elapsed(row.requestedAt, row.firstReplyAt) : null,
    requestToAcceptMs: elapsed(row.requestedAt, row.assignedAt),
  };
}

type Slice = { received: Received[]; closures: ClosedLead[]; metrics: MemberDaily[] };
export type ClassifiedPeriod = {
  input: PeriodInput;
  all: Slice;
  byKey: Map<PeriodKey, Slice>;
};
const emptySlice = (): Slice => ({ received: [], closures: [], metrics: [] });

export function classifyPeriod(input: PeriodInput): ClassifiedPeriod {
  const all = emptySlice();
  const byKey = new Map<PeriodKey, Slice>();
  const sliceOf = (key: PeriodKey) => {
    let slice = byKey.get(key);
    if (!slice) byKey.set(key, (slice = emptySlice()));
    return slice;
  };
  for (const row of input.assignments) {
    if (!isReceived(row)) continue;
    const item = classifyReceived(row, input.pending);
    all.received.push(item);
    sliceOf(row.memberId).received.push(item);
  }
  for (const lead of input.closures) {
    all.closures.push(lead);
    sliceOf(leadOwner(lead, input)).closures.push(lead);
  }
  for (const row of input.metrics) {
    all.metrics.push(row);
    sliceOf(row.memberKey).metrics.push(row);
  }
  return { input, all, byKey };
}

const sliceFor = (period: ClassifiedPeriod, key: PeriodKey | "all"): Slice =>
  key === "all" ? period.all : (period.byKey.get(key) ?? emptySlice());

// ── Baldes ──────────────────────────────────────────────────────────────────

export const PERIOD_BUCKETS = [
  "received",
  "no_reply_left",
  "still_waiting",
  "won",
  "lost",
  "cohort_won",
  "cohort_lost",
  "cohort_open",
] as const;
export type PeriodBucket = (typeof PERIOD_BUCKETS)[number];
/** `since` = quando recebeu; em `won` e `lost`, quando fechou. */
export type PeriodEntry = { id: string; leadId: Id<"leads">; since: number };

/** Os itens de cada balde, do mais antigo para o mais novo. */
export function periodEntries(period: ClassifiedPeriod, key: PeriodKey | "all"): Record<PeriodBucket, PeriodEntry[]> {
  const slice = sliceFor(period, key);
  const out: Record<PeriodBucket, PeriodEntry[]> = {
    received: [], no_reply_left: [], still_waiting: [], won: [], lost: [], cohort_won: [], cohort_lost: [], cohort_open: [],
  };
  const firstOfLead = new Map<string, PeriodEntry>();
  for (const { row, left, waiting } of slice.received) {
    const entry = { id: row._id, leadId: row.leadId, since: row.assignedAt };
    out.received.push(entry);
    if (left) out.no_reply_left.push(entry);
    if (waiting) out.still_waiting.push(entry);
    const known = firstOfLead.get(row.leadId);
    if (!known || compareEntries(entry, known) < 0) firstOfLead.set(row.leadId, entry);
  }
  for (const entry of firstOfLead.values()) {
    out[`cohort_${leadState(period.input.closedLeads.get(entry.leadId), period.input.asOf)}`].push(entry);
  }
  for (const lead of slice.closures) {
    if (lead.closedType && lead.closedAt !== undefined) out[lead.closedType].push({ id: lead._id, leadId: lead._id, since: lead.closedAt });
  }
  for (const bucket of PERIOD_BUCKETS) out[bucket].sort(compareEntries);
  return out;
}

// ── Contas ──────────────────────────────────────────────────────────────────

/** Mediana EXATA (uma medida por caso). `buckets` na ordem de `REPLY_TIME_BUCKETS`. */
export type TimeStats = { count: number; medianMs: number | null; meanMs: number | null; buckets: number[] };
function timeStats(values: readonly (number | null)[]): TimeStats {
  const known = values.filter((v): v is number => v !== null);
  const buckets = REPLY_TIME_BUCKETS.map(() => 0);
  for (const ms of known) buckets[bucketIndex(replyTimeBucket(ms))]++;
  return {
    count: known.length,
    medianMs: known.length ? Math.round(median(known)) : null,
    meanMs: known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null,
    buckets,
  };
}
const bucketIndex = (key: ReplyTimeBucketKey) => REPLY_TIME_BUCKETS.findIndex((b) => b.key === key);

/** Faixa do caso do meio (com quantidade par, o menor dos dois). */
export function medianBucket(buckets: readonly number[]): ReplyTimeBucketKey | null {
  const total = buckets.reduce((a, b) => a + b, 0);
  let seen = 0;
  for (let i = 0; i < REPLY_TIME_BUCKETS.length; i++) {
    seen += buckets[i] ?? 0;
    if (total > 0 && seen >= total / 2) return REPLY_TIME_BUCKETS[i].key;
  }
  return null;
}

export type CurrencyTotal = { currency: string; total: number };
/** Uma entrada por moeda, da maior para a menor. Nunca some as entradas. */
export function currencyTotals(totals: ReadonlyMap<string, number>): CurrencyTotal[] {
  return [...totals]
    .map(([currency, total]) => ({ currency, total: Math.round(total * 100) / 100 }))
    .sort((a, b) => b.total - a.total || (a.currency < b.currency ? -1 : 1));
}

export type PeriodCounts = {
  messages: { app: number; device: number };
  /** Tempo B: mensagem do cliente → resposta. A mediana só existe como faixa. */
  reply: { count: number; meanMs: number | null; buckets: number[]; medianBucket: ReplyTimeBucketKey | null };
  received: number;
  /** Tempo A: lead recebido → primeira resposta da própria pessoa. */
  firstReply: TimeStats;
  answeredByOther: number;
  /** Celular de número sem dono efetivo: respondido, sem autor. */
  answeredByDevice: number;
  noReplyLeft: number;
  /** `null` no período anterior: a espera é de agora. */
  stillWaiting: number | null;
  selfStarted: number;
  requestToReply: TimeStats;
  requestToAccept: TimeStats;
  won: number;
  lost: number;
  wonValue: CurrencyTotal[];
  wonListed: number;
  lostListed: number;
  cohort: { total: number; won: number; lost: number; open: number };
};

export function countPeriod(period: ClassifiedPeriod, key: PeriodKey | "all"): PeriodCounts {
  const { received, metrics } = sliceFor(period, key);
  const entries = periodEntries(period, key);
  const sum = (pick: (row: MemberDaily) => number) => metrics.reduce((n, row) => n + pick(row), 0);
  const buckets = REPLY_TIME_BUCKETS.map((_, i) => sum((row) => row.replyBuckets[i] ?? 0));
  const replyCount = sum((row) => row.replyCount);
  const wonValue = new Map<string, number>();
  for (const row of metrics) {
    for (const [currency, value] of Object.entries(row.wonValue ?? {})) wonValue.set(currency, (wonValue.get(currency) ?? 0) + value);
  }
  const [won, lost, open] = [entries.cohort_won.length, entries.cohort_lost.length, entries.cohort_open.length];
  return {
    messages: { app: sum((row) => row.msgsApp), device: sum((row) => row.msgsDevice) },
    reply: {
      count: replyCount,
      meanMs: replyCount ? Math.round(sum((row) => row.replySumMs) / replyCount) : null,
      buckets,
      medianBucket: medianBucket(buckets),
    },
    received: entries.received.length,
    firstReply: timeStats(received.map((r) => r.firstReplyMs)),
    answeredByOther: received.filter((r) => r.repliedBy === "other").length,
    answeredByDevice: received.filter((r) => r.repliedBy === "device").length,
    noReplyLeft: entries.no_reply_left.length,
    stillWaiting: period.input.pending === null ? null : entries.still_waiting.length,
    selfStarted: received.filter((r) => r.selfStarted).length,
    requestToReply: timeStats(received.map((r) => r.requestToReplyMs)),
    requestToAccept: timeStats(received.map((r) => r.requestToAcceptMs)),
    won: sum((row) => row.won),
    lost: sum((row) => row.lost),
    wonValue: currencyTotals(wonValue),
    wonListed: entries.won.length,
    lostListed: entries.lost.length,
    cohort: { total: won + lost + open, won, lost, open },
  };
}

export type PeriodRow = PeriodCounts & {
  key: PeriodKey;
  /** "removed" = saiu da equipe ou o vínculo foi purgado (`name: null`). */
  kind: "person" | "removed" | SpecialKey;
  memberId: Id<"teamMembers"> | null;
  name: string | null;
  role: SnapshotMember["role"] | null;
};

/** Quem é a chave: a mesma resposta na equipe, na ficha e na divisão por pessoa. */
export function describeKey(key: PeriodKey, members: readonly SnapshotMember[]): Pick<PeriodRow, "key" | "kind" | "memberId" | "name" | "role"> {
  if (isSpecialKey(key)) return { key, kind: key, memberId: null, name: null, role: null };
  const member = members.find((m) => m._id === key);
  return {
    key,
    kind: member && !isMembershipRevoked(member) ? "person" : "removed",
    memberId: key,
    name: member?.name ?? null,
    role: member?.role ?? null,
  };
}

export function buildPeriodRow(period: ClassifiedPeriod, key: PeriodKey): PeriodRow {
  return { ...describeKey(key, period.input.members), ...countPeriod(period, key) };
}

const KIND_ORDER: Record<PeriodRow["kind"], number> = { person: 0, removed: 1, none: 2, shared: 3, device: 4 };

/** Pessoas em ordem alfabética, depois quem saiu e as chaves sem pessoa. Atendente ativo aparece mesmo zerado. */
export function buildPeriodRows(period: ClassifiedPeriod): PeriodRow[] {
  const keys = new Set<PeriodKey>(period.byKey.keys());
  for (const m of period.input.members) {
    if (m.type === "human" && !isMembershipRevoked(m) && m.role !== "admin" && m.role !== "manager") keys.add(m._id);
  }
  return [...keys]
    .map((key) => buildPeriodRow(period, key))
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.name ?? "").localeCompare(b.name ?? "", "pt-BR") || (a.key < b.key ? -1 : 1));
}

/** Abaixo disto o tempo de uma pessoa não entra na mediana da equipe (uma resposta só não diz nada). */
export const MIN_CASES_FOR_TIME_MEDIAN = 5;

export type PeriodMedian = {
  received: number;
  messages: number;
  won: number;
  /** `null` = menos de 3 pessoas com `MIN_CASES_FOR_TIME_MEDIAN` respostas. */
  firstReplyMs: number | null;
  replyBucket: ReplyTimeBucketKey | null;
};

/**
 * O valor do meio entre as pessoas ATIVAS com algum dado no período. `null` com menos de `MIN_PEOPLE_FOR_MEDIAN`: com
 * duas, daria para deduzir o número do colega (por isso cada tempo repete a conferência entre quem o tem).
 */
export function periodMedian(rows: readonly PeriodRow[]): PeriodMedian | null {
  const messages = (r: PeriodRow) => r.messages.app + r.messages.device;
  const people = rows.filter((r) => r.kind === "person" && r.received + messages(r) + r.reply.count + r.won + r.lost > 0);
  if (people.length < MIN_PEOPLE_FOR_MEDIAN) return null;
  const firstReplies = people.flatMap((r) => (r.firstReply.count >= MIN_CASES_FOR_TIME_MEDIAN ? (r.firstReply.medianMs ?? []) : []));
  const replyBuckets = REPLY_TIME_BUCKETS.map(() => 0);
  let withReplies = 0;
  for (const { reply } of people) {
    if (reply.count < MIN_CASES_FOR_TIME_MEDIAN || reply.medianBucket === null) continue;
    replyBuckets[bucketIndex(reply.medianBucket)]++;
    withReplies++;
  }
  return {
    received: median(people.map((r) => r.received)),
    messages: median(people.map(messages)),
    won: median(people.map((r) => r.won)),
    firstReplyMs: firstReplies.length >= MIN_PEOPLE_FOR_MEDIAN ? Math.round(median(firstReplies)) : null,
    replyBucket: withReplies >= MIN_PEOPLE_FOR_MEDIAN ? medianBucket(replyBuckets) : null,
  };
}

// ── Só na ficha ─────────────────────────────────────────────────────────────

export type WeekCount = { fromDay: string; toDay: string; received: number };

/** Recebidos por semana de calendário (segunda a domingo), com as pontas cortadas no período. */
export function receivedByWeek(period: ClassifiedPeriod, key: PeriodKey, timeZone: string): WeekCount[] {
  const { range } = period.input;
  const weeks: WeekCount[] = [];
  for (let fromDay = range.fromDay; fromDay <= range.toDay; ) {
    const sunday = addLocalDays(fromDay, (7 - weekdayOf(fromDay)) % 7);
    const toDay = sunday < range.toDay ? sunday : range.toDay;
    weeks.push({ fromDay, toDay, received: 0 });
    fromDay = addLocalDays(toDay, 1);
  }
  for (const { row } of sliceFor(period, key).received) {
    const { day } = localDayHour(row.assignedAt, timeZone);
    const week = weeks.find((w) => day >= w.fromDay && day <= w.toDay);
    if (week) week.received++;
  }
  return weeks;
}

const TOP_LOSS_REASONS = 6;
const REASON_TEXT_MAX = 120;
/** `key` da lista de motivos, ou `text` livre quando não houver. */
export type LossReason = { key: string | null; text: string | null; count: number };

/** Motivos dos perdidos do período. `reasons` + `others` + `noReason` = `lostListed`. */
export function lossReasons(period: ClassifiedPeriod, key: PeriodKey): { reasons: LossReason[]; others: number; noReason: number } {
  const groups = new Map<string, LossReason>();
  let noReason = 0;
  for (const lead of sliceFor(period, key).closures) {
    if (lead.closedType !== "lost") continue;
    const text = lead.closedReason?.trim().split(/\s+/).join(" ").slice(0, REASON_TEXT_MAX);
    if (!lead.lossReasonKey && !text) {
      noReason++;
      continue;
    }
    const id = lead.lossReasonKey ? `k:${lead.lossReasonKey}` : `t:${text!.toLocaleLowerCase("pt-BR")}`;
    const group = groups.get(id) ?? { key: lead.lossReasonKey || null, text: lead.lossReasonKey ? null : text!, count: 0 };
    group.count++;
    groups.set(id, group);
  }
  const sorted = [...groups].sort(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1)).map(([, group]) => group);
  return {
    reasons: sorted.slice(0, TOP_LOSS_REASONS),
    others: sorted.slice(TOP_LOSS_REASONS).reduce((n, g) => n + g.count, 0),
    noReason,
  };
}
