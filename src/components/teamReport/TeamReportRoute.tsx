import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Navigate, useOutletContext } from "react-router";
import { t } from "@lingui/core/macro";
import { Lock } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { EmptyState } from "@/components/ui/EmptyState";
import { Spinner } from "@/components/ui/Spinner";
import { TAB_ROUTES } from "@/lib/routes";

export type ReportsAccess = FunctionReturnType<typeof api.reports.getAccess>;

export interface TeamReportContext {
  organizationId: Id<"organizations">;
  access: ReportsAccess;
}

/** Porta das telas de equipe: com `REPORTS_V2` desligada para a conta, o endereço volta ao Painel. */
export function TeamReportRoute({ children }: { children: (context: TeamReportContext) => ReactNode }) {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const access = useQuery(api.reports.getAccess, { organizationId });
  return <TeamReportGate access={access}>{(ready) => children({ organizationId, access: ready })}</TeamReportGate>;
}

export function TeamReportGate({
  access,
  children,
}: {
  access: ReportsAccess | undefined;
  children: (access: ReportsAccess) => ReactNode;
}) {
  if (access === undefined) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }
  if (!access.enabled) return <Navigate to={TAB_ROUTES.dashboard} replace />;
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
