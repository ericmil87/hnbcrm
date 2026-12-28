import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { CardDataProvider, useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardGrid } from "@/components/cards/CardGrid";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { VOCAB } from "@/lib/vocab";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";

/**
 * Endereço provisório (`/app/equipe/agora`) do cartão "Equipe agora", para vê-lo sozinho enquanto o
 * Painel novo não o monta. Sem item de menu.
 */
export function TeamNowPage() {
  return (
    <TeamReportRoute>
      {(context) =>
        context.access.canSeeTeam ? (
          <CardDataProvider>
            <TeamNowContent {...context} />
          </CardDataProvider>
        ) : (
          <NoAccess />
        )
      }
    </TeamReportRoute>
  );
}

function TeamNowContent({ organizationId, access }: TeamReportContext) {
  const { labels } = useOrgLabels(organizationId);
  const { now } = useCardData();
  // A mesma leitura do cartão (uma só): aqui só diz se há equipe para mostrar.
  const { data } = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  const [period] = useState(() => {
    const today = new Date(now).toISOString().slice(0, 10);
    return { from: today, to: today };
  });
  const [filters] = useState(() => ({}));
  return (
    <div className="space-y-4">
      <PageHeader title={VOCAB.team.title} />
      {data && data.activePeople < 2 ? (
        <EmptyState
          icon={Users}
          title={t`Ainda não há equipe para comparar`}
          description={t`Esta tela aparece quando a conta tem 2 ou mais pessoas ativas.`}
        />
      ) : (
        <CardGrid
          organizationId={organizationId}
          canSeeTeam={access.canSeeTeam}
          labels={labels}
          period={period}
          filters={filters}
          items={[{ widgetId: "team_now", size: "G" }]}
        />
      )}
    </div>
  );
}
