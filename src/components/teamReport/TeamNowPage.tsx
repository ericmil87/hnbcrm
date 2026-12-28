import { useState } from "react";
import { useSearchParams } from "react-router";
import { t } from "@lingui/core/macro";
import { Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { CardDataProvider, useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardGrid } from "@/components/cards/CardGrid";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { TEAM_VIEW_PARAM } from "@/lib/teamSnapshotView";
import { VOCAB } from "@/lib/vocab";
import { PeriodPicker } from "./PeriodPicker";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";
import { TeamPeriodView } from "./TeamPeriodView";
import { usePeriodChoice } from "./usePeriodChoice";
import { isRefusal } from "./useSnapshotNow";

/**
 * Endereço provisório (`/app/equipe/agora`): o cartão "Equipe agora" e, em `?visao=periodo`, a tabela da equipe
 * no período, enquanto o Painel novo não os monta. Sem item de menu.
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
    <div className="space-y-4">
      <PageHeader title={VOCAB.team.title} />
      <Tabs
        ariaLabel={t`Equipe`}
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
  const { labels } = useOrgLabels(organizationId);
  const { now } = useCardData();
  // A mesma leitura do cartão (uma só): aqui só diz se há equipe para mostrar.
  const { data } = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  const [period] = useState(() => {
    const today = new Date(now).toISOString().slice(0, 10);
    return { from: today, to: today };
  });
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
        status={status === "error" && isRefusal(error) ? "forbidden" : status}
        isRefreshing={isRefreshing}
        onRefresh={refresh}
        onRetry={retry}
      />
    </div>
  );
}
