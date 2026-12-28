import { t } from "@lingui/core/macro";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import type { CsvCell } from "@/lib/csv";
import { formatDateTime } from "@/lib/format";
import { lostReasonDisplay } from "@/lib/lostReasonLabels";
import { firstReplyMeasured, sheetMedian, type LeadItem, type ListBucket, type MemberSnapshot, type TaskItem } from "@/lib/teamSnapshotView";
import {
  cohortText,
  conversionText,
  messagesTotal,
  rangeText,
  shownMedianMs,
  sourceState,
  type MemberPeriodResult,
  type PeriodCounts,
  type PeriodMedian,
} from "@/lib/teamPeriodView";
import { bucketTitle } from "./copy";
import { approxDefinition, bandText, lostTitle, measuredSinceText, periodBucketTitle, periodCutNotes } from "./periodCopy";
import { capitalizeLabel } from "../../../convex/lib/orgLabels";

const minutesSince = (since: number, now: number) => Math.max(0, Math.floor((now - since) / 60_000));

/**
 * Planilha da ficha: os números de agora e, abaixo, os clientes esperando que a tela já leu. Valor
 * sai um por moeda, com a moeda no nome da linha. Só o que as consultas devolvem.
 */
export function memberSheetRows(args: {
  snapshot: MemberSnapshot;
  waiting: readonly LeadItem[];
  name: string;
  orgName: string;
  labels: ResolvedLabels;
}): CsvCell[][] {
  const { snapshot, waiting, name, orgName, labels } = args;
  const { member, now } = snapshot;
  const median = sheetMedian(snapshot);
  const counts = new Map(member.byStage.map((s) => [s.stageId, s.count]));
  const manyBoards = new Set(snapshot.stages.map((s) => s.boardId)).size > 1;
  const line = (bucket: ListBucket, value: number, mid: number | undefined): CsvCell[] => [
    bucketTitle(bucket, labels),
    value,
    ...(median ? [mid ?? null] : []),
  ];
  const measured = snapshot.waitingMeasured;
  return [
    [t`Conta`, orgName],
    [t`Pessoa`, name],
    [t`Números de`, formatDateTime(now)],
    [],
    [t`Indicador`, t`Agora`, ...(median ? [t`Mediana da equipe`] : [])],
    line("open", member.open, median?.open),
    ...member.openValue.map(({ currency, total }): CsvCell[] => [t`Valor em aberto (${currency})`, total]),
    ...(measured
      ? [line("waiting", member.waiting.count, median?.waiting), line("waiting_old", member.waiting.olderThanWindow, undefined)]
      : [[bucketTitle("waiting", labels), t`não medido`]]),
    firstReplyMeasured(snapshot)
      ? line("no_first_reply", member.noFirstReply, median?.noFirstReply)
      : [bucketTitle("no_first_reply", labels), t`não medido`],
    line("stalled", member.stalled, median?.stalled),
    line("no_contact", member.noContact, median?.noContact),
    line("tasks", member.overdueTasks, median?.overdueTasks),
    [],
    [t`Etapa`, t`Em atendimento`],
    ...snapshot.stages.map((s): CsvCell[] => [manyBoards ? `${s.boardName}: ${s.name}` : s.name, counts.get(s.stageId) ?? 0]),
    ...(waiting.length > 0
      ? [
          [],
          [t`Esperando resposta`, t`Título`, t`Espera (min)`],
          ...waiting.map((item): CsvCell[] => [item.contactName, item.title, minutesSince(item.since, now)]),
        ]
      : []),
  ];
}

/** Da foto de agora ou do período: as duas listas têm estes campos. */
type LeadRow = Pick<LeadItem, "contactName" | "title" | "stageId" | "value" | "currency" | "assigneeName" | "since">;
export function leadListRows(items: readonly LeadRow[], stageNames: ReadonlyMap<string, string>): CsvCell[][] {
  return [
    [t`Contato`, t`Título`, t`Etapa`, t`Valor`, t`Moeda`, t`Responsável`, t`Desde`],
    ...items.map((item): CsvCell[] => [
      item.contactName,
      item.title,
      stageNames.get(item.stageId) ?? null,
      item.value,
      item.currency,
      item.assigneeName,
      formatDateTime(item.since),
    ]),
  ];
}

export function taskListRows(items: readonly TaskItem[]): CsvCell[][] {
  return [
    [t`Tarefa`, t`Prazo`, t`Responsável`, t`Título`, t`Contato`],
    ...items.map((item): CsvCell[] => [
      item.title,
      formatDateTime(item.dueDate),
      item.assigneeName,
      item.leadTitle,
      item.contactName,
    ]),
  ];
}

/** Colunas da comparação só com o que a tela também compara. Tempo em minutos; valor, uma linha por moeda. */
export function memberPeriodRows({
  result,
  median,
  labels,
}: {
  result: MemberPeriodResult;
  median: PeriodMedian | null;
  labels: ResolvedLabels;
}): CsvCell[][] {
  const { current, previous, measuredSince } = result;
  const { member, truncated, weeks, loss } = current;
  const received = sourceState(measuredSince, "assignments", current, previous);
  const counted = sourceState(measuredSince, "metrics", current, previous);
  const few = t`poucos casos`;
  const minutes = (ms: number | null): CsvCell => (ms === null ? few : Math.round(ms / 6000) / 10);

  type Read = (c: PeriodCounts) => CsvCell;
  const line = (source: "assignments" | "metrics", title: string, read: Read, team?: CsvCell): CsvCell[] => {
    const state = source === "assignments" ? received : counted;
    return [
      title,
      state.measured ? read(member) : t`não medido`,
      ...(previous ? [state.comparable ? read(previous.member) : null] : []),
      ...(median ? [state.measured ? (team ?? null) : null] : []),
    ];
  };
  const conversion = (c: PeriodCounts) => (c.cohort.total >= 20 ? `${conversionText(c.cohort)} (${cohortText(c.cohort)})` : cohortText(c.cohort));
  const band = (key: PeriodCounts["reply"]["medianBucket"], count: number): CsvCell => (key === null || count < 5 ? few : bandText(key));
  const currencies = [...new Set([...member.wonValue, ...(previous?.member.wonValue ?? [])].map((v) => v.currency))];
  const notes = [
    ...new Set([received.since, counted.since].flatMap((day) => (day ? [measuredSinceText(day)] : []))),
    ...(current.approx.assignments || current.approx.metrics ? [approxDefinition()] : []),
    ...(previous?.wholeDays && counted.comparable ? [t`O período anterior conta os dias inteiros; o atual, até agora.`] : []),
    ...periodCutNotes(truncated),
  ];

  return [
    [t`No período`, rangeText(current)],
    [
      t`Indicador`,
      t`Neste período`,
      ...(previous ? [t`Período anterior`] : []),
      ...(median ? [t`Mediana da equipe`] : []),
    ],
    line("assignments", t`Até a primeira resposta, mediana (min)`, (c) => minutes(shownMedianMs(c.firstReply)), median && minutes(median.firstReplyMs)),
    line("assignments", t`Até a primeira resposta, média (min)`, (c) => minutes(c.firstReply.meanMs)),
    line("metrics", t`Resposta a mensagens, faixa da mediana`, (c) => band(c.reply.medianBucket, c.reply.count), median && (median.replyBucket ? bandText(median.replyBucket) : few)),
    line("metrics", t`Resposta a mensagens, média (min)`, (c) => minutes(c.reply.meanMs)),
    line("assignments", periodBucketTitle("received", labels), (c) => c.received, median?.received),
    line("assignments", periodBucketTitle("still_waiting", labels), (c) => c.stillWaiting),
    line("assignments", periodBucketTitle("no_reply_left", labels), (c) => c.noReplyLeft),
    line("assignments", periodBucketTitle("closed_no_reply", labels), (c) => c.closedNoReply),
    line("assignments", t`Respondido por outra pessoa`, (c) => c.answeredByOther),
    line("assignments", t`Respondido pelo aparelho`, (c) => c.answeredByDevice),
    ...(truncated.cohort ? [] : [line("assignments", t`Conversão dos recebidos`, conversion)]),
    line("metrics", t`Mensagens enviadas`, messagesTotal, median?.messages),
    line("metrics", t`Mensagens pelo HNBCRM`, (c) => c.messages.app),
    line("metrics", t`Mensagens pelo aparelho`, (c) => c.messages.device),
    line("metrics", capitalizeLabel(labels.deal.many), (c) => c.won, median?.won),
    line("metrics", lostTitle(labels), (c) => c.lost),
    ...currencies.map((currency) =>
      line("metrics", t`Valor fechado (${currency})`, (c) => c.wonValue.find((v) => v.currency === currency)?.total ?? 0)
    ),
    ...(received.measured && weeks.length > 1
      ? [[], [t`Semana`, periodBucketTitle("received", labels)], ...weeks.map((w): CsvCell[] => [rangeText(w), w.received])]
      : []),
    ...(loss.reasons.length + loss.others + loss.noReason > 0
      ? [
          [],
          [t`Motivo da perda`, t`Quantidade`],
          ...loss.reasons.map((r): CsvCell[] => [lostReasonDisplay(r.key, r.text), r.count]),
          ...(loss.others > 0 ? [[t`Outros motivos`, loss.others]] : []),
          ...(loss.noReason > 0 ? [[t`Sem motivo informado`, loss.noReason]] : []),
        ]
      : []),
    ...(notes.length > 0 ? [[], ...notes.map((note) => [note])] : []),
  ];
}
