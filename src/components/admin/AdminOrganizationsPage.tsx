import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { Building2, ReceiptText, TriangleAlert } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam, stringParam } from "@/lib/searchParamState";
import { EMPTY, formatDate, formatRelative } from "@/lib/format";
import { ADMIN_ORG_STATUSES, adminOrgStatus, adminPlanLabel } from "@/lib/adminLabels";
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

function NameCell({ row }: { row: AdminOrgRow }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Link to={`/admin/empresas/${row._id}`} className="min-w-0 truncate font-medium text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        {row.name}
      </Link>
      <OrgFlags row={row} />
    </span>
  );
}

/** Status of the row. A legacy row shows "VIP" (marked here) or the quieter "Legado" (plain legacy) instead of the generic status. */
function StatusBadges({ row }: { row: AdminOrgRow }) {
  const badge = vipBadge(row);
  if (row.status === "legacy" && badge) return <Badge variant={badge.variant}>{badge.label}</Badge>;
  return <AdminBadgeView badge={adminOrgStatus(row.status)} />;
}

/** Reminders next to the name: manual cancel still pending at the provider, and live billing on an account that is not VIP. */
function OrgFlags({ row }: { row: AdminOrgRow }) {
  return (
    <>
      {row.pendingProviderCancel && (
        <Badge variant="warning" className="gap-1">
          <TriangleAlert size={12} aria-hidden="true" />
          Falta cancelar no Asaas
        </Badge>
      )}
      {row.liveSubscription && !row.vip && (
        <Badge variant="info" className="gap-1">
          <ReceiptText size={12} aria-hidden="true" />
          Cobrança ativa
        </Badge>
      )}
    </>
  );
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
        <div className="overflow-x-auto rounded-card border border-border bg-surface-raised">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Empresas</caption>
            <thead className="text-caption text-text-muted">
              <tr>
                {["Empresa", "Plano", "Status", "Ativada", "Fim do teste", "Membros", "Responsável", "Criada em", "Última atividade", ""].map((h, i) => (
                  <th key={`${h}:${i}`} scope="col" className="px-3 py-2.5 font-medium">
                    {h === "" ? <span className="sr-only">Ações</span> : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id} className="border-t border-border-subtle align-top">
                  <th scope="row" className="max-w-[16rem] px-3 py-2.5 text-left font-normal"><NameCell row={r} /></th>
                  <td className="px-3 py-2.5 text-text-secondary">{adminPlanLabel(r.plan)}</td>
                  <td className="px-3 py-2.5"><StatusBadges row={r} /></td>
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
                  <td className="px-3 py-2.5 text-right">{onVip && <VipButtons row={r} onVip={onVip} />}</td>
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
                    <StatusBadges row={r} />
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
