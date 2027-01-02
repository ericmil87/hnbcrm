/**
 * Núcleo compartilhado de TAREFAS — conclusão e comentário.
 *
 * Vive em lib/ para não criar ciclo de módulos: o follow-up da IA
 * (`lib/followUpOps.ts`, importado por `tasks.ts`) precisa concluir a tarefa e
 * comentar nela, e `tasks.ts` não pode importar de volta quem o importa. A
 * lógica em si é a MESMA de sempre — `tasks.ts` e `taskComments.ts` delegam
 * para cá, e não existe um segundo caminho de "concluir tarefa" no produto.
 */
import { resolveEntityNotifications, resolveTaskNotifications } from "./notificationResolve";
import { MutationCtx, QueryCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { buildAuditDescription } from "./auditDescription";
import { createNotification, filterMembersOfOrg, orgTimeZone } from "./notify";
import { notificationCopy } from "./notificationCopy";
import { appUrl as resolveAppUrl } from "./appUrl";
import { scheduleWebhookEvent } from "./webhookDispatch";
import { buildTaskSearchText } from "./taskSearchText";

/** Espaçamento entre tasks numa coluna do kanban (inserir no meio sem renumerar). */
export const ORDER_STEP = 1000;

const MENTION_EXCERPT_LENGTH = 240;

export function taskDeepLink(taskId: Id<"tasks">): string {
  return `${resolveAppUrl()}/app/tarefas?task=${taskId}`;
}

// ── Aviso de atribuição (porta única, usada por tasks.ts e pelo follow-up da IA) ──

// Notifica (in-app + e-mail) só os responsáveis NOVOS, nunca o ator. B2: quem
// DEIXOU de ser responsável tem o `task_assigned` não lido resolvido (porta única).
export async function notifyNewAssignees(
  ctx: MutationCtx,
  opts: {
    task: { _id: Id<"tasks">; title: string; dueDate?: number; organizationId: Id<"organizations"> };
    assignees: Id<"teamMembers">[];
    previousAssignees: Id<"teamMembers">[];
    actor: Doc<"teamMembers">;
  }
): Promise<void> {
  const previous = new Set(opts.previousAssignees);
  const current = new Set(opts.assignees);
  for (const memberId of previous) {
    if (current.has(memberId)) continue;
    await resolveEntityNotifications(ctx, {
      organizationId: opts.task.organizationId,
      target: { taskId: opts.task._id },
      memberId,
      resolvedByMemberId: opts.actor._id,
      reason: "task_unassigned",
      types: ["task_assigned"],
    });
  }
  // Ids podem vir do cliente (API/MCP): só notifica membros da org da task —
  // o e-mail não tem gate de org em dispatchNotification.
  const allowed = await filterMembersOfOrg(ctx, opts.task.organizationId, opts.assignees);
  const fresh = allowed.filter((id) => !previous.has(id) && id !== opts.actor._id);
  const timeZone = fresh.length > 0 && opts.task.dueDate ? await orgTimeZone(ctx, opts.task.organizationId) : undefined;
  const now = Date.now();

  for (const memberId of allowed) {
    if (previous.has(memberId)) continue;
    if (memberId === opts.actor._id) continue;

    await createNotification(ctx, {
      organizationId: opts.task.organizationId,
      memberId,
      type: "task_assigned",
      copyFor: (locale) => notificationCopy(
        { type: "task_assigned", taskTitle: opts.task.title, actorName: opts.actor.name, dueAt: opts.task.dueDate }, { timeZone, now, locale }),
      taskId: opts.task._id,
      actorId: opts.actor._id,
      // E1: e-mail de reserva (+30 min, só se o aviso ainda não foi lido).
      email: {
        eventType: "taskAssigned",
        templateData: {
          taskTitle: opts.task.title,
          dueDate: opts.task.dueDate ? new Date(opts.task.dueDate).toLocaleDateString("pt-BR") : undefined,
          assignedByName: opts.actor.name,
          leadTitle: undefined,
          taskUrl: taskDeepLink(opts.task._id),
        },
      },
    });
  }
}

// ── Colunas do kanban ──

export async function columnsOfProject(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"taskProjects">
): Promise<Doc<"taskColumns">[]> {
  const columns = await ctx.db
    .query("taskColumns")
    .withIndex("by_project_and_order", (q) => q.eq("projectId", projectId))
    .collect();
  return columns.sort((a, b) => a.order - b.order);
}

export async function doneColumnForProject(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"taskProjects">
) {
  const columns = await columnsOfProject(ctx, projectId);
  return columns.find((c) => c.isDoneColumn) ?? null;
}

export async function nextOrderInColumn(
  ctx: QueryCtx | MutationCtx,
  columnId: Id<"taskColumns">
): Promise<number> {
  // O índice já ordena por `order`: a última linha é o maior valor da coluna.
  const last = await ctx.db
    .query("tasks")
    .withIndex("by_column_and_order", (q) => q.eq("columnId", columnId))
    .order("desc")
    .first();
  return (last?.order ?? 0) + ORDER_STEP;
}

/** Coluna default de um projeto: a de menor `order` que não seja done column. */
export async function defaultColumnForProject(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"taskProjects">
) {
  const columns = await columnsOfProject(ctx, projectId);
  return columns.find((c) => !c.isDoneColumn) ?? columns[0] ?? null;
}

// ── Responsáveis e lembretes ──

/** `assigneeIds` é a fonte de verdade; `assignedTo` é o espelho legado (= assigneeIds[0]). */
export function readTaskAssignees(task: {
  assigneeIds?: Id<"teamMembers">[];
  assignedTo?: Id<"teamMembers">;
}): Id<"teamMembers">[] {
  if (task.assigneeIds && task.assigneeIds.length > 0) return task.assigneeIds;
  return task.assignedTo ? [task.assignedTo] : [];
}

/** Lembrete antecipado: agenda o disparo para dueDate - minutos. */
export async function schedulePreDueReminder(
  ctx: MutationCtx,
  taskId: Id<"tasks">,
  dueDate?: number,
  reminderMinutesBefore?: number
): Promise<void> {
  if (!dueDate || !reminderMinutesBefore || reminderMinutesBefore <= 0) return;
  const fireAt = dueDate - reminderMinutesBefore * 60_000;
  const delay = Math.max(0, fireAt - Date.now());
  // `expectedMinutes` viaja junto para o trigger detectar agendamento obsoleto
  // (usuário desligou o lembrete ou trocou a antecedência depois de agendado).
  await ctx.scheduler.runAfter(delay, internal.tasks.triggerPreDueReminder, {
    taskId,
    expectedDueDate: dueDate,
    expectedMinutes: reminderMinutesBefore,
  });
}

/**
 * Lembrete NO PRAZO de uma task `type:"reminder"` ativa: agenda
 * `triggerReminder` para `dueDate`. É o caminho principal — o cron
 * `processOverdueReminders` (1 h) é só resgate. Agendar a mais é inofensivo:
 * `triggerReminder` é idempotente e ignora job de prazo antigo.
 */
export async function scheduleDueReminder(
  ctx: MutationCtx,
  task: { _id: Id<"tasks">; type: Doc<"tasks">["type"]; status: Doc<"tasks">["status"] },
  dueDate: number | undefined,
  now: number
): Promise<void> {
  if (task.type !== "reminder" || !dueDate) return;
  if (task.status !== "pending" && task.status !== "in_progress") return;
  await ctx.scheduler.runAfter(Math.max(0, dueDate - now), internal.tasks.triggerReminder, {
    taskId: task._id,
  });
}

// ── Criação e edição (núcleos) ──

// searchText inclui nomes de labels + nome do projeto (resolvidos na escrita).
export async function resolveTaskSearchExtras(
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

export type NewTaskFields = Omit<
  Doc<"tasks">,
  "_id" | "_creationTime" | "status" | "searchText" | "createdBy" | "createdAt" | "updatedAt"
>;

/**
 * Nova tarefa pendente (app e Copiloto): linha, lembretes, audit, activity do lead, webhook
 * `task.created` e aviso de atribuição. Quem chama já autorizou o ator e validou os vínculos.
 */
export async function createTaskCore(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  fields: NewTaskFields,
  now: number,
  opts?: { extraMetadata?: Record<string, unknown>; activityContent?: string }
): Promise<Id<"tasks">> {
  const { organizationId, title, type, priority, dueDate, leadId, assignedTo, assigneeIds, projectId, columnId } = fields;
  const searchExtras = await resolveTaskSearchExtras(ctx, { labelIds: fields.labelIds, projectId });
  const taskId = await ctx.db.insert("tasks", {
    ...fields,
    status: "pending",
    createdBy: actor._id,
    searchText: buildTaskSearchText({
      title,
      description: fields.description,
      tags: fields.tags,
      labelNames: searchExtras.labelNames,
      projectName: searchExtras.projectName,
    }),
    createdAt: now,
    updatedAt: now,
  });

  await scheduleDueReminder(ctx, { _id: taskId, type, status: "pending" }, dueDate, now);
  await schedulePreDueReminder(ctx, taskId, dueDate, fields.reminderMinutesBefore);

  const actorType = actor.type === "ai" ? "ai" : "human";
  await ctx.db.insert("auditLogs", {
    organizationId,
    entityType: "task",
    entityId: taskId,
    action: "create",
    actorId: actor._id,
    actorType,
    metadata: { title, type, ...(opts?.extraMetadata ?? {}) },
    description: buildAuditDescription({ action: "create", entityType: "task", metadata: { title } }),
    severity: "medium",
    createdAt: now,
  });

  if (leadId) {
    await ctx.db.insert("activities", {
      organizationId,
      leadId,
      type: "task_created",
      actorId: actor._id,
      actorType,
      content: opts?.activityContent ?? `Task "${title}" created`,
      metadata: { taskId, type, ...(opts?.extraMetadata ?? {}) },
      createdAt: now,
    });
  }

  await scheduleWebhookEvent(ctx, {
    organizationId,
    event: "task.created",
    payload: { taskId, title, type, priority, dueDate, assignedTo, assigneeIds, projectId, columnId },
  });

  // Notificação (in-app + e-mail) para cada responsável, exceto o ator
  await notifyNewAssignees(ctx, {
    task: { _id: taskId, title, dueDate, organizationId },
    assignees: assigneeIds ?? [],
    previousAssignees: [],
    actor,
  });

  return taskId;
}

/** Campos simples, diffados aqui. A ordem é a das chaves em `changes` (auditoria e webhook). */
const SIMPLE_TASK_FIELDS = [
  "title", "description", "priority", "activityType", "dueDate", "status", "tags", "recurrence",
  "reminderMinutesBefore", "checklist", "type",
] as const;
export type TaskFieldsPatch = Partial<Pick<Doc<"tasks">, (typeof SIMPLE_TASK_FIELDS)[number]>>;

/**
 * Edição de tarefa (app, REST e Copiloto): diff, searchText, lembretes, patch, audit e webhook
 * `task.updated`. `validated` são mudanças que quem chama já conferiu (vínculos, responsáveis,
 * projeto). Sem mudança devolve `null` e não grava nada. Quem chama já autorizou o ator e roda
 * `syncFollowUpForTask` depois (como em `snoozeTaskCore`).
 *
 * Prazo novo NO FUTURO rearma o lembrete (`reminderTriggered:false`) e descarta o adiamento, mesmo um que
 * termine DEPOIS do prazo novo: o prazo é a decisão mais recente, e o adiamento antigo calaria o
 * aviso na hora prometida. Prazo novo já passado não rearma nem agenda nada (avisaria na hora).
 * `reminderTriggered`/`snoozedUntil` não entram em `changes`.
 */
export async function updateTaskFieldsCore(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  actor: Doc<"teamMembers">,
  patch: TaskFieldsPatch,
  now: number,
  extraMetadata?: Record<string, unknown>,
  validated?: { changes: Record<string, any>; before: Record<string, any> }
): Promise<Record<string, any> | null> {
  const changes: Record<string, any> = {};
  const before: Record<string, any> = {};
  for (const field of SIMPLE_TASK_FIELDS) {
    const value = patch[field];
    if (value !== undefined && JSON.stringify(value) !== JSON.stringify(task[field])) {
      changes[field] = value;
      before[field] = task[field];
    }
  }
  Object.assign(changes, validated?.changes);
  Object.assign(before, validated?.before);
  if (Object.keys(changes).length === 0) return null;

  // Rebuild searchText if title/description/tags/labels/project changed
  if (changes.title || changes.description || changes.tags || changes.labelIds || "projectId" in changes) {
    const searchExtras = await resolveTaskSearchExtras(ctx, {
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

  const dueChanged = "dueDate" in changes;
  const preDueChanged = dueChanged || "reminderMinutesBefore" in changes;
  if (preDueChanged) changes.preDueReminderSentAt = undefined;

  const dueDate: number | undefined = changes.dueDate ?? task.dueDate;
  const upcoming = dueDate !== undefined && dueDate > now;
  const rearm = dueChanged && upcoming;

  await ctx.db.patch(task._id, {
    ...changes,
    ...(rearm ? { reminderTriggered: false, snoozedUntil: undefined } : {}),
    ...(changes.type === "reminder" ? { reminderTriggered: false } : {}),
    updatedAt: now,
  });

  if (preDueChanged && upcoming) {
    await schedulePreDueReminder(
      ctx,
      task._id,
      dueDate,
      changes.reminderMinutesBefore ?? task.reminderMinutesBefore
    );
  }
  // Prazo novo ou virou lembrete: agenda o disparo (o cron de resgate roda só de hora em hora).
  if (rearm || (!dueChanged && "type" in changes)) {
    // Virou lembrete com adiamento vigente: o disparo é no fim do adiamento.
    const fireAt = !dueChanged && dueDate && task.snoozedUntil && task.snoozedUntil > dueDate ? task.snoozedUntil : dueDate;
    await scheduleDueReminder(
      ctx,
      { _id: task._id, type: changes.type ?? task.type, status: changes.status ?? task.status },
      fireAt,
      now
    );
  }

  await ctx.db.insert("auditLogs", {
    organizationId: task.organizationId,
    entityType: "task",
    entityId: task._id,
    action: "update",
    actorId: actor._id,
    actorType: actor.type === "ai" ? "ai" : "human",
    changes: { before, after: changes },
    metadata: { title: task.title, ...(extraMetadata ?? {}) },
    description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes: { before, after: changes } }),
    severity: "low",
    createdAt: now,
  });

  await scheduleWebhookEvent(ctx, {
    organizationId: task.organizationId,
    event: "task.updated",
    payload: { taskId: task._id, changes },
  });

  return changes;
}

// ── Recorrência (núcleo ÚNICO) ──

export type RecurrenceOutcome =
  | "generated"
  | "not_recurring"
  | "already_generated"
  | "ended"
  | "has_successor";

/** Próximo prazo de uma recorrência (sem prazo na origem → sem prazo na próxima). */
export function nextRecurrenceDueDate(
  dueDate: number | undefined,
  pattern: NonNullable<Doc<"tasks">["recurrence"]>["pattern"]
): number | undefined {
  if (!dueDate) return undefined;
  const d = new Date(dueDate);
  switch (pattern) {
    case "daily": d.setDate(d.getDate() + 1); break;
    case "weekly": d.setDate(d.getDate() + 7); break;
    case "biweekly": d.setDate(d.getDate() + 14); break;
    case "monthly": d.setMonth(d.getMonth() + 1); break;
  }
  return d.getTime();
}

/**
 * Gera a próxima instância de uma tarefa recorrente CONCLUÍDA. Chamado na
 * própria conclusão (`applyTaskCompletion`, `updateTask` com status) e pelo
 * cron `processRecurringTasks`, que virou só rede de segurança indexada.
 *
 * Idempotente: pula se já gerou depois desta conclusão (`lastGeneratedAt >=
 * completedAt`) ou se a linhagem já tem sucessor vivo (reabrir e concluir de
 * novo não duplica). Nos pulos por `endDate` vencido ou sucessor existente,
 * grava `recurrence.lastGeneratedAt` mesmo assim — sem efeito visível, mas tira
 * a origem do range do índice do cron, que só lê quem nunca gerou.
 */
export async function generateNextRecurrence(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  now: number
): Promise<RecurrenceOutcome> {
  const recurrence = task.recurrence;
  if (task.status !== "completed" || !recurrence) return "not_recurring";

  if (recurrence.lastGeneratedAt && recurrence.lastGeneratedAt >= (task.completedAt || 0)) {
    return "already_generated";
  }

  const markGenerated = async () => {
    await ctx.db.patch(task._id, { recurrence: { ...recurrence, lastGeneratedAt: now } });
  };

  if (recurrence.endDate && now > recurrence.endDate) {
    await markGenerated();
    return "ended";
  }

  const successors = await ctx.db
    .query("tasks")
    .withIndex("by_recurrence_source", (q) => q.eq("recurrenceSourceId", task._id))
    .take(10);
  if (successors.some((s) => s.status !== "cancelled")) {
    await markGenerated();
    return "has_successor";
  }

  const nextDueDate = nextRecurrenceDueDate(task.dueDate, recurrence.pattern);

  // A nova instância entra na coluna default (não-done) do projeto
  let columnId = task.columnId;
  let order = task.order;
  if (task.projectId) {
    const column = await defaultColumnForProject(ctx, task.projectId);
    columnId = column?._id;
    order = columnId ? await nextOrderInColumn(ctx, columnId) : undefined;
  }

  // Nova instância — linhagem via recurrenceSourceId (parentTaskId é hierarquia
  // de subtarefa). `lastGeneratedAt` NÃO é copiado: a instância nova nunca gerou
  // nada, e é isso que a deixa visível ao índice do cron quando for concluída.
  const nextTaskId = await ctx.db.insert("tasks", {
    organizationId: task.organizationId,
    title: task.title,
    description: task.description,
    type: task.type,
    status: "pending",
    priority: task.priority,
    activityType: task.activityType,
    dueDate: nextDueDate,
    leadId: task.leadId,
    contactId: task.contactId,
    assignedTo: task.assignedTo,
    assigneeIds: readTaskAssignees(task),
    createdBy: task.createdBy,
    recurrence: { pattern: recurrence.pattern, endDate: recurrence.endDate },
    recurrenceSourceId: task._id,
    parentTaskId: task.parentTaskId,
    projectId: task.projectId,
    columnId,
    order,
    labelIds: task.labelIds,
    reminderMinutesBefore: task.reminderMinutesBefore,
    checklist: task.checklist?.map((item) => ({ ...item, completed: false })),
    tags: task.tags,
    searchText: task.searchText,
    createdAt: now,
    updatedAt: now,
  });

  // Lembrete antecipado da nova instância (preDueReminderSentAt nasce limpo)
  await schedulePreDueReminder(ctx, nextTaskId, nextDueDate, task.reminderMinutesBefore);
  await scheduleDueReminder(
    ctx,
    { _id: nextTaskId, type: task.type, status: "pending" },
    nextDueDate,
    now
  );

  await ctx.db.patch(task._id, {
    recurrence: { ...recurrence, lastGeneratedAt: now },
    updatedAt: now,
  });
  return "generated";
}

/**
 * Wrapper da conclusão: a recorrência nunca derruba a conclusão da tarefa.
 * Falha por dado inesperado é logada e o cron de resgate tenta de novo.
 */
export async function generateNextRecurrenceSafely(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  now: number,
  opts?: { stampOnFailure?: boolean }
): Promise<void> {
  if (!task.recurrence) return;
  try {
    await generateNextRecurrence(ctx, task, now);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "taskRecurrenceFailed",
        taskId: task._id,
        stamped: opts?.stampOnFailure === true,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    // No cron de resgate: carimba para uma task que lança TODA vez não ocupar
    // a vaga do padrão para sempre (o erro fica no log para investigação).
    if (opts?.stampOnFailure) {
      await ctx.db.patch(task._id, { recurrence: { ...task.recurrence, lastGeneratedAt: now } });
    }
  }
}

// ── Conclusão (fluxo ÚNICO) ──

/**
 * Concluir uma tarefa: patch + done column do projeto + recorrência + audit +
 * activity + webhook. Usado por completeTask, internalCompleteTask,
 * moveTaskToColumn, o bulk e o follow-up da IA.
 */
export async function applyTaskCompletion(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  actor: Doc<"teamMembers">,
  now: number,
  placement?: { columnId: Id<"taskColumns">; order: number },
  /** Origem fora do app (Telegram F1): vai para o metadata do audit desta conclusão. */
  via?: "telegram" | "telegram_auto" | "copilot"
): Promise<void> {
  const patch: Record<string, any> = { status: "completed", completedAt: now, updatedAt: now };

  if (placement) {
    patch.columnId = placement.columnId;
    patch.order = placement.order;
  } else if (task.projectId) {
    const doneColumn = await doneColumnForProject(ctx, task.projectId);
    if (doneColumn && task.columnId !== doneColumn._id) {
      patch.columnId = doneColumn._id;
      patch.order = await nextOrderInColumn(ctx, doneColumn._id);
    }
  }

  await ctx.db.patch(task._id, patch);

  // B1: concluída → "vence em breve"/"atrasada"/"atribuída" deixam de valer.
  await resolveEntityNotifications(ctx, {
    organizationId: task.organizationId,
    target: { taskId: task._id },
    resolvedByMemberId: actor._id,
    reason: "task_completed",
    types: ["task_due_soon", "task_overdue", "task_assigned"],
  });

  // Recorrência: a próxima instância nasce NA MESMA transação da conclusão
  // (antes agendava a varredura inteira do cron a cada conclusão).
  if (task.recurrence) {
    await generateNextRecurrenceSafely(ctx, { ...task, ...patch } as Doc<"tasks">, now);
  }

  await ctx.db.insert("auditLogs", {
    organizationId: task.organizationId,
    entityType: "task",
    entityId: task._id,
    action: "update",
    actorId: actor._id,
    actorType: actor.type === "ai" ? "ai" : "human",
    changes: { before: { status: task.status }, after: { status: "completed" } },
    metadata: { title: task.title, ...(via ? { via } : {}) },
    description: buildAuditDescription({
      action: "update",
      entityType: "task",
      metadata: { title: task.title },
      changes: { before: { status: task.status }, after: { status: "completed" } },
    }),
    severity: "medium",
    createdAt: now,
  });

  if (task.leadId) {
    await ctx.db.insert("activities", {
      organizationId: task.organizationId,
      leadId: task.leadId,
      type: "task_completed",
      actorId: actor._id,
      actorType: actor.type === "ai" ? "ai" : "human",
      content: `Task "${task.title}" completed`,
      metadata: { taskId: task._id },
      createdAt: now,
    });
  }

  await scheduleWebhookEvent(ctx, {
    organizationId: task.organizationId,
    event: "task.completed",
    payload: { taskId: task._id, title: task.title },
  });
}

// ── Reabertura (inverso da conclusão) ──

/**
 * Reabre uma tarefa concluída, desfazendo o que `applyTaskCompletion` fez:
 * status/`completedAt`, done column → coluna anterior (ou a default do
 * projeto) e a próxima instância da recorrência gerada POR ESTA conclusão,
 * enquanto ainda intocada (pendente, nascida depois de `completedAt`) — ela é
 * cancelada e o carimbo `lastGeneratedAt` sai, para a próxima conclusão gerar
 * de novo. Usado pelo Desfazer do Telegram (F3). Devolve false se não estava
 * concluída.
 */
export async function reopenTaskCore(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  actor: Doc<"teamMembers">,
  now: number,
  opts: {
    status?: "pending" | "in_progress";
    previousColumnId?: Id<"taskColumns">;
    via?: "telegram" | "telegram_auto" | "copilot";
  } = {}
): Promise<boolean> {
  if (task.status !== "completed") return false;
  const status = opts.status ?? "pending";
  const patch: Record<string, any> = { status, completedAt: undefined, updatedAt: now };

  const column = task.columnId ? await ctx.db.get(task.columnId) : null;
  if (column?.isDoneColumn) {
    const previous = opts.previousColumnId ? await ctx.db.get(opts.previousColumnId) : null;
    const target =
      previous && previous.organizationId === task.organizationId && !previous.isDoneColumn && previous.projectId === task.projectId
        ? previous
        : task.projectId
          ? await defaultColumnForProject(ctx, task.projectId)
          : null;
    if (target) {
      patch.columnId = target._id;
      patch.order = await nextOrderInColumn(ctx, target._id);
    }
  }

  if (task.recurrence) {
    const successors = await ctx.db
      .query("tasks")
      .withIndex("by_recurrence_source", (q) => q.eq("recurrenceSourceId", task._id))
      .take(10);
    let canceled = 0;
    for (const next of successors) {
      if (next.status === "pending" && next.createdAt >= (task.completedAt ?? 0)) {
        await ctx.db.patch(next._id, { status: "cancelled", updatedAt: now });
        await resolveTaskNotifications(ctx, next, "task_cancelled");
        canceled++;
      }
    }
    if (canceled > 0) {
      const { lastGeneratedAt: _drop, ...recurrence } = task.recurrence as typeof task.recurrence & { lastGeneratedAt?: number };
      patch.recurrence = recurrence;
    }
  }

  await ctx.db.patch(task._id, patch);
  const changes = { before: { status: "completed" }, after: { status } };
  await ctx.db.insert("auditLogs", {
    organizationId: task.organizationId,
    entityType: "task",
    entityId: task._id,
    action: "update",
    actorId: actor._id,
    actorType: actor.type === "ai" ? "ai" : "human",
    changes,
    metadata: { title: task.title, reopened: true, ...(opts.via ? { via: opts.via } : {}) },
    description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes }),
    severity: "medium",
    createdAt: now,
  });
  if (task.leadId) {
    await ctx.db.insert("activities", {
      organizationId: task.organizationId,
      leadId: task.leadId,
      type: "note",
      actorId: actor._id,
      actorType: actor.type === "ai" ? "ai" : "human",
      content: `Tarefa "${task.title}" reaberta`,
      metadata: { taskId: task._id, reopened: true, ...(opts.via ? { via: opts.via } : {}) },
      createdAt: now,
    });
  }
  await scheduleWebhookEvent(ctx, {
    organizationId: task.organizationId,
    event: "task.updated",
    payload: { taskId: task._id, title: task.title, status },
  });
  return true;
}

// ── Comentário (núcleo ÚNICO) ──

function excerpt(content: string): string {
  const clean = content.trim();
  return clean.length > MENTION_EXCERPT_LENGTH
    ? `${clean.slice(0, MENTION_EXCERPT_LENGTH)}…`
    : clean;
}

/** Menção em comentário: in-app + e-mail para cada mencionado (menos o autor). */
async function notifyMentions(
  ctx: MutationCtx,
  opts: {
    task: Doc<"tasks">;
    content: string;
    mentionedUserIds?: Id<"teamMembers">[];
    author: Doc<"teamMembers">;
  }
): Promise<void> {
  const requested = [...new Set(opts.mentionedUserIds ?? [])].filter(
    (id) => id !== opts.author._id
  );
  if (requested.length === 0) return;

  // Os ids vêm do cliente: só notifica membros da org DA TASK (o e-mail não tem
  // gate de org em dispatchNotification — a barreira precisa ser aqui).
  const mentioned = await filterMembersOfOrg(ctx, opts.task.organizationId, requested);
  if (mentioned.length === 0) return;

  const snippet = excerpt(opts.content);
  const url = taskDeepLink(opts.task._id);

  for (const memberId of mentioned) {
    await createNotification(ctx, {
      organizationId: opts.task.organizationId,
      memberId,
      type: "task_comment_mention",
      copyFor: (locale) => notificationCopy({ type: "task_comment_mention", actorName: opts.author.name, taskTitle: opts.task.title, excerpt: opts.content }, { locale }),
      taskId: opts.task._id,
      actorId: opts.author._id,
      // E1: e-mail de reserva (+10 min, só se a menção ainda não foi lida).
      email: {
        eventType: "taskCommentMention",
        templateData: {
          authorName: opts.author.name,
          taskTitle: opts.task.title,
          taskId: opts.task._id,
          commentExcerpt: snippet,
          taskUrl: url,
        },
      },
    });
  }
}

/**
 * Insere um comentário numa tarefa com os mesmos efeitos colaterais de sempre:
 * activity (quando há lead), webhook e notificação de menção. A AUTORIZAÇÃO é
 * de quem chama — este núcleo confia no `author` recebido.
 */
export async function addTaskCommentCore(
  ctx: MutationCtx,
  opts: {
    task: Doc<"tasks">;
    author: Doc<"teamMembers">;
    content: string;
    mentionedUserIds?: Id<"teamMembers">[];
  }
): Promise<Id<"taskComments">> {
  const { task, author } = opts;
  const now = Date.now();

  const commentId = await ctx.db.insert("taskComments", {
    organizationId: task.organizationId,
    taskId: task._id,
    authorId: author._id,
    authorType: author.type === "ai" ? "ai" : "human",
    content: opts.content,
    mentionedUserIds: opts.mentionedUserIds,
    createdAt: now,
    updatedAt: now,
  });

  if (task.leadId) {
    await ctx.db.insert("activities", {
      organizationId: task.organizationId,
      leadId: task.leadId,
      type: "note",
      actorId: author._id,
      actorType: author.type === "ai" ? "ai" : "human",
      content: `Comment added on task "${task.title}"`,
      metadata: { taskId: task._id, commentId },
      createdAt: now,
    });
  }

  await scheduleWebhookEvent(ctx, {
    organizationId: task.organizationId,
    event: "task.comment_added",
    payload: { taskId: task._id, commentId, content: opts.content },
  });

  await notifyMentions(ctx, {
    task,
    content: opts.content,
    mentionedUserIds: opts.mentionedUserIds,
    author,
  });

  return commentId;
}

/**
 * Núcleo de "adiar tarefa" (app, REST e Telegram): `snoozedUntil`, lembrete
 * reagendado, audit `low` e webhook `task.snoozed`. Quem chama já autorizou o
 * ator e checou a org da tarefa, e roda `syncFollowUpForTask` depois
 * (`lib/followUpOps` importa este arquivo; o inverso fecharia um ciclo).
 */
export async function snoozeTaskCore(
  ctx: MutationCtx,
  task: Doc<"tasks">,
  actor: Doc<"teamMembers">,
  snoozedUntil: number,
  now: number,
  extraMetadata?: Record<string, unknown>
): Promise<void> {
  await ctx.db.patch(task._id, { snoozedUntil, reminderTriggered: false, updatedAt: now });
  if (task.type === "reminder") {
    const delay = Math.max(0, snoozedUntil - now);
    await ctx.scheduler.runAfter(delay, internal.tasks.triggerReminder, { taskId: task._id });
  }
  const changes = { before: { snoozedUntil: task.snoozedUntil }, after: { snoozedUntil } };
  await ctx.db.insert("auditLogs", {
    organizationId: task.organizationId,
    entityType: "task",
    entityId: task._id,
    action: "update",
    actorId: actor._id,
    actorType: actor.type === "ai" ? "ai" : "human",
    changes,
    metadata: { title: task.title, ...(extraMetadata ?? {}) },
    description: buildAuditDescription({ action: "update", entityType: "task", metadata: { title: task.title }, changes }),
    severity: "low",
    createdAt: now,
  });
  await scheduleWebhookEvent(ctx, {
    organizationId: task.organizationId,
    event: "task.snoozed",
    payload: { taskId: task._id, snoozedUntil },
  });
}
