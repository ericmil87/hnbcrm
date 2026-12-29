/**
 * Tools de GRUPO do copiloto (F4, §9.4) — executores.
 *
 * Moram aqui, e não em `copilot.ts`, por dois motivos: manter o arquivo do
 * copiloto (que outros agentes tocam) com uma superfície mínima, e poder
 * importar os helpers puros das publicações (`lib/groupPost*`) sem arrastar
 * `convex/groupPosts.ts` para dentro de `copilot.ts` — o que fecharia um ciclo
 * de módulos.
 *
 * Regras que valem para TODAS as funções deste arquivo:
 *  - o RBAC já foi aplicado pelo executor do copiloto (`assertAgentCan` com a
 *    permissão declarada no spec da tool). Aqui só re-validamos a ORG de cada
 *    id que veio do modelo;
 *  - nenhum retorno carrega o doc de `channelConfigs`: o token do gateway mora
 *    lá, e o copiloto fala com um LLM externo. O que sai é montado campo a
 *    campo;
 *  - telefone de membro sai MASCARADO. O modelo não precisa do número inteiro
 *    para responder "quem está no grupo", e a lista de membros é dado de
 *    terceiros (LGPD).
 */
import { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { Doc, Id } from "../_generated/dataModel";
import { describeSchedule, validateGroupPostSchedule } from "./groupPostSchedule";
import { MAX_POST_TARGETS, validateGroupPostContent } from "./groupPostCore";
import { computeNextRun, pausePostCore, scheduleGroupPostTick, scheduleOf, wakeAtFor, addPostTimeline, postWebhook } from "./groupPostOps";
import { createLeadFromGroupMemberCore } from "./groupMemberLead";
import { assertAgentCan } from "./agentSecurity";
import { applyOutboundMessageSideEffects } from "./outboundSideEffects";
import { assertGroupConversationSendable } from "./groupGuard";
import { activeMemberCountOf, participantsOf } from "./groupParticipantsStore";
import { withMessageSearch } from "./messageSearch";
import { orgDateCheckLocale, reviewDatedText } from "./copilotDateReview";
import { createPendingAction } from "./pendingActionCreate";
import { messageCard, oneLine } from "./pendingPreview";
import { groupReachLimit, readersLabel } from "./copilotReach";
import { dateTimeLabel } from "./copilotProposalState";
import { safeTimezone } from "./promptDateTime";

const GROUP_LIST_CAP = 50;
const MEMBERS_IN_TOOL = 50;
/** Um resumo com menos de 1 h não paga outra inferência. */
const SUMMARY_FRESH_MS = 60 * 60 * 1000;
const GROUP_POST_LIST_CAP = 50;
/** Acima disso o cabeçalho do cartão de ativação traz só o total, e a lista vai para o corpo. */
const GROUPS_IN_HEADER = 5;
/** Avisos de data no cabeçalho do cartão de ativação; o resto vira uma contagem. */
const DATE_WARNINGS_IN_CARD = 5;

function maskPhone(phone: string | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length <= 4) return `••${digits}`;
  return `••••${digits.slice(-4)}`;
}

/** Só o que o modelo precisa saber sobre a sala — nunca o doc do canal. */
function groupRow(group: Doc<"groupChats">) {
  return {
    groupChatId: group._id as string,
    subject: group.subject,
    membros: activeMemberCountOf(group),
    acompanhado: group.monitored === true,
    somosAdmin: group.weAreAdmin === true,
    ia: group.ai?.mode ?? "off",
    radar: group.ai?.opportunityRadar === true,
    ultimaMensagemEm: group.lastMessageAt ?? null,
    saiuDoGrupo: group.leftAt !== undefined || group.removedAt !== undefined,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Leitura (roda em query — nada de Date.now())
// ─────────────────────────────────────────────────────────────────────────────

export function isGroupReadTool(name: string): boolean {
  return ["listGroups", "getGroupDetail", "listGroupPosts", "getGroupPostHistory"].includes(name);
}

export async function runGroupReadTool(
  ctx: QueryCtx,
  name: string,
  toolArgs: Record<string, unknown>,
  organizationId: Id<"organizations">
): Promise<Record<string, unknown>> {
  switch (name) {
    case "listGroups": {
      const all = await ctx.db
        .query("groupChats")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .take(200);
      const query = typeof toolArgs.query === "string" ? toolArgs.query.toLowerCase() : null;
      const rows = all
        .filter((g) => g.removedAt === undefined)
        .filter((g) => (toolArgs.onlyMonitored === true ? g.monitored === true : true))
        .filter((g) => (query ? g.subject.toLowerCase().includes(query) : true))
        .sort((a, b) => (b.lastMessageAt ?? b.updatedAt) - (a.lastMessageAt ?? a.updatedAt));
      return {
        groups: rows.slice(0, GROUP_LIST_CAP).map(groupRow),
        total: rows.length,
      };
    }

    case "getGroupDetail": {
      const group = await resolveGroup(ctx, toolArgs.groupChatId, organizationId);
      if (!group) return { error: "Grupo não encontrado" };
      const active = await participantsOf(ctx, group, { includeLeft: false });
      return {
        group: {
          ...groupRow(group),
          topico: group.topic ?? null,
          somenteAdminsPostam: group.isAnnounce === true,
          mensagensTemporarias: group.isEphemeral === true,
          instrucoesDaEquipe: group.ai?.extraInstructions ?? null,
          resumo: group.summary ? { at: group.summary.at, texto: group.summary.text } : null,
        },
        members: active.slice(0, MEMBERS_IN_TOOL).map((p) => ({
          chave: p.lid ?? p.phone ?? "",
          nome: p.name ?? null,
          telefone: maskPhone(p.phone),
          admin: p.isAdmin === true || p.isSuperAdmin === true,
          jaEhContato: p.contactId !== undefined,
        })),
        membersTotal: active.length,
      };
    }

    case "listGroupPosts": {
      const status = typeof toolArgs.status === "string" ? toolArgs.status : null;
      const rows = (
        await ctx.db
          .query("groupPosts")
          .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
          .take(GROUP_POST_LIST_CAP)
      ).filter((p) => (status ? p.status === status : true));
      const posts = [];
      for (const post of rows) {
        posts.push({
          groupPostId: post._id as string,
          nome: post.name,
          status: post.status,
          agenda: describeSchedule(scheduleOf(post)),
          conteudo: post.content.kind,
          grupos: post.targets.length,
          proximoDisparo: post.nextRunAt ?? null,
          enviados: post.stats?.sent ?? 0,
          aguardandoAprovacao: post.pending?.status === "pendingApproval",
        });
      }
      return { posts, total: posts.length };
    }

    case "getGroupPostHistory": {
      const post = await resolvePost(ctx, toolArgs.groupPostId, organizationId);
      if (!post) return { error: "Publicação não encontrada" };
      const limit = Math.max(1, Math.min(50, Number(toolArgs.limit) || 20));
      const subjects = new Map<string, string>();
      for (const t of post.targets) {
        const g = await ctx.db.get(t.groupChatId);
        subjects.set(t.groupChatId, g?.subject ?? "grupo removido");
      }
      return {
        post: { groupPostId: post._id as string, nome: post.name, status: post.status },
        history: (post.timeline ?? [])
          .filter((e) => e.kind === "sent" || e.kind === "skipped" || e.kind === "failed")
          .slice(-limit)
          .reverse()
          .map((e) => ({
            at: e.at,
            tipo: e.kind,
            detalhe: e.detail ?? null,
            grupos: (e.sends ?? []).map((s) => subjects.get(s.groupChatId) ?? "grupo removido"),
          })),
      };
    }

    default:
      return { error: `Tool de grupo não implementada: ${name}` };
  }
}

async function resolveGroup(
  ctx: QueryCtx | MutationCtx,
  raw: unknown,
  organizationId: Id<"organizations">
): Promise<Doc<"groupChats"> | null> {
  if (typeof raw !== "string") return null;
  const group = await ctx.db.get(raw as Id<"groupChats">).catch(() => null);
  if (!group || group.organizationId !== organizationId) return null;
  return group;
}

async function resolvePost(
  ctx: QueryCtx | MutationCtx,
  raw: unknown,
  organizationId: Id<"organizations">
): Promise<Doc<"groupPosts"> | null> {
  if (typeof raw !== "string") return null;
  const post = await ctx.db.get(raw as Id<"groupPosts">).catch(() => null);
  if (!post || post.organizationId !== organizationId) return null;
  return post;
}

// ─────────────────────────────────────────────────────────────────────────────
// Escrita
// ─────────────────────────────────────────────────────────────────────────────

export function isGroupWriteTool(name: string): boolean {
  return [
    "getGroupSummary",
    "createGroupPostDraft",
    "pauseGroupPost",
    "activateGroupPost",
    "sendGroupMessage",
    "createLeadFromGroupMember",
  ].includes(name);
}

export async function runGroupWriteTool(
  ctx: MutationCtx,
  name: string,
  toolArgs: Record<string, unknown>,
  scope: {
    organizationId: Id<"organizations">;
    member: Doc<"teamMembers">;
    threadId?: Id<"copilotThreads">;
    turnStartedAt?: number;
    pendingActionTtlMs: number;
  }
): Promise<Record<string, unknown>> {
  const { organizationId, member } = scope;
  const now = Date.now();

  switch (name) {
    case "getGroupSummary": {
      const group = await resolveGroup(ctx, toolArgs.groupChatId, organizationId);
      if (!group) return { error: "Grupo não encontrado" };
      const org = await ctx.db.get(organizationId);
      if (org?.settings.aiConfig?.groupAgentEnabled !== true) {
        return { error: "A IA em grupos está desativada nesta organização" };
      }
      const hours = Number(toolArgs.hours) === 168 ? 168 : 24;
      const fresh =
        group.summary &&
        group.summary.at > now - SUMMARY_FRESH_MS &&
        (group.summary.hours ?? 24) === hours;
      if (fresh) {
        return {
          status: "resumo_pronto",
          summary: group.summary!.text,
          at: group.summary!.at,
          hours,
          ageMinutes: Math.round((now - group.summary!.at) / 60_000),
        };
      }
      if (!group.monitored || !group.conversationId) {
        return { error: "O grupo não está sendo acompanhado — não há mensagens para resumir" };
      }
      // Gerar é uma chamada de LLM: sai da transação, agendada.
      await ctx.scheduler.runAfter(0, internal.groupAgent.internalGenerateSummary, {
        groupChatId: group._id,
        hours,
      });
      return {
        status: "gerando",
        hours,
        ...(group.summary
          ? {
              summary: group.summary.text,
              at: group.summary.at,
              ageMinutes: Math.round((now - group.summary.at) / 60_000),
            }
          : {}),
      };
    }

    case "createGroupPostDraft": {
      const name_ = typeof toolArgs.name === "string" ? toolArgs.name.trim() : "";
      if (!name_) return { error: "name é obrigatório" };
      const ids = Array.isArray(toolArgs.groupChatIds) ? toolArgs.groupChatIds : [];
      const messages = Array.isArray(toolArgs.messages)
        ? toolArgs.messages.filter((m): m is string => typeof m === "string" && m.trim().length > 0)
        : [];
      if (messages.length === 0) return { error: "Informe pelo menos uma mensagem" };

      const groups: Doc<"groupChats">[] = [];
      for (const raw of Array.from(new Set(ids))) {
        const group = await resolveGroup(ctx, raw, organizationId);
        if (!group) return { error: "Grupo não encontrado nesta organização" };
        if (!group.monitored || !group.conversationId) {
          return { error: `Acompanhe o grupo «${group.subject}» antes de programar publicações` };
        }
        if (group.leftAt !== undefined || group.removedAt !== undefined) {
          return { error: `O número não faz mais parte do grupo «${group.subject}»` };
        }
        groups.push(group);
      }
      if (groups.length === 0) return { error: "Escolha pelo menos um grupo" };
      if (groups.length > MAX_POST_TARGETS) {
        return { error: `Uma publicação aceita no máximo ${MAX_POST_TARGETS} grupos` };
      }
      const channelConfigId = groups[0].channelConfigId;
      if (groups.some((g) => g.channelConfigId !== channelConfigId)) {
        return { error: "Todos os grupos de uma publicação devem ser do mesmo número" };
      }
      const config = await ctx.db.get(channelConfigId);
      if (config?.bridgeGroupsEnabled !== true) {
        return { error: "Ative os grupos neste número antes de programar publicações" };
      }

      const org = await ctx.db.get(organizationId);
      const schedule = validateGroupPostSchedule({
        timezone:
          typeof toolArgs.timezone === "string" && toolArgs.timezone
            ? toolArgs.timezone
            : (org?.settings.timezone ?? "America/Sao_Paulo"),
        times: Array.isArray(toolArgs.times)
          ? toolArgs.times.filter((t): t is string => typeof t === "string")
          : [],
        // `days` vazio = todos os dias. O validador exige a lista explícita, e
        // pedir os sete dias em linguagem natural ("todo dia às 12h") é o caso
        // mais comum de todos.
        days:
          Array.isArray(toolArgs.days) && toolArgs.days.length > 0
            ? toolArgs.days.filter((d): d is number => typeof d === "number")
            : [1, 2, 3, 4, 5, 6, 7],
      });
      if (!schedule.ok) return { error: schedule.error };

      const content = {
        kind: "library" as const,
        library: {
          items: messages.map((text) => ({ text: text.slice(0, 4000), contentType: "text" as const })),
          order: toolArgs.order === "random" ? ("random" as const) : ("sequential" as const),
        },
      };
      const contentCheck = validateGroupPostContent(content);
      if (!contentCheck.ok) return { error: contentCheck.error };

      // Texto lido em outros dias: confere as datas antes de gravar (`lib/copilotDateReview.ts`).
      const review = await reviewDatedText(ctx, {
        tool: "createGroupPostDraft",
        text: content.library.items.map((item) => item.text).join("\n\n"),
        timezone: schedule.value.timezone,
        locale: await orgDateCheckLocale(ctx, organizationId),
        now,
        threadId: scope.threadId,
        turnStartedAt: scope.turnStartedAt,
      });
      // `next` porque a saída passa pela lista de campos da ferramenta (`resultFields` em `agentTools.ts`).
      if (review.bounce) return { status: review.bounce.status, next: review.bounce.instruction };

      const postId = await ctx.db.insert("groupPosts", {
        organizationId,
        name: name_,
        status: "draft",
        channelConfigId,
        targets: groups.map((g) => ({ groupChatId: g._id })),
        schedule: schedule.value,
        content,
        stats: { sent: 0, skipped: 0, failed: 0 },
        timeline: [{ at: now, kind: "created", actorId: member._id, detail: name_ }],
        createdBy: member._id,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("auditLogs", {
        organizationId,
        entityType: "groupPost",
        entityId: postId,
        action: "create",
        actorId: member._id,
        actorType: "human",
        metadata: { name: name_, groups: groups.length, via: "copilot" },
        description: `Publicação programada '${name_}' criada (via Copiloto)`,
        severity: "low",
        createdAt: now,
      });
      return {
        status: "rascunho_criado",
        groupPostId: postId,
        name: name_,
        schedule: describeSchedule(schedule.value),
        groups: groups.length,
        next: [
          "O rascunho não dispara nada. Peça a ativação (ela exige confirmação humana) ou ative em /app/grupos.",
          ...(review.warnings.length
            ? [`Diga à pessoa, em uma frase, o aviso de data: ${review.warnings.join(" ")}`]
            : []),
        ].join(" "),
      };
    }

    case "pauseGroupPost": {
      const post = await resolvePost(ctx, toolArgs.groupPostId, organizationId);
      if (!post) return { error: "Publicação não encontrada" };
      if (post.status !== "active") {
        return { error: `A publicação está em "${post.status}" e não pode ser pausada` };
      }
      await pausePostCore(ctx, post, {
        now,
        reason: typeof toolArgs.reason === "string" && toolArgs.reason.trim()
          ? toolArgs.reason.trim()
          : "Pausada via Copiloto",
        actorId: member._id,
        automatic: false,
      });
      return { status: "pausada", groupPostId: post._id };
    }

    case "activateGroupPost": {
      // TWO-PHASE: a partir da ativação o CRM escreve SOZINHO num grupo de
      // gente real, todo dia. Isso não sai de um pedido em linguagem natural.
      const post = await resolvePost(ctx, toolArgs.groupPostId, organizationId);
      if (!post) return { error: "Publicação não encontrada" };
      if (post.status === "active") return { error: "A publicação já está ativa" };
      if (post.status === "ended") return { error: "Publicação encerrada — duplique para reativar" };
      const limit = await groupReachLimit(ctx, scope, "activateGroupPost");
      if (limit) return limit;
      const card = await activationCard(ctx, post, now);
      const pendingActionId = await createPendingAction(ctx, {
        organizationId,
        requestedBy: member._id,
        threadId: scope.threadId,
        tool: "activateGroupPost",
        args: { groupPostId: post._id, postUpdatedAt: post.updatedAt },
        preview: card.preview,
        expiresAt: now + scope.pendingActionTtlMs,
        createdAt: now,
      });
      return { status: "confirmacao_necessaria", pendingActionId, preview: card.summary };
    }

    case "sendGroupMessage": {
      // TWO-PHASE: publicar num grupo alcança dezenas de pessoas de fora da
      // empresa de uma vez, e não tem undo.
      const group = await resolveGroup(ctx, toolArgs.groupChatId, organizationId);
      if (!group) return { error: "Grupo não encontrado" };
      if (!group.monitored || !group.conversationId) {
        return { error: "Acompanhe o grupo antes de publicar nele" };
      }
      const text = typeof toolArgs.text === "string" ? toolArgs.text.trim() : "";
      if (!text) return { error: "text é obrigatório" };
      if (text.length > 4000) return { error: "Mensagem longa demais (máx. 4000 caracteres)" };
      const limit = await groupReachLimit(ctx, scope, "sendGroupMessage");
      if (limit) return limit;
      const card = messageCard(
        [`Publicar no grupo «${oneLine(group.subject) || "sem nome"}»: ${readersLabel(activeMemberCountOf(group))}`],
        text
      );
      const pendingActionId = await createPendingAction(ctx, {
        organizationId,
        requestedBy: member._id,
        threadId: scope.threadId,
        tool: "sendGroupMessage",
        args: { groupChatId: group._id, text },
        preview: card.preview,
        expiresAt: now + scope.pendingActionTtlMs,
        createdAt: now,
      });
      return { status: "confirmacao_necessaria", pendingActionId, preview: card.summary };
    }

    case "createLeadFromGroupMember": {
      const group = await resolveGroup(ctx, toolArgs.groupChatId, organizationId);
      if (!group) return { error: "Grupo não encontrado" };
      const key = typeof toolArgs.participantKey === "string" ? toolArgs.participantKey : "";
      if (!key) return { error: "participantKey é obrigatório" };
      // A spec da tool declara UMA permissão (`leads:edit_own`) e é ela que o
      // executor do copiloto checa — mas o núcleo cria um CONTATO
      // (`findOrCreateContactByPhone`). A mutation equivalente da tela exige as
      // DUAS (`groupChats.createLeadFromMember`), e um membro com o override
      // explícito `contacts: "view"` + `leads: "edit_own"` conseguia criar
      // contato pelo copiloto (review de segurança nº 2). Espelhamos a tela.
      await assertAgentCan(ctx, member._id, "contacts", "edit");
      try {
        const result = await createLeadFromGroupMemberCore(ctx, {
          group,
          participantKey: key,
          actorId: member._id,
          actorType: "human",
          via: "Copiloto",
        });
        return {
          status: result.created ? "lead_criado" : "lead_existente",
          leadId: result.leadId,
          contactId: result.contactId,
          conversationId: result.conversationId,
          created: result.created,
        };
      } catch (e) {
        return { error: e instanceof Error ? e.message : "Falha ao criar o lead" };
      }
    }

    default:
      return { error: `Tool de grupo não implementada: ${name}` };
  }
}

/** Texto com variável (`{{grupo}}`) ou variação (`{a|b}`): o que sai no grupo não é o texto literal (`campaignRender.ts`). */
const TEMPLATE_RE = /\{\{[^{}]+\}\}|\{[^{}]*\|[^{}]*\}/;

function periodLine({ startAt, endAt, timezone }: Doc<"groupPosts">["schedule"]): string[] {
  const label = (at: number) => dateTimeLabel(at, safeTimezone(timezone));
  if (startAt !== undefined && endAt !== undefined) return [`De ${label(startAt)} até ${label(endAt)}.`];
  if (startAt !== undefined) return [`A partir de ${label(startAt)}.`];
  return endAt !== undefined ? [`Até ${label(endAt)}.`] : [];
}

/** Cartão da ativação: agenda, grupos com o alcance de cada um e o texto inteiro que será publicado. */
async function activationCard(ctx: MutationCtx, post: Doc<"groupPosts">, now: number) {
  const groups: string[] = [];
  for (const target of post.targets) {
    const group = await ctx.db.get(target.groupChatId);
    const members = group ? activeMemberCountOf(group) : 0;
    const people = members > 0 ? `${members} ${members === 1 ? "pessoa" : "pessoas"}` : "total de pessoas desconhecido";
    groups.push(`«${oneLine(group?.subject ?? "") || "sem nome"}» (${people})`);
  }
  const listInBody = groups.length > GROUPS_IN_HEADER;
  const header = [
    `Ativar a publicação «${oneLine(post.name) || "sem nome"}»: ${describeSchedule(scheduleOf(post))}`,
    ...periodLine(post.schedule),
    listInBody ? `Grupos: ${groups.length} (a lista está abaixo).` : `Grupos: ${groups.join(", ")}`,
    "A partir daí o CRM publica sozinho nesses horários.",
  ];
  // O resumo que o modelo lê conta só o texto publicado, sem a lista de grupos.
  const card = (literal: string, label: string) => {
    const plain = messageCard(header, literal);
    if (!listInBody) return plain;
    const list = groups.map((group, i) => `${i + 1}. ${group}`).join("\n");
    return { ...plain, preview: messageCard(header, `Grupos:\n${list}\n\n${label}:\n${literal}`).preview };
  };
  const { ai, library } = post.content;
  if (post.content.kind === "ai") {
    header.push(
      `A IA escreve cada texto a partir da instrução abaixo e ${ai?.requiresApproval ? "espera a aprovação da equipe" : "publica sem aprovação"}.`
    );
    return card(ai?.prompt ?? "", "Instrução para a IA");
  }
  const texts = (library?.items ?? []).map((item) =>
    [item.text, ...(item.attachmentFileIds?.length ? ["(com anexo)"] : [])].filter(Boolean).join("\n")
  );
  // Entre o rascunho e a ativação o tempo passa: confere de novo (sem turno, nunca devolve).
  const review = await reviewDatedText(ctx, {
    tool: "createGroupPostDraft",
    text: (library?.items ?? []).map((item) => item.text ?? "").join("\n\n"),
    timezone: post.schedule.timezone,
    locale: await orgDateCheckLocale(ctx, post.organizationId),
    now,
  });
  if (review.bounce === null) {
    const extra = review.warnings.length - DATE_WARNINGS_IN_CARD;
    header.push(...review.warnings.slice(0, DATE_WARNINGS_IN_CARD).map((warning) => `Atenção: ${warning}`));
    if (extra > 0) header.push(`Atenção: e mais ${extra} ${extra === 1 ? "aviso" : "avisos"} de data.`);
  }
  if (texts.some((text) => TEMPLATE_RE.test(text))) header.push("O texto abaixo é o modelo: cada grupo recebe uma versão.");
  if (texts.length === 1) return card(texts[0]!, "Texto publicado");
  header.push(
    `São ${texts.length} mensagens, uma por horário, ${library?.order === "random" ? "em ordem sorteada" : "na ordem abaixo"}.`
  );
  const next = library?.order === "sequential" ? (library.cursor ?? 0) % texts.length : 0;
  if (next > 0) header.push(`Continua da mensagem ${next + 1}.`);
  return card(texts.map((text, i) => `Mensagem ${i + 1} de ${texts.length}:\n${text}`).join("\n\n"), "Textos publicados");
}

// ─────────────────────────────────────────────────────────────────────────────
// Confirmação das ações two-phase
// ─────────────────────────────────────────────────────────────────────────────

export function isGroupPendingTool(tool: string): boolean {
  return tool === "sendGroupMessage" || tool === "activateGroupPost";
}

/**
 * Executa a ação proposta DEPOIS do clique humano. A permissão é re-checada
 * pelo chamador (`copilot.confirmPendingAction`) no momento da confirmação — o
 * papel do usuário pode ter mudado desde a proposta.
 */
export async function confirmGroupPendingAction(
  ctx: MutationCtx,
  pending: Doc<"pendingActions">,
  member: Doc<"teamMembers">
): Promise<void> {
  const now = Date.now();
  if (pending.tool === "sendGroupMessage") {
    const groupChatId = pending.args.groupChatId as Id<"groupChats">;
    const group = await ctx.db.get(groupChatId);
    if (!group || group.organizationId !== pending.organizationId) {
      throw new Error("Grupo não existe mais");
    }
    if (!group.monitored || !group.conversationId) {
      throw new Error("O grupo não está mais sendo acompanhado");
    }
    const conversation = await ctx.db.get(group.conversationId);
    if (!conversation) throw new Error("Conversa do grupo não encontrada");
    // Porta única de envio a grupo: entre a proposta e o clique o número pode ter saído da sala
    // ou alguém pode ter desligado os grupos no número.
    await assertGroupConversationSendable(ctx, conversation);
    const text = String(pending.args.text ?? "").trim();
    if (!text) throw new Error("Mensagem vazia");

    // leadContact: via-applyOutbound (none: sala de grupo)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: pending.organizationId,
      conversationId: conversation._id,
      direction: "outbound",
      senderId: member._id,
      senderType: member.type === "ai" ? "ai" : "human",
      content: text,
      contentType: "text",
      isInternal: false,
      metadata: { via: "copilot" },
      createdAt: now,
    }));
    await applyOutboundMessageSideEffects(ctx, {
      conversation,
      member,
      messageId,
      now,
      activityContent: `Mensagem publicada no grupo por ${member.name} (via Copiloto)`,
      contact: "none", // sala de grupo: sem lead
    });
    return;
  }

  if (pending.tool === "activateGroupPost") {
    const groupPostId = pending.args.groupPostId as Id<"groupPosts">;
    const post = await ctx.db.get(groupPostId);
    if (!post || post.organizationId !== pending.organizationId) {
      throw new Error("Publicação não existe mais");
    }
    if (post.status === "ended") throw new Error("Publicação encerrada");
    // O cartão mostrou grupos, horários e texto: só vale para o que foi mostrado.
    if (pending.args.postUpdatedAt !== undefined && pending.args.postUpdatedAt !== post.updatedAt) {
      throw new Error("A publicação mudou depois deste cartão. Peça de novo ao Copiloto para conferir o texto atual.");
    }
    // Re-valida os destinos: entre a proposta e o clique alguém pode ter
    // parado de acompanhar um grupo, ou o número pode ter saído dele.
    for (const target of post.targets) {
      const group = await ctx.db.get(target.groupChatId);
      if (!group || group.organizationId !== post.organizationId) {
        throw new Error("Um dos grupos da publicação não existe mais");
      }
      if (!group.monitored || !group.conversationId) {
        throw new Error(`O grupo «${group.subject}» não está mais sendo acompanhado`);
      }
      if (group.leftAt !== undefined || group.removedAt !== undefined) {
        throw new Error(`O número não faz mais parte do grupo «${group.subject}»`);
      }
    }
    const config = await ctx.db.get(post.channelConfigId);
    if (config?.bridgeGroupsEnabled !== true) {
      throw new Error("Os grupos estão desligados neste número");
    }
    const next = computeNextRun(post, now);
    if (next === null) throw new Error("A agenda não tem nenhum horário futuro — ajuste as datas");

    await ctx.db.patch(post._id, {
      status: "active",
      nextRunAt: next.at,
      nextSlotKey: next.slotKey,
      channelRetries: undefined,
      pausedReason: undefined,
      pausedBy: undefined,
      // Ativação confirmada exige `campaigns:full`: limpa o carimbo de "alterada depois de pausada".
      reactivationRequired: undefined,
      startedAt: post.startedAt ?? now,
      updatedAt: now,
    });
    const fresh = (await ctx.db.get(post._id))!;
    await scheduleGroupPostTick(ctx, fresh, wakeAtFor(fresh, next.at), now);
    await addPostTimeline(ctx, (await ctx.db.get(post._id))!, {
      at: now,
      kind: "activated",
      actorId: member._id,
      detail: describeSchedule(scheduleOf(fresh)),
    });
    await ctx.db.insert("auditLogs", {
      organizationId: post.organizationId,
      entityType: "groupPost",
      entityId: post._id,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { before: { status: post.status }, after: { status: "active" } },
      metadata: { name: post.name, groups: post.targets.length, via: "copilot" },
      // `high`: a partir daqui o CRM escreve sozinho num grupo de gente real.
      description: `Publicação programada '${post.name}' ativada (proposta via Copiloto, confirmada)`,
      severity: "high",
      createdAt: now,
    });
    await postWebhook(ctx, post.organizationId, "group.post.activated", {
      groupPostId: post._id,
      name: post.name,
      nextRunAt: next.at,
      groups: post.targets.length,
    });
    return;
  }

  throw new Error(`Ação de grupo desconhecida: ${pending.tool}`);
}
