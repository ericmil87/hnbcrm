import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { BarChart3, ChartNoAxesColumn, TriangleAlert, TrendingDown, TrendingUp } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionCard } from "@/components/ui/SectionCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { enumParam } from "@/lib/searchParamState";
import {
  adoptionText,
  buildFleetGroups,
  buildRanking,
  failedOrgsLine,
  isUsageStale,
  staleLine,
  fleetVolumeText,
  formatShare,
  measuredLine,
  type FleetFeatureRow,
  type FleetFeatureView,
  type UsageSort,
} from "@/lib/adminUsage";
import { cn } from "@/lib/utils";
import { AdminLoading, ADMIN_TIME_ZONE } from "./adminUi";

export interface FeatureUsageData {
  computedAt: number | null;
  totalOrgs: number;
  /** Orgs skipped in the last run (absent on an older backend). */
  failedOrgs?: number;
  features: ReadonlyArray<FleetFeatureRow>;
}

const SORT_PARAM = enumParam(["catalogo", "adocao"] as const, "catalogo");

/** Thin adoption bar. Decorative: the numbers next to it carry the same information as text. */
function AdoptionBar({ share, unused }: { share: number | null; unused: boolean }) {
  const pct = share === null ? 0 : Math.round(share * 100);
  // A non-zero share never disappears: at least 2% of the track is filled.
  const width = share === null || unused ? 0 : Math.max(2, pct);
  return (
    <div aria-hidden="true" className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-sunken">
      <div className="h-full rounded-full bg-brand-600" style={{ width: `${width}%` }} />
    </div>
  );
}

function Numbers({ f, total, className }: { f: FleetFeatureView; total: number; className?: string }) {
  return (
    <span className={cn("shrink-0 whitespace-nowrap text-sm tabular-nums", f.unused ? "text-text-muted" : "text-text-primary", className)}>
      <span className="font-medium">{adoptionText(f.orgs, total)}</span>
      <span aria-hidden="true" className="px-1.5 text-text-muted">·</span>
      <span>{formatShare(f.share)}</span>
    </span>
  );
}

function FeatureRow({ f, total }: { f: FleetFeatureView; total: number }) {
  const volume = fleetVolumeText(f);
  return (
    <li className="py-3 first:pt-0 last:pb-0 md:grid md:grid-cols-[minmax(0,1fr)_20rem] md:items-center md:gap-6">
      <div className="min-w-0">
        <p className={cn("text-sm font-medium", f.unused ? "text-text-muted" : "text-text-primary")}>{f.label}</p>
        <p className="text-caption text-text-muted">{f.definition}</p>
      </div>
      <div className="mt-2 md:mt-0">
        <div className="flex items-center gap-3">
          <AdoptionBar share={f.share} unused={f.unused} />
          <Numbers f={f} total={total} className="w-32 whitespace-nowrap text-right" />
        </div>
        {volume && <p className="mt-1 text-caption tabular-nums text-text-secondary md:text-right">{volume}</p>}
      </div>
    </li>
  );
}

function RankingList({ title, icon, note, items, total, empty }: { title: string; icon: ReactNode; note?: string; items: FleetFeatureView[]; total: number; empty: string }) {
  return (
    <SectionCard title={title} description={note} icon={icon}>
      {items.length === 0 ? (
        <p className="text-sm text-text-secondary">{empty}</p>
      ) : (
        <ol className="divide-y divide-border-subtle">
          {items.map((f, i) => (
            <li key={f.key} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
              <span className="w-5 shrink-0 text-caption tabular-nums text-text-muted">{i + 1}</span>
              <span className={cn("min-w-0 flex-1 text-sm", f.unused ? "text-text-muted" : "text-text-primary")}>{f.label}</span>
              <Numbers f={f} total={total} />
            </li>
          ))}
        </ol>
      )}
    </SectionCard>
  );
}

function Warning({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-1.5 text-caption font-medium text-semantic-warning">
      <TriangleAlert size={14} aria-hidden="true" className="shrink-0" />
      {text}
    </p>
  );
}

interface AdminUsageViewProps {
  /** `undefined` while loading. */
  data: FeatureUsageData | undefined;
  sort: UsageSort;
  /** Rounded now (the page's `useRoundedNow`), for the staleness check. */
  now: number;
  onSortChange: (sort: UsageSort) => void;
}

export function AdminUsageView({ data, sort, now, onSortChange }: AdminUsageViewProps) {
  const header = (extra?: ReactNode) => (
    <PageHeader title="Uso por funcionalidade" subtitle="Quantas empresas usam cada recurso do produto, para saber o que vale evoluir e o que ninguém usa." actions={extra} />
  );
  if (data === undefined) {
    return (
      <div className="space-y-6">
        {header()}
        <AdminLoading />
      </div>
    );
  }
  if (data.computedAt === null) {
    return (
      <div className="space-y-6">
        {header()}
        <EmptyState
          icon={BarChart3}
          title="Ainda não medido"
          description="O uso é calculado uma vez por dia, de madrugada. Os números aparecem aqui depois da primeira medição."
        />
      </div>
    );
  }
  const groups = buildFleetGroups(data.features, data.totalOrgs, sort);
  const ranking = buildRanking(data.features, data.totalOrgs);
  const failed = failedOrgsLine(data.failedOrgs);
  return (
    <div className="space-y-6">
      {header(
        <SegmentedControl
          ariaLabel="Ordem das funcionalidades"
          value={sort}
          onValueChange={(v) => onSortChange(v as UsageSort)}
          options={[
            { value: "catalogo", label: "Padrão" },
            { value: "adocao", label: "Mais usadas" },
          ]}
        />,
      )}
      <div className="space-y-1">
        <p className="text-caption text-text-muted">{measuredLine(data.computedAt, data.totalOrgs, ADMIN_TIME_ZONE)}</p>
        {isUsageStale(data.computedAt, now) && <Warning text={staleLine(data.computedAt, ADMIN_TIME_ZONE)} />}
        {failed && <Warning text={failed} />}
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <RankingList
          title="Mais usadas"
          icon={<TrendingUp size={18} aria-hidden="true" />}
          items={ranking.top}
          total={data.totalOrgs}
          empty="Nenhuma funcionalidade em uso ainda."
        />
        <RankingList
          title="Menos usadas"
          icon={<TrendingDown size={18} aria-hidden="true" />}
          note={ranking.unusedCount > 0 ? `${ranking.unusedCount} sem nenhuma empresa. Variações (por exemplo, os modos do atendente) ficam fora desta lista.` : "Variações (por exemplo, os modos do atendente) ficam fora desta lista."}
          items={ranking.bottom}
          total={data.totalOrgs}
          empty="Sem funcionalidades para comparar."
        />
      </div>

      {groups.map((g) => (
        <SectionCard key={g.group} title={g.label} icon={<ChartNoAxesColumn size={18} aria-hidden="true" />}>
          <ul className="divide-y divide-border-subtle">
            {g.features.map((f) => (
              <FeatureRow key={f.key} f={f} total={data.totalOrgs} />
            ))}
          </ul>
        </SectionCard>
      ))}
    </div>
  );
}

export function AdminUsagePage() {
  usePageTitle("Administração · Uso");
  const sort = useSearchParamState("ordem", SORT_PARAM);
  const data = useQuery(api.platformAdmin.featureUsage, {});
  const now = useRoundedNow(60_000);
  return <AdminUsageView data={data} now={now} sort={sort.value} onSortChange={(s) => sort.set(s, { history: "replace" })} />;
}
