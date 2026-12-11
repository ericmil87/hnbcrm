/**
 * Regras puras do Painel atual (PR-1 do Painel v2): totais do funil sem etapas de ganho/perda,
 * contagem de tarefas por janela e a ordem de "minhas tarefas". Sem leitura de banco: quem chama
 * (`convex/dashboard.ts`, `tasks.getMyTasks`) lê por índice, com teto, e passa os documentos.
 */

/** Teto de leads lidos por funil no estoque do painel; igual a `boards.LEAD_COUNT_CAP` (teste confere). */
export const DASHBOARD_LEAD_CAP = 500;
/** Teto por status da faixa "prazo até o fim de hoje" (atrasadas + de hoje): mostra "20+". */
export const DASHBOARD_TASK_WINDOW_CAP = 20;
/** Teto por status das tarefas do próprio membro (responsável principal) lidas para a lista. */
export const DASHBOARD_MY_TASKS_CAP = 10;
/**
 * Membro restrito pela carteira: teto por status das tarefas dele, lidas das mais antigas para as
 * mais novas (os contadores dele saem só daqui, e as vencidas costumam ser as antigas).
 */
export const DASHBOARD_RESTRICTED_TASKS_CAP = 30;
/** Quantas tarefas a lista do painel mostra. */
export const DASHBOARD_MY_TASKS_SHOWN = 5;

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

type StageLike<S extends string> = {
  _id: S;
  name: string;
  color: string;
  order: number;
  isClosedWon: boolean;
  isClosedLost: boolean;
};
type LeadLike = { stageId: string; value: number };

export type StageSummary<S extends string = string> = {
  stageId: S;
  stageName: string;
  stageColor: string;
  stageOrder: number;
  leadCount: number;
  totalValue: number;
  isClosedWon: boolean;
  isClosedLost: boolean;
};

/**
 * Funil por etapa a partir dos leads NÃO arquivados lidos do funil. `openLeads`/`openValue` (os
 * números "Leads ativos" e "Valor do funil") ignoram etapas de ganho e de perda; cada etapa segue
 * na lista com a sua contagem. `capped` = a leitura bateu no teto: os números são "pelo menos".
 */
export function summarizeBoardStages<S extends string>(stages: StageLike<S>[], leads: LeadLike[]) {
  const sorted = [...stages].sort((a, b) => a.order - b.order);
  const byStage = new Map<string, { count: number; value: number }>();
  for (const lead of leads) {
    const cur = byStage.get(lead.stageId) ?? { count: 0, value: 0 };
    cur.count += 1;
    cur.value += lead.value;
    byStage.set(lead.stageId, cur);
  }
  let openLeads = 0;
  let openValue = 0;
  const summaries: StageSummary<S>[] = sorted.map((stage) => {
    const agg = byStage.get(stage._id) ?? { count: 0, value: 0 };
    if (!stage.isClosedWon && !stage.isClosedLost) {
      openLeads += agg.count;
      openValue += agg.value;
    }
    return {
      stageId: stage._id,
      stageName: stage.name,
      stageColor: stage.color,
      stageOrder: stage.order,
      leadCount: agg.count,
      totalValue: agg.value,
      isClosedWon: stage.isClosedWon,
      isClosedLost: stage.isClosedLost,
    };
  });
  return { openLeads, openValue, stages: summaries };
}

type TaskLike = { dueDate?: number; priority: string; _creationTime: number };

/**
 * Atrasadas (prazo antes de `now`) e de hoje (prazo entre `dayStart` e `dayEnd`), a mesma regra de
 * `tasks.getTaskCounts`: tarefa vencida hoje conta nas duas.
 */
export function countTaskWindow(tasks: { dueDate?: number }[], now: number, dayStart: number, dayEnd: number) {
  let overdue = 0;
  let dueToday = 0;
  for (const t of tasks) {
    if (t.dueDate == null) continue;
    if (t.dueDate < now) overdue++;
    if (t.dueDate >= dayStart && t.dueDate <= dayEnd) dueToday++;
  }
  return { overdue, dueToday };
}

/**
 * Ordem de "minhas tarefas": atrasadas primeiro, depois as de hoje, depois por prioridade.
 * Sem relógio (`clock` nulo: bundle antigo do PWA chamando `getMyTasks` sem `now`), a ordem vira
 * prazo crescente (sem prazo por último) e depois prioridade: as atrasadas e as de hoje continuam
 * na frente, porque têm os prazos mais antigos.
 */
export function sortMyTasks<T extends TaskLike>(
  tasks: T[],
  clock: { now: number; dayStart: number; dayEnd: number } | null,
): T[] {
  const prio = (t: TaskLike) => PRIORITY_ORDER[t.priority] ?? 99;
  const out = [...tasks];
  if (!clock) {
    return out.sort((a, b) => {
      if (a.dueDate == null && b.dueDate == null) return prio(a) - prio(b);
      if (a.dueDate == null) return 1;
      if (b.dueDate == null) return -1;
      return a.dueDate - b.dueDate || prio(a) - prio(b);
    });
  }
  const { now, dayStart, dayEnd } = clock;
  return out.sort((a, b) => {
    const aOverdue = a.dueDate != null && a.dueDate < now ? 1 : 0;
    const bOverdue = b.dueDate != null && b.dueDate < now ? 1 : 0;
    if (aOverdue !== bOverdue) return bOverdue - aOverdue;
    const aToday = a.dueDate != null && a.dueDate >= dayStart && a.dueDate <= dayEnd ? 1 : 0;
    const bToday = b.dueDate != null && b.dueDate >= dayStart && b.dueDate <= dayEnd ? 1 : 0;
    if (aToday !== bToday) return bToday - aToday;
    return prio(a) - prio(b);
  });
}

/** Limites do dia que o cliente mandou: inválidos (fim antes do início, mais de 26 h) caem no dia UTC de `now`. */
export function sanitizeDayBounds(now: number, dayStart: number, dayEnd: number) {
  const ok =
    Number.isFinite(dayStart) && Number.isFinite(dayEnd) && dayEnd >= dayStart && dayEnd - dayStart <= 26 * 3_600_000;
  if (ok) return { dayStart, dayEnd };
  const start = new Date(now).setUTCHours(0, 0, 0, 0);
  return { dayStart: start, dayEnd: start + 86_400_000 - 1 };
}
