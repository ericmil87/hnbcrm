/** Nomes que os cartões de Relatórios dividem entre si. Chamar dentro de componentes. */
import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { resolveLabels, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import type { ReplyTimeBucketKey } from "../../../../convex/lib/metricsCatalog";
import { formatDayMonth } from "@/lib/format";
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
      return formatDayMonth(group.key);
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
export const byCount = (a: SplitGroup, b: SplitGroup) => Number(isLeftover(a)) - Number(isLeftover(b)) || b.count - a.count;
