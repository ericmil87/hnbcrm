import { useMemo } from "react";
import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { BarChart3 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { BillingStatus } from "../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Card } from "@/components/ui/Card";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import { formatCount, formatDateTime, formatMoney } from "@/lib/format";
import {
  ADMIN_METRICS,
  ADMIN_PERIODS,
  buildPeriodView,
  metricComparison,
  overviewQueryDays,
  todayKey,
  type AdminDayRow,
  type AdminPeriod,
} from "@/lib/adminDays";
import { ADMIN_ORG_STATUSES, adminOrgStatus } from "@/lib/adminLabels";
import { AdminSeriesChart } from "./charts/AdminSeriesChart";
import { AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE } from "./adminUi";
import { OnlineNowCard } from "./OnlineNowCard";
import { SupportInboxCard } from "./support/SupportInboxCard";

export interface AdminSnapshot {
  day: string;
  at: number;
  totalUsers: number;
  totalOrgs: number;
  orgsByStatus: Record<BillingStatus, number>;
  payingOrgs: number;
  mrrCents: number;
}

export interface AdminOverviewData {
  days: AdminDayRow[];
  snapshot: AdminSnapshot | null;
}

const PERIOD_PARAM = enumParam(["7", "30", "90"] as const, "30");

const brl = (cents: number) => formatMoney(cents / 100);

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4 md:p-4">
      <p className="text-caption text-text-muted">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-text-primary">{value}</p>
      {hint && <p className="mt-0.5 text-caption text-text-muted">{hint}</p>}
    </Card>
  );
}

interface AdminOverviewViewProps {
  period: AdminPeriod;
  onPeriodChange: (period: AdminPeriod) => void;
  /** `undefined` while loading. */
  data: AdminOverviewData | undefined;
  now: number;
  /** The "Online agora" card (own component and query). */
  online?: ReactNode;
  /** The "Suporte" card (own component and query). */
  support?: ReactNode;
}

export function AdminOverviewView({ period, onPeriodChange, data, now, online, support }: AdminOverviewViewProps) {
  const view = useMemo(() => (data ? buildPeriodView(data.days, period, todayKey(now)) : null), [data, period, now]);
  const snapshot = data?.snapshot ?? null;
  const noData = data !== undefined && snapshot === null && data.days.length === 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Visão geral"
        subtitle="Como o negócio está agora"
        actions={
          <SegmentedControl
            ariaLabel="Período"
            value={String(period)}
            onValueChange={(v) => onPeriodChange(Number(v) as AdminPeriod)}
            options={ADMIN_PERIODS.map((p) => ({ value: String(p), label: `${p} dias` }))}
          />
        }
      />

      {(online || support) && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {online}
          {support}
        </div>
      )}

      {data === undefined || view === null ? (
        <AdminLoading />
      ) : noData ? (
        <EmptyState
          icon={BarChart3}
          title="Ainda sem dados"
          description="O resumo diário roda uma vez por dia; os números aparecem aqui depois da primeira execução."
        />
      ) : (
        <>
          {snapshot ? (
            <section aria-label="Números de hoje" className="space-y-3">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Tile label="Receita mensal (MRR)" value={brl(snapshot.mrrCents)} />
                <Tile label="Empresas pagantes" value={formatCount(snapshot.payingOrgs)} />
                <Tile label="Total de empresas" value={formatCount(snapshot.totalOrgs)} />
                <Tile label="Total de usuários" value={formatCount(snapshot.totalUsers)} />
              </div>
              <Card className="p-4 md:p-4">
                <p className="text-caption text-text-muted">Empresas por status</p>
                <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                  {ADMIN_ORG_STATUSES.map((s) => (
                    <li key={s} className="flex items-center gap-2 text-sm">
                      <AdminBadgeView badge={adminOrgStatus(s)} />
                      <span className="font-semibold tabular-nums text-text-primary">{formatCount(snapshot.orgsByStatus[s] ?? 0)}</span>
                    </li>
                  ))}
                </ul>
              </Card>
              <p className="text-caption text-text-muted">
                Resumo gerado em {formatDateTime(snapshot.at, { timeZone: ADMIN_TIME_ZONE })} (horário de Brasília).
              </p>
            </section>
          ) : (
            <p className="rounded-card border border-border bg-surface-raised p-4 text-sm text-text-secondary">
              O resumo geral (MRR, empresas e usuários) ainda não foi gerado; ele roda uma vez por dia. As séries abaixo já mostram os eventos.
            </p>
          )}

          <section aria-labelledby="admin-series-title" className="space-y-3">
            <div>
              <h2 id="admin-series-title" className="text-lg font-semibold text-text-primary">
                Últimos {period} dias
              </h2>
              <p className="text-caption text-text-muted">
                {view.previous
                  ? "Comparado com os " + period + " dias anteriores."
                  : "Sem comparação com o período anterior: o histórico ainda não cobre esse intervalo."}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {ADMIN_METRICS.map((m) => {
                const fmt = m.kind === "money" ? brl : formatCount;
                return (
                  <AdminSeriesChart
                    key={m.key}
                    title={m.label}
                    kind={m.kind === "money" ? "line" : "bar"}
                    points={view.current.map((d) => ({ day: d.day, value: d[m.key] }))}
                    format={fmt}
                    total={fmt(view.totals[m.key])}
                    comparison={metricComparison(m, view.totals, view.previous)}
                  />
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

export function AdminOverviewPage() {
  usePageTitle("Administração · Visão geral");
  const period = useSearchParamState("periodo", PERIOD_PARAM);
  const days = Number(period.value) as AdminPeriod;
  // 60 s step: the São Paulo day rolls at 03:00 UTC and today's row must appear right away (query args do not use `now`).
  const now = useRoundedNow(60_000);
  const data = useQuery(api.platformAdmin.overview, { days: overviewQueryDays(days) });
  return (
    <AdminOverviewView
      period={days}
      onPeriodChange={(p) => period.set(String(p) as "7" | "30" | "90", { history: "replace" })}
      data={data}
      now={now}
      online={<OnlineNowCard />}
      support={<SupportInboxCard />}
    />
  );
}
