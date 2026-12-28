import { TAB_ROUTES } from "./routes";
import { DEFAULT_TASKS_URL_STATE, tasksUrlWrites, type SmartFilter } from "./tasksFilters";

/**
 * Regras puras dos cartões de tarefas do Painel e de Relatórios. Os números abrem a tela de Tarefas já filtrada,
 * pelos mesmos parâmetros que ela grava na URL (`tasksFilters.ts`): nunca monte esses endereços à mão.
 */

/** A tela de Tarefas com o filtro rápido e o responsável. Sem nada, a tela inteira. */
export function tasksListPath({ smart = "all", assigneeId = null }: { smart?: SmartFilter; assigneeId?: string | null } = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(tasksUrlWrites({ ...DEFAULT_TASKS_URL_STATE, smart, assigneeId }))) {
    if (value !== null) params.set(key, value);
  }
  const query = params.toString();
  return query ? `${TAB_ROUTES.tasks}?${query}` : TAB_ROUTES.tasks;
}

/** A tarefa aberta na tela de Tarefas (`?task=`, o mesmo link do sino e dos e-mails). */
export const taskPath = (taskId: string): string => `${TAB_ROUTES.tasks}?task=${encodeURIComponent(taskId)}`;


/** "3 h", "2 dias": o tempo da criação à conclusão cabe em horas até 2 dias; depois, em dias. */
export function completionSpan(ms: number): { unit: "minutes" | "hours" | "days"; value: number } {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return { unit: "minutes", value: Math.max(1, minutes) };
  const hours = Math.round(ms / 3_600_000);
  if (hours < 48) return { unit: "hours", value: hours };
  return { unit: "days", value: Math.round(ms / 86_400_000) };
}
