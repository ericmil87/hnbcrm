/**
 * Equipe no período: classificação e contas PURAS (sem `ctx`) da linha da equipe, da ficha e das listas.
 *
 * `classifyPeriod` aplica UMA vez a tabela "Como ler" do registro de atribuição (docs/architecture/leads-pipeline.md)
 * e `periodEntries` monta os baldes: a linha usa o tamanho de cada um e a lista devolve os mesmos itens, por isso
 * número = lista. Não recalcule nenhum balde fora daqui.
 *
 *  - recebidos: cada ATRIBUIÇÃO recebida (o lead que saiu e voltou conta duas vezes);
 *  - coorte: os LEADS distintos desses recebidos, pelo estado de hoje (ganho, perdido, em andamento). As três partes
 *    somam `cohort.total`, então a conversão nunca passa de 100%. Vale o estado do lead, quem quer que o tenha fechado.
 *    Lead arquivado sem fechamento fica fora (`countsInReports`), e da espera também, mas segue em "recebidos":
 *    a pessoa o recebeu;
 *  - `won`/`lost`/`wonValue`: eventos do rollup `metricsMemberDaily`; `wonListed`/`lostListed`: os leads que hoje
 *    seguem fechados no período. Divergem com lead reaberto, excluído, ou fechado antes da coleta.
 * Linha `via: "backfill"` (o passado, refeito) conta em "recebidos", na coorte e no tempo até o ACEITE do repasse, e
 * acende `approx`; a resposta não foi medida, então fica fora dos tempos até responder, da espera e dos "sem resposta".
 * Com `asOf` (período anterior "no mesmo ponto"), o que aconteceu depois desse instante não existe: nem atribuição, nem
 * resposta, nem saída, nem fechamento. Só o rollup escapa: tem dia inteiro (`wholeDays` no retorno).
 * Quem não é contato comercial (`isBusinessLead`) CONTA aqui, ao contrário de Relatórios e dos abertos:
 *  - lead classificado como hóspede, fornecedor ou agência (`contactKind`): em tudo;
 *  - lead de contato "não é cliente" (`contacts.relation`): sempre em "recebidos" e, se já estava fechado quando o contato
 *    foi marcado, também na coorte e nos fechados. Se estava aberto, a marca o arquivou e ele saiu da coorte e da espera.
 * O recebido que segue aberto não é lido, e o rollup já contou o fechamento sem saber da marca: tirar só de uma parte
 * quebraria linha = ficha = lista.
 * Tempos corridos, sem horário comercial.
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

export const PERIOD_INVALID = "Período inválido (use AAAA-MM-DD).";
export const PERIOD_REVERSED = "Início do período depois do fim.";
export const PERIOD_TOO_LONG = `Período máximo de ${MAX_PERIOD_DAYS} dias.`;

/** Dias locais da conta (inclusive) e os instantes `[start, end)` deles. */
export type PeriodRange = { fromDay: string; toDay: string; days: number; start: number; end: number };

export function resolvePeriod(fromDay: string, toDay: string, timeZone: string): PeriodRange {
  if (!isValidLocalDate(fromDay) || !isValidLocalDate(toDay) || fromDay < "2000" || toDay >= "2200") {
    throw new ConvexError(PERIOD_INVALID);
  }
  if (fromDay > toDay) throw new ConvexError(PERIOD_REVERSED);
  const days = diffLocalDays(fromDay, toDay) + 1;
  if (days > MAX_PERIOD_DAYS) throw new ConvexError(PERIOD_TOO_LONG);
  return { fromDay, toDay, days, start: atLocalMinutes(fromDay, 0, timeZone), end: atLocalMinutes(toDay, 1440, timeZone) };
}

export type PreviousPeriod = {
  range: PeriodRange;
  asOf: number;
  /** Fim (exclusivo) de quem ENTROU, já no mesmo ponto: sem isto, a manhã de hoje se compararia com o dia inteiro de ontem. */
  entryEnd: number;
};
/**
 * O período anterior, de mesmo tamanho, e o instante em que ele estava "no mesmo ponto": tantos dias depois do
 * início dele quantos já passaram do início do atual.
 */
export function previousPeriod(range: PeriodRange, now: number, timeZone: string): PreviousPeriod {
  const previous = resolvePeriod(addLocalDays(range.fromDay, -range.days), addLocalDays(range.fromDay, -1), timeZone);
  const asOf = now - (range.start - previous.start);
  return { range: previous, asOf, entryEnd: Math.max(previous.start, Math.min(previous.end, asOf + 1)) };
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

/**
 * Entra nas contas de lead? Fora: arquivado sem fechamento (como na foto da equipe) e o que NASCEU arquivado (lead
 * automático de contato que não é cliente). Fechado e arquivado depois conta.
 */
export function countsInReports(lead: ClosureFields & Pick<Doc<"leads">, "archivedAt" | "createdAt">, asOf: number | null): boolean {
  if (lead.archivedAt === undefined) return true;
  if (lead.archivedAt <= lead.createdAt) return false;
  return (asOf !== null && lead.archivedAt > asOf) || leadState(lead, asOf) !== "open";
}

/** Importado direto numa etapa final: o fechamento é da planilha, não do período. */
export function isImportedClosure(lead: Pick<Doc<"leads">, "importedAt" | "closedAt">): boolean {
  return lead.importedAt !== undefined && lead.closedAt === lead.importedAt;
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

export type PeriodLead = Pick<
  Doc<"leads">,
  | "_id" | "closedAt" | "closedType" | "closedOwnerId" | "assignedTo" | "channelConfigId" | "lossReasonKey" | "closedReason"
  | "archivedAt" | "createdAt" | "importedAt" | "pendingAssignmentId"
>;
type Assignment = Doc<"leadAssignments">;
/** `memberKey` já conferido por quem carrega. */
export type MemberDaily = Omit<Doc<"metricsMemberDaily">, "memberKey"> & { memberKey: PeriodKey };

export type PeriodInput = {
  range: PeriodRange;
  assignments: readonly Assignment[];
  metrics: readonly MemberDaily[];
  /** Leads fechados com `closedAt` DENTRO do período. */
  closures: readonly PeriodLead[];
  /** Os leads já lidos. O recebido que não está aqui está aberto e não arquivado (ver `lib/teamPeriodDb.ts`). */
  leads: ReadonlyMap<string, PeriodLead>;
  /** `false` = período anterior: a espera é de agora. */
  measuresWaiting: boolean;
  asOf: number | null;
  members: readonly SnapshotMember[];
  channelOwners: ChannelOwners;
};

/** Conta como recebido? Fora: desfeita, sem crédito, e a da op em massa (`assignedAt` = hora da op). */
export function isReceived(row: Assignment): boolean {
  return row.endReason !== "undone" && row.creditFallback === undefined && !(row.via === "handoff_reply" && row.approx === true);
}

/** Refeita do passado: a resposta não foi medida, então dela só valem o recebimento, a data do aceite e o destino do lead. */
const isBackfill = (row: Assignment) => row.via === "backfill";

/** A pessoa assumiu ou iniciou por conta própria. Aceitar um repasse é reagir a um pedido, não isto. */
function isSelfStarted(row: Assignment): boolean {
  if (isBackfill(row) && row.handoffId !== undefined) return false;
  return row.via === "assume" || row.via === "start" || (row.via !== "handoff" && row.via !== "handoff_reply" && row.assignedBy === row.memberId);
}

/** Linha aberta e sem resposta: só espera de verdade se o lead aponta para ela. */
export function maybeWaiting(row: Assignment): boolean {
  return isReceived(row) && !isBackfill(row) && row.firstReplyAt === undefined && row.endedAt === undefined;
}

type Received = {
  row: Assignment;
  selfStarted: boolean;
  repliedBy: "self" | "other" | "device" | null;
  left: boolean;
  closedNoReply: boolean;
  waiting: boolean;
  /** Tempo A: só a própria resposta a algo que a pessoa RECEBEU. */
  firstReplyMs: number | null;
  requestToReplyMs: number | null;
  requestToAcceptMs: number | null;
};

const elapsed = (from: number | undefined, to: number | undefined): number | null =>
  from === undefined || to === undefined || to < from ? null : to - from;

function classifyReceived(raw: Assignment, { asOf, leads, measuresWaiting }: PeriodInput): Received {
  const until = (at: number | undefined) => (asOf !== null && at !== undefined && at > asOf ? undefined : at);
  const row = { ...raw, firstReplyAt: until(raw.firstReplyAt), endedAt: until(raw.endedAt) };
  const lead = leads.get(row.leadId);
  const leftWithoutReply = !isBackfill(row) && row.firstReplyAt === undefined && row.endedAt !== undefined;
  const repliedBy =
    row.firstReplyAt === undefined ? null : row.firstReplyBy === undefined ? "device" : row.firstReplyBy === row.memberId ? "self" : "other";
  const selfStarted = isSelfStarted(row);
  const byItself = repliedBy === "self" && !isBackfill(row);
  return {
    row,
    selfStarted,
    repliedBy,
    left: leftWithoutReply && row.endReason !== "lead_closed",
    closedNoReply: leftWithoutReply && row.endReason === "lead_closed",
    waiting: measuresWaiting && maybeWaiting(row) && lead?.pendingAssignmentId === row._id && lead.archivedAt === undefined,
    firstReplyMs: byItself && !selfStarted && row.via !== "handoff_reply" ? elapsed(row.assignedAt, row.firstReplyAt) : null,
    requestToReplyMs: byItself ? elapsed(row.requestedAt, row.firstReplyAt) : null,
    requestToAcceptMs: elapsed(row.requestedAt, row.assignedAt),
  };
}

type Slice = { received: Received[]; closures: PeriodLead[]; metrics: MemberDaily[] };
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
    const item = classifyReceived(row, input);
    all.received.push(item);
    sliceOf(row.memberId).received.push(item);
  }
  for (const lead of input.closures) {
    if (isImportedClosure(lead) || leadState(lead, input.asOf) === "open" || !countsInReports(lead, input.asOf)) continue;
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
  "closed_no_reply",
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
    received: [], no_reply_left: [], closed_no_reply: [], still_waiting: [], won: [], lost: [], cohort_won: [], cohort_lost: [], cohort_open: [],
  };
  const { leads, asOf } = period.input;
  const firstOfLead = new Map<string, PeriodEntry>();
  for (const { row, left, closedNoReply, waiting } of slice.received) {
    const entry = { id: row._id, leadId: row.leadId, since: row.assignedAt };
    out.received.push(entry);
    if (left) out.no_reply_left.push(entry);
    if (closedNoReply) out.closed_no_reply.push(entry);
    if (waiting) out.still_waiting.push(entry);
    const known = firstOfLead.get(row.leadId);
    if (!known || compareEntries(entry, known) < 0) firstOfLead.set(row.leadId, entry);
  }
  for (const entry of firstOfLead.values()) {
    const lead = leads.get(entry.leadId);
    if (!lead || countsInReports(lead, asOf)) out[`cohort_${leadState(lead, asOf)}`].push(entry);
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
  /** Trocou de mãos sem resposta. */
  noReplyLeft: number;
  /** Fechado (ganho ou perdido) sem resposta: fora de `noReplyLeft`. */
  closedNoReply: number;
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
    closedNoReply: entries.closed_no_reply.length,
    stillWaiting: period.input.measuresWaiting ? entries.still_waiting.length : null,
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
  /** `null` = menos pessoas que o mínimo com `MIN_CASES_FOR_TIME_MEDIAN` respostas. */
  firstReplyMs: number | null;
  replyBucket: ReplyTimeBucketKey | null;
};

/**
 * O valor do meio entre as pessoas ATIVAS com algum dado no período. `null` com menos de `minPeople`: com duas,
 * daria para deduzir o número do colega (por isso cada tempo repete a conferência entre quem o tem). Para quem é `self`,
 * passe `MIN_PEOPLE_FOR_SELF_MEDIAN`.
 */
export function periodMedian(rows: readonly PeriodRow[], minPeople = MIN_PEOPLE_FOR_MEDIAN): PeriodMedian | null {
  const messages = (r: PeriodRow) => r.messages.app + r.messages.device;
  const people = rows.filter((r) => r.kind === "person" && r.received + messages(r) + r.reply.count + r.won + r.lost > 0);
  if (people.length < minPeople) return null;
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
    firstReplyMs: firstReplies.length >= minPeople ? Math.round(median(firstReplies)) : null,
    replyBucket: withReplies >= minPeople ? medianBucket(replyBuckets) : null,
  };
}

/** Menor janela da comparação: num dia só, a mediana de poucas pessoas quase aponta de quem é o número. */
export const MIN_COMPARISON_DAYS = 7;
const MINUTE_MS = 60_000;

/** A mediana como o atendente a recebe: sem a precisão que permitiria reconhecer o número de um colega. */
export function coarseMedian(m: PeriodMedian): PeriodMedian {
  const step = m.firstReplyMs !== null && m.firstReplyMs > 60 * MINUTE_MS ? 5 * MINUTE_MS : MINUTE_MS;
  return {
    received: Math.round(m.received),
    messages: Math.round(m.messages),
    won: Math.round(m.won),
    // "0 min" não diz nada: o mínimo é 1.
    firstReplyMs: m.firstReplyMs === null ? null : Math.max(MINUTE_MS, Math.round(m.firstReplyMs / step) * step),
    replyBucket: m.replyBucket,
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

/**
 * Motivos dos perdidos do período. `reasons` + `others` + `noReason` = `lostListed`. O texto livre é de quem fechou e
 * pode citar o cliente: sem `freeText`, só as chaves saem nomeadas e o texto soma em `others`.
 */
export function lossReasons(period: ClassifiedPeriod, key: PeriodKey, freeText: boolean): { reasons: LossReason[]; others: number; noReason: number } {
  const groups = new Map<string, LossReason>();
  let noReason = 0;
  let unnamed = 0;
  for (const lead of sliceFor(period, key).closures) {
    if (lead.closedType !== "lost") continue;
    const text = lead.closedReason?.trim().split(/\s+/).join(" ").slice(0, REASON_TEXT_MAX);
    if (!lead.lossReasonKey && !text) {
      noReason++;
      continue;
    }
    if (!lead.lossReasonKey && !freeText) {
      unnamed++;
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
    others: sorted.slice(TOP_LOSS_REASONS).reduce((n, g) => n + g.count, unnamed),
    noReason,
  };
}
