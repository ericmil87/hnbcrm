import { notMeasured } from "@/lib/notMeasured";
import { t } from "@lingui/core/macro";
import { capitalizeLabel, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import type { CsvCell } from "@/lib/csv";
import { byCount, groupLabel } from "@/components/reports/cards/labels";
import { formatDateTime } from "@/lib/format";
import { lostReasonDisplay } from "@/lib/lostReasonLabels";
import { shownFields, type MemberFields } from "@/lib/memberFields";
import { firstReplyMeasured, sheetMedian, type LeadItem, type ListBucket, type MemberSnapshot, type TaskItem } from "@/lib/teamSnapshotView";
import {
  cohortText,
  conversionText,
  conversionRatio,
  periodComparison,
  rangeText,
  shownMeanMs,
  shownMedianMs,
  shownReplyBucket,
  weekReceived,
  type MemberPeriodResult,
  type PeriodCounts,
  type ComparisonMedian,
  type PeriodSource,
} from "@/lib/teamPeriodView";
import { bucketTitle, overdueText } from "./copy";
import {
  answeredByDeviceTitle,
  answeredByOtherTitle,
  approxDefinition,
  bandText,
  lostTitle,
  memberPeriodNotes,
  periodBucketTitle,
  sinceNotes,
} from "./periodCopy";
import { truncationNotes } from "./SnapshotNotes";

const minutesSince = (since: number, now: number) => Math.max(0, Math.floor((now - since) / 60_000));

const noteRows = (notes: readonly string[]): CsvCell[][] => (notes.length > 0 ? [[], ...notes.map((note) => [note])] : []);

/**
 * Planilha da ficha: os números de agora e, abaixo, os clientes esperando que a tela já leu. Valor
 * sai um por moeda, com a moeda no nome da linha. O arquivo passa pelas mesmas regras da tela: o que ela
 * esconde ou marca como "não medido" também não sai aqui, e os avisos dela vão no fim.
 */
export function memberSheetRows(args: {
  snapshot: MemberSnapshot;
  waiting: readonly LeadItem[];
  name: string;
  orgName: string;
  labels: ResolvedLabels;
  /** Fuso da conta. */
  timeZone: string;
  /** O que a tela não conseguiu ler e por isso falta no arquivo. */
  gaps?: readonly string[];
}): CsvCell[][] {
  const { snapshot, waiting, name, orgName, labels, timeZone, gaps = [] } = args;
  const { member, now } = snapshot;
  const median = sheetMedian(snapshot);
  const counts = new Map(member.byStage.map((s) => [s.stageId, s.count]));
  const manyBoards = new Set(snapshot.stages.map((s) => s.boardId)).size > 1;
  const line = (bucket: ListBucket, value: CsvCell, mid: number | undefined): CsvCell[] => [
    bucketTitle(bucket, labels),
    value,
    ...(median ? [mid ?? null] : []),
  ];
  const measured = snapshot.waitingMeasured;
  return [
    [t`Conta`, orgName],
    [t`Pessoa`, name],
    [t`Números de`, formatDateTime(now, { timeZone })],
    [],
    [t`Indicador`, t`Agora`, ...(median ? [t`Mediana da equipe`] : [])],
    line("open", member.open, median?.open),
    ...member.openValue.map(({ currency, total }): CsvCell[] => [t`Valor em aberto (${currency})`, total]),
    ...(measured
      ? [line("waiting", member.waiting.count, median?.waiting), line("waiting_old", member.waiting.olderThanWindow, undefined)]
      : [[bucketTitle("waiting", labels), notMeasured()]]),
    firstReplyMeasured(snapshot)
      ? line("no_first_reply", member.noFirstReply, median?.noFirstReply)
      : [bucketTitle("no_first_reply", labels), notMeasured()],
    line("stalled", member.stalled, median?.stalled),
    line("no_contact", member.noContact, median?.noContact),
    line("tasks", member.overdueTasksTruncated ? overdueText(member) : member.overdueTasks, median?.overdueTasks),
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
    ...noteRows([
      ...(member.kind === "person" && snapshot.medianTruncated ? [t`Não foi possível comparar com a equipe agora.`] : []),
      ...truncationNotes(snapshot.truncated, labels),
      ...gaps,
    ]),
  ];
}

/** "Pelos seus campos": os campos que a tela mostra, com todas as opções. Vazio quando a tela não tem o cartão. */
export function memberFieldRows({ data, chosen, labels }: { data: MemberFields; chosen: readonly string[] | null; labels: ResolvedLabels }): CsvCell[][] {
  if (!data.total) return [];
  return shownFields(data, chosen).flatMap((field): CsvCell[][] => [
    [],
    [field.name, t`Em atendimento`],
    ...[...field.groups].sort(byCount).map((g): CsvCell[] => [groupLabel(g, "custom_field", labels), g.count]),
  ]);
}

/** Da foto de agora ou do período: as duas listas têm estes campos. */
type LeadRow = Pick<LeadItem, "contactName" | "title" | "stageId" | "value" | "currency" | "assigneeName" | "since">;
interface ListFileOptions {
  /** Fuso da conta. */
  timeZone: string;
  /** Sem a equipe à vista o responsável é sempre a própria pessoa: a coluna sai. */
  canSeeTeam: boolean;
  /** Os avisos da tela: corte, ocultos, medição parcial. */
  notes?: readonly string[];
}
export function leadListRows(items: readonly LeadRow[], stageNames: ReadonlyMap<string, string>, { timeZone, canSeeTeam, notes = [] }: ListFileOptions): CsvCell[][] {
  return [
    [t`Contato`, t`Título`, t`Etapa`, t`Valor`, t`Moeda`, ...(canSeeTeam ? [t`Responsável`] : []), t`Desde`],
    ...items.map((item): CsvCell[] => [
      item.contactName,
      item.title,
      stageNames.get(item.stageId) ?? null,
      item.value,
      item.currency,
      ...(canSeeTeam ? [item.assigneeName] : []),
      formatDateTime(item.since, { timeZone }),
    ]),
    ...noteRows(notes),
  ];
}

export function taskListRows(items: readonly TaskItem[], { timeZone, canSeeTeam, notes = [] }: ListFileOptions): CsvCell[][] {
  return [
    [t`Tarefa`, t`Prazo`, ...(canSeeTeam ? [t`Responsável`] : []), t`Título`, t`Contato`],
    ...items.map((item): CsvCell[] => [
      item.title,
      formatDateTime(item.dueDate, { timeZone }),
      ...(canSeeTeam ? [item.assigneeName] : []),
      item.leadTitle,
      item.contactName,
    ]),
    ...noteRows(notes),
  ];
}

/** Colunas da comparação só com o que a tela também compara. Tempo em minutos; valor, uma linha por moeda. */
export function memberPeriodRows({
  result,
  median,
  medianTruncated = false,
  labels,
}: {
  result: MemberPeriodResult;
  median: ComparisonMedian | null;
  medianTruncated?: boolean;
  labels: ResolvedLabels;
}): CsvCell[][] {
  const { current, previous } = result;
  const { member, truncated, weeks, loss } = current;
  const { source: state, before, cohortBefore, wholeDays, beforeCut } = periodComparison(result);
  const { assignments: received } = state;
  const few = t`poucos casos`;
  const minutes = (ms: number | null): CsvCell => (ms === null ? few : Math.round(ms / 6000) / 10);

  type Read = (c: PeriodCounts) => CsvCell;
  const line = (source: PeriodSource, title: string, read: Read, team?: CsvCell): CsvCell[] => {
    const old = before[source];
    return [
      title,
      state[source].measured ? read(member) : notMeasured(),
      ...(previous ? [old && read(old)] : []),
      ...(median ? [state[source].measured ? (team ?? null) : null] : []),
    ];
  };
  const conversion = (cohort: PeriodCounts["cohort"]) =>
    conversionRatio(cohort) === null ? conversionText(cohort) : `${conversionText(cohort)} (${cohortText(cohort)})`;
  const band = (reply: PeriodCounts["reply"]): CsvCell => {
    const key = shownReplyBucket(reply);
    return key === null ? few : bandText(key);
  };
  const currencies = [...new Set([...member.wonValue, ...(before.metrics?.wonValue ?? [])].map((v) => v.currency))];
  const notes = [
    ...sinceNotes(state),
    ...(current.approx.assignments || current.approx.metrics ? [approxDefinition()] : []),
    ...(wholeDays ? [t`O período anterior conta os dias inteiros; o atual, até agora.`] : []),
    ...memberPeriodNotes(truncated, { beforeCut, medianTruncated }),
  ];

  return [
    [t`No período`, rangeText(current)],
    [
      t`Indicador`,
      t`Neste período`,
      ...(previous ? [t`Período anterior`] : []),
      ...(median ? [t`Mediana da equipe`] : []),
    ],
    line("replies", t`Até a primeira resposta, mediana (min)`, (c) => minutes(shownMedianMs(c.firstReply)), median && minutes(median.firstReplyMs)),
    line("replies", t`Até a primeira resposta, média (min)`, (c) => minutes(shownMeanMs(c.firstReply))),
    line("metrics", t`Resposta a mensagens, faixa da mediana`, (c) => band(c.reply), median && (median.replyBucket ? bandText(median.replyBucket) : few)),
    line("metrics", t`Resposta a mensagens, média (min)`, (c) => minutes(shownMeanMs(c.reply))),
    line("assignments", periodBucketTitle("received", labels), (c) => c.received, median?.received),
    line("replies", periodBucketTitle("still_waiting", labels), (c) => c.stillWaiting),
    line("replies", periodBucketTitle("no_reply_left", labels), (c) => c.noReplyLeft),
    line("replies", periodBucketTitle("closed_no_reply", labels), (c) => c.closedNoReply),
    line("replies", answeredByOtherTitle(labels), (c) => c.answeredByOther),
    line("replies", answeredByDeviceTitle(labels), (c) => c.answeredByDevice),
    ...(truncated.cohort
      ? []
      : [
          [
            t`Conversão`,
            received.measured ? conversion(member.cohort) : notMeasured(),
            ...(previous ? [cohortBefore && conversion(cohortBefore)] : []),
            ...(median ? [null] : []),
          ],
        ]),
    line("metrics", capitalizeLabel(labels.deal.many), (c) => c.won, median?.won),
    line("metrics", lostTitle(labels), (c) => c.lost),
    ...currencies.map((currency) =>
      line("metrics", t`Valor fechado (${currency})`, (c) => c.wonValue.find((v) => v.currency === currency)?.total ?? 0)
    ),
    ...(received.measured && weeks.length > 1
      ? [[], [t`Semana`, periodBucketTitle("received", labels)], ...weeks.map((w): CsvCell[] => [rangeText(w), weekReceived(w, result.measuredSince) ?? notMeasured()])]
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
    ...noteRows(notes),
  ];
}
