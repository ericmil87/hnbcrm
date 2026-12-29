import { t } from "@lingui/core/macro";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { formatDuration, formatFullDate } from "@/lib/format";
import type { PeriodBucket, PeriodListKey, PeriodRow, PeriodSource, PeriodTruncated, RangeProblem, SourceState } from "@/lib/teamPeriodView";
import { PERIOD_MAX_DAYS } from "@/lib/teamPeriodView";
import { rowHint, rowName, specialKeyLabel } from "./copy";

/** Textos dos blocos "no período". Chamar dentro de componentes. */

/** Rótulos na ordem de `REPLY_TIME_BUCKETS` (servidor). */
export function timeBandLabels(): string[] {
  return [t`até 1 min`, t`1 a 5 min`, t`5 a 15 min`, t`15 min a 1 h`, t`1 a 4 h`, t`4 a 24 h`, t`mais de 24 h`];
}
const BAND_KEYS = ["lt1m", "lt5m", "lt15m", "lt1h", "lt4h", "lt24h", "gte24h"] as const;
export function timeBands(buckets: readonly number[]) {
  return timeBandLabels().map((label, i) => ({ key: BAND_KEYS[i], label, value: buckets[i] ?? 0 }));
}
export const bandText = (key: (typeof BAND_KEYS)[number]): string => timeBandLabels()[BAND_KEYS.indexOf(key)];

export const durationText = (ms: number): string => formatDuration(ms / 1000);

export function periodBucketTitle(bucket: PeriodBucket, labels: ResolvedLabels): string {
  const deal = labels.deal.one;
  switch (bucket) {
    case "received":
      return phraseByGender(labels.contact, { m: t`Recebidos`, f: t`Recebidas` });
    case "no_reply_left":
      return t`Saíram sem resposta`;
    case "closed_no_reply":
      return phraseByGender(labels.contact, { m: t`Fechados sem resposta`, f: t`Fechadas sem resposta` });
    case "still_waiting":
      return t`Ainda esperando a primeira resposta`;
    case "won":
      return capitalizeLabel(labels.deal.many);
    case "lost":
      return lostTitle(labels);
    case "cohort_won":
      return phraseByGender(labels.contact, { m: t`Recebidos que viraram ${deal}`, f: t`Recebidas que viraram ${deal}` });
    case "cohort_open":
      return phraseByGender(labels.contact, { m: t`Recebidos em andamento`, f: t`Recebidas em andamento` });
    case "cohort_lost":
      return phraseByGender(labels.contact, { m: t`Recebidos que se perderam`, f: t`Recebidas que se perderam` });
  }
}

export const answeredByOtherTitle = (labels: ResolvedLabels) =>
  phraseByGender(labels.contact, { m: t`Respondidos por outra pessoa`, f: t`Respondidas por outra pessoa` });
export const answeredByDeviceTitle = (labels: ResolvedLabels) =>
  phraseByGender(labels.contact, { m: t`Respondidos pelo aparelho, sem saber por quem`, f: t`Respondidas pelo aparelho, sem saber por quem` });

export const lostTitle = (labels: ResolvedLabels) => phraseByGender(labels.contact, { m: t`Perdidos`, f: t`Perdidas` });

export function periodBucketDefinition(bucket: PeriodBucket): string {
  switch (bucket) {
    case "received":
      return t`Cada vez que a pessoa recebeu alguém nestas datas. Quem saiu e voltou conta de novo.`;
    case "no_reply_left":
      return t`Passaram para outra pessoa antes da primeira resposta.`;
    case "closed_no_reply":
      return t`O fechamento veio antes da primeira resposta.`;
    case "still_waiting":
      return t`Quem chegou nestas datas e ainda não teve a primeira resposta.`;
    case "won":
    case "lost":
      return t`O que fechou nestas datas e continua fechado hoje, inclusive o que foi recebido antes.`;
    case "cohort_won":
    case "cohort_open":
    case "cohort_lost":
      return t`Como está hoje quem chegou nestas datas.`;
  }
}

export function periodKeyLabel(key: PeriodListKey, labels: ResolvedLabels): string {
  return key === "device" ? t`Pelo aparelho` : specialKeyLabel(key, labels);
}
export function periodRowName(row: PeriodRow, labels: ResolvedLabels): string {
  return row.kind === "device" ? periodKeyLabel("device", labels) : rowName({ kind: row.kind, name: row.name }, labels);
}
export function periodRowHint(kind: PeriodRow["kind"]): string | null {
  return kind === "device" ? t`Celular de número sem dono definido` : rowHint(kind);
}

export function rangeProblemText(problem: RangeProblem): string {
  switch (problem) {
    case "incomplete":
      return t`Escolha as duas datas.`;
    case "too_old":
      return t`Escolha datas a partir do ano 2000.`;
    case "inverted":
      return t`A data inicial vem depois da final.`;
    case "future":
      return t`A data final não pode passar de hoje.`;
    case "too_long":
      return t`Escolha no máximo ${PERIOD_MAX_DAYS} dias.`;
  }
}

/** Um aviso por tipo de corte de leitura do período. */
export function periodCutNotes(cut: PeriodTruncated): string[] {
  return [
    ...(cut.assignments ? [t`Há recebimentos demais nestas datas: esse total e os tempos contam só uma parte.`] : []),
    ...(cut.metrics ? [t`Há dias demais para somar de uma vez: mensagens e resultados contam só uma parte.`] : []),
    ...(cut.closures ? [t`Há fechamentos demais nestas datas: a lista e os motivos de perda têm só uma parte.`] : []),
    ...(cut.cohort ? [t`Há recebimentos demais para conferir um a um: por isso não mostramos quantos fecharam.`] : []),
    ...(cut.waiting ? [t`Há esperas demais para conferir uma a uma: "ainda esperando" conta só uma parte.`] : []),
    ...(cut.people ? [t`Há pessoas ou números conectados demais para ler de uma vez: a divisão por pessoa pode estar incompleta.`] : []),
  ];
}

/** Avisos sob os blocos da ficha (e no fim da planilha): os cortes do período e as comparações que ficaram de fora. */
export function memberPeriodNotes(cut: PeriodTruncated, { beforeCut, medianTruncated }: { beforeCut: boolean; medianTruncated: boolean }): string[] {
  return [
    ...periodCutNotes(cut),
    ...(beforeCut ? [t`O período anterior tem mais registros do que dá para contar de uma vez: a comparação com ele ficou incompleta.`] : []),
    ...(medianTruncated ? [t`Não foi possível comparar com a equipe agora.`] : []),
  ];
}

export const approxDefinition = () => t`Aproximado: parte destes números foi refeita a partir do histórico de antes da medição.`;
/** Relatórios só contam contato comercial; a ficha conta todo recebimento. */
export const everyContactDefinition = () =>
  t`Aqui entram todos os contatos atribuídos à pessoa, inclusive os marcados como fornecedor ou hóspede; em Relatórios eles ficam de fora.`;
export const repliesSinceText = (day: string) => {
  const since = formatFullDate(day);
  return t`Respostas medidas desde ${since}`;
};
/** Desde quando se mede cada fonte da tela, sem repetir: a das respostas só quando não é a dos recebimentos. */
export function sinceNotes({ assignments, metrics, replies }: Record<PeriodSource, SourceState>): string[] {
  return [
    ...new Set([assignments.since, metrics.since].flatMap((day) => (day ? [measuredSinceText(day)] : []))),
    ...(replies.since && replies.since !== assignments.since ? [repliesSinceText(replies.since)] : []),
  ];
}
export const measuredSinceText = (day: string) => {
  const since = formatFullDate(day);
  return t`Medido desde ${since}`;
};
