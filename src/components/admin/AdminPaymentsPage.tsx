import { Link } from "react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { AlertTriangle, CreditCard } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Card } from "@/components/ui/Card";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import { EMPTY, formatDate, formatDateTime, formatDayUtc, formatMoney, formatRelative } from "@/lib/format";
import type { InvoiceStatus } from "@/lib/checkoutForm";
import { ADMIN_INVOICE_STATUSES, adminInvoiceKind, adminInvoiceStatus, adminPaymentMethod } from "@/lib/adminLabels";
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
const FILTER_PARAM = enumParam<StatusFilter>(["todos", ...ADMIN_INVOICE_STATUSES], "todos");
const tz = { timeZone: ADMIN_TIME_ZONE };
const brl = (cents: number) => formatMoney(cents / 100);

function CompanyLink({ row }: { row: AdminPaymentRow }) {
  return (
    <Link to={`/admin/empresas/${row.organizationId}`} className="text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {row.organizationName ?? "Empresa removida"}
    </Link>
  );
}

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
  filter: StatusFilter;
  onFilterChange: (filter: StatusFilter) => void;
  failures: ReadonlyArray<AdminWebhookFailure> | undefined;
  now: number;
  desktop: boolean;
}

export function AdminPaymentsView({ rows, pageStatus, onLoadMore, filter, onFilterChange, failures, now, desktop }: AdminPaymentsViewProps) {
  return (
    <div className="space-y-6">
      <PageHeader title="Pagamentos" subtitle="Faturas de todas as empresas, da mais nova para a mais antiga" />
      <div className="max-w-xs">
        <Select
          label="Status"
          value={filter}
          onValueChange={(v) => onFilterChange(v as StatusFilter)}
          options={[{ value: "todos", label: "Todos" }, ...ADMIN_INVOICE_STATUSES.map((s) => ({ value: s, label: adminInvoiceStatus(s).label }))]}
        />
      </div>

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={CreditCard} title="Nenhum pagamento encontrado" description={filter === "todos" ? "As faturas aparecem aqui quando forem geradas." : "Nenhuma fatura com esse status."} />
      ) : desktop ? (
        <div className="overflow-x-auto rounded-card border border-border bg-surface-raised">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Pagamentos</caption>
            <thead className="text-caption text-text-muted">
              <tr>
                {["Empresa", "Tipo", "Valor", "Status", "Vencimento", "Pago em", "Forma"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p._id} className="border-t border-border-subtle align-top">
                  <th scope="row" className="px-3 py-2.5 text-left font-medium"><CompanyLink row={p} /></th>
                  <td className="px-3 py-2.5 text-text-secondary">{adminInvoiceKind(p.kind)}</td>
                  <td className="px-3 py-2.5 font-semibold tabular-nums text-text-primary">{brl(p.amountCents)}</td>
                  <td className="px-3 py-2.5"><AdminBadgeView badge={adminInvoiceStatus(p.status)} /></td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{formatDayUtc(p.dueDate)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{p.paidAt ? formatDateTime(p.paidAt, tz) : EMPTY}</td>
                  <td className="px-3 py-2.5 text-text-secondary">{adminPaymentMethod(p.paymentMethod)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map((p) => (
            <li key={p._id}>
              <Card className="space-y-2 p-4 md:p-4">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-medium"><CompanyLink row={p} /></span>
                  <AdminBadgeView badge={adminInvoiceStatus(p.status)} />
                </div>
                <p className="text-lg font-semibold tabular-nums text-text-primary">{brl(p.amountCents)}</p>
                <p className="text-caption text-text-muted tabular-nums">
                  {adminInvoiceKind(p.kind)} · vence em {formatDayUtc(p.dueDate)}
                  {p.paidAt ? ` · paga em ${formatDate(p.paidAt, tz)}` : ""} · {adminPaymentMethod(p.paymentMethod)}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <LoadMoreFooter status={pageStatus} onLoadMore={onLoadMore} />

      <WebhookFailuresSection failures={failures} now={now} />
    </div>
  );
}

export function AdminPaymentsPage() {
  usePageTitle("Administração · Pagamentos");
  const filter = useSearchParamState("status", FILTER_PARAM);
  const now = useNow();
  const desktop = useIsDesktop();
  const { results, status, loadMore } = usePaginatedQuery(
    api.platformAdmin.listPayments,
    filter.value === "todos" ? {} : { status: filter.value },
    { initialNumItems: 25 },
  );
  const failures = useQuery(api.platformAdmin.listWebhookFailures, { limit: 20 });
  return (
    <AdminPaymentsView
      rows={status === "LoadingFirstPage" ? undefined : (results as AdminPaymentRow[])}
      pageStatus={status}
      onLoadMore={() => loadMore(25)}
      filter={filter.value}
      onFilterChange={(v) => filter.set(v, { history: "replace" })}
      failures={failures}
      now={now}
      desktop={desktop}
    />
  );
}
