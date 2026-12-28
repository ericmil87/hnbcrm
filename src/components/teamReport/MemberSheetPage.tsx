import { useLocation, useParams } from "react-router";
import { t } from "@lingui/core/macro";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CardDataProvider, useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { usePageTitle } from "@/hooks/usePageTitle";
import { usePermissions } from "@/hooks/usePermissions";
import { downloadCsv, fileSlug, toCsv } from "@/lib/csv";
import { convexErrorOr } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";
import { isDocumentId, medianFromState, TEAM_NOW_PATH } from "@/lib/teamSnapshotView";
import { rowName } from "./copy";
import { memberSheetRows } from "./csvRows";
import { MemberSheetView } from "./MemberSheetView";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";
import { isRefusal, useBack, useInitialSnapshotNow, useSyncSnapshotParam } from "./useSnapshotNow";

/** Ficha da pessoa: `/app/equipe/:memberId?em=<instante da foto>`. */
export function MemberSheetPage() {
  const { memberId } = useParams();
  const initialNow = useInitialSnapshotNow();
  return (
    <TeamReportRoute>
      {(context) =>
        isDocumentId(memberId) ? (
          <CardDataProvider key={memberId} initialNow={initialNow}>
            <MemberSheet {...context} memberId={memberId as Id<"teamMembers">} />
          </CardDataProvider>
        ) : (
          <NoAccess description={t`Este endereço não é de uma pessoa da equipe.`} />
        )
      }
    </TeamReportRoute>
  );
}

function MemberSheet({ organizationId, access, memberId }: TeamReportContext & { memberId: Id<"teamMembers"> }) {
  useSyncSnapshotParam();
  const location = useLocation();
  const { labels, orgName } = useOrgLabels(organizationId);
  const { can } = usePermissions(organizationId);
  const { now, isRefreshing, refresh } = useCardData();
  const { data, status, error, retry } = useCardQuery(api.team.getMemberSnapshot, { organizationId, memberId, now });

  // A mediana da equipe só existe na foto da equipe: vem no link do cartão ou, sem ele, é lida para a gestão.
  const isPerson = data?.member.kind === "person";
  const carried = medianFromState(location.state, now);
  const team = useCardQuery(
    api.team.getTeamSnapshot,
    access.canSeeTeam && isPerson && carried === undefined ? { organizationId, now } : "skip"
  );
  const median = access.canSeeTeam && isPerson ? (carried ?? team.data?.median ?? null) : null;

  const hasWaiting = data !== undefined && data.waitingMeasured && data.member.waiting.count > 0;
  const waiting = useCardQuery(
    api.team.getMemberLeads,
    hasWaiting ? { organizationId, memberKey: memberId, bucket: "waiting", now } : "skip"
  );
  const waitingItems = waiting.data?.items ?? [];

  const name = data ? rowName(data.member, labels) : null;
  usePageTitle(name);
  const back = useBack(access.canSeeTeam ? TEAM_NOW_PATH : TAB_ROUTES.dashboard);

  if (isRefusal(error)) return <NoAccess description={convexErrorOr(error, t`Você só pode ver a sua própria ficha.`)} />;

  const download = () => {
    if (!data || name === null) return;
    const day = new Date(data.now).toISOString().slice(0, 10);
    const rows = memberSheetRows({ snapshot: data, median, waiting: waitingItems, name, orgName, labels });
    downloadCsv(`${fileSlug(`${orgName} ${name}`)}-${day}.csv`, toCsv(rows));
  };

  return (
    <MemberSheetView
      snapshot={data}
      status={status}
      median={median}
      waitingItems={waitingItems}
      labels={labels}
      orgName={orgName}
      isRefreshing={isRefreshing}
      onBack={back}
      onRefresh={refresh}
      onRetry={retry}
      onDownload={download}
      onPrint={() => window.print()}
      permissionsHref={can("team", "manage") ? `${TAB_ROUTES.team}?member=${memberId}` : undefined}
      redistributeHref={access.canSeeTeam ? `${TAB_ROUTES.board}?owner=${memberId}` : undefined}
    />
  );
}
