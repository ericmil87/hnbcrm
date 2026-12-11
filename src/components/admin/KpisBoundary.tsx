import { useEffect } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import type { AdminKpis } from "@/lib/adminKpis";

interface KpisFeedProps {
  /** Period in days (7..120). */
  days: number;
  /** Already day-stable (`kpiQueryNow`). */
  now: number;
  /** A defined result, or `null` when the query failed (e.g. front published before the backend). */
  onKpis: (kpis: AdminKpis | null) => void;
}

function KpisQuery({ days, now, onKpis }: KpisFeedProps) {
  const kpis = useQuery(api.platformAdmin.kpis, { now, days });
  // Only defined results are reported: while new args load the previous value stays on screen.
  useEffect(() => {
    if (kpis !== undefined) onKpis(kpis as AdminKpis);
  }, [kpis, onKpis]);
  return null;
}

function KpisFailed({ onKpis }: Pick<KpisFeedProps, "onKpis">) {
  useEffect(() => onKpis(null), [onKpis]);
  return null;
}

/**
 * Headless feed of `platformAdmin.kpis`. The query lives under its own boundary, so a failure (the KPIs are an extra
 * on the overview and the payments strip) leaves those screens working without them, like `SupportNavBadge`.
 */
export function KpisBoundary(props: KpisFeedProps) {
  return (
    <ErrorBoundary resetKey={`${props.days}:${props.now}`} fallback={<KpisFailed onKpis={props.onKpis} />}>
      <KpisQuery {...props} />
    </ErrorBoundary>
  );
}
