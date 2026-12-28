import { lazy, Suspense } from "react";
import { useOutletContext } from "react-router";
import { t } from "@lingui/core/macro";
import { BarChart3, ShieldAlert } from "lucide-react";
import { CentralPage } from "@/components/central/CentralPage";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useReportsAccess, type ReportsAccessResult } from "@/hooks/useReportsAccess";
import { BILLING_PANEL_PATH } from "@/lib/billingBanner";
import { reportsScreen } from "@/lib/reportsScreen";
import { TAB_ROUTES } from "@/lib/routes";
import { VOCAB } from "@/lib/vocab";
import { PLANS } from "../../../convex/lib/plans";

const ReportsPage = lazy(() => import("./ReportsPage").then((m) => ({ default: m.ReportsPage })));

/**
 * `/app/central`: o ponto único que escolhe entre a tela de antes (Central) e a nova. Carregando, erro e
 * `REPORTS_V2` desligado ficam na de antes, sem nenhuma leitura além da do acesso.
 */
export function ReportsEntry() {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const access = useReportsAccess(organizationId);
  const screen = reportsScreen(access);
  if (screen === "current" || !access) return <CentralPage />;
  if (screen === "new") {
    return (
      <Suspense fallback={<Skeleton variant="card" className="h-96" />}>
        <ReportsPage key={organizationId} access={access} />
      </Suspense>
    );
  }
  return <ReportsGate screen={screen} upgradeTo={access.upgradeTo} />;
}

/** As telas de quem ainda não tem Relatórios. O plano e quem pode ligar vêm prontos do servidor. */
export function ReportsGate({
  screen,
  upgradeTo,
}: {
  screen: "invite" | "plan" | "forbidden" | "unavailable";
  upgradeTo?: ReportsAccessResult["upgradeTo"];
}) {
  usePageTitle(VOCAB.reports.title);
  const plan = upgradeTo && upgradeTo in PLANS ? PLANS[upgradeTo as keyof typeof PLANS].label : null;
  switch (screen) {
    case "invite":
      return (
        <EmptyState
          headingLevel="h2"
          icon={BarChart3}
          title={t`Ligue os Relatórios`}
          description={t`Veja quantas pessoas entraram, quantas fecharam, de onde vieram e quanto tempo a equipe leva para responder. É só ligar em Configurações.`}
          action={{ label: t`Abrir configurações`, href: `${TAB_ROUTES.settings}?secao=central` }}
        />
      );
    case "plan":
      return (
        <EmptyState
          headingLevel="h2"
          icon={BarChart3}
          title={t`Relatórios não faz parte do seu plano`}
          description={plan ? t`Relatórios está no plano ${plan}. Veja o que muda antes de decidir.` : t`Veja os planos que incluem Relatórios.`}
          action={{ label: t`Ver planos`, href: BILLING_PANEL_PATH }}
        />
      );
    case "forbidden":
      return (
        <EmptyState headingLevel="h2" icon={ShieldAlert} title={t`Você não tem permissão para ver relatórios.`} description={t`Peça a um administrador da conta.`} />
      );
    case "unavailable":
      return (
        <EmptyState headingLevel="h2" icon={BarChart3} title={t`Relatórios desligados`} description={t`Um administrador da conta pode ligar os relatórios.`} />
      );
  }
}
