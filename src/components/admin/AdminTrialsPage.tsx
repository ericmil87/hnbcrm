import { useRef } from "react";
import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { AlertTriangle, Clock, Hourglass } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../convex/lib/plans";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useStableValue } from "@/hooks/useStableQuery";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import { TRIAL_SORT_LABELS, TRIAL_SORT_VALUES, trialQueryArgs, type TrialSort } from "@/lib/adminLists";
import { EMPTY, formatCount, formatDate } from "@/lib/format";
import { adminOrgStatus, adminPlanLabel } from "@/lib/adminLabels";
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
import { cn } from "@/lib/utils";
import { AdminListControls } from "./AdminListControls";
import { ActivatedBadge, AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE, LoadMoreFooter, TrialDaysBadge, useIsDesktop, type PagedStatus } from "./adminUi";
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
const tz = { timeZone: ADMIN_TIME_ZONE };
const memberText = (r: AdminTrialRow) => `${r.memberCount}${r.memberCountCapped ? "+" : ""}`;
const extensionText = (r: AdminTrialRow) => extensionsText({ count: r.extensionCount, totalDays: r.extensionDays });
const activityText = (r: AdminTrialRow, today: string) => lastActiveLabel(r.lastActiveDay, today) ?? "Sem registro";

function NameLink({ row }: { row: AdminTrialRow }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Link to={`/admin/empresas/${row._id}`} className="min-w-0 truncate font-medium text-text-primary hover:text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        {row.name}
      </Link>
      {row.quiet && <Badge variant="brand">VIP</Badge>}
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

function ExtendButton({ row, onExtend }: { row: AdminTrialRow; onExtend: (t: ExtendTarget) => void }) {
  if (!row.canExtend) return null;
  return (
    <Button variant="secondary" size="md" onClick={() => onExtend(trialRowTarget(row))}>
      Estender teste
    </Button>
  );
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
      <div ref={tabsRef}>
      <SegmentedControl
        ariaLabel="Situação"
        value={bucket}
        onValueChange={(v) => onBucketChange(v as TrialBucket)}
        options={TRIAL_BUCKETS.map((b) => ({ value: b, label: TRIAL_BUCKET_LABELS[b] }))}
      />
      </div>
      {onSortChange && (
        <AdminListControls selects={[{ id: "sort", label: "Ordenar por", value: sort, options: SORT_OPTIONS, onChange: (v) => onSortChange(v as TrialSort) }]} />
      )}

      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={Hourglass} title={empty.title} description={empty.description} />
      ) : desktop ? (
        <div className="overflow-x-auto rounded-card border border-border bg-surface-raised">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{TRIAL_BUCKET_LABELS[bucket]}</caption>
            <thead className="text-caption text-text-muted">
              <tr>
                {["Empresa", "Plano", showTrialEnd ? "Fim do teste" : "Situação", "Ativada", "Canais", "Membros", "Última atividade", "Extensões", ""].map((h, i) => (
                  <th key={`${h}:${i}`} scope="col" className="px-3 py-2.5 font-medium">
                    {h === "" ? <span className="sr-only">Ações</span> : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id} className="border-t border-border-subtle align-top">
                  <th scope="row" className="max-w-[16rem] px-3 py-2.5 text-left font-normal">
                    <NameLink row={r} />
                    {r.owner && <span className="block truncate text-caption text-text-muted">{r.owner.name}{r.owner.email ? ` · ${r.owner.email}` : ""}</span>}
                  </th>
                  <td className="px-3 py-2.5 text-text-secondary">{adminPlanLabel(r.plan)}</td>
                  <td className="px-3 py-2.5">
                    {showTrialEnd ? <TrialDaysBadge trialEnd={r.trialEnd} everPaid={r.everPaid} now={now} /> : <AdminBadgeView badge={adminOrgStatus(r.status)} />}
                  </td>
                  <td className="px-3 py-2.5"><ActivatedBadge activated={r.activated} /></td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{formatCount(r.connectedChannels)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{memberText(r)}</td>
                  <td className="px-3 py-2.5 text-text-secondary">{activityText(r, today)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-text-secondary">{extensionText(r)}</td>
                  <td className="px-3 py-2.5 text-right"><ExtendButton row={r} onExtend={onExtend} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r._id}>
              <Card className="space-y-3 p-4 md:p-4">
                <div className="flex items-start justify-between gap-2">
                  <NameLink row={r} />
                  <ActivatedBadge activated={r.activated} />
                </div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-sm text-text-secondary">{adminPlanLabel(r.plan)}</p>
                  {showTrialEnd ? <TrialDaysBadge trialEnd={r.trialEnd} everPaid={r.everPaid} now={now} /> : <AdminBadgeView badge={adminOrgStatus(r.status)} />}
                </div>
                {r.owner && <p className="break-words text-caption text-text-muted">{r.owner.name}{r.owner.email ? ` · ${r.owner.email}` : ""}</p>}
                <p className="text-caption text-text-muted tabular-nums">
                  {formatCount(r.connectedChannels)} {r.connectedChannels === 1 ? "canal" : "canais"} · {memberText(r)} {r.memberCount === 1 && !r.memberCountCapped ? "membro" : "membros"} · atividade {activityText(r, today)}
                </p>
                <p className="text-caption text-text-muted">Extensões: {extensionText(r)}</p>
                {r.canExtend && (
                  <div className="[&>button]:w-full">
                    <ExtendButton row={r} onExtend={onExtend} />
                  </div>
                )}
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
