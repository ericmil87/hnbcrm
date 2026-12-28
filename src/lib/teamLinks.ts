import { TAB_ROUTES } from "./routes";

/** Baldes de lista da foto da equipe (`team.getMemberLeads`) e o das tarefas atrasadas (`team.getMemberTasks`). */
export type TeamListBucket =
  | "open"
  | "stage"
  | "stalled"
  | "no_contact"
  | "no_first_reply"
  | "waiting"
  | "waiting_over_2h"
  | "waiting_old"
  | "overdue_tasks";

/** Ficha da pessoa; `period` abre no mesmo período da tela de onde se veio. */
export function memberPath(memberId: string, period?: string): string {
  const base = `${TAB_ROUTES.team}/${encodeURIComponent(memberId)}`;
  return period ? `${base}?periodo=${period}` : base;
}

export interface TeamListLink {
  /** Id da pessoa, ou "all", "none", "shared", "ai", como em `team.getMemberLeads`. */
  memberKey: string;
  bucket: TeamListBucket;
  /** O `now` da leitura que deu o número: com outro instante a lista não bateria. */
  now: number;
  /** Obrigatório em `bucket: "stage"`. */
  stageId?: string;
}

/** Lista por trás de um número. Só para os números da tabela de `docs/architecture/dashboard.md`. */
export function teamListPath({ memberKey, bucket, now, stageId }: TeamListLink): string {
  const params = new URLSearchParams({ balde: bucket });
  if (stageId) params.set("etapa", stageId);
  params.set("now", String(now));
  return `${TAB_ROUTES.team}/${encodeURIComponent(memberKey)}/lista?${params.toString()}`;
}
