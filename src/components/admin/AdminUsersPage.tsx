import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { MailCheck, MailWarning, Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Card } from "@/components/ui/Card";
import { roleLabel } from "@/lib/roleLabel";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam, stringParam } from "@/lib/searchParamState";
import { USER_SORT_LABELS, USER_SORT_VALUES, effectiveSearch, userHints, userQueryArgs, userSortAvailability, type UserControls, type UserSort } from "@/lib/adminLists";
import { formatDate, formatDateTime, formatRelative } from "@/lib/format";
import { adminRelative, adminShortDate, personLines } from "@/lib/adminLabels";
import { cn } from "@/lib/utils";
import { AdminListControls } from "./AdminListControls";
import { AdminTable, EmptyValue, InitialsAvatar, type AdminColumn } from "./AdminTable";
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
const SORT_PARAM = enumParam<UserSort>(USER_SORT_VALUES, "newest");
const SORT_OPTIONS = USER_SORT_VALUES.map((v) => ({ value: v, label: USER_SORT_LABELS[v] }));

/** Verification as a small inline icon + short text (never a pill). */
function VerifiedMark({ verified }: { verified: boolean }) {
  const Icon = verified ? MailCheck : MailWarning;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-caption", verified ? "text-semantic-success" : "text-semantic-warning")}>
      <Icon size={14} aria-hidden="true" />
      {verified ? "Confirmado" : "Não confirmado"}
    </span>
  );
}

function UserCell({ user }: { user: AdminUserRow }) {
  const { primary, secondary } = personLines(user);
  return (
    <span className="flex min-w-0 items-center gap-3">
      <InitialsAvatar text={primary} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-text-primary" title={primary ?? undefined}>
          {primary ?? <EmptyValue sr="Sem nome nem e-mail" />}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          {secondary && (
            <span className="max-w-full truncate text-caption text-text-muted" title={secondary}>
              {secondary}
            </span>
          )}
          <VerifiedMark verified={user.verified} />
        </span>
      </span>
    </span>
  );
}

function Companies({ user }: { user: AdminUserRow }) {
  if (user.organizations.length === 0) return <EmptyValue sr="Sem empresa" />;
  return (
    <ul className="space-y-0.5">
      {user.organizations.map((o) => (
        <li key={o._id} className={cn("flex min-w-0 items-baseline gap-1 text-sm", o.removed && "text-text-muted")}>
          <Link to={`/admin/empresas/${o._id}`} title={o.name} className={cn("relative z-10 min-w-0 truncate hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500", o.removed ? "text-text-muted" : "text-text-primary")}>
            {o.name}
          </Link>
          <span className="shrink-0 whitespace-nowrap text-caption text-text-muted">{` · ${roleLabel(o.role)}${o.removed ? " (removido)" : ""}`}</span>
        </li>
      ))}
      {user.organizationsCapped && <li className="text-caption text-text-muted">e outras</li>}
    </ul>
  );
}

const userColumns = (now: number): AdminColumn<AdminUserRow>[] => [
  { id: "user", header: "Usuário", width: "w-[32%]", rowHeader: true, cell: (u) => <UserCell user={u} /> },
  { id: "orgs", header: "Empresas", cell: (u) => <Companies user={u} /> },
  {
    id: "created",
    header: "Criado em",
    width: "w-24",
    cell: (u) => (
      <span className="whitespace-nowrap tabular-nums text-text-secondary" title={formatDate(u.createdAt, tz)}>
        {adminShortDate(u.createdAt, ADMIN_TIME_ZONE)}
      </span>
    ),
  },
  {
    id: "seen",
    header: "Visto por último",
    width: "w-[7.25rem]",
    cell: (u) =>
      u.lastSeenAt ? (
        <span className="whitespace-nowrap tabular-nums text-text-secondary" title={formatDateTime(u.lastSeenAt, tz)}>
          {adminRelative(u.lastSeenAt, now, ADMIN_TIME_ZONE)}
        </span>
      ) : (
        <span className="text-text-muted">Nunca</span>
      ),
  },
];

interface AdminUsersViewProps {
  rows: ReadonlyArray<AdminUserRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  controls: UserControls;
  onControlsChange: (next: UserControls) => void;
  now: number;
  desktop: boolean;
}

export function AdminUsersView({ rows, pageStatus, onLoadMore, controls, onControlsChange, now, desktop }: AdminUsersViewProps) {
  return (
    <div className="space-y-6">
      <PageHeader title="Usuários" subtitle="Busque por nome ou e-mail e escolha a ordem" />
      <AdminListControls
        shown={rows ? { count: rows.length, singular: "usuário exibido", plural: "usuários exibidos" } : undefined}
        search={{ value: controls.search, onChange: (search) => onControlsChange({ ...controls, search }), label: "Buscar usuário por nome ou e-mail", placeholder: "Buscar por nome ou e-mail" }}
        selects={[{ id: "sort", label: "Ordenar por", value: controls.sort, options: SORT_OPTIONS, availability: userSortAvailability(controls), onChange: (v) => onControlsChange({ ...controls, sort: v as UserSort }) }]}
        hints={userHints(controls)}
      />
      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        effectiveSearch(controls.search) !== null ? (
        <EmptyState icon={Users} title="Nenhum usuário encontrado" description="Tente outro trecho do nome ou do e-mail." />
      ) : (
        <EmptyState icon={Users} title="Nenhum usuário ainda" description={controls.sort === "last_seen" ? "Ninguém tem presença registrada ainda." : "Quando alguém criar uma conta, ela aparece aqui."} />
      )
      ) : desktop ? (
        <AdminTable caption="Usuários" columns={userColumns(now)} rows={rows} rowKey={(u) => u._id} />
      ) : (
        <ul className="space-y-3">
          {rows.map((u) => (
            <li key={u._id}>
              <Card className="space-y-2 p-4 md:p-4">
                <UserCell user={u} />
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
  const sort = useSearchParamState("ordem", SORT_PARAM);
  const search = useSearchParamState("q", stringParam);
  const controls: UserControls = { sort: sort.value, search: search.value ?? "" };
  const { results, status, loadMore } = usePaginatedQuery(api.platformAdmin.listUsers, userQueryArgs(controls), { initialNumItems: 25 });
  const now = useNow();
  const desktop = useIsDesktop();
  return (
    <AdminUsersView
      rows={status === "LoadingFirstPage" ? undefined : (results as AdminUserRow[])}
      pageStatus={status}
      onLoadMore={() => loadMore(25)}
      controls={controls}
      onControlsChange={(next) => sort.set(next.sort, { history: "replace", also: { q: stringParam.serialize(next.search) } })}
      now={now}
      desktop={desktop}
    />
  );
}
