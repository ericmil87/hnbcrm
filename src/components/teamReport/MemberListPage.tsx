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
import { formatCount, formatDate } from "@/lib/format";
import {
  choiceParams,
  isPeriodListKey,
  parsePeriodBucket,
  parseRange,
  PERIOD_BUCKETS,
  RANGE_PARAMS,
  rangeText,
  type PeriodLeadItem,
  type PeriodListKey,
} from "@/lib/teamPeriodView";
import {
  isDocumentId,
  isSpecialListKey,
  isWaitingBucket,
  leadHref,
  LIST_BUCKETS,
  parseBucket,
  SNAPSHOT_PARAM,
  taskHref,
  TEAM_NOW_PATH,
  TEAM_VIEW_PARAM,
  type LeadItem,
  type ListBucket,
  type SpecialListKey,
  type TaskItem,
} from "@/lib/teamSnapshotView";
import { memberSheetPath } from "@/lib/teamLinks";
import { bucketDefinition, bucketTitle, memberBucketTitle, snapshotSinceText, specialKeyLabel } from "./copy";
import { leadListRows, taskListRows } from "./csvRows";
import { periodBucketDefinition, periodBucketTitle, periodKeyLabel } from "./periodCopy";
import { MemberListView, type ListRow } from "./MemberListView";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";
import { useCardPages } from "./useCardPages";
import { isRefusal, useBack, useInitialSnapshotNow, useSyncSnapshotParam } from "./useSnapshotNow";

/**
 * A lista por trás de um número: `/app/equipe/:memberKey/lista?balde=&etapa=&em=`. `memberKey` é uma
 * pessoa ou `none`, `shared`, `ai`, `all`. Com `de` e `ate`, os baldes são os do período (`getPeriodLeads`), e
 * `device` vale no lugar de `ai`. `em` é o `now` da foto de onde o número saiu.
 */
export function MemberListPage() {
  const { memberKey = "" } = useParams();
  const [params] = useSearchParams();
  const initialNow = useInitialSnapshotNow();
  const isListKey = parseRange(params) ? isPeriodListKey : isSpecialListKey;
  return (
    <TeamReportRoute>
      {(context) =>
        isDocumentId(memberKey) || isListKey(memberKey) ? (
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
/** A mesma pessoa pode receber o mesmo lead duas vezes: são duas linhas, como no número. */
const periodItemId = (item: PeriodLeadItem) => `${item.leadId}:${item.since}`;
const taskItemId = (item: TaskItem) => item.taskId;

function MemberList({ organizationId, access, memberKey }: TeamReportContext & { memberKey: string }) {
  useSyncSnapshotParam();
  const [params, setParams] = useSearchParams();
  const { labels, timeZone } = useOrgLabels(organizationId);
  const { now, isRefreshing, refresh } = useCardData();

  const range = parseRange(params);
  const from = params.get(RANGE_PARAMS.source) === "equipe" && access.canSeeTeam ? "team" : "member";
  const periodBucket = parsePeriodBucket(params.get("balde"));

  const stageParam = params.get("etapa");
  const stageId = isDocumentId(stageParam) ? (stageParam as Id<"stages">) : undefined;
  const asked = parseBucket(params.get("balde"));
  const bucket: ListBucket = asked === "stage" && !stageId ? "open" : asked;

  const isTasks = !range && bucket === "tasks";
  const leads = useCardPages<typeof api.team.getMemberLeads, LeadItem>(
    api.team.getMemberLeads,
    isTasks || range || bucket === "tasks" ? "skip" : { organizationId, memberKey, bucket, ...(bucket === "stage" ? { stageId } : {}), now },
    leadItemId
  );
  const tasks = useCardPages<typeof api.team.getMemberTasks, TaskItem>(
    api.team.getMemberTasks,
    isTasks ? { organizationId, memberKey, now } : "skip",
    taskItemId
  );
  const closed = useCardPages<typeof api.team.getPeriodLeads, PeriodLeadItem>(
    api.team.getPeriodLeads,
    range ? { organizationId, ...range, memberKey, bucket: periodBucket, from, now } : "skip",
    periodItemId
  );
  const list = range ? closed : isTasks ? tasks : leads;

  // A lista não traz o nome da pessoa nem o das etapas: saem das leituras que o app já faz.
  const members = useQuery(api.teamMembers.getTeamMembers, { organizationId }) as { _id: string; name: string }[] | undefined;
  const stageNames = useStageNames(range ? closed.items : leads.items);
  const special = !isDocumentId(memberKey);
  const person = special ? null : (members?.find((m) => m._id === memberKey)?.name ?? null);
  const stageName = stageId ? stageNames.get(stageId) : null;
  const refused = isRefusal(list.error);
  const periodTitle = periodBucketTitle(periodBucket, labels);
  const title = range
    ? person
      ? t`${periodTitle}, com ${person}`
      : periodTitle
    : person
      ? memberBucketTitle(bucket, labels, person, stageName)
      : bucketTitle(bucket, labels, stageName);
  // Recusa não diz de quem era a lista, nem na aba do navegador.
  usePageTitle(refused ? null : title);
  const period = range ? { preset: "custom" as const, ...range } : undefined;
  const back = useBack(
    !access.canSeeTeam
      ? memberSheetPath(access.memberId, { now, period })
      : special || from === "team"
        ? range
          ? `${TEAM_NOW_PATH}?${new URLSearchParams({ [TEAM_VIEW_PARAM]: "periodo", ...(period && choiceParams(period)) }).toString()}`
          : TEAM_NOW_PATH
        : memberSheetPath(memberKey, { now, period })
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
    : (range ? closed.items.map((item) => ({ ...item, conversationId: null })) : leads.items).map((item) => ({
        id: range ? periodItemId(item as PeriodLeadItem) : leadItemId(item),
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

  const truncated = range ? closed.first?.truncated === true : isTasks ? tasks.first?.truncated === true : leads.first?.truncated === true;
  const total = list.first ? `${formatCount(list.first.total)}${isTasks && truncated ? "+" : ""}` : null;
  const download = () => {
    const day = new Date(now).toISOString().slice(0, 10);
    downloadCsv(`${fileSlug(title)}-${day}.csv`, toCsv(isTasks ? taskListRows(tasks.items) : leadListRows(range ? closed.items : leads.items, stageNames)));
  };

  return (
    <MemberListView
      title={title}
      total={total}
      subtitle={
        [
          special &&
            (range ? periodKeyLabel(memberKey as PeriodListKey, labels) : specialKeyLabel(memberKey as SpecialListKey, labels)),
          range && rangeText(range),
        ]
          .filter(Boolean)
          .join(" · ") || undefined
      }
      bucket={range ? periodBucket : bucket}
      definition={range ? periodBucketDefinition(periodBucket) : bucketDefinition(bucket)}
      options={
        range
          ? PERIOD_BUCKETS.map((b) => ({ value: b, label: periodBucketTitle(b, labels) }))
          : // A etapa só entra na escolha quando a lista já é a de uma etapa.
            LIST_BUCKETS.filter((b) => b !== "stage" || bucket === "stage").map((b) => ({
              value: b,
              label: bucketTitle(b, labels, stageName),
            }))
      }
      sinceText={(since) => (range ? formatDate(since, { timeZone }) : snapshotSinceText(bucket, since, now))}
      waiting={!range && isWaitingBucket(bucket)}
      hidden={list.hidden}
      canSeeTeam={access.canSeeTeam}
      now={now}
      rows={rows}
      status={list.status}
      notMeasured={!range && isWaitingBucket(bucket) && leads.first?.waitingMeasured === false}
      truncated={truncated}
      hasMore={list.hasMore}
      morePhase={list.morePhase}
      isRefreshing={isRefreshing}
      onBucketChange={(next) =>
        setParams(
          (prev) => {
            const out = new URLSearchParams(prev);
            out.set("balde", next);
            out.delete("etapa");
            out.set(SNAPSHOT_PARAM, String(now));
            return out;
          },
          { replace: true, preventScrollReset: true }
        )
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
