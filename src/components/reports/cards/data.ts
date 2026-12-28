/**
 * Leituras dos cartões de Relatórios. Cartões com a mesma consulta fazem uma leitura só, por isso todos
 * passam por estes hooks, com os mesmos argumentos.
 *
 * De onde sai cada número: medidas de lead por `reports.getLeadSplit`; o resto (conversas, unidade,
 * departamento, anúncio, motivo) pela mesma `centralAnalytics.getCentralDashboard` da tela de antes.
 * Com filtro de unidade, que a divisão não aceita, as medidas de lead também saem da Central.
 *
 * O período anterior só sai daqui quando pode ser comparado: os dois lidos por inteiro e, nas medidas que
 * dependem de coleta, os dois medidos.
 */
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { CardMetric, CardSplit } from "../../../../convex/lib/widgetCatalog";
import { localDayHour, safeMetricsTimezone } from "../../../../convex/lib/metricsRead";
import type { OrgModules } from "@/hooks/useOrgModules";
import { useCardData, useCardQuery, type CardQueryResult } from "@/components/cards/CardDataProvider";
import type { CardFilters, CardProps, CardStatus } from "@/components/cards/registry";
import { isPermissionError } from "@/lib/reportsScreen";
import { measurementOf, sameCurrency, samePointInPrevious, type ComparePoint } from "@/lib/reportCompare";
import { mainCurrency, totalIn, type MoneyTotal } from "@/lib/reportNumbers";
import { isPartialDay, previousRange, type DayRange } from "@/lib/reportPeriod";
import { useReportsPage } from "../reportsContext";

/** Desde quando a conta mede; ausente = o servidor ainda não diz. */
interface MeasuredSince {
  measuredSince?: string | null;
}
export type LeadSplit = NonNullable<FunctionReturnType<typeof api.reports.getLeadSplit>> & MeasuredSince;
export type SplitGroup = LeadSplit["groups"][number];
export type CentralData = NonNullable<FunctionReturnType<typeof api.centralAnalytics.getCentralDashboard>>;

type CardContext = Pick<CardProps, "organizationId" | "period" | "filters">;
export type Read = Pick<CardQueryResult<unknown>, "data" | "status" | "retry" | "error">;
/** De onde saiu o número: decide o "i" e o aviso de corte. */
export type Source = "leads" | "central" | "counters";

/** Por que o número não aparece, embora a leitura não tenha falhado. */
export type Block = "filter" | "currency" | "currency_cut" | "other_currency" | "not_measured" | "not_yet";

/** Uma leitura pedida só às vezes: fora da vez, não segura o cartão em "carregando". */
export function wanted<T>(when: boolean, read: CardQueryResult<T>): Read[] {
  return when ? [read] : [];
}

/** O estado do cartão a partir das leituras de que ele depende. `null` = a pessoa não pode ver. */
export function readState(reads: readonly Read[]): { status: CardStatus; onRetry?: () => void } {
  if (reads.some((r) => isPermissionError(r.error))) return { status: "forbidden" };
  const failed = reads.filter((r) => r.status === "error");
  if (failed.length > 0) return { status: "error", onRetry: () => failed.forEach((r) => r.retry()) };
  if (reads.some((r) => r.status === "loading")) return { status: "loading" };
  if (reads.some((r) => r.data === null)) return { status: "forbidden" };
  return { status: "ready" };
}

// ── Filtros que cada fonte aceita ───────────────────────────────────────────

const hasLeadFilter = (f: CardFilters) => !!(f.boardId || f.memberId || f.sourceId);
/** A Central só sabe filtrar por unidade. */
export const centralBlocked = (f: CardFilters): boolean => hasLeadFilter(f) || !!f.channelConfigId;
/** A divisão de leads não conhece unidade nem número. */
export const splitBlocked = (f: CardFilters): boolean => !!(f.unitId || f.channelConfigId);
/** Contadores diários (tempo de resposta, mensagens, pedidos da IA) são da conta inteira. */
export const rollupBlocked = (f: CardFilters): boolean => hasLeadFilter(f) || splitBlocked(f);

// ── Conta ───────────────────────────────────────────────────────────────────

export interface Account {
  currency: string;
  timeZone: string;
  modules: OrgModules;
  /** O período é só o dia de hoje, que ainda não acabou. */
  partialDay: boolean;
  /** O período termina hoje: ainda corre. */
  running: boolean;
}

type OrgDoc = { _id: string; settings?: { currency?: string; timezone?: string } };

/** Moeda, fuso e módulos. As duas consultas já estão assinadas pelo app: aqui não há leitura nova. */
export function useAccount({ organizationId, period }: Pick<CardProps, "organizationId" | "period">): {
  account: Account | undefined;
  reads: Read[];
} {
  const { now } = useCardData();
  const orgs = useCardQuery(api.organizations.getUserOrganizations, {});
  const modules = useCardQuery(api.orgModules.getOrgModules, { organizationId });
  const reads = [orgs, modules];
  if (!orgs.data || !modules.data) return { account: undefined, reads };
  const settings = (orgs.data as OrgDoc[]).find((o) => o._id === organizationId)?.settings;
  const timeZone = safeMetricsTimezone(settings?.timezone);
  const today = localDayHour(now, timeZone).day;
  return {
    account: {
      currency: settings?.currency || "BRL",
      timeZone,
      modules: modules.data,
      partialDay: isPartialDay(period, today),
      running: period.to === today,
    },
    reads,
  };
}

// ── Consultas ───────────────────────────────────────────────────────────────

const leadFilters = ({ boardId, memberId, sourceId }: CardFilters) => ({
  ...(boardId ? { boardId } : {}),
  ...(memberId ? { memberId } : {}),
  ...(sourceId ? { sourceId } : {}),
});

export function useLeadSplit(
  { organizationId, period, filters }: CardContext,
  metric: CardMetric,
  splitBy: CardSplit,
  { range = period, fieldKey, asOf, when = true }: { range?: DayRange; fieldKey?: string; asOf?: number; when?: boolean } = {}
) {
  const { now } = useCardData();
  return useCardQuery(
    api.reports.getLeadSplit,
    when
      ? {
          organizationId,
          fromDay: range.from,
          toDay: range.to,
          now,
          metric,
          splitBy,
          ...(fieldKey ? { fieldKey } : {}),
          ...(asOf === undefined ? {} : { asOf }),
          ...leadFilters(filters),
        }
      : "skip"
  );
}

const LEAD_METRICS: readonly CardMetric[] = ["new_leads", "sales", "sales_value", "sales_conversion", "lost_leads"];
/** Conta leads (e não os contadores diários da conta). */
export const isLeadMetric = (metric: CardMetric) => LEAD_METRICS.includes(metric);

/** Número de um período fechado contra outro fechado, ou o anterior inteiro contra um que ainda corre. */
const wholePoint = (account: Account | undefined): ComparePoint => (account?.running ? "whole" : "closed");

/**
 * O período anterior. Se o de agora ainda corre, vai só até o mesmo ponto; o servidor que não aceita `asOf`
 * recusa a leitura, e aí vale o anterior inteiro, dito assim na tela. Os contadores diários só têm dia inteiro.
 */
export function useEarlierSplit(
  card: CardContext,
  account: Account | undefined,
  metric: CardMetric,
  splitBy: CardSplit,
  { fieldKey, whole = false, when = true }: { fieldKey?: string; whole?: boolean; when?: boolean } = {}
) {
  const { now } = useCardData();
  const range = previousRange(card.period);
  const ready = when && !!account;
  const asOf = account?.running && !whole && isLeadMetric(metric) ? samePointInPrevious(card.period, now, account.timeZone) : undefined;
  const cut = useLeadSplit(card, metric, splitBy, { range, fieldKey, asOf, when: ready && asOf !== undefined });
  const viaCut = asOf !== undefined && cut.status !== "error";
  const full = useLeadSplit(card, metric, splitBy, { range, fieldKey, when: ready && !viaCut });
  return { read: viaCut ? cut : full, point: viaCut ? ("same_point" as const) : wholePoint(account) };
}

export function useCentral(
  { organizationId, period, filters }: CardContext,
  { range = period, when = true }: { range?: DayRange; when?: boolean } = {}
) {
  return useCardQuery(
    api.centralAnalytics.getCentralDashboard,
    when && !centralBlocked(filters)
      ? { organizationId, fromDate: range.from, toDate: range.to, ...(filters.unitId ? { unitId: filters.unitId } : {}) }
      : "skip"
  );
}

/** O que o teto de leitura cortou. Com qualquer um dos dois cortado não há comparação. */
export function cutOf(current: { data?: unknown }, previous: { data?: unknown } | false) {
  const isCut = (read: { data?: unknown }) => !!(read.data as { truncated?: boolean } | null | undefined)?.truncated;
  const truncated = isCut(current);
  const previousCut = !!previous && isCut(previous);
  return { truncated, previousCut, comparable: !truncated && !previousCut };
}

/** O período de agora e, com a comparação ligada, o anterior (a Central só sabe o período inteiro). */
export function useCentralPair(card: CardContext, { compare: wantsPrevious = true }: { compare?: boolean } = {}) {
  const { compare } = useReportsPage();
  const { account } = useAccount(card);
  const blocked = centralBlocked(card.filters);
  const withPrevious = compare && wantsPrevious && !blocked;
  const current = useCentral(card);
  const previous = useCentral(card, { range: previousRange(card.period), when: withPrevious });
  const cut = cutOf(current, withPrevious && previous);
  return {
    current: current.data ?? undefined,
    previous: cut.comparable ? (previous.data ?? undefined) : undefined,
    point: wholePoint(account),
    truncated: cut.truncated,
    previousCut: cut.previousCut,
    reads: [current, ...wanted(withPrevious, previous)] as Read[],
    block: blocked ? ("filter" as const) : undefined,
  };
}

/**
 * A Central soma o valor sem separar moeda. Estas leituras dizem em que moeda a conta vendeu em cada período:
 * com mais de uma, o número da Central não pode ser mostrado; com moedas diferentes, não pode ser comparado.
 * Leitura cortada também não garante moeda única: a outra pode estar no que não foi lido.
 * A venda importada fica fora daqui e dentro da soma da Central, e nada no retorno diz a moeda dela: o "i" avisa
 * (`centralDefinition`).
 */
export function useCentralMoney(
  card: CardContext,
  account: Account | undefined,
  { when = true, compare: wantsPrevious = false }: { when?: boolean; compare?: boolean } = {}
) {
  const { compare } = useReportsPage();
  const open: CardContext = { ...card, filters: {} };
  const read = when && !centralBlocked(card.filters);
  const withPrevious = read && wantsPrevious && compare;
  const sales = useLeadSplit(open, "sales_value", "day", { when: read });
  const earlier = useEarlierSplit(open, account, "sales_value", "total", { whole: true, when: withPrevious }).read;
  const values = sales.data?.total.values ?? [];
  const currency = mainCurrency(values, account?.currency ?? "BRL");
  return {
    reads: [...wanted(read, sales), ...wanted(withPrevious, earlier)],
    currency,
    /** Por que o valor somado não pode aparecer. */
    unsafe: values.length > 1 ? ("currency" as const) : sales.data?.truncated ? ("currency_cut" as const) : undefined,
    comparable:
      sameCurrency(values, earlier.data?.total.values ?? [], currency) && !sales.data?.truncated && !earlier.data?.truncated,
  };
}

// ── Medida com série diária e período anterior ──────────────────────────────

export interface MeasurePoint {
  day: string;
  count: number;
  values: MoneyTotal[];
}

export interface MeasureTotal {
  count: number;
  values: MoneyTotal[];
}

export interface Measure {
  current?: MeasureTotal;
  /** Ausente com a comparação desligada ou quando os dois períodos não se comparam (corte, falta de medida). */
  previous?: MeasureTotal;
  point: ComparePoint;
  /** Os dois períodos venderam na mesma e única moeda. */
  sameMoney: boolean;
  daily: MeasurePoint[];
  source: Source;
  /** O período de agora bateu no teto de leitura. */
  truncated: boolean;
  /** Só o anterior bateu: o número de agora está inteiro, mas não há com o que comparar. */
  previousCut: boolean;
  block?: Block;
  measuredSince?: string;
  /** O servidor disse desde quando mede. */
  known?: boolean;
  reads: Read[];
}

const blockedMeasure = (source: Source): Measure => ({ point: "closed", sameMoney: false, daily: [], source, truncated: false, previousCut: false, block: "filter", reads: [] });

const CENTRAL_FIELD = {
  new_leads: "leads",
  sales_value: "converted",
} as const;

/** Leads novos e vendas (com valor), pela divisão ou, com unidade escolhida, pela Central. */
export function useLeadMeasure(
  card: CardContext,
  metric: keyof typeof CENTRAL_FIELD,
  account: Account | undefined,
  /** `whole`: o anterior inteiro, para uma média por dia. */
  { whole = false }: { whole?: boolean } = {}
): Measure {
  const { compare } = useReportsPage();
  const { filters, period } = card;
  const byUnit = !!filters.unitId;
  const blocked = byUnit ? centralBlocked(filters) : splitBlocked(filters);
  const viaSplit = !blocked && !byUnit;

  const now = useLeadSplit(card, metric, "day", { when: viaSplit });
  const earlier = useEarlierSplit(card, account, metric, "total", { whole, when: viaSplit && compare });
  const central = useCentral(card, { when: byUnit });
  const centralBefore = useCentral(card, { range: previousRange(period), when: byUnit && compare });
  const isValue = metric === "sales_value";
  const money = useCentralMoney(card, account, { when: byUnit && isValue, compare: true });

  if (blocked) return blockedMeasure(byUnit ? "central" : "leads");
  if (viaSplit) {
    const cut = cutOf(now, compare && earlier.read);
    const values = now.data?.total.values ?? [];
    return {
      current: now.data?.total,
      previous: compare && cut.comparable ? earlier.read.data?.total : undefined,
      point: earlier.point,
      sameMoney: sameCurrency(values, earlier.read.data?.total.values ?? [], mainCurrency(values, account?.currency ?? "BRL")),
      daily: (now.data?.groups ?? []).map((g) => ({ day: g.key, count: g.count, values: g.values })),
      source: "leads",
      truncated: cut.truncated,
      previousCut: cut.previousCut,
      reads: [now, ...wanted(compare, earlier.read)],
    };
  }
  const field = CENTRAL_FIELD[metric];
  const valuesOf = (total: number): MoneyTotal[] => (isValue && total > 0 ? [{ currency: money.currency, total }] : []);
  const totalOf = (data: CentralData | null | undefined): MeasureTotal | undefined =>
    data ? { count: data.totals[field], values: valuesOf(data.totals.revenue) } : undefined;
  const cut = cutOf(central, compare && centralBefore);
  return {
    current: totalOf(central.data),
    previous: compare && cut.comparable ? totalOf(centralBefore.data) : undefined,
    point: wholePoint(account),
    sameMoney: money.comparable,
    daily: (central.data?.daily ?? []).map((d) => ({ day: d.date, count: d[field], values: valuesOf(d.revenue) })),
    source: "central",
    truncated: cut.truncated,
    previousCut: cut.previousCut,
    ...(money.unsafe ? { block: money.unsafe } : {}),
    reads: [central, ...wanted(compare, centralBefore), ...money.reads],
  };
}

/** Dia sem medição não é zero: fica fora do gráfico e da planilha. */
export function measuredDays(data: LeadSplit | null | undefined): SplitGroup[] {
  const since = data?.measuredSince;
  return (data?.groups ?? []).filter((g) => !since || g.key >= since);
}

/** Mensagens e pedidos da IA por dia, dos contadores da conta. */
export function useRollupMeasure(card: CardContext, account: Account | undefined, metric: "inbound_messages" | "ai_help_requests"): Measure {
  const { compare } = useReportsPage();
  const blocked = rollupBlocked(card.filters);
  const now = useLeadSplit(card, metric, "day", { when: !blocked });
  const earlier = useEarlierSplit(card, account, metric, "total", { when: !blocked && compare });
  if (blocked) return blockedMeasure("counters");
  const measurement = measurementOf(now.data, card.period, compare);
  const cut = cutOf(now, compare && earlier.read);
  return {
    current: now.data?.total,
    previous: compare && cut.comparable && measurement.previousMeasured ? earlier.read.data?.total : undefined,
    point: earlier.point,
    sameMoney: false,
    daily: measuredDays(now.data).map((g) => ({ day: g.key, count: g.count, values: [] })),
    source: "counters",
    truncated: cut.truncated,
    previousCut: cut.previousCut,
    block: measurement.gap,
    measuredSince: measurement.measuredSince,
    known: measurement.known,
    reads: [now, ...wanted(compare, earlier.read)],
  };
}

/** Faixas do tempo de resposta (e a do meio). */
export function useReplyBands(card: CardContext, account: Account | undefined, { compare: wantsPrevious = false }: { compare?: boolean } = {}) {
  const page = useReportsPage();
  const compare = page.compare && wantsPrevious;
  const blocked = rollupBlocked(card.filters);
  const now = useLeadSplit(card, "response_time", "total", { when: !blocked });
  const earlier = useEarlierSplit(card, account, "response_time", "total", { when: !blocked && compare });
  const measurement = measurementOf(now.data, card.period, compare);
  const cut = cutOf(now, compare && earlier.read);
  const block: Block | undefined = blocked ? "filter" : measurement.gap;
  return {
    current: now.data ?? undefined,
    previous: compare && cut.comparable && measurement.previousMeasured ? (earlier.read.data ?? undefined) : undefined,
    point: earlier.point,
    truncated: cut.truncated,
    previousCut: cut.previousCut,
    measuredSince: measurement.measuredSince,
    block,
    reads: blocked ? [] : ([now, ...wanted(compare, earlier.read)] as Read[]),
  };
}

/** Valor por dia numa moeda só, para gráfico. */
export function dailyValue(daily: readonly MeasurePoint[], currency: string): Array<{ date: string; value: number }> {
  return daily.map((d) => ({ date: d.day, value: totalIn(d.values, currency) }));
}

// ── Campo da conta ──────────────────────────────────────────────────────────

export interface FieldDef {
  key: string;
  name: string;
  type: string;
  entityType?: string;
  order?: number;
}

/** O servidor só divide por campo de seleção do lead. */
export const selectFields = (defs: readonly FieldDef[]) =>
  defs.filter((f) => f.type === "select" && f.entityType !== "contact").sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
