import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { t } from "@lingui/core/macro";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { useCardData, useCardQuery, type CardQueryResult } from "@/components/cards/CardDataProvider";
import { rollupBlocked } from "@/components/reports/cards/data";
import { useReportsPage, type CardSheet } from "@/components/reports/reportsContext";
import { formatDuration } from "@/lib/format";
import { api } from "../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../convex/lib/orgLabels";

export type TeamSnapshot = FunctionReturnType<typeof api.team.getTeamSnapshot>;
export type MemberSnapshot = FunctionReturnType<typeof api.team.getMemberSnapshot>;
export type MemberLeads = FunctionReturnType<typeof api.team.getMemberLeads>;
export type TeamPeriod = FunctionReturnType<typeof api.team.getTeamPeriod>;
export type MemberPeriod = FunctionReturnType<typeof api.team.getMemberPeriod>;
export type MyComparison = FunctionReturnType<typeof api.team.getMyComparison>;

/** As recusas de `convex/team.ts` e `lib/teamCredit.ts` (conferidas em `data.test.ts`). */
export const FORBIDDEN_MESSAGES: readonly string[] = [
  // eslint-disable-next-line lingui/no-unlocalized-strings -- comparado com o texto do servidor
  "Só a gestão pode ver a equipe.",
  // eslint-disable-next-line lingui/no-unlocalized-strings -- comparado com o texto do servidor
  "Você só pode ver a sua própria ficha.",
];

/** Estado do cartão a partir da leitura: `null` do servidor e recusa de acesso são "sem permissão", não erro. */
export function statusOf(result: Pick<CardQueryResult<unknown>, "status" | "data" | "error">): CardStatus {
  if (result.status === "ready") return result.data === null ? "forbidden" : "ready";
  if (result.error instanceof ConvexError && FORBIDDEN_MESSAGES.includes(String(result.error.data))) return "forbidden";
  return result.status;
}

/**
 * `getTeamPeriod` para um cartão que também aparece em Relatórios: obedece à chave "comparar" e, com filtro
 * (a leitura não conhece nenhum), não lê. No Painel não há filtro e a comparação está sempre ligada. `personHref`
 * abre a ficha no período da página.
 */
export function useTeamPeriod({ organizationId, period, filters }: Pick<CardProps, "organizationId" | "period" | "filters">) {
  const { now } = useCardData();
  const { compare, personHref } = useReportsPage();
  const blocked = rollupBlocked(filters);
  const result = useCardQuery(api.team.getTeamPeriod, blocked ? "skip" : { organizationId, fromDay: period.from, toDay: period.to, now, compare });
  return { status: blocked ? ("ready" as const) : statusOf(result), data: result.data, onRetry: result.retry, blocked, personHref };
}

export const filterText = () => t`Este número ainda não está disponível com este filtro.`;

/** Nunca medido, ou medido só depois destas datas. */
export const notMeasuredText = (since: string | null) => (since === null ? t`Ainda não medido nesta conta.` : t`Ainda não havia medição neste período.`);

/** O que o cartão põe na planilha de Relatórios: com ele fora do ar ou sem valer com o filtro, só o aviso. */
export function sheetContent<T>(
  { status, data, blocked }: { status: CardStatus; data: T | undefined; blocked: boolean },
  content: (data: T) => Pick<CardSheet, "rows" | "notes">,
): Pick<CardSheet, "rows" | "notes" | "loading"> {
  if (blocked) return { rows: [], notes: [filterText()], loading: false };
  if (status === "ready" && data !== undefined) return { ...content(data), loading: false };
  return { rows: [], notes: status === "error" ? [t`Não foi possível carregar este cartão.`] : [], loading: status === "loading" };
}

/** Com a leitura das esperas cortada, zero pode ser só o que coube nela. */
export const waitingUncut = ({ waiting, waitingOld }: Pick<TeamSnapshot["truncated"], "waiting" | "waitingOld">): boolean => !waiting && !waitingOld;

/** `longestSince` só olha as últimas 48 h: é a maior espera de todas quando não há (nem pode haver, por corte) mais antiga. */
export const longestIsOverall = ({ olderThanWindow }: Pick<TeamSnapshot["totals"]["waiting"], "olderThanWindow">, { waitingOld }: Pick<TeamSnapshot["truncated"], "waitingOld">): boolean =>
  olderThanWindow === 0 && !waitingOld;

/** Ninguém espera, nem os de mais de 48 h, que o servidor conta à parte. */
export const nobodyWaits = ({ count, olderThanWindow }: Pick<TeamSnapshot["totals"]["waiting"], "count" | "olderThanWindow">): boolean =>
  count === 0 && olderThanWindow === 0;

/** "3 h 10 min"; de 2 dias em diante, "5 dias". */
export function formatWait(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 2) return t`${days} dias`;
  return formatDuration(Math.max(0, ms) / 1000);
}

/** A espera dentro de uma frase, sem quebrar "3 h 10 min" entre duas linhas. */
export const waitInSentence = (ms: number): string => formatWait(ms).replace(/ /g, "\u00a0");

const joined = (notices: (string | false)[]) => notices.filter(Boolean).join(" ") || undefined;

/** Um aviso por tipo de corte, só dos que atingem os números do cartão. */
export function snapshotCut(
  cut: TeamSnapshot["truncated"],
  labels: ResolvedLabels,
  uses: readonly (keyof TeamSnapshot["truncated"])[],
): string | undefined {
  const contacts = labels.contact.many;
  const hit = (key: keyof TeamSnapshot["truncated"]) => uses.includes(key) && cut[key];
  return joined([
    hit("leads") && t`Há mais ${contacts} em aberto do que dá para contar de uma vez: os totais contam só uma parte.`,
    (hit("waiting") || hit("waitingOld")) && t`Há mais conversas esperando do que dá para contar de uma vez.`,
    hit("tasks") && t`Há mais tarefas do que dá para contar de uma vez.`,
    hit("contacts") && t`Parte dos contatos que não são clientes pode ter entrado na conta.`,
    hit("people") && t`A conta tem mais pessoas ou números do que dá para contar de uma vez.`,
  ]);
}

export function periodCut(
  cut: TeamPeriod["current"]["truncated"],
  labels: ResolvedLabels,
  uses: readonly (keyof TeamPeriod["current"]["truncated"])[],
): string | undefined {
  const contacts = labels.contact.many;
  const deals = labels.deal.many;
  const hit = (key: keyof TeamPeriod["current"]["truncated"]) => uses.includes(key) && cut[key];
  return joined([
    hit("assignments") && t`Entraram mais ${contacts} no período do que dá para contar de uma vez: os números contam só uma parte.`,
    hit("cohort") && t`Não deu para ler tudo o que entrou no período: por isso o resultado não aparece.`,
    hit("metrics") && t`Os números de mensagens e ${deals} contam só uma parte do período.`,
    hit("people") && t`A conta tem mais pessoas ou números do que dá para contar de uma vez.`,
  ]);
}
