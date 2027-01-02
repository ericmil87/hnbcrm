import { ConvexError, v } from "convex/values";
import { resolveEntityNotifications, resolveTaskNotifications } from "./lib/notificationResolve";
import { query, mutation, internalQuery, internalMutation, type QueryCtx, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAuth, isActiveMemberOf, assertAssignableMember } from "./lib/auth";
import { batchGet } from "./lib/batchGet";
import { apiMemberCard, apiMemberCards, colleagueCard, colleagueCards } from "./lib/memberView";
import { buildAuditDescription } from "./lib/auditDescription";
import { createNotification, filterMembersOfOrg, orgTimeZone } from "./lib/notify";
import { scheduleSafetyNetEmail } from "./lib/notificationChannels";
import { notificationCopy } from "./lib/notificationCopy";
import type { UiLocale } from "./lib/uiLocale";
import { buildTaskSearchText } from "./lib/taskSearchText";
import { parseCursor, buildCursorFromCreationTime, paginateResults, parseDueCursor, buildDueCursor } from "./lib/cursor";
import { appUrl as resolveAppUrl } from "./lib/appUrl";
import { cronsDisabled } from "./lib/cronGuard";
// Núcleo compartilhado (lib/ para não criar ciclo com o follow-up da IA).
import {
  ORDER_STEP,
  applyTaskCompletion,
  snoozeTaskCore,
  defaultColumnForProject,
  doneColumnForProject,
  generateNextRecurrenceSafely,
  nextOrderInColumn,
  readTaskAssignees as readAssignees,
  scheduleDueReminder,
  schedulePreDueReminder,
  notifyNewAssignees,
} from "./lib/taskOps";
import {
  assertNoActiveFollowUpForRecurrence,
  followUpForTask,
  resolveFollowUpForDeletedTask,
  syncFollowUpForTask,
} from "./lib/followUpOps";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { isOwnTask, type MemberScope } from "./lib/memberScope";
import {
  CONTACT_NOT_FOUND,
  LEAD_NOT_FOUND,
  assertTaskAccess,
  canSeeContactId,
  canSeeConversationId,
  canSeeLeadId,
  canSeeTaskDoc,
  loadMemberScope,
} from "./lib/memberScopeDb";
import { decodeSyncCursor, pageUpdatedSince } from "./lib/syncUpdated";
import { restActorScope } from "./lib/memberScopeRest";
import { assertCanEditRecord, assertCanWriteCategory, isTaskOfMember } from "./lib/recordAccess";
import { permissionsValidator } from "./schema";
import { seesNoTasks, type Permissions } from "./lib/permissions";
import { sortMyTasks } from "./lib/dashboardOverview";

// Caminho indexado por responsável primário: cobre TODAS as tasks onde o membro
// é o assignedTo. A membership secundária (`assigneeIds`) não tem índice — vem
// da varredura org-scoped abaixo, que é limitada por definição.
const ASSIGNEE_INDEX_LIMIT = 500;
const ORG_SCAN_LIMIT = 1000;
// Janela da org por status em `internalGetOverdueTasks` (restrito). Menor que `ORG_SCAN_LIMIT`
// porque são 3 status lidos por página; o avanço continua garantido (o cursor vai até a última
// linha da janela cheia, ≥ 1 linha à frente), ao custo de páginas vazias com `hasMore: true`
// quando a janela inteira é de tarefas de outros membros.
const OVERDUE_ORG_SCAN_LIMIT = 500;

// Teto da contagem de comentários em getTask (acima disso a UI mostra "100+").
const COMMENT_COUNT_CAP = 100;

function dedupeIds<T extends string>(ids: T[]): T[] {
  return [...new Set(ids)];
}

function appUrl(): string {
  return resolveAppUrl();
}

function taskDeepLink(taskId: Id<"tasks">): string {
  return `${appUrl()}/app/tarefas?task=${taskId}`;
}

function formatDate(ts?: number): string | undefined {
  return ts ? new Date(ts).toLocaleDateString("pt-BR") : undefined;
}

// ===== Helpers: projeto / colunas =====

async function validateProject(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  projectId: Id<"taskProjects">
): Promise<Doc<"taskProjects">> {
  const project = await ctx.db.get(projectId);
  if (!project || project.organizationId !== organizationId) throw new Error("Projeto não encontrado");
  return project;
}

async function validateColumn(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  columnId: Id<"taskColumns">,
  projectId?: Id<"taskProjects">
): Promise<Doc<"taskColumns">> {
  const column = await ctx.db.get(columnId);
  if (!column || column.organizationId !== organizationId) throw new Error("Coluna não encontrada");
  if (projectId && column.projectId !== projectId) {
    throw new Error("A coluna não pertence ao projeto informado");
  }
  return column;
}

// ===== Helpers: hierarquia, dependências, responsáveis =====

async function validateParentTask(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  taskId: Id<"tasks"> | null,
  parentTaskId: Id<"tasks">,
  scope?: MemberScope
): Promise<void> {
  if (taskId && parentTaskId === taskId) {
    throw new Error("Uma tarefa não pode ser subtarefa dela mesma");
  }
  const parent = await ctx.db.get(parentTaskId);
  if (!parent || parent.organizationId !== organizationId) {
    throw new Error("Tarefa-pai não encontrada");
  }
  // Carteira: tarefa-pai oculta = o mesmo erro de uma inexistente.
  if (scope && !scope.all && !(await canSeeTaskDoc(ctx, scope, parent))) {
    throw new Error("Tarefa-pai não encontrada");
  }
  // Sobe a cadeia de ancestrais: a própria task não pode aparecer nela.
  let cursor: Id<"tasks"> | undefined = parent.parentTaskId;
  let depth = 0;
  while (cursor && depth < 50) {
    if (taskId && cursor === taskId) {
      throw new Error("Uma subtarefa não pode ser ancestral dela mesma");
    }
    const node: Doc<"tasks"> | null = await ctx.db.get(cursor);
    if (!node) break;
    cursor = node.parentTaskId;
    depth++;
  }
}

async function normalizeBlockedBy(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  taskId: Id<"tasks"> | null,
  blockedBy: Id<"tasks">[],
  scope?: MemberScope,
  alreadyLinked: Id<"tasks">[] = []
): Promise<Id<"tasks">[]> {
  const unique = dedupeIds(blockedBy).filter((id) => id !== taskId);
  for (const id of unique) {
    const blocker = await ctx.db.get(id);
    if (!blocker || blocker.organizationId !== organizationId) {
      throw new Error("Tarefa bloqueadora não encontrada");
    }
    // Carteira: bloqueadora oculta = o mesmo erro de uma inexistente (a que já estava ligada segue).
    if (scope && !scope.all && !alreadyLinked.includes(id) && !(await canSeeTaskDoc(ctx, scope, blocker))) {
      throw new Error("Tarefa bloqueadora não encontrada");
    }
  }
  return unique;
}

// `alreadyAssigned`: quem JÁ era responsável passa só pela checagem de org —
// editar o título de uma tarefa cujo responsável foi removido reenvia a lista
// inteira, e isso não pode falhar. Removido só não entra como responsável NOVO.
async function normalizeAssignees(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  memberIds: Id<"teamMembers">[],
  alreadyAssigned: Id<"teamMembers">[] = []
): Promise<Id<"teamMembers">[]> {
  const unique = dedupeIds(memberIds);
  for (const id of unique) {
    if (alreadyAssigned.includes(id)) {
      const member = await ctx.db.get(id);
      if (!member || member.organizationId !== organizationId) {
        throw new Error("Responsável não encontrado nesta organização");
      }
      continue;
    }
    await assertAssignableMember(ctx, organizationId, id);
  }
  return unique;
}

async function normalizeLabelIds(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  labelIds: Id<"taskLabels">[]
): Promise<Id<"taskLabels">[]> {
  const unique = dedupeIds(labelIds);
  for (const id of unique) {
    const label = await ctx.db.get(id);
    if (!label || label.organizationId !== organizationId) {
      throw new Error("Label não encontrada nesta organização");
    }
  }
  return unique;
}

// searchText inclui nomes de labels + nome do projeto (resolvidos na escrita).
async function resolveSearchExtras(
  ctx: QueryCtx | MutationCtx,
  opts: { labelIds?: Id<"taskLabels">[]; projectId?: Id<"taskProjects"> }
): Promise<{ labelNames: string[]; projectName?: string }> {
  const labels = await Promise.all((opts.labelIds ?? []).map((id) => ctx.db.get(id)));
  const project = opts.projectId ? await ctx.db.get(opts.projectId) : null;
  return {
    labelNames: labels.filter((l): l is Doc<"taskLabels"> => l != null).map((l) => l.name),
    projectName: project?.name,
  };
}

/**
 * Fluxo único de conclusão. O corpo mora em `lib/taskOps.ts` (o follow-up da
 * IA conclui a tarefa que ela mesma criou, e importar `tasks.ts` de lá fecharia
 * um ciclo de módulos); aqui fica o wrapper que também sincroniza o follow-up:
 * tarefa concluída por um HUMANO desarma a execução automática.
 */
async function applyCompletion(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  actor: Doc<"teamMembers">,
  now: number,
  placement?: { columnId: Id<"taskColumns">; order: number }
): Promise<void> {
  await applyTaskCompletion(ctx, task, actor, now, placement);
  await syncFollowUpForTask(ctx, task._id);
}

// Antes de deletar: órfã as subtarefas e limpa as tasks de dependências alheias.
// Recebe o LOTE inteiro para que o bulk delete faça uma varredura de org só
// (uma por task deletada custava 50 varreduras num lote de 50).
async function unlinkTaskReferences(ctx: MutationCtx, tasks: Doc<"tasks">[]): Promise<void> {
  if (tasks.length === 0) return;
  const now = Date.now();
  const deleted = new Set<Id<"tasks">>(tasks.map((t) => t._id));

  for (const task of tasks) {
    const children = await ctx.db
      .query("tasks")
      .withIndex("by_parent_task", (q) => q.eq("parentTaskId", task._id))
      .collect();
    for (const child of children) {
      if (deleted.has(child._id)) continue;
      await ctx.db.patch(child._id, { parentTaskId: undefined, updatedAt: now });
    }
  }

  const organizationIds = [...new Set(tasks.map((t) => t.organizationId))];
  for (const organizationId of organizationIds) {
    const orgTasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .take(2000);
    for (const other of orgTasks) {
      if (deleted.has(other._id)) continue;
      if (!other.blockedBy?.some((id) => deleted.has(id))) continue;
      await ctx.db.patch(other._id, {
        blockedBy: other.blockedBy.filter((id) => !deleted.has(id)),
        updatedAt: now,
      });
    }
  }
}

// ===== Helpers: tasks de um responsável (primário + secundário) =====

type ActiveStatus = "pending" | "in_progress";
const ACTIVE_STATUSES: ActiveStatus[] = ["pending", "in_progress"];

// Tasks ativas da org (varredura limitada — base dos contadores agregados).
async function scanActiveOrgTasks(
  ctx: QueryCtx,
  organizationId: Id<"organizations">
): Promise<Doc<"tasks">[]> {
  const pages = await Promise.all(
    ACTIVE_STATUSES.map((status) =>
      ctx.db
        .query("tasks")
        .withIndex("by_organization_and_status", (q) =>
          q.eq("organizationId", organizationId).eq("status", status)
        )
        .take(ORG_SCAN_LIMIT)
    )
  );
  return pages.flat();
}

// União do caminho indexado (responsável primário) com a membership secundária
// encontrada na varredura, deduplicada por id.
function mergeAssigneeTasks(
  memberId: Id<"teamMembers">,
  indexed: Doc<"tasks">[],
  scanned: Doc<"tasks">[]
): Doc<"tasks">[] {
  const byId = new Map<Id<"tasks">, Doc<"tasks">>();
  for (const task of indexed) byId.set(task._id, task);
  for (const task of scanned) {
    if (readAssignees(task).includes(memberId)) byId.set(task._id, task);
  }
  return [...byId.values()];
}

// Tasks ativas do membro (recebe a varredura da org já feita pelo chamador).
async function collectMyActiveTasks(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  memberId: Id<"teamMembers">,
  orgActive: Doc<"tasks">[]
): Promise<Doc<"tasks">[]> {
  const indexed = (
    await Promise.all(
      ACTIVE_STATUSES.map((status) =>
        ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned_and_status", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", status)
          )
          .take(ASSIGNEE_INDEX_LIMIT)
      )
    )
  ).flat();

  return mergeAssigneeTasks(memberId, indexed, orgActive);
}

// Variante para a API REST: qualquer status (ou todos).
async function collectTasksForAssignee(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  memberId: Id<"teamMembers">,
  status?: Doc<"tasks">["status"]
): Promise<Doc<"tasks">[]> {
  const indexed = status
    ? await ctx.db
        .query("tasks")
        .withIndex("by_organization_and_assigned_and_status", (q) =>
          q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", status)
        )
        .take(ASSIGNEE_INDEX_LIMIT)
    : await ctx.db
        .query("tasks")
        .withIndex("by_organization_and_assigned", (q) =>
          q.eq("organizationId", organizationId).eq("assignedTo", memberId)
        )
        .take(ASSIGNEE_INDEX_LIMIT);

  const scanned = status
    ? await ctx.db
        .query("tasks")
        .withIndex("by_organization_and_status", (q) =>
          q.eq("organizationId", organizationId).eq("status", status)
        )
        .take(ORG_SCAN_LIMIT)
    : await ctx.db
        .query("tasks")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .take(ORG_SCAN_LIMIT);

  return mergeAssigneeTasks(memberId, indexed, scanned);
}

// Enriquecimento padrão de listas de tasks (assignees múltiplos + labels + relações).
async function enrichTasks(ctx: QueryCtx, tasks: Doc<"tasks">[]) {
  const memberIds: (string | undefined)[] = [];
  const labelIds: string[] = [];
  for (const task of tasks) {
    memberIds.push(task.assignedTo);
    for (const id of readAssignees(task)) memberIds.push(id);
    for (const id of task.labelIds ?? []) labelIds.push(id);
  }

  const [memberMap, leadMap, contactMap, labelMap] = await Promise.all([
    batchGet(ctx.db, memberIds).then(colleagueCards),
    batchGet(ctx.db, tasks.map((t) => t.leadId)),
    batchGet(ctx.db, tasks.map((t) => t.contactId)),
    batchGet(ctx.db, labelIds),
  ]);

  return tasks.map((task) => ({
    ...task,
    assignee: task.assignedTo ? memberMap.get(task.assignedTo) ?? null : null,
    assignees: readAssignees(task).map((id) => memberMap.get(id)).filter(Boolean),
    labels: (task.labelIds ?? [])
      .map((id) => labelMap.get(id))
      .filter(Boolean)
      .map((l: any) => ({ _id: l._id, name: l.name, color: l.color })),
    lead: task.leadId ? leadMap.get(task.leadId) ?? null : null,
    contact: task.contactId ? contactMap.get(task.contactId) ?? null : null,
  }));
}

// ===== Carteira por responsável (módulo memberScope) =====
// Regra e porta em `lib/memberScope.ts` / `lib/memberScopeDb.ts`. Com o módulo desligado, ou para
// admin/gerente/IA, `scope.all` e nada aqui roda (nem lê).

type RestrictedScope = Extract<MemberScope, { all: false }>;

function memo<K, V>(cache: Map<K, Promise<V>>, key: K, load: () => Promise<V>): Promise<V> {
  let hit = cache.get(key);
  if (!hit) {
    hit = load();
    cache.set(key, hit);
  }
  return hit;
}

/**
 * `canSeeTaskDoc` com memória por lead/contato: fora as tarefas próprias (decididas sem leitura),
 * o veredito só depende do lead (ou, sem lead, do contato), então tarefas do mesmo lead leem uma vez.
 */
function taskVisibility(ctx: QueryCtx, scope: MemberScope) {
  const cache = new Map<string, Promise<boolean>>();
  return (task: Doc<"tasks">): Promise<boolean> => {
    if (scope.all || isOwnTask(scope, task)) return Promise.resolve(true);
    const key = task.leadId ? `l:${task.leadId}` : task.contactId ? `c:${task.contactId}` : "none";
    return memo(cache, key, () => canSeeTaskDoc(ctx, scope, task));
  };
}

async function filterVisibleTasks(ctx: QueryCtx, scope: MemberScope, tasks: Doc<"tasks">[]): Promise<Doc<"tasks">[]> {
  if (scope.all) return tasks;
  const sees = taskVisibility(ctx, scope);
  const verdicts = await Promise.all(tasks.map(sees));
  return tasks.filter((_, i) => verdicts[i]);
}

/**
 * Tarefa visível ao membro restrito SÓ por ser dele (responsável/criador, ex.: delegada pelo admin)
 * mas com lead/contato fora da carteira: o documento do lead/contato sai como `null` (o id cru fica
 * na tarefa; abrir o lead dá "não encontrado"). Decisão: `null` e não `{_id, title}`, porque o título
 * do lead costuma ser o nome do cliente — delegar uma tarefa não pode virar canal de vazamento.
 * Só mexe nas chaves `lead`/`contact` que a linha já tem.
 */
async function stripForeignRelations<T extends { leadId?: Id<"leads">; contactId?: Id<"contacts"> }>(
  ctx: QueryCtx,
  scope: MemberScope,
  rows: T[],
): Promise<T[]> {
  if (scope.all) return rows;
  const leads = new Map<string, Promise<boolean>>();
  const contacts = new Map<string, Promise<boolean>>();
  return await Promise.all(
    rows.map(async (row) => {
      const out: Record<string, unknown> = { ...row };
      if (row.leadId && "lead" in out && !(await memo(leads, row.leadId, () => canSeeLeadId(ctx, scope, row.leadId!)))) {
        out.lead = null;
      }
      if (
        row.contactId &&
        "contact" in out &&
        !(await memo(contacts, row.contactId, () => canSeeContactId(ctx, scope, row.contactId!)))
      ) {
        out.contact = null;
      }
      return out as T;
    }),
  );
}

/**
 * Tarefas PRÓPRIAS do membro restrito (responsável principal/secundário ou criador) para as listas
 * GLOBAIS. Principal: por índice (`by_organization_and_assigned[_and_status]`, teto
 * `ASSIGNEE_INDEX_LIMIT`, como `getMyTasks`). Secundário (`assigneeIds`) e "criei e deleguei" não
 * têm índice: saem da MESMA varredura limitada da org que `getMyTasks`/`collectTasksForAssignee`
 * usam (as mais recentes, teto `ORG_SCAN_LIMIT`), filtrada por `isOwnTask` — lê um conjunto limitado
 * da org e devolve só as linhas dele. Simplificação documentada: tarefa de um lead dele que é de
 * OUTRO responsável (ex.: follow-up da IA) não entra aqui (`tasks` não tem índice por número); ela
 * aparece por lead/contato (`getTasksByLead`, painel) e por id.
 */
async function collectOwnTasks(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  scope: RestrictedScope,
  status?: Doc<"tasks">["status"],
): Promise<Doc<"tasks">[]> {
  const memberId = scope.memberId;
  const [indexed, scanned] = await Promise.all([
    status
      ? ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned_and_status", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", status),
          )
          .order("desc")
          .take(ASSIGNEE_INDEX_LIMIT)
      : ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", memberId),
          )
          .order("desc")
          .take(ASSIGNEE_INDEX_LIMIT),
    status
      ? ctx.db
          .query("tasks")
          .withIndex("by_organization_and_status", (q) =>
            q.eq("organizationId", organizationId).eq("status", status),
          )
          .order("desc")
          .take(ORG_SCAN_LIMIT)
      : ctx.db
          .query("tasks")
          .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
          .order("desc")
          .take(ORG_SCAN_LIMIT),
  ]);
  const byId = new Map<Id<"tasks">, Doc<"tasks">>();
  for (const task of indexed) byId.set(task._id, task);
  for (const task of scanned) if (isOwnTask(scope, task)) byId.set(task._id, task);
  return [...byId.values()].sort((a, b) => b._creationTime - a._creationTime);
}

// A API REST/MCP passa ids de task crus (o membro vem da API key): a task TEM
// que ser da org de quem age, senão um tenant alcança as tasks do outro por id.
async function requireTaskOfMember(
  ctx: MutationCtx,
  taskId: Id<"tasks">,
  member: Doc<"teamMembers">
): Promise<Doc<"tasks">> {
  const task = await ctx.db.get(taskId);
  if (!task || task.organizationId !== member.organizationId) throw new Error("Task not found");
  return task;
}

// Página da API REST: resolve as relações rasas (assignee/lead/contact).
async function withTaskRelations(
  ctx: QueryCtx,
  tasks: Doc<"tasks">[],
  nextCursor: string | null,
  hasMore: boolean,
  withMemberEmail?: boolean
) {
  const [assigneeMap, leadMap, contactMap] = await Promise.all([
    batchGet(ctx.db, tasks.map(t => t.assignedTo)).then((m) => apiMemberCards(m, withMemberEmail)),
    batchGet(ctx.db, tasks.map(t => t.leadId)),
    batchGet(ctx.db, tasks.map(t => t.contactId)),
  ]);

  return {
    tasks: tasks.map(task => ({
      ...task,
      assignee: task.assignedTo ? assigneeMap.get(task.assignedTo) ?? null : null,
      lead: task.leadId ? leadMap.get(task.leadId) ?? null : null,
      contact: task.contactId ? contactMap.get(task.contactId) ?? null : null,
    })),
    nextCursor,
    hasMore,
  };
}

// Shared validators
const taskTypeValidator = v.union(v.literal("task"), v.literal("reminder"));
const taskStatusValidator = v.union(v.literal("pending"), v.literal("in_progress"), v.literal("completed"), v.literal("cancelled"));
const taskPriorityValidator = v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"));
const activityTypeValidator = v.union(
  v.literal("todo"), v.literal("call"), v.literal("email"),
  v.literal("follow_up"), v.literal("meeting"), v.literal("research")
);
const recurrenceValidator = v.object({
  pattern: v.union(v.literal("daily"), v.literal("weekly"), v.literal("biweekly"), v.literal("monthly")),
  endDate: v.optional(v.number()),
  lastGeneratedAt: v.optional(v.number()),
});
const checklistItemValidator = v.object({
  id: v.string(),
  title: v.string(),
  completed: v.boolean(),
});

// Priority order for sorting
const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

// ===== Public Queries =====

// Get tasks with filters
export const getTasks = query({
  args: {
    organizationId: v.id("organizations"),
    status: v.optional(taskStatusValidator),
    priority: v.optional(taskPriorityValidator),
    assignedTo: v.optional(v.id("teamMembers")),
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    type: v.optional(taskTypeValidator),
    activityType: v.optional(activityTypeValidator),
    dueBefore: v.optional(v.number()),
    dueAfter: v.optional(v.number()),
    search: v.optional(v.string()),
    // P1: projeto / kanban / labels / multi-assignee
    projectId: v.optional(v.id("taskProjects")),
    columnId: v.optional(v.id("taskColumns")),
    labelIds: v.optional(v.array(v.id("taskLabels"))),
    assigneeId: v.optional(v.id("teamMembers")),
    sortBy: v.optional(v.string()),
    sortOrder: v.optional(v.union(v.literal("asc"), v.literal("desc"))),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    if (seesNoTasks(userMember)) return [];
    const scope = await loadMemberScope(ctx, userMember);

    const limit = args.limit ?? 200;

    // Carteira: lead/contato pedido fora da carteira = lista vazia (nunca lê as tarefas dele).
    if (!scope.all) {
      if (args.leadId && !(await canSeeLeadId(ctx, scope, args.leadId))) return [];
      if (args.contactId && !(await canSeeContactId(ctx, scope, args.contactId))) return [];
    }

    // Filtros P1 aplicados em JS (valem para os dois caminhos)
    const matchesP1Filters = (t: Doc<"tasks">) => {
      if (args.projectId && t.projectId !== args.projectId) return false;
      if (args.columnId && t.columnId !== args.columnId) return false;
      if (args.labelIds && args.labelIds.length > 0) {
        const labels = t.labelIds ?? [];
        if (!args.labelIds.some((id) => labels.includes(id))) return false;
      }
      if (args.assigneeId && !readAssignees(t).includes(args.assigneeId)) return false;
      return true;
    };

    // Full-text search path
    if (args.search) {
      let results = await ctx.db
        .query("tasks")
        .withSearchIndex("search_tasks", (q) =>
          q.search("searchText", args.search!).eq("organizationId", args.organizationId)
        )
        // Carteira: o membro restrito lê 3× (teto 600) e fica só com as visíveis (`canSeeTaskDoc`).
        // Limite de recall conhecido: numa org em que a busca casa muitas tarefas alheias, as dele
        // além dessa janela não aparecem (a busca não tem filtro por responsável).
        .take(scope.all ? limit : Math.min(limit * 3, 600));
      if (!scope.all) results = (await filterVisibleTasks(ctx, scope, results)).slice(0, limit);

      // Apply JS filters on search results
      if (args.status) results = results.filter(t => t.status === args.status);
      if (args.priority) results = results.filter(t => t.priority === args.priority);
      if (args.assignedTo) results = results.filter(t => t.assignedTo === args.assignedTo);
      if (args.type) results = results.filter(t => t.type === args.type);
      if (args.activityType) results = results.filter(t => t.activityType === args.activityType);
      if (args.leadId) results = results.filter(t => t.leadId === args.leadId);
      if (args.contactId) results = results.filter(t => t.contactId === args.contactId);
      results = results.filter(matchesP1Filters);

      return await stripForeignRelations(ctx, scope, await enrichTasks(ctx, results));
    }

    // Index-based query path — pick best index
    let tasks: Doc<"tasks">[];
    if (!scope.all && args.leadId) {
      // Lead da carteira (conferido acima): todas as tarefas dele são visíveis.
      tasks = await ctx.db.query("tasks").withIndex("by_lead", (idx) => idx.eq("leadId", args.leadId!)).order("desc").take(limit * 3);
    } else if (!scope.all && args.contactId) {
      tasks = await ctx.db.query("tasks").withIndex("by_contact", (idx) => idx.eq("contactId", args.contactId!)).order("desc").take(limit * 3);
      // Contato compartilhado: a tarefa do lead de um colega (leadId fora da carteira) sai, como no `getTask`.
      tasks = await filterVisibleTasks(ctx, scope, tasks);
    } else if (!scope.all) {
      // Lista global do membro restrito: só as PRÓPRIAS, por índice (nunca os ramos da org inteira).
      tasks = await collectOwnTasks(ctx, args.organizationId, scope, args.status);
    } else {
      let q;
      if (args.columnId) {
        q = ctx.db.query("tasks").withIndex("by_column", (idx) =>
          idx.eq("columnId", args.columnId!)
        );
      } else if (args.projectId) {
        q = ctx.db.query("tasks").withIndex("by_organization_and_project", (idx) =>
          idx.eq("organizationId", args.organizationId).eq("projectId", args.projectId!)
        );
      } else if (args.assignedTo && args.status) {
        q = ctx.db.query("tasks").withIndex("by_organization_and_assigned_and_status", (idx) =>
          idx.eq("organizationId", args.organizationId).eq("assignedTo", args.assignedTo!).eq("status", args.status!)
        );
      } else if (args.assignedTo) {
        q = ctx.db.query("tasks").withIndex("by_organization_and_assigned", (idx) =>
          idx.eq("organizationId", args.organizationId).eq("assignedTo", args.assignedTo!)
        );
      } else if (args.status) {
        q = ctx.db.query("tasks").withIndex("by_organization_and_status", (idx) =>
          idx.eq("organizationId", args.organizationId).eq("status", args.status!)
        );
      } else if (args.type) {
        q = ctx.db.query("tasks").withIndex("by_organization_and_type", (idx) =>
          idx.eq("organizationId", args.organizationId).eq("type", args.type!)
        );
      } else if (args.leadId) {
        q = ctx.db.query("tasks").withIndex("by_lead", (idx) =>
          idx.eq("leadId", args.leadId!)
        );
      } else if (args.contactId) {
        q = ctx.db.query("tasks").withIndex("by_contact", (idx) =>
          idx.eq("contactId", args.contactId!)
        );
      } else {
        q = ctx.db.query("tasks").withIndex("by_organization", (idx) =>
          idx.eq("organizationId", args.organizationId)
        );
      }

      tasks = await q.order("desc").take(limit * 3);
    }

    // `by_column` / `by_lead` / `by_contact` não são escopados por org — reforce aqui.
    tasks = tasks.filter(t => t.organizationId === args.organizationId);

    // Filtros restantes em JS (idempotentes quando o índice já cobriu o campo)
    if (args.status) tasks = tasks.filter(t => t.status === args.status);
    if (args.assignedTo) tasks = tasks.filter(t => t.assignedTo === args.assignedTo);
    if (args.type) tasks = tasks.filter(t => t.type === args.type);
    if (args.leadId) tasks = tasks.filter(t => t.leadId === args.leadId);
    if (args.contactId) tasks = tasks.filter(t => t.contactId === args.contactId);
    if (args.priority) tasks = tasks.filter(t => t.priority === args.priority);
    if (args.activityType) tasks = tasks.filter(t => t.activityType === args.activityType);
    if (args.dueBefore) tasks = tasks.filter(t => t.dueDate != null && t.dueDate <= args.dueBefore!);
    if (args.dueAfter) tasks = tasks.filter(t => t.dueDate != null && t.dueDate >= args.dueAfter!);
    tasks = tasks.filter(matchesP1Filters);

    // Sort
    if (args.sortBy === "dueDate") {
      tasks.sort((a, b) => {
        const da = a.dueDate ?? Infinity;
        const db = b.dueDate ?? Infinity;
        return args.sortOrder === "desc" ? db - da : da - db;
      });
    } else if (args.sortBy === "priority") {
      tasks.sort((a, b) => {
        const pa = PRIORITY_ORDER[a.priority] ?? 99;
        const pb = PRIORITY_ORDER[b.priority] ?? 99;
        return args.sortOrder === "desc" ? pb - pa : pa - pb;
      });
    } else if (args.sortBy === "order") {
      // Ordem manual do kanban
      tasks.sort((a, b) => {
        const oa = a.order ?? Infinity;
        const ob = b.order ?? Infinity;
        return args.sortOrder === "desc" ? ob - oa : oa - ob;
      });
    }

    tasks = tasks.slice(0, limit);

    return await stripForeignRelations(ctx, scope, await enrichTasks(ctx, tasks));
  },
});

// Widget "Próximas tarefas" do painel: só tarefas ABERTAS, em três faixas por
// status (pending, in_progress), todas pelo índice
// `by_organization_and_status_and_due_date`:
//   - futuras/de hoje: `dueDate >= now`, as mais próximas primeiro;
//   - atrasadas: `dueDate < now`, as MAIS RECENTES primeiro — numa org com
//     dezenas de atrasadas esquecidas (comum com follow-ups) as antigas nunca
//     expulsam as que vencem hoje/amanhã/na semana (era o defeito da 1ª versão,
//     uma faixa única `dueDate >= 0` ASC);
//   - sem prazo (campo ausente).
// Nada é cortado depois: até 3 × limit por status (default 50 → ≤ 300 docs,
// contra 600 do `getTasks` que o widget lia antes). O resultado sai ordenado
// por `dueDate` ASC com as sem prazo por último; o widget só filtra e agrupa.
// `now` vem do cliente ARREDONDADO (useRoundedNow, 15 min) — `Date.now()` em
// query quebra a reatividade, e um `now` vivo criaria uma assinatura por minuto.
export const UPCOMING_TASKS_DEFAULT_LIMIT = 50;
const UPCOMING_TASKS_MAX_LIMIT = 200;

/** Inteiro em [1, max]; ausente/NaN/Infinity = fallback. */
function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(limit)));
}

export const getUpcomingTasks = query({
  args: {
    organizationId: v.id("organizations"),
    now: v.number(),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    if (seesNoTasks(userMember)) return [];
    const scope = await loadMemberScope(ctx, userMember);
    const limit = clampLimit(args.limit, UPCOMING_TASKS_DEFAULT_LIMIT, UPCOMING_TASKS_MAX_LIMIT);
    const now = Number.isFinite(args.now) ? args.now : 0;

    const statuses = ["pending", "in_progress"] as const;
    if (!scope.all) {
      // Carteira: só as PRÓPRIAS (mesma fonte indexada da lista global), nas mesmas três faixas por status.
      const own = (await Promise.all(statuses.map((status) => collectOwnTasks(ctx, args.organizationId, scope, status)))).flat();
      const picked: Doc<"tasks">[] = [];
      for (const status of statuses) {
        const mine = own.filter((t) => t.status === status);
        picked.push(
          ...mine.filter((t) => t.dueDate !== undefined && t.dueDate >= now).sort((a, b) => a.dueDate! - b.dueDate!).slice(0, limit),
          ...mine.filter((t) => t.dueDate !== undefined && t.dueDate < now).sort((a, b) => b.dueDate! - a.dueDate!).slice(0, limit),
          ...mine.filter((t) => t.dueDate === undefined).slice(0, limit),
        );
      }
      picked.sort((a, b) => {
        if (a.dueDate === undefined && b.dueDate === undefined) return b._creationTime - a._creationTime;
        if (a.dueDate === undefined) return 1;
        if (b.dueDate === undefined) return -1;
        return a.dueDate - b.dueDate || a._creationTime - b._creationTime;
      });
      return await stripForeignRelations(ctx, scope, await enrichTasks(ctx, picked));
    }
    const batches = await Promise.all(
      statuses.flatMap((status) => [
        // Futuras e as de agora em diante, da mais próxima para a mais distante.
        ctx.db
          .query("tasks")
          .withIndex("by_organization_and_status_and_due_date", (q) =>
            q.eq("organizationId", args.organizationId).eq("status", status).gte("dueDate", now)
          )
          .order("asc")
          .take(limit),
        // Atrasadas (com prazo, antes de `now`), da mais recente para a mais antiga.
        ctx.db
          .query("tasks")
          .withIndex("by_organization_and_status_and_due_date", (q) =>
            q
              .eq("organizationId", args.organizationId)
              .eq("status", status)
              .gt("dueDate", undefined)
              .lt("dueDate", now)
          )
          .order("desc")
          .take(limit),
        // Sem prazo (campo ausente), as mais recentes primeiro.
        ctx.db
          .query("tasks")
          .withIndex("by_organization_and_status_and_due_date", (q) =>
            q.eq("organizationId", args.organizationId).eq("status", status).eq("dueDate", undefined)
          )
          .order("desc")
          .take(limit),
      ])
    );

    const tasks = batches.flat();
    tasks.sort((a, b) => {
      if (a.dueDate === undefined && b.dueDate === undefined) return b._creationTime - a._creationTime;
      if (a.dueDate === undefined) return 1;
      if (b.dueDate === undefined) return -1;
      return a.dueDate - b.dueDate || a._creationTime - b._creationTime;
    });
    return await enrichTasks(ctx, tasks);
  },
});

// Get single task by ID
export const getTask = query({
  args: { taskId: v.id("tasks") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return null;
    if (!(await isActiveMemberOf(ctx, task.organizationId))) return null;

    const userMember = await requireAuth(ctx, task.organizationId);
    if (seesNoTasks(userMember)) return null;
    const scope = await loadMemberScope(ctx, userMember);
    if (!(await canSeeTaskDoc(ctx, scope, task))) return null;

    const assigneeIds = readAssignees(task);

    const [assignee, lead, contact, creator, commentsCount, assignees, labels, project, column, subtasks, blockerDocs] =
      await Promise.all([
        task.assignedTo ? ctx.db.get(task.assignedTo) : null,
        task.leadId ? ctx.db.get(task.leadId) : null,
        task.contactId ? ctx.db.get(task.contactId) : null,
        ctx.db.get(task.createdBy),
        // Contagem capada: a UI mostra "100+" a partir do teto, então não vale
        // ler a thread inteira só para contar.
        ctx.db.query("taskComments")
          .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
          .take(COMMENT_COUNT_CAP + 1)
          .then(c => c.length),
        Promise.all(assigneeIds.map((id) => ctx.db.get(id))),
        Promise.all((task.labelIds ?? []).map((id) => ctx.db.get(id))),
        task.projectId ? ctx.db.get(task.projectId) : null,
        task.columnId ? ctx.db.get(task.columnId) : null,
        ctx.db.query("tasks")
          .withIndex("by_parent_task", (q) => q.eq("parentTaskId", args.taskId))
          .collect(),
        Promise.all((task.blockedBy ?? []).map((id) => ctx.db.get(id))),
      ]);

    // Carteira: bloqueadoras fora da carteira não mostram título; lead/contato fora dela saem `null`.
    const visibleBlockers = await filterVisibleTasks(
      ctx,
      scope,
      blockerDocs.filter((b): b is Doc<"tasks"> => b != null),
    );
    const [relations] = await stripForeignRelations(ctx, scope, [{ leadId: task.leadId, contactId: task.contactId, lead, contact }]);

    return {
      ...task,
      assignee: assignee ? colleagueCard(assignee) : null,
      lead: relations.lead,
      contact: relations.contact,
      creator: creator ? colleagueCard(creator) : null,
      commentsCount,
      assignees: assignees.filter((m): m is Doc<"teamMembers"> => m != null).map(colleagueCard),
      labels: labels
        .filter((l): l is Doc<"taskLabels"> => l != null)
        .map((l) => ({ _id: l._id, name: l.name, color: l.color })),
      project: project ? { _id: project._id, name: project.name, color: project.color } : null,
      column: column
        ? { _id: column._id, name: column.name, isDoneColumn: column.isDoneColumn ?? false }
        : null,
      subtaskProgress: {
        total: subtasks.length,
        completed: subtasks.filter((s) => s.status === "completed").length,
      },
      blockers: visibleBlockers.map((b) => ({ _id: b._id, title: b.title, status: b.status })),
    };
  },
});

// Subtarefas de uma task (hierarquia via parentTaskId) + progresso
export const getSubtasks = query({
  args: { taskId: v.id("tasks") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return { subtasks: [], total: 0, completed: 0 };

    const userMember = await requireAuth(ctx, task.organizationId);
    if (seesNoTasks(userMember)) return { subtasks: [], total: 0, completed: 0 };
    const scope = await loadMemberScope(ctx, userMember);
    // Carteira: tarefa-pai invisível = mesma resposta de tarefa inexistente.
    if (!(await canSeeTaskDoc(ctx, scope, task))) return { subtasks: [], total: 0, completed: 0 };

    // Conjunto COMPLETO (todas as filhas): o filtro da carteira depois não corta linha válida.
    const subtasks = await filterVisibleTasks(
      ctx,
      scope,
      await ctx.db
        .query("tasks")
        .withIndex("by_parent_task", (q) => q.eq("parentTaskId", args.taskId))
        .collect()
    );

    const enriched = await stripForeignRelations(ctx, scope, await enrichTasks(ctx, subtasks));

    return {
      subtasks: enriched,
      total: subtasks.length,
      completed: subtasks.filter((s) => s.status === "completed").length,
    };
  },
});

// Get my tasks (assigned to current user)
export const getMyTasks = query({
  // `now` (opcional, arredondado pelo cliente): sem relógio dentro da query. Bundle antigo do PWA
  // chama sem ele e recebe a ordem por prazo (`sortMyTasks` com relógio nulo).
  args: { organizationId: v.id("organizations"), now: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    if (seesNoTasks(userMember)) return [];

    const orgActive = await scanActiveOrgTasks(ctx, args.organizationId);
    const allTasks = await collectMyActiveTasks(
      ctx,
      args.organizationId,
      userMember._id,
      orgActive
    );

    // Ordem: atrasadas, depois as de hoje (dia do servidor, como `getTaskCounts`), depois prioridade.
    const clock =
      args.now !== undefined && Number.isFinite(args.now)
        ? {
            now: args.now,
            dayStart: new Date(args.now).setHours(0, 0, 0, 0),
            dayEnd: new Date(args.now).setHours(23, 59, 59, 999),
          }
        : null;
    const sorted = sortMyTasks(allTasks, clock);

    // Carteira: a lista já é só das dele; lead/contato fora da carteira (tarefa delegada) sai `null`.
    return await stripForeignRelations(ctx, await loadMemberScope(ctx, userMember), await enrichTasks(ctx, sorted));
  },
});

// Get tasks by lead
export const getTasksByLead = query({
  args: { leadId: v.id("leads") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) return [];

    const userMember = await requireAuth(ctx, lead.organizationId);
    if (seesNoTasks(userMember)) return [];
    // Carteira: lead fora da carteira = vazio; na carteira, todas as tarefas do lead são visíveis.
    if (!(await canSeeLeadId(ctx, await loadMemberScope(ctx, userMember), args.leadId))) return [];

    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_lead", (q) => q.eq("leadId", args.leadId))
      .order("desc")
      .take(200);

    const assigneeMap = colleagueCards(await batchGet(ctx.db, tasks.map(t => t.assignedTo)));

    return tasks.map(task => ({
      ...task,
      assignee: task.assignedTo ? assigneeMap.get(task.assignedTo) ?? null : null,
    }));
  },
});

// Get tasks by contact
export const getTasksByContact = query({
  args: { contactId: v.id("contacts") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return [];

    const userMember = await requireAuth(ctx, contact.organizationId);
    if (seesNoTasks(userMember)) return [];
    const scope = await loadMemberScope(ctx, userMember);
    if (!(await canSeeContactId(ctx, scope, args.contactId))) return [];

    let tasks = await ctx.db
      .query("tasks")
      .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
      .order("desc")
      .take(200);
    // Contato compartilhado: a tarefa do lead de um colega sai (a lista concorda com `getTask`).
    if (!scope.all) tasks = await filterVisibleTasks(ctx, scope, tasks);

    const assigneeMap = colleagueCards(await batchGet(ctx.db, tasks.map(t => t.assignedTo)));

    return tasks.map(task => ({
      ...task,
      assignee: task.assignedTo ? assigneeMap.get(task.assignedTo) ?? null : null,
    }));
  },
});

// Get task counts for sidebar badges / dashboard
export const getTaskCounts = query({
  args: {
    organizationId: v.id("organizations"),
    now: v.number(),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);

    const startOfDay = new Date(args.now).setHours(0, 0, 0, 0);
    const endOfDay = new Date(args.now).setHours(23, 59, 59, 999);

    // Agregados da org vêm da varredura limitada; o contador do próprio usuário
    // usa também o caminho indexado, para não sumir numa org grande.
    const allActive = await scanActiveOrgTasks(ctx, args.organizationId);
    const myTasks = await collectMyActiveTasks(
      ctx,
      args.organizationId,
      userMember._id,
      allActive
    );

    let overdue = 0;
    let dueToday = 0;
    let unassigned = 0;

    // Carteira: contadores da org viram os das tarefas PRÓPRIAS (as que a lista global mostra a ele:
    // responsável principal/secundário ou criador); `unassigned` = 0 (tarefa sem responsável é da org).
    const scope = await loadMemberScope(ctx, userMember);
    let counted = allActive;
    if (!scope.all) {
      const own = new Map<Id<"tasks">, Doc<"tasks">>();
      for (const task of myTasks) own.set(task._id, task);
      for (const task of allActive) if (isOwnTask(scope, task)) own.set(task._id, task);
      counted = [...own.values()];
    }

    for (const task of counted) {
      if (task.dueDate != null && task.dueDate < args.now && task.status !== "completed") {
        overdue++;
      }
      if (task.dueDate != null && task.dueDate >= startOfDay && task.dueDate <= endOfDay) {
        dueToday++;
      }
      if (scope.all && readAssignees(task).length === 0) {
        unassigned++;
      }
    }

    const myPending = myTasks.length;

    return { overdue, dueToday, myPending, unassigned };
  },
});

// Search tasks (full-text)
export const searchTasks = query({
  args: {
    organizationId: v.id("organizations"),
    searchText: v.string(),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    if (seesNoTasks(userMember)) return [];
    const scope = await loadMemberScope(ctx, userMember);
    const limit = args.limit ?? 50;

    let results = await ctx.db
      .query("tasks")
      .withSearchIndex("search_tasks", (q) =>
        q.search("searchText", args.searchText).eq("organizationId", args.organizationId)
      )
      // Carteira: o restrito lê 3× (teto 300) e fica só com as PRÓPRIAS. Limite de recall: as dele
      // além dessa janela de relevância não aparecem (a busca não filtra por responsável).
      .take(scope.all ? limit : Math.min(limit * 3, 300));
    if (!scope.all) results = results.filter((t) => isOwnTask(scope, t)).slice(0, limit);

    return await stripForeignRelations(ctx, scope, await enrichTasks(ctx, results));
  },
});

// ===== Public Mutations =====

// Create task
export const createTask = mutation({
  args: {
    organizationId: v.id("organizations"),
    title: v.string(),
    type: taskTypeValidator,
    priority: taskPriorityValidator,
    activityType: v.optional(activityTypeValidator),
    description: v.optional(v.string()),
    dueDate: v.optional(v.number()),
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    assignedTo: v.optional(v.id("teamMembers")),
    recurrence: v.optional(recurrenceValidator),
    checklist: v.optional(v.array(checklistItemValidator)),
    tags: v.optional(v.array(v.string())),
    // P1
    projectId: v.optional(v.id("taskProjects")),
    columnId: v.optional(v.id("taskColumns")),
    order: v.optional(v.number()),
    labelIds: v.optional(v.array(v.id("taskLabels"))),
    assigneeIds: v.optional(v.array(v.id("teamMembers"))),
    parentTaskId: v.optional(v.id("tasks")),
    blockedBy: v.optional(v.array(v.id("tasks"))),
    reminderMinutesBefore: v.optional(v.number()),
  },
  returns: v.id("tasks"),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    // P0-3: criar tarefa exige `tasks: edit_own` (a tarefa nasce do ator).
    assertCanWriteCategory({ member: userMember, category: "tasks" });

    // Carteira: vincular a um lead/contato exige vê-lo (mesmo "não encontrado" de um id inexistente).
    // Atribuir a um colega continua livre (delegar é normal); a leitura dele zera lead/contato alheios.
    const scope = await loadMemberScope(ctx, userMember);
    if (!scope.all) {
      if (args.leadId && !(await canSeeLeadId(ctx, scope, args.leadId))) throw new ConvexError(LEAD_NOT_FOUND);
      if (args.contactId && !(await canSeeContactId(ctx, scope, args.contactId))) throw new ConvexError(CONTACT_NOT_FOUND);
    }

    const now = Date.now();

    // Responsáveis: assigneeIds é a fonte, assignedTo o espelho (backfill nos dois sentidos)
    const assigneeIds = await normalizeAssignees(
      ctx,
      args.organizationId,
      args.assigneeIds ?? (args.assignedTo ? [args.assignedTo] : [])
    );
    const assignedTo = assigneeIds[0];

    // Projeto / coluna / ordem
    let projectId = args.projectId;
    let columnId = args.columnId;
    let order = args.order;
    if (projectId) await validateProject(ctx, args.organizationId, projectId);
    if (columnId) {
      const column = await validateColumn(ctx, args.organizationId, columnId, projectId);
      projectId = column.projectId;
    } else if (projectId) {
      const column = await defaultColumnForProject(ctx, projectId);
      columnId = column?._id;
    }
    if (columnId && order === undefined) {
      order = await nextOrderInColumn(ctx, columnId);
    }

    if (args.parentTaskId) {
      await validateParentTask(ctx, args.organizationId, null, args.parentTaskId, scope);
    }
    const blockedBy = args.blockedBy
      ? await normalizeBlockedBy(ctx, args.organizationId, null, args.blockedBy, scope)
      : undefined;
    const labelIds = args.labelIds
      ? await normalizeLabelIds(ctx, args.organizationId, args.labelIds)
      : undefined;

    const searchExtras = await resolveSearchExtras(ctx, { labelIds, projectId });

    const taskId = await ctx.db.insert("tasks", {
      organizationId: args.organizationId,
      title: args.title,
      description: args.description,
      type: args.type,
      status: "pending",
      priority: args.priority,
      activityType: args.activityType,
      dueDate: args.dueDate,
      leadId: args.leadId,
      contactId: args.contactId,
      assignedTo,
      assigneeIds,
      createdBy: userMember._id,
      recurrence: args.recurrence,
      parentTaskId: args.parentTaskId,
      projectId,
      columnId,
      order,
      labelIds,
      blockedBy,
      reminderMinutesBefore: args.reminderMinutesBefore,
      checklist: args.checklist,
      tags: args.tags,
      searchText: buildTaskSearchText({
        title: args.title,
        description: args.description,
        tags: args.tags,
        labelNames: searchExtras.labelNames,
        projectName: searchExtras.projectName,
      }),
      createdAt: now,
      updatedAt: now,
    });

    // Schedule reminder if type=reminder and dueDate
    if (args.type === "reminder" && args.dueDate) {
      const delay = Math.max(0, args.dueDate - now);
      await ctx.scheduler.runAfter(delay, internal.tasks.triggerReminder, { taskId });
    }

    // Lembrete antecipado (dueDate - reminderMinutesBefore)
    await schedulePreDueReminder(ctx, taskId, args.dueDate, args.reminderMinutesBefore);

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "task",
      entityId: taskId,
      action: "create",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      metadata: { title: args.title, type: args.type },
      description: buildAuditDescription({ action: "create", entityType: "task", metadata: { title: args.title } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity if task is linked to a lead
    if (args.leadId) {
      await ctx.db.insert("activities", {
        organizationId: args.organizationId,
        leadId: args.leadId,
        type: "task_created",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        content: `Task "${args.title}" created`,
        metadata: { taskId, type: args.type },
        createdAt: now,
      });
    }

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "task.created",
      payload: { taskId, title: args.title, type: args.type, priority: args.priority, dueDate: args.dueDate, assignedTo, assigneeIds, projectId, columnId },
    });

    // Notificação (in-app + e-mail) para cada responsável, exceto o ator
    await notifyNewAssignees(ctx, {
      task: { _id: taskId, title: args.title, dueDate: args.dueDate, organizationId: args.organizationId },
      assignees: assigneeIds,
      previousAssignees: [],
      actor: userMember,
    });

    return taskId;
  },
});

// Update task
export const updateTask = mutation({
  args: {
    taskId: v.id("tasks"),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    priority: v.optional(taskPriorityValidator),
    activityType: v.optional(activityTypeValidator),
    dueDate: v.optional(v.number()),
    // `null` limpa o vínculo com lead/contato
    leadId: v.optional(v.union(v.id("leads"), v.null())),
    contactId: v.optional(v.union(v.id("contacts"), v.null())),
    status: v.optional(taskStatusValidator),
    tags: v.optional(v.array(v.string())),
    recurrence: v.optional(recurrenceValidator),
    // P1 — `null` limpa o vínculo (projeto / subtarefa)
    projectId: v.optional(v.union(v.id("taskProjects"), v.null())),
    columnId: v.optional(v.id("taskColumns")),
    order: v.optional(v.number()),
    labelIds: v.optional(v.array(v.id("taskLabels"))),
    assigneeIds: v.optional(v.array(v.id("teamMembers"))),
    assignedTo: v.optional(v.union(v.id("teamMembers"), v.null())),
    parentTaskId: v.optional(v.union(v.id("tasks"), v.null())),
    blockedBy: v.optional(v.array(v.id("tasks"))),
    reminderMinutesBefore: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const now = Date.now();
    const changes: Record<string, any> = {};
    const before: Record<string, any> = {};

    const fields = ["title", "description", "priority", "activityType", "dueDate", "status", "tags", "recurrence", "reminderMinutesBefore"] as const;
    for (const field of fields) {
      if (args[field] !== undefined && JSON.stringify(args[field]) !== JSON.stringify((task as any)[field])) {
        changes[field] = args[field];
        before[field] = (task as any)[field];
      }
    }

    // Lead/contato: `null` limpa o vínculo; id novo precisa ser da mesma org
    for (const field of ["leadId", "contactId"] as const) {
      const value = args[field];
      if (value === null) {
        if ((task as any)[field] !== undefined) {
          before[field] = (task as any)[field];
          changes[field] = undefined;
        }
      } else if (value !== undefined && value !== (task as any)[field]) {
        const linked = await ctx.db.get(value as any);
        if (!linked || (linked as any).organizationId !== task.organizationId) {
          throw new Error(field === "leadId" ? "Lead não encontrado" : "Contato não encontrado");
        }
        // Carteira: religar a tarefa a um lead/contato fora da carteira = mesmo "não encontrado".
        const scope = await loadMemberScope(ctx, userMember);
        const visible =
          field === "leadId"
            ? await canSeeLeadId(ctx, scope, value as Id<"leads">)
            : await canSeeContactId(ctx, scope, value as Id<"contacts">);
        if (!visible) throw new ConvexError(field === "leadId" ? LEAD_NOT_FOUND : CONTACT_NOT_FOUND);
        before[field] = (task as any)[field];
        changes[field] = value;
      }
    }

    // v1 do follow-up da IA: recorrência e execução automática não convivem
    // (`processRecurringTasks` copia campos explicitamente, e a próxima
    // ocorrência nasceria sem o vínculo — um follow-up fantasma).
    if (args.recurrence !== undefined && changes.recurrence !== undefined) {
      await assertNoActiveFollowUpForRecurrence(ctx, args.taskId);
    }

    // ---- P1: responsáveis (assigneeIds é a fonte, assignedTo o espelho) ----
    const previousAssignees = readAssignees(task);
    let nextAssignees: Id<"teamMembers">[] | null = null;
    if (args.assigneeIds !== undefined) {
      nextAssignees = await normalizeAssignees(ctx, task.organizationId, args.assigneeIds, previousAssignees);
    } else if (args.assignedTo !== undefined) {
      nextAssignees = args.assignedTo
        ? await normalizeAssignees(ctx, task.organizationId, [args.assignedTo], previousAssignees)
        : [];
    }
    if (nextAssignees && JSON.stringify(nextAssignees) !== JSON.stringify(previousAssignees)) {
      changes.assigneeIds = nextAssignees;
      changes.assignedTo = nextAssignees[0];
      before.assigneeIds = previousAssignees;
      before.assignedTo = task.assignedTo;
    }

    // ---- P1: labels ----
    if (args.labelIds !== undefined) {
      const labelIds = await normalizeLabelIds(ctx, task.organizationId, args.labelIds);
      if (JSON.stringify(labelIds) !== JSON.stringify(task.labelIds ?? [])) {
        changes.labelIds = labelIds;
        before.labelIds = task.labelIds;
      }
    }

    // ---- P1: dependências ----
    if (args.blockedBy !== undefined) {
      const blockedBy = await normalizeBlockedBy(ctx, task.organizationId, args.taskId, args.blockedBy, await loadMemberScope(ctx, userMember), task.blockedBy ?? []);
      if (JSON.stringify(blockedBy) !== JSON.stringify(task.blockedBy ?? [])) {
        changes.blockedBy = blockedBy;
        before.blockedBy = task.blockedBy;
      }
    }

    // ---- P1: hierarquia ----
    if (args.parentTaskId !== undefined) {
      if (args.parentTaskId === null) {
        if (task.parentTaskId) {
          changes.parentTaskId = undefined;
          before.parentTaskId = task.parentTaskId;
        }
      } else if (args.parentTaskId !== task.parentTaskId) {
        await validateParentTask(ctx, task.organizationId, args.taskId, args.parentTaskId, await loadMemberScope(ctx, userMember));
        changes.parentTaskId = args.parentTaskId;
        before.parentTaskId = task.parentTaskId;
      }
    }

    // ---- P1: projeto / coluna / ordem ----
    if (args.projectId === null) {
      if (task.projectId) {
        before.projectId = task.projectId;
        changes.projectId = undefined;
        changes.columnId = undefined;
        changes.order = undefined;
      }
    } else if (args.projectId !== undefined || args.columnId !== undefined) {
      let projectId = args.projectId ?? task.projectId;
      let columnId = args.columnId;
      if (projectId) await validateProject(ctx, task.organizationId, projectId);
      if (columnId) {
        const column = await validateColumn(ctx, task.organizationId, columnId, args.projectId ?? undefined);
        projectId = column.projectId;
      } else if (projectId && projectId !== task.projectId) {
        const column = await defaultColumnForProject(ctx, projectId);
        columnId = column?._id;
      }
      if (projectId !== task.projectId) {
        before.projectId = task.projectId;
        changes.projectId = projectId;
      }
      if (columnId && columnId !== task.columnId) {
        before.columnId = task.columnId;
        changes.columnId = columnId;
        changes.order = args.order ?? (await nextOrderInColumn(ctx, columnId));
      }
    }
    if (args.order !== undefined && !("order" in changes) && args.order !== task.order) {
      before.order = task.order;
      changes.order = args.order;
    }

    if (Object.keys(changes).length === 0) return null;

    // Concluir via status também move para a done column do projeto
    if (changes.status === "completed" && task.status !== "completed") {
      if (changes.completedAt === undefined) changes.completedAt = now;
      const effectiveProjectId = "projectId" in changes ? changes.projectId : task.projectId;
      if (effectiveProjectId && !("columnId" in changes)) {
        const doneColumn = await doneColumnForProject(ctx, effectiveProjectId);
        if (doneColumn && task.columnId !== doneColumn._id) {
          changes.columnId = doneColumn._id;
          changes.order = await nextOrderInColumn(ctx, doneColumn._id);
        }
      }
    }

    // Rebuild searchText if title/description/tags/labels/project changed
    if (changes.title || changes.description || changes.tags || changes.labelIds || "projectId" in changes) {
      const searchExtras = await resolveSearchExtras(ctx, {
        labelIds: changes.labelIds ?? task.labelIds,
        projectId: "projectId" in changes ? changes.projectId : task.projectId,
      });
      changes.searchText = buildTaskSearchText({
        title: changes.title ?? task.title,
        description: changes.description ?? task.description,
        tags: changes.tags ?? task.tags,
        labelNames: searchExtras.labelNames,
        projectName: searchExtras.projectName,
      });
    }

    // Lembrete antecipado: reagenda quando dueDate ou a antecedência mudam
    const reminderChanged = "dueDate" in changes || "reminderMinutesBefore" in changes;
    if (reminderChanged) {
      changes.preDueReminderSentAt = undefined;
    }

    await ctx.db.patch(args.taskId, {
      ...changes,
      updatedAt: now,
    });

    // Concluída/cancelada por status (Kanban, seletor, calendário): os avisos de
    // prazo/atribuição deixam de valer e o e-mail de reserva não sai (porta única).
    if (
      (changes.status === "completed" || changes.status === "cancelled") &&
      task.status !== "completed" &&
      task.status !== "cancelled"
    ) {
      await resolveTaskNotifications(
        ctx,
        task,
        changes.status === "completed" ? "task_completed" : "task_cancelled",
        userMember._id
      );
    }

    if (reminderChanged) {
      await schedulePreDueReminder(
        ctx,
        args.taskId,
        changes.dueDate ?? task.dueDate,
        changes.reminderMinutesBefore ?? task.reminderMinutesBefore
      );
    }

    // Prazo novo de lembrete ativo: agenda o disparo no prazo novo (o cron de
    // resgate roda só de hora em hora).
    if ("dueDate" in changes) {
      await scheduleDueReminder(
        ctx,
        { _id: args.taskId, type: task.type, status: changes.status ?? task.status },
        changes.dueDate,
        now
      );
    }

    // Concluir pelo status também gera a próxima recorrência na hora (mesmo
    // núcleo de applyCompletion; o cron é só resgate).
    if (changes.status === "completed" && task.status !== "completed") {
      const fresh = await ctx.db.get(args.taskId);
      if (fresh) await generateNextRecurrenceSafely(ctx, fresh, now);
    }

    if (nextAssignees) {
      await notifyNewAssignees(ctx, {
        task: {
          _id: args.taskId,
          title: changes.title ?? task.title,
          dueDate: changes.dueDate ?? task.dueDate,
          organizationId: task.organizationId,
        },
        assignees: nextAssignees,
        previousAssignees,
        actor: userMember,
      });
    }

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: { before, after: changes },
      metadata: { title: task.title },
      description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes: { before, after: changes } }),
      severity: "low",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.updated",
      payload: { taskId: args.taskId, changes },
    });

    // A tarefa é a fonte do "quando" e do "de quem": remarcar, concluir,
    // cancelar ou trocar o responsável reflete no follow-up da IA.
    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Complete task
export const completeTask = mutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    // Fluxo único: patch + done column do projeto + recorrência + side effects
    await applyCompletion(ctx, task, userMember, Date.now());

    return null;
  },
});

// Mover task entre colunas do kanban (done column completa; sair dela reabre)
export const moveTaskToColumn = mutation({
  args: {
    taskId: v.id("tasks"),
    columnId: v.id("taskColumns"),
    order: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const column = await validateColumn(ctx, task.organizationId, args.columnId);
    const now = Date.now();
    const order = args.order ?? (await nextOrderInColumn(ctx, args.columnId));

    const previousColumn = task.columnId ? await ctx.db.get(task.columnId) : null;
    const wasDone = previousColumn?.isDoneColumn === true;
    // Arrastar para/da done column também muda o status: a auditoria registra
    // a transição, não só a coluna.
    let statusAfter: string | undefined;

    if (column.isDoneColumn) {
      // Entrar na done column completa a task (mesmo fluxo do completeTask)
      if (task.projectId !== column.projectId) {
        await ctx.db.patch(args.taskId, { projectId: column.projectId, updatedAt: now });
      }
      const fresh = (await ctx.db.get(args.taskId))!;
      await applyCompletion(ctx, fresh, userMember, now, { columnId: args.columnId, order });
      if (task.status !== "completed") statusAfter = "completed";
    } else {
      const patch: Record<string, any> = {
        columnId: args.columnId,
        projectId: column.projectId,
        order,
        updatedAt: now,
      };
      // Sair da done column reabre a task
      if (wasDone && task.status === "completed") {
        patch.status = "pending";
        patch.completedAt = undefined;
        statusAfter = "pending";
      }
      await ctx.db.patch(args.taskId, patch);
    }

    const auditChanges = {
      before: {
        columnId: task.columnId,
        order: task.order,
        ...(statusAfter ? { status: task.status } : {}),
      },
      after: {
        columnId: args.columnId,
        order,
        ...(statusAfter ? { status: statusAfter } : {}),
      },
    };

    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: auditChanges,
      metadata: { title: task.title, columnName: column.name },
      description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes: auditChanges }),
      severity: statusAfter ? "medium" : "low",
      createdAt: now,
    });

    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.moved",
      payload: {
        taskId: args.taskId,
        title: task.title,
        fromColumnId: task.columnId,
        toColumnId: args.columnId,
        projectId: column.projectId,
        order,
      },
    });

    return null;
  },
});

// Reordenar manualmente dentro da coluna
export const reorderTask = mutation({
  args: {
    taskId: v.id("tasks"),
    order: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    await ctx.db.patch(args.taskId, { order: args.order, updatedAt: Date.now() });

    return null;
  },
});

// Definir os responsáveis (multi-assignee); assignedTo vira o espelho de [0]
export const setAssignees = mutation({
  args: {
    taskId: v.id("tasks"),
    memberIds: v.array(v.id("teamMembers")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const now = Date.now();
    const previousAssignees = readAssignees(task);
    const assignees = await normalizeAssignees(ctx, task.organizationId, args.memberIds, previousAssignees);

    await ctx.db.patch(args.taskId, {
      assigneeIds: assignees,
      assignedTo: assignees[0],
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "assign",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        before: { assigneeIds: previousAssignees, assignedTo: task.assignedTo },
        after: { assigneeIds: assignees, assignedTo: assignees[0] },
      },
      metadata: { title: task.title, assigneeCount: assignees.length },
      description: buildAuditDescription({ action: "assign", entityType: "task", metadata: { title: task.title }, changes: { before: { assignedTo: task.assignedTo }, after: { assignedTo: assignees[0] } } }),
      severity: "medium",
      createdAt: now,
    });

    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.assigned",
      payload: {
        taskId: args.taskId,
        oldAssignedTo: task.assignedTo,
        newAssignedTo: assignees[0],
        assigneeIds: assignees,
      },
    });

    await notifyNewAssignees(ctx, {
      task: { _id: args.taskId, title: task.title, dueDate: task.dueDate, organizationId: task.organizationId },
      assignees,
      previousAssignees,
      actor: userMember,
    });

    // Responsável deixou de ser o atendente → a execução automática sai de cena.
    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Cancel task
export const cancelTask = mutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const now = Date.now();

    await ctx.db.patch(args.taskId, {
      status: "cancelled",
      updatedAt: now,
    });
    await resolveTaskNotifications(ctx, task, "task_cancelled", userMember._id);

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: { before: { status: task.status }, after: { status: "cancelled" } },
      metadata: { title: task.title },
      description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes: { before: { status: task.status }, after: { status: "cancelled" } } }),
      severity: "low",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.cancelled",
      payload: { taskId: args.taskId, title: task.title },
    });

    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Assign task
export const assignTask = mutation({
  args: {
    taskId: v.id("tasks"),
    assignedTo: v.optional(v.id("teamMembers")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const oldAssignedTo = task.assignedTo;
    const now = Date.now();

    // Caso especial de setAssignees: um único responsável (ou nenhum)
    const previousAssignees = readAssignees(task);
    const assignees = args.assignedTo
      ? await normalizeAssignees(ctx, task.organizationId, [args.assignedTo])
      : [];
    const newAssignee = args.assignedTo ? await ctx.db.get(args.assignedTo) : null;

    await ctx.db.patch(args.taskId, {
      assignedTo: assignees[0],
      assigneeIds: assignees,
      updatedAt: now,
    });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "assign",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        before: { assignedTo: oldAssignedTo },
        after: { assignedTo: args.assignedTo },
      },
      metadata: { title: task.title, assigneeName: newAssignee?.name },
      description: buildAuditDescription({ action: "assign", entityType: "task", metadata: { title: task.title, assigneeName: newAssignee?.name }, changes: { before: { assignedTo: oldAssignedTo }, after: { assignedTo: args.assignedTo } } }),
      severity: "medium",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.assigned",
      payload: { taskId: args.taskId, oldAssignedTo, newAssignedTo: args.assignedTo, assigneeIds: assignees },
    });

    // Notificação in-app + e-mail (só responsável novo, nunca o ator)
    await notifyNewAssignees(ctx, {
      task: { _id: args.taskId, title: task.title, dueDate: task.dueDate, organizationId: task.organizationId },
      assignees,
      previousAssignees,
      actor: userMember,
    });

    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Snooze task
export const snoozeTask = mutation({
  args: {
    taskId: v.id("tasks"),
    snoozedUntil: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    await snoozeTaskCore(ctx, task, userMember, args.snoozedUntil, Date.now());
    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Delete task
export const deleteTask = mutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const now = Date.now();

    // Log audit entry before deletion
    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "delete",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      metadata: { title: task.title },
      description: buildAuditDescription({ action: "delete", entityType: "task", metadata: { title: task.title } }),
      severity: "high",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.deleted",
      payload: { taskId: args.taskId, title: task.title },
    });

    // Follow-up da IA ANTES do delete: depois não há doc para cancelar o
    // agendamento em voo, e o `fire` acordaria para uma tarefa inexistente.
    await resolveFollowUpForDeletedTask(ctx, args.taskId);

    // Órfã as subtarefas e limpa a task das dependências alheias
    await unlinkTaskReferences(ctx, [task]);

    // Cascade delete comments
    const comments = await ctx.db
      .query("taskComments")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .collect();
    for (const comment of comments) {
      await ctx.db.delete(comment._id);
    }

    await resolveTaskNotifications(ctx, task, "task_deleted", userMember._id);
    await ctx.db.delete(args.taskId);

    return null;
  },
});

// Update checklist
export const updateChecklist = mutation({
  args: {
    taskId: v.id("tasks"),
    checklist: v.array(checklistItemValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    await ctx.db.patch(args.taskId, {
      checklist: args.checklist,
      updatedAt: Date.now(),
    });

    return null;
  },
});

// Toggle checklist item
export const toggleChecklistItem = mutation({
  args: {
    taskId: v.id("tasks"),
    itemId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: escrever exige `tasks: edit_own`; tarefa de outro (nem responsável nem criador) exige `edit_all` (lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });

    const checklist = (task.checklist || []).map(item =>
      item.id === args.itemId ? { ...item, completed: !item.completed } : item
    );

    await ctx.db.patch(args.taskId, {
      checklist,
      updatedAt: Date.now(),
    });

    return null;
  },
});

// Bulk update tasks
export const bulkUpdateTasks = mutation({
  args: {
    taskIds: v.array(v.id("tasks")),
    action: v.union(v.literal("complete"), v.literal("cancel"), v.literal("assign"), v.literal("delete")),
    assignedTo: v.optional(v.id("teamMembers")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.taskIds.length === 0) return null;

    // Auth from first task
    const firstTask = await ctx.db.get(args.taskIds[0]);
    if (!firstTask) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, firstTask.organizationId);
    const organizationId = firstTask.organizationId;
    const now = Date.now();

    const assignees = args.assignedTo
      ? await normalizeAssignees(ctx, organizationId, [args.assignedTo])
      : [];

    const toDelete: Doc<"tasks">[] = [];
    const processedIds: Id<"tasks">[] = [];
    // Carteira: escopo uma vez; tarefa invisível ao membro restrito sai como a de outra org.
    const sees = taskVisibility(ctx, await loadMemberScope(ctx, userMember));

    for (const taskId of args.taskIds) {
      const task = await ctx.db.get(taskId);
      // A autorização vale para a org da primeira task: ids de outra org saem
      if (!task || task.organizationId !== organizationId) continue;
      if (!(await sees(task))) continue;
      // P0-3: cada tarefa do lote passa pela mesma regra da edição avulsa (erro = nada gravado).
      assertCanEditRecord({ member: userMember, category: "tasks", isOwn: isTaskOfMember(task, userMember._id) });
      processedIds.push(taskId);

      if (args.action === "complete") {
        // Mesmo fluxo do completeTask: done column, webhook por task, recorrência
        await applyCompletion(ctx, task, userMember, now);
      } else if (args.action === "cancel") {
        await ctx.db.patch(taskId, { status: "cancelled", updatedAt: now });
        await resolveTaskNotifications(ctx, task, "task_cancelled", userMember._id);
        await syncFollowUpForTask(ctx, taskId);
      } else if (args.action === "assign") {
        await ctx.db.patch(taskId, {
          assignedTo: assignees[0],
          assigneeIds: assignees,
          updatedAt: now,
        });
        await syncFollowUpForTask(ctx, taskId);
      } else if (args.action === "delete") {
        toDelete.push(task);
      }
    }

    if (toDelete.length > 0) {
      for (const task of toDelete) {
        await resolveFollowUpForDeletedTask(ctx, task._id);
      }
      await unlinkTaskReferences(ctx, toDelete);
      for (const task of toDelete) {
        const comments = await ctx.db.query("taskComments")
          .withIndex("by_task", (q) => q.eq("taskId", task._id))
          .collect();
        for (const comment of comments) {
          await ctx.db.delete(comment._id);
        }
        await resolveTaskNotifications(ctx, task, "task_deleted", userMember._id);
        await ctx.db.delete(task._id);
      }
    }

    if (processedIds.length === 0) return null;

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: "task",
      entityId: processedIds[0],
      action: args.action === "delete" ? "delete" : "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      metadata: { bulkAction: args.action, count: processedIds.length },
      description: `Bulk ${args.action} on ${processedIds.length} tasks`,
      severity: args.action === "delete" ? "high" : "medium",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId,
      event: `task.bulk_${args.action}`,
      payload: { taskIds: processedIds, action: args.action },
    });

    return null;
  },
});

// ===== Internal Functions (for HTTP API) =====

// Internal: Get tasks (paginated)
export const internalGetTasks = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    status: v.optional(taskStatusValidator),
    priority: v.optional(taskPriorityValidator),
    assignedTo: v.optional(v.id("teamMembers")),
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    type: v.optional(taskTypeValidator),
    activityType: v.optional(activityTypeValidator),
    dueBefore: v.optional(v.number()),
    dueAfter: v.optional(v.number()),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // Sincronização incremental (frente M): documentos com `updatedAt >= updatedSince`, em ordem crescente, cursor próprio.
    updatedSince: v.optional(v.number()),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = Math.min(args.limit ?? 200, 500);
    const cursor = parseCursor(args.cursor);

    // Carteira (espelho de `getTasks`): o restrito lê só as tarefas PRÓPRIAS (por índice) ou as de um
    // lead/contato da carteira; lead/contato pedido fora dela = página vazia. Lead/contato juntado de
    // tarefa própria que está fora da carteira sai `null`.
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (args.updatedSince !== undefined) {
      const sync = decodeSyncCursor(args.cursor);
      if (sync === "invalid") throw new ConvexError("cursor inválido para updatedSince: use o nextCursor da resposta anterior");
      const page = await pageUpdatedSince(ctx, "tasks", {
        organizationId: args.organizationId,
        since: args.updatedSince,
        cursor: sync,
        limit,
        visible: scope.all ? undefined : (doc) => canSeeTaskDoc(ctx, scope, doc),
      });
      return { tasks: page.items as any[], nextCursor: page.nextCursor, hasMore: page.hasMore };
    }
    if (!scope.all) {
      const empty = { tasks: [], nextCursor: null, hasMore: false };
      if (args.leadId && !(await canSeeLeadId(ctx, scope, args.leadId))) return empty;
      if (args.contactId && !(await canSeeContactId(ctx, scope, args.contactId))) return empty;
      const window = limit + 1 + (cursor ? limit * 3 : 0);
      let rows: Doc<"tasks">[];
      if (args.leadId) {
        rows = await ctx.db.query("tasks").withIndex("by_lead", (idx) => idx.eq("leadId", args.leadId!)).order("desc").take(window);
      } else if (args.contactId) {
        rows = await ctx.db.query("tasks").withIndex("by_contact", (idx) => idx.eq("contactId", args.contactId!)).order("desc").take(window);
      } else {
        rows = await collectOwnTasks(ctx, args.organizationId, scope, args.status);
      }
      rows = rows.filter((t) => t.organizationId === args.organizationId);
      // Por contato (ou lista própria): cada tarefa passa por `canSeeTaskDoc`, igual ao `getTask`.
      if (args.contactId && !args.leadId) rows = await filterVisibleTasks(ctx, scope, rows);
      rows.sort((a, b) => b._creationTime - a._creationTime || (a._id < b._id ? 1 : -1));
      if (cursor) {
        rows = rows.filter((t) => t._creationTime < cursor.ts || (t._creationTime === cursor.ts && t._id < cursor.id));
      }
      if (args.status) rows = rows.filter((t) => t.status === args.status);
      if (args.assignedTo) rows = rows.filter((t) => readAssignees(t).includes(args.assignedTo!));
      if (args.type) rows = rows.filter((t) => t.type === args.type);
      if (args.leadId) rows = rows.filter((t) => t.leadId === args.leadId);
      if (args.contactId) rows = rows.filter((t) => t.contactId === args.contactId);
      if (args.priority) rows = rows.filter((t) => t.priority === args.priority);
      if (args.activityType) rows = rows.filter((t) => t.activityType === args.activityType);
      if (args.dueBefore) rows = rows.filter((t) => t.dueDate != null && t.dueDate <= args.dueBefore!);
      if (args.dueAfter) rows = rows.filter((t) => t.dueDate != null && t.dueDate >= args.dueAfter!);
      const page = paginateResults(rows, limit, buildCursorFromCreationTime);
      const related = await withTaskRelations(ctx, page.items, page.nextCursor, page.hasMore, args.withMemberEmail);
      return { ...related, tasks: await stripForeignRelations(ctx, scope, related.tasks) };
    }

    // Filtro por responsável: mesmo critério do app (primário OU secundário),
    // então não dá para delegar a paginação ao índice.
    if (args.assignedTo) {
      const candidates = await collectTasksForAssignee(
        ctx,
        args.organizationId,
        args.assignedTo,
        args.status
      );
      candidates.sort((a, b) => b._creationTime - a._creationTime);

      let filteredByAssignee = cursor
        ? candidates.filter(
            (t) =>
              t._creationTime < cursor.ts ||
              (t._creationTime === cursor.ts && t._id < cursor.id)
          )
        : candidates;

      if (args.type) filteredByAssignee = filteredByAssignee.filter(t => t.type === args.type);
      if (args.leadId) filteredByAssignee = filteredByAssignee.filter(t => t.leadId === args.leadId);
      if (args.contactId) filteredByAssignee = filteredByAssignee.filter(t => t.contactId === args.contactId);
      if (args.priority) filteredByAssignee = filteredByAssignee.filter(t => t.priority === args.priority);
      if (args.activityType) filteredByAssignee = filteredByAssignee.filter(t => t.activityType === args.activityType);
      if (args.dueBefore) filteredByAssignee = filteredByAssignee.filter(t => t.dueDate != null && t.dueDate <= args.dueBefore!);
      if (args.dueAfter) filteredByAssignee = filteredByAssignee.filter(t => t.dueDate != null && t.dueDate >= args.dueAfter!);

      const page = paginateResults(filteredByAssignee, limit, buildCursorFromCreationTime);
      return await withTaskRelations(ctx, page.items, page.nextCursor, page.hasMore, args.withMemberEmail);
    }

    let q;
    if (args.status) {
      q = ctx.db.query("tasks").withIndex("by_organization_and_status", (idx) =>
        idx.eq("organizationId", args.organizationId).eq("status", args.status!)
      );
    } else if (args.type) {
      q = ctx.db.query("tasks").withIndex("by_organization_and_type", (idx) =>
        idx.eq("organizationId", args.organizationId).eq("type", args.type!)
      );
    } else if (args.leadId) {
      q = ctx.db.query("tasks").withIndex("by_lead", (idx) =>
        idx.eq("leadId", args.leadId!)
      );
    } else if (args.contactId) {
      q = ctx.db.query("tasks").withIndex("by_contact", (idx) =>
        idx.eq("contactId", args.contactId!)
      );
    } else {
      q = ctx.db.query("tasks").withIndex("by_organization", (idx) =>
        idx.eq("organizationId", args.organizationId)
      );
    }

    const rawTasks = await q.order("desc").take(limit + 1 + (cursor ? limit * 3 : 0));

    // Apply cursor filter
    let filtered = rawTasks;
    if (cursor) {
      filtered = rawTasks.filter(
        (t) =>
          t._creationTime < cursor.ts ||
          (t._creationTime === cursor.ts && t._id < cursor.id)
      );
    }

    // Apply remaining JS filters
    if (args.priority) filtered = filtered.filter(t => t.priority === args.priority);
    if (args.activityType) filtered = filtered.filter(t => t.activityType === args.activityType);
    if (args.dueBefore) filtered = filtered.filter(t => t.dueDate != null && t.dueDate <= args.dueBefore!);
    if (args.dueAfter) filtered = filtered.filter(t => t.dueDate != null && t.dueDate >= args.dueAfter!);

    const page = paginateResults(filtered, limit, buildCursorFromCreationTime);

    return await withTaskRelations(ctx, page.items, page.nextCursor, page.hasMore, args.withMemberEmail);
  },
});

// Internal: Get single task
export const internalGetTask = internalQuery({
  args: {
    taskId: v.id("tasks"),
    // Org da API key autenticada — sem isso uma key da Org A leria task da Org B
    organizationId: v.id("organizations"),
    // Carteira por responsável: membro da API key. Fora da carteira = `null`, como tarefa inexistente.
    actorMemberId: v.optional(v.id("teamMembers")),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.organizationId !== args.organizationId) return null;
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!(await canSeeTaskDoc(ctx, scope, task))) return null;

    const [assignee, lead, contact, creator] = await Promise.all([
      task.assignedTo ? ctx.db.get(task.assignedTo) : null,
      task.leadId ? ctx.db.get(task.leadId) : null,
      task.contactId ? ctx.db.get(task.contactId) : null,
      ctx.db.get(task.createdBy),
    ]);

    // Bots (REST `GET /api/v1/tasks/get` e MCP `crm_get_task`) precisam saber
    // que esta tarefa é executada pela IA, e quando — senão um agente externo
    // "ajuda" remarcando uma tarefa que na verdade dispara mensagem a cliente.
    const followUp = await followUpForTask(ctx, task._id);
    // Carteira: tarefa própria cujo lead está fora da carteira não mostra o follow-up da IA
    // (conversa e nota são do cliente de outro responsável).
    const followUpVisible =
      !followUp || scope.all || (await canSeeConversationId(ctx, scope, followUp.conversationId));
    const [relations] = await stripForeignRelations(ctx, scope, [{ leadId: task.leadId, contactId: task.contactId, lead, contact }]);
    const aiFollowUp = followUp && followUpVisible
      ? {
          status: followUp.status,
          dueAt: followUp.dueAt,
          note: followUp.note ?? null,
          reason: followUp.reason ?? null,
          chainIndex: followUp.chainIndex,
          conversationId: followUp.conversationId,
          agentMemberId: followUp.agentMemberId,
        }
      : null;

    const card = (m: Doc<"teamMembers"> | null) => (m ? apiMemberCard(m, args.withMemberEmail) : null);
    return { ...task, assignee: card(assignee), lead: relations.lead, contact: relations.contact, creator: card(creator), aiFollowUp };
  },
});

// Internal: Get my tasks (for API — uses teamMemberId)
export const internalGetMyTasks = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    // Carteira: a lista é do próprio membro; lead/contato fora da carteira (tarefa delegada) sai `null`.
    const scope = await restActorScope(ctx, args.organizationId, args.teamMemberId);
    // Mesmo critério do app: responsável primário (índice) + secundário
    // (assigneeIds, via varredura org-scoped).
    const orgActive = await scanActiveOrgTasks(ctx, args.organizationId);
    const allTasks = await collectMyActiveTasks(
      ctx,
      args.organizationId,
      args.teamMemberId,
      orgActive
    );

    const now = Date.now();
    allTasks.sort((a, b) => {
      const aOverdue = a.dueDate != null && a.dueDate < now ? 1 : 0;
      const bOverdue = b.dueDate != null && b.dueDate < now ? 1 : 0;
      if (aOverdue !== bOverdue) return bOverdue - aOverdue;
      return (PRIORITY_ORDER[a.priority] ?? 99) - (PRIORITY_ORDER[b.priority] ?? 99);
    });

    const [leadMap, contactMap] = await Promise.all([
      batchGet(ctx.db, allTasks.map(t => t.leadId)),
      batchGet(ctx.db, allTasks.map(t => t.contactId)),
    ]);

    return await stripForeignRelations(
      ctx,
      scope,
      allTasks.map(task => ({
        ...task,
        lead: task.leadId ? leadMap.get(task.leadId) ?? null : null,
        contact: task.contactId ? contactMap.get(task.contactId) ?? null : null,
      })),
    );
  },
});

type DueCursor = { due: number; ts: number; id: string };

/** Ordem da lista de atrasadas: prazo desc, depois criação desc, depois id desc. */
function compareDueDesc(a: Doc<"tasks">, b: Doc<"tasks">): number {
  return (
    (b.dueDate as number) - (a.dueDate as number) ||
    b._creationTime - a._creationTime ||
    (a._id < b._id ? 1 : a._id > b._id ? -1 : 0)
  );
}

/** `t` vem estritamente DEPOIS de `c` na ordem desc? */
function isAfterDueKey(t: Doc<"tasks">, c: DueCursor): boolean {
  const due = t.dueDate as number;
  return due < c.due || (due === c.due && (t._creationTime < c.ts || (t._creationTime === c.ts && t._id < c.id)));
}

/**
 * As `take` primeiras atrasadas de um status (opcionalmente de um responsável principal) depois do
 * cursor, na ordem `compareDueDesc`, lidas por índice de prazo: mesmo prazo do cursor (criadas
 * antes) + prazos anteriores. Tarefa sem prazo fica de fora (`gte 0`).
 */
async function overdueWindow(
  ctx: QueryCtx,
  args: {
    organizationId: Id<"organizations">;
    status: ActiveStatus;
    assignedTo?: Id<"teamMembers">;
    cursor: DueCursor | null;
    now: number;
    take: number;
  }
): Promise<Doc<"tasks">[]> {
  const { organizationId, status, assignedTo, cursor, now, take } = args;
  const upper = cursor ? Math.min(cursor.due, now) : now;
  const query = (range: "sameDue" | "before") => {
    if (assignedTo !== undefined) {
      return ctx.db.query("tasks").withIndex("by_organization_and_assigned_and_status_and_due_date", (q) => {
        const base = q.eq("organizationId", organizationId).eq("assignedTo", assignedTo).eq("status", status);
        return range === "sameDue" ? base.eq("dueDate", cursor!.due).lte("_creationTime", cursor!.ts) : base.gte("dueDate", 0).lt("dueDate", upper);
      });
    }
    return ctx.db.query("tasks").withIndex("by_organization_and_status_and_due_date", (q) => {
      const base = q.eq("organizationId", organizationId).eq("status", status);
      return range === "sameDue" ? base.eq("dueDate", cursor!.due).lte("_creationTime", cursor!.ts) : base.gte("dueDate", 0).lt("dueDate", upper);
    });
  };
  const rows: Doc<"tasks">[] = [];
  // +1: o próprio doc do cursor pode voltar (mesmo `_creationTime`) e é descartado abaixo.
  if (cursor && cursor.due < now) rows.push(...(await query("sameDue").order("desc").take(take + 1)));
  rows.push(...(await query("before").order("desc").take(take)));
  return rows
    .filter((t) => t.dueDate != null && t.dueDate < now && (!cursor || isAfterDueKey(t, cursor)))
    .sort(compareDueDesc)
    .slice(0, take);
}

// Internal: Get overdue tasks (REST `GET /api/v1/tasks/overdue`).
// Order: due date desc (most recently overdue first), then `_creationTime` desc.
// Cursor "dueDate|_creationTime|id" (`lib/cursor.parseDueCursor`). Frente F (F4): the old paths
// read a fixed window (by due date, or the 500 most recently CREATED own tasks) and filtered in JS,
// so overdue completed/new tasks hid older open ones with `hasMore: false`; now both paths read
// the overdue rows through due-date indexes and page by due date.
// `now` comes from the HTTP handler (no `Date.now()` in a query).
export const internalGetOverdueTasks = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    now: v.number(),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 200), 500));
    const parsed = parseDueCursor(args.cursor);
    if (parsed === "invalid") throw new ConvexError("cursor inválido: recomece sem cursor");
    const cursor = parsed;
    const now = args.now;

    const withRelations = async (items: Doc<"tasks">[]) => {
      const [assigneeMap, leadMap] = await Promise.all([
        batchGet(ctx.db, items.map((t) => t.assignedTo)).then((m) => apiMemberCards(m, args.withMemberEmail)),
        batchGet(ctx.db, items.map((t) => t.leadId)),
      ]);
      return items.map((task) => ({
        ...task,
        assignee: task.assignedTo ? assigneeMap.get(task.assignedTo) ?? null : null,
        lead: task.leadId ? leadMap.get(task.leadId) ?? null : null,
      }));
    };

    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!scope.all) {
      // Carteira: só as PRÓPRIAS. Responsável principal sai do índice por responsável + prazo
      // (exato). Responsável secundário (`assigneeIds`) e "criei e deleguei" não têm índice: saem
      // de uma janela da org NA MESMA ordem de prazo (teto `OVERDUE_ORG_SCAN_LIMIT` por status). Se a
      // janela encheu, a página só vai até a última linha lida dela (a "fronteira") e o cursor
      // continua dali — nunca `hasMore: false` com atrasada própria ainda não lida.
      const [primary, scanned] = await Promise.all([
        Promise.all(
          ACTIVE_STATUSES.map((status) =>
            overdueWindow(ctx, { organizationId: args.organizationId, status, assignedTo: scope.memberId, cursor, now, take: limit + 1 })
          )
        ),
        Promise.all(
          ACTIVE_STATUSES.map((status) =>
            overdueWindow(ctx, { organizationId: args.organizationId, status, cursor, now, take: OVERDUE_ORG_SCAN_LIMIT })
          )
        ),
      ]);
      let frontier: Doc<"tasks"> | null = null;
      for (const window of scanned) {
        if (window.length < OVERDUE_ORG_SCAN_LIMIT) continue;
        const last = window[window.length - 1];
        if (!frontier || compareDueDesc(last, frontier) < 0) frontier = last; // a que vem PRIMEIRO
      }
      const byId = new Map<Id<"tasks">, Doc<"tasks">>();
      for (const t of primary.flat()) byId.set(t._id, t);
      for (const t of scanned.flat()) if (isOwnTask(scope, t)) byId.set(t._id, t);
      let candidates = [...byId.values()].sort(compareDueDesc);
      if (frontier) candidates = candidates.filter((t) => compareDueDesc(t, frontier!) <= 0);
      let page = paginateResults(candidates, limit, buildDueCursor);
      if (!page.hasMore && frontier) {
        page = { items: page.items, hasMore: true, nextCursor: buildDueCursor(frontier) };
      }
      const rows = await withRelations(page.items);
      return { tasks: await stripForeignRelations(ctx, scope, rows), nextCursor: page.nextCursor, hasMore: page.hasMore };
    }

    // Quem vê tudo: por status ativo, o índice já entrega só atrasadas abertas, em ordem de prazo.
    const perStatus = await Promise.all(
      ACTIVE_STATUSES.map((status) =>
        overdueWindow(ctx, { organizationId: args.organizationId, status, cursor, now, take: limit + 1 })
      )
    );
    const merged = perStatus.flat().sort(compareDueDesc);
    const { items: tasks, nextCursor, hasMore } = paginateResults(merged, limit, buildDueCursor);
    return { tasks: await withRelations(tasks), nextCursor, hasMore };
  },
});

// Internal: Search tasks
export const internalSearchTasks = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    searchText: v.string(),
    limit: v.optional(v.number()),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    const limit = args.limit ?? 50;
    let results = await ctx.db
      .query("tasks")
      .withSearchIndex("search_tasks", (q) =>
        q.search("searchText", args.searchText).eq("organizationId", args.organizationId)
      )
      // Restrito (mesmo recall de `searchTasks`): lê 3× (teto 300) e fica só com as PRÓPRIAS.
      .take(scope.all ? limit : Math.min(limit * 3, 300));
    if (!scope.all) results = results.filter((t) => isOwnTask(scope, t)).slice(0, limit);

    const [assigneeMap, leadMap, contactMap] = await Promise.all([
      batchGet(ctx.db, results.map(t => t.assignedTo)).then((m) => apiMemberCards(m, args.withMemberEmail)),
      batchGet(ctx.db, results.map(t => t.leadId)),
      batchGet(ctx.db, results.map(t => t.contactId)),
    ]);

    return await stripForeignRelations(
      ctx,
      scope,
      results.map(task => ({
        ...task,
        assignee: task.assignedTo ? assigneeMap.get(task.assignedTo) ?? null : null,
        lead: task.leadId ? leadMap.get(task.leadId) ?? null : null,
        contact: task.contactId ? contactMap.get(task.contactId) ?? null : null,
      })),
    );
  },
});

// Internal: Create task
export const internalCreateTask = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    title: v.string(),
    type: taskTypeValidator,
    priority: taskPriorityValidator,
    activityType: v.optional(activityTypeValidator),
    description: v.optional(v.string()),
    dueDate: v.optional(v.number()),
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    assignedTo: v.optional(v.id("teamMembers")),
    recurrence: v.optional(recurrenceValidator),
    checklist: v.optional(v.array(checklistItemValidator)),
    tags: v.optional(v.array(v.string())),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.id("tasks"),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");
    if (teamMember.organizationId !== args.organizationId) {
      throw new Error("Team member not found");
    }
    assertCanWriteCategory({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks" });

    // Carteira (espelho de `createTask`): vincular a lead/contato exige vê-lo.
    const scope = await loadMemberScope(ctx, teamMember);
    if (!scope.all) {
      if (args.leadId && !(await canSeeLeadId(ctx, scope, args.leadId))) throw new ConvexError(LEAD_NOT_FOUND);
      if (args.contactId && !(await canSeeContactId(ctx, scope, args.contactId))) throw new ConvexError(CONTACT_NOT_FOUND);
    }

    const now = Date.now();

    // O responsável vem do cliente da API: tem que ser da org da task
    const assigneeIds = args.assignedTo
      ? await normalizeAssignees(ctx, args.organizationId, [args.assignedTo])
      : [];

    const taskId = await ctx.db.insert("tasks", {
      organizationId: args.organizationId,
      title: args.title,
      description: args.description,
      type: args.type,
      status: "pending",
      priority: args.priority,
      activityType: args.activityType,
      dueDate: args.dueDate,
      leadId: args.leadId,
      contactId: args.contactId,
      assignedTo: assigneeIds[0],
      assigneeIds,
      createdBy: args.teamMemberId,
      recurrence: args.recurrence,
      checklist: args.checklist,
      tags: args.tags,
      searchText: buildTaskSearchText({ title: args.title, description: args.description, tags: args.tags }),
      createdAt: now,
      updatedAt: now,
    });

    // Schedule reminder
    if (args.type === "reminder" && args.dueDate) {
      const delay = Math.max(0, args.dueDate - now);
      await ctx.scheduler.runAfter(delay, internal.tasks.triggerReminder, { taskId });
    }

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "task",
      entityId: taskId,
      action: "create",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      metadata: { title: args.title, type: args.type },
      description: buildAuditDescription({ action: "create", entityType: "task", metadata: { title: args.title } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity if linked to lead
    if (args.leadId) {
      await ctx.db.insert("activities", {
        organizationId: args.organizationId,
        leadId: args.leadId,
        type: "task_created",
        actorId: teamMember._id,
        actorType: teamMember.type === "ai" ? "ai" : "human",
        content: `Task "${args.title}" created`,
        metadata: { taskId, type: args.type },
        createdAt: now,
      });
    }

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "task.created",
      payload: { taskId, title: args.title, type: args.type, priority: args.priority, dueDate: args.dueDate, assignedTo: args.assignedTo },
    });

    // Notificação (in-app + e-mail) para o responsável, exceto o ator
    if (assigneeIds.length > 0) {
      await notifyNewAssignees(ctx, {
        task: { _id: taskId, title: args.title, dueDate: args.dueDate, organizationId: args.organizationId },
        assignees: assigneeIds,
        previousAssignees: [],
        actor: teamMember,
      });
    }

    return taskId;
  },
});

// Internal: Update task
export const internalUpdateTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    priority: v.optional(taskPriorityValidator),
    activityType: v.optional(activityTypeValidator),
    dueDate: v.optional(v.number()),
    tags: v.optional(v.array(v.string())),
    checklist: v.optional(v.array(checklistItemValidator)),
    // Presente = trocar o responsável (`to` ausente = sem responsável); ausente = não mexe. REST `assignedTo`.
    // `to` chega como texto cru da REST: id inválido vira erro "assignedTo: …" (400), nunca "assignee.to".
    assignee: v.optional(v.object({ to: v.optional(v.string()) })),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const task = await requireTaskOfMember(ctx, args.taskId, teamMember);
    // Carteira por responsável: tarefa fora dela = o mesmo "Task not found" da inexistente.
    await assertTaskAccess(ctx, teamMember, task);
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks", isOwn: isTaskOfMember(task, teamMember._id) });

    // Responsável primeiro: valida (`assertAssignableMember`) antes de qualquer escrita; erro = nada gravado.
    // Já é responsável (sozinho ou entre vários) = nada muda: sem patch, auditoria nem webhook, e os demais ficam.
    let assigneeChanged = false;
    if (args.assignee) {
      const raw = args.assignee.to;
      const to = raw ? ctx.db.normalizeId("teamMembers", raw) : undefined;
      if (raw && !to) throw new ConvexError("assignedTo: not a team member id");
      const current = readAssignees(task);
      const unchanged = to ? current.includes(to) : current.length === 0;
      if (!unchanged) {
        try {
          await applyApiTaskAssignment(ctx, teamMember, task, to ?? undefined);
        } catch (error) {
          const msg = error instanceof ConvexError && typeof error.data === "string" ? error.data : error instanceof Error ? error.message : String(error);
          throw new ConvexError(`assignedTo: ${msg}`);
        }
        assigneeChanged = true;
      }
    }

    const now = Date.now();
    const changes: Record<string, any> = {};
    const before: Record<string, any> = {};

    const fields = ["title", "description", "priority", "activityType", "dueDate", "tags", "checklist"] as const;
    for (const field of fields) {
      if (args[field] !== undefined && JSON.stringify(args[field]) !== JSON.stringify((task as any)[field])) {
        changes[field] = args[field];
        before[field] = (task as any)[field];
      }
    }

    if (Object.keys(changes).length === 0) {
      if (assigneeChanged) await syncFollowUpForTask(ctx, args.taskId);
      return null;
    }

    if (changes.title || changes.description || changes.tags) {
      const searchExtras = await resolveSearchExtras(ctx, {
        labelIds: task.labelIds,
        projectId: task.projectId,
      });
      changes.searchText = buildTaskSearchText({
        title: changes.title ?? task.title,
        description: changes.description ?? task.description,
        tags: changes.tags ?? task.tags,
        labelNames: searchExtras.labelNames,
        projectName: searchExtras.projectName,
      });
    }

    // Mudou a data: o lembrete antecipado agendado vira obsoleto e é reagendado
    if ("dueDate" in changes) {
      changes.preDueReminderSentAt = undefined;
    }

    await ctx.db.patch(args.taskId, { ...changes, updatedAt: now });

    if ("dueDate" in changes) {
      await schedulePreDueReminder(ctx, args.taskId, changes.dueDate, task.reminderMinutesBefore);
      await scheduleDueReminder(ctx, task, changes.dueDate, now);
    }

    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "update",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      changes: { before, after: changes },
      metadata: { title: task.title },
      description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes: { before, after: changes } }),
      severity: "low",
      createdAt: now,
    });

    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.updated",
      payload: { taskId: args.taskId, changes },
    });

    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Internal: Complete task
export const internalCompleteTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const task = await requireTaskOfMember(ctx, args.taskId, teamMember);
    // Carteira por responsável: tarefa fora dela = o mesmo "Task not found" da inexistente.
    await assertTaskAccess(ctx, teamMember, task);
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks", isOwn: isTaskOfMember(task, teamMember._id) });

    await applyCompletion(ctx, task, teamMember, Date.now());

    return null;
  },
});

// Internal: Delete task
export const internalDeleteTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
    /** REST: a chave usada vai para a auditoria da exclusão (P2-3). */
    apiKeyId: v.optional(v.id("apiKeys")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const task = await requireTaskOfMember(ctx, args.taskId, teamMember);
    // Carteira por responsável: tarefa fora dela = o mesmo "Task not found" da inexistente.
    await assertTaskAccess(ctx, teamMember, task);
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks", isOwn: isTaskOfMember(task, teamMember._id) });

    const now = Date.now();

    await ctx.db.insert("auditLogs", {
      organizationId: task.organizationId,
      entityType: "task",
      entityId: args.taskId,
      action: "delete",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      metadata: { title: task.title, ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}) },
      description: buildAuditDescription({ action: "delete", entityType: "task", metadata: { title: task.title } }),
      severity: "high",
      createdAt: now,
    });

    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.deleted",
      payload: { taskId: args.taskId, title: task.title },
    });

    await resolveFollowUpForDeletedTask(ctx, args.taskId);
    await unlinkTaskReferences(ctx, [task]);

    const comments = await ctx.db.query("taskComments")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .collect();
    for (const comment of comments) {
      await ctx.db.delete(comment._id);
    }

    await resolveTaskNotifications(ctx, task, "task_deleted", teamMember._id);
    await ctx.db.delete(args.taskId);

    return null;
  },
});

// Internal: Assign task
export const internalAssignTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    assignedTo: v.optional(v.id("teamMembers")),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const task = await requireTaskOfMember(ctx, args.taskId, teamMember);
    // Carteira por responsável: tarefa fora dela = o mesmo "Task not found" da inexistente.
    await assertTaskAccess(ctx, teamMember, task);
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks", isOwn: isTaskOfMember(task, teamMember._id) });

    await applyApiTaskAssignment(ctx, teamMember, task, args.assignedTo);
    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

/**
 * Atribuição de tarefa pela API (POST /tasks/assign e `assignedTo` de POST /tasks/update): responsável único (ou
 * nenhum), validado por `assertAssignableMember`, com audit, webhook `task.assigned` e aviso ao responsável novo.
 */
async function applyApiTaskAssignment(
  ctx: MutationCtx,
  teamMember: Doc<"teamMembers">,
  task: Doc<"tasks">,
  assignedTo: Id<"teamMembers"> | undefined
): Promise<void> {
  const oldAssignedTo = task.assignedTo;
  const previousAssignees = readAssignees(task);
  const now = Date.now();
  // O responsável vem do cliente da API: tem que ser da org da task
  const assignees = assignedTo
    ? await normalizeAssignees(ctx, task.organizationId, [assignedTo])
    : [];
  const newAssignee = assignees[0] ? await ctx.db.get(assignees[0]) : null;

  await ctx.db.patch(task._id, {
    assignedTo: assignees[0],
    assigneeIds: assignees,
    updatedAt: now,
  });

  await ctx.db.insert("auditLogs", {
    organizationId: task.organizationId,
    entityType: "task",
    entityId: task._id,
    action: "assign",
    actorId: teamMember._id,
    actorType: teamMember.type === "ai" ? "ai" : "human",
    changes: { before: { assignedTo: oldAssignedTo }, after: { assignedTo } },
    metadata: { title: task.title, assigneeName: newAssignee?.name },
    description: buildAuditDescription({ action: "assign", entityType: "task", metadata: { title: task.title, assigneeName: newAssignee?.name }, changes: { before: { assignedTo: oldAssignedTo }, after: { assignedTo } } }),
    severity: "medium",
    createdAt: now,
  });

  await scheduleWebhookEvent(ctx, {
    organizationId: task.organizationId,
    event: "task.assigned",
    payload: { taskId: task._id, oldAssignedTo, newAssignedTo: assignedTo },
  });

  // Notificação in-app + e-mail (só responsável novo, nunca o ator)
  if (assignees.length > 0) {
    await notifyNewAssignees(ctx, {
      task: { _id: task._id, title: task.title, dueDate: task.dueDate, organizationId: task.organizationId },
      assignees,
      previousAssignees,
      actor: teamMember,
    });
  }
}

// Internal: Snooze task
export const internalSnoozeTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    snoozedUntil: v.number(),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const task = await requireTaskOfMember(ctx, args.taskId, teamMember);
    // Carteira por responsável: tarefa fora dela = o mesmo "Task not found" da inexistente.
    await assertTaskAccess(ctx, teamMember, task);
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks", isOwn: isTaskOfMember(task, teamMember._id) });

    await snoozeTaskCore(ctx, task, teamMember, args.snoozedUntil, Date.now());
    await syncFollowUpForTask(ctx, args.taskId);

    return null;
  },
});

// Internal: Bulk update
export const internalBulkUpdate = internalMutation({
  args: {
    taskIds: v.array(v.id("tasks")),
    action: v.union(v.literal("complete"), v.literal("cancel"), v.literal("assign"), v.literal("delete")),
    assignedTo: v.optional(v.id("teamMembers")),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    if (args.taskIds.length === 0) return null;

    const now = Date.now();
    // O lote é sempre da org de quem age: ids de outro tenant são ignorados.
    const organizationId = teamMember.organizationId;
    const toDelete: Doc<"tasks">[] = [];
    const processedIds: Id<"tasks">[] = [];
    // Carteira: escopo uma vez; tarefa invisível ao restrito sai como a de outra org (espelho de `bulkUpdateTasks`).
    const sees = taskVisibility(ctx, await loadMemberScope(ctx, teamMember));

    for (const taskId of args.taskIds) {
      const task = await ctx.db.get(taskId);
      if (!task || task.organizationId !== organizationId) continue;
      if (!(await sees(task))) continue;
      assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks", isOwn: isTaskOfMember(task, teamMember._id) });
      processedIds.push(taskId);

      if (args.action === "complete") {
        // Mesmo fluxo do completeTask: done column, webhook por task, recorrência
        await applyCompletion(ctx, task, teamMember, now);
      } else if (args.action === "cancel") {
        await ctx.db.patch(taskId, { status: "cancelled", updatedAt: now });
        await resolveTaskNotifications(ctx, task, "task_cancelled", teamMember._id);
        await syncFollowUpForTask(ctx, taskId);
      } else if (args.action === "assign") {
        const assignees = args.assignedTo
          ? await normalizeAssignees(ctx, task.organizationId, [args.assignedTo])
          : [];
        await ctx.db.patch(taskId, {
          assignedTo: assignees[0],
          assigneeIds: assignees,
          updatedAt: now,
        });
        await syncFollowUpForTask(ctx, taskId);
      } else if (args.action === "delete") {
        toDelete.push(task);
      }
    }

    if (toDelete.length > 0) {
      for (const task of toDelete) {
        await resolveFollowUpForDeletedTask(ctx, task._id);
      }
      await unlinkTaskReferences(ctx, toDelete);
      for (const task of toDelete) {
        const comments = await ctx.db.query("taskComments")
          .withIndex("by_task", (q) => q.eq("taskId", task._id))
          .collect();
        for (const comment of comments) {
          await ctx.db.delete(comment._id);
        }
        await resolveTaskNotifications(ctx, task, "task_deleted", teamMember._id);
        await ctx.db.delete(task._id);
      }
    }

    if (processedIds.length > 0) {
      await ctx.db.insert("auditLogs", {
        organizationId,
        entityType: "task",
        entityId: processedIds[0],
        action: args.action === "delete" ? "delete" : "update",
        actorId: teamMember._id,
        actorType: teamMember.type === "ai" ? "ai" : "human",
        metadata: { bulkAction: args.action, count: processedIds.length },
        description: `Bulk ${args.action} on ${processedIds.length} tasks`,
        severity: args.action === "delete" ? "high" : "medium",
        createdAt: now,
      });

      await scheduleWebhookEvent(ctx, {
        organizationId,
        event: `task.bulk_${args.action}`,
        payload: { taskIds: processedIds, action: args.action },
      });
    }

    return null;
  },
});

// Tolerância do disparo: o scheduler pode acordar alguns ms antes do prazo.
const REMINDER_EARLY_TOLERANCE_MS = 60_000;
// Até aqui depois do prazo o lembrete ainda é "vence agora"; além disso é lembrete adiado.
const REMINDER_DUE_NOW_WINDOW_MS = 5 * 60_000;

/** `triggerReminder`: "vence agora" para cada responsável humano vivo (sem duplicar o aviso antecipado não lido). */
async function notifyReminderDue(ctx: MutationCtx, task: Doc<"tasks">, now: number): Promise<void> {
  const assignees = [...new Set(readAssignees(task))];
  if (assignees.length === 0) return;
  // Adiado ("Adiar" reagenda para `snoozedUntil`): já passou do prazo, então não é "vence agora"
  // e o aviso antecipado antigo não vale como dedupe.
  const snoozed = task.dueDate != null && now - task.dueDate > REMINDER_DUE_NOW_WINDOW_MS;
  // Não lidos da tarefa, do mais novo ao mais antigo (o pré-aviso é mais novo que a
  // atribuição). Teto 100: por tarefa há poucos não lidos (atribuição, prazo, atraso, menções).
  const unreadDue =
    task.preDueReminderSentAt && !snoozed
      ? await ctx.db
          .query("notifications")
          .withIndex("by_task_and_read", (q) => q.eq("taskId", task._id).eq("readAt", undefined))
          .order("desc")
          .take(100)
      : [];
  const alreadyWarned = new Set(unreadDue.filter((n) => n.type === "task_due_soon").map((n) => n.memberId));
  const copyFor = (locale: UiLocale) =>
    notificationCopy(
      {
        type: "task_due_soon",
        taskTitle: task.title,
        dueAt: task.dueDate,
        ...(snoozed ? { snoozed: true } : { dueNow: true }),
      },
      { locale }
    );
  for (const memberId of assignees) {
    if (alreadyWarned.has(memberId)) continue;
    // Sem e-mail de reserva: o template de "vence em breve" não serve para o lembrete no prazo.
    // createNotification recusa IA, removido e sem conta.
    await createNotification(ctx, {
      organizationId: task.organizationId,
      memberId,
      type: "task_due_soon",
      copyFor,
      taskId: task._id,
    });
  }
}

// Internal: Trigger reminder (idempotent)
export const triggerReminder = internalMutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return null;

    // Idempotent checks
    if (task.status !== "pending" && task.status !== "in_progress") return null;
    if (task.reminderTriggered) return null;

    // Check snooze
    const now = Date.now();
    if (task.snoozedUntil && task.snoozedUntil > now) return null;

    // Job de um prazo ANTIGO (o prazo foi adiado depois do agendamento): o job
    // do prazo novo dispara na hora certa — sem isto, este dispararia antes.
    if (task.dueDate != null && task.dueDate > now + REMINDER_EARLY_TOLERANCE_MS) return null;

    await ctx.db.patch(args.taskId, {
      reminderTriggered: true,
      updatedAt: now,
    });

    // Log activity if linked to lead
    if (task.leadId) {
      await ctx.db.insert("activities", {
        organizationId: task.organizationId,
        leadId: task.leadId,
        type: "task_created",
        actorId: task.createdBy,
        actorType: "system",
        content: `Reminder triggered: "${task.title}"`,
        metadata: { taskId: args.taskId },
        createdAt: now,
      });
    }

    // Aviso (sino + push/Telegram/e-mail conforme a política) aos responsáveis vivos:
    // reusa `task_due_soon` ("vence agora"). Se o lembrete antecipado ("vence em X
    // min") ainda está não lido, ele já avisou: não duplica.
    await notifyReminderDue(ctx, task, now);

    // Fire webhook
    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.reminder_triggered",
      payload: { taskId: args.taskId, title: task.title, dueDate: task.dueDate, assignedTo: task.assignedTo },
    });

    return null;
  },
});

// Internal: Lembrete antecipado (dueDate - reminderMinutesBefore), idempotente
export const triggerPreDueReminder = internalMutation({
  args: {
    taskId: v.id("tasks"),
    expectedDueDate: v.number(),
    // Opcional só por compatibilidade com jobs agendados antes deste campo existir.
    expectedMinutes: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return null;

    // Re-checagens: status ativo, agendamento não obsoleto, ainda não enviado
    if (task.status !== "pending" && task.status !== "in_progress") return null;
    if (task.dueDate !== args.expectedDueDate) return null;
    // O lembrete pode ter sido desligado (0/ausente) ou ter mudado de
    // antecedência depois deste job ser agendado — nos dois casos ele é obsoleto.
    if (!task.reminderMinutesBefore || task.reminderMinutesBefore <= 0) return null;
    if (args.expectedMinutes !== undefined && task.reminderMinutesBefore !== args.expectedMinutes) {
      return null;
    }
    if (task.preDueReminderSentAt) return null;

    const now = Date.now();
    // Snooze cobrindo o horário adia o lembrete (o snooze reagenda o seu próprio)
    if (task.snoozedUntil && task.snoozedUntil > now) return null;

    await ctx.db.patch(args.taskId, { preDueReminderSentAt: now, updatedAt: now });

    const dueDateLabel = formatDate(task.dueDate) ?? "N/A";

    const preDueTimeZone = await orgTimeZone(ctx, task.organizationId);
    for (const memberId of readAssignees(task)) {
      await createNotification(ctx, {
        organizationId: task.organizationId,
        memberId,
        type: "task_due_soon",
        copyFor: (locale) =>
          notificationCopy({ type: "task_due_soon", taskTitle: task.title, dueAt: task.dueDate }, { timeZone: preDueTimeZone, now, locale }),
        taskId: args.taskId,
        // E1: e-mail de reserva (+30 min, só se não lido); com pouca antecedência espera metade do que falta até o prazo.
        email: {
          eventType: "taskDueSoon",
          templateData: {
            taskTitle: task.title,
            dueDate: dueDateLabel,
            minutesBefore: task.reminderMinutesBefore,
            taskUrl: taskDeepLink(args.taskId),
          },
          deadlineAt: task.dueDate,
        },
      });
    }

    await scheduleWebhookEvent(ctx, {
      organizationId: task.organizationId,
      event: "task.due_soon",
      payload: {
        taskId: args.taskId,
        title: task.title,
        dueDate: task.dueDate,
        reminderMinutesBefore: task.reminderMinutesBefore,
        assigneeIds: readAssignees(task),
      },
    });

    return null;
  },
});

// Tamanho de cada um dos 4 ranges do cron de lembretes (status × reminderTriggered).
// Os ranges `false` são maiores porque carregam também os adiados (ver abaixo).
const OVERDUE_REMINDER_BATCH = { unset: 100, snoozedOrReset: 200 } as const;

export type OverdueReminderRange = {
  status: "pending" | "in_progress";
  triggered: false | undefined;
  docs: Doc<"tasks">[];
};

/**
 * Lembretes vencidos e não disparados, pelo índice
 * `by_type_and_status_and_reminder_and_due`, um range por status ativo ×
 * `reminderTriggered` (nasce AUSENTE na criação e vira `false` no snooze).
 * `.gt("dueDate", undefined)` exclui task sem prazo (no índice, `undefined`
 * ordena antes de qualquer número e cairia no `.lte`). Compartilhado pelo cron
 * e pelas ops de backlog (`internalCountCronBacklog`/`internalStampLegacyCronBacklog`).
 */
export async function overdueReminderRanges(
  ctx: QueryCtx | MutationCtx,
  now: number,
  limit?: number
): Promise<OverdueReminderRange[]> {
  const combos = (["pending", "in_progress"] as const).flatMap((status) =>
    ([undefined, false] as const).map((triggered) => ({ status, triggered }))
  );
  return await Promise.all(
    combos.map(async ({ status, triggered }) => ({
      status,
      triggered,
      docs: await ctx.db
        .query("tasks")
        .withIndex("by_type_and_status_and_reminder_and_due", (q) =>
          q
            .eq("type", "reminder")
            .eq("status", status)
            .eq("reminderTriggered", triggered)
            .gt("dueDate", undefined)
            .lte("dueDate", now)
        )
        .take(
          limit ??
            (triggered === false
              ? OVERDUE_REMINDER_BATCH.snoozedOrReset
              : OVERDUE_REMINDER_BATCH.unset)
        ),
    }))
  );
}

/** Tarefas listadas no e-mail-resumo de atrasadas (o resto vira "e mais N"). */
const OVERDUE_SUMMARY_LIST_CAP = 10;

// Internal: Process overdue reminders (cron de RESGATE — o lembrete de cada
// task já é agendado por `runAfter` no create/snooze). Lê só o que está
// vencido e ainda não disparou, por índice e no deployment inteiro: a antiga
// `take(500)` sem range lia 500 tasks a cada tick e deixava orgs do fim do
// índice sem lembrete.
//
// Limite conhecido: lembrete ADIADO (reminderTriggered:false, dueDate vencido,
// snoozedUntil futuro) é pulado em JS mas ocupa vaga no range `false`. Com mais
// de 200 adiados por status no deployment, vencidos reais ordenados depois
// deles esperam a rodada seguinte (o job por task, agendado no snooze, segue
// valendo — o atraso é só do resgate).
export const processOverdueReminders = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (cronsDisabled()) return null;
    const now = Date.now();

    const overdueTasks = (await overdueReminderRanges(ctx, now)).flatMap((r) => r.docs);
    // Fuso por org (textos do sino), uma leitura por org da rodada.
    const zones = new Map<Id<"organizations">, string | undefined>();
    const overdueByMember = new Map<
      Id<"teamMembers">,
      {
        organizationId: Id<"organizations">;
        tasks: { id: Id<"tasks">; title: string; dueDate: string }[];
        notificationIds: Id<"notifications">[];
      }
    >();

    for (const task of overdueTasks) {
      // Snoozada (reminderTriggered:false) fica no range até o snooze vencer,
      // quando o job da própria task dispara e grava `true`.
      if (task.snoozedUntil && task.snoozedUntil > now) continue;

      await ctx.db.patch(task._id, {
        reminderTriggered: true,
        updatedAt: now,
      });

      await scheduleWebhookEvent(ctx, {
        organizationId: task.organizationId,
        event: "task.reminder_triggered",
        payload: { taskId: task._id, title: task.title, dueDate: task.dueDate, assignedTo: task.assignedTo },
      });

      // Notificação in-app + e-mail para todos os responsáveis
      if (!zones.has(task.organizationId)) zones.set(task.organizationId, await orgTimeZone(ctx, task.organizationId));
      const tz = zones.get(task.organizationId);
      for (const memberId of readAssignees(task)) {
        const notificationId = await createNotification(ctx, {
          organizationId: task.organizationId,
          memberId,
          type: "task_overdue",
          copyFor: (locale) => notificationCopy({ type: "task_overdue", taskTitle: task.title, dueAt: task.dueDate }, { timeZone: tz, now, locale }),
          taskId: task._id,
        });

        // E-mail agrupado por membro na rodada (C1): acumula aqui, envia depois do loop.
        const bucket = overdueByMember.get(memberId) ?? { organizationId: task.organizationId, tasks: [], notificationIds: [] };
        bucket.tasks.push({ id: task._id, title: task.title, dueDate: formatDate(task.dueDate) ?? "N/A" });
        if (notificationId) bucket.notificationIds.push(notificationId);
        overdueByMember.set(memberId, bucket);
      }
    }

    // Um e-mail por membro e rodada: 1 tarefa = o e-mail de sempre; 2+ = resumo (flag `taskOverdue`).
    // E1: rede de segurança (+30 min) — sai se ALGUM aviso de atrasada do membro ainda não foi lido.
    for (const [memberId, bucket] of overdueByMember) {
      const [first] = bucket.tasks;
      await scheduleSafetyNetEmail(ctx, {
        organizationId: bucket.organizationId,
        memberId,
        notificationIds: bucket.notificationIds,
        now,
        ...(bucket.tasks.length === 1
          ? {
              eventType: "taskOverdue",
              templateData: { taskTitle: first.title, dueDate: first.dueDate, taskUrl: taskDeepLink(first.id) },
            }
          : {
              eventType: "taskOverdueSummary",
              templateData: {
                count: bucket.tasks.length,
                tasks: bucket.tasks.slice(0, OVERDUE_SUMMARY_LIST_CAP).map((t) => ({
                  title: t.title,
                  dueDate: t.dueDate,
                  taskUrl: taskDeepLink(t.id),
                })),
                appUrl: appUrl(),
              },
            }),
      });
    }

    return null;
  },
});

// Tamanho de cada range do cron de recorrência (um por padrão).
const RECURRING_RESCUE_BATCH = 50;
const RECURRENCE_PATTERNS = ["daily", "weekly", "biweekly", "monthly"] as const;

export type UngeneratedRecurrenceRange = {
  pattern: (typeof RECURRENCE_PATTERNS)[number];
  docs: Doc<"tasks">[];
};

/**
 * Concluídas recorrentes que NUNCA geraram sucessor, um range por padrão, pelo
 * índice `by_status_and_recurrence_pattern_and_generated`. Compartilhado pelo
 * cron e pelas ops de backlog.
 */
export async function ungeneratedRecurrenceRanges(
  ctx: QueryCtx | MutationCtx,
  limit: number = RECURRING_RESCUE_BATCH
): Promise<UngeneratedRecurrenceRange[]> {
  return await Promise.all(
    RECURRENCE_PATTERNS.map(async (pattern) => ({
      pattern,
      docs: await ctx.db
        .query("tasks")
        .withIndex("by_status_and_recurrence_pattern_and_generated", (q) =>
          q
            .eq("status", "completed")
            .eq("recurrence.pattern", pattern)
            .eq("recurrence.lastGeneratedAt", undefined)
        )
        .take(limit),
    }))
  );
}

// Internal: Process recurring tasks — REDE DE SEGURANÇA. A próxima instância
// nasce na própria conclusão (`generateNextRecurrence` em lib/taskOps.ts);
// aqui só se resgata, por índice, a concluída recorrente que NUNCA gerou
// (`recurrence.lastGeneratedAt` ausente): tarefa legada, ou conclusão cuja
// geração falhou. O núcleo grava `lastGeneratedAt` também quando pula (fim da
// recorrência / sucessor existente) e, aqui, quando a geração LANÇA (log
// `taskRecurrenceFailed`), então ninguém fica no range para sempre.
// Limite conhecido: o resgate NÃO cobre "reabrir e concluir de novo" — a task
// já tem `lastGeneratedAt` (< completedAt) e está fora do range; esse caso é
// só do caminho de conclusão (`applyTaskCompletion` / `updateTask`).
export const processRecurringTasks = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (cronsDisabled()) return null;
    const now = Date.now();

    const pages = await ungeneratedRecurrenceRanges(ctx);

    // Uma task com dado ruim não trava o lote: erro logado e carimbado.
    for (const task of pages.flatMap((p) => p.docs)) {
      await generateNextRecurrenceSafely(ctx, task, now, { stampOnFailure: true });
    }

    return null;
  },
});

// Internal: Migração P1 (batches com cursor)
//  - parentTaskId legado é linhagem de recorrência → vira recurrenceSourceId
//  - backfill de assigneeIds a partir de assignedTo
//
// Re-executar é seguro: o remapeamento de parentTaskId só toca tasks COM
// `recurrence` (as instâncias legadas herdavam a recorrência do original), então
// subtarefas de verdade criadas depois do P1 ficam intactas. Para uma garantia
// extra em orgs grandes, passe `createdBefore` com o timestamp do deploy do P1 —
// tasks criadas a partir daí são ignoradas.
export const migrateTasksP1 = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    createdBefore: v.optional(v.number()),
  },
  returns: v.object({
    processed: v.number(),
    migrated: v.number(),
    isDone: v.boolean(),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const batchSize = Math.min(args.batchSize ?? 200, 500);

    const page = await ctx.db.query("tasks").paginate({
      numItems: batchSize,
      cursor: args.cursor ?? null,
    });

    const now = Date.now();
    let migrated = 0;

    for (const task of page.page) {
      if (args.createdBefore !== undefined && task.createdAt >= args.createdBefore) continue;

      const patch: Record<string, any> = {};

      if (task.parentTaskId && !task.recurrenceSourceId && task.recurrence) {
        patch.recurrenceSourceId = task.parentTaskId;
        patch.parentTaskId = undefined;
      }
      if (!task.assigneeIds) {
        patch.assigneeIds = task.assignedTo ? [task.assignedTo] : [];
      }

      if (Object.keys(patch).length > 0) {
        await ctx.db.patch(task._id, { ...patch, updatedAt: now });
        migrated++;
      }
    }

    return {
      processed: page.page.length,
      migrated,
      isDone: page.isDone,
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});
