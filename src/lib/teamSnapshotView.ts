/**
 * Regras puras das telas de equipe (cartão "Equipe agora", ficha e lista). Os números vêm prontos de
 * `convex/team.ts`; aqui só se ordena, compara e monta endereço. Nenhum balde é recalculado.
 */
import type { FunctionReturnType } from "convex/server";
import { t } from "@lingui/core/macro";
import type { api } from "../../convex/_generated/api";
import { formatDuration } from "./format";
import { TAB_ROUTES } from "./routes";

export type TeamSnapshot = FunctionReturnType<typeof api.team.getTeamSnapshot>;
export type MemberSnapshot = FunctionReturnType<typeof api.team.getMemberSnapshot>;
export type MemberLeadsPage = FunctionReturnType<typeof api.team.getMemberLeads>;
export type MemberTasksPage = FunctionReturnType<typeof api.team.getMemberTasks>;
export type SnapshotRow = TeamSnapshot["rows"][number];
/** Na ficha do próprio atendente vem sem `people`. */
export type TeamMedian = NonNullable<MemberSnapshot["median"]>;
export type LeadItem = MemberLeadsPage["items"][number];
export type TaskItem = MemberTasksPage["items"][number];

/** A mediana para comparar a pessoa; `null` = pouca gente, não calculada (`medianTruncated`) ou quem já saiu. */
export const sheetMedian = ({ member, median }: MemberSnapshot): TeamMedian | null =>
  member.kind === "person" ? (median ?? null) : null;

// ── Linhas ──────────────────────────────────────────────────────────────────

export interface TeamRowGroups {
  /** Da espera mais longa para a mais curta; sem ninguém esperando, a ordem do servidor. */
  people: SnapshotRow[];
  /** Sem responsável, quem saiu da equipe e número compartilhado, nesta ordem. */
  unowned: SnapshotRow[];
  ai: SnapshotRow[];
}

const UNOWNED_ORDER: Partial<Record<SnapshotRow["kind"], number>> = { none: 0, removed: 1, shared: 2 };

export function groupTeamRows(rows: readonly SnapshotRow[]): TeamRowGroups {
  const since = (r: SnapshotRow) => r.waiting.longestSince ?? Infinity;
  // Infinity - Infinity é NaN: a comparação por desigualdade mantém o empate estável.
  const byWait = (a: SnapshotRow, b: SnapshotRow) => (since(a) === since(b) ? 0 : since(a) < since(b) ? -1 : 1);
  return {
    people: rows.filter((r) => r.kind === "person").sort(byWait),
    unowned: rows
      .filter((r) => UNOWNED_ORDER[r.kind] !== undefined)
      .sort((a, b) => UNOWNED_ORDER[a.kind]! - UNOWNED_ORDER[b.kind]!),
    ai: rows.filter((r) => r.kind === "ai"),
  };
}

export type LoadLevel = "below" | "near" | "above" | "almost_double" | "more_than_double";

/** Carga da pessoa em relação à mediana da equipe; sem mediana (ou mediana 0) não há comparação. */
export function loadVsMedian(open: number, median: number | null | undefined): LoadLevel | null {
  if (!median || median <= 0) return null;
  const ratio = open / median;
  if (ratio <= 0.8) return "below";
  if (ratio <= 1.2) return "near";
  if (ratio < 1.7) return "above";
  return ratio <= 2.2 ? "almost_double" : "more_than_double";
}

/** "Sem primeira mensagem" foi medido? Campo ausente (servidor anterior) vale o número como está. */
export const firstReplyMeasured = (snapshot: Partial<Pick<TeamSnapshot, "noFirstReplyMeasured">>): boolean =>
  snapshot.noFirstReplyMeasured !== false;

/**
 * O número da linha abre uma lista do mesmo tamanho? A equipe e a pessoa são lidas por caminhos e tetos diferentes:
 * com a foto cortada, a lista da pessoa pode ter mais itens que a linha. As chaves sem pessoa usam a mesma leitura.
 */
export function rowMatchesList(row: Pick<SnapshotRow, "memberId" | "overdueTasksTruncated">, bucket: ListBucket, truncated: TeamSnapshot["truncated"]): boolean {
  if (!row.memberId) return true;
  if (truncated.people) return false;
  switch (bucket) {
    case "waiting":
    case "waiting_over_2h":
      return !truncated.waiting;
    case "waiting_old":
      return !truncated.waitingOld;
    // A equipe divide uma leitura só entre todos; a lista da pessoa tem cota própria.
    case "tasks":
      return !row.overdueTasksTruncated;
    default:
      return !truncated.leads && !truncated.contacts;
  }
}

/** Lista que o nome de uma linha sem pessoa abre: a primeira que tem o que mostrar. */
export function firstFilledBucket(row: SnapshotRow, waitingMeasured: boolean): ListBucket {
  if (row.open > 0) return "open";
  if (waitingMeasured && row.waiting.count > 0) return "waiting";
  if (waitingMeasured && row.waiting.olderThanWindow > 0) return "waiting_old";
  return row.overdueTasks > 0 ? "tasks" : "open";
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** "agora", "há 3 h 20 min" e, a partir de 48 h, "há 3 dias". Tempo corrido. */
export function elapsedText(since: number, now: number): string {
  const ms = now - since;
  if (ms < MINUTE_MS) return t`agora`;
  if (ms < 48 * HOUR_MS) {
    const duration = formatDuration(Math.floor(ms / 1000));
    return t`há ${duration}`;
  }
  const days = Math.floor(ms / (24 * HOUR_MS));
  return t`há ${days} dias`;
}

// ── Endereços ───────────────────────────────────────────────────────────────

export const LIST_BUCKETS = [
  "open",
  "waiting",
  "waiting_over_2h",
  "waiting_old",
  "no_first_reply",
  "stalled",
  "no_contact",
  "stage",
  "tasks",
] as const;
export type ListBucket = (typeof LIST_BUCKETS)[number];

const WAITING_BUCKETS: readonly ListBucket[] = ["waiting", "waiting_over_2h", "waiting_old"];
export const isWaitingBucket = (bucket: ListBucket) => WAITING_BUCKETS.includes(bucket);

export const SPECIAL_LIST_KEYS = ["none", "shared", "ai", "all"] as const;
export type SpecialListKey = (typeof SPECIAL_LIST_KEYS)[number];
export const isSpecialListKey = (key: string): key is SpecialListKey =>
  (SPECIAL_LIST_KEYS as readonly string[]).includes(key);

export const TEAM_NOW_PATH = `${TAB_ROUTES.team}/agora`;
/** Aba da tela: ausente = agora; `periodo` = a tabela do período. */
export const TEAM_VIEW_PARAM = "visao";

/** Parâmetro com o instante da foto: a tela aberta por um número lê com o MESMO `now` dele (ver `lib/teamLinks.ts`). */
export const SNAPSHOT_PARAM = "em";
/** Link guardado de um dia para o outro não prende a tela num instante velho. */
const SNAPSHOT_MAX_AGE_MS = 12 * HOUR_MS;

export function parseSnapshotNow(raw: string | null, clock: number): number | null {
  if (!raw) return null;
  const now = Number(raw);
  if (!Number.isInteger(now) || now % MINUTE_MS !== 0) return null;
  return now <= clock && clock - now <= SNAPSHOT_MAX_AGE_MS ? now : null;
}

/** Forma de um id do Convex: um endereço digitado errado nem chega ao servidor. */
export const isDocumentId = (id: string | null | undefined): id is string => !!id && /^[a-z0-9]{20,40}$/.test(id);

export function parseBucket(raw: string | null): ListBucket {
  return (LIST_BUCKETS as readonly string[]).includes(raw ?? "") ? (raw as ListBucket) : "open";
}

/** O que a foto já sabe e a lista precisa saber antes de o servidor responder; vai no estado da navegação. */
export interface ListLinkState {
  noFirstReplyMeasured: boolean;
}
export const listLinkState = (snapshot: Partial<Pick<TeamSnapshot, "noFirstReplyMeasured">>): ListLinkState => ({
  noFirstReplyMeasured: firstReplyMeasured(snapshot),
});
export const saysFirstReplyUnmeasured = (state: unknown): boolean =>
  typeof state === "object" && state !== null && (state as Partial<ListLinkState>).noFirstReplyMeasured === false;

export const leadHref = (item: Pick<LeadItem, "leadId" | "conversationId">) =>
  item.conversationId
    ? `${TAB_ROUTES.inbox}?conversation=${item.conversationId}`
    : `${TAB_ROUTES.board}?lead=${item.leadId}`;
export const taskHref = (taskId: string) => `${TAB_ROUTES.tasks}?task=${taskId}`;
