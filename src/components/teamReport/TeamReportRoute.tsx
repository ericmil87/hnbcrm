import type { ReactNode } from "react";
import { Navigate, useOutletContext } from "react-router";
import { t } from "@lingui/core/macro";
import { Lock } from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useReportsAccess, type ReportsAccessResult } from "@/hooks/useReportsAccess";
import { TAB_ROUTES } from "@/lib/routes";

export interface TeamReportContext {
  organizationId: Id<"organizations">;
  access: ReportsAccessResult;
}

/** Porta das telas de equipe: com `REPORTS_V2` desligada para a conta, o endereço volta ao Painel. */
export function TeamReportRoute({ children }: { children: (context: TeamReportContext) => ReactNode }) {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const access = useReportsAccess(organizationId);
  return <TeamReportGate access={access}>{(ready) => children({ organizationId, access: ready })}</TeamReportGate>;
}

export function TeamReportGate({
  access,
  children,
}: {
  /** `null` = a consulta falhou (backend sem a função): vale como desligado. */
  access: ReportsAccessResult | null | undefined;
  children: (access: ReportsAccessResult) => ReactNode;
}) {
  if (access === undefined) {
    return (
      <div aria-busy="true" className="max-w-7xl space-y-4">
        <Skeleton className="h-7 w-48" />
        <Skeleton variant="card" className="h-80" />
      </div>
    );
  }
  if (!access?.enabled) return <Navigate to={TAB_ROUTES.dashboard} replace />;
  if (access.access === "none") return <NoAccess />;
  return <>{children(access)}</>;
}

/** Recusa do servidor. Não diz de quem é a ficha pedida. */
export function NoAccess({ description }: { description?: string }) {
  return (
    <EmptyState
      icon={Lock}
      headingLevel="h2"
      title={t`Sem acesso a esta tela`}
      description={description ?? t`Só a gestão vê os números de outras pessoas.`}
      action={{ label: t`Voltar ao Painel`, href: TAB_ROUTES.dashboard }}
    />
  );
}
