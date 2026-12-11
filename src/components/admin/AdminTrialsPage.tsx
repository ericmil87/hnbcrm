import { useRef } from "react";
import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { Hourglass } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Card } from "@/components/ui/Card";
import { useStableValue } from "@/hooks/useStableQuery";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import { TRIAL_SORT_LABELS, TRIAL_SORT_VALUES, trialQueryArgs, type TrialSort } from "@/lib/adminLists";
import { formatCount } from "@/lib/format";
import { adminOrgStatus, adminPlanLabel, ownerLine } from "@/lib/adminLabels";
import { todayKey } from "@/lib/adminDays";
import {
  DEFAULT_TRIAL_BUCKET,
  TRIAL_BUCKETS,
  TRIAL_BUCKET_EMPTY,
  TRIAL_BUCKET_LABELS,
  extensionsText,
  lastActiveLabel,
  type TrialBucket,
} from "@/lib/adminTrials";
import { AdminListControls } from "./AdminListControls";
import { ActivationMark, AdminBadgeView, AdminLoading, LoadMoreFooter, TrialEndLine, useIsDesktop, type PagedStatus } from "./adminUi";
import { AdminTable, CellText, EmptyValue, InitialsAvatar, RowLink, type AdminColumn } from "./AdminTable";
import { ExtendTrialDialog, useExtendSession } from "./ExtendTrialDialog";
import type { ExtendTarget } from "./ExtendTrialModal";

export interface AdminTrialRow {
  _id: Id<"organizations">;
  name: string;
  status: BillingStatus;
  plan: string | null;
  createdAt: number;
  trialEnd: number | null;
  daysLeft: number | null;
  everPaid: boolean;
  activated: boolean;
  activatedAt: number | null;
  connectedChannels: number;
  memberCount: number;
  memberCountCapped: boolean;
  lastActiveDay: string | null;
  extensionCount: number;
  extensionDays: number;
  extensionRemainingDays: number;
  canExtend: boolean;
  quiet: boolean;
  owner: { name: string; email: string | null } | null;
}

const BUCKET_PARAM = enumParam<TrialBucket>(TRIAL_BUCKETS, DEFAULT_TRIAL_BUCKET);
const SORT_PARAM = enumParam<TrialSort>(TRIAL_SORT_VALUES, "default");
const SORT_OPTIONS = TRIAL_SORT_VALUES.map((v) => ({ value: v, label: TRIAL_SORT_LABELS[v] }));
const memberText = (r: AdminTrialRow) => `${r.memberCount}${r.memberCountCapped ? "+" : ""}`;
const extensionText = (r: AdminTrialRow) => extensionsText({ count: r.extensionCount, totalDays: r.extensionDays });
const activityText = (r: AdminTrialRow, today: string) => lastActiveLabel(r.lastActiveDay, today);

function VipMark({ row }: { row: AdminTrialRow }) {
  return row.quiet ? <Badge variant="brand" className="shrink-0">VIP</Badge> : null;
}

function OrgCell({ row }: { row: AdminTrialRow }) {
  const owner = ownerLine(row.owner);
  return (
    <span className="flex min-w-0 items-center gap-3">
      <InitialsAvatar text={row.name} hideNarrow />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <RowLink to={`/admin/empresas/${row._id}`}>
            <span title={row.name}>{row.name}</span>
          </RowLink>
          <VipMark row={row} />
        </span>
        <span className="block truncate text-caption text-text-muted" title={owner ?? undefined}>
          {owner ?? <EmptyValue sr="Sem responsável" />}
        </span>
      </span>
    </span>
  );
}

/** Dialog data of a row (rebuilt from the live row, so a refreshed count/cap reaches the open dialog). */
export function trialRowTarget(row: AdminTrialRow): ExtendTarget {
  return {
    organizationId: row._id,
    name: row.name,
    trialEnd: row.trialEnd,
    extensionRemainingDays: row.extensionRemainingDays,
    extensionCount: row.extensionCount,
    reopening: row.status === "read_only",
  };
}

function ExtendButton({ row, onExtend, block }: { row: AdminTrialRow; onExtend: (t: ExtendTarget) => void; block?: boolean }) {
  if (!row.canExtend) return null;
  return (
    <Button variant="secondary" size={block ? "md" : "sm"} className={block ? "w-full" : undefined} aria-label={`Estender teste: ${row.name}`} onClick={() => onExtend(trialRowTarget(row))}>
      {block ? "Estender teste" : "Estender"}
    </Button>
  );
}

function trialColumns(showTrialEnd: boolean, now: number, today: string, onExtend: (t: ExtendTarget) => void): AdminColumn<AdminTrialRow>[] {
  return [
    { id: "name", header: "Empresa", rowHeader: true, cell: (r) => <OrgCell row={r} /> },
    { id: "plan", header: "Plano", width: "w-[7.5rem]", showFrom: 56, cell: (r) => (r.plan ? <CellText>{adminPlanLabel(r.plan)}</CellText> : <CellText muted>{adminPlanLabel(r.plan)}</CellText>) },
    {
      id: "end",
      header: showTrialEnd ? "Fim do teste" : "Situação",
      width: "w-[15rem]",
      cell: (r) => (showTrialEnd ? <TrialEndLine trialEnd={r.trialEnd} everPaid={r.everPaid} now={now} /> : <AdminBadgeView badge={adminOrgStatus(r.status)} />),
    },
    { id: "activation", header: "Ativação", width: "w-[4.75rem] [@container_(min-width:60rem)]:w-[7.25rem]", cell: (r) => <ActivationMark activated={r.activated} iconFrom60 /> },
    { id: "channels", header: "Canais", width: "w-[4.5rem]", align: "right", showFrom: 64, cell: (r) => <span className="text-text-secondary">{formatCount(r.connectedChannels)}</span> },
    { id: "members", header: "Membros", width: "w-20", align: "right", showFrom: 68, cell: (r) => <span className="text-text-secondary">{memberText(r)}</span> },
    {
      id: "activity",
      header: "Atividade",
      width: "w-24",
      cell: (r) => {
        const t = activityText(r, today);
        return t ? <CellText>{t}</CellText> : <EmptyValue sr="Sem registro" />;
      },
    },
    {
      id: "extensions",
      header: "Extensões",
      width: "w-[6.5rem]",
      showFrom: 76,
      cell: (r) => (r.extensionCount === 0 ? <EmptyValue sr="Nenhuma" /> : <CellText>{extensionText(r)}</CellText>),
    },
    { id: "actions", header: "Ações", width: "w-[6.5rem]", actions: true, cell: (r) => <ExtendButton row={r} onExtend={onExtend} /> },
  ];
}

interface AdminTrialsViewProps {
  rows: ReadonlyArray<AdminTrialRow> | undefined;
  pageStatus: PagedStatus;
  onLoadMore: () => void;
  bucket: TrialBucket;
  onBucketChange: (bucket: TrialBucket) => void;
  sort?: TrialSort;
  onSortChange?: (sort: TrialSort) => void;
  now: number;
  desktop: boolean;
  onExtend: (target: ExtendTarget) => void;
  /** Wrapper of the bucket tabs (focus lands there when the opener of a dialog disappears). */
  tabsRef?: React.Ref<HTMLDivElement>;
}

export function AdminTrialsView({ rows, pageStatus, onLoadMore, bucket, onBucketChange, sort = "default", onSortChange, now, desktop, onExtend, tabsRef }: AdminTrialsViewProps) {
  const today = todayKey(now);
  const empty = TRIAL_BUCKET_EMPTY[bucket];
  const showTrialEnd = bucket === "active" || bucket === "expiring" || bucket === "expired";
  return (
    <div className="space-y-6">
      <PageHeader title="Testes e renovações" subtitle="Quem está em teste, quem precisa de contato e quem não renovou" />
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
        <div ref={tabsRef} className="min-w-0">
          <SegmentedControl
            ariaLabel="Situação"
            value={bucket}
            onValueChange={(v) => onBucketChange(v as TrialBucket)}
            options={TRIAL_BUCKETS.map((b) => ({ value: b, label: TRIAL_BUCKET_LABELS[b] }))}
          />
        </div>
        {onSortChange && (
          <div className="min-w-0 md:w-48 md:self-end xl:shrink-0">
            <Select label="Ordenar por" value={sort} onValueChange={(v) => onSortChange(v as TrialSort)} options={SORT_OPTIONS} />
          </div>
        )}
      </div>
      <AdminListControls selects={[]} shown={rows ? { count: rows.length, singular: "empresa exibida", plural: "empresas exibidas" } : undefined} />

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={Hourglass} title={empty.title} description={empty.description} />
      ) : desktop ? (
        <AdminTable caption={TRIAL_BUCKET_LABELS[bucket]} columns={trialColumns(showTrialEnd, now, today, onExtend)} rows={rows} rowKey={(r) => r._id} />
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r._id}>
              <Card className="space-y-3 p-4 md:p-4">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <Link to={`/admin/empresas/${r._id}`} className="min-w-0 truncate font-medium text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                        {r.name}
                      </Link>
                      <VipMark row={r} />
                    </span>
                    {ownerLine(r.owner) && <span className="block break-words text-caption text-text-muted">{ownerLine(r.owner)}</span>}
                  </span>
                  <ActivationMark activated={r.activated} />
                </div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-sm text-text-secondary">{adminPlanLabel(r.plan)}</p>
                  {showTrialEnd ? <TrialEndLine trialEnd={r.trialEnd} everPaid={r.everPaid} now={now} /> : <AdminBadgeView badge={adminOrgStatus(r.status)} />}
                </div>
                <p className="text-caption text-text-muted tabular-nums">
                  {formatCount(r.connectedChannels)} {r.connectedChannels === 1 ? "canal" : "canais"} · {memberText(r)} {r.memberCount === 1 && !r.memberCountCapped ? "membro" : "membros"} · atividade{" "}
                  {activityText(r, today) ?? <EmptyValue sr="sem registro" />}
                </p>
                <p className="text-caption text-text-muted">
                  Extensões: {r.extensionCount === 0 ? <EmptyValue sr="nenhuma" /> : extensionText(r)}
                </p>
                {r.canExtend && <ExtendButton row={r} onExtend={onExtend} block />}
              </Card>
            </li>
          ))}
        </ul>
      )}
      <LoadMoreFooter status={pageStatus} onLoadMore={onLoadMore} />
    </div>
  );
}

export function AdminTrialsPage() {
  usePageTitle("Administração · Testes e renovações");
  const bucket = useSearchParamState("bucket", BUCKET_PARAM);
  const sort = useSearchParamState("ordem", SORT_PARAM);
  const desktop = useIsDesktop();
  // Labels tick every minute; the query arg moves every 15 min. A new arg resets the pagination and answers
  // "loading" for a moment: the previous rows stay on screen meanwhile (`useStableValue`, per bucket).
  const now = useRoundedNow(60_000);
  const queryNow = useRoundedNow();
  const { results, status, loadMore } = usePaginatedQuery(api.platformAdmin.listTrials, trialQueryArgs(bucket.value, sort.value, queryNow), { initialNumItems: 25 });
  const rows = useStableValue(status === "LoadingFirstPage" ? undefined : (results as AdminTrialRow[]), `${bucket.value}:${sort.value}`);
  const session = useExtendSession((id) => {
    const row = rows?.find((r) => r._id === id);
    return row ? trialRowTarget(row) : null;
  });
  const tabsRef = useRef<HTMLDivElement>(null);
  // The opener (row button) may be gone after the extension moved the row: focus the bucket tabs then.
  const focusTabsIfLost = () =>
    setTimeout(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) tabsRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
    }, 300);
  return (
    <>
      <AdminTrialsView
        rows={rows}
        pageStatus={status}
        onLoadMore={() => loadMore(25)}
        bucket={bucket.value}
        onBucketChange={(b) => bucket.set(b, { history: "replace" })}
        sort={sort.value}
        onSortChange={(v) => sort.set(v, { history: "replace" })}
        now={now}
        desktop={desktop}
        onExtend={session.open}
        tabsRef={tabsRef}
      />
      <ExtendTrialDialog target={session.snapshot} live={session.live} onRefresh={session.refresh} now={now} onClose={session.close} onExtended={focusTabsIfLost} />
    </>
  );
}
