/**
 * Copiloto in-app — threads, mensagens e o executor server-side de tools.
 *
 * Identidade/atribuição (v2 §3.5): o copiloto age COMO O USUÁRIO logado —
 * actorType:"human" + metadata.via:"copilot". O RBAC aplicado é o do usuário,
 * enforçado server-side via assertAgentCan (camada 1); o modelo nunca fornece
 * organizationId/teamMemberId (injetados aqui).
 *
 * A inferência (loop de tool_calls + streaming) vive em lib/copilotTurn.ts
 * (SSE em copilotHttp.ts é só um adaptador); este arquivo é o estado durável
 * + a superfície de execução de tools + a confirmação two-phase
 * (núcleo em lib/copilotPendingActions.ts).
 */
import { v, ConvexError } from "convex/values";
import { searchContactsByText } from "./lib/contactTextSearch";
import {
  query,
  mutation,
  internalQuery,
  internalMutation,
  QueryCtx,
  MutationCtx,
} from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { requireAuth, isMembershipRevoked, isActiveMemberOf } from "./lib/auth";
import { assertAgentCan, orgAiActive } from "./lib/agentSecurity";
import { captionOfImageMessage, copilotGateRefusal } from "./lib/copilotAttachments";
import { isSchedCopilotReadTool, isSchedCopilotWriteTool } from "./lib/schedCopilotTools";
import { runSchedCopilotReadTool, runSchedCopilotWriteTool, schedSessionInfo } from "./lib/schedCopilotOps";
import {
  projectToolResult,
  toolSpecByName,
  COPILOT_READ_TOOLS,
  COPILOT_WRITE_TOOLS,
} from "./lib/agentTools";
import { buildAuditDescription } from "./lib/auditDescription";
import { buildSearchText } from "./lib/searchText";
import { insertContact } from "./lib/contactEvents";
import { batchGet } from "./lib/batchGet";
import { confirmPendingActionCore, cancelPendingActionCore, withdrawOwnProposals } from "./lib/copilotPendingActions";
import { createPendingAction } from "./lib/pendingActionCreate";
import { directLeadWriteLimit, proposeLeadBatch } from "./lib/copilotLeadBatch";
import { leadOutsideAutoEvent } from "./lib/copilotReach";
import { proposalIdOf, proposalLabel, validityLabel, type ProposalState } from "./lib/copilotProposalState";
import { HISTORY_MESSAGE_CAP } from "./lib/copilotTurn";
import { oneLine } from "./lib/pendingPreview";
import { orgDateCheckLocale, reviewDatedText, type DateReview, type DateReviewingTool } from "./lib/copilotDateReview";
import { PENDING_EXPIRED_MESSAGE } from "./lib/copilotRefusals";
import { AUTO_WRITE_TOOLS } from "./lib/telegramAssistant";
import { leadCreationStagePatch, moveLeadToStageCore, readModelLossReason, sanitizeCloseReason } from "./lib/leadStageMove";
import { lostReasonLine } from "./lib/lostReasonText";
import { bumpLeadCreated } from "./lib/metricsHooks";
import { memberPermissions } from "./lib/apiKeyModel";
import { isLeadOfMember, OTHERS_RECORD_DENIED, RECORD_EDIT_DENIED, recordEditVerdict } from "./lib/recordAccess";
import {
  listCampaignsHandler,
  getCampaignReportHandler,
  previewAudienceHandler,
  createCampaignHandler,
  addManualRecipientsHandler,
  pauseCampaignHandler,
  resumeCampaignHandler,
} from "./campaigns";
import { normalizeIncludeKeys } from "./lib/campaignAudience";
import { readTaskReport } from "./taskReports";
import { readTeamReport, TEAM_DISABLED, TEAM_FORBIDDEN, TEAM_MEMBER_NOT_FOUND } from "./team";
import { lossReasonsOffered, reportsV2Enabled } from "./lib/reportsAccess";
import { MEMBER_REPORT_FORBIDDEN, teamReportAccess } from "./lib/teamCredit";
import {
  compactTaskReport,
  compactTeamReport,
  describeMember,
  matchMembersByName,
  TEAM_REPORT_SCOPE_NOTE,
  TEAM_REPORT_TOOL,
  teamReportOffered,
} from "./lib/teamCopilotTool";
import { configProvider } from "./channelConfigs";
// Grupos de WhatsApp (F4): executores num arquivo próprio — ver o cabeçalho de
// `lib/groupCopilotTools.ts` para o porquê.
import {
  isGroupReadTool,
  isGroupWriteTool,
  runGroupReadTool,
  runGroupWriteTool,
} from "./lib/groupCopilotTools";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { assignLeadCore, initialAssignmentFields, recordInitialAssignment } from "./lib/leadAssign";
import { dueLabel, resolvePeriodBound, toolTime, type ToolTime } from "./lib/copilotDates";
import { createTaskCore } from "./lib/taskOps";
import { safeTimezone } from "./lib/promptDateTime";
import {
  isAttendantCopilotReadTool,
  isAttendantCopilotWriteTool,
  recordAutoStep,
  TASK_DESCRIPTION_MAX,
  runAttendantCopilotReadTool,
  runAttendantCopilotWriteTool,
} from "./lib/copilotAttendantTools";
import { ownsChannel, SCOPE_ALL, type MemberScope } from "./lib/memberScope";
import {
  canSeeContactId,
  canSeeConversationId,
  canSeeLeadDoc,
  listScopedLeads,
  loadMemberScope,
} from "./lib/memberScopeDb";
import { leadChannelForNewLead } from "./lib/leadChannel";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./lib/permissions";
import { SCOPE_ADMIN_ONLY_TOOL } from "./lib/copilotAttendantTools";
import {
  isConfigCopilotReadTool,
  isConfigCopilotWriteTool,
  runConfigCopilotReadTool,
  runConfigCopilotWriteTool,
} from "./lib/copilotConfigTools";

const MAX_THREADS_PER_MEMBER = 50;
const HISTORY_LIMIT = 200;
/**
 * O turno usa as últimas `HISTORY_MESSAGE_CAP`. A mensagem a mais só diz a `toChatHistory` que existe conversa antes da
 * janela: sem ela, o corte não andaria até um pedido da pessoa e a janela poderia abrir num resultado de ferramenta.
 */
const RUN_HISTORY_LIMIT = HISTORY_MESSAGE_CAP + 1;

/** As `limit` mensagens MAIS RECENTES da thread, em ordem cronológica. */
async function recentThreadMessages(
  ctx: QueryCtx,
  threadId: Id<"copilotThreads">,
  limit: number
): Promise<Doc<"copilotMessages">[]> {
  const newestFirst = await ctx.db
    .query("copilotMessages")
    .withIndex("by_thread_and_created", (q) => q.eq("threadId", threadId))
    .order("desc")
    .take(limit);
  return newestFirst.reverse();
}

/**
 * Estado atual das propostas citadas no histórico que o turno usa, por
 * `pendingActionId`. O id vem de texto gravado: só entra proposta da mesma
 * organização, da mesma pessoa e desta conversa.
 */
async function proposalStates(
  ctx: QueryCtx,
  thread: Doc<"copilotThreads">,
  messages: Doc<"copilotMessages">[]
): Promise<[string, ProposalState][]> {
  const ids = messages
    .slice(-HISTORY_MESSAGE_CAP)
    .map((m) => (m.role === "tool" ? proposalIdOf(m.content) : null))
    .map((id) => (id === null ? null : ctx.db.normalizeId("pendingActions", id)));
  const states: [string, ProposalState][] = [];
  for (const [id, p] of (await batchGet(ctx.db, ids)) as Map<string, Doc<"pendingActions">>) {
    if (p.organizationId !== thread.organizationId || p.requestedBy !== thread.memberId) continue;
    if (p.threadId !== thread._id) continue;
    states.push([
      id,
      { tool: p.tool, status: p.status, expiresAt: p.expiresAt, executedAt: p.executedAt, resultMessage: p.resultMessage },
    ]);
  }
  return states;
}

// ── Threads (dono = o membro humano; ninguém mais lê) ──

export const createThread = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.id("copilotThreads"),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const now = Date.now();

    // Teto de threads por membro: recicla a mais antiga em vez de crescer sem fim.
    const existing = await ctx.db
      .query("copilotThreads")
      .withIndex("by_organization_and_member", (q) =>
        q.eq("organizationId", args.organizationId).eq("memberId", member._id)
      )
      .collect();
    if (existing.length >= MAX_THREADS_PER_MEMBER) {
      const oldest = existing.reduce((a, b) => (a.updatedAt < b.updatedAt ? a : b));
      const messages = await ctx.db
        .query("copilotMessages")
        .withIndex("by_thread_and_created", (q) => q.eq("threadId", oldest._id))
        .collect();
      for (const m of messages) await ctx.db.delete(m._id);
      await ctx.db.delete(oldest._id);
    }

    return await ctx.db.insert("copilotThreads", {
      organizationId: args.organizationId,
      memberId: member._id,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const listThreads = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      _id: v.id("copilotThreads"),
      title: v.optional(v.string()),
      updatedAt: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const threads = await ctx.db
      .query("copilotThreads")
      .withIndex("by_organization_and_member", (q) =>
        q.eq("organizationId", args.organizationId).eq("memberId", member._id)
      )
      .collect();
    threads.sort((a, b) => b.updatedAt - a.updatedAt);
    return threads.map((t) => ({ _id: t._id, title: t.title, updatedAt: t.updatedAt }));
  },
});

export const getThreadMessages = query({
  args: { threadId: v.id("copilotThreads") },
  // `null` = thread inexistente, de outro membro ou de org onde a pessoa não é
  // membro (ex.: id guardado no navegador por outra conta). Nunca vaza mensagens.
  returns: v.union(
    v.null(),
    v.array(
      v.object({
        _id: v.id("copilotMessages"),
        role: v.union(v.literal("user"), v.literal("assistant"), v.literal("tool")),
        content: v.string(),
        attachment: v.optional(v.object({ kind: v.literal("image") })),
        toolCalls: v.optional(v.array(v.object({ name: v.string() }))),
        status: v.optional(v.union(v.literal("streaming"), v.literal("done"), v.literal("error"))),
        createdAt: v.number(),
        // Linhas do assistente do mesmo turno têm o mesmo `turnId` (o `agentRunId`).
        turnId: v.optional(v.string()),
      })
    )
  ),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);
    if (!thread) return null;
    if (!(await isActiveMemberOf(ctx, thread.organizationId))) return null;
    const member = await requireAuth(ctx, thread.organizationId);
    if (thread.memberId !== member._id) return null;

    const messages = await recentThreadMessages(ctx, args.threadId, HISTORY_LIMIT);
    // O resultado das ferramentas é a parte mais pesada da conversa e a tela não o mostra: não sai do servidor.
    return messages.filter((m) => m.role !== "tool").map((m) => ({
      _id: m._id,
      role: m.role,
      // The image description stays in the thread for the model only.
      content: m.attachment ? captionOfImageMessage(m.content) : m.content,
      attachment: m.attachment,
      toolCalls: m.toolCalls?.map((tc) => ({ name: tc.name })),
      status: m.status,
      createdAt: m.createdAt,
      turnId: m.agentRunId,
    }));
  },
});

export const deleteThread = mutation({
  args: { threadId: v.id("copilotThreads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);
    if (!thread) return null;
    // Thread alheia (ou de org sem vínculo): no-op, sem revelar que existe.
    if (!(await isActiveMemberOf(ctx, thread.organizationId))) return null;
    const member = await requireAuth(ctx, thread.organizationId);
    if (thread.memberId !== member._id) return null;

    const messages = await ctx.db
      .query("copilotMessages")
      .withIndex("by_thread_and_created", (q) => q.eq("threadId", args.threadId))
      .collect();
    for (const m of messages) await ctx.db.delete(m._id);
    await ctx.db.delete(args.threadId);
    return null;
  },
});

// ── Sessão do runtime (auth do usuário propagada do httpAction via runQuery) ──

// Resolve o usuário logado + gate de ativação da IA. O httpAction de streaming
// chama isto ANTES de qualquer tool — o copiloto age como o usuário, então sem
// sessão válida nada roda.
export const internalResolveSession = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const refusal = copilotGateRefusal(org);
    if (refusal) throw new Error(refusal.message);
    const aiConfig = org.settings.aiConfig!;
    return {
      member: { _id: member._id, name: member.name, role: member.role },
      org: {
        name: org.name,
        currency: org.settings.currency,
        timezone: org.settings.timezone,
        industry: org.onboardingMeta?.industry ?? null,
      },
      providerConfig: aiConfig.providerConfig ?? null,
      // Agenda v2 (E1): módulo + nível `agenda` do membro filtram as tools de agenda do turno.
      scheduling: schedSessionInfo(org, member),
      teamReport: teamReportOffered(org._id, member),
      lossReasons: lossReasonsOffered(org),
    };
  },
});

// Sessão SEM JWT (F3, Copiloto no Telegram): o chamador já provou quem é o
// membro (vínculo do Telegram reautorizado a cada update). Mesmos gates da
// sessão de navegador: membro humano vivo da org, IA ativa, copiloto ligado.
export const internalResolveSessionForMember = internalQuery({
  args: { organizationId: v.id("organizations"), memberId: v.id("teamMembers") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const member = await ctx.db.get(args.memberId);
    if (
      !member ||
      member.organizationId !== args.organizationId ||
      member.type !== "human" ||
      !member.userId ||
      isMembershipRevoked(member)
    ) {
      throw new Error("Membro inválido para esta organização");
    }
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    if (!orgAiActive(org)) {
      throw new Error("IA não está ativada nesta organização");
    }
    const aiConfig = org.settings.aiConfig!;
    if (aiConfig.copilotEnabled === false) {
      throw new Error("O Copiloto está desativado nesta organização");
    }
    return {
      member: { _id: member._id, name: member.name, role: member.role },
      org: {
        name: org.name,
        currency: org.settings.currency,
        timezone: org.settings.timezone,
        industry: org.onboardingMeta?.industry ?? null,
      },
      providerConfig: aiConfig.providerConfig ?? null,
      // Agenda v2 (E1): módulo + nível `agenda` do membro filtram as tools de agenda do turno.
      scheduling: schedSessionInfo(org, member),
      teamReport: teamReportOffered(org._id, member),
      lossReasons: lossReasonsOffered(org),
    };
  },
});

/** O SSE checa antes de abrir o stream: thread de outro membro/org (ou apagada) vira 409. */
export const internalThreadOwnedBy = internalQuery({
  args: {
    threadId: v.string(),
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    // id vindo do cliente: formato inválido ou de outra tabela = não é dono (sem lançar).
    const threadId = ctx.db.normalizeId("copilotThreads", args.threadId);
    if (!threadId) return false;
    const thread = await ctx.db.get(threadId);
    return (
      !!thread && thread.organizationId === args.organizationId && thread.memberId === args.memberId
    );
  },
});

export const internalGetOrCreateThread = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    threadId: v.optional(v.id("copilotThreads")),
  },
  returns: v.id("copilotThreads"),
  handler: async (ctx, args) => {
    if (args.threadId) {
      const thread = await ctx.db.get(args.threadId);
      if (!thread || thread.memberId !== args.memberId) {
        throw new Error("Thread de outro usuário");
      }
      return args.threadId;
    }
    const now = Date.now();
    return await ctx.db.insert("copilotThreads", {
      organizationId: args.organizationId,
      memberId: args.memberId,
      createdAt: now,
      updatedAt: now,
    });
  },
});

// ── Persistência usada pelo runtime (internal) ──

export const internalGetThreadForRun = internalQuery({
  args: {
    threadId: v.id("copilotThreads"),
    memberId: v.id("teamMembers"),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);
    if (!thread || thread.memberId !== args.memberId) return null;
    const messages = await recentThreadMessages(ctx, args.threadId, RUN_HISTORY_LIMIT);
    return { thread, messages, proposals: await proposalStates(ctx, thread, messages) };
  },
});

export const internalAppendMessage = internalMutation({
  args: {
    threadId: v.id("copilotThreads"),
    organizationId: v.id("organizations"),
    role: v.union(v.literal("user"), v.literal("assistant"), v.literal("tool")),
    content: v.string(),
    toolCalls: v.optional(
      v.array(v.object({ id: v.string(), name: v.string(), arguments: v.string() }))
    ),
    toolCallId: v.optional(v.string()),
    status: v.optional(v.union(v.literal("streaming"), v.literal("done"), v.literal("error"))),
    agentRunId: v.optional(v.id("agentRuns")),
    attachment: v.optional(v.object({ kind: v.literal("image") })),
  },
  returns: v.id("copilotMessages"),
  handler: async (ctx, args) => {
    const now = Date.now();
    const messageId = await ctx.db.insert("copilotMessages", {
      threadId: args.threadId,
      organizationId: args.organizationId,
      role: args.role,
      content: args.content,
      toolCalls: args.toolCalls,
      toolCallId: args.toolCallId,
      status: args.status,
      agentRunId: args.agentRunId,
      attachment: args.attachment,
      createdAt: now,
    });
    await ctx.db.patch(args.threadId, { updatedAt: now });
    return messageId;
  },
});

// Persistência incremental do streaming (fronteiras de sentença) + título lazy.
export const internalPatchMessage = internalMutation({
  args: {
    messageId: v.id("copilotMessages"),
    content: v.optional(v.string()),
    status: v.optional(v.union(v.literal("streaming"), v.literal("done"), v.literal("error"))),
    toolCalls: v.optional(
      v.array(v.object({ id: v.string(), name: v.string(), arguments: v.string() }))
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { messageId, ...patch } = args;
    const clean = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined)
    );
    if (Object.keys(clean).length > 0) await ctx.db.patch(messageId, clean);
    return null;
  },
});

export const internalSetThreadTitle = internalMutation({
  args: { threadId: v.id("copilotThreads"), title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(args.threadId, { title: args.title.slice(0, 80), updatedAt: Date.now() });
    return null;
  },
});

// ── Executor de tools de LEITURA (F1) ──
// Um único dispatcher estático: switch explícito por nome (nunca resolução
// dinâmica), assertAgentCan por tool, saída SEMPRE via projectToolResult.

export const internalRunCopilotReadTool = internalQuery({
  args: {
    name: v.string(),
    argsJson: v.string(),
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"), // o teamMember HUMANO dono da sessão
    // "agora" vem da action (sem Date.now() em query) — usado por tools que
    // dependem de janela temporal (público de campanha).
    now: v.optional(v.number()),
    // F3 (Telegram): conversa em foco injetada pelo runner; o modelo nunca a vê.
    focusConversationId: v.optional(v.id("conversations")),
    // D22: escritas do modo automático auditam `via:"telegram_auto"`.
    via: v.optional(v.literal("telegram_auto")),
    // Regra do ordinal: listas numeradas (tarefas) congeladas no início do turno.
    turnStartedAt: v.optional(v.number()),
    // Agenda v2 (E1): conversa do Copiloto; as referências curtas de agendamento/horário valem só nela.
    threadId: v.optional(v.id("copilotThreads")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const spec = toolSpecByName(args.name);
    if (!spec || !COPILOT_READ_TOOLS.some((t) => t.name === args.name)) {
      return { error: `Tool de leitura desconhecida: ${args.name}` };
    }

    // Camada 1: RBAC do usuário (o copiloto age como ele) + org do agente.
    const member = await assertAgentCan(
      ctx,
      args.memberId,
      spec.permission.category,
      spec.permission.level
    );
    if (member.organizationId !== args.organizationId) {
      throw new Error("Membro não pertence a esta organização");
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(args.argsJson || "{}");
    } catch {
      return { error: "Argumentos inválidos (JSON malformado)" };
    }

    // Carteira por responsável: o Copiloto age COMO o membro — escopo dele, carregado uma vez.
    const memberScope = await loadMemberScope(ctx, member);
    const raw = await runReadTool(ctx, args.name, parsed, args.organizationId, {
      memberId: member._id,
      now: args.now ?? member.updatedAt,
      member,
      memberScope,
      focusConversationId: await scopedFocus(ctx, memberScope, args.focusConversationId),
      turnStartedAt: args.turnStartedAt,
      threadId: args.threadId,
    });
    if ("error" in raw) return raw;
    const projected = projectToolResult(spec, raw);
    // Carteira por responsável: o modelo não vê o filtro, então um "2 leads" soaria como a org inteira.
    // Só para o restrito (quem vê tudo recebe o resultado byte a byte igual).
    if (memberScope.all) return projected;
    return { ...projected, escopo: args.name === TEAM_REPORT_TOOL ? TEAM_REPORT_SCOPE_NOTE : COPILOT_SCOPE_NOTE };
  },
});

/** Aviso anexado (campo `escopo`) a todo resultado de leitura do Copiloto para o membro restrito. */
export const COPILOT_SCOPE_NOTE =
  "Todos os números e listas deste resultado cobrem apenas a carteira do usuário (os atendimentos, leads, contatos e tarefas dele), não a organização inteira. Ao resumir, diga \"na sua carteira\" e nunca \"na organização\".";

type ReadCtx = QueryCtx;

/** Foco injetado pelo runner (Telegram): fora da carteira do membro = sem foco. */
async function scopedFocus(
  ctx: { db: QueryCtx["db"] },
  scope: MemberScope,
  focusConversationId: Id<"conversations"> | undefined
): Promise<Id<"conversations"> | undefined> {
  if (!focusConversationId || scope.all) return focusConversationId;
  return (await canSeeConversationId(ctx, scope, focusConversationId)) ? focusConversationId : undefined;
}

/**
 * Agenda pelo Copiloto (`lib/schedCopilotOps.ts`) ainda lê pelo leitor SEM carteira: um restrito
 * com `agenda` em "ver todos" (o padrão do papel agente é `edit`) veria a agenda da org. Até a
 * agenda do Copiloto aplicar a carteira, o restrito nesse nível recebe a recusa; com `view_own`
 * o leitor já é só o dele.
 */
function schedBlockedByScope(scope: MemberScope, member: Doc<"teamMembers">): boolean {
  if (scope.all) return false;
  const perms = resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
  return hasPermission(perms, "agenda", "view_all");
}

/** Campanha do número do membro (restrito) — campanha de outro número = "não encontrada". */
async function campaignVisible(ctx: { db: QueryCtx["db"] }, scope: MemberScope, campaignId: Id<"campaigns">): Promise<boolean> {
  if (scope.all) return true;
  const campaign = await ctx.db.get(campaignId);
  return !!campaign && ownsChannel(scope, campaign.channelConfigId);
}

async function runReadTool(
  ctx: ReadCtx,
  name: string,
  toolArgs: Record<string, unknown>,
  organizationId: Id<"organizations">,
  scope: {
    memberId: Id<"teamMembers">;
    now: number;
    member: Doc<"teamMembers">;
    memberScope: MemberScope;
    focusConversationId?: Id<"conversations">;
    turnStartedAt?: number;
    threadId?: Id<"copilotThreads">;
  }
): Promise<Record<string, unknown>> {
  const ms = scope.memberScope;
  switch (name) {
    case "listCampaigns":
      return await listCampaignsTool(ctx, organizationId, toolArgs, scope.memberId, scope.now, ms);
    case "getCampaignReport":
      return await getCampaignReportTool(ctx, organizationId, toolArgs, scope.memberId, ms);
    case "previewCampaignAudience":
      return await previewCampaignAudienceTool(ctx, organizationId, toolArgs, scope);
    case "getPipelineOverview":
      return await getPipelineOverview(ctx, organizationId, toolArgs, ms);
    case "listLeads":
      return await listLeadsTool(ctx, organizationId, toolArgs, await orgClock(ctx, organizationId, scope.now), ms);
    case "getLeadDetail":
      return await getLeadDetailTool(ctx, organizationId, toolArgs, await orgClock(ctx, organizationId, scope.now), ms);
    case "searchContacts":
      return await searchContactsTool(ctx, organizationId, toolArgs, await orgClock(ctx, organizationId, scope.now), ms);
    case "getDashboardStats":
      return await getDashboardStatsTool(ctx, organizationId, ms);
    case TEAM_REPORT_TOOL:
      return await getTeamReportTool(ctx, organizationId, toolArgs, scope.member, scope.now);
    case "listTeamMembers":
      return await listTeamMembersTool(ctx, organizationId);
    case "listBoardsAndStages":
      return await listBoardsAndStagesTool(ctx, organizationId);
    case "listQuickReplies":
      return await listQuickRepliesTool(ctx, organizationId);
    case "listTasks":
      return await listTasksTool(ctx, organizationId, toolArgs, await orgClock(ctx, organizationId, scope.now), ms);
    default:
      // Grupos de WhatsApp (F4) — executores em `lib/groupCopilotTools.ts`. Eles ainda não aplicam a
      // Carteira por responsável: o restrito recebe a recusa (nunca as salas de outros números).
      if (isGroupReadTool(name)) {
        if (!ms.all) return { error: SCOPE_ADMIN_ONLY_TOOL };
        return await runGroupReadTool(ctx, name, toolArgs, organizationId);
      }
      // Atendimento (F3/D18) — executores em `lib/copilotAttendantTools.ts`.
      if (isAttendantCopilotReadTool(name)) {
        return await runAttendantCopilotReadTool(ctx, name, toolArgs, {
          organizationId,
          member: scope.member,
          memberScope: ms,
          focusConversationId: scope.focusConversationId,
          turnStartedAt: scope.turnStartedAt,
          now: scope.now,
        });
      }
      // Configuração do Atendente IA (fv2-16) — `lib/copilotConfigTools.ts`.
      if (isConfigCopilotReadTool(name)) return await runConfigCopilotReadTool(ctx, name, toolArgs, { organizationId });
      // Agenda v2 (E1) — `lib/schedCopilotOps.ts`: reconfere módulo e permissão `agenda` do membro a cada chamada.
      if (isSchedCopilotReadTool(name)) {
        if (schedBlockedByScope(ms, scope.member)) return { error: SCOPE_ADMIN_ONLY_TOOL };
        return await runSchedCopilotReadTool(ctx, name, toolArgs, {
          organizationId,
          member: scope.member,
          now: scope.now,
          threadId: scope.threadId,
        });
      }
      return { error: `Tool não implementada: ${name}` };
  }
}

/** Números da equipe: `readTeamReport` com o acesso de quem conversa. O modelo passa o NOME da pessoa. */
async function getTeamReportTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  member: Doc<"teamMembers">,
  now: number
): Promise<Record<string, unknown>> {
  if (!teamReportOffered(organizationId, member)) {
    return { error: reportsV2Enabled(organizationId) ? TEAM_FORBIDDEN : TEAM_DISABLED };
  }
  const text = (key: string) => (typeof toolArgs[key] === "string" ? (toolArgs[key] as string).trim() : "") || undefined;
  const fromDay = text("from");
  const toDay = text("to");
  const dated = fromDay !== undefined || toDay !== undefined;
  if (dated && toolArgs.view === "now") {
    return { error: "view=now é a foto de agora e não aceita from nem to: use view=period, ou tire as datas." };
  }
  const wanted = text("memberName");
  if (toolArgs.view === "tasks" || toolArgs.view === "tasks_period") {
    if (wanted) return { error: "As visões de tarefas não aceitam memberName: view=tasks já traz uma linha por pessoa." };
    if (toolArgs.view === "tasks" && dated) return { error: "view=tasks é a foto de agora e não aceita from nem to: use view=tasks_period." };
    try {
      const minute = Math.floor(now / 60_000) * 60_000;
      const report = await readTaskReport(ctx, { organizationId, actorMemberId: member._id, keyReportsFull: true, view: toolArgs.view, now: minute, fromDay, toDay });
      return { report: compactTaskReport(report) };
    } catch (error) {
      if (error instanceof ConvexError) return { error: String(error.data) };
      throw error;
    }
  }
  const access = teamReportAccess(member);
  let memberId: string | undefined = access === "self" ? member._id : undefined;
  if (wanted) {
    if (access === "self") {
      // Só o próprio nome, sem consultar colegas: a recusa é a mesma exista ou não a pessoa.
      if (matchMembersByName([member], wanted, { prefixes: false }).length === 0) return { error: MEMBER_REPORT_FORBIDDEN };
    } else {
      const members = await ctx.db
        .query("teamMembers")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .take(200);
      const people = members.filter(
        (m) => m.type === "human" && (toolArgs.includeRemoved === true || !isMembershipRevoked(m))
      );
      const found = matchMembersByName(people, wanted, { prefixes: true });
      if (found.length === 0) return { error: TEAM_MEMBER_NOT_FOUND };
      if (found.length > 1) return { error: `Mais de uma pessoa, pergunte qual: ${found.map(describeMember).join("; ")}` };
      memberId = found[0]._id;
    }
  }
  const minute = Math.floor(now / 60_000) * 60_000;
  try {
    const report = await readTeamReport(ctx, {
      organizationId,
      actorMemberId: member._id,
      keyReportsFull: true,
      keyReadsLeads: true,
      view: toolArgs.view === "period" || dated ? "period" : "now",
      now: minute,
      fromDay,
      toDay,
      memberId,
    });
    return { report: compactTeamReport(report, minute) };
  } catch (error) {
    if (error instanceof ConvexError) return { error: String(error.data) };
    throw error;
  }
}

async function loadBoardsWithStages(ctx: ReadCtx, organizationId: Id<"organizations">) {
  const boards = (
    await ctx.db
      .query("boards")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .collect()
  ).filter((b) => b.archivedAt === undefined);
  return await Promise.all(
    boards.map(async (board: Doc<"boards">) => {
      const stages = await ctx.db
        .query("stages")
        .withIndex("by_board_and_order", (q) => q.eq("boardId", board._id))
        .collect();
      return { board, stages };
    })
  );
}

/** Leads da carteira do restrito lidos para os resumos (por índice, `listScopedLeads`). */
const SCOPED_SUMMARY_LEADS = 500;

async function getPipelineOverview(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  const boardsWithStages = await loadBoardsWithStages(ctx, organizationId);
  // Carteira por responsável: o restrito vê o funil só com os leads da carteira dele (números +
  // atribuídos, por índice), agrupados por etapa em memória. Nunca a contagem da org.
  const scopedByStage = memberScope.all
    ? null
    : await (async () => {
        const rows = await listScopedLeads(ctx, memberScope, { organizationId, archived: false, limit: SCOPED_SUMMARY_LEADS });
        const m = new Map<string, Doc<"leads">[]>();
        for (const l of rows) m.set(l.stageId, [...(m.get(l.stageId) ?? []), l]);
        return m;
      })();
  const filterName = typeof toolArgs.boardName === "string" ? toolArgs.boardName : undefined;
  const selected = filterName
    ? boardsWithStages.filter(
        ({ board }) => board.name.toLowerCase() === filterName.toLowerCase()
      )
    : boardsWithStages;

  const boards = await Promise.all(
    selected.map(async ({ board, stages }) => {
      const stageSummaries = await Promise.all(
        stages.map(async (stage: Doc<"stages">) => {
          const leads = scopedByStage
            ? (scopedByStage.get(stage._id) ?? [])
            : await ctx.db
                .query("leads")
                .withIndex("by_organization_and_stage", (q) =>
                  q.eq("organizationId", organizationId).eq("stageId", stage._id)
                )
                .take(500);
          const active = leads.filter((l: Doc<"leads">) => l.archivedAt === undefined);
          return {
            name: stage.name,
            leadCount: active.length,
            totalValue: active.reduce((sum: number, l: Doc<"leads">) => sum + l.value, 0),
          };
        })
      );
      return { name: board.name, isDefault: board.isDefault, stages: stageSummaries };
    })
  );
  return { boards };
}

/** v0.78.1: every timestamp a read tool returns = ISO in the org tz + a PT-BR relative label. */
type OrgClock = { tz: string; currency: string; now: number; at: (ms: number | undefined | null) => ToolTime | null };
async function orgClock(ctx: ReadCtx, organizationId: Id<"organizations">, now: number): Promise<OrgClock> {
  const org = await ctx.db.get(organizationId);
  const tz = safeTimezone(org?.settings.timezone);
  return { tz, currency: org?.settings.currency || "BRL", now, at: (ms) => toolTime(ms, now, tz) };
}

/** Leads scanned for one listLeads call (bounded; `capped` says the answer may be partial). */
const LIST_LEADS_SCAN = 500;

async function listLeadsTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  clock: OrgClock,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(1, typeof toolArgs.limit === "number" ? Math.floor(toolArgs.limit) : 25), 50);
  // Period (v0.78.1): "hoje" / "ontem" / "esta_semana" / "este_mes" / ISO, resolved in the org tz.
  const after = toolArgs.createdAfter !== undefined ? resolvePeriodBound(toolArgs.createdAfter, "start", clock.now, clock.tz) : null;
  const before = toolArgs.createdBefore !== undefined ? resolvePeriodBound(toolArgs.createdBefore, "end", clock.now, clock.tz) : null;
  const ignoredFilters = [
    ...(toolArgs.createdAfter !== undefined && after === null ? ["createdAfter"] : []),
    ...(toolArgs.createdBefore !== undefined && before === null ? ["createdBefore"] : []),
  ];
  const byPeriod = after !== null || before !== null;
  // Carteira por responsável: o restrito lê só a carteira (índices da porta); o período vira filtro
  // em memória sobre esse conjunto. Contagem e soma cobrem só o que é dele.
  const scopedRows = memberScope.all
    ? null
    : (await listScopedLeads(ctx, memberScope, { organizationId, archived: false, limit: LIST_LEADS_SCAN })).filter(
        (l) => (after === null || l.createdAt >= after) && (before === null || l.createdAt < before)
      );
  const scanned = scopedRows
    ? scopedRows
    : byPeriod
    ? await ctx.db
        .query("leads")
        .withIndex("by_organization_and_created", (q) => {
          const base = q.eq("organizationId", organizationId);
          if (after !== null && before !== null) return base.gte("createdAt", after).lt("createdAt", before);
          if (after !== null) return base.gte("createdAt", after);
          return base.lt("createdAt", before!);
        })
        .order("desc")
        .take(LIST_LEADS_SCAN)
    : await ctx.db
        .query("leads")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .order("desc")
        .take(LIST_LEADS_SCAN);

  const stageName = typeof toolArgs.stageName === "string" ? toolArgs.stageName.toLowerCase() : undefined;
  const assigneeName =
    typeof toolArgs.assigneeName === "string" ? toolArgs.assigneeName.toLowerCase() : undefined;
  const temperature = typeof toolArgs.temperature === "string" ? toolArgs.temperature : undefined;
  const priority = typeof toolArgs.priority === "string" ? toolArgs.priority : undefined;

  const [stageMap, memberMap] = await Promise.all([
    batchGet(ctx.db, scanned.map((l: Doc<"leads">) => l.stageId)),
    batchGet(ctx.db, scanned.map((l: Doc<"leads">) => l.assignedTo)),
  ]);
  const matched = scanned.filter((l: Doc<"leads">) => {
    if (l.archivedAt !== undefined) return false;
    const stage = stageMap.get(l.stageId);
    const assignee = l.assignedTo ? memberMap.get(l.assignedTo) : null;
    if (stageName && stage?.name.toLowerCase() !== stageName) return false;
    if (assigneeName && !assignee?.name.toLowerCase().includes(assigneeName)) return false;
    if (temperature && l.temperature !== temperature) return false;
    if (priority && l.priority !== priority) return false;
    return true;
  });
  const orderBy = toolArgs.orderBy === "updatedAt" || toolArgs.orderBy === "lastActivityAt" ? toolArgs.orderBy : "createdAt";
  const sorted = [...matched].sort((a, b) => (b[orderBy] ?? 0) - (a[orderBy] ?? 0));
  const shown = sorted.slice(0, limit);
  const [boardMap, contactMap, sourceMap] = await Promise.all([
    batchGet(ctx.db, shown.map((l: Doc<"leads">) => l.boardId)),
    batchGet(ctx.db, shown.map((l: Doc<"leads">) => l.contactId)),
    batchGet(ctx.db, shown.map((l: Doc<"leads">) => l.sourceId)),
  ]);

  return {
    // "Quantos entraram hoje e qual o valor?" in ONE call: count/totalValue over every match.
    count: matched.length,
    totalValue: matched.reduce((sum: number, l: Doc<"leads">) => sum + (l.value || 0), 0),
    currency: clock.currency,
    capped: scanned.length >= LIST_LEADS_SCAN,
    ...(byPeriod
      ? { period: { from: after !== null ? clock.at(after) : null, to: before !== null ? clock.at(before) : null, timezone: clock.tz } }
      : {}),
    ...(ignoredFilters.length > 0 ? { ignoredFilters } : {}),
    totalShown: shown.length,
    leads: shown.map((l: Doc<"leads">) =>
      leadRow(l, {
        stage: stageMap.get(l.stageId),
        board: boardMap.get(l.boardId),
        assignee: l.assignedTo ? memberMap.get(l.assignedTo) : null,
        contact: l.contactId ? contactMap.get(l.contactId) : null,
        source: l.sourceId ? sourceMap.get(l.sourceId) : null,
        clock,
      })
    ),
  };
}

/** One lead as the Copilot sees it (v0.78.1): what a human assistant needs, dates in the org tz. */
function leadRow(
  l: Doc<"leads">,
  refs: {
    stage?: Doc<"stages"> | null;
    board?: Doc<"boards"> | null;
    assignee?: Doc<"teamMembers"> | null;
    contact?: Doc<"contacts"> | null;
    source?: Doc<"leadSources"> | null;
    clock: OrgClock;
  }
) {
  const c = refs.contact;
  return {
    id: l._id,
    title: l.title,
    stageName: refs.stage?.name ?? null,
    boardName: refs.board?.name ?? null,
    value: l.value,
    currency: l.currency,
    priority: l.priority,
    temperature: l.temperature,
    tags: l.tags,
    assignedToName: refs.assignee?.name ?? null,
    source: refs.source?.name ?? null,
    contactName: c ? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || null : null,
    contactPhone: c ? (c.whatsappNumber ?? c.phone ?? null) : null,
    createdAt: refs.clock.at(l.createdAt),
    updatedAt: refs.clock.at(l.updatedAt),
    lastActivityAt: refs.clock.at(l.lastActivityAt),
    closedAt: refs.clock.at(l.closedAt),
    closedType: l.closedType ?? null,
  };
}

async function getLeadDetailTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  clock: OrgClock,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  const leadId = typeof toolArgs.leadId === "string" ? toolArgs.leadId : null;
  if (!leadId) return { error: "leadId é obrigatório" };
  const lead = await ctx.db.get(leadId as Id<"leads">).catch(() => null);
  // Guarda de org: id de outra org responde como inexistente.
  if (!lead || lead.organizationId !== organizationId) return { error: "Lead não encontrado" };
  // Carteira por responsável: lead de outra carteira responde igual ao inexistente.
  if (!(await canSeeLeadDoc(ctx, memberScope, lead))) return { error: "Lead não encontrado" };

  const [contact, stage, board, assignee, source] = await Promise.all([
    lead.contactId ? ctx.db.get(lead.contactId) : null,
    ctx.db.get(lead.stageId),
    ctx.db.get(lead.boardId),
    lead.assignedTo ? ctx.db.get(lead.assignedTo) : null,
    lead.sourceId ? ctx.db.get(lead.sourceId) : null,
  ]);
  const activities = await ctx.db
    .query("activities")
    .withIndex("by_lead_and_created", (q) => q.eq("leadId", lead._id))
    .order("desc")
    .take(10);

  return {
    lead: {
      ...leadRow(lead, { stage, board, assignee, contact, source, clock }),
      qualification: lead.qualification ?? null,
      closedReason: lostReasonLine(lead.lossReasonKey, lead.closedReason) || null,
      stageEnteredAt: clock.at(lead.stageEnteredAt),
      contact: contact
        ? {
            name: `${contact.firstName ?? ""} ${contact.lastName ?? ""}`.trim() || null,
            email: contact.email ?? null,
            phone: contact.whatsappNumber ?? contact.phone ?? null,
            company: contact.company ?? null,
          }
        : null,
    },
    timeline: activities.map((a: Doc<"activities">) => ({
      type: a.type,
      content: a.content ?? null,
      at: clock.at(a.createdAt),
    })),
  };
}

async function searchContactsTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  clock: OrgClock,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  const query = typeof toolArgs.query === "string" ? toolArgs.query.trim() : "";
  if (query.length < 2) return { error: "Busca precisa de ao menos 2 caracteres" };
  const limit = Math.min(typeof toolArgs.limit === "number" ? toolArgs.limit : 10, 25);

  // Carteira por responsável: mesma regra da busca do app (`contacts.searchContacts`) — o índice de
  // busca não tem dono, então lê até 5× (teto 100) e fica só com os contatos da carteira.
  const contacts = memberScope.all
    ? await searchContactsByText(ctx, organizationId, query, limit)
    : await (async () => {
        const candidates = await searchContactsByText(ctx, organizationId, query, Math.max(limit, Math.min(limit * 5, 100)));
        const out: Doc<"contacts">[] = [];
        for (const c of candidates) {
          if (out.length >= limit) break;
          if (await canSeeContactId(ctx, memberScope, c._id)) out.push(c);
        }
        return out;
      })();

  return {
    contacts: contacts.map((c: Doc<"contacts">) => ({
      id: c._id,
      name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || null,
      email: c.email ?? null,
      phone: c.phone ?? null,
      company: c.company ?? null,
      city: c.city ?? null,
      tags: c.tags,
      createdAt: clock.at(c.createdAt),
    })),
  };
}

async function getDashboardStatsTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  // Carteira por responsável: o restrito recebe os números da carteira dele (por índice), nunca os da org.
  const leads = memberScope.all
    ? await ctx.db
        .query("leads")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .take(1000)
    : await listScopedLeads(ctx, memberScope, { organizationId, archived: false, limit: 1000 });
  const active = leads.filter((l: Doc<"leads">) => l.archivedAt === undefined);
  const open = active.filter((l: Doc<"leads">) => !l.closedAt);
  const won = active.filter((l: Doc<"leads">) => l.closedType === "won");
  const lost = active.filter((l: Doc<"leads">) => l.closedType === "lost");

  return {
    stats: {
      totalLeads: active.length,
      openLeads: open.length,
      openValue: open.reduce((sum: number, l: Doc<"leads">) => sum + l.value, 0),
      wonLeads: won.length,
      wonValue: won.reduce((sum: number, l: Doc<"leads">) => sum + l.value, 0),
      lostLeads: lost.length,
      hotLeads: open.filter((l: Doc<"leads">) => l.temperature === "hot").length,
      unassignedLeads: open.filter((l: Doc<"leads">) => !l.assignedTo).length,
      sampled: leads.length >= 1000,
    },
  };
}

async function listTeamMembersTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">
): Promise<Record<string, unknown>> {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(200);
  return {
    members: members.map((m: Doc<"teamMembers">) => ({
      id: m._id,
      name: m.name,
      role: m.role,
      type: m.type,
      status: m.status,
    })),
  };
}

async function listBoardsAndStagesTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">
): Promise<Record<string, unknown>> {
  const boardsWithStages = await loadBoardsWithStages(ctx, organizationId);
  return {
    boards: boardsWithStages.map(({ board, stages }) => ({
      id: board._id,
      name: board.name,
      isDefault: board.isDefault,
      stages: stages.map((s: Doc<"stages">) => ({
        id: s._id,
        name: s.name,
        order: s.order,
        isClosedWon: s.isClosedWon,
        isClosedLost: s.isClosedLost,
      })),
    })),
  };
}

async function listQuickRepliesTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">
): Promise<Record<string, unknown>> {
  const quickReplies = await ctx.db
    .query("quickReplies")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(100);
  return {
    quickReplies: quickReplies.map((r: Doc<"quickReplies">) => ({
      shortcut: r.shortcut,
      content: r.content,
    })),
  };
}

/** Tarefas do restrito lidas pelo índice de responsável antes do filtro de prazo. */
const TASKS_SCOPED_SCAN = 200;

async function listTasksTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  clock: OrgClock,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(1, typeof toolArgs.limit === "number" ? Math.floor(toolArgs.limit) : 25), 50);
  const status = typeof toolArgs.status === "string" ? (toolArgs.status as Doc<"tasks">["status"]) : undefined;
  // Due window (v0.78.1), same tokens as listLeads, resolved in the org tz.
  const after = toolArgs.dueAfter !== undefined ? resolvePeriodBound(toolArgs.dueAfter, "start", clock.now, clock.tz) : null;
  const before = toolArgs.dueBefore !== undefined ? resolvePeriodBound(toolArgs.dueBefore, "end", clock.now, clock.tz) : null;
  const byDue = after !== null || before !== null;

  let tasks: Doc<"tasks">[];
  if (!memberScope.all) {
    // Carteira por responsável: como as listas globais de tarefas do app, o restrito vê as tarefas
    // DELE (responsável principal, por índice). Prazo e status filtram esse conjunto em memória.
    const memberId = memberScope.memberId;
    const own = status
      ? await ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned_and_status", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", status)
          )
          .order("desc")
          .take(TASKS_SCOPED_SCAN)
      : await ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned", (q) => q.eq("organizationId", organizationId).eq("assignedTo", memberId))
          .order("desc")
          .take(TASKS_SCOPED_SCAN);
    const inWindow = own.filter(
      (t) => !byDue || (t.dueDate !== undefined && (after === null || t.dueDate >= after) && (before === null || t.dueDate < before))
    );
    if (byDue) inWindow.sort((a, b) => (a.dueDate ?? 0) - (b.dueDate ?? 0));
    tasks = inWindow.slice(0, limit);
  } else if (byDue && status) {
    tasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization_and_status_and_due_date", (q) => {
        const base = q.eq("organizationId", organizationId).eq("status", status);
        if (after !== null && before !== null) return base.gte("dueDate", after).lt("dueDate", before);
        if (after !== null) return base.gte("dueDate", after);
        return base.lt("dueDate", before!);
      })
      .take(limit);
  } else if (byDue) {
    tasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization_and_due_date", (q) => {
        const base = q.eq("organizationId", organizationId);
        if (after !== null && before !== null) return base.gte("dueDate", after).lt("dueDate", before);
        if (after !== null) return base.gte("dueDate", after);
        return base.lt("dueDate", before!);
      })
      .take(limit);
  } else if (status) {
    tasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization_and_status", (q) => q.eq("organizationId", organizationId).eq("status", status))
      .order("desc")
      .take(limit);
  } else {
    tasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .take(limit);
  }

  const [assigneeMap, leadMap] = await Promise.all([
    batchGet(ctx.db, tasks.map((t: Doc<"tasks">) => t.assignedTo)),
    batchGet(ctx.db, tasks.map((t: Doc<"tasks">) => t.leadId)),
  ]);
  // Carteira: tarefa delegada ao restrito sobre lead de outra carteira vem SEM o nome do lead (como a REST).
  const hiddenLeadIds = new Set<string>();
  if (!memberScope.all) {
    for (const lead of leadMap.values()) {
      if (lead && !(await canSeeLeadDoc(ctx, memberScope, lead))) hiddenLeadIds.add(lead._id);
    }
  }
  return {
    ...(byDue ? { period: { from: after !== null ? clock.at(after) : null, to: before !== null ? clock.at(before) : null, timezone: clock.tz } } : {}),
    tasks: tasks.map((t: Doc<"tasks">) => {
      const lead = t.leadId ? leadMap.get(t.leadId) : null;
      return {
        id: t._id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        dueDate: clock.at(t.dueDate),
        createdAt: clock.at(t.createdAt),
        completedAt: clock.at(t.completedAt),
        assignee: t.assignedTo ? assigneeMap.get(t.assignedTo)?.name ?? null : null,
        leadTitle: lead && lead.organizationId === organizationId && !hiddenLeadIds.has(lead._id) ? lead.title : null,
      };
    }),
  };
}

// ── Executor de tools de ESCRITA (F2) ──
// O copiloto age COMO O USUÁRIO: ator = o membro HUMANO da sessão, actorType
// "human" + metadata.via:"copilot" (accountability preservada — v2 §3.5).
// Destrutivo NUNCA executa aqui: vira pendingAction (two-phase server-side)
// que só a mutation confirmPendingAction, disparada por clique humano, executa.

const PENDING_ACTION_TTL_MS = 15 * 60 * 1000;

// ── Campanhas (copiloto lê; rascunha; pausa; cancelar = pendingAction; lançar = humano) ──

const CAMPAIGN_URL = (id: string) => `/app/campanhas?campanha=${id}`;

function campaignSummary(c: Record<string, any>, fmt?: (ms: number | undefined | null) => ToolTime | null) {
  return {
    campaignId: c._id,
    name: c.name,
    status: c.status,
    provider: c.provider,
    contentKind: c.contentKind ?? c.content?.kind,
    channel: c.channel?.displayName ?? null,
    stats: {
      total: c.stats.total,
      pending: c.stats.pending,
      sent: c.stats.sent + c.stats.delivered + c.stats.read + c.stats.replied,
      delivered: c.stats.delivered + c.stats.read + c.stats.replied,
      read: c.stats.read + c.stats.replied,
      replied: c.stats.replied,
      failed: c.stats.failed,
      skipped: c.stats.skipped,
      optedOut: c.stats.optedOut,
    },
    pausedReason: c.pausedReason ?? null,
    createdAt: fmt ? fmt(c.createdAt) : (c.createdAt ?? null),
    startedAt: fmt ? fmt(c.startedAt) : (c.startedAt ?? null),
    completedAt: fmt ? fmt(c.completedAt) : (c.completedAt ?? null),
    url: CAMPAIGN_URL(c._id),
  };
}

async function listCampaignsTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  memberId: Id<"teamMembers">,
  now: number,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  const status = typeof toolArgs.status === "string" ? (toolArgs.status as any) : undefined;
  const all = (await listCampaignsHandler(ctx, {
    organizationId,
    ...(status ? { status } : {}),
    actorMemberId: memberId,
  })) as Record<string, any>[];
  // Carteira por responsável: só as campanhas dos números dele (mesma regra do relatório), sobre a
  // janela das 200 mais recentes que o handler já leu.
  const rows: Record<string, any>[] = [];
  for (const c of all) {
    if (memberScope.all || (await campaignVisible(ctx, memberScope, c._id as Id<"campaigns">))) rows.push(c);
  }
  const clock = await orgClock(ctx, organizationId, now);
  return { campaigns: rows.slice(0, 50).map((c) => campaignSummary(c, clock.at)) };
}

async function getCampaignReportTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  memberId: Id<"teamMembers">,
  memberScope: MemberScope
): Promise<Record<string, unknown>> {
  if (typeof toolArgs.campaignId !== "string") return { error: "campaignId é obrigatório" };
  const campaign = await ctx.db.get(toolArgs.campaignId as Id<"campaigns">).catch(() => null);
  if (!campaign || campaign.organizationId !== organizationId) return { error: "Campanha não encontrada" };
  // Carteira por responsável: campanha de outro número = a mesma resposta de inexistente (o handler
  // lançaria; aqui vira dado, como as demais recusas da tool).
  if (!ownsChannel(memberScope, campaign.channelConfigId)) return { error: "Campanha não encontrada" };
  const report = (await getCampaignReportHandler(ctx, {
    campaignId: campaign._id,
    actorMemberId: memberId,
  })) as Record<string, any>;
  return {
    report: {
      campaignId: report.campaignId,
      name: report.name,
      status: report.status,
      provider: report.provider,
      stats: report.stats,
      rates: report.rates,
      progress: report.progress,
      errorBreakdown: report.errorBreakdown,
      skipBreakdown: report.skipBreakdown,
      estimatedCostUsd: report.estimatedCostUsd,
      tierAtLaunch: report.tierAtLaunch,
      pausedReason: report.pausedReason,
      startedAt: report.startedAt,
      completedAt: report.completedAt,
      timeline: (report.timeline ?? []).slice(-10),
      url: CAMPAIGN_URL(report.campaignId),
    },
  };
}

/** Resolve nomes (board/estágios) vindos do modelo para ids DA ORG. */
async function resolveAudienceFilters(
  ctx: ReadCtx | MutationCtx,
  organizationId: Id<"organizations">,
  input: Record<string, unknown>,
  now: number
): Promise<{ filters: Record<string, unknown> } | { error: string }> {
  const filters: Record<string, unknown> = {};
  const boardName = typeof input.boardName === "string" ? input.boardName.trim() : "";
  if (boardName || Array.isArray(input.stageNames)) {
    const boards = (
      await ctx.db
        .query("boards")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .collect()
    ).filter((b) => b.archivedAt === undefined);
    const board = boardName
      ? boards.find((b) => b.name.toLowerCase() === boardName.toLowerCase())
      : boards.find((b) => b.isDefault) ?? boards[0];
    if (!board) return { error: boardName ? `Board "${boardName}" não existe` : "Nenhum board configurado" };
    filters.boardId = board._id;
    if (Array.isArray(input.stageNames) && input.stageNames.length > 0) {
      const stages = await ctx.db
        .query("stages")
        .withIndex("by_board_and_order", (q) => q.eq("boardId", board._id))
        .collect();
      const ids: Id<"stages">[] = [];
      for (const raw of input.stageNames) {
        if (typeof raw !== "string") continue;
        const stage = stages.find((st) => st.name.toLowerCase() === raw.trim().toLowerCase());
        if (!stage) return { error: `Estágio "${raw}" não existe no board "${board.name}"` };
        ids.push(stage._id);
      }
      filters.stageIds = ids;
    }
  }
  if (Array.isArray(input.tags)) filters.tags = input.tags.filter((t) => typeof t === "string");
  if (typeof input.temperature === "string") filters.temperature = input.temperature;
  if (typeof input.priority === "string") filters.priority = input.priority;
  const DAY = 24 * 60 * 60 * 1000;
  if (typeof input.lastActivityBeforeDays === "number") {
    filters.lastActivityBefore = now - input.lastActivityBeforeDays * DAY;
  }
  if (typeof input.lastActivityAfterDays === "number") {
    filters.lastActivityAfter = now - input.lastActivityAfterDays * DAY;
  }
  if (input.onlyOpenWindow === true) filters.onlyOpenWindow = true;
  if (typeof input.excludeCampaignedWithinDays === "number") {
    filters.excludeCampaignedWithinDays = input.excludeCampaignedWithinDays;
  }
  if (input.excludeRepliedToCampaigns === true) filters.excludeRepliedToCampaigns = true;
  return { filters };
}

function maskPhone(phone: string): string {
  return phone.length > 8 ? `${phone.slice(0, 4)}${"*".repeat(phone.length - 8)}${phone.slice(-4)}` : phone;
}

/**
 * Grupos por NOME (o copiloto fala em nome, não em id). Só grupos monitorados:
 * é o mesmo recorte que o wizard oferece, e um grupo que ninguém acompanha não
 * tem conversa para receber nada.
 */
async function resolveGroupNames(
  ctx: ReadCtx | MutationCtx,
  organizationId: Id<"organizations">,
  names: unknown,
  memberScope: MemberScope = SCOPE_ALL
): Promise<{ ids: Id<"groupChats">[] } | { error: string }> {
  const list = Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [];
  if (list.length === 0) return { error: "Informe groupNames (nomes dos grupos monitorados)" };
  const groups = await ctx.db
    .query("groupChats")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(500);
  // Carteira por responsável: o restrito casa (e vê na lista do erro) só as salas dos números dele.
  const monitored = groups.filter(
    (g) => g.monitored && g.removedAt === undefined && g.leftAt === undefined && ownsChannel(memberScope, g.channelConfigId)
  );
  const ids: Id<"groupChats">[] = [];
  for (const raw of list) {
    const needle = raw.trim().toLowerCase();
    const exact = monitored.find((g) => g.subject.toLowerCase() === needle);
    // Sem casamento exato, o parcial só vale quando é ÚNICO: com "Clientes SP"
    // e "Clientes RJ" na org, pedir "grupo Clientes" escolhia o primeiro em
    // silêncio e a campanha ia para a sala errada (achado menor do review).
    const partial = monitored.filter((g) => g.subject.toLowerCase().includes(needle));
    if (!exact && partial.length > 1) {
      return {
        error: `"${raw}" casa com mais de um grupo (${partial
          .map((g) => g.subject)
          .join(", ")}) — use o nome exato`,
      };
    }
    const match = exact ?? partial[0];
    if (!match) {
      return {
        error: `Grupo "${raw}" não encontrado entre os monitorados (${
          monitored.map((g) => g.subject).join(", ") || "nenhum"
        })`,
      };
    }
    ids.push(match._id);
  }
  return { ids };
}

async function resolveMemberFilters(
  ctx: ReadCtx | MutationCtx,
  organizationId: Id<"organizations">,
  input: unknown,
  memberScope: MemberScope = SCOPE_ALL
): Promise<{ filters: Record<string, unknown> } | { error: string }> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const filters: Record<string, unknown> = {};
  if (raw.excludeAdmins === true) filters.excludeAdmins = true;
  if (raw.excludeExistingContacts === true) filters.excludeExistingContacts = true;
  if (typeof raw.excludeCampaignedWithinDays === "number") {
    filters.excludeCampaignedWithinDays = raw.excludeCampaignedWithinDays;
  }
  if (typeof raw.activeInGroupWithinDays === "number") {
    filters.activeInGroupWithinDays = raw.activeInGroupWithinDays;
  }
  if (Array.isArray(raw.excludeGroupNames) && raw.excludeGroupNames.length > 0) {
    const resolved = await resolveGroupNames(ctx, organizationId, raw.excludeGroupNames, memberScope);
    if ("error" in resolved) return resolved;
    filters.excludeGroupChatIds = resolved.ids;
  }
  // Seleção explícita de pessoas (chave = `lid ?? phone`, como a lista da
  // prévia devolve). Chave desconhecida é ignorada lá adiante; aqui só o teto
  // vira erro, e ele vira erro de TOOL (texto para a IA), não exceção.
  if (Array.isArray(raw.includeKeys) && raw.includeKeys.length > 0) {
    try {
      const keys = normalizeIncludeKeys(raw.includeKeys.map((k: unknown) => String(k)));
      if (keys) filters.includeKeys = keys;
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { filters };
}

async function previewCampaignAudienceTool(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  toolArgs: Record<string, unknown>,
  scope: { memberId: Id<"teamMembers">; now: number; memberScope: MemberScope }
): Promise<Record<string, unknown>> {
  const source = typeof toolArgs.source === "string" ? toolArgs.source : "segment";
  // Carteira por responsável: mesma recusa do `previewAudienceHandler` (que devolveria contagem 0
  // sem o motivo, e o modelo diria "público vazio").
  if (!scope.memberScope.all && source !== "groups" && source !== "group_members") {
    return { error: "Com a Carteira por responsável ligada, o público por segmento é montado por um administrador ou gerente." };
  }
  if (source === "groups" || source === "group_members") {
    const groups = await resolveGroupNames(ctx, organizationId, toolArgs.groupNames, scope.memberScope);
    if ("error" in groups) return groups;
    const memberFilters = await resolveMemberFilters(ctx, organizationId, toolArgs.memberFilters, scope.memberScope);
    if ("error" in memberFilters) return memberFilters;
    const preview = (await previewAudienceHandler(ctx, {
      organizationId,
      filters: {},
      now: scope.now,
      source: source as "groups" | "group_members",
      groupChatIds: groups.ids,
      ...(source === "group_members" ? { memberFilters: memberFilters.filters as any } : {}),
      actorMemberId: scope.memberId,
    })) as Record<string, any>;
    return {
      count: preview.count,
      excluded: preview.excluded,
      truncated: preview.truncated,
      funnel: preview.funnel ?? null,
      perGroup: preview.perGroup ?? [],
      estimatedDays: preview.estimatedDays ?? 0,
      ...(preview.reach !== undefined ? { reach: preview.reach } : {}),
      // A amostra de membros JÁ vem mascarada do builder (são terceiros).
      sample: preview.sample ?? [],
    };
  }
  const resolved = await resolveAudienceFilters(ctx, organizationId, toolArgs, scope.now);
  if ("error" in resolved) return resolved;
  const preview = (await previewAudienceHandler(ctx, {
    organizationId,
    filters: resolved.filters as any,
    now: scope.now,
    actorMemberId: scope.memberId,
  })) as Record<string, any>;
  return {
    count: preview.count,
    excluded: preview.excluded,
    truncated: preview.truncated,
    sample: (preview.sample ?? []).map((c: any) => ({
      name: c.displayName ?? null,
      phone: maskPhone(String(c.phone ?? "")),
    })),
  };
}

export const internalRunCopilotWriteTool = internalMutation({
  args: {
    name: v.string(),
    argsJson: v.string(),
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    threadId: v.optional(v.id("copilotThreads")),
    // F3 (Telegram): conversa em foco injetada pelo runner; o modelo nunca a vê.
    focusConversationId: v.optional(v.id("conversations")),
    // D22: escritas do modo automático auditam `via:"telegram_auto"`.
    via: v.optional(v.literal("telegram_auto")),
    // D22: run do turno automático — chave dos passos do Desfazer.
    agentRunId: v.optional(v.id("agentRuns")),
    // Regra do ordinal: `completeTask(2)` é o #2 da lista mostrada neste turno.
    turnStartedAt: v.optional(v.number()),
    // Telegram (0.77.2): modo efetivo da assistente do membro; ausente no painel web.
    assistantMode: v.optional(v.union(v.literal("suggest"), v.literal("auto"))),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const spec = toolSpecByName(args.name);
    if (!spec || !COPILOT_WRITE_TOOLS.some((t) => t.name === args.name)) {
      return { error: `Tool de escrita desconhecida: ${args.name}` };
    }
    // As de configuração têm recusa própria (`copilotConfigTools.ts`).
    if (args.via === "telegram_auto" && !AUTO_WRITE_TOOLS.has(args.name) && !isConfigCopilotWriteTool(args.name)) {
      return { error: "Esta ação não existe no modo automático: precisa de um pedido da pessoa." };
    }
    const member = await assertAgentCan(
      ctx,
      args.memberId,
      spec.permission.category,
      spec.permission.level
    );
    if (member.organizationId !== args.organizationId) {
      throw new Error("Membro não pertence a esta organização");
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(args.argsJson || "{}");
    } catch {
      return { error: "Argumentos inválidos (JSON malformado)" };
    }

    // Carteira por responsável: escopo do membro, carregado uma vez (checado na proposta e de novo
    // na confirmação, em `lib/copilotPendingActions.ts`).
    const memberScope = await loadMemberScope(ctx, member);
    const raw = await runWriteTool(ctx, args.name, parsed, {
      organizationId: args.organizationId,
      member,
      memberScope,
      threadId: args.threadId,
      focusConversationId: await scopedFocus(ctx, memberScope, args.focusConversationId),
      via: args.via,
      agentRunId: args.agentRunId,
      turnStartedAt: args.turnStartedAt,
      assistantMode: args.assistantMode,
    });
    if ("error" in raw) return raw;
    const result = projectToolResult(spec, raw);
    if (typeof result.pendingActionId !== "string") return result;
    // Toda proposta passa por aqui: a validade entra num ponto só, para o modelo poder avisar a pessoa.
    const pending = await ctx.db.get(result.pendingActionId as Id<"pendingActions">);
    const org = await ctx.db.get(args.organizationId);
    if (!pending) return result;
    return { ...result, validade: validityLabel(pending.expiresAt, Date.now(), safeTimezone(org?.settings.timezone)) };
  },
});

/**
 * Pode haver data no texto? Folgado de propósito: na dúvida, `true`, e a conferência decide. Toda data que
 * `datedTextCheck.ts` reconhece tem algarismo ou uma destas palavras; reconhecimento novo lá exige rever esta lista
 * (paridade em `copilotWrite.test.ts`).
 */
const DATE_HINT = new RegExp(
  "\\d|hoje|ontem|amanha|domingo|segunda|terca|quarta|quinta|sexta|sabado|" +
    "janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro"
);
export const mayMentionDate = (text: string): boolean =>
  DATE_HINT.test(text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase());

const DUPLICATE_TASK_WINDOW_MS = 10 * 60 * 1000;
const LINKED_TASKS_COUNT_CAP = 200;

type WriteToolCtx = {
  organizationId: Id<"organizations">;
  member: Doc<"teamMembers">;
  memberScope: MemberScope;
  threadId?: Id<"copilotThreads">;
  focusConversationId?: Id<"conversations">;
  via?: "telegram_auto";
  agentRunId?: Id<"agentRuns">;
  turnStartedAt?: number;
  assistantMode?: "suggest" | "auto";
};

async function runWriteTool(
  ctx: MutationCtx,
  name: string,
  toolArgs: Record<string, unknown>,
  scope: WriteToolCtx
): Promise<Record<string, unknown>> {
  const now = Date.now();
  const { organizationId, member, memberScope } = scope;

  // Texto lido em outros dias: confere as datas antes de gravar (`lib/copilotDateReview.ts`).
  const reviewDates = async (tool: DateReviewingTool, text: string): Promise<DateReview> => {
    // Sem data não há o que conferir: poupa a leitura da organização e dos Atendentes (o idioma da conferência).
    if (!mayMentionDate(text)) return { bounce: null, section: "", warnings: [] };
    const org = await ctx.db.get(organizationId);
    return await reviewDatedText(ctx, {
      tool,
      text,
      timezone: org?.settings.timezone ?? "",
      locale: await orgDateCheckLocale(ctx, organizationId),
      now,
      threadId: scope.threadId,
      turnStartedAt: scope.turnStartedAt,
    });
  };

  // Helper: audit com a marca "via copiloto" (ator humano, instrumento IA).
  const audit = async (entry: {
    entityType: string;
    entityId: string;
    action: "create" | "update" | "delete" | "move" | "assign";
    changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
    metadata?: Record<string, unknown>;
    description: string;
    severity: "low" | "medium" | "high";
  }) => {
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      actorId: member._id,
      actorType: "human",
      changes: entry.changes,
      metadata: { ...(entry.metadata ?? {}), via: "copilot" },
      description: `${entry.description} (via Copiloto)`,
      severity: entry.severity,
      createdAt: now,
    });
  };

  const getCampaignInOrgForCopilot = async (idRaw: unknown): Promise<Doc<"campaigns"> | null> => {
    if (typeof idRaw !== "string") return null;
    const campaign = await ctx.db.get(idRaw as Id<"campaigns">).catch(() => null);
    if (!campaign || campaign.organizationId !== organizationId) return null;
    // Carteira por responsável: campanha de outro número responde como inexistente.
    if (!ownsChannel(memberScope, campaign.channelConfigId)) return null;
    return campaign;
  };

  // Resolve um lead validando a org (id vem do modelo — camada 1 de novo aqui).
  const getLeadInOrg = async (leadIdRaw: unknown): Promise<Doc<"leads"> | null> => {
    if (typeof leadIdRaw !== "string") return null;
    const lead = await ctx.db.get(leadIdRaw as Id<"leads">).catch(() => null);
    if (!lead || lead.organizationId !== organizationId) return null;
    // Carteira por responsável: lead de outra carteira responde como inexistente.
    if (!(await canSeeLeadDoc(ctx, memberScope, lead))) return null;
    return lead;
  };

  // Escrita direta não tem cartão: o aviso de data volta no resultado, para o modelo contar à pessoa.
  const dateNotice = (warnings: string[]) =>
    warnings.length
      ? { avisosDeData: warnings, message: "Gravado. Diga à pessoa, em uma frase, o aviso de data que veio em avisosDeData." }
      : {};

  // Vale para toda ferramenta, antes de qualquer outra regra: o turno automático não alcança outro cliente.
  const outside = await leadOutsideAutoEvent(ctx, scope, toolArgs.leadId);
  if (outside) return outside;

  // Mudar muitos leads é um cartão só (`lib/copilotLeadBatch.ts`): a 6ª escrita direta do pedido não grava.
  const tooMany = await directLeadWriteLimit(ctx, scope, name);
  if (tooMany) return tooMany;

  // "Próprio × de outros": a mesma regra de `leads.updateLead`/`moveLeadToStage` (assertCanEditRecord),
  // sem lançar — a recusa volta ao modelo como texto e o turno continua.
  const leadEditDenied = (lead: Doc<"leads">): string | null => {
    const verdict = recordEditVerdict({
      member,
      permissions: memberPermissions(member),
      category: "leads",
      isOwn: isLeadOfMember(lead, member._id),
    });
    if (verdict.ok) return null;
    return verdict.reason === "others" ? OTHERS_RECORD_DENIED : RECORD_EDIT_DENIED;
  };

  switch (name) {
    case "createLead": {
      const title = typeof toolArgs.title === "string" ? toolArgs.title.trim() : "";
      if (!title) return { error: "title é obrigatório" };

      const boards = (
        await ctx.db
          .query("boards")
          .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
          .collect()
      ).filter((b) => b.archivedAt === undefined);
      const boardName = typeof toolArgs.boardName === "string" ? toolArgs.boardName : undefined;
      const board = boardName
        ? boards.find((b) => b.name.toLowerCase() === boardName.toLowerCase())
        : boards.find((b) => b.isDefault) ?? boards[0];
      if (!board) return { error: boardName ? `Board "${boardName}" não existe` : "Nenhum board configurado" };

      const stages = await ctx.db
        .query("stages")
        .withIndex("by_board_and_order", (q) => q.eq("boardId", board._id))
        .collect();
      const stageName = typeof toolArgs.stageName === "string" ? toolArgs.stageName : undefined;
      const stage = stageName
        ? stages.find((s) => s.name.toLowerCase() === stageName.toLowerCase())
        : stages[0];
      if (!stage) return { error: stageName ? `Estágio "${stageName}" não existe` : "Board sem estágios" };

      let contactId: Id<"contacts"> | undefined;
      if (typeof toolArgs.contactId === "string") {
        const contact = await ctx.db.get(toolArgs.contactId as Id<"contacts">).catch(() => null);
        if (!contact || contact.organizationId !== organizationId) {
          return { error: "Contato não encontrado" };
        }
        // Carteira por responsável: contato fora da carteira = o mesmo "não encontrado" (como `leads.createLead`).
        if (!(await canSeeContactId(ctx, memberScope, contact._id))) return { error: "Contato não encontrado" };
        contactId = contact._id;
      }

      // Carteira por responsável (mesma regra de `leads.createLead`): o lead do restrito nasce no
      // primeiro número dele (sem dono, a IA segue atendendo); sem número, atribuído a ele.
      const ownChannel = leadChannelForNewLead(memberScope);
      const scopedOwner = !memberScope.all && !ownChannel.channelConfigId ? { assignedTo: member._id } : {};
      const org = await ctx.db.get(organizationId);
      const value = typeof toolArgs.value === "number" ? toolArgs.value : 0;
      const currency = org?.settings.currency ?? "BRL";
      const initial = await initialAssignmentFields(ctx, { organizationId, assignedTo: scopedOwner.assignedTo, stage, now });
      const leadId = await ctx.db.insert("leads", {
        organizationId,
        title,
        contactId,
        ...ownChannel,
        ...scopedOwner,
        ...initial,
        boardId: board._id,
        stageId: stage._id,
        value,
        currency,
        priority: (toolArgs.priority as Doc<"leads">["priority"]) ?? "medium",
        temperature: (toolArgs.temperature as Doc<"leads">["temperature"]) ?? "cold",
        tags: Array.isArray(toolArgs.tags)
          ? (toolArgs.tags.filter((t) => typeof t === "string") as string[])
          : [],
        customFields: {},
        conversationStatus: "new",
        ...leadCreationStagePatch(stage, now),
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await bumpLeadCreated(ctx, { organizationId, at: now });
      await recordInitialAssignment(ctx, {
        organizationId, leadId, lead: { ...ownChannel, ...scopedOwner, value, currency }, initial, actorMemberId: member._id, via: "create", stage, now,
      });
      await audit({
        entityType: "lead",
        entityId: leadId,
        action: "create",
        metadata: { title },
        description: `Criou o lead '${title}'`,
        severity: "medium",
      });
      await ctx.db.insert("activities", {
        organizationId,
        leadId,
        type: "created",
        actorId: member._id,
        actorType: "human",
        content: `Lead "${title}" criado via Copiloto`,
        metadata: { via: "copilot" },
        createdAt: now,
      });
      await scheduleWebhookEvent(ctx, {
        organizationId,
        event: "lead.created",
        payload: { leadId, title, boardId: board._id, stageId: stage._id },
      });
      return { status: "criado", leadId, title };
    }

    case "updateLead": {
      const lead = await getLeadInOrg(toolArgs.leadId);
      if (!lead) return { error: "Lead não encontrado" };
      const denied = leadEditDenied(lead);
      if (denied) return { error: denied };

      const changes: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      if (typeof toolArgs.title === "string" && toolArgs.title !== lead.title) {
        changes.title = toolArgs.title;
        before.title = lead.title;
      }
      if (typeof toolArgs.value === "number" && toolArgs.value !== lead.value) {
        changes.value = toolArgs.value;
        before.value = lead.value;
      }
      if (typeof toolArgs.priority === "string" && toolArgs.priority !== lead.priority) {
        changes.priority = toolArgs.priority;
        before.priority = lead.priority;
      }
      if (typeof toolArgs.temperature === "string" && toolArgs.temperature !== lead.temperature) {
        changes.temperature = toolArgs.temperature;
        before.temperature = lead.temperature;
      }
      if (Array.isArray(toolArgs.tags)) {
        changes.tags = toolArgs.tags.filter((t) => typeof t === "string");
        before.tags = lead.tags;
      }
      if (Object.keys(changes).length === 0) return { status: "sem_mudancas", leadId: lead._id };

      await ctx.db.patch(lead._id, { ...changes, lastActivityAt: now, updatedAt: now });
      await audit({
        entityType: "lead",
        entityId: lead._id,
        action: "update",
        changes: { before, after: changes },
        metadata: { title: lead.title },
        description: `Atualizou o lead '${lead.title}'`,
        severity: "low",
      });
      await scheduleWebhookEvent(ctx, {
        organizationId,
        event: "lead.updated",
        payload: { leadId: lead._id, changes },
      });
      return { status: "atualizado", leadId: lead._id };
    }

    case "moveLead": {
      const lead = await getLeadInOrg(toolArgs.leadId);
      if (!lead) return { error: "Lead não encontrado" };
      const denied = leadEditDenied(lead);
      if (denied) return { error: denied };
      const stageName = typeof toolArgs.stageName === "string" ? toolArgs.stageName : "";
      const stages = await ctx.db
        .query("stages")
        .withIndex("by_board_and_order", (q) => q.eq("boardId", lead.boardId))
        .collect();
      const target = stages.find((s) => s.name.toLowerCase() === stageName.toLowerCase().trim());
      if (!target) return { error: `Estágio "${stageName}" não existe no funil deste lead` };
      if (target._id === lead.stageId) {
        return { status: "ja_estava", leadId: lead._id, stageName: target.name };
      }

      const { reason, key: lossReasonKey }: ReturnType<typeof readModelLossReason> = target.isClosedLost
        ? readModelLossReason(toolArgs)
        : { reason: sanitizeCloseReason(toolArgs.reason) };
      if (target.isClosedLost && !reason && !lossReasonKey) {
        return {
          error: `Para mover para "${target.name}" (estágio de perda) informe reason — o motivo curto da perda. Pergunte ao usuário se ele não disse.`,
        };
      }
      const oldStage = stages.find((s) => s._id === lead.stageId);
      // Porta única (T03): ator humano (o copiloto age COMO o usuário), marca via:"copilot".
      await moveLeadToStageCore(ctx, {
        lead,
        newStage: target,
        newStageId: target._id,
        actor: { type: "human", memberId: member._id },
        closedReason: reason || undefined,
        lossReasonKey,
        metadata: { via: scope.via ?? "copilot" },
        auditDescription: `Moveu o lead '${lead.title}' de '${oldStage?.name}' para '${target.name}' (via Copiloto)`,
        activityContent: `Movido de "${oldStage?.name ?? "?"}" para "${target.name}" via Copiloto`,
        now,
      });
      // D22: no modo automático do Telegram, guarda o passo para o Desfazer.
      await recordAutoStep(ctx, scope, "move_stage", lead._id, { stageId: lead.stageId }, { stageId: target._id });
      return { status: "movido", leadId: lead._id, stageName: target.name };
    }

    case "moveLeadsBatch":
      return await proposeLeadBatch(ctx, toolArgs, {
        organizationId,
        member,
        memberScope,
        threadId: scope.threadId,
        pendingActionTtlMs: PENDING_ACTION_TTL_MS,
        now,
      });

    case "assignLead": {
      const lead = await getLeadInOrg(toolArgs.leadId);
      if (!lead) return { error: "Lead não encontrado" };
      const memberName = typeof toolArgs.memberName === "string" ? toolArgs.memberName.trim() : "";
      const members = await ctx.db
        .query("teamMembers")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .collect();
      const target = members.find(
        (m) => m.status === "active" && m.name.toLowerCase().includes(memberName.toLowerCase())
      );
      if (!target) return { error: `Membro "${memberName}" não encontrado` };
      // Carteira por responsável (como `leads.assignLead`): o restrito só atribui a si mesmo.
      if (!memberScope.all && target._id !== member._id) {
        return { error: "Na carteira por responsável você só pode atribuir leads a você mesmo" };
      }
      if (lead.assignedTo === target._id) {
        return { status: "ja_atribuido", leadId: lead._id, memberName: target.name };
      }

      await assignLeadCore(ctx, {
        lead,
        toMemberId: target._id,
        actor: member,
        via: "copilot",
        notify: "copilot",
        audit: { description: `Atribuiu o lead '${lead.title}' a ${target.name} (via Copiloto)`, metadata: { via: "copilot" } },
        activity: { content: `Atribuído a ${target.name} via Copiloto`, metadata: { via: "copilot" } },
        now,
      });
      return { status: "atribuido", leadId: lead._id, memberName: target.name };
    }

    case "createContact": {
      const firstName = typeof toolArgs.firstName === "string" ? toolArgs.firstName : undefined;
      const email = typeof toolArgs.email === "string" ? toolArgs.email : undefined;
      const phone = typeof toolArgs.phone === "string" ? toolArgs.phone : undefined;
      if (!firstName && !email && !phone) {
        return { error: "Informe ao menos nome, e-mail ou telefone" };
      }
      const fields = {
        firstName,
        lastName: typeof toolArgs.lastName === "string" ? toolArgs.lastName : undefined,
        email,
        phone,
        company: typeof toolArgs.company === "string" ? toolArgs.company : undefined,
      };
      const contactId = await insertContact(ctx, {
        organizationId,
        ...fields,
        // Carteira por responsável (como `contacts.createContact`): o restrito é o criador, e o contato fica na carteira dele.
        ...(memberScope.all ? {} : { createdByMemberId: member._id }),
        tags: [],
        searchText: buildSearchText(fields) || undefined,
        createdAt: now,
        updatedAt: now,
      }, "copilot");
      await audit({
        entityType: "contact",
        entityId: contactId,
        action: "create",
        metadata: { name: `${firstName ?? ""}`.trim(), email },
        description: `Criou o contato '${firstName ?? email ?? phone}'`,
        severity: "low",
      });
      return { status: "criado", contactId };
    }

    case "createTask": {
      const title = typeof toolArgs.title === "string" ? toolArgs.title.trim() : "";
      if (!title) return { error: "title é obrigatório" };
      let leadId: Id<"leads"> | undefined;
      if (toolArgs.leadId !== undefined) {
        const lead = await getLeadInOrg(toolArgs.leadId);
        if (!lead) return { error: "Lead não encontrado" };
        leadId = lead._id;
      } else if (scope.focusConversationId) {
        // Telegram (hotfix 0.77.1): a task created about the conversation in focus belongs to its
        // lead — the server-injected focus, never the model; same org checked.
        const focused = await ctx.db.get(scope.focusConversationId);
        if (focused && focused.organizationId === organizationId && focused.leadId) {
          const lead = await getLeadInOrg(focused.leadId);
          if (lead) leadId = lead._id;
        }
      }
      const dueInHours =
        typeof toolArgs.dueInHours === "number" && toolArgs.dueInHours > 0
          ? Math.min(toolArgs.dueInHours, 24 * 90)
          : undefined;
      const type = toolArgs.reminder === true ? "reminder" : "task";
      if (type === "reminder" && !dueInHours) {
        return {
          status: "revisar",
          message: "Nada foi criado: lembrete precisa de dueInHours (em quantas horas; 0.25 = 15 minutos).",
        };
      }
      const taskTitle = title.slice(0, 160);
      const description =
        typeof toolArgs.description === "string" ? toolArgs.description.trim().slice(0, TASK_DESCRIPTION_MAX) : "";
      // Repetição do modelo (ou "muda o lembrete" virando outra tarefa): mesmo título e lead, aberta há pouco.
      if (toolArgs.allowDuplicate !== true) {
        const same = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
        const recent = await ctx.db
          .query("tasks")
          .withIndex("by_organization_and_assigned_and_status", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", member._id).eq("status", "pending")
          )
          .order("desc")
          .take(50);
        const twin = recent.find(
          (t) => t.createdAt > now - DUPLICATE_TASK_WINDOW_MS && t.leadId === leadId && same(t.title) === same(taskTitle)
        );
        if (twin) {
          return {
            status: "ja_existe",
            taskId: twin._id,
            message:
              "Já existe uma tarefa aberta sua com este título, criada há poucos minutos. Para mudar prazo, lembrete ou título use updateTask (número em listMyOpenTasks). Só crie outra se a pessoa pediu duas: chame de novo com allowDuplicate: true.",
          };
        }
      }
      const review = await reviewDates("createTask", [taskTitle, description].filter(Boolean).join("\n"));
      if (review.bounce) return review.bounce;
      const dueDate = dueInHours ? now + Math.round(dueInHours * 60 * 60 * 1000) : undefined;
      const taskId = await createTaskCore(
        ctx,
        member,
        {
          organizationId,
          title: taskTitle,
          description: description || undefined,
          type,
          priority: (toolArgs.priority as Doc<"tasks">["priority"]) ?? "medium",
          dueDate,
          leadId,
          assignedTo: member._id,
          assigneeIds: [member._id],
        },
        now,
        { extraMetadata: { via: scope.via ?? "copilot" }, activityContent: `Tarefa criada via Copiloto: ${title}` }
      );
      // D22: no modo automático do Telegram, guarda o passo para o Desfazer.
      const noted = review.warnings.length ? { dateWarnings: review.warnings } : {};
      await recordAutoStep(ctx, scope, "create_task", taskId, noted, { status: "pending" });
      const org = dueDate ? await ctx.db.get(organizationId) : null;
      return {
        status: "criada",
        taskId,
        type,
        ...(dueDate ? { dueDate: dueLabel(dueDate, now, safeTimezone(org?.settings.timezone)) } : {}),
        ...dateNotice(review.warnings),
      };
    }

    case "createBoard": {
      const boardName = typeof toolArgs.name === "string" ? toolArgs.name.trim() : "";
      const stagesArg = Array.isArray(toolArgs.stages) ? toolArgs.stages : [];
      if (!boardName || stagesArg.length === 0) {
        return { error: "name e stages são obrigatórios" };
      }
      if (stagesArg.length > 12) return { error: "Máximo de 12 estágios por board" };

      const boards = await ctx.db
        .query("boards")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .collect();
      if (boards.some((b) => b.name.toLowerCase() === boardName.toLowerCase())) {
        return { error: `Board "${boardName}" já existe` };
      }

      const boardId = await ctx.db.insert("boards", {
        organizationId,
        name: boardName,
        color: "#6366F1",
        isDefault: boards.length === 0,
        order: boards.length,
        createdAt: now,
        updatedAt: now,
      });
      const palette = ["#EF4444", "#F59E0B", "#8B5CF6", "#06B6D4", "#10B981", "#6B7280"];
      let order = 0;
      for (const rawStage of stagesArg) {
        const s = rawStage as { name?: unknown; isClosedWon?: unknown; isClosedLost?: unknown };
        const stageName = typeof s.name === "string" ? s.name.trim() : "";
        if (!stageName) continue;
        await ctx.db.insert("stages", {
          organizationId,
          boardId,
          name: stageName,
          color: palette[order % palette.length],
          order,
          isClosedWon: s.isClosedWon === true,
          isClosedLost: s.isClosedLost === true,
          createdAt: now,
          updatedAt: now,
        });
        order++;
      }
      await audit({
        entityType: "board",
        entityId: boardId,
        action: "create",
        metadata: { name: boardName, stageCount: order },
        description: `Criou o board '${boardName}' com ${order} estágios`,
        severity: "medium",
      });
      return { status: "criado", boardId, stageCount: order };
    }

    case "createFieldDefinition": {
      const fieldName = typeof toolArgs.name === "string" ? toolArgs.name.trim() : "";
      const key = typeof toolArgs.key === "string" ? toolArgs.key.trim() : "";
      const fieldType = typeof toolArgs.fieldType === "string" ? toolArgs.fieldType : "";
      const entityType = toolArgs.entityType === "contact" ? "contact" : "lead";
      if (!fieldName || !key || !fieldType) {
        return { error: "name, key e fieldType são obrigatórios" };
      }
      const existing = await ctx.db
        .query("fieldDefinitions")
        .withIndex("by_organization_and_key", (q) =>
          q.eq("organizationId", organizationId).eq("key", key)
        )
        .first();
      if (existing) return { error: `Campo com a chave "${key}" já existe` };

      const count = (
        await ctx.db
          .query("fieldDefinitions")
          .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
          .collect()
      ).length;
      const fieldDefinitionId = await ctx.db.insert("fieldDefinitions", {
        organizationId,
        name: fieldName,
        key,
        type: fieldType as Doc<"fieldDefinitions">["type"],
        entityType,
        options: Array.isArray(toolArgs.options)
          ? (toolArgs.options.filter((o) => typeof o === "string") as string[])
          : undefined,
        isRequired: false,
        order: count,
        createdAt: now,
      });
      await audit({
        entityType: "fieldDefinition",
        entityId: fieldDefinitionId,
        action: "create",
        metadata: { name: fieldName, key, entityType },
        description: `Criou o campo personalizado '${fieldName}'`,
        severity: "low",
      });
      return { status: "criado", fieldDefinitionId };
    }

    case "createQuickReply": {
      const shortcut = typeof toolArgs.shortcut === "string"
        ? toolArgs.shortcut.trim().replace(/^\//, "")
        : "";
      const content = typeof toolArgs.content === "string" ? toolArgs.content.trim() : "";
      if (!shortcut || !content) return { error: "shortcut e content são obrigatórios" };
      const existing = await ctx.db
        .query("quickReplies")
        .withIndex("by_organization_and_shortcut", (q) =>
          q.eq("organizationId", organizationId).eq("shortcut", shortcut)
        )
        .first();
      if (existing) return { error: `Resposta rápida "/${shortcut}" já existe` };
      const review = await reviewDates("createQuickReply", content);
      if (review.bounce) return review.bounce;
      const quickReplyId = await ctx.db.insert("quickReplies", {
        organizationId,
        shortcut,
        content,
        createdBy: member._id,
        createdAt: now,
        updatedAt: now,
      });
      return { status: "criada", quickReplyId, ...dateNotice(review.warnings) };
    }

    case "createCampaignDraft": {
      const name = typeof toolArgs.name === "string" ? toolArgs.name.trim() : "";
      if (!name) return { error: "name é obrigatório" };
      const variants = Array.isArray(toolArgs.variants)
        ? toolArgs.variants.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        : [];
      if (variants.length === 0) return { error: "Informe ao menos uma variante de texto" };
      const audienceIn = (toolArgs.audience ?? {}) as Record<string, unknown>;
      const kind =
        audienceIn.kind === "segment" ||
        audienceIn.kind === "groups" ||
        audienceIn.kind === "group_members"
          ? (audienceIn.kind as "segment" | "groups" | "group_members")
          : "manual";

      // Canal: pelo nome, ou o único WhatsApp ativo da org.
      // Carteira por responsável: o restrito só monta rascunho num número dele e nunca por segmento
      // (amostra de leads de toda a org; mesma recusa do `previewAudienceHandler`).
      if (!memberScope.all && kind === "segment") {
        return { error: "Com a Carteira por responsável ligada, campanha por segmento só pode ser criada por administradores e gerentes." };
      }
      const channels = (
        await ctx.db
          .query("channelConfigs")
          .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
          .collect()
      ).filter((c) => c.channel === "whatsapp" && c.status === "active" && ownsChannel(memberScope, c._id));
      const channelName = typeof toolArgs.channelName === "string" ? toolArgs.channelName.trim() : "";
      const channel = channelName
        ? channels.find((c) => c.displayName.toLowerCase() === channelName.toLowerCase())
        : channels.length === 1
          ? channels[0]
          : undefined;
      if (!channel) {
        return {
          error:
            channels.length === 0
              ? "Nenhum canal WhatsApp ativo — conecte um em Configurações → Canais"
              : `Informe channelName (canais ativos: ${channels.map((c) => c.displayName).join(", ")})`,
        };
      }

      let filters: Record<string, unknown> | undefined;
      let groupChatIds: Id<"groupChats">[] | undefined;
      let memberFilters: Record<string, unknown> | undefined;
      if (kind === "segment") {
        const resolved = await resolveAudienceFilters(ctx, organizationId, audienceIn, now);
        if ("error" in resolved) return resolved;
        filters = resolved.filters;
      } else if (kind === "groups" || kind === "group_members") {
        const resolved = await resolveGroupNames(ctx, organizationId, audienceIn.groupNames, memberScope);
        if ("error" in resolved) return resolved;
        if (!memberScope.all) {
          for (const id of resolved.ids) {
            const g = await ctx.db.get(id);
            if (!g || !ownsChannel(memberScope, g.channelConfigId)) return { error: "Grupo não encontrado" };
          }
        }
        groupChatIds = resolved.ids;
        if (kind === "group_members") {
          const mf = await resolveMemberFilters(ctx, organizationId, audienceIn.memberFilters, memberScope);
          if ("error" in mf) return mf;
          memberFilters = mf.filters;
        }
      }
      let targetBoardId: Id<"boards"> | undefined;
      let targetStageId: Id<"stages"> | undefined;
      if (typeof toolArgs.targetBoardName === "string" && toolArgs.targetBoardName.trim()) {
        const resolved = await resolveAudienceFilters(
          ctx,
          organizationId,
          {
            boardName: toolArgs.targetBoardName,
            ...(typeof toolArgs.targetStageName === "string" ? { stageNames: [toolArgs.targetStageName] } : {}),
          },
          now
        );
        if ("error" in resolved) return resolved;
        targetBoardId = resolved.filters.boardId as Id<"boards">;
        targetStageId = (resolved.filters.stageIds as Id<"stages">[] | undefined)?.[0];
      }

      const review = await reviewDates("createCampaignDraft", variants.join("\n\n"));
      // `next` porque a saída passa pela lista de campos da ferramenta (`resultFields` em `agentTools.ts`).
      if (review.bounce) return { status: review.bounce.status, next: review.bounce.instruction };

      const campaignId = await createCampaignHandler(ctx, {
        organizationId,
        name,
        description: typeof toolArgs.description === "string" ? toolArgs.description : undefined,
        channelConfigId: channel._id,
        content: {
          kind: "text",
          variants: variants.map((text) => ({ text })),
          contentType: "text",
        },
        audience: {
          source: kind,
          ...(filters ? { filters: filters as any } : {}),
          ...(groupChatIds ? { groupChatIds } : {}),
          ...(memberFilters && Object.keys(memberFilters).length > 0
            ? { memberFilters: memberFilters as any }
            : {}),
          ...(targetBoardId ? { targetBoardId } : {}),
          ...(targetStageId ? { targetStageId } : {}),
        },
        actorMemberId: member._id,
        via: "copilot",
      });

      let recipientsAdded = 0;
      let invalid: Array<{ phone: string; reason: string }> = [];
      if (kind === "manual" && Array.isArray(audienceIn.phones) && audienceIn.phones.length > 0) {
        const phones = audienceIn.phones.filter((p): p is string => typeof p === "string").slice(0, 500);
        const added = await addManualRecipientsHandler(ctx, {
          campaignId,
          entries: phones.map((phone) => ({ phone })),
          actorMemberId: member._id,
        });
        recipientsAdded = added.added;
        invalid = added.invalid;
      }
      const provider = configProvider(channel);
      return {
        status: "rascunho_criado",
        campaignId,
        name,
        recipientsAdded,
        invalid,
        url: CAMPAIGN_URL(campaignId),
        next: `Rascunho salvo no canal "${channel.displayName}" (${provider}). O lançamento é feito por um humano na tela de Campanhas, onde ficam os aceites obrigatórios${provider === "bridge" ? " (inclusive o risco de banimento do bridge)" : ""}${kind === "group_members" ? " e o aceite de mandar mensagem privada a quem não iniciou conversa" : ""}.${review.warnings.length ? ` Diga à pessoa, em uma frase, o aviso de data: ${review.warnings.join(" ")}` : ""}`,
      };
    }

    case "pauseCampaign": {
      const campaign = await getCampaignInOrgForCopilot(toolArgs.campaignId);
      if (!campaign) return { error: "Campanha não encontrada" };
      await pauseCampaignHandler(ctx, {
        campaignId: campaign._id,
        reason: typeof toolArgs.reason === "string" ? toolArgs.reason : "Pausada via Copiloto",
        actorMemberId: member._id,
        via: "copilot",
      });
      return { status: "pausada", campaignId: campaign._id };
    }

    case "resumeCampaign": {
      const campaign = await getCampaignInOrgForCopilot(toolArgs.campaignId);
      if (!campaign) return { error: "Campanha não encontrada" };
      await resumeCampaignHandler(ctx, { campaignId: campaign._id, actorMemberId: member._id, via: "copilot" });
      return { status: "retomada", campaignId: campaign._id };
    }

    case "launchCampaign": {
      // DECISÃO: lançar exige aceites (consentimento LGPD + risco do bridge)
      // que o fluxo de pendingActions não transporta — e a UI de confirmação
      // não pergunta nada além de "confirmar". Então o copiloto NÃO lança nem
      // cria pendingAction: devolve a instrução para o humano lançar na tela.
      const campaign = await getCampaignInOrgForCopilot(toolArgs.campaignId);
      if (!campaign) return { error: "Campanha não encontrada" };
      return {
        status: "requer_lancamento_humano",
        campaignId: campaign._id,
        url: CAMPAIGN_URL(campaign._id),
        instruction:
          campaign.status === "draft"
            ? `Abra a campanha «${campaign.name}» em Campanhas, revise público, mensagem e limites, marque os aceites (consentimento/base legal${campaign.provider === "bridge" ? " e risco do bridge — e, se o número for recém-conectado, o risco de número novo" : ""}) e clique em Lançar. O copiloto não pode lançar campanhas.`
            : `A campanha «${campaign.name}» está em "${campaign.status}" — só rascunhos podem ser lançados.`,
      };
    }

    case "cancelCampaign": {
      // TWO-PHASE: grava a proposta; o cancelamento real é confirmPendingAction.
      const campaign = await getCampaignInOrgForCopilot(toolArgs.campaignId);
      if (!campaign) return { error: "Campanha não encontrada" };
      if (!["running", "paused", "scheduled"].includes(campaign.status)) {
        return { error: `A campanha está em "${campaign.status}" e não pode ser cancelada` };
      }
      const preview = `Cancelar a campanha «${oneLine(campaign.name) || "sem nome"}»\n${campaign.stats.pending === 1 ? "1 destinatário pendente deixa" : `${campaign.stats.pending} destinatários pendentes deixam`} de receber a mensagem.\nNão pode ser desfeito.`;
      const pendingActionId = await createPendingAction(ctx, {
        organizationId,
        requestedBy: member._id,
        threadId: scope.threadId,
        tool: "cancelCampaign",
        args: { campaignId: campaign._id },
        preview,
        expiresAt: now + PENDING_ACTION_TTL_MS,
        createdAt: now,
      });
      return { status: "confirmacao_necessaria", pendingActionId, preview };
    }

    case "deleteLead": {
      // TWO-PHASE: nunca executa aqui. Grava a proposta com TTL; a exclusão
      // real é confirmPendingAction, disparada por clique humano.
      const lead = await getLeadInOrg(toolArgs.leadId);
      if (!lead) return { error: "Lead não encontrado" };
      // As tarefas sobrevivem à exclusão (`lib/leadCascade.ts`), de quem quer que sejam: o cartão avisa.
      const linked = await ctx.db
        .query("tasks")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .take(LINKED_TASKS_COUNT_CAP);
      const openTasks = linked.filter((t) => t.status === "pending" || t.status === "in_progress").length;
      const more = linked.length === LINKED_TASKS_COUNT_CAP ? "+" : "";
      const tasksNote =
        openTasks === 0
          ? ""
          : openTasks === 1 && !more
            ? " — 1 tarefa aberta ligada a ele continua existindo, sem o vínculo com o lead"
            : ` — ${openTasks}${more} tarefas abertas ligadas a ele continuam existindo, sem o vínculo com o lead`;
      const preview = `Excluir permanentemente o lead "${oneLine(lead.title) || "sem nome"}" (esta ação não pode ser desfeita)${tasksNote}`;
      const pendingActionId = await createPendingAction(ctx, {
        organizationId,
        requestedBy: member._id,
        threadId: scope.threadId,
        tool: "deleteLead",
        args: { leadId: lead._id },
        preview,
        expiresAt: now + PENDING_ACTION_TTL_MS,
        createdAt: now,
      });
      return { status: "confirmacao_necessaria", pendingActionId, preview };
    }

    case "withdrawProposal": {
      if (scope.via === "telegram_auto") return { error: "Retirar proposta só na conversa com a pessoa" };
      const { result, withdrawn } = await withdrawOwnProposals(ctx, {
        organizationId,
        member,
        threadId: scope.threadId,
        now,
        args: toolArgs,
      });
      for (const p of withdrawn) {
        await audit({
          entityType: "pendingAction",
          entityId: p._id,
          action: "update",
          changes: { before: { status: "pending" }, after: { status: "canceled" } },
          metadata: { tool: p.tool },
          description: `Retirou uma proposta: ${proposalLabel(p.tool)}`,
          severity: "low",
        });
      }
      return result;
    }

    default:
      // Grupos de WhatsApp (F4) — executores em `lib/groupCopilotTools.ts`.
      if (isGroupWriteTool(name)) {
        // Ainda sem carteira nos executores de grupo: o restrito recebe a recusa.
        if (!memberScope.all) return { error: SCOPE_ADMIN_ONLY_TOOL };
        return await runGroupWriteTool(ctx, name, toolArgs, {
          organizationId,
          member,
          threadId: scope.threadId,
          turnStartedAt: scope.turnStartedAt,
          pendingActionTtlMs: PENDING_ACTION_TTL_MS,
        });
      }
      // Atendimento (F3/D18) — executores em `lib/copilotAttendantTools.ts`.
      if (isAttendantCopilotWriteTool(name)) {
        return await runAttendantCopilotWriteTool(ctx, name, toolArgs, {
          organizationId,
          member,
          memberScope,
          threadId: scope.threadId,
          focusConversationId: scope.focusConversationId,
          pendingActionTtlMs: PENDING_ACTION_TTL_MS,
          via: scope.via ?? "copilot",
          agentRunId: scope.agentRunId,
          turnStartedAt: scope.turnStartedAt,
          assistantMode: scope.assistantMode,
        });
      }
      // Configuração do Atendente IA (fv2-16) — `lib/copilotConfigTools.ts`.
      if (isConfigCopilotWriteTool(name)) {
        return await runConfigCopilotWriteTool(ctx, name, toolArgs, {
          organizationId,
          member,
          threadId: scope.threadId,
          pendingActionTtlMs: PENDING_ACTION_TTL_MS,
          via: scope.via,
          turnStartedAt: scope.turnStartedAt,
        });
      }
      // Agenda v2 (E1) — SEMPRE em duas fases (`lib/schedCopilotOps.ts`): só monta a prévia e grava `pendingActions`.
      if (isSchedCopilotWriteTool(name)) {
        if (schedBlockedByScope(memberScope, member)) return { error: SCOPE_ADMIN_ONLY_TOOL };
        return await runSchedCopilotWriteTool(ctx, name, toolArgs, {
          organizationId,
          member,
          threadId: scope.threadId,
          pendingActionTtlMs: PENDING_ACTION_TTL_MS,
        });
      }
      return { error: `Tool não implementada: ${name}` };
  }
}

// ── Ações pendentes (confirmação destrutiva two-phase) ──

const MAX_LISTED_PENDING_ACTIONS = 50;

/** Espelha `PendingActionOutcome` (`lib/copilotPendingActions.ts`). */
const confirmOutcomeValidator = v.union(
  v.object({ ok: v.literal(true), message: v.string() }),
  v.object({ ok: v.literal(false), expired: v.literal(true), message: v.string() })
);

export const listPendingActions = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      _id: v.id("pendingActions"),
      tool: v.string(),
      preview: v.string(),
      expiresAt: v.number(),
      createdAt: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    // Só quem pediu vê e confirma. A leitura NÃO confere a validade (query não
    // usa `Date.now()`): a vencida sai daqui porque `internalExpirePendingAction`,
    // agendada na criação, grava `expired`.
    const newestFirst = await ctx.db
      .query("pendingActions")
      .withIndex("by_organization_and_status_and_requestedBy", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "pending").eq("requestedBy", member._id)
      )
      .order("desc")
      .take(MAX_LISTED_PENDING_ACTIONS);
    return newestFirst.reverse().map((p) => ({
      _id: p._id,
      tool: p.tool,
      preview: p.preview,
      expiresAt: p.expiresAt,
      createdAt: p.createdAt,
    }));
  },
});

export const confirmPendingAction = mutation({
  args: {
    pendingActionId: v.id("pendingActions"),
    // O painel que trata `ok: false` manda `true`. Ausente = painel aberto antes do deploy, que ignora o
    // retorno e diria "Ação executada": para ele a vencida ainda é erro (o job e a op gravam `expired`).
    acceptsExpired: v.optional(v.boolean()),
  },
  // Vencida = resultado (`ok: false`), não erro: lançar desfaria a gravação de `expired`.
  // As demais recusas são `ConvexError` em PT-BR (um `Error` comum chega como "Server Error" em produção).
  returns: confirmOutcomeValidator,
  handler: async (ctx, args) => {
    const pending = await ctx.db.get(args.pendingActionId);
    if (!pending) throw new ConvexError("Ação não encontrada");
    const member = await requireAuth(ctx, pending.organizationId);
    const outcome = await confirmPendingActionCore(ctx, { pending, member, now: Date.now() });
    if (!outcome.ok && args.acceptsExpired !== true) throw new ConvexError(PENDING_EXPIRED_MESSAGE);
    return outcome;
  },
});

export const cancelPendingAction = mutation({
  args: { pendingActionId: v.id("pendingActions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const pending = await ctx.db.get(args.pendingActionId);
    if (!pending) return null;
    const member = await requireAuth(ctx, pending.organizationId);
    return await cancelPendingActionCore(ctx, { pending, member });
  },
});

/** Vencimento agendado por `createPendingAction` para `expiresAt`. */
export const internalExpirePendingAction = internalMutation({
  args: { id: v.id("pendingActions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const pending = await ctx.db.get(args.id);
    if (!pending || pending.status !== "pending") return null;
    if (pending.expiresAt > Date.now()) {
      // Validade estendida depois da criação: vence na hora nova, nunca antes.
      await ctx.scheduler.runAt(pending.expiresAt, internal.copilot.internalExpirePendingAction, { id: args.id });
      return null;
    }
    await ctx.db.patch(args.id, { status: "expired", resolvedAt: pending.expiresAt });
    return null;
  },
});

const STALE_PAGE_SIZE = 200;

/**
 * Op: baixa o estoque de propostas vencidas que ficaram `pending` (as criadas antes
 * do vencimento agendado, ou depois de um restore, que não traz os agendamentos).
 * `dryRun` padrão TRUE. Percorre a tabela em páginas: repita com `continueCursor` até
 * `isDone`. Saída só com contagens por organização.
 *
 *   npx convex run copilot:internalExpireStalePendingActions '{}'
 *   npx convex run copilot:internalExpireStalePendingActions '{"dryRun":false}'
 */
export const internalExpireStalePendingActions = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    /** Vencidas nesta página (no dry run, as que seriam). */
    expired: v.number(),
    byOrganization: v.array(v.object({ organizationId: v.id("organizations"), expired: v.number() })),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const now = Date.now();
    const numItems = Math.max(1, Math.min(STALE_PAGE_SIZE, Math.floor(args.pageSize ?? STALE_PAGE_SIZE)));
    const page = await ctx.db.query("pendingActions").paginate({ cursor: args.cursor ?? null, numItems });
    const byOrg = new Map<Id<"organizations">, number>();
    let expired = 0;
    for (const p of page.page) {
      if (p.status !== "pending" || p.expiresAt > now) continue;
      if (!dryRun) await ctx.db.patch(p._id, { status: "expired", resolvedAt: p.expiresAt });
      expired++;
      byOrg.set(p.organizationId, (byOrg.get(p.organizationId) ?? 0) + 1);
    }
    return {
      dryRun,
      scanned: page.page.length,
      expired,
      byOrganization: [...byOrg].map(([organizationId, count]) => ({ organizationId, expired: count })),
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
    };
  },
});

// Confirmação/cancelamento SEM sessão (F3, Copiloto no Telegram): o chamador
// (lib/telegramActions.ts) já reautorizou o membro pelo vínculo; aqui vale o
// mesmo núcleo — só quem pediu, TTL e permissão re-checados agora.
export const internalConfirmPendingAction = internalMutation({
  args: { pendingActionId: v.id("pendingActions"), memberId: v.id("teamMembers") },
  returns: confirmOutcomeValidator,
  handler: async (ctx, args) => {
    const pending = await ctx.db.get(args.pendingActionId);
    if (!pending) throw new ConvexError("Ação não encontrada");
    const member = await ctx.db.get(args.memberId);
    if (
      !member ||
      member.organizationId !== pending.organizationId ||
      member.type !== "human" ||
      isMembershipRevoked(member)
    ) {
      throw new ConvexError("Membro inválido para esta ação");
    }
    return await confirmPendingActionCore(ctx, {
      pending,
      member,
      now: Date.now(),
      via: "telegram",
    });
  },
});

export const internalCancelPendingAction = internalMutation({
  args: { pendingActionId: v.id("pendingActions"), memberId: v.id("teamMembers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const pending = await ctx.db.get(args.pendingActionId);
    if (!pending) return null;
    const member = await ctx.db.get(args.memberId);
    if (!member || member.organizationId !== pending.organizationId || isMembershipRevoked(member)) {
      throw new ConvexError("Membro inválido para esta ação");
    }
    await cancelPendingActionCore(ctx, { pending, member });
    return null;
  },
});
