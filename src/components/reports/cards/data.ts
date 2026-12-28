/**
 * Leituras dos cartões de Relatórios. Cartões com a mesma consulta fazem uma leitura só, por isso todos
 * passam por estes hooks, com os mesmos argumentos.
 *
 * De onde sai cada número: medidas de lead por `reports.getLeadSplit`; o resto (conversas, unidade,
 * departamento, anúncio, motivo) pela mesma `centralAnalytics.getCentralDashboard` da tela de antes.
 * Com filtro de unidade, que a divisão não aceita, as medidas de lead também saem da Central.
 */
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { CardMetric, CardSplit } from "../../../../convex/lib/widgetCatalog";
import { localDayHour, safeMetricsTimezone } from "../../../../convex/lib/metricsRead";
import type { OrgModules } from "@/hooks/useOrgModules";
import { useCardData, useCardQuery, type CardQueryResult } from "@/components/cards/CardDataProvider";
import type { CardFilters, CardProps, CardStatus } from "@/components/cards/registry";
import { mainCurrency, totalIn, type MoneyTotal } from "@/lib/reportNumbers";
import { isPartialDay, previousRange, type DayRange } from "@/lib/reportPeriod";
import { useReportsPage } from "../reportsContext";

export type LeadSplit = NonNullable<FunctionReturnType<typeof api.reports.getLeadSplit>>;
export type SplitGroup = LeadSplit["groups"][number];
export type CentralData = NonNullable<FunctionReturnType<typeof api.centralAnalytics.getCentralDashboard>>;

type CardContext = Pick<CardProps, "organizationId" | "period" | "filters">;
type Read = Pick<CardQueryResult<unknown>, "data" | "status" | "retry">;

/** Por que o número não aparece, embora a leitura não tenha falhado. */
export type Block = "filter" | "currency" | "not_measured";

/** Uma leitura pedida só às vezes: fora da vez, não segura o cartão em "carregando". */
export function wanted<T>(when: boolean, read: CardQueryResult<T>): Read[] {
  return when ? [read] : [];
}

/** O estado do cartão a partir das leituras de que ele depende. `null` = a pessoa não pode ver. */
export function readState(reads: readonly Read[]): { status: CardStatus; onRetry?: () => void } {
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
  return {
    account: {
      currency: settings?.currency || "BRL",
      timeZone,
      modules: modules.data,
      partialDay: isPartialDay(period, localDayHour(now, timeZone).day),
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
  { range = period, fieldKey, when = true }: { range?: DayRange; fieldKey?: string; when?: boolean } = {}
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
          ...leadFilters(filters),
        }
      : "skip"
  );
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

/** O período de agora e, com a comparação ligada, o anterior. */
export function useCentralPair(card: CardContext, { compare: wantsPrevious = true }: { compare?: boolean } = {}) {
  const { compare } = useReportsPage();
  const blocked = centralBlocked(card.filters);
  const withPrevious = compare && wantsPrevious && !blocked;
  const current = useCentral(card);
  const previous = useCentral(card, { range: previousRange(card.period), when: withPrevious });
  return {
    current: current.data ?? undefined,
    previous: previous.data ?? undefined,
    reads: [current, ...wanted(withPrevious, previous)] as Read[],
    block: blocked ? ("filter" as const) : undefined,
  };
}

/**
 * A Central soma o valor sem separar moeda. Esta leitura diz em que moeda a conta vendeu no período: com
 * mais de uma, o número da Central não pode ser mostrado.
 */
export function useCentralMoney(card: CardContext, account: Account | undefined, when = true) {
  const open: CardContext = { ...card, filters: {} };
  const sales = useLeadSplit(open, "sales_value", "day", { when: when && !centralBlocked(card.filters) });
  const values = sales.data?.total.values ?? [];
  return {
    reads: when && !centralBlocked(card.filters) ? ([sales] as Read[]) : [],
    currency: mainCurrency(values, account?.currency ?? "BRL"),
    mixed: values.length > 1,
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
  /** Ausente com a comparação desligada. */
  previous?: MeasureTotal;
  daily: MeasurePoint[];
  truncated: boolean;
  block?: Block;
  reads: Read[];
}

const CENTRAL_FIELD = {
  new_leads: "leads",
  sales_value: "converted",
} as const;

/** Leads novos e vendas (com valor), pela divisão ou, com unidade escolhida, pela Central. */
export function useLeadMeasure(card: CardContext, metric: keyof typeof CENTRAL_FIELD, account: Account | undefined): Measure {
  const { compare } = useReportsPage();
  const { filters, period } = card;
  const byUnit = !!filters.unitId;
  const blocked = byUnit ? centralBlocked(filters) : splitBlocked(filters);
  const viaSplit = !blocked && !byUnit;
  const before = previousRange(period);

  const now = useLeadSplit(card, metric, "day", { when: viaSplit });
  const earlier = useLeadSplit(card, metric, "total", { range: before, when: viaSplit && compare });
  const central = useCentral(card, { when: byUnit });
  const centralBefore = useCentral(card, { range: before, when: byUnit && compare });
  const isValue = metric === "sales_value";
  const money = useCentralMoney(card, account, byUnit && isValue);

  if (blocked) return { daily: [], truncated: false, block: "filter", reads: [] };
  if (viaSplit) {
    return {
      current: now.data?.total,
      previous: compare ? earlier.data?.total : undefined,
      daily: (now.data?.groups ?? []).map((g) => ({ day: g.key, count: g.count, values: g.values })),
      truncated: !!now.data?.truncated,
      reads: [now, ...wanted(compare, earlier)],
    };
  }
  const field = CENTRAL_FIELD[metric];
  const valuesOf = (total: number): MoneyTotal[] => (isValue && total > 0 ? [{ currency: money.currency, total }] : []);
  const totalOf = (data: CentralData | null | undefined): MeasureTotal | undefined =>
    data ? { count: data.totals[field], values: valuesOf(data.totals.revenue) } : undefined;
  return {
    current: totalOf(central.data),
    previous: compare ? totalOf(centralBefore.data) : undefined,
    daily: (central.data?.daily ?? []).map((d) => ({ day: d.date, count: d[field], values: valuesOf(d.revenue) })),
    truncated: !!central.data?.truncated,
    ...(money.mixed ? { block: "currency" as const } : {}),
    reads: [central, ...wanted(compare, centralBefore), ...money.reads],
  };
}

/** Mensagens e pedidos da IA por dia, dos contadores da conta. */
export function useRollupMeasure(card: CardContext, metric: "inbound_messages" | "ai_help_requests"): Measure {
  const { compare } = useReportsPage();
  const blocked = rollupBlocked(card.filters);
  const now = useLeadSplit(card, metric, "day", { when: !blocked });
  const earlier = useLeadSplit(card, metric, "total", { range: previousRange(card.period), when: !blocked && compare });
  if (blocked) return { daily: [], truncated: false, block: "filter", reads: [] };
  return {
    current: now.data?.total,
    previous: compare ? earlier.data?.total : undefined,
    daily: (now.data?.groups ?? []).map((g) => ({ day: g.key, count: g.count, values: [] })),
    truncated: !!now.data?.truncated,
    ...(now.data && !now.data.measured ? { block: "not_measured" as const } : {}),
    reads: [now, ...wanted(compare, earlier)],
  };
}

/** Faixas do tempo de resposta (e a do meio). */
export function useReplyBands(card: CardContext) {
  const { compare } = useReportsPage();
  const blocked = rollupBlocked(card.filters);
  const now = useLeadSplit(card, "response_time", "total", { when: !blocked });
  const earlier = useLeadSplit(card, "response_time", "total", { range: previousRange(card.period), when: !blocked && compare });
  const block: Block | undefined = blocked ? "filter" : now.data && !now.data.measured ? "not_measured" : undefined;
  return {
    current: now.data ?? undefined,
    previous: compare ? (earlier.data ?? undefined) : undefined,
    block,
    reads: blocked ? [] : ([now, ...wanted(compare, earlier)] as Read[]),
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
