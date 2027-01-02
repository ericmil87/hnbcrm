/**
 * Copilot tools for customer service (D18, Telegram F3) — available in the web
 * Copilot AND on Telegram. Called from `copilot.ts`'s read/write executors
 * AFTER `assertAgentCan` (RBAC of the human the Copilot acts as).
 *
 * Addressing: the model never passes `conversationId`/`taskId`
 * (`INJECTED_PARAM_NAMES`). A conversation is the lead's latest 1:1
 * conversation (`leadId` from a result the model saw) or the Telegram focus
 * (`scope.focusConversationId`, injected by the server). Tasks are addressed
 * by their NUMBER in `listMyOpenTasks` (same ordering re-resolved here).
 *
 * Two-phase (pendingActions): `sendCustomerReply` ALWAYS; `instructAttendant`
 * when the attendant is in `autopilot` (its reply goes straight to the
 * customer, P8). Everything else runs the domain core directly, `via:"copilot"`.
 */
import { NOT_ON_WHATSAPP_SEND_PREFIX } from "./whatsappCheck";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { MutationCtx, QueryCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { acceptHandoffCore, rejectHandoffWithInstructionCore } from "../handoffs";
import { requestAiDraftCore, returnToAiCore } from "../attendant";
import { internalSendMessageCore } from "../conversations";
import { applyTaskCompletion, snoozeTaskCore, updateTaskFieldsCore } from "./taskOps";
import { orgDateCheckLocale, reviewDatedText } from "./copilotDateReview";
import { syncFollowUpForTask } from "./followUpOps";
import { getLeadRef } from "./leadRef";
import { otherHumanHolder } from "./conversationHolder";
import { messageCard, oneLine } from "./pendingPreview";
import { customerReachLimit, isCustomerReachTool } from "./copilotReach";
import { replyBlockedByOptOut } from "./restSendGuard";
import { channelLabel, formatTime } from "./telegramNotifications";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";
import { safeTimezone } from "./promptDateTime";
import { dueLabel, toolTime } from "./copilotDates";
import { foldForSearch } from "./searchFold";
import { atLocal } from "./executiveReport";
import { docReadOf } from "./pdfRead";
import { SCOPE_ALL, type MemberScope } from "./memberScope";
import { canSeeConversationDoc, canSeeLeadDoc, filterVisibleConversations, loadMemberScope } from "./memberScopeDb";
import { createPendingAction } from "./pendingActionCreate";
import { NO_LONGER_ALLOWED_MESSAGE } from "./copilotRefusals";

/**
 * Carteira por responsável — recusa do Copiloto para o membro restrito quando a ferramenta ainda
 * não aplica a carteira (grupos, agenda em "ver todos"): nunca devolve dados de outra carteira.
 */
export const SCOPE_ADMIN_ONLY_TOOL =
  "Com a Carteira por responsável ligada, esta ferramenta só está disponível para administradores e gerentes.";

/** Recusa de quem perdeu a permissão entre a proposta e o clique, com o próximo passo. */
export const NO_LONGER_ALLOWED = `${NO_LONGER_ALLOWED_MESSAGE}; peça a um administrador`;

export type AttendantToolScope = {
  organizationId: Id<"organizations">;
  member: Doc<"teamMembers">;
  threadId?: Id<"copilotThreads">;
  /** Telegram: the chat's conversation in focus (D17), < 6 h old. Never from the model. */
  focusConversationId?: Id<"conversations">;
  pendingActionTtlMs: number;
  /** Audit marker: "copilot" (web/Telegram) or "telegram_auto" (assistant in automatic mode). */
  via?: "copilot" | "telegram_auto";
  /** D22: the automatic turn's run; undo steps are keyed by it. */
  agentRunId?: Id<"agentRuns">;
  /** Ordinal rule: task numbers resolve against the list as of the turn start. */
  turnStartedAt?: number;
  /** Telegram (0.77.2): the member's effective assistant mode; absent on the web Copilot. */
  assistantMode?: "suggest" | "auto";
  /** Carteira por responsável do membro (carregada pelo executor). Ausente = vê tudo (chamadores antigos/testes). */
  memberScope?: MemberScope;
};

/**
 * The origin domain cores record. A Telegram turn (assistant mode present) is
 * `telegram` / `telegram_auto`, so the queue item carries `requestedVia` and
 * the reply comes back to the member (D20/D23); the web Copilot stays `copilot`.
 */
function domainVia(scope: Pick<AttendantToolScope, "via" | "assistantMode">): "copilot" | "telegram" | "telegram_auto" {
  if (scope.via === "telegram_auto") return "telegram_auto";
  return scope.assistantMode ? "telegram" : "copilot";
}

const READ_TOOLS = ["getConversationHistory", "listMyOpenTasks"] as const;
const WRITE_TOOLS = [
  "instructAttendant",
  "regenerateAiReply",
  "acceptHandoff",
  "completeTask",
  "snoozeTask",
  "updateTask",
  "sendCustomerReply",
] as const;
/** pendingActions tools executed by `executeAttendantPendingAction`. */
export const ATTENDANT_PENDING_TOOLS = ["instructAttendant", "sendCustomerReply", "acceptHandoff", "regenerateAiReply"] as const;

export const isAttendantCopilotReadTool = (name: string) => (READ_TOOLS as readonly string[]).includes(name);
export const isAttendantCopilotWriteTool = (name: string) => (WRITE_TOOLS as readonly string[]).includes(name);
export const isAttendantPendingTool = (tool: string) => (ATTENDANT_PENDING_TOOLS as readonly string[]).includes(tool);

const INSTRUCTION_MAX = 2000;
const REPLY_MAX = 4096;
const HISTORY_SIZE = 20;
const TEXT_MAX = 300;
const OPEN_TASKS_SHOWN = 20;
const OPEN_TASKS_READ = 100;
const NEW_TASKS_READ = 50;
const TASK_TITLE_MAX = 160;
export const TASK_DESCRIPTION_MAX = 2000;
/** As antecedências do seletor da tela (`ReminderSelect`); 0 desliga. */
const PRE_DUE_MINUTES = [0, 10, 30, 60, 180, 1440, 2880];
const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
/** Linha do cabeçalho do cartão: com ela à vista, o clique em Confirmar é o aceite (`args.optOutAck` na proposta). */
export const OPT_OUT_WARNING = "Atenção: este contato pediu para não receber mensagens. Só confirme se quiser falar com ele mesmo assim.";
const NO_OTHER_TOOL = "Não use outra ferramenta para falar com este contato.";
/** Ação sem cartão, ou turno automático: não há clique de uma pessoa para servir de aceite. */
const optOutRefusal = () => ({
  status: "contato_pediu_para_nao_receber",
  message:
    "Nada foi feito: este contato pediu para não receber mensagens, e aqui não há cartão para a pessoa confirmar. " +
    `Avise a pessoa; se quiser falar com ele mesmo assim, ela mesma responde na conversa. ${NO_OTHER_TOOL}`,
});
const GROUP_REPLY_REFUSAL = "Esta conversa é um grupo, e a resposta iria para todos.";
const NO_CONVERSATION = "Diga de qual conversa: passe o lead (leadId) de um resultado que você viu.";

type Db = QueryCtx["db"];

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** The conversation the tool acts on: the lead's latest 1:1 conversation, or the focus. */
export async function resolveToolConversation(
  db: Db,
  scope: Pick<AttendantToolScope, "organizationId" | "focusConversationId" | "memberScope">,
  leadIdRaw: unknown,
): Promise<{ conversation: Doc<"conversations">; lead: Doc<"leads"> | null } | null> {
  // Carteira por responsável: lead ou conversa fora da carteira = o mesmo "sem conversa" do inexistente.
  const memberScope = scope.memberScope ?? SCOPE_ALL;
  if (typeof leadIdRaw === "string" && leadIdRaw.trim()) {
    const leadId = db.normalizeId("leads", leadIdRaw.trim());
    const lead = leadId ? await db.get(leadId) : null;
    if (!lead || lead.organizationId !== scope.organizationId) return null;
    if (!(await canSeeLeadDoc({ db }, memberScope, lead))) return null;
    const all = (
      await db
        .query("conversations")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .take(20)
    ).filter((c) => c.organizationId === scope.organizationId && c.kind !== "group");
    // Conjunto completo das conversas do lead (≤ 20): só as da carteira (lead com conversas em dois números).
    const conversations = await filterVisibleConversations({ db }, memberScope, all, new Map([[lead._id, lead]]));
    conversations.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
    return conversations[0] ? { conversation: conversations[0], lead } : null;
  }
  if (scope.focusConversationId) {
    const conversation = await db.get(scope.focusConversationId);
    if (!conversation || conversation.organizationId !== scope.organizationId) return null;
    if (!(await canSeeConversationDoc({ db }, memberScope, conversation))) return null;
    return { conversation, lead: await getLeadRef(db, conversation.leadId) };
  }
  return null;
}

/** The attendant's mode for this conversation: the lead's AI owner, else the org's first attendant. */
export async function attendantModeFor(
  db: Db,
  organizationId: Id<"organizations">,
  lead: Doc<"leads"> | null,
): Promise<"suggest" | "autopilot" | "classify" | null> {
  if (lead?.assignedTo) {
    const owner = await db.get(lead.assignedTo);
    if (owner && owner.type === "ai" && owner.agentProfile?.kind === "attendant") return owner.agentProfile.mode;
  }
  const ais = await db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "ai"))
    .take(20);
  const attendant = ais.find((m) => m.agentProfile?.kind === "attendant" && m.status !== "inactive");
  return attendant?.agentProfile?.mode ?? null;
}

async function pendingHandoffOf(db: Db, conversationId: Id<"conversations">) {
  return await db
    .query("handoffs")
    .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId).eq("status", "pending"))
    .first();
}

async function pendingDraftOf(db: Db, conversationId: Id<"conversations">) {
  const recent = await db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId))
    .order("desc")
    .take(30);
  return recent.find((m) => (m.metadata?.aiDraft as { status?: string } | undefined)?.status === "pending") ?? null;
}

/** O prazo que a tarefa tinha no início do turno: mudar o prazo no meio do turno não pode renumerar a lista. */
async function dueAsOf(db: Db, task: Doc<"tasks">, turnStartedAt: number): Promise<number | undefined> {
  if (task.updatedAt < turnStartedAt) return task.dueDate;
  const audits = await db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "task").eq("entityId", task._id))
    .order("desc")
    .take(20);
  const first = audits.reverse().find((a) => a.createdAt >= turnStartedAt && a.changes?.after?.dueDate !== undefined);
  return first ? (first.changes?.before?.dueDate as number | undefined) : task.dueDate;
}

/**
 * The member's open tasks, numbered by due date (due first, then undated); the order shown by `listMyOpenTasks`.
 * With `turnStartedAt` the numbers of the tasks that existed at turn start are frozen (ai-pipeline ordinal rule):
 * tasks completed during the turn stay in place and a due date changed during the turn keeps the old position, so
 * `completeTask(1)` then `completeTask(2)` hits the original #2. Tasks created during the turn come AFTER them, in
 * creation order with the next numbers, outside the cap of 20.
 */
export async function myOpenTasks(
  db: Db,
  organizationId: Id<"organizations">,
  memberId: Id<"teamMembers">,
  turnStartedAt?: number,
  /** Teto das que já existiam; a busca por título olha além das 20 mostradas. */
  cap = OPEN_TASKS_SHOWN,
) {
  const open = (status: "pending" | "in_progress", created: "before" | "after") =>
    db
      .query("tasks")
      .withIndex("by_organization_and_assigned_and_status", (q) => {
        const own = q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", status);
        if (turnStartedAt === undefined) return own;
        return created === "before" ? own.lte("_creationTime", turnStartedAt) : own.gt("_creationTime", turnStartedAt);
      })
      // Mais novas primeiro: acima do teto de leitura, quem sobra são as recentes.
      .order("desc")
      .take(created === "before" ? OPEN_TASKS_READ : NEW_TASKS_READ);
  const rows: Doc<"tasks">[] = [];
  const added: Doc<"tasks">[] = [];
  for (const status of ["pending", "in_progress"] as const) {
    rows.push(...(await open(status, "before")));
    if (turnStartedAt !== undefined) added.push(...(await open(status, "after")));
  }
  if (turnStartedAt !== undefined) {
    const doneDuringTurn = await db
      .query("tasks")
      .withIndex("by_organization_and_completed_at", (q) =>
        q.eq("organizationId", organizationId).gte("completedAt", turnStartedAt),
      )
      .take(50);
    for (const t of doneDuringTurn) {
      if (t.assignedTo !== memberId || t.status !== "completed") continue;
      (t._creationTime <= turnStartedAt ? rows : added).push(t);
    }
  }
  const due = new Map<Id<"tasks">, number>();
  for (const t of rows) {
    const at = turnStartedAt === undefined ? t.dueDate : await dueAsOf(db, t, turnStartedAt);
    due.set(t._id, at ?? Number.MAX_SAFE_INTEGER);
  }
  rows.sort((a, b) => due.get(a._id)! - due.get(b._id)! || a._creationTime - b._creationTime);
  added.sort((a, b) => a._creationTime - b._creationTime);
  return [...rows.slice(0, cap), ...added];
}

function cut(text: string, max = TEXT_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

async function historyLine(db: Db, m: Doc<"messages">): Promise<string> {
  const caption = m.content?.trim() ?? "";
  if (m.contentType === "image") {
    const desc = m.imageDescription ? cut(m.imageDescription, 200) : "sem descrição";
    return `[imagem: ${desc}]${caption ? ` ${cut(caption)}` : ""}`;
  }
  if (m.contentType === "audio") return `[áudio: ${m.transcriptText ? cut(m.transcriptText) : "sem transcrição"}]`;
  if (m.contentType === "file") {
    const file = m.attachments?.[0] ? await db.get(m.attachments[0]) : null;
    if (docReadOf(m.metadata)?.status === "done" && m.imageDescription) {
      return `[📎 ${file?.name ?? "arquivo"} — texto do PDF: ${cut(m.imageDescription, 400)}]${caption && caption !== file?.name ? ` ${cut(caption)}` : ""}`;
    }
    return `[📎 ${file?.name ?? "arquivo"}]${caption && caption !== file?.name ? ` ${cut(caption)}` : ""}`;
  }
  return cut(caption);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function runAttendantCopilotReadTool(
  ctx: { db: Db },
  name: string,
  args: Record<string, unknown>,
  scope: Pick<AttendantToolScope, "organizationId" | "member" | "focusConversationId" | "turnStartedAt" | "memberScope"> & { now?: number },
): Promise<Record<string, unknown>> {
  const db = ctx.db;
  // v0.78.1: timestamps as {iso, label} in the org timezone.
  const org = await db.get(scope.organizationId);
  const tz = safeTimezone(org?.settings.timezone);
  const now = scope.now ?? scope.turnStartedAt ?? scope.member.updatedAt;
  const at = (ms: number | undefined | null) => toolTime(ms, now, tz);
  if (name === "listMyOpenTasks") {
    const tasks = await myOpenTasks(db, scope.organizationId, scope.member._id, scope.turnStartedAt);
    const out = [];
    for (const [i, t] of tasks.entries()) {
      const lead = await getLeadRef(db, t.leadId);
      // Carteira: tarefa delegada sobre lead de outra carteira vem sem o nome do lead.
      const leadVisible = !lead || !scope.memberScope || scope.memberScope.all || (await canSeeLeadDoc({ db }, scope.memberScope, lead));
      out.push({
        number: i + 1,
        title: t.title,
        dueDate: at(t.dueDate),
        dueLabel: t.dueDate ? dueLabel(t.dueDate, now, tz) : null,
        createdAt: at(t.createdAt),
        status: t.status,
        type: t.type,
        reminderMinutesBefore: t.reminderMinutesBefore || null,
        leadTitle: lead && leadVisible && lead.organizationId === scope.organizationId ? lead.title : null,
      });
    }
    return { tasks: out };
  }

  // getConversationHistory
  const found = await resolveToolConversation(db, scope, args.leadId);
  if (!found) return { status: "sem_conversa", message: NO_CONVERSATION };
  const { conversation, lead } = found;
  // PR1: conversa de contato fora do comercial (Pessoal, Equipe…) nunca chega ao LLM.
  if (isOffBusiness(effectiveRelation(lead?.contactId ? await db.get(lead.contactId) : null, conversation))) {
    return {
      status: "contato_nao_cliente",
      message: "Esta conversa é de um contato marcado como não-cliente (Pessoal, Equipe, Fornecedor, Parceiro ou Robô). O Copiloto não lê conversas assim; a pessoa pode tocar em \"Virar lead\" no app se for um cliente.",
    };
  }
  const recent = await db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id))
    .order("desc")
    .take(60);
  const visible = recent.filter((m) => !m.isInternal && m.direction !== "internal").slice(0, HISTORY_SIZE).reverse();
  const names = new Map<string, string>();
  const messages = [];
  for (const m of visible) {
    let author = "cliente";
    if (m.direction === "outbound") {
      if (m.senderType === "ai") author = "IA";
      else if (m.senderId) {
        if (!names.has(m.senderId)) names.set(m.senderId, (await db.get(m.senderId))?.name ?? "equipe");
        author = names.get(m.senderId)!;
      } else author = "equipe (aparelho)";
    }
    messages.push({ direction: m.direction, author, at: at(m.createdAt), text: await historyLine(db, m) });
  }
  const draft = await pendingDraftOf(db, conversation._id);
  const handoff = await pendingHandoffOf(db, conversation._id);
  return {
    status: "ok",
    lead: lead ? { title: lead.title } : null,
    channel: conversation.channel,
    attendantMode: (await attendantModeFor(db, scope.organizationId, lead)) ?? "sem_atendente",
    pendingDraft: draft ? cut(draft.content, 500) : null,
    handoff: handoff ? { reason: cut(handoff.reason, 200), origin: handoff.origin ?? null } : null,
    messages,
  };
}

// ---------------------------------------------------------------------------
// Automatic-mode undo steps (D22)
// ---------------------------------------------------------------------------

/**
 * In an automatic turn (`via:"telegram_auto"`), every write leaves a step
 * with the state BEFORE it, read back by the record card's "Desfazer"
 * (`lib/telegramActions.undoAutoRecord`). No-op for the web/Telegram Copilot.
 */
export async function recordAutoStep(
  ctx: MutationCtx,
  scope: Pick<AttendantToolScope, "organizationId" | "threadId" | "via" | "agentRunId">,
  kind: string,
  refId: string,
  before: Record<string, unknown>,
  /** State right after the step (call AFTER the core): undo skips the step if it changed since. */
  after?: Record<string, unknown>,
): Promise<void> {
  if (scope.via !== "telegram_auto" || !scope.threadId || !scope.agentRunId) return;
  await ctx.db.insert("telegramAutoSteps", {
    organizationId: scope.organizationId,
    threadId: scope.threadId,
    kind,
    refId,
    before,
    ...(after ? { after } : {}),
    runId: scope.agentRunId,
    createdAt: Date.now(),
  });
}

/**
 * Post-step state of a conversation step (read in the same transaction, after
 * the core): undo compares it with the live state and skips on drift.
 */
export async function conversationAfter(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  handoffId: Id<"handoffs"> | undefined,
) {
  const conversation = await ctx.db.get(conversationId);
  const lead = conversation ? await getLeadRef(ctx.db, conversation.leadId) : null;
  const handoff = handoffId ? await ctx.db.get(handoffId) : null;
  const now = Date.now();
  return {
    ...(handoff ? { handoffStatus: handoff.status, handoffResolvedBy: handoff.resolvedBy ?? null } : {}),
    ...(lead ? { leadAssignedTo: lead.assignedTo ?? null } : {}),
    aiPaused: conversation?.aiPausedUntil !== undefined && conversation.aiPausedUntil > now,
    /** Instante do passo: o Desfazer só reabre avisos resolvidos daqui em diante. */
    at: now,
  };
}

/** What `instructAttendant`/`acceptHandoff` change, to put back on undo. */
async function conversationBefore(ctx: MutationCtx, conversation: Doc<"conversations">, lead: Doc<"leads"> | null) {
  const handoff = await pendingHandoffOf(ctx.db, conversation._id);
  return {
    ...(handoff ? { handoffId: handoff._id } : {}),
    ...(lead ? { leadId: lead._id, leadAssignedTo: lead.assignedTo ?? null, leadHandoffState: lead.handoffState ?? null } : {}),
    aiPausedUntil: conversation.aiPausedUntil ?? null,
    ...(conversation.aiPauseInfo ? { aiPauseInfo: conversation.aiPauseInfo } : {}),
    notesCount: (conversation.aiTeamNotes ?? []).length,
  };
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

async function proposal(
  ctx: MutationCtx,
  scope: AttendantToolScope,
  tool: string,
  args: Record<string, unknown>,
  card: ReturnType<typeof messageCard>,
): Promise<Record<string, unknown>> {
  const now = Date.now();
  const pendingActionId = await createPendingAction(ctx, {
    organizationId: scope.organizationId,
    requestedBy: scope.member._id,
    threadId: scope.threadId,
    tool,
    // `via` travels with the proposal so the confirmation audits the same origin.
    args: { ...args, ...(scope.via === "telegram_auto" ? { via: "telegram_auto" } : {}) },
    preview: card.preview,
    expiresAt: now + scope.pendingActionTtlMs,
    createdAt: now,
  });
  return { status: "confirmacao_necessaria", pendingActionId, preview: card.summary };
}

/** `updateTask`: só o que veio muda, na tarefa própria já resolvida pelo número. */
async function updateMyTask(
  ctx: MutationCtx,
  scope: AttendantToolScope,
  task: Doc<"tasks">,
  taskNumber: number | undefined,
  args: Record<string, unknown>,
  now: number,
): Promise<Record<string, unknown>> {
  const title = typeof args.title === "string" ? args.title.trim().slice(0, TASK_TITLE_MAX) : "";
  const description = typeof args.description === "string" ? args.description.trim().slice(0, TASK_DESCRIPTION_MAX) : "";
  const priority = TASK_PRIORITIES.find((p) => p === args.priority);
  if (args.priority !== undefined && !priority) return { error: "priority deve ser low, medium, high ou urgent" };
  const hours = args.dueInHours;
  if (hours !== undefined && !(typeof hours === "number" && hours > 0)) return { error: "dueInHours deve ser maior que zero" };
  const dueDate = typeof hours === "number" ? now + Math.round(Math.min(hours, 24 * 90) * 60 * 60 * 1000) : undefined;
  const before = args.reminderMinutesBefore;
  if (before !== undefined && !(typeof before === "number" && PRE_DUE_MINUTES.includes(before))) {
    return { error: `reminderMinutesBefore deve ser um destes: ${PRE_DUE_MINUTES.join(", ")}` };
  }
  const type = args.reminder === true ? "reminder" : args.reminder === false ? "task" : undefined;

  const due = dueDate ?? task.dueDate;
  if (type === "reminder" && !(due && due > now)) {
    return { status: "revisar", message: "Nada foi alterado: lembrete precisa de um prazo no futuro. Passe dueInHours." };
  }
  if (typeof before === "number" && before > 0 && !due) {
    return { status: "revisar", message: "Nada foi alterado: lembrete antecipado precisa de prazo. Passe dueInHours." };
  }
  if (!title && !description && !priority && dueDate === undefined && before === undefined && !type) {
    return { error: "Diga o que mudar na tarefa." };
  }

  let warnings: string[] = [];
  if (title || description) {
    const org = await ctx.db.get(scope.organizationId);
    const review = await reviewDatedText(ctx, {
      tool: "updateTask",
      text: [title, description].filter(Boolean).join("\n"),
      // O que já estava na tarefa não é cobrado de novo.
      replaced: [title && task.title, description && task.description].filter(Boolean).join("\n"),
      timezone: org?.settings.timezone ?? "",
      locale: await orgDateCheckLocale(ctx, scope.organizationId),
      now,
      threadId: scope.threadId,
      turnStartedAt: scope.turnStartedAt,
    });
    if (review.bounce) return review.bounce;
    warnings = review.warnings;
  }

  const applied = await updateTaskFieldsCore(
    ctx,
    task,
    scope.member,
    {
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      priority,
      dueDate,
      // 0 = desligado; não regrava 0 sobre "nunca teve".
      reminderMinutesBefore: before === 0 && !task.reminderMinutesBefore ? undefined : (before as number | undefined),
      type,
    },
    now,
    { via: scope.via ?? "copilot" },
  );
  if (applied) await syncFollowUpForTask(ctx, task._id);

  const fresh = (await ctx.db.get(task._id))!;
  const org = await ctx.db.get(scope.organizationId);
  return {
    status: applied ? "ok" : "sem_mudanca",
    message: applied ? "Tarefa atualizada." : "A tarefa já estava assim; nada mudou.",
    taskNumber,
    title: fresh.title,
    type: fresh.type,
    priority: fresh.priority,
    ...(fresh.dueDate ? { dueDate: dueLabel(fresh.dueDate, now, safeTimezone(org?.settings.timezone)) } : {}),
    reminderMinutesBefore: fresh.reminderMinutesBefore || null,
    ...(warnings.length
      ? { avisosDeData: warnings, message: "Gravado. Diga à pessoa, em uma frase, o aviso de data que veio em avisosDeData." }
      : {}),
  };
}

const sameTitleKey = (title: string) => foldForSearch(title).replace(/\s+/g, " ").trim();

/**
 * O número que o modelo tem pode ser de um turno anterior, e a lista já se reordenou: o título atual
 * confere o alvo. Número e título batem = a tarefa; senão, a ÚNICA aberta com esse título; senão
 * nada se grava e a lista volta.
 */
async function resolveMyTask(
  ctx: MutationCtx,
  scope: AttendantToolScope,
  args: Record<string, unknown>,
): Promise<
  | { task: Doc<"tasks">; number: number | undefined; byTitle: boolean }
  | { refused: Record<string, unknown> }
> {
  const n = typeof args.taskNumber === "number" ? Math.floor(args.taskNumber) : NaN;
  const wanted = typeof args.currentTitle === "string" ? sameTitleKey(args.currentTitle) : "";
  const all = await myOpenTasks(ctx.db, scope.organizationId, scope.member._id, scope.turnStartedAt, Infinity);
  const shown = await myOpenTasks(ctx.db, scope.organizationId, scope.member._id, scope.turnStartedAt);
  const numberOf = (task: Doc<"tasks">) => {
    const i = shown.findIndex((t) => t._id === task._id);
    return i < 0 ? undefined : i + 1;
  };

  const numbered = Number.isFinite(n) && n >= 1 ? shown[n - 1] : undefined;
  if (numbered && sameTitleKey(numbered.title) === wanted) {
    if (numbered.status === "completed") return { refused: { error: `A tarefa ${n} já foi concluída neste turno.` } };
    return { task: numbered, number: n, byTitle: false };
  }
  const titled = all.filter((t) => t.status !== "completed" && sameTitleKey(t.title) === wanted);
  if (titled.length === 1) return { task: titled[0]!, number: numberOf(titled[0]!), byTitle: true };

  const org = await ctx.db.get(scope.organizationId);
  const tz = safeTimezone(org?.settings.timezone);
  const now = Date.now();
  return {
    refused: {
      status: "revisar",
      message: "O número não corresponde mais a essa tarefa. Confira a lista e chame de novo com o número e o título atuais.",
      tasks: shown.flatMap((t, i) =>
        t.status === "completed"
          ? []
          : [{ number: i + 1, title: t.title, type: t.type, dueLabel: t.dueDate ? dueLabel(t.dueDate, now, tz) : null }]
      ),
    },
  };
}

const FOUND_BY_TITLE = "O número tinha mudado: a tarefa foi achada pelo título.";

const leadLabel = (lead: Doc<"leads"> | null) => oneLine(lead?.title ?? "") || "o contato";

export async function runAttendantCopilotWriteTool(
  ctx: MutationCtx,
  name: string,
  args: Record<string, unknown>,
  scope: AttendantToolScope,
): Promise<Record<string, unknown>> {
  const via = scope.via ?? "copilot";

  if (name === "completeTask" || name === "snoozeTask" || name === "updateTask") {
    const target = await resolveMyTask(ctx, scope, args);
    if ("refused" in target) return target.refused;
    const { task, number: taskNumber, byTitle } = target;
    // Número antigo: o resultado conta, com o número de agora.
    const told = (result: Record<string, unknown>) =>
      byTitle ? { ...result, taskNumber, message: `${result.message} ${FOUND_BY_TITLE}` } : result;
    const now = Date.now();
    if (name === "updateTask") {
      const result = await updateMyTask(ctx, scope, task, taskNumber, args, now);
      return result.status === "ok" || result.status === "sem_mudanca" ? told(result) : result;
    }
    if (name === "completeTask") {
      await applyTaskCompletion(ctx, task, scope.member, now, undefined, via);
      await syncFollowUpForTask(ctx, task._id);
      await recordAutoStep(
        ctx, scope, "complete_task", task._id,
        { status: task.status, ...(task.columnId ? { columnId: task.columnId } : {}) },
        { completedAt: now },
      );
      return told({ status: "ok", message: "Tarefa concluída.", title: task.title });
    }
    const org = await ctx.db.get(scope.organizationId);
    const tz = safeTimezone(org?.settings.timezone);
    const until = args.until === "1h" ? now + 60 * 60 * 1000 : args.until === "amanha_9h" ? atLocal(now, tz, 1, 9) : NaN;
    if (!Number.isFinite(until)) return { error: 'until deve ser "1h" ou "amanha_9h"' };
    await snoozeTaskCore(ctx, task, scope.member, until, now, { via });
    await syncFollowUpForTask(ctx, task._id);
    await recordAutoStep(ctx, scope, "snooze_task", task._id, { snoozedUntil: task.snoozedUntil ?? null }, { snoozedUntil: until });
    return told({ status: "ok", message: "Tarefa adiada.", title: task.title, snoozedUntil: until });
  }

  const found = await resolveToolConversation(ctx.db, scope, args.leadId);
  if (!found) return { error: NO_CONVERSATION };
  const { conversation, lead } = found;

  if (name === "sendCustomerReply" && conversation.kind === "group") {
    return { error: `${GROUP_REPLY_REFUSAL} Para publicar nele, use sendGroupMessage.` };
  }
  if (isCustomerReachTool(name)) {
    const stop = await customerReachLimit(ctx, scope, conversation);
    if (stop) return stop;
  }
  // Execução direta não tem cartão: o `leadId` no resultado é o que a contagem por pedido lê (`copilotReach.ts`).
  const reached = lead ? { leadId: lead._id } : {};

  if (name === "acceptHandoff") {
    const handoff = await pendingHandoffOf(ctx.db, conversation._id);
    if (!handoff) return { error: "Não há repasse pendente nesta conversa." };
    const before = await conversationBefore(ctx, conversation, lead);
    await acceptHandoffCore(ctx, { handoff, member: scope.member, via });
    await recordAutoStep(ctx, scope, "accept_handoff", handoff._id, before, await conversationAfter(ctx, conversation._id, handoff._id));
    return { status: "ok", message: `Repasse de ${leadLabel(lead)} aceito: a conversa é sua e a IA pausou.` };
  }

  if (name === "regenerateAiReply") {
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (!reason) return { error: "Diga o motivo da nova versão." };
    if (reason.length > INSTRUCTION_MAX) return { error: `Motivo muito longo (máx. ${INSTRUCTION_MAX} caracteres).` };
    if (await replyBlockedByOptOut(ctx, conversation)) return optOutRefusal();
    const draft = await pendingDraftOf(ctx.db, conversation._id);
    await recordAutoStep(ctx, scope, "regenerate", conversation._id, {});
    await requestAiDraftCore(ctx, { conversation, member: scope.member, instruction: reason, sourceDraftId: draft?._id, via: domainVia(scope) });
    return { status: "ok", message: "Pedi uma nova versão ao Atendente; o rascunho chega em instantes.", ...reached };
  }

  if (name === "sendCustomerReply") {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    if (!text) return { error: "Texto vazio." };
    if (text.length > REPLY_MAX) return { error: `Texto muito longo (máx. ${REPLY_MAX} caracteres).` };
    const optedOut = await replyBlockedByOptOut(ctx, conversation);
    if (optedOut && via === "telegram_auto") return optOutRefusal();
    // O aceite é da pessoa: o argumento só diz que ela pediu sabendo, e o cartão repete o aviso antes do clique.
    if (optedOut && args.optOutAck !== true) {
      return {
        status: "contato_pediu_para_nao_receber",
        message:
          "Nenhum cartão foi criado: este contato pediu para não receber mensagens. Avise a pessoa e pergunte se ela quer enviar mesmo assim. " +
          `Só depois de ela responder que sim, chame de novo com optOutAck: true. ${NO_OTHER_TOOL}`,
      };
    }
    return await proposal(
      ctx,
      scope,
      "sendCustomerReply",
      { conversationId: conversation._id, text, ...(optedOut ? { optOutAck: true } : {}) },
      messageCard([`Enviar para ${leadLabel(lead)} (${channelLabel(conversation.channel)})`, ...(optedOut ? [OPT_OUT_WARNING] : [])], text),
    );
  }

  // instructAttendant
  const instruction = typeof args.instruction === "string" ? args.instruction.trim() : "";
  if (!instruction) return { error: "Diga a instrução para a IA." };
  if (instruction.length > INSTRUCTION_MAX) return { error: `Instrução muito longa (máx. ${INSTRUCTION_MAX} caracteres).` };
  const mode = await attendantModeFor(ctx.db, scope.organizationId, lead);
  // Another live human holds the conversation: instructing takes it back to the AI → always confirm.
  const holder = await otherHumanHolder(ctx.db, {
    organizationId: scope.organizationId,
    actorId: scope.member._id,
    conversation,
    now: Date.now(),
  });
  const optedOut = await replyBlockedByOptOut(ctx, conversation);
  if (optedOut && via === "telegram_auto") return optOutRefusal();
  const optOutArgs = optedOut ? { optOutAck: true } : {};
  const cardTitle = [`Instruir a IA na conversa com ${leadLabel(lead)}`, ...(optedOut ? [OPT_OUT_WARNING] : [])];
  if (holder) {
    return await proposal(
      ctx,
      scope,
      "instructAttendant",
      { conversationId: conversation._id, instruction, ackHolderId: holder.member._id, ...optOutArgs },
      messageCard(
        [
          ...cardTitle,
          `${await holderNotice(ctx, scope.organizationId, holder)} Instruir devolve a conversa à IA.`,
        ],
        instruction,
      ),
    );
  }
  // P8 amended (0.77.2): an attendant in autopilot sends the instructed reply straight to the
  // customer, so it needs a confirmation — on the web and in Telegram's suggest mode. In
  // Telegram's AUTOMATIC mode the member already delegated: it runs, and the reply comes back
  // to the chat (relay with 🔁 Regenerar / 🙋 Assumir eu).
  if (mode === "autopilot" && scope.assistantMode !== "auto") {
    return await proposal(
      ctx,
      scope,
      "instructAttendant",
      { conversationId: conversation._id, instruction, ...optOutArgs },
      messageCard(
        [
          ...cardTitle,
          "O Atendente está no modo automático: a resposta sai direto ao cliente.",
        ],
        instruction,
      ),
    );
  }
  if (optedOut) return optOutRefusal();
  const before = await conversationBefore(ctx, conversation, lead);
  await instructNow(ctx, scope.member, conversation, instruction, domainVia(scope));
  await recordAutoStep(
    ctx, scope, "instruct", conversation._id, before,
    await conversationAfter(ctx, conversation._id, before.handoffId),
  );
  return {
    status: "ok",
    message:
      mode === "suggest" || mode === "classify"
        ? "Instrução enviada: o Atendente responde como rascunho para você revisar."
        : "Instrução enviada ao Atendente de IA.",
    ...reached,
  };
}

/** Plain-text "Ana assumiu esta conversa às 14:05." (the Telegram layer adds ⚠️ and escapes). */
async function holderNotice(ctx: { db: Db }, organizationId: Id<"organizations">, holder: { member: Doc<"teamMembers">; at?: number }) {
  const org = await ctx.db.get(organizationId);
  const tz = safeTimezone(org?.settings.timezone);
  return `${oneLine(holder.member.name) || "Outra pessoa"} assumiu esta conversa${holder.at ? ` às ${formatTime(holder.at, tz)}` : ""}.`;
}

/** Pending handoff → reject with instruction (back to the AI); otherwise `returnToAiCore`. */
async function instructNow(
  ctx: MutationCtx,
  member: Doc<"teamMembers">,
  conversation: Doc<"conversations">,
  instruction: string,
  via: "copilot" | "telegram" | "telegram_auto",
) {
  const handoff = await pendingHandoffOf(ctx.db, conversation._id);
  if (handoff) await rejectHandoffWithInstructionCore(ctx, { handoff, member, instruction, via });
  else await returnToAiCore(ctx, { conversation, member, instruction, via });
}

/**
 * Confirmation of a D18 pendingAction (`internalConfirmPendingAction` routes
 * here for `ATTENDANT_PENDING_TOOLS`). The caller already checked requester,
 * TTL and status; permission and org are re-checked HERE (the role may have
 * changed since the proposal).
 */
export async function executeAttendantPendingAction(
  ctx: MutationCtx,
  pa: Doc<"pendingActions">,
  member: Doc<"teamMembers">,
  /** Where the confirmation came from: a bot tap marks the action as `via:"telegram"` (D23 draft origin). */
  confirmedVia: "copilot" | "telegram" = "copilot",
): Promise<{ ok: boolean; message: string }> {
  const perms = resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
  if (!hasPermission(perms, "inbox", "reply")) return { ok: false, message: NO_LONGER_ALLOWED };
  const conversationId =
    typeof pa.args.conversationId === "string" ? ctx.db.normalizeId("conversations", pa.args.conversationId) : null;
  const conversation = conversationId ? await ctx.db.get(conversationId) : null;
  if (!conversation || conversation.organizationId !== pa.organizationId || conversation.organizationId !== member.organizationId) {
    return { ok: false, message: "Conversa não encontrada." };
  }
  // Carteira por responsável: re-checada NA CONFIRMAÇÃO (o número pode ter trocado de responsável
  // depois da proposta) — mesma resposta da conversa inexistente.
  if (!(await canSeeConversationDoc(ctx, await loadMemberScope(ctx, member), conversation))) {
    return { ok: false, message: "Conversa não encontrada." };
  }
  const via = pa.args.via === "telegram_auto" ? "telegram_auto" : confirmedVia;
  // Reconferido agora: o contato pode ter pedido para não receber depois do cartão, que saiu sem o aviso.
  const optedOut = isCustomerReachTool(pa.tool) && (await replyBlockedByOptOut(ctx, conversation));
  if (optedOut && pa.args.optOutAck !== true) {
    return { ok: false, message: "Este contato pediu para não receber mensagens, então nada foi enviado. Se quiser falar com ele mesmo assim, peça de novo ao Copiloto." };
  }
  /** Aceite do opt-out: mesmo registro da API (`internalSendMessageViaApi`). No-op para quem não está em opt-out. */
  const auditOptOutAck = async (entry: { entityType: "message" | "conversation"; entityId: string; action: "create" | "update"; description: string }) => {
    if (!optedOut) return;
    await ctx.db.insert("auditLogs", {
      organizationId: conversation.organizationId,
      ...entry,
      actorId: member._id,
      actorType: "human",
      metadata: { conversationId: conversation._id, leadId: conversation.leadId, optOutAcknowledged: true, via, tool: pa.tool, pendingActionId: pa._id },
      severity: "high",
      createdAt: Date.now(),
    });
  };
  const auditAiAsked = () =>
    auditOptOutAck({
      entityType: "conversation",
      entityId: conversation._id,
      action: "update",
      description: "Acionou a IA para falar com número em opt-out (aceite explícito)",
    });
  if (pa.tool === "sendCustomerReply") {
    if (conversation.kind === "group") {
      return { ok: false, message: `${GROUP_REPLY_REFUSAL} Peça ao Copiloto para publicar no grupo.` };
    }
    const text = typeof pa.args.text === "string" ? pa.args.text : "";
    if (!text) return { ok: false, message: "Texto vazio." };
    let messageId: Id<"messages">;
    try {
      // Sem `notOnWhatsappAck`: o aceite de enviar a número sem WhatsApp é de um
      // HUMANO no app; o Copiloto/IA nunca o define.
      // Carimbo de contato: o texto é do Copiloto (IA), com ou sem aprovação de uma pessoa (decisão do produto, igual ao
      // rascunho aprovado do atendente): `ai`.
      messageId = await internalSendMessageCore(ctx, {
        conversationId: conversation._id,
        content: text,
        teamMemberId: member._id,
        via,
        contactAs: "ai",
      });
    } catch (e) {
      const raw = e instanceof Error ? e.message : "";
      const data = (e as { data?: unknown })?.data;
      if (`${typeof data === "string" ? data : ""}${raw}`.includes(NOT_ON_WHATSAPP_SEND_PREFIX)) {
        return {
          ok: false,
          message:
            "Este número não está no WhatsApp (verificado pelo gateway), então a mensagem não foi enviada. Peça a uma pessoa para conferir o número do contato no app.",
        };
      }
      throw e;
    }
    await auditOptOutAck({
      entityType: "message",
      entityId: messageId,
      action: "create",
      description: "Enviou mensagem para número em opt-out (aceite explícito)",
    });
    return { ok: true, message: "Mensagem enviada." };
  }
  if (pa.tool === "instructAttendant") {
    const instruction = typeof pa.args.instruction === "string" ? pa.args.instruction : "";
    if (!instruction) return { ok: false, message: "Instrução vazia." };
    // Takeover since the proposal (e.g. "Aplicar sugestão" after Ana took it in the app): refuse,
    // unless the proposal itself already showed THIS holder and the member confirmed knowing it.
    const holder = await otherHumanHolder(ctx.db, {
      organizationId: conversation.organizationId,
      actorId: member._id,
      conversation,
      now: Date.now(),
    });
    if (holder && pa.args.ackHolderId !== holder.member._id) {
      return { ok: false, message: await holderNotice(ctx, conversation.organizationId, holder) };
    }
    await instructNow(ctx, member, conversation, instruction, via);
    await auditAiAsked();
    return { ok: true, message: "Instrução enviada ao Atendente de IA." };
  }
  if (pa.tool === "acceptHandoff") {
    const handoff = await pendingHandoffOf(ctx.db, conversation._id);
    if (!handoff) return { ok: false, message: "Este repasse já foi resolvido." };
    await acceptHandoffCore(ctx, { handoff, member, via });
    return { ok: true, message: "Repasse aceito: a conversa é sua." };
  }
  if (pa.tool === "regenerateAiReply") {
    const reason = typeof pa.args.reason === "string" ? pa.args.reason : "";
    if (!reason) return { ok: false, message: "Motivo vazio." };
    const draft = await pendingDraftOf(ctx.db, conversation._id);
    await requestAiDraftCore(ctx, { conversation, member, instruction: reason, sourceDraftId: draft?._id, via });
    await auditAiAsked();
    return { ok: true, message: "Pedi uma nova versão ao Atendente." };
  }
  return { ok: false, message: `Ação desconhecida: ${pa.tool}` };
}
