import { useMemo, useState } from "react";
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
  firstMeasuredDay,
  kpiQueryNow,
  metricComparison,
  overviewQueryDays,
  shortDay,
  todayKey,
  type AdminDayRow,
  type AdminMetricDef,
  type AdminPeriod,
  type PeriodView,
} from "@/lib/adminDays";
import { buildKpiTiles, formatRate, type AdminKpis, type AdminSnapshotExtras } from "@/lib/adminKpis";
import { ADMIN_ORG_STATUSES, adminOrgStatus } from "@/lib/adminLabels";
import { AdminSeriesChart } from "./charts/AdminSeriesChart";
import { AdminMultiSeriesChart } from "./charts/AdminMultiSeriesChart";
import { AdminFunnel } from "./charts/AdminFunnel";
import { AdminKpiTile } from "./charts/AdminKpiTile";
import { AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE } from "./adminUi";
import { OnlineNowCard } from "./OnlineNowCard";
import { KpisBoundary } from "./KpisBoundary";
import { SupportInboxCard } from "./support/SupportInboxCard";

export interface AdminSnapshot extends AdminSnapshotExtras {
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
const brlCompact = (cents: number) => formatMoney(cents / 100, "BRL", { compact: true });

/** Metrics that already live in the growth chart or in "Receita": not repeated under "Outros números". */
const GROWTH_KEYS = ["signups", "orgsActivated", "channelsConnected", "firstPayments"] as const;
const REVENUE_KEYS = ["paymentsCents", "paymentsCount", "refundsCents"] as const;
const metricDef = (key: string) => ADMIN_METRICS.find((m) => m.key === key) as AdminMetricDef;

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4 md:p-4">
      <p className="text-caption text-text-muted">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-text-primary">{value}</p>
      {hint && <p className="mt-0.5 text-caption text-text-muted">{hint}</p>}
    </Card>
  );
}

function MetricChart({ def, view, today, slot }: { def: AdminMetricDef; view: PeriodView; today: string; slot?: 1 | 2 | 3 | 4 }) {
  const money = def.kind === "money";
  const fmt = money ? brl : formatCount;
  return (
    <AdminSeriesChart
      title={def.label}
      kind={money ? "line" : "bar"}
      points={view.current.map((d) => ({ day: d.day, value: d[def.key] }))}
      format={fmt}
      axisFormat={money ? brlCompact : undefined}
      today={today}
      seriesSlot={slot}
      total={fmt(view.totals[def.key])}
      comparison={metricComparison(def, view.totals, view.previous)}
    />
  );
}

function SectionTitle({ id, title, note }: { id: string; title: string; note?: string }) {
  return (
    <div>
      <h2 id={id} className="text-lg font-semibold text-text-primary">
        {title}
      </h2>
      {note && <p className="text-caption text-text-muted">{note}</p>}
    </div>
  );
}

interface AdminOverviewViewProps {
  period: AdminPeriod;
  onPeriodChange: (period: AdminPeriod) => void;
  /** `undefined` while loading. */
  data: AdminOverviewData | undefined;
  /** Period KPIs (`platformAdmin.kpis`); `undefined` while loading or when absent: tiles fall back to snapshot-only hints. */
  kpis?: AdminKpis | null;
  now: number;
  /** The "Online agora" card (own component and query). */
  online?: ReactNode;
  /** The "Suporte" card (own component and query). */
  support?: ReactNode;
}

export function AdminOverviewView({ period, onPeriodChange, data, kpis, now, online, support }: AdminOverviewViewProps) {
  const today = todayKey(now);
  const view = useMemo(() => (data ? buildPeriodView(data.days, period, today) : null), [data, period, today]);
  const snapshot = data?.snapshot ?? null;
  const noData = data !== undefined && snapshot === null && data.days.length === 0;
  const measuredSince = useMemo(() => (data ? firstMeasuredDay(data.days) : null), [data]);

  const tiles = useMemo(
    () => (snapshot && view ? buildKpiTiles({ snapshot, kpis, totals: view.totals, period, measuredSince }) : []),
    [snapshot, view, kpis, period, measuredSince],
  );

  // Usage series: only days that were really measured (null = not measured, never plotted as zero).
  const usage = useMemo(() => {
    if (!view || measuredSince === null) return null;
    const rows = view.current.filter((d) => d.day >= measuredSince);
    return { days: rows.map((d) => d.day), users: rows.map((d) => d.activeUsers), orgs: rows.map((d) => d.activeOrgs) };
  }, [view, measuredSince]);

  const cards =
    online || support ? (
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {online}
        {support}
      </div>
    ) : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Visão geral"
        subtitle="Estamos crescendo e as pessoas estão usando?"
        actions={
          <SegmentedControl
            ariaLabel="Período"
            value={String(period)}
            onValueChange={(v) => onPeriodChange(Number(v) as AdminPeriod)}
            options={ADMIN_PERIODS.map((p) => ({ value: String(p), label: `${p} dias` }))}
          />
        }
      />

      {data === undefined || view === null ? (
        <>
          {cards}
          <AdminLoading />
        </>
      ) : noData ? (
        <>
          {cards}
          <EmptyState
            icon={BarChart3}
            title="Ainda sem dados"
            description="O resumo diário roda uma vez por dia; os números aparecem aqui depois da primeira execução."
          />
        </>
      ) : (
        <>
          {snapshot ? (
            <section aria-label="Números de hoje" className="space-y-3">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                {tiles.map((t) => (
                  <AdminKpiTile key={t.key} label={t.label} value={t.value} hint={t.hint} to={t.to} />
                ))}
              </div>
              <p className="text-caption text-text-muted">
                Resumo gerado em {formatDateTime(snapshot.at, { timeZone: ADMIN_TIME_ZONE })} (horário de Brasília).
              </p>
            </section>
          ) : (
            <p className="rounded-card border border-border bg-surface-raised p-4 text-sm text-text-secondary">
              O resumo geral (MRR, empresas e usuários) ainda não foi gerado; ele roda uma vez por dia. As séries abaixo já mostram os eventos.
            </p>
          )}

          {cards}

          <section aria-labelledby="admin-growth-title" className="space-y-3">
            <SectionTitle
              id="admin-growth-title"
              title={`Crescimento, últimos ${period} dias`}
              note={
                view.previous
                  ? "Comparado com os " + period + " dias anteriores."
                  : "Sem comparação com o período anterior: o histórico ainda não cobre esse intervalo."
              }
            />
            <AdminMultiSeriesChart
              key={`growth:${period}`}
              title="Cadastros, ativações, canais e novos pagantes"
              days={view.current.map((d) => d.day)}
              series={[
                { key: "signups", label: "Cadastros", values: view.current.map((d) => d.signups) },
                { key: "orgsActivated", label: "Empresas ativadas", values: view.current.map((d) => d.orgsActivated) },
                { key: "channelsConnected", label: "Canais conectados", values: view.current.map((d) => d.channelsConnected) },
                { key: "firstPayments", label: "Novos pagantes", values: view.current.map((d) => d.firstPayments) },
              ]}
              format={formatCount}
              today={today}
              defaultGranularity={period >= 30 ? "week" : "day"}
            />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {GROWTH_KEYS.map((k) => {
                const def = metricDef(k);
                const cmp = metricComparison(def, view.totals, view.previous);
                return (
                  <AdminKpiTile
                    key={k}
                    label={def.label}
                    value={formatCount(view.totals[k])}
                    hint={`em ${period} dias`}
                    delta={
                      cmp && view.previous
                        ? { ...cmp, direction: view.totals[k] > view.previous[k] ? "up" : view.totals[k] < view.previous[k] ? "down" : "flat" }
                        : null
                    }
                  />
                );
              })}
            </div>
          </section>

          <section aria-labelledby="admin-funnel-title" className="space-y-3">
            <SectionTitle id="admin-funnel-title" title={`Funil do período (${period} dias)`} />
            <AdminFunnel
              title="Do cadastro ao primeiro pagamento"
              steps={[
                { key: "signups", label: "Cadastros", value: view.totals.signups },
                { key: "orgsCreated", label: "Empresas criadas", value: view.totals.orgsCreated },
                { key: "orgsActivated", label: "Empresas ativadas", value: view.totals.orgsActivated },
                { key: "orgsFirstAiAttendance", label: "1º atendimento da IA", value: view.totals.orgsFirstAiAttendance },
                { key: "firstPayments", label: "Novos pagantes", value: view.totals.firstPayments },
              ]}
            />
            <p className="text-caption text-text-muted">
              São totais do período, não de uma turma: quem se cadastrou antes pode ativar ou pagar agora, então uma etapa pode passar de 100% da anterior.
              {kpis && kpis.rates.activatedToPaid !== null && (
                <>
                  {" "}
                  Ativadas que viraram pagantes no período: <span className="tabular-nums text-text-secondary">{formatRate(kpis.rates.activatedToPaid)}</span>.
                </>
              )}
            </p>
          </section>

          <section aria-labelledby="admin-usage-title" className="space-y-3">
            <SectionTitle
              id="admin-usage-title"
              title="Uso"
              note={measuredSince ? `Medindo desde ${shortDay(measuredSince)}: não existe histórico de antes disso.` : "Ainda sem medição de uso: os números começam a contar a partir de hoje."}
            />
            {usage && usage.days.length >= 2 ? (
              <AdminMultiSeriesChart
                key={`usage:${period}`}
                title="Pessoas e empresas que usaram o sistema por dia"
                days={usage.days}
                series={[
                  { key: "activeUsers", label: "Usuários ativos", values: usage.users },
                  { key: "activeOrgs", label: "Empresas ativas", values: usage.orgs },
                ]}
                format={formatCount}
                mode="lines"
                today={today}
                weeklyToggle={false}
              />
            ) : (
              <p className="rounded-card border border-border bg-surface-raised p-4 text-sm text-text-secondary">
                {usage && usage.days.length === 1
                  ? `Só há um dia medido (${shortDay(usage.days[0])}): ${formatCount(usage.users[0] ?? 0)} usuários em ${formatCount(usage.orgs[0] ?? 0)} empresas. O gráfico aparece a partir do segundo dia.`
                  : "O gráfico aparece quando houver pelo menos dois dias medidos."}
              </p>
            )}
          </section>

          <section aria-labelledby="admin-revenue-title" className="space-y-3">
            <SectionTitle id="admin-revenue-title" title="Receita" />
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {REVENUE_KEYS.map((k, i) => (
                <MetricChart key={k} def={metricDef(k)} view={view} today={today} slot={([1, 2, 4] as const)[i]} />
              ))}
            </div>
          </section>

          <section aria-labelledby="admin-others-title" className="space-y-3">
            <SectionTitle id="admin-others-title" title="Outros números" />
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {ADMIN_METRICS.filter((m) => !(GROWTH_KEYS as readonly string[]).includes(m.key) && !(REVENUE_KEYS as readonly string[]).includes(m.key)).map((m) => (
                <MetricChart key={m.key} def={m} view={view} today={today} />
              ))}
            </div>
          </section>

          {snapshot && (
            <section aria-label="Empresas por status" className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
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
            </section>
          )}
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
  // KPIs are an extra: own boundary (a failure leaves the page without tiles hints), day-stable arg, previous value kept while reloading.
  const [kpis, setKpis] = useState<AdminKpis | null | undefined>(undefined);
  return (
    <>
      <KpisBoundary days={days} now={kpiQueryNow(now)} onKpis={setKpis} />
      <AdminOverviewView
        period={days}
        onPeriodChange={(p) => period.set(String(p) as "7" | "30" | "90", { history: "replace" })}
        data={data}
        kpis={kpis}
        now={now}
        online={<OnlineNowCard />}
        support={<SupportInboxCard />}
      />
    </>
  );
}
