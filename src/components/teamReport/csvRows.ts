import { t } from "@lingui/core/macro";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import type { CsvCell } from "@/lib/csv";
import { formatDateTime } from "@/lib/format";
import type { LeadItem, ListBucket, MemberSnapshot, TaskItem, TeamMedian } from "@/lib/teamSnapshotView";
import { bucketTitle } from "./copy";

const minutesSince = (since: number, now: number) => Math.max(0, Math.floor((now - since) / 60_000));

/**
 * Planilha da ficha: os números de agora e, abaixo, os clientes esperando que a tela já leu. Valor
 * sai um por moeda, com a moeda no nome da linha. Só o que as consultas devolvem.
 */
export function memberSheetRows(args: {
  snapshot: MemberSnapshot;
  median: TeamMedian | null;
  waiting: readonly LeadItem[];
  name: string;
  orgName: string;
  labels: ResolvedLabels;
}): CsvCell[][] {
  const { snapshot, median, waiting, name, orgName, labels } = args;
  const { member, now } = snapshot;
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
    line("no_first_reply", member.noFirstReply, median?.noFirstReply),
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

export function leadListRows(items: readonly LeadItem[], stageNames: ReadonlyMap<string, string>): CsvCell[][] {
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
