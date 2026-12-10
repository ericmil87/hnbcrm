import { useState } from "react";
import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { AlertTriangle, LifeBuoy, MessageSquareText } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import {
  SUPPORT_CATEGORY_LABELS,
  type SupportCategory,
  type SupportPriority,
  type SupportStatus,
} from "../../../../convex/lib/supportTickets";
import type { BillingStatus } from "../../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import { formatRelative } from "@/lib/format";
import { adminOrgStatus, adminPlanLabel } from "@/lib/adminLabels";
import { DEFAULT_INBOX_FILTER, INBOX_FILTERS, filterLabel, type InboxFilter } from "@/lib/adminSupport";
import { AdminLoading, ADMIN_TIME_ZONE, LoadMoreFooter, useIsDesktop, type PagedStatus } from "../adminUi";
import { AdminSupportStatusBadge, PriorityBadge } from "./adminSupportUi";
import { CannedRepliesModal } from "./CannedRepliesModal";

export interface AdminTicketRow {
  _id: Id<"supportTickets"> | string;
  number: number;
  organizationId: string;
  orgName: string;
  subject: string;
  category: SupportCategory;
  priority: SupportPriority;
  blockingWork: boolean;
  status: SupportStatus;
  lastMessageAt: number;
  lastMessagePreview: string;
  unreadBySupport: number;
  requesterName: string;
  requesterEmail: string | null;
  planKey: string | null;
  planStatus: string | null;
}

const FILTER_PARAM = enumParam<InboxFilter>(INBOX_FILTERS, DEFAULT_INBOX_FILTER);
const tz = { timeZone: ADMIN_TIME_ZONE };

function planText(row: AdminTicketRow): string {
  const plan = row.planKey ? adminPlanLabel(row.planKey) : null;
  const status = row.planStatus ? adminOrgStatus(row.planStatus as BillingStatus).label : null;
  return [plan, status].filter(Boolean).join(" · ") || "Sem plano";
}

function UnreadDot({ row }: { row: AdminTicketRow }) {
  if (row.unreadBySupport <= 0) return null;
  return (
    <span className="inline-flex items-center gap-1 text-caption font-medium text-brand-500">
      <span className="h-2 w-2 rounded-full bg-badge-unread" aria-hidden="true" />
      <span className="sr-only">Não lido</span>
      <span aria-hidden="true">{row.unreadBySupport > 9 ? "9+" : row.unreadBySupport}</span>
    </span>
  );
}

function Blocking({ row }: { row: AdminTicketRow }) {
  if (!row.blockingWork) return null;
  return (
    <span className="inline-flex items-center gap-1 text-caption font-medium text-semantic-error">
      <AlertTriangle size={12} aria-hidden="true" />
      Impedindo o trabalho
    </span>
  );
}

function SubjectLink({ row }: { row: AdminTicketRow }) {
  return (
    <Link
      to={`/admin/suporte/${row._id}`}
      className={`min-w-0 break-words hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${row.unreadBySupport > 0 ? "font-semibold text-text-primary" : "font-medium text-text-primary"}`}
    >
      <span className="tabular-nums text-text-muted">#{row.number}</span> {row.subject}
    </Link>
  );
}

function CompanyLink({ row }: { row: AdminTicketRow }) {
  return (
    <Link to={`/admin/empresas/${row.organizationId}`} className="hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {row.orgName}
    </Link>
  );
}

interface AdminSupportInboxViewProps {
  rows: ReadonlyArray<AdminTicketRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  filter: InboxFilter;
  onFilterChange: (filter: InboxFilter) => void;
  onOpenCanned: () => void;
  now: number;
  desktop: boolean;
}

export function AdminSupportInboxView({ rows, pageStatus, onLoadMore, filter, onFilterChange, onOpenCanned, now, desktop }: AdminSupportInboxViewProps) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Suporte"
        subtitle="Chamados de todas as empresas, com a atividade mais recente primeiro"
        actions={
          <Button variant="secondary" onClick={onOpenCanned}>
            <MessageSquareText size={16} aria-hidden="true" />
            Respostas prontas
          </Button>
        }
      />
      <div className="max-w-xs">
        <Select
          label="Status"
          value={filter}
          onValueChange={(v) => onFilterChange(v as InboxFilter)}
          options={INBOX_FILTERS.map((f) => ({ value: f, label: filterLabel(f) }))}
        />
      </div>

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={LifeBuoy}
          title={filter === "open" ? "Nenhum chamado esperando resposta" : "Nenhum chamado encontrado"}
          description={filter === "todos" ? "Quando um cliente abrir um chamado, ele aparece aqui." : "Nenhum chamado com esse status."}
        />
      ) : desktop ? (
        <div className="overflow-x-auto rounded-card border border-border bg-surface-raised">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Chamados de suporte</caption>
            <thead className="text-caption text-text-muted">
              <tr>
                {["Chamado", "Empresa", "Solicitante", "Categoria", "Prioridade", "Status", "Atividade"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id} className="border-t border-border-subtle align-top">
                  <th scope="row" className="max-w-[22rem] px-3 py-2.5 text-left font-normal">
                    <SubjectLink row={r} />
                    <span className="mt-0.5 block truncate text-caption text-text-muted">{r.lastMessagePreview}</span>
                    <Blocking row={r} />
                  </th>
                  <td className="max-w-[12rem] px-3 py-2.5 text-text-secondary">
                    <CompanyLink row={r} />
                    <span className="block text-caption text-text-muted">{planText(r)}</span>
                  </td>
                  <td className="max-w-[12rem] px-3 py-2.5 text-text-secondary">
                    <span className="block truncate">{r.requesterName}</span>
                    {r.requesterEmail && <span className="block truncate text-caption text-text-muted">{r.requesterEmail}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-text-secondary">{SUPPORT_CATEGORY_LABELS[r.category]}</td>
                  <td className="px-3 py-2.5"><PriorityBadge priority={r.priority} /></td>
                  <td className="px-3 py-2.5"><AdminSupportStatusBadge status={r.status} /></td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">
                    <span className="block">{formatRelative(r.lastMessageAt, now, tz)}</span>
                    <UnreadDot row={r} />
                  </td>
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
                <div className="flex items-start justify-between gap-2 text-sm">
                  <SubjectLink row={r} />
                  <UnreadDot row={r} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <AdminSupportStatusBadge status={r.status} />
                  <PriorityBadge priority={r.priority} />
                  <Blocking row={r} />
                </div>
                <p className="line-clamp-2 text-sm text-text-secondary">{r.lastMessagePreview}</p>
                <p className="text-caption text-text-muted">
                  <CompanyLink row={r} /> · {planText(r)}
                </p>
                <p className="text-caption text-text-muted">
                  {r.requesterName} · {SUPPORT_CATEGORY_LABELS[r.category]} · <span className="tabular-nums">{formatRelative(r.lastMessageAt, now, tz)}</span>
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

export function AdminSupportPage() {
  usePageTitle("Administração · Suporte");
  const filter = useSearchParamState("status", FILTER_PARAM);
  const now = useNow();
  const desktop = useIsDesktop();
  const [cannedOpen, setCannedOpen] = useState(false);
  const { results, status, loadMore } = usePaginatedQuery(
    api.supportAdmin.listTickets,
    filter.value === "todos" ? {} : { status: filter.value },
    { initialNumItems: 25 },
  );
  return (
    <>
      <AdminSupportInboxView
        rows={status === "LoadingFirstPage" ? undefined : (results as AdminTicketRow[])}
        pageStatus={status}
        onLoadMore={() => loadMore(25)}
        filter={filter.value}
        onFilterChange={(v) => filter.set(v, { history: "replace" })}
        onOpenCanned={() => setCannedOpen(true)}
        now={now}
        desktop={desktop}
      />
      <CannedRepliesModal open={cannedOpen} onClose={() => setCannedOpen(false)} />
    </>
  );
}
