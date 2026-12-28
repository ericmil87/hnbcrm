import { useMemo } from "react";
import { useQueries, useQuery } from "convex/react";
import { useParams, useSearchParams } from "react-router";
import { t } from "@lingui/core/macro";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CardDataProvider, useCardData } from "@/components/cards/CardDataProvider";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { usePageTitle } from "@/hooks/usePageTitle";
import { downloadCsv, fileSlug, toCsv } from "@/lib/csv";
import { convexErrorOr } from "@/lib/errors";
import { formatCount } from "@/lib/format";
import {
  isDocumentId,
  isSpecialListKey,
  isWaitingBucket,
  leadHref,
  memberHref,
  parseBucket,
  SNAPSHOT_PARAM,
  taskHref,
  TEAM_NOW_PATH,
  type LeadItem,
  type ListBucket,
  type TaskItem,
} from "@/lib/teamSnapshotView";
import { bucketTitle, memberBucketTitle, specialKeyLabel } from "./copy";
import { leadListRows, taskListRows } from "./csvRows";
import { MemberListView, type ListRow } from "./MemberListView";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";
import { useCardPages } from "./useCardPages";
import { isRefusal, useBack, useInitialSnapshotNow, useSyncSnapshotParam } from "./useSnapshotNow";

/**
 * A lista por trás de um número: `/app/equipe/:memberKey/lista?balde=&etapa=&em=`. `memberKey` é uma
 * pessoa ou `none`, `shared`, `ai`, `all`. `em` é o `now` da foto de onde o número saiu.
 */
export function MemberListPage() {
  const { memberKey = "" } = useParams();
  const initialNow = useInitialSnapshotNow();
  return (
    <TeamReportRoute>
      {(context) =>
        isDocumentId(memberKey) || isSpecialListKey(memberKey) ? (
          <CardDataProvider key={memberKey} initialNow={initialNow}>
            <MemberList {...context} memberKey={memberKey} />
          </CardDataProvider>
        ) : (
          <NoAccess description={t`Este endereço não é de uma pessoa da equipe.`} />
        )
      }
    </TeamReportRoute>
  );
}

const leadItemId = (item: LeadItem) => item.conversationId ?? item.leadId;
const taskItemId = (item: TaskItem) => item.taskId;

function MemberList({ organizationId, access, memberKey }: TeamReportContext & { memberKey: string }) {
  useSyncSnapshotParam();
  const [params, setParams] = useSearchParams();
  const { labels } = useOrgLabels(organizationId);
  const { now, isRefreshing, refresh } = useCardData();

  const stageParam = params.get("etapa");
  const stageId = isDocumentId(stageParam) ? (stageParam as Id<"stages">) : undefined;
  const asked = parseBucket(params.get("balde"));
  const bucket: ListBucket = asked === "stage" && !stageId ? "open" : asked;

  const isTasks = bucket === "tasks";
  const leads = useCardPages<typeof api.team.getMemberLeads, LeadItem>(
    api.team.getMemberLeads,
    isTasks ? "skip" : { organizationId, memberKey, bucket, ...(bucket === "stage" ? { stageId } : {}), now },
    leadItemId
  );
  const tasks = useCardPages<typeof api.team.getMemberTasks, TaskItem>(
    api.team.getMemberTasks,
    isTasks ? { organizationId, memberKey, now } : "skip",
    taskItemId
  );
  const list = isTasks ? tasks : leads;

  // A lista não traz o nome da pessoa nem o das etapas: saem das leituras que o app já faz.
  const members = useQuery(api.teamMembers.getTeamMembers, { organizationId }) as { _id: string; name: string }[] | undefined;
  const stageNames = useStageNames(leads.items);
  const special = isSpecialListKey(memberKey);
  const person = special ? null : (members?.find((m) => m._id === memberKey)?.name ?? null);
  const stageName = stageId ? stageNames.get(stageId) : null;
  const refused = isRefusal(list.error);
  const title = person ? memberBucketTitle(bucket, labels, person, stageName) : bucketTitle(bucket, labels, stageName);
  // Recusa não diz de quem era a lista, nem na aba do navegador.
  usePageTitle(refused ? null : title);
  const back = useBack(
    !access.canSeeTeam ? memberHref(access.memberId, now) : special ? TEAM_NOW_PATH : memberHref(memberKey, now)
  );

  if (refused) return <NoAccess description={convexErrorOr(list.error, t`Você só pode ver a sua própria ficha.`)} />;

  const rows: ListRow[] = isTasks
    ? tasks.items.map((item) => ({
        id: item.taskId,
        href: taskHref(item.taskId),
        name: item.title,
        details: [item.contactName ?? item.leadTitle, special ? item.assigneeName : null],
        since: item.dueDate,
      }))
    : leads.items.map((item) => ({
        id: leadItemId(item),
        href: leadHref(item),
        name: item.contactName ?? item.title,
        details: [
          item.contactName && item.title !== item.contactName ? item.title : null,
          stageNames.get(item.stageId),
          special ? item.assigneeName : null,
        ],
        value: item.value > 0 ? { amount: item.value, currency: item.currency } : undefined,
        since: item.since,
      }));

  const truncated = isTasks ? tasks.first?.truncated === true : leads.first?.truncated === true;
  const total = list.first ? `${formatCount(list.first.total)}${isTasks && truncated ? "+" : ""}` : null;
  const download = () => {
    const day = new Date(now).toISOString().slice(0, 10);
    downloadCsv(`${fileSlug(title)}-${day}.csv`, toCsv(isTasks ? taskListRows(tasks.items) : leadListRows(leads.items, stageNames)));
  };

  return (
    <MemberListView
      title={title}
      total={total}
      subtitle={special ? specialKeyLabel(memberKey, labels) : undefined}
      bucket={bucket}
      stageName={stageName ?? null}
      labels={labels}
      now={now}
      rows={rows}
      status={list.status}
      notMeasured={isWaitingBucket(bucket) && leads.first?.waitingMeasured === false}
      truncated={truncated}
      hasMore={list.hasMore}
      morePhase={list.morePhase}
      isRefreshing={isRefreshing}
      onBucketChange={(next) =>
        setParams(new URLSearchParams({ balde: next, [SNAPSHOT_PARAM]: String(now) }), { replace: true, preventScrollReset: true })
      }
      onBack={back}
      onRefresh={refresh}
      onRetry={list.retry}
      onLoadMore={() => void list.loadMore()}
      onDownload={download}
    />
  );
}

function useStageNames(items: readonly LeadItem[]): ReadonlyMap<string, string> {
  const boardKey = [...new Set(items.map((i) => i.boardId))].sort().join(",");
  const requests = useMemo(
    () =>
      Object.fromEntries(
        (boardKey ? boardKey.split(",") : []).map((boardId) => [
          boardId,
          { query: api.boards.getStages, args: { boardId: boardId as Id<"boards"> } },
        ])
      ),
    [boardKey]
  );
  const results = useQueries(requests);
  const names = new Map<string, string>();
  // Funil que falhou (`Error`) só deixa a linha sem o nome da etapa.
  for (const stages of Object.values(results)) {
    if (Array.isArray(stages)) for (const s of stages as { _id: string; name: string }[]) names.set(s._id, s.name);
  }
  return names;
}
