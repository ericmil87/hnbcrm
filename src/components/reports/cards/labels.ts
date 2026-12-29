/** Nomes que os cartões de Relatórios dividem entre si. Chamar dentro de componentes. */
import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { cardCopy } from "@/components/cards/cardCopy";
import { capitalizeLabel, phraseByGender, resolveLabels, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import type { CardConfig, CardMetric } from "../../../../convex/lib/widgetCatalog";
import type { ReplyTimeBucketKey } from "../../../../convex/lib/metricsCatalog";
import { formatDayKeyMonth } from "@/lib/format";
import type { SplitGroup } from "./data";

export function bandLabel(key: string): string {
  const labels: Record<ReplyTimeBucketKey, string> = {
    lt1m: t`até 1 min`,
    lt5m: t`1 a 5 min`,
    lt15m: t`5 a 15 min`,
    lt1h: t`15 min a 1 h`,
    lt4h: t`1 a 4 h`,
    lt24h: t`4 a 24 h`,
    gte24h: t`mais de 24 h`,
  };
  return labels[key as ReplyTimeBucketKey] ?? key;
}

/** A conta tem palavra própria para quem atende ("corretor")? */
export function hasOwnMemberWord(labels: ResolvedLabels): boolean {
  return labels.member.one !== resolveLabels({ locale: i18n.locale }).member.one;
}

export function noOwnerLabel(labels: ResolvedLabels): string {
  const member = labels.member.one;
  return hasOwnMemberWord(labels) ? t`Sem ${member}` : t`Sem responsável`;
}

/** Nome do grupo da divisão. O servidor manda `label: null` quando o texto é da tela. */
export function groupLabel(group: Pick<SplitGroup, "key" | "kind" | "label">, splitBy: string, labels: ResolvedLabels): string {
  switch (group.kind) {
    case "day":
      return formatDayKeyMonth(group.key);
    case "band":
      return bandLabel(group.key);
    case "person":
      return group.label ?? t`Pessoa excluída`;
    case "removed":
      return group.label ?? t`Quem saiu da equipe`;
    case "shared":
      return t`Número compartilhado`;
    case "none":
      return noOwnerLabel(labels);
    case "source":
      return group.label ?? t`Origem excluída`;
    case "empty":
      return splitBy === "source" ? t`Sem origem` : t`Não preenchido`;
    case "other":
      return t`Outros valores`;
    default:
      return group.label ?? t`Total`;
  }
}

/** Grupo sem identidade (sem responsável, não preenchido): fica à parte, em cinza. */
export const isLeftover = (group: Pick<SplitGroup, "kind">) =>
  group.kind === "none" || group.kind === "empty" || group.kind === "other" || group.kind === "shared";

/** A maior primeiro; o que não tem origem ou não foi preenchido, no fim. */
export const byCount = (a: Pick<SplitGroup, "kind" | "count">, b: Pick<SplitGroup, "kind" | "count">) => Number(isLeftover(a)) - Number(isLeftover(b)) || b.count - a.count;

// ── Cartão criado em 3 passos ───────────────────────────────────────────────

export function metricName(metric: CardMetric, l: ResolvedLabels): string {
  const deal = l.deal.one;
  const contacts = l.contact.many;
  switch (metric) {
    case "new_leads":
    case "sales_value":
    case "response_time":
    case "ai_help_requests":
      return cardCopy(metric, l).title;
    case "sales":
      return capitalizeLabel(l.deal.many);
    case "sales_conversion":
      return phraseByGender(l.contact, { m: t`Quantos viraram ${deal}`, f: t`Quantas viraram ${deal}` });
    case "lost_leads":
      return capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} perdidos`, f: t`${contacts} perdidas` }));
    case "inbound_messages":
      return t`Mensagens recebidas`;
  }
}

/** "Tipo de imóvel" vira "tipo de imóvel" no meio da frase; sigla e marca ("CNPJ", "WhatsApp") ficam. */
const midSentence = (name: string) => (/^\p{Lu}\p{Ll}+(?!\p{L})/u.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name);

export function splitName({ splitBy }: Pick<CardConfig, "splitBy">, l: ResolvedLabels, fieldName: string | undefined): string | null {
  switch (splitBy) {
    case "day":
      return t`dia`;
    case "member":
      return hasOwnMemberWord(l) ? l.member.one : t`pessoa`;
    case "source":
      return t`origem`;
    case "custom_field":
      return fieldName ? midSentence(fieldName) : t`campo da conta`;
    default:
      return null;
  }
}

/** O nome que o cartão tem enquanto a pessoa não escreve outro. */
export function customCardName(config: Pick<CardConfig, "metric" | "splitBy">, l: ResolvedLabels, fieldName: string | undefined): string {
  const what = metricName(config.metric, l);
  const by = splitName(config, l, fieldName);
  return by ? t`${what} por ${by}` : what;
}
