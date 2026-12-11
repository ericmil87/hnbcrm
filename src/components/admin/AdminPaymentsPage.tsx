import { useState } from "react";
import { Link } from "react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { AlertTriangle, CreditCard } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { AdminKpiTile } from "./charts/AdminKpiTile";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_VALUES,
  PAYMENT_SORT_LABELS,
  PAYMENT_SORT_VALUES,
  normalizePaymentControls,
  paymentHints,
  paymentMethodAvailability,
  paymentQueryArgs,
  paymentSortAvailability,
  type PaymentControls,
  type PaymentMethodFilter,
  type PaymentSort,
} from "@/lib/adminLists";
import { formatDate, formatDateTime, formatDayUtc, formatMoney, formatRelative } from "@/lib/format";
import type { InvoiceStatus } from "@/lib/checkoutForm";
import {
  ADMIN_INVOICE_STATUSES,
  adminAddonChips,
  adminChargeMethod,
  adminCycleLabel,
  adminInvoiceKind,
  adminInvoiceStatus,
  adminPaymentMethod,
  adminPlanCycle,
  adminPlanLabel,
  type AdminAddons,
} from "@/lib/adminLabels";
import { buildPaymentsSummary, type AdminKpis } from "@/lib/adminKpis";
import { kpiQueryNow } from "@/lib/adminDays";
import { AdminListControls } from "./AdminListControls";
import { KpisBoundary } from "./KpisBoundary";
import { AdminTable, EmptyValue, RowLink, TwoLine, type AdminColumn } from "./AdminTable";
import { AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE, LoadMoreFooter, useIsDesktop, type PagedStatus } from "./adminUi";

export interface AdminPaymentRow {
  _id: string;
  organizationId: string;
  organizationName: string | null;
  kind: string;
  description: string;
  amountCents: number;
  status: InvoiceStatus;
  dueDate: number;
  paidAt: number | null;
  paymentMethod: string | null;
  createdAt: number;
  /** Current state of the organization (not the state on the day of the invoice). */
  plan: string | null;
  billingCycle: "monthly" | "yearly" | "quarterly" | null;
  subscriptionMethod: "invoice" | "card";
  chargeCents: number | null;
  discountPct: number | null;
  addons: AdminAddons;
}

export interface AdminWebhookFailure {
  _id: string;
  event: string;
  receivedAt: number;
  attempts: number;
  error: string | null;
  organizationId: string | null;
  organizationName: string | null;
}

type StatusFilter = "todos" | InvoiceStatus;
export type AdminPaymentControls = PaymentControls<InvoiceStatus>;
const FILTER_PARAM = enumParam<StatusFilter>(["todos", ...ADMIN_INVOICE_STATUSES], "todos");
const METHOD_PARAM = enumParam<PaymentMethodFilter>(PAYMENT_METHOD_VALUES, "todos");
const SORT_PARAM = enumParam<PaymentSort>(PAYMENT_SORT_VALUES, "created");
const STATUS_OPTIONS = [{ value: "todos", label: "Todos" }, ...ADMIN_INVOICE_STATUSES.map((s) => ({ value: s, label: adminInvoiceStatus(s).label }))];
const METHOD_OPTIONS = PAYMENT_METHOD_VALUES.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }));
const SORT_OPTIONS = PAYMENT_SORT_VALUES.map((m) => ({ value: m, label: PAYMENT_SORT_LABELS[m] }));
const tz = { timeZone: ADMIN_TIME_ZONE };
const brl = (cents: number) => formatMoney(cents / 100);

function CompanyLink({ row }: { row: AdminPaymentRow }) {
  return (
    <Link to={`/admin/empresas/${row.organizationId}`} className="text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {row.organizationName ?? "Empresa removida"}
    </Link>
  );
}

function PlanBadge({ plan }: { plan: string | null }) {
  return <Badge variant={plan ? "brand" : "default"}>{adminPlanLabel(plan)}</Badge>;
}

/** Add-ons as chips (spans, not a list: the row stays one block). */
function AddonChips({ addons }: { addons: AdminAddons }) {
  const chips = adminAddonChips(addons);
  if (chips.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {chips.map((c) => (
        <Badge key={c} variant="info" className="whitespace-nowrap">
          {c}
        </Badge>
      ))}
    </span>
  );
}

function DiscountChip({ pct }: { pct: number | null }) {
  return pct ? <Badge variant="success" className="whitespace-nowrap">Desconto {pct}%</Badge> : null;
}

/** Second line of the plan cell: how it is charged, plus discount and add-on chips. */
function ChargeLine({ row }: { row: AdminPaymentRow }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="text-caption text-text-muted">{adminChargeMethod(row.subscriptionMethod)}</span>
      <DiscountChip pct={row.discountPct} />
      <AddonChips addons={row.addons} />
    </span>
  );
}

const paymentColumns: AdminColumn<AdminPaymentRow>[] = [
  {
    id: "org",
    header: "Empresa",
    rowHeader: true,
    cell: (p) =>
      p.organizationName ? (
        <RowLink to={`/admin/empresas/${p.organizationId}`}>
          <span title={p.organizationName}>{p.organizationName}</span>
        </RowLink>
      ) : (
        <RowLink to={`/admin/empresas/${p.organizationId}`}>Empresa removida</RowLink>
      ),
  },
  {
    id: "plan",
    header: "Plano",
    width: "w-44 [@container_(min-width:60rem)]:w-[15rem]",
    cell: (p) => (
      <span className="block min-w-0">
        <span className="block truncate text-sm text-text-primary" title={adminPlanCycle(p.plan, p.billingCycle)}>
          {adminPlanCycle(p.plan, p.billingCycle)}
        </span>
        <ChargeLine row={p} />
      </span>
    ),
  },
  {
    id: "amount",
    header: "Valor",
    width: "w-28",
    align: "right",
    cell: (p) => <TwoLine primary={<span className="font-semibold">{brl(p.amountCents)}</span>} secondary={adminInvoiceKind(p.kind)} />,
  },
  { id: "status", header: "Status", width: "w-44", cell: (p) => <AdminBadgeView badge={adminInvoiceStatus(p.status)} /> },
  { id: "due", header: "Vencimento", width: "w-[6.5rem]", cell: (p) => <span className="whitespace-nowrap tabular-nums text-text-secondary">{formatDayUtc(p.dueDate)}</span> },
  {
    id: "paid",
    header: "Pagamento",
    width: "w-40",
    showFrom: 60,
    cell: (p) =>
      p.paidAt ? (
        <TwoLine primary={<span className="font-normal tabular-nums">{formatDateTime(p.paidAt, tz)}</span>} secondary={p.paymentMethod ? adminPaymentMethod(p.paymentMethod) : undefined} />
      ) : (
        <EmptyValue sr="Sem pagamento" />
      ),
  },
];

/** Failed webhook events: collapsed when there are none, open when there are. */
export function WebhookFailuresSection({ failures, now }: { failures: ReadonlyArray<AdminWebhookFailure> | undefined; now: number }) {
  const count = failures?.length ?? 0;
  return (
    <details open={count > 0} className="rounded-card border border-border bg-surface-raised">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-4 text-sm font-semibold text-text-primary">
        <AlertTriangle size={16} className={count > 0 ? "text-semantic-warning" : "text-text-muted"} aria-hidden="true" />
        Falhas de webhook
        <span className="text-caption font-normal text-text-muted">{failures === undefined ? "carregando…" : count === 0 ? "nenhuma" : `${count}`}</span>
      </summary>
      <div className="border-t border-border-subtle px-4">
        {failures === undefined ? (
          <p className="py-3 text-sm text-text-secondary">Carregando…</p>
        ) : count === 0 ? (
          <p className="py-3 text-sm text-text-secondary">Nenhuma falha recente.</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {failures.map((f) => (
              <li key={f._id} className="space-y-0.5 py-3 text-sm">
                <p className="flex flex-wrap items-center gap-x-3 text-text-primary">
                  <span className="font-medium">{f.event}</span>
                  <span className="text-caption text-text-muted tabular-nums">
                    {formatRelative(f.receivedAt, now, tz)} · {f.attempts} {f.attempts === 1 ? "tentativa" : "tentativas"}
                  </span>
                </p>
                {f.organizationId && (
                  <p className="text-caption text-text-secondary">
                    <Link to={`/admin/empresas/${f.organizationId}`} className="hover:text-brand-500 hover:underline">
                      {f.organizationName ?? "Empresa"}
                    </Link>
                  </p>
                )}
                {f.error && <p className="break-words text-caption text-semantic-error">{f.error}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

interface AdminPaymentsViewProps {
  rows: ReadonlyArray<AdminPaymentRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  controls: AdminPaymentControls;
  onControlsChange: (next: AdminPaymentControls) => void;
  failures: ReadonlyArray<AdminWebhookFailure> | undefined;
  now: number;
  desktop: boolean;
  /** Period KPIs (`platformAdmin.kpis`) for the summary strip; absent while loading. */
  kpis?: AdminKpis | null;
}

export function AdminPaymentsView({ rows, pageStatus, onLoadMore, controls, onControlsChange, failures, now, desktop, kpis }: AdminPaymentsViewProps) {
  const summary = buildPaymentsSummary(kpis);
  return (
    <div className="space-y-6">
      <PageHeader title="Pagamentos" subtitle="Faturas de todas as empresas; filtre por status e forma de pagamento" />
      {summary.length > 0 && (
        <section aria-label="Resumo da base paga" className="space-y-2">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {summary.map((t) => (
              <AdminKpiTile key={t.key} label={t.label} value={t.value} hint={t.hint} />
            ))}
          </div>
          <p className="text-caption text-text-muted/80">Resumo da base paga, não só das faturas listadas abaixo.</p>
        </section>
      )}
      <AdminListControls
        shown={rows ? { count: rows.length, singular: "fatura exibida", plural: "faturas exibidas" } : undefined}
        selects={[
          { id: "status", label: "Status", value: controls.status, options: STATUS_OPTIONS, onChange: (v) => onControlsChange(normalizePaymentControls({ ...controls, status: v as StatusFilter })) },
          { id: "method", label: "Forma de pagamento", value: controls.method, options: METHOD_OPTIONS, availability: paymentMethodAvailability(controls), onChange: (v) => onControlsChange(normalizePaymentControls({ ...controls, method: v as PaymentMethodFilter })) },
          { id: "sort", label: "Ordenar por", value: controls.sort, options: SORT_OPTIONS, availability: paymentSortAvailability(controls), onChange: (v) => onControlsChange({ ...controls, sort: v as PaymentSort }) },
        ]}
        hints={paymentHints(controls)}
      />

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={CreditCard} title="Nenhum pagamento encontrado" description={controls.status === "todos" && controls.method === "todos" ? "As faturas aparecem aqui quando forem geradas." : "Nenhuma fatura nesse recorte."} />
      ) : desktop ? (
        <AdminTable caption="Pagamentos" columns={paymentColumns} rows={rows} rowKey={(p) => p._id} />
      ) : (
        <ul className="space-y-3">
          {rows.map((p) => (
            <li key={p._id}>
              <Card className="space-y-2 p-4 md:p-4">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-medium"><CompanyLink row={p} /></span>
                  <AdminBadgeView badge={adminInvoiceStatus(p.status)} />
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                  <PlanBadge plan={p.plan} />
                  <span className="text-caption text-text-secondary">
                    {p.billingCycle ? `${adminCycleLabel(p.billingCycle)} · ` : ""}
                    {adminChargeMethod(p.subscriptionMethod)}
                  </span>
                  <DiscountChip pct={p.discountPct} />
                </div>
                <p className="text-lg font-semibold tabular-nums text-text-primary">{brl(p.amountCents)}</p>
                {adminAddonChips(p.addons).length > 0 && <AddonChips addons={p.addons} />}
                <p className="text-caption text-text-muted tabular-nums">
                  {adminInvoiceKind(p.kind)} · vence em {formatDayUtc(p.dueDate)}
                  {p.paidAt ? ` · paga em ${formatDate(p.paidAt, tz)}` : ""}
                  {p.paidAt && p.paymentMethod ? ` · ${adminPaymentMethod(p.paymentMethod)}` : ""}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <LoadMoreFooter status={pageStatus} onLoadMore={onLoadMore} />

      {rows !== undefined && rows.length > 0 && (
        <p className="text-caption text-text-muted">Plano, ciclo, cobrança e extras são da situação atual da empresa, não do dia da fatura.</p>
      )}

      <WebhookFailuresSection failures={failures} now={now} />
    </div>
  );
}

export function AdminPaymentsPage() {
  usePageTitle("Administração · Pagamentos");
  const status = useSearchParamState("status", FILTER_PARAM);
  const method = useSearchParamState("forma", METHOD_PARAM);
  const sort = useSearchParamState("ordem", SORT_PARAM);
  const controls = normalizePaymentControls<InvoiceStatus>({ status: status.value, method: method.value, sort: sort.value });
  const now = useNow();
  const desktop = useIsDesktop();
  const { results, status: pageStatus, loadMore } = usePaginatedQuery(api.platformAdmin.listPayments, paymentQueryArgs(controls), { initialNumItems: 25 });
  const failures = useQuery(api.platformAdmin.listWebhookFailures, { limit: 20 });
  // The summary strip is an extra: own boundary, day-stable arg, previous value kept while reloading.
  const kpiNow = useRoundedNow(60_000);
  const [kpis, setKpis] = useState<AdminKpis | null | undefined>(undefined);
  return (
    <>
      <KpisBoundary days={7} now={kpiQueryNow(kpiNow)} onKpis={setKpis} />
      <AdminPaymentsView
        rows={pageStatus === "LoadingFirstPage" ? undefined : (results as AdminPaymentRow[])}
        pageStatus={pageStatus}
        onLoadMore={() => loadMore(25)}
        controls={controls}
        onControlsChange={(next) => status.set(next.status, { history: "replace", also: { forma: METHOD_PARAM.serialize(next.method), ordem: SORT_PARAM.serialize(next.sort) } })}
        failures={failures}
        kpis={kpis}
        now={now}
        desktop={desktop}
      />
    </>
  );
}
