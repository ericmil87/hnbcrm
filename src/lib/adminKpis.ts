// Pure model of the /admin overview KPI tiles (contract: temp/super-admin/KPI-CONTRACT.md, `platformAdmin.kpis` + snapshot).
// Anything the backend did not measure is `null`/absent and renders "—" with a hint, never 0.
import { EMPTY, formatCount, formatMoney } from "./format";
import { formatPct } from "./adminChartFunnel";
import { shortDay, type AdminTotals } from "./adminDays";

/** Snapshot fields added later: all optional (old snapshots do not have them). */
export interface AdminSnapshotExtras {
  trialsActive?: number;
  trialsExpiring7d?: number;
  connectedChannels?: number;
  activatedOrgs?: number;
  activeOrgs7d?: number;
  activeOrgs30d?: number;
  aiAttendancesMonth?: number;
  trialExtendedOrgs?: number;
  payingAnnual?: number;
  payingCard?: number;
}

export interface KpiSnapshotInput extends AdminSnapshotExtras {
  totalOrgs: number;
  payingOrgs: number;
  mrrCents: number;
}

/** The part of `platformAdmin.kpis` the tiles read. */
export interface AdminKpis {
  from: string;
  to: string;
  days: number;
  rates: { activation: number | null; trialToPaid: number | null; activatedToPaid: number | null; churn: number | null };
  snapshot: null | {
    day: string;
    payingOrgs: number;
    mrrCents: number;
    arpaCents: number | null;
    activatedShare: number | null;
    activeShare7d: number | null;
    activeShare30d: number | null;
    orgStickiness: number | null;
    annualShare: number | null;
    cardShare: number | null;
    aiPerActivatedOrg: number | null;
    trialsExpiringShare: number | null;
    channelsPerActivatedOrg: number | null;
  };
}

export interface KpiTileModel {
  key: string;
  label: string;
  /** Formatted; "—" when not measured. */
  value: string;
  hint?: string;
  /** Drill-down route. */
  to?: string;
}

/** 0..1 ratio -> "42,5%"; `null` -> "—". */
export function formatRate(r: number | null | undefined): string {
  if (r === null || r === undefined || !Number.isFinite(r)) return EMPTY;
  return formatPct(Math.round(r * 1000) / 10);
}

const oneDecimal = (n: number) => n.toFixed(1).replace(".", ",");
const count = (n: number | null | undefined) => (n === null || n === undefined ? EMPTY : formatCount(n));

interface BuildArgs {
  snapshot: KpiSnapshotInput;
  kpis: AdminKpis | null | undefined;
  /** Totals of the selected period (flows: "N novos no período" goes in the hint of stock tiles; no delta badge on a stock). */
  totals: AdminTotals;
  period: number;
  /** First day with an "active" measurement (`firstMeasuredDay`), for the "contando desde" hint. */
  measuredSince: string | null;
}

export function buildKpiTiles({ snapshot: s, kpis, totals, period, measuredSince }: BuildArgs): KpiTileModel[] {
  const k = kpis?.snapshot ?? null;
  const sinceHint = measuredSince ? `Contando desde ${shortDay(measuredSince)}` : "Ainda sem medição";
  const expiring = s.trialsExpiring7d;

  const trial: KpiTileModel = {
    key: "trials",
    label: "Em teste",
    value: count(s.trialsActive),
    hint: expiring === undefined ? undefined : expiring === 0 ? "Nenhum acabando em 7 dias" : `${formatCount(expiring)} acabando em 7 dias`,
    to: expiring && expiring > 0 ? "/admin/testes?bucket=expiring" : "/admin/testes",
  };

  /** Share of ALL organizations, as computed by the backend (never a local ratio: active orgs need not be activated). */
  const activeHint = (active: number | undefined, share: number | null | undefined, suffix: string) => {
    if (active === undefined || share === null || share === undefined) return sinceHint;
    return `${formatRate(share)} das empresas ${suffix}`;
  };

  return [
    {
      key: "mrr",
      label: "Receita mensal (MRR)",
      value: formatMoney(s.mrrCents / 100),
      hint: k?.arpaCents != null ? `Ticket médio ${formatMoney(k.arpaCents / 100)} por empresa` : undefined,
      to: "/admin/pagamentos",
    },
    {
      key: "paying",
      label: "Empresas pagantes",
      value: formatCount(s.payingOrgs),
      hint: `${formatCount(totals.firstPayments)} ${totals.firstPayments === 1 ? "novo" : "novos"} em ${period} dias`,
    },
    trial,
    {
      key: "activated",
      label: "Empresas ativadas",
      value: count(s.activatedOrgs),
      hint:
        `${formatCount(totals.orgsActivated)} ${totals.orgsActivated === 1 ? "nova" : "novas"} em ${period} dias` +
        (k?.activatedShare != null ? ` · ${formatRate(k.activatedShare)} das empresas` : ""),
    },
    {
      key: "channels",
      label: "Canais conectados",
      value: count(s.connectedChannels),
      hint: k?.channelsPerActivatedOrg != null ? `${oneDecimal(k.channelsPerActivatedOrg)} por empresa ativada` : undefined,
    },
    {
      key: "active7",
      label: "Empresas ativas (7 dias)",
      value: count(s.activeOrgs7d),
      hint: activeHint(s.activeOrgs7d, k?.activeShare7d, "usaram nos últimos 7 dias"),
    },
    {
      key: "active30",
      label: "Empresas ativas (30 dias)",
      value: count(s.activeOrgs30d),
      hint:
        s.activeOrgs30d !== undefined && k?.orgStickiness != null
          ? `Num dia comum, ${formatRate(k.orgStickiness)} delas usam`
          : activeHint(s.activeOrgs30d, k?.activeShare30d, "usaram nos últimos 30 dias"),
    },
    {
      key: "trialToPaid",
      label: "Teste para pagante",
      value: formatRate(kpis?.rates.trialToPaid),
      hint: kpis ? `Novos pagantes por teste iniciado, em ${kpis.days} dias` : undefined,
    },
    {
      key: "ai",
      label: "Atendimentos da IA no mês",
      value: count(s.aiAttendancesMonth),
      hint: k?.aiPerActivatedOrg != null ? `${oneDecimal(k.aiPerActivatedOrg)} por empresa ativada` : undefined,
    },
  ];
}

export interface PaymentsSummaryTile {
  key: string;
  label: string;
  value: string;
  hint?: string;
}

/** Strip on top of Pagamentos: only numbers the backend computed over the whole base (never from the loaded page). */
export function buildPaymentsSummary(kpis: AdminKpis | null | undefined): PaymentsSummaryTile[] {
  const s = kpis?.snapshot;
  if (!s) return [];
  const cycle = s.annualShare === null ? undefined : `${formatRate(1 - s.annualShare)} em outros ciclos`;
  const invoice = s.cardShare === null ? undefined : `${formatRate(1 - s.cardShare)} por fatura`;
  return [
    { key: "paying", label: "Empresas pagantes", value: formatCount(s.payingOrgs) },
    { key: "mrr", label: "Receita mensal (MRR)", value: formatMoney(s.mrrCents / 100), hint: s.arpaCents !== null ? `Ticket médio ${formatMoney(s.arpaCents / 100)}` : undefined },
    { key: "annual", label: "No plano anual", value: formatRate(s.annualShare), hint: cycle },
    { key: "card", label: "Com cartão recorrente", value: formatRate(s.cardShare), hint: invoice },
  ];
}
