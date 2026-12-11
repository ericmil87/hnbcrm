import { useQuery } from "convex/react";
import { Circle, CircleCheck, Layers } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { SectionCard } from "@/components/ui/SectionCard";
import { useNow } from "@/hooks/useNow";
import { formatDateTime } from "@/lib/format";
import { buildOrgGroups, type OrgFeatureRow } from "@/lib/adminUsage";
import { cn } from "@/lib/utils";
import { AdminLoading, ADMIN_TIME_ZONE } from "./adminUi";

export interface OrgFeatureUsageData {
  computedAt: number | null;
  features: ReadonlyArray<OrgFeatureRow>;
}

interface OrgFeatureUsageViewProps {
  /** `undefined` while loading. */
  data: OrgFeatureUsageData | undefined;
  now: number;
}

export function OrgFeatureUsageView({ data, now }: OrgFeatureUsageViewProps) {
  const groups = data ? buildOrgGroups(data.features, now, ADMIN_TIME_ZONE) : [];
  const measured = data && data.computedAt !== null && groups.length > 0;
  return (
    <SectionCard
      title="Uso por funcionalidade"
      description={measured ? `Medido em ${formatDateTime(data.computedAt as number, { timeZone: ADMIN_TIME_ZONE })}` : undefined}
      icon={<Layers size={18} aria-hidden="true" />}
    >
      {data === undefined ? (
        <AdminLoading />
      ) : !measured ? (
        <p className="text-sm text-text-secondary">Ainda não medido. O uso é calculado uma vez por dia, de madrugada.</p>
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <div key={g.group}>
              <h3 className="mb-1 flex items-baseline justify-between gap-2 text-sm font-semibold text-text-primary">
                {g.label}
                <span className="text-caption font-normal tabular-nums text-text-muted">
                  {g.inUseCount} de {g.features.length} em uso
                </span>
              </h3>
              <ul className="divide-y divide-border-subtle">
                {g.features.map((f) => {
                  const Icon = f.inUse ? CircleCheck : Circle;
                  const detail = [f.volumeText, f.lastUsed].filter(Boolean).join(" · ");
                  return (
                    <li key={f.key} className="flex min-h-11 items-center gap-3 py-2">
                      <Icon size={18} aria-hidden="true" className={cn("shrink-0", f.inUse ? "text-semantic-success" : "text-text-muted")} />
                      <span className="sr-only">{f.inUse ? "Em uso: " : "Sem uso: "}</span>
                      <span className={cn("min-w-0 flex-1 text-sm", f.inUse ? "text-text-primary" : "text-text-muted")}>{f.label}</span>
                      {detail && <span className="max-w-[55%] text-right text-caption tabular-nums text-text-secondary">{detail}</span>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function OrgFeatureUsageQuery({ organizationId }: { organizationId: Id<"organizations"> }) {
  const data = useQuery(api.platformAdmin.orgFeatureUsage, { organizationId });
  const now = useNow();
  return <OrgFeatureUsageView data={data} now={now} />;
}

/** Org detail card: own query and own boundary, a failure hides only this card. */
export function OrgFeatureUsageCard({ organizationId }: { organizationId: Id<"organizations"> }) {
  return (
    <ErrorBoundary fallback={<></>} resetKey={organizationId}>
      <OrgFeatureUsageQuery organizationId={organizationId} />
    </ErrorBoundary>
  );
}
