import { Component, lazy, Suspense, type ReactNode } from "react";
import { useOutletContext } from "react-router";
import { t } from "@lingui/core/macro";
import { BarChart3, ShieldAlert } from "lucide-react";
import { CentralPage } from "@/components/central/CentralPage";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useHotelReports } from "@/hooks/useHospitalityInbox";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePermissions } from "@/hooks/usePermissions";
import { useReportsAccess, type ReportsAccessResult } from "@/hooks/useReportsAccess";
import { BILLING_PANEL_PATH } from "@/lib/billingBanner";
import { seesWholeOrgRole } from "@/lib/memberScopeUi";
import { isPermissionError, reportsScreen, type ReportsScreen } from "@/lib/reportsScreen";
import { TAB_ROUTES } from "@/lib/routes";
import { VOCAB } from "@/lib/vocab";
import { PLANS } from "../../../convex/lib/plans";

const ReportsPage = lazy(() => import("./ReportsPage").then((m) => ({ default: m.ReportsPage })));

/**
 * `/app/central`: o ponto único que escolhe entre a tela de antes (Central) e a nova. Carregando, erro e
 * `REPORTS_V2` desligado ficam na de antes, sem nenhuma leitura nova (módulos e lista de contas o app já assina). A de
 * antes é de hotelaria: conta que não é (`hotelReports: false`) vê um aviso neutro no lugar dela.
 */
export function ReportsEntry() {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const access = useReportsAccess(organizationId);
  const { modules } = useOrgModules(organizationId);
  const screen = reportsScreen(access, useHotelReports(organizationId, modules.central));
  if (screen === "loading") return <Skeleton variant="card" className="h-96" />;
  if (screen === "not_yet") return <ReportsGate screen="not_yet" />;
  if (screen === "current" || !access) return <CentralPage />;
  return <EnabledReports key={organizationId} access={access} screen={screen} />;
}

/** Interruptor ligado. Permissão e módulos já são assinados pelo app inteiro: aqui não há leitura nova. */
function EnabledReports({ access, screen }: { access: ReportsAccessResult; screen: Exclude<ReportsScreen, "current" | "not_yet" | "loading"> }) {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { can, role, isLoading } = usePermissions(organizationId);
  const { modules, isLoading: modulesLoading } = useOrgModules(organizationId);
  const loading = <Skeleton variant="card" className="h-96" />;
  if (isLoading || modulesLoading) return loading;
  // `getAccess` responde "a própria ficha" também a quem não pode ver relatórios.
  if (!can("reports", "view")) return <ReportsGate screen="forbidden" />;
  if (screen !== "new") return <ReportsGate screen={screen} upgradeTo={access.upgradeTo} />;
  // Com a carteira restrita, toda consulta de conta inteira responde vazio.
  if (modules.memberScope && !seesWholeOrgRole(role)) return <ReportsGate screen="restricted" />;
  return (
    <ReportsBoundary>
      <Suspense fallback={loading}>
        <ReportsPage access={access} />
      </Suspense>
    </ReportsBoundary>
  );
}

/** Consulta da página que falhou: sem permissão tem a tela própria; o resto, uma frase nossa, nunca a do servidor. */
class ReportsBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    console.error("ReportsBoundary caught:", error);
  }

  render() {
    if (this.state.error === null) return this.props.children;
    if (isPermissionError(this.state.error)) return <ReportsGate screen="forbidden" />;
    return <ReportsGate screen="failed" onRetry={() => this.setState({ error: null })} />;
  }
}

/** As telas de quem ainda não tem Relatórios. O plano e quem pode ligar vêm prontos do servidor. */
export function ReportsGate({
  screen,
  upgradeTo,
  onRetry,
}: {
  screen: Exclude<ReportsScreen, "current" | "new" | "loading"> | "restricted" | "failed";
  upgradeTo?: ReportsAccessResult["upgradeTo"];
  /** Só em `failed`. */
  onRetry?: () => void;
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
    case "restricted":
      return (
        <EmptyState
          headingLevel="h2"
          icon={BarChart3}
          title={t`Relatórios mostram a conta toda`}
          description={t`Com a carteira restrita, você vê os seus números no Painel.`}
          action={{ label: t`Abrir o Painel`, href: TAB_ROUTES.dashboard }}
        />
      );
    case "failed":
      return (
        <EmptyState
          headingLevel="h2"
          icon={BarChart3}
          title={t`Não foi possível abrir os relatórios`}
          description={t`Tente de novo. Se continuar assim, atualize a página.`}
          action={{ label: t`Tentar de novo`, onClick: onRetry }}
        />
      );
    case "not_yet":
      return (
        <EmptyState
          headingLevel="h2"
          icon={BarChart3}
          title={t`Os relatórios ainda não estão disponíveis nesta conta.`}
          action={{ label: t`Abrir o Painel`, href: TAB_ROUTES.dashboard }}
        />
      );
    case "unavailable":
      return (
        <EmptyState headingLevel="h2" icon={BarChart3} title={t`Relatórios desligados`} description={t`Um administrador da conta pode ligar os relatórios.`} />
      );
  }
}
