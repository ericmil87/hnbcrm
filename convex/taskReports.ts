/**
 * Tarefas no Painel e em Relatórios: "Minhas tarefas" (`getMine`), "Tarefas da equipe" (`getTeam`) e "Tarefas no
 * período" (`getPeriod`). A regra é pura e mora em `lib/taskReport.ts`; aqui ficam o acesso, a leitura e os tetos.
 * REST, MCP e Copiloto leem as mesmas estruturas por `readTaskReport` (fim do arquivo).
 *
 * Acesso, nesta ordem: env `REPORTS_V2` (desligada, nada é lido), `now` válido, vínculo, `teamReportAccess` e
 * `tasks: view_own`. "team" vê a equipe e a conta; "self" vê só as próprias (em `getPeriod`, só as tarefas em que é
 * responsável). Não exigem o módulo Relatórios, como a equipe no período.
 *
 * CARTEIRA (`lib/memberScopeDb.ts`): cada entrada carrega o escopo de quem lê (`loadMemberScope`) e toda tarefa
 * que vira número ou linha passa por `canSeeTaskDoc` (`visibleTasks`). Quem tem "team" é admin, gerente ou IA e
 * vê a conta inteira (`seesWholeOrg`); se um dia um leitor restrito chegar com "team", `getTeam` recusa e o
 * período cai para as próprias. O leitor restrito só recebe tarefas em que é RESPONSÁVEL (principal ou não), que
 * a porta libera sem ler lead (`isOwnTask`) e que a tela de Tarefas também mostra a ele (`collectOwnTasks`),
 * mesmo quando o lead da tarefa saiu da carteira dele; tarefa de outro responsável nunca entra, esteja o lead na
 * carteira ou não. Por isso os números batem com a lista de `?assignee=` da tela e nenhum lead é lido aqui.
 *
 * `now` vem do cliente, minuto cheio (query não lê o relógio). "Hoje" é o dia LOCAL DA CONTA em que `now` cai; a
 * tela de Tarefas usa o dia do navegador, então os dois só divergem para quem está em outro fuso. Não assine
 * estas consultas: leia ao abrir e no Atualizar (`useCardQuery`).
 *
 * ORÇAMENTO por execução, contra METADE dos tetos do Convex (16 mil docs, 8 MiB, 2.048 faixas). Tamanho ASSUMIDO:
 * tarefa e membro 1 KiB (a tarefa guarda a descrição e uma cópia dela em `searchText`; a 5 KiB de média a leitura
 * mais cara ainda fica abaixo dos 16 MiB em que o Convex interrompe a consulta com erro).
 *  - abertas da conta (`getTeam` e `getMine`), por status (2), sempre pelo índice de status e prazo: vencidas e de
 *    hoje 501, da mais recente para a mais antiga; futuras 401, da mais próxima em diante; sem prazo 401
 *    = 2.606 docs, 6 faixas, ~2,6 MiB. Corte em `truncated.due` (as mais antigas ficam de fora) e `truncated.open`;
 *  - `getMine` soma as próprias pelo índice do responsável principal: 301 por status = 602 docs, 2 faixas. As
 *    duas leituras trazem as mesmas tarefas: o total é ~3.200 docs, ~3,2 MiB;
 *  - `getTeam` soma os membros: 201;
 *  - `getPeriod`: criadas 2.001 + concluídas 2.001 + membros 201 = ~4.200 docs, 3 faixas, ~4,2 MiB. Com corte,
 *    ficam as mais recentes: os primeiros dias do período saem incompletos (`truncated.created`/`completed`).
 * Em todas, mais a conta (fuso) e o membro de quem lê.
 * ORÇAMENTO DE BYTES (`lib/readBudget.ts`), acima dos tetos: cada leitura para em `TASK_KIB` por tarefa do teto dela (quase o
 * dobro do 1 KiB suposto) e a execução em 8 MiB. Tarefa de descrição longa corta mais cedo, com o mesmo `truncated`, em
 * vez de derrubar a consulta: sem isto, `getMine` caía a partir de ~5 KiB por tarefa e `getPeriod` de ~4 KiB.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isMembershipRevoked, requireAuth } from "./lib/auth";
import { localDayHour, safeMetricsTimezone } from "./lib/metricsRead";
import { type MemberScope } from "./lib/memberScope";
import { canSeeTaskDoc, loadMemberScope } from "./lib/memberScopeDb";
import { hasPermission, resolvePermissions } from "./lib/permissions";
import { newReadBudget, sharedBytes, subBudget, takeWithinBudget, type ReadBudget } from "./lib/readBudget";
import { reportsV2Enabled } from "./lib/reportsAccess";
import { addLocalDays, dayBounds } from "./lib/schedTime";
import { readTaskAssignees } from "./lib/taskOps";
import {
  buildTaskPeriod,
  buildTaskTeam,
  countTasks,
  isMine,
  isOpenTask,
  myTaskItems,
  type DayWindow,
  type ReportMember,
  type ReportTask,
  type TaskCounts,
} from "./lib/taskReport";
import { teamReportAccess, type TeamReportAccess } from "./lib/teamCredit";
import { resolvePeriod } from "./lib/teamPeriod";
import { SNAPSHOT_NOW_INVALID, isValidSnapshotNow } from "./lib/teamSnapshot";
import { TEAM_DISABLED, TEAM_FORBIDDEN } from "./team";

export const TASK_REPORT_FORBIDDEN = "Você não tem permissão para ver tarefas.";

export const DUE_TASKS_CAP = 500;
export const LATER_TASKS_CAP = 400;
export const NO_DATE_TASKS_CAP = 400;
export const OWN_TASKS_CAP = 300;
export const PERIOD_TASKS_CAP = 2000;
export const TASK_MEMBERS_CAP = 200;
/** Bytes por tarefa do teto de cada leitura: 1,9 × o tamanho suposto (4.002 tarefas de `getPeriod` cabem em 8 MiB). */
const TASK_KIB = 1.9;
const taskBytes = (budget: ReadBudget, cap: number) => subBudget(budget, sharedBytes(cap, TASK_KIB));

const OPEN_STATUSES = ["pending", "in_progress"] as const;
type OrgId = Id<"organizations">;

// ── Retorno ─────────────────────────────────────────────────────────────────

const accessValidator = v.union(v.literal("team"), v.literal("self"));
const statusValidator = v.union(v.literal("pending"), v.literal("in_progress"), v.literal("completed"), v.literal("cancelled"));
const priorityValidator = v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"));
const COUNT_FIELDS = { open: v.number(), overdue: v.number(), dueToday: v.number(), noDueDate: v.number() };
const countsValidator = v.object(COUNT_FIELDS);

export const myTasksReturns = v.object({
  view: v.literal("mine"),
  access: accessValidator,
  now: v.number(),
  /** O dia local da conta em que `now` cai. */
  today: v.string(),
  /** Fuso da conta: a tela escreve a hora e o dia do prazo nele, o mesmo que separa "hoje" de "próximas". */
  timeZone: v.optional(v.string()),
  memberId: v.id("teamMembers"),
  counts: countsValidator,
  /** Até 5 atrasadas, 5 de hoje e 5 próximas; o resto está na tela de Tarefas. */
  items: v.array(
    v.object({
      taskId: v.id("tasks"),
      title: v.string(),
      dueDate: v.number(),
      priority: priorityValidator,
      status: statusValidator,
      bucket: v.union(v.literal("overdue"), v.literal("today"), v.literal("upcoming")),
    }),
  ),
  /** Há mais tarefas do que a leitura alcança: os números são "pelo menos". */
  truncated: v.boolean(),
});

export const taskTeamReturns = v.object({
  view: v.literal("team"),
  access: v.literal("team"),
  now: v.number(),
  today: v.string(),
  rows: v.array(
    v.object({
      memberId: v.id("teamMembers"),
      name: v.string(),
      type: v.union(v.literal("human"), v.literal("ai")),
      /** Saiu da equipe (ou está inativa) e ainda tem tarefa aberta. */
      removed: v.boolean(),
      ...COUNT_FIELDS,
    }),
  ),
  unassigned: countsValidator,
  totals: countsValidator,
  median: v.union(v.null(), v.object({ people: v.number(), open: v.number(), overdue: v.number() })),
  truncated: v.object({ due: v.boolean(), open: v.boolean(), people: v.boolean() }),
});

export const taskPeriodReturns = v.object({
  view: v.literal("period"),
  access: accessValidator,
  fromDay: v.string(),
  toDay: v.string(),
  days: v.array(v.object({ day: v.string(), created: v.number(), completed: v.number() })),
  created: v.number(),
  completed: v.number(),
  onTime: v.number(),
  late: v.number(),
  noDueDate: v.number(),
  medianMs: v.union(v.number(), v.null()),
  /** Só para quem vê a equipe. */
  byKind: v.union(v.null(), v.object({ human: v.number(), ai: v.number(), unassigned: v.number() })),
  truncated: v.object({ created: v.boolean(), completed: v.boolean() }),
});

const toCounts = (c: TaskCounts): Infer<typeof countsValidator> => ({ open: c.open, overdue: c.overdue, dueToday: c.dueToday, noDueDate: c.noDueDate });

// ── Entrada ─────────────────────────────────────────────────────────────────

type Viewer = { me: Doc<"teamMembers">; access: Exclude<TeamReportAccess, "none"> };

/** O que vale para a tela e para quem chega sem JWT: acesso aos relatórios e leitura de tarefas. */
function viewerOf(me: Doc<"teamMembers">): Viewer {
  const access = teamReportAccess(me);
  if (access === "none") throw new ConvexError(TEAM_FORBIDDEN);
  if (!hasPermission(resolvePermissions(me.role, me.permissions), "tasks", "view_own")) throw new ConvexError(TASK_REPORT_FORBIDDEN);
  return { me, access };
}

/** Env, relógio (quando há), vínculo e acesso, nesta ordem: com a env desligada nada é lido. */
async function enter(ctx: QueryCtx, args: { organizationId: OrgId; now?: number }): Promise<Viewer> {
  if (!reportsV2Enabled(args.organizationId)) throw new ConvexError(TEAM_DISABLED);
  if (args.now !== undefined && !isValidSnapshotNow(args.now)) throw new ConvexError(SNAPSHOT_NOW_INVALID);
  return viewerOf(await requireAuth(ctx, args.organizationId));
}

/**
 * A porta da Carteira sobre tarefas já lidas. Conta inteira: nada a fazer. Leitor restrito: fica só com as em que
 * é responsável ANTES de perguntar à porta, então `canSeeTaskDoc` decide por `isOwnTask` e não lê lead nem contato.
 */
async function visibleTasks(ctx: QueryCtx, scope: MemberScope, docs: Doc<"tasks">[]): Promise<Doc<"tasks">[]> {
  if (scope.all) return docs;
  const own = docs.filter((doc) => readTaskAssignees(doc).includes(scope.memberId));
  const verdicts = await Promise.all(own.map((doc) => canSeeTaskDoc(ctx, scope, doc)));
  return own.filter((_, i) => verdicts[i]);
}

// ── Leitura ─────────────────────────────────────────────────────────────────

const toTask = (doc: Doc<"tasks">): ReportTask => ({
  id: doc._id,
  title: doc.title,
  status: doc.status,
  priority: doc.priority,
  dueDate: doc.dueDate,
  completedAt: doc.completedAt,
  createdAt: doc._creationTime,
  owners: readTaskAssignees(doc),
});

const toMember = (doc: Doc<"teamMembers">): ReportMember => ({ id: doc._id, name: doc.name, type: doc.type, revoked: isMembershipRevoked(doc) });

async function loadTimeZone(ctx: QueryCtx, organizationId: OrgId): Promise<string> {
  const org = await ctx.db.get(organizationId);
  return safeMetricsTimezone(org?.settings.timezone);
}

async function loadWindow(ctx: QueryCtx, organizationId: OrgId, now: number): Promise<DayWindow & { today: string; timeZone: string }> {
  const timeZone = await loadTimeZone(ctx, organizationId);
  const today = localDayHour(now, timeZone).day;
  const { start, end } = dayBounds(today, timeZone);
  return { now, today, timeZone, dayStart: start, dayEnd: end };
}

async function loadMembers(ctx: QueryCtx, organizationId: OrgId, budget: ReadBudget): Promise<{ members: ReportMember[]; truncated: boolean }> {
  const { rows, truncated } = await takeWithinBudget(
    budget,
    ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)),
    TASK_MEMBERS_CAP,
  );
  return { members: rows.map(toMember), truncated };
}

/** As abertas da conta em três faixas de prazo por status. O que mais importa (vencidas e de hoje) é lido primeiro e por inteiro até o teto. */
async function loadOpenTasks(ctx: QueryCtx, organizationId: OrgId, w: DayWindow, budget: ReadBudget) {
  const tasksOf = () => ctx.db.query("tasks");
  const byDue = (status: (typeof OPEN_STATUSES)[number]) =>
    [
      takeWithinBudget(
        taskBytes(budget, DUE_TASKS_CAP),
        tasksOf()
          .withIndex("by_organization_and_status_and_due_date", (q) =>
            q.eq("organizationId", organizationId).eq("status", status).gt("dueDate", undefined).lt("dueDate", w.dayEnd),
          )
          .order("desc"),
        DUE_TASKS_CAP,
      ),
      takeWithinBudget(
        taskBytes(budget, LATER_TASKS_CAP),
        tasksOf().withIndex("by_organization_and_status_and_due_date", (q) =>
          q.eq("organizationId", organizationId).eq("status", status).gte("dueDate", w.dayEnd),
        ),
        LATER_TASKS_CAP,
      ),
      takeWithinBudget(
        taskBytes(budget, NO_DATE_TASKS_CAP),
        tasksOf().withIndex("by_organization_and_status_and_due_date", (q) =>
          q.eq("organizationId", organizationId).eq("status", status).eq("dueDate", undefined),
        ),
        NO_DATE_TASKS_CAP,
      ),
    ] as const;
  const read = await Promise.all(OPEN_STATUSES.map((status) => Promise.all(byDue(status))));
  const tasks: Doc<"tasks">[] = [];
  const truncated = { due: false, open: false };
  for (const [due, later, noDate] of read) {
    tasks.push(...due.rows, ...later.rows, ...noDate.rows);
    if (due.truncated) truncated.due = true;
    if (later.truncated || noDate.truncated) truncated.open = true;
  }
  return { tasks, truncated };
}

/** As abertas em que a pessoa é a responsável principal, por índice: sem prazo primeiro, depois da mais antiga em diante. */
async function loadOwnTasks(ctx: QueryCtx, organizationId: OrgId, memberId: Id<"teamMembers">, budget: ReadBudget) {
  const read = await Promise.all(
    OPEN_STATUSES.map((status) =>
      takeWithinBudget(
        taskBytes(budget, OWN_TASKS_CAP),
        ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned_and_status_and_due_date", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", status),
          ),
        OWN_TASKS_CAP,
      ),
    ),
  );
  return { tasks: read.flatMap((page) => page.rows), truncated: read.some((page) => page.truncated) };
}

// ── Corpos (tela, REST, MCP e Copiloto) ─────────────────────────────────────

type NowArgs = { organizationId: OrgId; now: number };

async function myTasksFor(ctx: QueryCtx, { me, access }: Viewer, scope: MemberScope, { organizationId, now }: NowArgs): Promise<Infer<typeof myTasksReturns>> {
  const w = await loadWindow(ctx, organizationId, now);
  // As próprias pelo índice (completas até o teto); as da conta trazem as em que a pessoa é segunda responsável.
  const budget = newReadBudget();
  const [own, org] = await Promise.all([loadOwnTasks(ctx, organizationId, me._id, budget), loadOpenTasks(ctx, organizationId, w, budget)]);
  const byId = new Map<Id<"tasks">, ReportTask>();
  for (const doc of await visibleTasks(ctx, scope, [...own.tasks, ...org.tasks])) {
    const task = toTask(doc);
    if (isMine(task, me._id) && isOpenTask(task)) byId.set(task.id, task);
  }
  const mine = [...byId.values()];
  return {
    view: "mine",
    access,
    now,
    today: w.today,
    timeZone: w.timeZone,
    memberId: me._id,
    counts: toCounts(countTasks(mine, w)),
    items: myTaskItems(mine, w),
    truncated: own.truncated || org.truncated.due || org.truncated.open,
  };
}

async function taskTeamFor(ctx: QueryCtx, { access }: Viewer, scope: MemberScope, { organizationId, now }: NowArgs): Promise<Infer<typeof taskTeamReturns>> {
  // A tabela por pessoa é da conta inteira: leitor com carteira restrita nunca a recebe.
  if (access !== "team" || !scope.all) throw new ConvexError(TEAM_FORBIDDEN);
  const w = await loadWindow(ctx, organizationId, now);
  const budget = newReadBudget();
  const [people, open] = await Promise.all([loadMembers(ctx, organizationId, budget), loadOpenTasks(ctx, organizationId, w, budget)]);
  const team = buildTaskTeam(open.tasks.map(toTask), people.members, w);
  return {
    view: "team",
    access,
    now,
    today: w.today,
    rows: team.rows.map((r) => ({ memberId: r.id, name: r.name, type: r.type, removed: r.revoked, ...toCounts(r) })),
    unassigned: toCounts(team.unassigned),
    totals: toCounts(team.totals),
    median: team.median,
    truncated: { due: open.truncated.due, open: open.truncated.open, people: people.truncated || team.unknownOwners },
  };
}

type PeriodArgs = { organizationId: OrgId; fromDay: string; toDay: string };

async function taskPeriodFor(ctx: QueryCtx, viewer: Viewer, scope: MemberScope, { organizationId, fromDay, toDay }: PeriodArgs): Promise<Infer<typeof taskPeriodReturns>> {
  const { me } = viewer;
  // Com carteira restrita o período é sempre o das próprias tarefas, qualquer que seja o acesso aos relatórios.
  const access = scope.all ? viewer.access : ("self" as const);
  const timeZone = await loadTimeZone(ctx, organizationId);
  const range = resolvePeriod(fromDay, toDay, timeZone);
  const budget = newReadBudget();
  const [created, completed, people] = await Promise.all([
    takeWithinBudget(
      taskBytes(budget, PERIOD_TASKS_CAP),
      ctx.db
        .query("tasks")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId).gte("_creationTime", range.start).lt("_creationTime", range.end))
        .order("desc"),
      PERIOD_TASKS_CAP,
    ),
    takeWithinBudget(
      taskBytes(budget, PERIOD_TASKS_CAP),
      ctx.db
        .query("tasks")
        .withIndex("by_organization_and_completed_at", (q) =>
          q.eq("organizationId", organizationId).gte("completedAt", range.start).lt("completedAt", range.end),
        )
        .order("desc"),
      PERIOD_TASKS_CAP,
    ),
    access === "team" ? loadMembers(ctx, organizationId, budget) : null,
  ]);
  const visible = async (page: { rows: Doc<"tasks">[] }) => {
    const tasks = (await visibleTasks(ctx, scope, page.rows)).map(toTask);
    return access === "team" ? tasks : tasks.filter((task) => isMine(task, me._id));
  };
  const [createdTasks, completedTasks] = await Promise.all([visible(created), visible(completed)]);
  const days = Array.from({ length: range.days }, (_, i) => addLocalDays(range.fromDay, i));
  const period = buildTaskPeriod(
    { created: createdTasks, completed: completedTasks, members: people && !people.truncated ? people.members : null },
    days,
    timeZone,
  );
  return {
    view: "period",
    access,
    fromDay: range.fromDay,
    toDay: range.toDay,
    days: period.days,
    created: period.created,
    completed: period.completed,
    onTime: period.onTime,
    late: period.late,
    noDueDate: period.noDueDate,
    medianMs: period.medianMs,
    byKind: period.byKind,
    truncated: { created: created.truncated, completed: completed.truncated },
  };
}

// ── Consultas ───────────────────────────────────────────────────────────────

/** Cartão "Minhas tarefas": as abertas em que quem lê é responsável (principal ou não). */
export const getMine = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: myTasksReturns,
  handler: async (ctx, args) => {
    const viewer = await enter(ctx, args);
    return await myTasksFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), args);
  },
});

/** Cartão "Tarefas da equipe": abertas, atrasadas e de hoje por pessoa e agente de IA, e as sem responsável. Só "team". */
export const getTeam = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: taskTeamReturns,
  handler: async (ctx, args) => {
    const viewer = await enter(ctx, args);
    return await taskTeamFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), args);
  },
});

/** Cartão "Tarefas no período": criadas e concluídas por dia (dias LOCAIS da conta, até 92), prazo e tempo até concluir. */
export const getPeriod = query({
  args: { organizationId: v.id("organizations"), fromDay: v.string(), toDay: v.string() },
  returns: taskPeriodReturns,
  handler: async (ctx, args) => {
    const viewer = await enter(ctx, args);
    return await taskPeriodFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), args);
  },
});

// ── Leitura fora da tela (REST, MCP e Copiloto) ─────────────────────────────

export type TaskReportRequest = {
  organizationId: OrgId;
  /** O membro da chave de API ou o dono da conversa com o Copiloto. */
  actorMemberId: Id<"teamMembers">;
  /** A chave ou sessão tem `reports:full`: agente sem isso não vê a equipe (a mesma trava de `team.readTeamReport`). */
  keyReportsFull: boolean;
  /** A chave age como agente (`lib/agentActor.isAgentActor`). Membro IA é sempre agente, com ou sem isto. */
  agentActor?: boolean;
  /** `tasks`: a equipe agora (quem só vê o próprio recebe as suas). `tasks_period`: o período. */
  view: "tasks" | "tasks_period";
  /** Minuto cheio, do relógio de quem chama. */
  now: number;
  fromDay?: string;
  toDay?: string;
};

/** O que `getTeam` (ou `getMine`, para quem só vê o próprio) e `getPeriod` devolvem, para um ator sem JWT. */
export async function readTaskReport(ctx: QueryCtx, args: TaskReportRequest) {
  const { organizationId, actorMemberId, now } = args;
  if (!reportsV2Enabled(organizationId)) throw new ConvexError(TEAM_DISABLED);
  if (!isValidSnapshotNow(now)) throw new ConvexError(SNAPSHOT_NOW_INVALID);
  const me = await ctx.db.get(actorMemberId);
  if (!me || me.organizationId !== organizationId || isMembershipRevoked(me)) throw new ConvexError(TEAM_FORBIDDEN);
  // Agente só vê a equipe com `reports:full` na CHAVE. Sem isso, a pessoa da chave recebe as suas; membro IA, recusa.
  const narrowed = !args.keyReportsFull && (me.type === "ai" || args.agentActor === true);
  if (narrowed && me.type === "ai") throw new ConvexError(TEAM_FORBIDDEN);
  const granted = viewerOf(me);
  const viewer: Viewer = narrowed ? { me, access: "self" } : granted;
  const scope = await loadMemberScope(ctx, me);
  if (args.view === "tasks_period") {
    return await taskPeriodFor(ctx, viewer, scope, { organizationId, fromDay: args.fromDay ?? "", toDay: args.toDay ?? "" });
  }
  return viewer.access === "team" && scope.all
    ? await taskTeamFor(ctx, viewer, scope, { organizationId, now })
    : await myTasksFor(ctx, viewer, scope, { organizationId, now });
}

export const internalGetTaskReport = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    keyReportsFull: v.boolean(),
    agentActor: v.optional(v.boolean()),
    view: v.union(v.literal("tasks"), v.literal("tasks_period")),
    now: v.number(),
    fromDay: v.optional(v.string()),
    toDay: v.optional(v.string()),
  },
  returns: v.union(myTasksReturns, taskTeamReturns, taskPeriodReturns),
  handler: async (ctx, args) => readTaskReport(ctx, args),
});
