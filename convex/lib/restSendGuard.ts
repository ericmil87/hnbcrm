/**
 * Guardas do envio pela REST (`POST /api/v1/conversations/send` e `POST /api/v1/groups/send`; frente J da rodada de
 * segurança). Rodam SÓ no wrapper REST (`conversations.internalSendMessageViaApi`), antes do núcleo
 * `internalSendMessageCore`: o app, o Telegram e o Copiloto seguem como estavam. Nota interna (`isInternal`) não passa
 * por nenhuma delas.
 *
 * "Avisar, não travar": o que é decisão do operador humano vira aviso + aceite (opt-out). O agente (`isAgentActor`)
 * não dá aceite e não escreve onde um humano ou o Atendente nativo já está:
 *   - opt-out do destinatário → 409 `optOut:true`, `code:"opt_out"` (qualquer ator); `optOutAck` só de pessoa (agente
 *     com o aceite → 403 `human_ack_required`, o `HUMAN_ACK_REQUIRED_ERROR` de sempre);
 *   - contato "não é cliente" (`isOffBusiness`) → 409 `non_customer` (agente);
 *   - conversa assumida por humano / repasse aceito (pausa indefinida + lead de um humano) → 409
 *     `human_owns_conversation` com `ownerMemberId` (agente);
 *   - Atendente IA nativo respondendo sozinho na conversa (modo `auto`) → 409 `native_ai_active` (agente);
 *   - WhatsApp oficial com a janela de 24 h fechada → 409 `window_closed` (qualquer ator; dica: template);
 *   - teto de envio do agente (por conversa e por chave) → 429 `send_cap` com `Retry-After`.
 *
 * O erro sai como `ConvexError` de TEXTO com `SEND_GUARD_PREFIX` + JSON do corpo (o mesmo padrão de prefixo do opt-out,
 * que atravessa mutation → httpAction sem depender da serialização de objeto); `parseSendGuardError` remonta o corpo.
 */
import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { HUMAN_ONLY_PREFIX, isAgentActor } from "./agentActor";
import { contactOfConversation, HUMAN_ACK_REQUIRED_ERROR, isOptedOutAnySpelling } from "./whatsappCheck";
import { normalizeCampaignPhone } from "./phone";
import { resolveDefaultCountry } from "./orgPhone";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { conversationAiMode, isAiPaused } from "./conversationAiMode";
import { getLeadRef } from "./leadRef";
import { resolveConversationChannelConfig } from "./channelResolve";
import { configProvider } from "../channelConfigs";

export const SEND_GUARD_PREFIX = "SEND_GUARD:";

// ── Teto de envio do AGENTE pela REST (P1-10). Valores de partida, fáceis de mudar. ──
// Por conversa: mensagens seguidas do agente (qualquer membro IA) sem resposta do cliente, contadas nas últimas 24 h.
// Mais apertado que o Atendente nativo (10/h, 20 por conversa, `attendant.ts`): o agente externo não tem as outras
// guardas do nativo (horário, suspeita de robô, cota).
export const AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION = 5;
export const AGENT_SEND_CONVERSATION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Quantas mensagens recentes a contagem por conversa lê (índice `by_conversation_and_created`, desc). */
export const AGENT_SEND_CONVERSATION_SCAN = 40;
// Por chave de API (janelas fixas): abaixo dos 300 req/min da chave e do teto local do MCP (60 escritas/min).
export const AGENT_SEND_MAX_PER_KEY_PER_MINUTE = 30;
export const AGENT_SEND_MAX_PER_KEY_PER_HOUR = 600;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** Janela de atendimento do WhatsApp oficial (Cloud API). */
const WHATSAPP_SERVICE_WINDOW_MS = 24 * HOUR_MS;

export type SendGuardCode =
  | "opt_out"
  | "non_customer"
  | "human_owns_conversation"
  | "native_ai_active"
  | "window_closed"
  | "send_cap";

export type SendGuardBody = {
  error: string;
  code: SendGuardCode;
  /** 409 (aviso/recusa) ou 429 (teto). */
  status: 409 | 429;
  retryAfterSeconds?: number;
  [extra: string]: unknown;
};

function sendGuardError(body: SendGuardBody): ConvexError<string> {
  return new ConvexError(`${SEND_GUARD_PREFIX}${JSON.stringify(body)}`);
}

/** Corpo estruturado de um erro de guarda (texto cru do erro que chegou ao http action), ou null. */
export function parseSendGuardError(raw: string): SendGuardBody | null {
  const at = raw.indexOf(SEND_GUARD_PREFIX);
  if (at === -1) return null;
  let rest = raw.slice(at + SEND_GUARD_PREFIX.length);
  // O texto pode chegar como JSON escapado dentro de outra string (erro serializado mais de uma vez).
  for (let i = 0; i < 3; i++) {
    const end = rest.lastIndexOf("}");
    if (end === -1) return null;
    const candidate = rest.slice(0, end + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && typeof parsed.code === "string") return parsed as SendGuardBody;
    } catch {
      /* tenta desescapar */
    }
    rest = rest.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return null;
}

/** O destinatário 1:1 da conversa está na lista de supressão (qualquer grafia do número)? */
export async function conversationRecipientOptedOut(
  ctx: QueryCtx | MutationCtx,
  conversation: Doc<"conversations">,
  contact?: Doc<"contacts"> | null
): Promise<boolean> {
  const c = contact === undefined ? await contactOfConversation(ctx, conversation) : contact;
  const toPhone = c?.whatsappNumber ?? c?.phone ?? null;
  if (!toPhone) return false;
  if (await isOptedOutAnySpelling(ctx, conversation.organizationId, toPhone)) return true;
  const org = await ctx.db.get(conversation.organizationId);
  const normalized = normalizeCampaignPhone(toPhone, resolveDefaultCountry(org?.settings));
  return normalized.ok && (await isOptedOutAnySpelling(ctx, conversation.organizationId, normalized.phone));
}

/** Instante em que a janela de 24 h do WhatsApp oficial fecha, ou `null` quando a conversa não tem janela (bridge, outro canal). */
async function whatsappOfficialWindow(
  ctx: MutationCtx,
  conversation: Doc<"conversations">
): Promise<{ applies: false } | { applies: true; closesAt: number | null }> {
  if (conversation.channel !== "whatsapp" || conversation.kind === "group") return { applies: false };
  const config = await resolveConversationChannelConfig(ctx, conversation);
  if (!config || config.channel !== "whatsapp" || configProvider(config) === "bridge") return { applies: false };
  return {
    applies: true,
    closesAt: conversation.lastInboundAt !== undefined ? conversation.lastInboundAt + WHATSAPP_SERVICE_WINDOW_MS : null,
  };
}

/**
 * Guardas de conversa do envio REST. Devolve `optOutAcked` (um humano confirmou o envio a número em opt-out: o
 * chamador audita com severidade alta). Lança o erro estruturado quando recusa.
 */
export async function assertRestSendAllowed(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    isInternal: boolean;
    optOutAck?: boolean;
    now: number;
  }
): Promise<{ optOutAcked: boolean }> {
  const { conversation, member, now } = args;
  if (args.isInternal) return { optOutAcked: false };
  const agent = isAgentActor(member);
  const direct = conversation.kind !== "group";
  const lead = direct ? await getLeadRef(ctx.db, conversation.leadId) : null;
  const contact = direct ? await contactOfConversation(ctx, conversation) : null;

  // 1. Opt-out (qualquer ator; igual ao /start e ao /send-template). O aceite é sempre de uma pessoa.
  let optOutAcked = false;
  if (direct && (await conversationRecipientOptedOut(ctx, conversation, contact))) {
    if (args.optOutAck !== true) {
      throw sendGuardError({
        status: 409,
        code: "opt_out",
        optOut: true,
        error: agent
          ? "Este número pediu para não receber mensagens. A mensagem NÃO foi enviada: só uma pessoa da equipe pode decidir enviar mesmo assim (a IA e chaves de API de membros de IA não podem dar esse aceite)."
          : "Este número pediu para não receber mensagens. Confirme que quer continuar mesmo assim (optOutAck: true).",
      });
    }
    // Mesmo texto do /start e do /send-template; a REST responde 403 `human_ack_required`.
    if (agent) {
      throw new ConvexError(
        `${HUMAN_ONLY_PREFIX} ${HUMAN_ACK_REQUIRED_ERROR}. Peça a uma pessoa da equipe para decidir e enviar pelo app.`
      );
    }
    optOutAcked = true;
  }

  if (agent && direct) {
    // 2. Contato marcado "não é cliente" (pessoal, equipe, fornecedor, parceiro, automático).
    const relation = effectiveRelation(contact, conversation);
    if (isOffBusiness(relation)) {
      throw sendGuardError({
        status: 409,
        code: "non_customer",
        relation: relation ?? null,
        error:
          "Este contato está marcado como \"não é cliente\" (pessoal, equipe, fornecedor, parceiro ou automático): agentes de IA não escrevem para ele. Se for engano, peça a uma pessoa da equipe para mudar o tipo do contato no app.",
      });
    }

    // 3. Conversa assumida por humano (ou repasse aceito): pausa indefinida da IA e o lead está com uma pessoa.
    if (isAiPaused(conversation.aiPausedUntil) && lead?.assignedTo && lead.assignedTo !== member._id) {
      const owner = await ctx.db.get(lead.assignedTo);
      if (owner && owner.organizationId === conversation.organizationId && !isAgentActor(owner)) {
        throw sendGuardError({
          status: 409,
          code: "human_owns_conversation",
          ownerMemberId: owner._id,
          error: `${owner.name} assumiu esta conversa. A mensagem NÃO foi enviada: deixe uma nota interna (isInternal: true) ou peça um repasse; agentes de IA não escrevem por cima de quem está atendendo.`,
        });
      }
    }

    // 4. Atendente IA nativo respondendo sozinho aqui (modo automático): dois robôs na mesma conversa.
    const org = await ctx.db.get(conversation.organizationId);
    if (org?.settings?.aiConfig?.enabled === true) {
      const aiMembers = await ctx.db
        .query("teamMembers")
        .withIndex("by_organization_and_type", (q) => q.eq("organizationId", conversation.organizationId).eq("type", "ai"))
        .take(20);
      const mode = conversationAiMode({ org, aiMembers, conversation, lead, contact, now });
      if (mode === "auto") {
        throw sendGuardError({
          status: 409,
          code: "native_ai_active",
          error:
            "O Atendente IA do HNBCRM está respondendo esta conversa sozinho. A mensagem NÃO foi enviada: pause a IA nativa nesta conversa (ou peça a uma pessoa para pausar no app) antes de escrever, ou deixe uma nota interna.",
        });
      }
    }
  }

  // 5. WhatsApp oficial com a janela de 24 h fechada (qualquer ator): a Meta recusaria depois (131026).
  const window = await whatsappOfficialWindow(ctx, conversation);
  if (window.applies && (window.closesAt === null || window.closesAt <= now)) {
    throw sendGuardError({
      status: 409,
      code: "window_closed",
      windowClosedAt: window.closesAt,
      error:
        "A janela de 24 h do WhatsApp oficial está fechada (o cliente não escreve há mais de 24 h): texto livre não é entregue. Envie um template aprovado (POST /api/v1/conversations/send-template) para retomar a conversa.",
    });
  }

  return { optOutAcked };
}

/**
 * Teto de envio do AGENTE (só ator agente, só mensagem ao cliente). Por conversa: até N mensagens seguidas de IA sem
 * resposta do cliente nas últimas 24 h. Por chave: janelas fixas de 1 min e 1 h, um doc por chave. Estouro = 429.
 */
export async function takeAgentSendSlot(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    apiKeyId?: Id<"apiKeys">;
    isInternal: boolean;
    now: number;
  }
): Promise<void> {
  const { conversation, now } = args;
  if (args.isInternal || !isAgentActor(args.member)) return;

  // Por conversa: só as mensagens depois da última resposta do cliente (e dentro de 24 h), pelo índice.
  const since = Math.max(conversation.lastInboundAt ?? 0, now - AGENT_SEND_CONVERSATION_WINDOW_MS);
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id).gt("createdAt", since))
    .order("desc")
    .take(AGENT_SEND_CONVERSATION_SCAN);
  const agentOutbound = recent.filter((m) => m.direction === "outbound" && m.senderType === "ai" && !m.isInternal);
  if (agentOutbound.length >= AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION) {
    const oldestCounted = agentOutbound[AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION - 1].createdAt;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestCounted + AGENT_SEND_CONVERSATION_WINDOW_MS - now) / 1000));
    throw sendGuardError({
      status: 429,
      code: "send_cap",
      scope: "conversation",
      limit: AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION,
      retryAfterSeconds,
      error: `Já foram ${AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION} mensagens de IA seguidas nesta conversa sem resposta do cliente. Espere o cliente responder (ou passe a conversa a uma pessoa) antes de escrever de novo.`,
    });
  }

  if (!args.apiKeyId) return;
  const row = await ctx.db
    .query("agentSendCounters")
    .withIndex("by_organization_and_api_key", (q) =>
      q.eq("organizationId", conversation.organizationId).eq("apiKeyId", args.apiKeyId!)
    )
    .unique();
  const minuteStart = row && now - row.minuteStart < MINUTE_MS ? row.minuteStart : now;
  const minuteCount = row && minuteStart === row.minuteStart ? row.minuteCount : 0;
  const hourStart = row && now - row.hourStart < HOUR_MS ? row.hourStart : now;
  const hourCount = row && hourStart === row.hourStart ? row.hourCount : 0;
  if (minuteCount >= AGENT_SEND_MAX_PER_KEY_PER_MINUTE || hourCount >= AGENT_SEND_MAX_PER_KEY_PER_HOUR) {
    const perMinute = minuteCount >= AGENT_SEND_MAX_PER_KEY_PER_MINUTE;
    const resetAt = perMinute ? minuteStart + MINUTE_MS : hourStart + HOUR_MS;
    throw sendGuardError({
      status: 429,
      code: "send_cap",
      scope: perMinute ? "key_minute" : "key_hour",
      limit: perMinute ? AGENT_SEND_MAX_PER_KEY_PER_MINUTE : AGENT_SEND_MAX_PER_KEY_PER_HOUR,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      error: perMinute
        ? `Teto de envio desta chave de agente: ${AGENT_SEND_MAX_PER_KEY_PER_MINUTE} mensagens por minuto. Espere a janela virar; não repita em loop.`
        : `Teto de envio desta chave de agente: ${AGENT_SEND_MAX_PER_KEY_PER_HOUR} mensagens por hora. Espere a janela virar; não repita em loop.`,
    });
  }
  const next = { minuteStart, minuteCount: minuteCount + 1, hourStart, hourCount: hourCount + 1, updatedAt: now };
  if (row) await ctx.db.patch(row._id, next);
  else await ctx.db.insert("agentSendCounters", { organizationId: conversation.organizationId, apiKeyId: args.apiKeyId, ...next });
}
