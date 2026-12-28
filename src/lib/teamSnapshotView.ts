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
export type TeamMedian = NonNullable<TeamSnapshot["median"]>;
export type LeadItem = MemberLeadsPage["items"][number];
export type TaskItem = MemberTasksPage["items"][number];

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

/** Parâmetro com o instante da foto: a tela aberta por um número lê com o MESMO `now` dele. */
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

export function memberHref(memberId: string, now: number): string {
  return `${TAB_ROUTES.team}/${memberId}?${SNAPSHOT_PARAM}=${now}`;
}

export function listHref(key: string, bucket: ListBucket, now: number, stageId?: string): string {
  const params = new URLSearchParams({ balde: bucket });
  if (stageId) params.set("etapa", stageId);
  params.set(SNAPSHOT_PARAM, String(now));
  return `${TAB_ROUTES.team}/${key}/lista?${params.toString()}`;
}

export function parseBucket(raw: string | null): ListBucket {
  return (LIST_BUCKETS as readonly string[]).includes(raw ?? "") ? (raw as ListBucket) : "open";
}

export const leadHref = (item: Pick<LeadItem, "leadId" | "conversationId">) =>
  item.conversationId
    ? `${TAB_ROUTES.inbox}?conversation=${item.conversationId}`
    : `${TAB_ROUTES.board}?lead=${item.leadId}`;
export const taskHref = (taskId: string) => `${TAB_ROUTES.tasks}?task=${taskId}`;

/** A mediana viaja no estado da navegação (do cartão para a ficha) e só vale para a mesma foto. */
export interface MedianState {
  teamMedian: { now: number; median: TeamMedian | null };
}
export function medianFromState(state: unknown, now: number): TeamMedian | null | undefined {
  const carried = (state as Partial<MedianState> | null)?.teamMedian;
  return carried && carried.now === now ? carried.median : undefined;
}
