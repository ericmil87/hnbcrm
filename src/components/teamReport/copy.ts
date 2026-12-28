import { t } from "@lingui/core/macro";
import { phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { groupLabel } from "@/components/reports/cards/labels";
import { formatCount, formatMoneyShort } from "@/lib/format";
import { elapsedText, type ListBucket, type SnapshotRow, type SpecialListKey } from "@/lib/teamSnapshotView";

/** Textos das telas de equipe, com as palavras da conta. Chamar dentro de componentes. */

/** `scopeName`: o nome da etapa (`stage`) ou do campo com a opção (`field`). */
export function bucketTitle(bucket: ListBucket, labels: ResolvedLabels, scopeName?: string | null): string {
  switch (bucket) {
    case "field":
      return scopeName ?? t`Pelo campo da conta`;
    case "open":
      return t`Em atendimento`;
    case "stage":
      return scopeName ?? t`Na etapa escolhida`;
    case "waiting":
      return t`Esperando resposta`;
    case "waiting_over_2h":
      return t`Esperando há mais de 2 h`;
    case "waiting_old":
      return t`Esperando há mais de 48 h`;
    case "no_first_reply":
      return t`Sem primeira mensagem`;
    case "stalled":
      return phraseByGender(labels.contact, { m: t`Parados na etapa`, f: t`Paradas na etapa` });
    case "no_contact":
      return t`Sem contato`;
    case "tasks":
      return t`Tarefas atrasadas`;
  }
}

/** Título da lista de uma pessoa. */
export function memberBucketTitle(bucket: ListBucket, labels: ResolvedLabels, name: string, scopeName?: string | null): string {
  switch (bucket) {
    case "open":
      return t`Em atendimento com ${name}`;
    case "waiting":
      return t`Esperando resposta de ${name}`;
    case "no_first_reply":
      return t`Sem primeira mensagem de ${name}`;
    case "stalled":
      return phraseByGender(labels.contact, { m: t`Parados de ${name}`, f: t`Paradas de ${name}` });
    case "tasks":
      return t`Tarefas atrasadas de ${name}`;
    default: {
      const title = bucketTitle(bucket, labels, scopeName);
      return t`${title}, com ${name}`;
    }
  }
}

/** "Tipo de imóvel: Casa", da chave de grupo que veio no endereço. */
export function fieldScopeName(fieldName: string, group: string, labels: ResolvedLabels): string {
  const option = group.startsWith("opt:") ? group.slice(4) : null;
  const kind = option !== null ? "option" : group === "empty" ? "empty" : "other";
  return `${fieldName}: ${groupLabel({ key: group, kind, label: option }, "custom_field", labels)}`;
}

export function bucketDefinition(bucket: ListBucket): string {
  switch (bucket) {
    case "open":
    case "stage":
    case "field":
      return t`Em aberto agora, sem fechamento e fora do arquivo. O tempo é desde a última atividade.`;
    case "waiting":
      return t`Conversas das últimas 48 h em que o cliente escreveu por último. O tempo é corrido: conta noite e fim de semana.`;
    case "waiting_over_2h":
      return t`Conversas das últimas 48 h sem resposta há mais de 2 h. O tempo é corrido: conta noite e fim de semana.`;
    case "waiting_old":
      return t`Conversas sem resposta há mais de 48 h, contadas à parte.`;
    case "no_first_reply":
      return t`Quem recebeu ainda não escreveu para o cliente. O tempo é desde a última atividade.`;
    case "stalled":
      return t`Na mesma etapa há mais de 7 dias.`;
    case "no_contact":
      return t`Sem mensagem da equipe ou da IA além do prazo da etapa (7 dias, se a etapa não tiver prazo).`;
    case "tasks":
      return t`Tarefas em aberto com o prazo vencido.`;
  }
}

export function specialKeyLabel(key: SpecialListKey, labels: ResolvedLabels): string {
  const member = labels.member.one;
  switch (key) {
    case "none":
      return t`Sem ${member}`;
    case "shared":
      return t`Número compartilhado`;
    case "ai":
      return t`Com a IA`;
    case "all":
      return t`A conta toda`;
  }
}

/** Nome da linha; quem saiu e teve o cadastro apagado não tem nome. */
export function rowName(row: Pick<SnapshotRow, "kind" | "name">, labels: ResolvedLabels): string {
  if (row.kind === "person" || row.kind === "removed") return row.name ?? t`Pessoa sem nome`;
  return specialKeyLabel(row.kind, labels);
}

/** A segunda linha de quem não é uma pessoa da equipe. */
export function rowHint(kind: SnapshotRow["kind"]): string | null {
  switch (kind) {
    case "person":
      return null;
    case "none":
      return t`Ninguém assumiu`;
    case "removed":
      return t`Saiu da equipe, falta novo responsável`;
    case "shared":
      return t`O número tem mais de um dono`;
    case "ai":
      return t`Nenhuma pessoa assumiu ainda`;
  }
}

/** Uma parte por moeda, nunca somadas: "R$ 18,4 mil · US$ 2 mil". */
export function openValueText(values: SnapshotRow["openValue"]): string | null {
  return values.length === 0 ? null : values.map((v) => formatMoneyShort(v.total, v.currency).replace(/ /g, "\u00a0")).join(" · ");
}

export function overdueText(row: Pick<SnapshotRow, "overdueTasks" | "overdueTasksTruncated">): string {
  return row.overdueTasksTruncated ? `${formatCount(row.overdueTasks)}+` : formatCount(row.overdueTasks);
}

/** Contados no total da lista, mas que quem lê não pode abrir. */
export function hiddenText(hidden: number, canSeeTeam: boolean, alone = false): string {
  const count = formatCount(hidden);
  // Sem nenhuma linha à vista, "e mais" não teria a quê somar.
  if (alone && canSeeTeam) return hidden === 1 ? t`1 item desta lista já não existe na conta` : t`${count} itens desta lista já não existem na conta`;
  if (alone) return hidden === 1 ? t`1 item desta lista não está na sua carteira` : t`${count} itens desta lista não estão na sua carteira`;
  if (canSeeTeam) return hidden === 1 ? t`e mais 1 que já não existe na conta` : t`e mais ${count} que já não existem na conta`;
  return hidden === 1 ? t`e mais 1 que não está na sua carteira` : t`e mais ${count} que não estão na sua carteira`;
}
export const listCutText = () => t`Há mais itens do que dá para mostrar: esta lista tem só uma parte.`;

/** O tempo de uma linha da lista da foto. */
export function snapshotSinceText(bucket: ListBucket, since: number, now: number): string {
  const ago = elapsedText(since, now);
  switch (bucket) {
    case "stalled":
      return t`na etapa ${ago}`;
    case "no_contact":
      return t`sem contato ${ago}`;
    case "tasks":
      return t`venceu ${ago}`;
    default:
      return ago;
  }
}
