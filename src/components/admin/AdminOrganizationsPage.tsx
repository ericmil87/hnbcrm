import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { Building2, MoreVertical, ReceiptText, TriangleAlert } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Menu, type MenuItem } from "@/components/ui/Menu";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam, stringParam } from "@/lib/searchParamState";
import { formatDate, formatDateTime, formatRelative } from "@/lib/format";
import { ADMIN_ORG_STATUSES, adminOrgStatus, adminPlanLabel, adminRelative, adminShortDate, ownerLine } from "@/lib/adminLabels";
import {
  ORG_SHOW_VALUES,
  ORG_SORT_LABELS,
  ORG_SORT_VALUES,
  normalizeOrgControls,
  orgHints,
  orgQueryArgs,
  orgShowAvailability,
  orgSortAvailability,
  type OrgControls,
  type OrgShow,
  type OrgSort,
} from "@/lib/adminLists";
import { vipActionLabel, vipActionsFor, vipBadge, type VipAction } from "@/lib/adminVip";
import { AdminListControls } from "./AdminListControls";
import { useVipSession, VipDialog } from "./VipDialog";
import type { VipTarget } from "./VipModal";
import { ActivationMark, AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE, LoadMoreFooter, TrialSummaryLine, useIsDesktop, type PagedStatus } from "./adminUi";
import { AdminTable, CellText, EmptyValue, InitialsAvatar, RowLink, type AdminColumn } from "./AdminTable";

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
  /** Legacy + quiet: marked as VIP here. */
  vip: boolean;
  /** Legacy without quiet (or no billing): works like VIP, nobody marked it. */
  legacyPlain: boolean;
  /** The VIP detached live billing and nobody declared the manual cancel at the provider yet. */
  pendingProviderCancel: boolean;
  canSetVip: boolean;
  canUnsetVip: boolean;
  /** A subscription still charges the customer at the provider. */
  liveSubscription: boolean;
  memberCount: number;
  memberCountCapped: boolean;
  owner: { name: string; email: string | null } | null;
  lastActivityAt: number | null;
}

const SHOW_PARAM = enumParam<OrgShow>(ORG_SHOW_VALUES, "todos");
const SORT_PARAM = enumParam<OrgSort>(ORG_SORT_VALUES, "newest");

const SHOW_OPTIONS = [
  { value: "todos", label: "Todas" },
  ...ADMIN_ORG_STATUSES.map((s) => ({ value: s, label: adminOrgStatus(s).label })),
  { value: "vip", label: "VIP" },
  { value: "ativadas", label: "Ativadas" },
  { value: "nao_ativadas", label: "Não ativadas" },
];
const SORT_OPTIONS = ORG_SORT_VALUES.map((s) => ({ value: s, label: ORG_SORT_LABELS[s] }));

/** Dialog data of one VIP action of a row (the dialog keeps its own snapshot). */
export function orgRowVipTarget(row: AdminOrgRow, action: VipAction): VipTarget | null {
  if (!vipActionsFor(row).includes(action)) return null;
  return { organizationId: row._id, name: row.name, action, vip: row.vip, liveSubscription: row.liveSubscription, live: null };
}

const members = (r: AdminOrgRow) => `${r.memberCount}${r.memberCountCapped ? "+" : ""}`;
const tz = { timeZone: ADMIN_TIME_ZONE };

/** Status of the row. A legacy row shows "VIP" (marked here) or the quieter "Legado" (plain legacy) instead of the generic status. */
function StatusBadges({ row }: { row: AdminOrgRow }) {
  const badge = vipBadge(row);
  if (row.status === "legacy" && badge) return <Badge variant={badge.variant} className="whitespace-nowrap">{badge.label}</Badge>;
  return <AdminBadgeView badge={adminOrgStatus(row.status)} />;
}

/** Operational reminders as compact chips: manual cancel still pending at the provider, live billing on an account that is not VIP. */
function OrgFlags({ row }: { row: AdminOrgRow }) {
  if (!row.pendingProviderCancel && !(row.liveSubscription && !row.vip)) return null;
  return (
    <>
      {row.pendingProviderCancel && (
        <Badge variant="warning" className="gap-1 whitespace-nowrap">
          <TriangleAlert size={12} aria-hidden="true" />
          Falta cancelar no Asaas
        </Badge>
      )}
      {row.liveSubscription && !row.vip && (
        <Badge variant="info" className="gap-1 whitespace-nowrap">
          <ReceiptText size={12} aria-hidden="true" />
          Cobrança ativa
        </Badge>
      )}
    </>
  );
}

function OrgCell({ row }: { row: AdminOrgRow }) {
  const owner = ownerLine(row.owner);
  return (
    <span className="flex min-w-0 items-center gap-3">
      <InitialsAvatar text={row.name} hideNarrow />
      <span className="min-w-0 flex-1">
        <RowLink to={`/admin/empresas/${row._id}`}>
          <span title={row.name}>{row.name}</span>
        </RowLink>
        <span className="block truncate text-caption text-text-muted" title={owner ?? undefined}>
          {owner ?? <EmptyValue sr="Sem responsável" />}
        </span>
      </span>
    </span>
  );
}

function StatusCell({ row, now }: { row: AdminOrgRow; now: number }) {
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <span className="flex flex-wrap items-center gap-1">
        <StatusBadges row={row} />
        <OrgFlags row={row} />
      </span>
      {row.trialEndsAt !== null && <TrialSummaryLine trialEnd={row.trialEndsAt} now={now} />}
    </span>
  );
}

/** Desktop row action: one kebab with the VIP actions the server allows. */
function RowMenu({ row, onVip }: { row: AdminOrgRow; onVip: (t: VipTarget) => void }) {
  const items: MenuItem[] = [];
  for (const action of vipActionsFor(row)) {
    const target = orgRowVipTarget(row, action);
    if (target) items.push({ id: action, label: vipActionLabel(action, row.vip), onSelect: () => onVip(target) });
  }
  if (items.length === 0) return null;
  return (
    <Menu
      ariaLabel={`Ações de ${row.name}`}
      items={items}
      trigger={(props) => (
        <Button {...props} variant="ghost" size="sm" iconOnly aria-label={`Mais ações: ${row.name}`}>
          <MoreVertical size={18} aria-hidden="true" />
        </Button>
      )}
    />
  );
}

function orgColumns(now: number, onVip: AdminOrganizationsViewProps["onVip"]): AdminColumn<AdminOrgRow>[] {
  return [
    { id: "name", header: "Empresa", rowHeader: true, cell: (r) => <OrgCell row={r} /> },
    { id: "plan", header: "Plano", width: "w-[7.5rem]", showFrom: 52, cell: (r) => (r.plan ? <CellText>{adminPlanLabel(r.plan)}</CellText> : <CellText muted>{adminPlanLabel(r.plan)}</CellText>) },
    { id: "status", header: "Situação", width: "w-[15rem]", cell: (r) => <StatusCell row={r} now={now} /> },
    { id: "activation", header: "Ativação", width: "w-20 [@container_(min-width:60rem)]:w-[7.5rem]", cell: (r) => <ActivationMark activated={r.activatedAt !== null} iconFrom60 /> },
    { id: "members", header: "Membros", width: "w-20", align: "right", showFrom: 64, cell: (r) => <span className="text-text-secondary">{members(r)}</span> },
    {
      id: "created",
      header: "Criada em",
      width: "w-[6.5rem]",
      showFrom: 64,
      cell: (r) => (
        <span className="whitespace-nowrap tabular-nums text-text-secondary" title={formatDate(r.createdAt, tz)}>
          {adminShortDate(r.createdAt, ADMIN_TIME_ZONE)}
        </span>
      ),
    },
    {
      id: "activity",
      header: "Atividade",
      width: "w-24",
      cell: (r) =>
        r.lastActivityAt ? (
          <span className="whitespace-nowrap tabular-nums text-text-secondary" title={formatDateTime(r.lastActivityAt, tz)}>
            {adminRelative(r.lastActivityAt, now, ADMIN_TIME_ZONE)}
          </span>
        ) : (
          <EmptyValue sr="Sem registro" />
        ),
    },
    { id: "actions", header: "Ações", width: "w-14", actions: true, cell: (r) => (onVip ? <RowMenu row={r} onVip={onVip} /> : null) },
  ];
}

function VipButtons({ row, onVip, block }: { row: AdminOrgRow; onVip: (t: VipTarget) => void; block?: boolean }) {
  const actions = vipActionsFor(row);
  if (actions.length === 0) return null;
  return (
    <div className={block ? "flex flex-col gap-2" : "flex flex-col items-end gap-1.5"}>
      {actions.map((action) => {
        const target = orgRowVipTarget(row, action);
        if (!target) return null;
        return (
          <Button
            key={action}
            variant="secondary"
            size="md"
            className={block ? "w-full" : undefined}
            onClick={() => onVip(target)}
            aria-label={`${vipActionLabel(action, row.vip)}: ${row.name}`}
          >
            {vipActionLabel(action, row.vip)}
          </Button>
        );
      })}
    </div>
  );
}

interface AdminOrganizationsViewProps {
  rows: ReadonlyArray<AdminOrgRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  controls: OrgControls;
  onControlsChange: (next: OrgControls) => void;
  now: number;
  desktop: boolean;
  /** Opens the VIP dialog (the container owns it); without it the row action is not offered. */
  onVip?: (target: VipTarget) => void;
}

export function AdminOrganizationsView({ rows, pageStatus, onLoadMore, controls, onControlsChange, now, desktop, onVip }: AdminOrganizationsViewProps) {
  const searching = controls.search.trim() !== "";
  return (
    <div className="space-y-6">
      <PageHeader title="Empresas" subtitle="Filtre, busque pelo nome e ordene; VIP e legado têm ação direta na linha" />
      <AdminListControls
        shown={rows ? { count: rows.length, singular: "empresa exibida", plural: "empresas exibidas" } : undefined}
        search={{ value: controls.search, onChange: (search) => onControlsChange({ ...controls, search }), label: "Buscar empresa pelo nome", placeholder: "Buscar empresa pelo nome" }}
        selects={[
          { id: "show", label: "Mostrar", value: controls.show, options: SHOW_OPTIONS, availability: orgShowAvailability(controls), onChange: (v) => onControlsChange(normalizeOrgControls({ ...controls, show: v as OrgShow })) },
          { id: "sort", label: "Ordenar por", value: controls.sort, options: SORT_OPTIONS, availability: orgSortAvailability(controls), onChange: (v) => onControlsChange({ ...controls, sort: v as OrgSort }) },
        ]}
        hints={orgHints(controls)}
      />

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={Building2} title="Nenhuma empresa encontrada" description={searching ? "Nenhuma empresa com esse nome. Tente outra palavra inteira, sem acento." : controls.show === "todos" ? "Quando alguém criar uma empresa, ela aparece aqui." : "Nenhuma empresa nesse recorte."} />
      ) : desktop ? (
        <AdminTable caption="Empresas" columns={orgColumns(now, onVip)} rows={rows} rowKey={(r) => r._id} />
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r._id}>
              <Card className="space-y-2 p-4 md:p-4">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <Link to={`/admin/empresas/${r._id}`} className="block truncate font-medium text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                      {r.name}
                    </Link>
                    {ownerLine(r.owner) && <span className="block break-words text-caption text-text-muted">{ownerLine(r.owner)}</span>}
                  </span>
                  <StatusBadges row={r} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <p className="text-sm text-text-secondary">{adminPlanLabel(r.plan)}</p>
                  <ActivationMark activated={r.activatedAt !== null} />
                </div>
                {r.trialEndsAt !== null && <TrialSummaryLine trialEnd={r.trialEndsAt} now={now} />}
                <span className="flex flex-wrap gap-1 empty:hidden">
                  <OrgFlags row={r} />
                </span>
                <p className="text-caption text-text-muted tabular-nums">
                  {members(r)} {r.memberCount === 1 && !r.memberCountCapped ? "membro" : "membros"} · criada em {formatDate(r.createdAt, tz)} · atividade{" "}
                  {r.lastActivityAt ? formatRelative(r.lastActivityAt, now, tz) : <EmptyValue sr="sem registro" />}
                </p>
                {onVip && <VipButtons row={r} onVip={onVip} block />}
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
  const show = useSearchParamState("mostrar", SHOW_PARAM);
  const sort = useSearchParamState("ordem", SORT_PARAM);
  const search = useSearchParamState("q", stringParam);
  const now = useNow();
  const desktop = useIsDesktop();
  const controls: OrgControls = { show: show.value, sort: sort.value, search: search.value ?? "" };
  const { results, status, loadMore } = usePaginatedQuery(api.platformAdmin.listOrganizations, orgQueryArgs(controls), { initialNumItems: 25 });
  const session = useVipSession();
  return (
    <>
      <AdminOrganizationsView
        rows={status === "LoadingFirstPage" ? undefined : (results as AdminOrgRow[])}
        pageStatus={status}
        onLoadMore={() => loadMore(25)}
        controls={controls}
        // One URL write for the three params (two functional writes in a row would drop one).
        onControlsChange={(next) => show.set(next.show, { history: "replace", also: { ordem: SORT_PARAM.serialize(next.sort), q: stringParam.serialize(next.search) } })}
        now={now}
        desktop={desktop}
        onVip={session.open}
      />
      <VipDialog target={session.snapshot} onClose={session.close} />
    </>
  );
}
