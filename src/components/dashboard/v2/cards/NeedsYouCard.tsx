import { useQuery } from "convex/react";
import { t } from "@lingui/core/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { usePermissions } from "@/hooks/usePermissions";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { formatCount, EMPTY } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";
import { notMeasured } from "@/lib/notMeasured";
import { memberListPath } from "@/lib/teamLinks";
import type { ListBucket } from "@/lib/teamSnapshotView";
import { api } from "../../../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { formatWait, longestIsOverall, snapshotCut, statusOf, type TeamSnapshot } from "../data";
import { QueueRows, type QueueRow } from "../parts";

export function NeedsYouCard({ organizationId, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  const { can } = usePermissions(organizationId);
  // A mesma assinatura do contador do menu.
  const requests = useQuery(api.handoffs.getPendingHandoffCount, can("inbox", "view_own") ? { organizationId } : "skip");
  return <NeedsYouView status={statusOf(result)} data={result.data} requests={requests} labels={labels} onRetry={result.retry} />;
}

export interface NeedsYouViewProps {
  status: CardStatus;
  data?: TeamSnapshot;
  /** Pedidos em Requer atenção; ausente = carregando ou sem permissão. */
  requests?: number;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function requestsRow(requests: number): QueueRow {
  return {
    key: "requests",
    value: formatCount(requests),
    zero: requests === 0,
    label: t`Pedidos de ajuda`,
    hint: t`em Requer atenção`,
    href: TAB_ROUTES.handoffs,
  };
}

export function needsYouRows(data: TeamSnapshot, requests: number | undefined, labels: ResolvedLabels): QueueRow[] {
  const { needsYou, totals, truncated, now, waitingMeasured } = data;
  const { waiting } = totals;
  const contacts = labels.contact.many;
  const member = labels.member.one;
  const rows: QueueRow[] = [];
  const list = (memberKey: string, bucket: ListBucket) => memberListPath(memberKey, { bucket, now });
  const longest = (row: TeamSnapshot["totals"]["waiting"] | undefined) => {
    if (!row || row.longestSince === null || !waitingMeasured) return undefined;
    const wait = formatWait(now - row.longestSince);
    if (!longestIsOverall(row, truncated)) return t`nas últimas 48 h, a espera mais longa é de ${wait}`;
    return t`a espera mais longa é de ${wait}`;
  };
  const team = data.activePeople >= 2;

  if (team) {
    rows.push({
      key: "unassigned",
      value: formatCappedCount(needsYou.unassigned, truncated.leads),
      zero: needsYou.unassigned === 0,
      label: capitalizeLabel(t`${contacts} sem ${member}`),
      hint: longest(data.rows.find((r) => r.kind === "none")?.waiting),
      href: list("none", "open"),
    });
  }
  const waitingTotal = formatCappedCount(waiting.count, truncated.waiting);
  if (!waitingMeasured) {
    rows.push({ key: "waiting", value: EMPTY, zero: true, label: t`Esperando resposta`, hint: notMeasured() });
  } else if (team) {
    rows.push({
      key: "waiting",
      value: formatCappedCount(needsYou.waitingOver2h, truncated.waiting),
      zero: needsYou.waitingOver2h === 0,
      label: t`Esperando há mais de 2 h`,
      hint: t`de ${waitingTotal} esperando resposta`,
      href: list("all", "waiting_over_2h"),
    });
  } else {
    rows.push({ key: "waiting", value: waitingTotal, zero: waiting.count === 0, label: t`Esperando resposta`, hint: longest(waiting), href: list("all", "waiting") });
  }
  if (waitingMeasured && waiting.olderThanWindow > 0) {
    rows.push({
      key: "waiting_old",
      value: formatCappedCount(waiting.olderThanWindow, truncated.waitingOld),
      zero: false,
      label: t`Esperando há mais de 2 dias`,
      hint: t`fora da conta de cima`,
      href: list("all", "waiting_old"),
    });
  }
  const noFirstReplyLabel = phraseByGender(labels.contact, { m: t`Recebidos sem primeira mensagem`, f: t`Recebidas sem primeira mensagem` });
  rows.push(
    data.noFirstReplyMeasured === false
      ? { key: "no_first_reply", value: EMPTY, zero: true, label: noFirstReplyLabel, hint: notMeasured() }
      : {
          key: "no_first_reply",
          value: formatCappedCount(needsYou.noFirstReply, truncated.leads),
          zero: needsYou.noFirstReply === 0,
          label: noFirstReplyLabel,
          hint: team ? t`ninguém da equipe chamou ainda` : undefined,
          href: list("all", "no_first_reply"),
        },
  );
  if (requests !== undefined) rows.push(requestsRow(requests));
  rows.push({
    key: "stalled",
    value: formatCappedCount(needsYou.stalled, truncated.leads),
    zero: needsYou.stalled === 0,
    label: phraseByGender(labels.contact, { m: t`Parados na etapa`, f: t`Paradas na etapa` }),
    hint: t`há mais de 7 dias`,
    href: list("all", "stalled"),
  });
  rows.push({
    key: "no_contact",
    value: formatCappedCount(totals.noContact, truncated.leads),
    zero: totals.noContact === 0,
    label: t`Sem contato`,
    hint: t`além do prazo de cada etapa`,
    href: list("all", "no_contact"),
  });
  rows.push({
    key: "tasks",
    value: formatCappedCount(needsYou.overdueTasks, truncated.tasks),
    zero: needsYou.overdueTasks === 0,
    label: t`Tarefas atrasadas`,
    href: list("all", "tasks"),
  });
  return rows;
}

export function NeedsYouView({ status, data, requests, labels, onRetry }: NeedsYouViewProps) {
  const { title, definition } = cardCopy("needs_you", labels);
  const rows = data ? needsYouRows(data, requests, labels) : [];
  // "Não medido" não é zero: com ele a lista continua à vista.
  const nothing = data?.waitingMeasured === true && data.noFirstReplyMeasured !== false && rows.every((r) => r.zero);
  const notice = data && snapshotCut(data.truncated, labels, ["leads", "waiting", "waitingOld", "tasks", "contacts", "people"]);
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={status === "ready" && nothing ? "empty" : status}
      emptyText={t`Nada pendente agora.`}
      truncated={notice !== undefined}
      truncatedText={notice}
      onRetry={onRetry}
    >
      <QueueRows rows={rows} />
    </CardFrame>
  );
}
