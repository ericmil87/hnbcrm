import { useQuery } from "convex/react";
import { t } from "@lingui/core/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { usePermissions } from "@/hooks/usePermissions";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { formatCount } from "@/lib/format";
import { memberListPath } from "@/lib/teamLinks";
import type { ListBucket } from "@/lib/teamSnapshotView";
import { api } from "../../../../../convex/_generated/api";
import { phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { snapshotCut, statusOf, type MemberSnapshot } from "../data";
import { NoComparison, QueueRows, type QueueRow } from "../parts";
import { requestsRow } from "./NeedsYouCard";

export function MyAlsoPendingCard({ organizationId, memberId, labels }: CardProps) {
  const { now } = useCardData();
  // O único cartão do Painel que mostra a mediana da equipe: só ele a pede (ela relê os abertos da conta).
  const result = useCardQuery(api.team.getMemberSnapshot, memberId ? { organizationId, memberId, now, withMedian: true } : "skip");
  const { can } = usePermissions(organizationId);
  const requests = useQuery(api.handoffs.getPendingHandoffCount, can("inbox", "view_own") ? { organizationId } : "skip");
  return <MyAlsoPendingView status={statusOf(result)} data={result.data} requests={requests} labels={labels} onRetry={result.retry} />;
}

export interface MyAlsoPendingViewProps {
  status: CardStatus;
  data?: MemberSnapshot;
  /** Pedidos em Requer atenção que a pessoa pode ver; ausente = carregando ou sem permissão. */
  requests?: number;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function MyAlsoPendingView({ status, data, requests, labels, onRetry }: MyAlsoPendingViewProps) {
  const { title, definition } = cardCopy("my_also_pending", labels);
  const rows: QueueRow[] = [];
  if (data) {
    const { member, truncated, now } = data;
    // Só o valor do meio, e só com gente suficiente; ausente = servidor que ainda não a manda.
    const withMedian = (value: number | undefined, hint?: string) => {
      if (value === undefined) return hint;
      const team = formatCount(value);
      const text = t`mediana da equipe: ${team}`;
      return hint ? `${hint}, ${text}` : text;
    };
    const row = (bucket: ListBucket, count: number, capped: boolean, label: string, hint?: string): QueueRow => ({
      key: bucket,
      value: formatCappedCount(count, capped),
      zero: count === 0,
      label,
      hint,
      href: memberListPath(member.key, { bucket, now }),
    });
    if (requests !== undefined) rows.push(requestsRow(requests));
    if (member.waiting.olderThanWindow > 0) {
      rows.push(row("waiting_old", member.waiting.olderThanWindow, truncated.waitingOld, t`Esperando há mais de 2 dias`, t`fora da fila de cima`));
    }
    rows.push(row("tasks", member.overdueTasks, member.overdueTasksTruncated, t`Tarefas atrasadas`, withMedian(data.median?.overdueTasks)));
    rows.push(
      row(
        "stalled",
        member.stalled,
        truncated.leads,
        phraseByGender(labels.contact, { m: t`Parados na etapa`, f: t`Paradas na etapa` }),
        withMedian(data.median?.stalled, t`há mais de 7 dias`),
      ),
    );
    rows.push(row("no_contact", member.noContact, truncated.leads, t`Sem contato`, withMedian(data.median?.noContact, t`além do prazo de cada etapa`)));
  }
  const notice = data && snapshotCut(data.truncated, labels, ["leads", "waitingOld", "tasks", "contacts"]);
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={status === "ready" && rows.every((r) => r.zero) ? "empty" : status}
      emptyText={t`Nada pendente agora.`}
      truncated={notice !== undefined}
      truncatedText={notice}
      onRetry={onRetry}
    >
      <QueueRows rows={rows} />
      {data && !data.median && data.medianTruncated && <NoComparison />}
    </CardFrame>
  );
}
