import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { t } from "@lingui/core/macro";
import { Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { CardDataProvider, useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardGrid } from "@/components/cards/CardGrid";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { zonedToday } from "@/lib/agendaZone";
import { convexErrorOr } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";
import { TEAM_VIEW_PARAM } from "@/lib/teamSnapshotView";
import { PeriodPicker } from "./PeriodPicker";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";
import { TeamPeriodView } from "./TeamPeriodView";
import { usePeriodChoice } from "./usePeriodChoice";
import { isForbidden, isRefusal } from "./useSnapshotNow";

/**
 * Os números da equipe (`/app/equipe/agora`): o cartão "Equipe agora", o mesmo do Painel, e, em `?visao=periodo`, a
 * tabela da equipe no período, que só existe aqui. Sem item de menu: entra-se pela tela Equipe (`TeamNumbersLink`).
 */
export function TeamNowPage() {
  return (
    <TeamReportRoute>
      {(context) =>
        context.access.canSeeTeam ? (
          <CardDataProvider>
            <TeamContent {...context} />
          </CardDataProvider>
        ) : (
          <NoAccess />
        )
      }
    </TeamReportRoute>
  );
}

function TeamContent(context: TeamReportContext) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const view = params.get(TEAM_VIEW_PARAM) === "periodo" ? "periodo" : "agora";
  const change = (id: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id === "agora") next.delete(TEAM_VIEW_PARAM);
        else next.set(TEAM_VIEW_PARAM, id);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  return (
    <div className="max-w-7xl space-y-4">
      {/* Título próprio: "Equipe" é a tela de cadastro, de onde se chega aqui. */}
      <PageHeader title={t`Números da equipe`} back={{ onClick: () => navigate(TAB_ROUTES.team) }} />
      <Tabs
        ariaLabel={t`Números da equipe`}
        idPrefix="equipe"
        value={view}
        onValueChange={change}
        items={[
          { id: "agora", label: t`Agora` },
          { id: "periodo", label: t`No período` },
        ]}
      />
      <TabPanel id={view} idPrefix="equipe">
        {view === "agora" ? <TeamNowTab {...context} /> : <TeamPeriodTab {...context} />}
      </TabPanel>
    </div>
  );
}

function TeamNowTab({ organizationId, access }: TeamReportContext) {
  const { labels, timeZone } = useOrgLabels(organizationId);
  const { now } = useCardData();
  // A mesma leitura do cartão (uma só): aqui só diz se há equipe para mostrar.
  const { data } = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  const today = zonedToday(now, timeZone);
  const period = useMemo(() => ({ from: today, to: today }), [today]);
  const [filters] = useState(() => ({}));
  if (data && data.activePeople < 2) {
    return (
      <EmptyState
        icon={Users}
        title={t`Ainda não há equipe para comparar`}
        description={t`Esta tela aparece quando a conta tem 2 ou mais pessoas ativas.`}
      />
    );
  }
  return (
    <CardGrid
      organizationId={organizationId}
      canSeeTeam={access.canSeeTeam}
      labels={labels}
      period={period}
      filters={filters}
      items={[{ widgetId: "team_now", size: "G" }]}
    />
  );
}

function TeamPeriodTab({ organizationId }: TeamReportContext) {
  const { labels, timeZone, isReady } = useOrgLabels(organizationId);
  const { now, isRefreshing, refresh } = useCardData();
  // As janelas livres são regra da ficha; a tabela da equipe aceita qualquer período.
  const period = usePeriodChoice({ now, timeZone, freeOnly: false });
  const { data, status, error, retry } = useCardQuery(
    api.team.getTeamPeriod,
    isReady ? { organizationId, ...period.range, now } : "skip"
  );
  return (
    <div className="space-y-4">
      <PeriodPicker {...period} />
      <TeamPeriodView
        choice={period.choice}
        labels={labels}
        result={data}
        status={isForbidden(error) ? "forbidden" : status}
        refusal={isRefusal(error) ? convexErrorOr(error, t`Não foi possível carregar os números do período.`) : null}
        isRefreshing={isRefreshing}
        onRefresh={refresh}
        onRetry={retry}
      />
    </div>
  );
}
