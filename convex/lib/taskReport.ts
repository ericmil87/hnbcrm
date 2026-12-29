/**
 * Tarefas no Painel e em Relatórios: a regra, PURA (sem `ctx`, sem relógio). Leitura e tetos em `convex/taskReports.ts`.
 *
 * De quem é a tarefa: de TODOS os responsáveis dela (`readTaskAssignees`), como o filtro "Responsável" da tela de
 * Tarefas. Por isso a tarefa com duas pessoas conta na linha das duas, e `totals` (cada tarefa uma vez) pode ser
 * menor que a soma das linhas. `team.getTeamSnapshot.overdueTasks` credita só o responsável principal: os dois
 * números divergem na tarefa compartilhada.
 *
 * Baldes de uma tarefa ABERTA (pendente ou em andamento), os mesmos dos filtros rápidos da tela de Tarefas:
 *  - `overdue`: prazo antes de `now`;
 *  - `dueToday`: prazo dentro do dia local, QUALQUER hora (a das 9 h, às 11 h, está em `overdue` e em `dueToday`);
 *  - `noDueDate`: sem prazo.
 */
import type { Id } from "../_generated/dataModel";
import { localDateOf } from "./schedTime";

export type TaskStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type TaskPriority = "low" | "medium" | "high" | "urgent";

export type ReportTask = {
  id: Id<"tasks">;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate?: number;
  completedAt?: number;
  createdAt: number;
  /** Todos os responsáveis; o primeiro é o principal. */
  owners: readonly Id<"teamMembers">[];
};

export type ReportMember = { id: Id<"teamMembers">; name: string; type: "human" | "ai"; revoked: boolean };

/** `[dayStart, dayEnd)` é o dia local da conta em que `now` cai. */
export type DayWindow = { now: number; dayStart: number; dayEnd: number };

export type TaskCounts = { open: number; overdue: number; dueToday: number; noDueDate: number };

export const isOpenTask = (task: Pick<ReportTask, "status">): boolean => task.status === "pending" || task.status === "in_progress";
export const isOverdue = (task: Pick<ReportTask, "dueDate">, now: number): boolean => task.dueDate !== undefined && task.dueDate < now;
export const isDueToday = (task: Pick<ReportTask, "dueDate">, w: DayWindow): boolean =>
  task.dueDate !== undefined && task.dueDate >= w.dayStart && task.dueDate < w.dayEnd;

export function countTasks(tasks: readonly ReportTask[], w: DayWindow): TaskCounts {
  const counts: TaskCounts = { open: 0, overdue: 0, dueToday: 0, noDueDate: 0 };
  for (const task of tasks) {
    if (!isOpenTask(task)) continue;
    counts.open += 1;
    if (task.dueDate === undefined) counts.noDueDate += 1;
    if (isOverdue(task, w.now)) counts.overdue += 1;
    if (isDueToday(task, w)) counts.dueToday += 1;
  }
  return counts;
}

export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// ── Equipe agora ────────────────────────────────────────────────────────────

/** Mediana de carga só com este tanto de PESSOAS ativas (IA fora): com menos, ela aponta alguém. */
export const MIN_PEOPLE_FOR_TASK_MEDIAN = 3;

export type TaskTeamRow = ReportMember & TaskCounts;
export type TaskTeam = {
  /** Ordem alfabética, pessoas e IA juntas; quem saiu da equipe e ainda tem tarefa aberta vem no fim. */
  rows: TaskTeamRow[];
  unassigned: TaskCounts;
  /** Cada tarefa uma vez. */
  totals: TaskCounts;
  /** Entre as pessoas ativas (com zero também); a IA não entra. */
  median: { people: number; open: number; overdue: number } | null;
  /** Há tarefa de responsável fora da lista de membros lida: está em `totals`, em nenhuma linha. */
  unknownOwners: boolean;
};

const byName = (a: ReportMember, b: ReportMember) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1);

export function buildTaskTeam(tasks: readonly ReportTask[], members: readonly ReportMember[], w: DayWindow): TaskTeam {
  const open = tasks.filter(isOpenTask);
  const known = new Map(members.map((m) => [m.id, m]));
  const byOwner = new Map<Id<"teamMembers">, ReportTask[]>();
  const unassigned: ReportTask[] = [];
  let unknownOwners = false;
  for (const task of open) {
    if (task.owners.length === 0) unassigned.push(task);
    for (const owner of new Set(task.owners)) {
      if (!known.has(owner)) {
        unknownOwners = true;
        continue;
      }
      const list = byOwner.get(owner);
      if (list) list.push(task);
      else byOwner.set(owner, [task]);
    }
  }
  const rows = members
    // Quem saiu só aparece enquanto tem tarefa aberta: é trabalho sem dono de fato.
    .filter((m) => !m.revoked || byOwner.has(m.id))
    .sort((a, b) => Number(a.revoked) - Number(b.revoked) || byName(a, b))
    .map((m) => ({ ...m, ...countTasks(byOwner.get(m.id) ?? [], w) }));
  const people = rows.filter((r) => r.type === "human" && !r.revoked);
  return {
    rows,
    unassigned: countTasks(unassigned, w),
    totals: countTasks(open, w),
    median:
      people.length < MIN_PEOPLE_FOR_TASK_MEDIAN
        ? null
        : { people: people.length, open: median(people.map((r) => r.open)), overdue: median(people.map((r) => r.overdue)) },
    unknownOwners,
  };
}

// ── Minhas tarefas ──────────────────────────────────────────────────────────

/** `overdue`: prazo já passou. `today`: ainda hoje. `upcoming`: de amanhã em diante. Sem prazo não entra na lista. */
export type MyTaskBucket = "overdue" | "today" | "upcoming";
export type MyTaskItem = { taskId: Id<"tasks">; title: string; dueDate: number; priority: TaskPriority; status: TaskStatus; bucket: MyTaskBucket };

export const MY_TASKS_PER_BUCKET = 5;

export const isMine = (task: Pick<ReportTask, "owners">, memberId: Id<"teamMembers">): boolean => task.owners.includes(memberId);

/**
 * As linhas do cartão, sem sobreposição: atrasadas da mais recente para a mais antiga (a esquecida há meses não
 * expulsa a de ontem), depois as de hoje e as próximas por prazo. Até `perBucket` de cada.
 */
export function myTaskItems(tasks: readonly ReportTask[], w: DayWindow, perBucket = MY_TASKS_PER_BUCKET): MyTaskItem[] {
  const dated = tasks.filter((t): t is ReportTask & { dueDate: number } => isOpenTask(t) && t.dueDate !== undefined);
  const pick = (bucket: MyTaskBucket, list: (ReportTask & { dueDate: number })[], direction: 1 | -1) =>
    list
      .sort((a, b) => direction * (a.dueDate - b.dueDate) || (a.id < b.id ? -1 : 1))
      .slice(0, perBucket)
      .map((t) => ({ taskId: t.id, title: t.title, dueDate: t.dueDate, priority: t.priority, status: t.status, bucket }));
  return [
    ...pick("overdue", dated.filter((t) => t.dueDate < w.now), -1),
    ...pick("today", dated.filter((t) => t.dueDate >= w.now && t.dueDate < w.dayEnd), 1),
    ...pick("upcoming", dated.filter((t) => t.dueDate >= Math.max(w.now, w.dayEnd)), 1),
  ];
}

// ── Período ─────────────────────────────────────────────────────────────────

/** Tempo mediano só com este tanto de conclusões: com menos, é o tempo de uma tarefa. */
export const MIN_COMPLETED_FOR_MEDIAN = 5;

export type TaskPeriodDay = { day: string; created: number; completed: number };
export type TaskPeriod = {
  days: TaskPeriodDay[];
  created: number;
  completed: number;
  /** Das concluídas COM prazo: até o prazo e depois dele. O prazo é o que a tarefa tem hoje. */
  onTime: number;
  late: number;
  /** Concluídas sem prazo: nem no prazo nem com atraso. */
  noDueDate: number;
  /** Da criação à conclusão; `null` com menos de `MIN_COMPLETED_FOR_MEDIAN`. */
  medianMs: number | null;
  /** Concluídas pelo tipo do responsável principal. A tarefa não guarda QUEM concluiu. `null` = não deu para saber de todas. */
  byKind: { human: number; ai: number; unassigned: number } | null;
};

/**
 * `created`: tarefas criadas em `days` (por `createdAt`). `completed`: concluídas em `days` (por `completedAt`).
 * Quem chama já filtrou por pessoa, se for o caso. Tarefa fora de `days` é ignorada.
 */
export function buildTaskPeriod(
  input: { created: readonly ReportTask[]; completed: readonly ReportTask[]; members: readonly ReportMember[] | null },
  days: readonly string[],
  timeZone: string,
): TaskPeriod {
  const byDay = new Map(days.map((day) => [day, { day, created: 0, completed: 0 }]));
  let created = 0;
  for (const task of input.created) {
    const row = byDay.get(localDateOf(task.createdAt, timeZone));
    if (!row) continue;
    row.created += 1;
    created += 1;
  }
  const kinds = input.members && new Map(input.members.map((m) => [m.id, m.type]));
  let byKind: TaskPeriod["byKind"] = kinds ? { human: 0, ai: 0, unassigned: 0 } : null;
  const durations: number[] = [];
  let completed = 0;
  let onTime = 0;
  let late = 0;
  let noDueDate = 0;
  for (const task of input.completed) {
    if (task.status !== "completed" || task.completedAt === undefined) continue;
    const row = byDay.get(localDateOf(task.completedAt, timeZone));
    if (!row) continue;
    row.completed += 1;
    completed += 1;
    if (task.dueDate === undefined) noDueDate += 1;
    else if (task.completedAt <= task.dueDate) onTime += 1;
    else late += 1;
    durations.push(Math.max(0, task.completedAt - task.createdAt));
    if (byKind && kinds) {
      const kind = task.owners.length === 0 ? "unassigned" : kinds.get(task.owners[0]);
      if (kind === undefined) byKind = null;
      else byKind[kind] += 1;
    }
  }
  return {
    days: [...byDay.values()],
    created,
    completed,
    onTime,
    late,
    noDueDate,
    medianMs: durations.length < MIN_COMPLETED_FOR_MEDIAN ? null : Math.round(median(durations)),
    byKind,
  };
}
