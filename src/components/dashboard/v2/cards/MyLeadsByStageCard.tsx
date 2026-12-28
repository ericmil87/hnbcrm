import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { formatCount, formatMoneyShort } from "@/lib/format";
import { teamListPath } from "@/lib/teamLinks";
import { api } from "../../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { snapshotCut, statusOf, type MemberSnapshot } from "../data";

export function MyLeadsByStageCard({ organizationId, memberId, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.team.getMemberSnapshot, memberId ? { organizationId, memberId, now } : "skip");
  return <MyLeadsByStageView status={statusOf(result)} data={result.data} labels={labels} onRetry={result.retry} />;
}

export interface MyLeadsByStageViewProps {
  status: CardStatus;
  data?: MemberSnapshot;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function MyLeadsByStageView({ status, data, labels, onRetry }: MyLeadsByStageViewProps) {
  const { title, definition } = cardCopy("my_leads_by_stage", labels);
  const contacts = labels.contact.many;
  const member = data?.member;
  const counts = new Map(member?.byStage.map((s) => [s.stageId, s.count]));
  const max = Math.max(1, ...counts.values());
  const manyBoards = new Set(data?.stages.map((s) => s.boardId)).size > 1;
  const open = formatCappedCount(member?.open ?? 0, data?.truncated.leads ?? false);
  // Uma parcela por moeda, nunca a soma.
  const value = member?.openValue.map((v) => formatMoneyShort(v.total, v.currency)).join(" + ");
  const notice = data && snapshotCut(data.truncated, labels, ["leads", "contacts"]);
  return (
    <CardFrame
      title={title}
      definition={definition}
      subtitle={!member || member.open === 0 ? undefined : value ? t`${open} em atendimento, ${value} em aberto` : t`${open} em atendimento`}
      status={status === "ready" && member?.open === 0 ? "empty" : status}
      emptyText={t`Quando houver ${contacts} em atendimento com você, a divisão por etapa aparece aqui.`}
      truncated={notice !== undefined}
      truncatedText={notice}
      onRetry={onRetry}
    >
      {data && (
        <ul>
          {data.stages.map((stage) => {
            const count = counts.get(stage.stageId) ?? 0;
            return (
              <li key={stage.stageId}>
                <Link
                  to={teamListPath({ memberKey: data.member.key, bucket: "stage", stageId: stage.stageId, now: data.now })}
                  className="-mx-2 grid min-h-11 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem] items-center sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2.5rem] gap-3 rounded-field px-2 hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: stage.color }} aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm text-text-primary">{stage.name}</span>
                      {manyBoards && <span className="block truncate text-xs text-text-muted">{stage.boardName}</span>}
                    </span>
                  </span>
                  <span aria-hidden="true">
                    <span className="block h-2.5 min-w-[3px] rounded-r" style={{ width: `${(count / max) * 100}%`, background: stage.color }} />
                  </span>
                  <span className="text-right text-sm font-semibold text-text-primary tabular-nums">{formatCount(count)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </CardFrame>
  );
}
