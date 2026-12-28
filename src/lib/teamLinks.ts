import { TAB_ROUTES } from "./routes";

/** Baldes da lista: os de `team.getMemberLeads` e as tarefas atrasadas (`team.getMemberTasks`). */
export type TeamListBucket =
  | "open"
  | "stage"
  | "stalled"
  | "no_contact"
  | "no_first_reply"
  | "waiting"
  | "waiting_over_2h"
  | "waiting_old"
  | "tasks";

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value));
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** Ficha da pessoa. `now` = instante da foto de onde se veio; `period` = o período escolhido na tela. */
export function memberSheetPath(memberId: string, { now, period }: { now?: number; period?: string } = {}): string {
  return withQuery(`${TAB_ROUTES.team}/${encodeURIComponent(memberId)}`, { em: now, periodo: period });
}

export interface MemberListOptions {
  bucket: TeamListBucket;
  /** Obrigatório em `bucket: "stage"`. */
  stageId?: string;
  /** O `now` da leitura que deu o número: com outro instante a lista não bateria. */
  now?: number;
  period?: string;
}

/**
 * Lista por trás de um número. `memberKey` = id da pessoa, ou "all", "none", "shared", "ai". Só para os
 * números da tabela de `docs/architecture/dashboard.md`.
 */
export function memberListPath(memberKey: string, { bucket, stageId, now, period }: MemberListOptions): string {
  return withQuery(`${TAB_ROUTES.team}/${encodeURIComponent(memberKey)}/lista`, { balde: bucket, etapa: stageId, em: now, periodo: period });
}
