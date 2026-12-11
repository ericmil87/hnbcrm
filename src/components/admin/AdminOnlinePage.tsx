import { History, RefreshCw, Radio } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import { useRecentlyOnline } from "@/hooks/useRecentlyOnline";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { useStableValue } from "@/hooks/useStableQuery";
import { enumParam } from "@/lib/searchParamState";
import { RECENT_WINDOW_LABELS, RECENT_WINDOW_VALUES, type RecentWindow } from "@/lib/adminLists";
import { formatTime } from "@/lib/format";
import { ADMIN_TIME_ZONE, AdminLoading, LoadMoreFooter, type PagedStatus } from "./adminUi";
import { OnlineNowList, type OnlineRow } from "./OnlineNowList";

const MAX_ROWS = 100;
const WINDOW_PARAM = enumParam<RecentWindow>(RECENT_WINDOW_VALUES, "24h");

export interface RecentlyOnlineProps {
  window: RecentWindow;
  onWindowChange: (window: RecentWindow) => void;
  /** `undefined` while the first page loads. */
  rows: ReadonlyArray<OnlineRow> | undefined;
  status: PagedStatus;
  onLoadMore: () => void;
  /** When the list froze (loaded pages kept); `null`/absent while live. */
  frozenAt?: number | null;
  /** "Atualizar": unfreezes and reloads from the first page. */
  onRefresh?: () => void;
}

interface AdminOnlineViewProps {
  rows: ReadonlyArray<OnlineRow> | undefined;
  now: number;
  /** "Estiveram online" section; absent = only "Online agora". */
  recent?: RecentlyOnlineProps;
}

export function AdminOnlineView({ rows, now, recent }: AdminOnlineViewProps) {
  return (
    <div className="space-y-8">
      <div className="space-y-6">
        <PageHeader title="Online agora" subtitle="Pessoas vistas nos últimos 3 minutos; atualiza sozinho" />
        {rows === undefined ? (
          <AdminLoading />
        ) : rows.length === 0 ? (
          <EmptyState icon={Radio} title="Ninguém online" description="Quando alguém abrir o app, aparece aqui em até um minuto." />
        ) : (
          <section aria-label="Pessoas online" className="rounded-card border border-border bg-surface-raised px-4">
            <OnlineNowList rows={rows} now={now} />
            {rows.length >= MAX_ROWS && <p className="pb-3 text-caption text-text-muted">Mostrando as {MAX_ROWS} mais recentes.</p>}
          </section>
        )}
      </div>

      {recent && (
        <section aria-labelledby="recent-online-title" className="space-y-4">
          <div className="space-y-1">
            <h2 id="recent-online-title" className="text-lg font-semibold text-text-primary md:text-xl">Estiveram online</h2>
            <p className="text-sm text-text-secondary">Quem foi visto no período e já não está online agora, do mais recente para o mais antigo.</p>
          </div>
          <SegmentedControl
            ariaLabel="Período"
            value={recent.window}
            onValueChange={(v) => recent.onWindowChange(v as RecentWindow)}
            options={RECENT_WINDOW_VALUES.map((w) => ({ value: w, label: RECENT_WINDOW_LABELS[w] }))}
          />
          {recent.rows === undefined ? (
            <AdminLoading />
          ) : recent.rows.length === 0 ? (
            <EmptyState
              icon={History}
              title="Ninguém no período"
              description="Só aparece quem abriu o app desde que o registro de presença entrou no ar; quem nunca foi visto não está na lista."
            />
          ) : (
            <section aria-label="Pessoas que estiveram online" className="rounded-card border border-border bg-surface-raised px-4">
              <OnlineNowList rows={recent.rows} now={now} seen />
            </section>
          )}
          {recent.frozenAt != null && recent.onRefresh && (
            <div className="flex flex-wrap items-center gap-3 text-caption text-text-muted">
              <span className="tabular-nums">Lista atualizada às {formatTime(recent.frozenAt, { timeZone: ADMIN_TIME_ZONE })}</span>
              <Button variant="secondary" size="md" onClick={recent.onRefresh} className="gap-1.5">
                <RefreshCw size={14} aria-hidden="true" />
                Atualizar
              </Button>
            </div>
          )}
          <LoadMoreFooter status={recent.status} onLoadMore={recent.onLoadMore} />
        </section>
      )}
    </div>
  );
}

export function AdminOnlinePage() {
  usePageTitle("Administração · Online agora");
  const { rows, now } = useOnlineNow();
  const win = useSearchParamState("janela", WINDOW_PARAM);
  const recent = useRecentlyOnline(win.value);
  // The cutoff moves every minute (it is the "online agora" one): keep the rows on screen while the new page loads.
  const recentRows = useStableValue(recent.status === "LoadingFirstPage" ? undefined : recent.rows, win.value);
  return (
    <AdminOnlineView
      rows={rows}
      now={now}
      recent={{ window: win.value, onWindowChange: (w) => win.set(w, { history: "replace" }), rows: recentRows, status: recent.status, onLoadMore: recent.loadMore, frozenAt: recent.frozenAt, onRefresh: recent.refresh }}
    />
  );
}
