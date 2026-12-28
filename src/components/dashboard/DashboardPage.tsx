import { lazy, Suspense } from "react";
import { useOutletContext } from "react-router";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { DashboardOverview } from "@/components/DashboardOverview";
import { Skeleton } from "@/components/ui/Skeleton";
import { useReportsAccess } from "@/hooks/useReportsAccess";

const DashboardV2 = lazy(() => import("./v2/DashboardV2").then((m) => ({ default: m.DashboardV2 })));

/**
 * `/app/painel`: o Painel em três camadas só com `reports.getAccess().enabled`. Desligado, carregando,
 * erro ou sem acesso (`none`, a IA) = o Painel de sempre, sem leitura nova.
 */
export function DashboardPage() {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const access = useReportsAccess(organizationId);
  if (!access?.enabled || access.access === "none") return <DashboardOverview />;
  return (
    <Suspense fallback={<Skeleton variant="card" className="h-48" />}>
      <DashboardV2 key={organizationId} organizationId={organizationId} memberId={access.memberId} canSeeTeam={access.canSeeTeam} reportsOn={access.reports === "on"} />
    </Suspense>
  );
}
