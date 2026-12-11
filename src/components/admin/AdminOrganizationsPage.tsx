import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { Building2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Card } from "@/components/ui/Card";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import { EMPTY, formatDate, formatRelative } from "@/lib/format";
import { ADMIN_ORG_STATUSES, adminOrgStatus, adminPlanLabel } from "@/lib/adminLabels";
import { ActivatedBadge, AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE, LoadMoreFooter, TrialDaysBadge, useIsDesktop, type PagedStatus } from "./adminUi";

export interface AdminOrgRow {
  _id: Id<"organizations">;
  name: string;
  slug: string;
  createdAt: number;
  status: BillingStatus;
  plan: string | null;
  /** Effective trial end; null outside trial. */
  trialEndsAt: number | null;
  activatedAt: number | null;
  quiet: boolean;
  memberCount: number;
  memberCountCapped: boolean;
  owner: { name: string; email: string | null } | null;
  lastActivityAt: number | null;
}

type StatusFilter = "todos" | BillingStatus;
const FILTER_VALUES = ["todos", ...ADMIN_ORG_STATUSES] as const;
const FILTER_PARAM = enumParam<StatusFilter>(FILTER_VALUES, "todos");

const members = (r: AdminOrgRow) => `${r.memberCount}${r.memberCountCapped ? "+" : ""}`;
const tz = { timeZone: ADMIN_TIME_ZONE };

function NameCell({ row }: { row: AdminOrgRow }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Link to={`/admin/empresas/${row._id}`} className="min-w-0 truncate font-medium text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        {row.name}
      </Link>
      {row.quiet && <Badge variant="brand">VIP</Badge>}
    </span>
  );
}

interface AdminOrganizationsViewProps {
  rows: ReadonlyArray<AdminOrgRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  filter: StatusFilter;
  onFilterChange: (filter: StatusFilter) => void;
  now: number;
  desktop: boolean;
}

export function AdminOrganizationsView({ rows, pageStatus, onLoadMore, filter, onFilterChange, now, desktop }: AdminOrganizationsViewProps) {
  return (
    <div className="space-y-6">
      <PageHeader title="Empresas" subtitle="Da mais nova para a mais antiga" />
      <div className="max-w-xs">
        <Select
          label="Status"
          value={filter}
          onValueChange={(v) => onFilterChange(v as StatusFilter)}
          options={[{ value: "todos", label: "Todos" }, ...ADMIN_ORG_STATUSES.map((s) => ({ value: s, label: adminOrgStatus(s).label }))]}
        />
      </div>

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={Building2} title="Nenhuma empresa encontrada" description={filter === "todos" ? "Quando alguém criar uma empresa, ela aparece aqui." : "Nenhuma empresa com esse status."} />
      ) : desktop ? (
        <div className="overflow-x-auto rounded-card border border-border bg-surface-raised">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Empresas</caption>
            <thead className="text-caption text-text-muted">
              <tr>
                {["Empresa", "Plano", "Status", "Ativada", "Fim do teste", "Membros", "Responsável", "Criada em", "Última atividade"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id} className="border-t border-border-subtle align-top">
                  <th scope="row" className="max-w-[16rem] px-3 py-2.5 text-left font-normal"><NameCell row={r} /></th>
                  <td className="px-3 py-2.5 text-text-secondary">{adminPlanLabel(r.plan)}</td>
                  <td className="px-3 py-2.5"><AdminBadgeView badge={adminOrgStatus(r.status)} /></td>
                  <td className="px-3 py-2.5"><ActivatedBadge activated={r.activatedAt !== null} /></td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">
                    {r.trialEndsAt ? <TrialDaysBadge trialEnd={r.trialEndsAt} everPaid={false} now={now} /> : EMPTY}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{members(r)}</td>
                  <td className="max-w-[14rem] px-3 py-2.5 text-text-secondary">
                    <span className="block truncate">{r.owner?.name ?? EMPTY}</span>
                    {r.owner?.email && <span className="block truncate text-caption text-text-muted">{r.owner.email}</span>}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{formatDate(r.createdAt, tz)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{r.lastActivityAt ? formatRelative(r.lastActivityAt, now, tz) : EMPTY}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r._id}>
              <Card className="space-y-2 p-4 md:p-4">
                <div className="flex items-start justify-between gap-2">
                  <NameCell row={r} />
                  <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
                    <AdminBadgeView badge={adminOrgStatus(r.status)} />
                    <ActivatedBadge activated={r.activatedAt !== null} />
                  </span>
                </div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-sm text-text-secondary">{adminPlanLabel(r.plan)}</p>
                  {r.trialEndsAt && (
                    <span className="flex items-start gap-1 text-caption text-text-muted">
                      teste até <TrialDaysBadge trialEnd={r.trialEndsAt} everPaid={false} now={now} />
                    </span>
                  )}
                </div>
                <p className="text-caption text-text-muted">
                  {r.owner ? `${r.owner.name}${r.owner.email ? ` · ${r.owner.email}` : ""}` : "Sem responsável"}
                </p>
                <p className="text-caption text-text-muted tabular-nums">
                  {members(r)} {r.memberCount === 1 && !r.memberCountCapped ? "membro" : "membros"} · criada em {formatDate(r.createdAt, tz)} ·{" "}
                  {r.lastActivityAt ? `atividade ${formatRelative(r.lastActivityAt, now, tz)}` : "sem atividade"}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <LoadMoreFooter status={pageStatus} onLoadMore={onLoadMore} />
    </div>
  );
}

export function AdminOrganizationsPage() {
  usePageTitle("Administração · Empresas");
  const filter = useSearchParamState("status", FILTER_PARAM);
  const now = useNow();
  const desktop = useIsDesktop();
  const { results, status, loadMore } = usePaginatedQuery(
    api.platformAdmin.listOrganizations,
    filter.value === "todos" ? {} : { status: filter.value },
    { initialNumItems: 25 },
  );
  return (
    <AdminOrganizationsView
      rows={status === "LoadingFirstPage" ? undefined : (results as AdminOrgRow[])}
      pageStatus={status}
      onLoadMore={() => loadMore(25)}
      filter={filter.value}
      onFilterChange={(v) => filter.set(v, { history: "replace" })}
      now={now}
      desktop={desktop}
    />
  );
}
