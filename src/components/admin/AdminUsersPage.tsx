import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { MailCheck, MailWarning, Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { roleLabel } from "@/lib/roleLabel";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { EMPTY, formatDate, formatRelative } from "@/lib/format";
import { AdminLoading, ADMIN_TIME_ZONE, LoadMoreFooter, useIsDesktop, type PagedStatus } from "./adminUi";

export interface AdminUserRow {
  _id: string;
  name: string | null;
  email: string | null;
  createdAt: number;
  verified: boolean;
  organizations: Array<{ _id: string; name: string; role: string; removed: boolean }>;
  organizationsCapped: boolean;
  lastSeenAt: number | null;
}

const tz = { timeZone: ADMIN_TIME_ZONE };

function VerifiedBadge({ verified }: { verified: boolean }) {
  return verified ? (
    <Badge variant="success" className="gap-1">
      <MailCheck size={12} aria-hidden="true" />
      E-mail confirmado
    </Badge>
  ) : (
    <Badge variant="warning" className="gap-1">
      <MailWarning size={12} aria-hidden="true" />
      Não confirmado
    </Badge>
  );
}

function Companies({ user }: { user: AdminUserRow }) {
  if (user.organizations.length === 0) return <span className="text-text-muted">Sem empresa</span>;
  return (
    <ul className="space-y-0.5">
      {user.organizations.map((o) => (
        <li key={o._id} className="text-sm">
          <Link to={`/admin/empresas/${o._id}`} className="text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            {o.name}
          </Link>
          <span className="text-caption text-text-muted">{` · ${roleLabel(o.role)}${o.removed ? " (removido)" : ""}`}</span>
        </li>
      ))}
      {user.organizationsCapped && <li className="text-caption text-text-muted">e outras</li>}
    </ul>
  );
}

interface AdminUsersViewProps {
  rows: ReadonlyArray<AdminUserRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  now: number;
  desktop: boolean;
}

export function AdminUsersView({ rows, pageStatus, onLoadMore, now, desktop }: AdminUsersViewProps) {
  return (
    <div className="space-y-6">
      <PageHeader title="Usuários" subtitle="Do mais novo para o mais antigo" />
      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={Users} title="Nenhum usuário ainda" description="Quando alguém criar uma conta, ela aparece aqui." />
      ) : desktop ? (
        <div className="overflow-x-auto rounded-card border border-border bg-surface-raised">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Usuários</caption>
            <thead className="text-caption text-text-muted">
              <tr>
                {["Nome", "E-mail", "Empresas", "Criado em", "Visto por último"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u._id} className="border-t border-border-subtle align-top">
                  <th scope="row" className="px-3 py-2.5 text-left font-medium text-text-primary">{u.name ?? "Sem nome"}</th>
                  <td className="px-3 py-2.5">
                    <span className="block text-text-secondary">{u.email ?? EMPTY}</span>
                    <span className="mt-1 inline-block"><VerifiedBadge verified={u.verified} /></span>
                  </td>
                  <td className="px-3 py-2.5"><Companies user={u} /></td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{formatDate(u.createdAt, tz)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{u.lastSeenAt ? formatRelative(u.lastSeenAt, now, tz) : "Nunca"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map((u) => (
            <li key={u._id}>
              <Card className="space-y-2 p-4 md:p-4">
                <div>
                  <p className="truncate text-sm font-medium text-text-primary">{u.name ?? "Sem nome"}</p>
                  <p className="truncate text-caption text-text-muted">{u.email ?? EMPTY}</p>
                </div>
                <VerifiedBadge verified={u.verified} />
                <Companies user={u} />
                <p className="text-caption text-text-muted tabular-nums">
                  Criado em {formatDate(u.createdAt, tz)} · {u.lastSeenAt ? `visto ${formatRelative(u.lastSeenAt, now, tz)}` : "nunca visto"}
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

export function AdminUsersPage() {
  usePageTitle("Administração · Usuários");
  const { results, status, loadMore } = usePaginatedQuery(api.platformAdmin.listUsers, {}, { initialNumItems: 25 });
  const now = useNow();
  const desktop = useIsDesktop();
  return (
    <AdminUsersView
      rows={status === "LoadingFirstPage" ? undefined : (results as AdminUserRow[])}
      pageStatus={status}
      onLoadMore={() => loadMore(25)}
      now={now}
      desktop={desktop}
    />
  );
}
