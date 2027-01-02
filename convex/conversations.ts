import { stampLeadChannelIfUnset } from "./lib/leadChannel";
import { HUMAN_ONLY_PREFIX, agentActorOf, isAgentActor } from "./lib/agentActor";
import { classifyMessageContact, leadContactPatch } from "./lib/leadContact";
import { API_RECEIVE_AGENT_REFUSED, isConnectedChannelOnly, verifiedInboundPatch } from "./lib/verifiedInbound";
import { v, ConvexError, type Infer } from "convex/values";
import { resolveEntityNotifications, resolveRepliedNotifications } from "./lib/notificationResolve";
import { foldForSearch } from "./lib/searchFold";
import { searchContactsByText } from "./lib/contactTextSearch";
import { insertFileRow } from "./lib/storageUsage";
import { query, mutation, internalQuery, internalMutation, MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireAuth, requirePermission, isActiveMemberOf, getActiveMembership } from "./lib/auth";
import { seesNoCustomerWork } from "./lib/permissions";
import { assertConversationSendAllowed, assertOutboundAllowed } from "./lib/readOnly";
import { seesWholeInbox } from "./lib/inboxScope";
import {
  loadMemberScope,
  canSeeConversationDoc,
  canSeeConversationId,
  canAccessConversation,
  assertConversationAccess,
  assertConversationVisible,
  filterVisibleConversations,
  listScopedConversations,
  MESSAGE_NOT_FOUND,
  canSeeLeadDoc,
  LEAD_NOT_FOUND,
  canSeeLeadId,
  CONVERSATION_NOT_FOUND,
  takeAttachments,
} from "./lib/memberScopeDb";
import { decodeSyncCursor, pageUpdatedSince } from "./lib/syncUpdated";
import { SCOPE_ALL, type MemberScope } from "./lib/memberScope";
import { batchGet } from "./lib/batchGet";
import { apiMemberCards, colleagueCard, colleagueCards } from "./lib/memberView";
import { buildAuditDescription } from "./lib/auditDescription";
import { parseCursor, buildCursorFromCreationTime, paginateResults, isPaginationCursorError } from "./lib/cursor";
import { scheduleOutboundDispatch } from "./lib/outboundDispatch";
import {
  auditUntranslatedSend,
  scheduleMessageTranslation,
  translationInsertFieldsFor,
} from "./lib/translationOps";
import {
  applyCampaignDeliveryUpdate,
  applyCampaignInboundHooks,
  applyCampaignGroupReplyHook,
} from "./lib/campaignHooks";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { maybeAcceptHandoffOnReply } from "./lib/handoffOnReply";
import { isHumanHoldOn, noteHumanReply } from "./lib/humanHold";
import { armAssumeIdle, assumeIdleOf } from "./lib/assumeIdle";
import { metricsInboundPatch, metricsOutboundPatch, outboundAuthor } from "./lib/metricsHooks";
import { maybeScheduleClassifyOnTeamMessage } from "./lib/teamMessageClassify";
import { isOtherAppEcho } from "./lib/attendantClassify";
import { scheduleAudioTranscription, schedulePdfRead } from "./lib/mediaEnrichment";
import { configProvider } from "./channelConfigs";
import { ChannelTransport, configTransport } from "./lib/channelTransport";
import { metaConversationWindow, metaWindowClosesAt, reactionNoteFor } from "./lib/metaSend";
import {
  appendReadBy,
  GROUP_ACTIVITY_GRANULARITY_MS,
  membersWithPermission,
  mentionsUs,
  recordParticipantFromMessage,
} from "./lib/groupChatCore";
import { coalesceKeys, createNotification, GROUP_MENTION_WINDOW_MS } from "./lib/notify";
import { notificationCopy } from "./lib/notificationCopy";
import type { UiLocale } from "./lib/uiLocale";
import { escalateFollowUpsOfConversation } from "./lib/followUpOps";
import { assertGroupConversationSendable, resolveGroupMentions } from "./lib/groupGuard";
import { deliveryRetryInfo } from "./lib/messageRetry";
import {
  assertManualSendAllowed,
  clearNotFoundFails,
  clearWhatsappCheck,
  HUMAN_ACK_REQUIRED_ERROR,
  recordNotOnWhatsappAck,
} from "./lib/whatsappCheck";
import {
  assertAgentConversationGuards,
  assertRestSendAllowed,
  conversationRecipientOptedOut,
  takeAgentSendSlot,
} from "./lib/restSendGuard";
import { OPT_OUT_ERROR_PREFIX } from "./lib/startConversation";
import { fingerprintOf, matchRestIdempotency, recordRestIdempotency } from "./lib/restIdempotency";
import { RADAR_MIN_CHARS, matchesKeyword } from "./lib/groupAgentCore";
import { parseTestCommand, phoneAllowedForReset } from "./testReset";
import { getLeadRef } from "./lib/leadRef";
import { maybeScheduleContactAvatar } from "./lib/contactAvatarOps";
import { maybeScheduleGroupAvatar } from "./lib/groupAvatarOps";
import { contactAvatarFetchEnabled } from "./lib/contactAvatar";
import { getRuntime, upsertRuntime } from "./lib/conversationRuntime";
import { discardDuplicateAttachments } from "./lib/fileRefs";
import { assertConversationSendNotIgnored, discardIfIgnoredOnIngest, ignoredGateValidator } from "./lib/ignoredChatsGate";
import { continueOrphanConversationDelete, hardDeleteOrphanConversation } from "./lib/leadCascade";
import { firstInboundPatch, firstResponsePatch } from "./lib/conversationTiming";
import { resolveDeviceAutoReply } from "./lib/deviceAutoReply";
import { attributionFromReferral } from "./lib/leadAttribution";
import { getModules } from "./lib/orgModules";
import { applyBridgeEdit, applyBridgeRevoke } from "./lib/bridgeMessageMutations";
import { maybeScheduleConfirmationInterpretation } from "./lib/schedInterpretOps";
import { maybeRecordDepositReceipt } from "./lib/schedDepositOps";
import { maybeSchedulePresenceConfirm } from "./lib/schedReminderOps";
import {
  groupChatFromConversation,
  groupParticipantsCountOf,
  hasDenormLastMessage,
  inboxDenormReadEnabled,
  lastMessageFieldsFor,
  findLastPreviewMessage,
  lastMessageFieldsFromConversation,
  channelConfigPatchFor,
  lastMessagePatchForId,
  listFieldsBackfillPatch,
  type LastMessageFields,
} from "./lib/conversationListFields";
import {
  clampLimit,
  INBOX_UNREAD_SCAN_CAP,
  CONVERSATIONS_DEFAULT_LIMIT,
  CONVERSATIONS_MAX_LIMIT,
  CONVERSATIONS_POST_FILTER_READ_FLOOR,
  STAGE_FILTER_LEAD_CAP,
  MESSAGES_DEFAULT_LIMIT,
  MESSAGES_MAX_LIMIT,
} from "./lib/inboxLimits";
import { unreadFields, inboxUnreadTimeIndexEnabled } from "./lib/unreadFields";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { assignLeadCore, firstReplyPatch } from "./lib/leadAssign";
import { findContactsByPhoneCandidates } from "./lib/inboundRouting";
import { normalizeCampaignPhone } from "./lib/phone";
import { resolveDefaultCountry } from "./lib/orgPhone";
import {
  contactFallbackName,
  matchesIdentity,
  phoneLikeDigits,
  rankContacts,
} from "./lib/contactSearchRank";
import { maybeBufferInboundForRelay } from "./lib/telegramRelay";
import { effectiveRelation } from "./lib/contactRelation";
import { contactRelationMirrorFor } from "./lib/contactRelationGuard";
import {
  contactRelationFilterArgValidator,
  filterIncludesUnclassified,
  matchesContactRelationFilter,
  relationValuesForFilter,
} from "./lib/contactRelationFilter";
import { withMessageSearch } from "./lib/messageSearch";
import { aiPauseFields, listAiMode, type AiModeOrg } from "./lib/conversationAiMode";
import { emitConversationArchived, emitConversationCreated } from "./lib/conversationEvents";
import { emitMessageSendFailed, emitMessageStatusUpdated, emitMessagesStatusUpdated } from "./lib/messageEvents";

type ConversationChannel =
  | "whatsapp"
  | "telegram"
  | "email"
  | "webchat"
  | "internal"
  | "instagram"
  | "messenger";

// 24h Meta customer-service window. Clients compare against the clock — queries
// must stay Date.now()-free for reactivity, so we expose the expiry timestamp.
const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

function serviceWindowExpiresAt(conversation: { lastInboundAt?: number }): number | null {
  return conversation.lastInboundAt ? conversation.lastInboundAt + SERVICE_WINDOW_MS : null;
}

// Tradução automática (F1): arg `translation` de sendMessage/internalSendMessage.
const outboundTranslationArgValidator = v.object({
  authoredText: v.string(),
  sourceLang: v.string(),
  targetLang: v.string(),
  edited: v.optional(v.boolean()),
});

// Campos de tradução do insert: `translationInsertFieldsFor` (lib/translationOps).
// Sem `language`/`translation`, módulo desligado ou grupo devolve `base` intacto
// — byte a byte o insert de antes (review #9).

// Tipo de janela para a cópia da UI: `template` = WhatsApp Cloud API (fora da
// janela só com template aprovado); `wait` = Instagram/Messenger (fora da
// janela só resta esperar o cliente escrever); `null` = sem janela (bridge).
export type ServiceWindowKind = "template" | "wait" | null;

// The 24h window + templates are exclusive to the official Cloud API. The bridge
// (unofficial wuzapi) has no such window, so bridge conversations are ALWAYS free
// to message: `serviceWindowApplies` is false and no expiry is exposed. A meta
// config, or a conversation with no channelConfigId, keeps the original behavior.
// Instagram/Messenger (F1): janela de 24 h, ou 7 dias quando a conversa abriu
// por anúncio (`windowOpenedByAdAt`), decidida pelo CANAL da conversa.
// (The U5 UI reads `serviceWindowApplies` to hide the window/template controls.)
function serviceWindowFields(
  conversation: { channel: string; lastInboundAt?: number; windowOpenedByAdAt?: number },
  transport: ChannelTransport | null
): {
  serviceWindowExpiresAt: number | null;
  serviceWindowApplies: boolean;
  serviceWindowKind: ServiceWindowKind;
} {
  if (conversation.channel === "instagram" || conversation.channel === "messenger") {
    return {
      serviceWindowExpiresAt: metaWindowClosesAt(conversation),
      serviceWindowApplies: true,
      serviceWindowKind: "wait",
    };
  }
  // E-mail, webchat, telegram, interno: não existe janela (o onboarding cria
  // conversas de exemplo nesses canais; antes mostravam "requer template").
  if (conversation.channel !== "whatsapp") {
    return { serviceWindowExpiresAt: null, serviceWindowApplies: false, serviceWindowKind: null };
  }
  const applies = transport !== "bridge";
  return {
    serviceWindowExpiresAt: applies ? serviceWindowExpiresAt(conversation) : null,
    serviceWindowApplies: applies,
    serviceWindowKind: applies ? "template" : null,
  };
}

// Truncated preview of a message body, stored on a reply's metadata.quoted so the
// UI can render the quoted snippet without loading the original message.
function previewOf(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const trimmed = content.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length > 140 ? `${trimmed.slice(0, 139)}…` : trimmed;
}

// Cabeçalho de uma conversa de grupo para a lista do inbox: nome da sala e
// quantos membros. Sem isto a linha apareceria sem nome (não há contato).
// Lê o doc do grupo — caminho antigo; o novo lê `groupSubject` da conversa.
function groupChatSummary(
  conversation: Doc<"conversations">,
  groupMap: Map<string, any>
): { groupChat: { subject: string; participantsCount: number; jid: string } | null } {
  if (conversation.kind !== "group" || !conversation.groupChatId) return { groupChat: null };
  const group = groupMap.get(conversation.groupChatId);
  if (!group) return { groupChat: null };
  return {
    groupChat: {
      subject: group.subject,
      jid: group.jid,
      participantsCount: groupParticipantsCountOf(group),
    },
  };
}

const lastMessageFields = lastMessageFieldsFor;

// Fetch the newest NON-internal message of each conversation (até 20 por
// conversa — notas internas e rascunhos da IA não são prévia, onda 2 de I/O) and
// index the preview fields by conversation id.
async function lastMessageFieldsByConversation(
  ctx: { db: MutationCtx["db"] | QueryCtx["db"] },
  conversationIds: Id<"conversations">[]
): Promise<Map<string, LastMessageFields>> {
  const found = await Promise.all(
    conversationIds.map((id) => findLastPreviewMessage(ctx, id))
  );
  const map = new Map<string, LastMessageFields>();
  conversationIds.forEach((id, i) => {
    map.set(id, lastMessageFields(found[i].message));
  });
  return map;
}

export type InboxRowExtras = LastMessageFields & {
  groupChat: { subject: string; participantsCount: number; jid: string } | null;
  serviceWindowExpiresAt: number | null;
  serviceWindowApplies: boolean;
  serviceWindowKind: ServiceWindowKind;
};

/**
 * Os campos da LINHA do inbox (prévia da última mensagem, cabeçalho do grupo,
 * janela de serviço) para um lote de conversas.
 *
 * Fase 4c: lê os campos desnormalizados da própria conversa e só cai no
 * caminho antigo — `first()` em `messages`, doc do grupo, channelConfig —
 * POR CAMPO, para a conversa que ainda não o tem (não backfilled).
 * `INBOX_DENORM_READ=0` força o caminho antigo inteiro (kill switch).
 * No caminho novo `lastMessageBridgeExtra` é sempre `null`.
 */
export async function inboxRowExtras(
  ctx: { db: QueryCtx["db"] },
  conversations: Doc<"conversations">[]
): Promise<Map<string, InboxRowExtras>> {
  const denorm = inboxDenormReadEnabled();
  const needMessage = conversations.filter((c) => !denorm || !hasDenormLastMessage(c));
  const needGroup = conversations.filter(
    (c) => c.kind === "group" && c.groupChatId && (!denorm || c.groupSubject === undefined)
  );
  const needConfig = conversations.filter(
    (c) => c.channelConfigId && (!denorm || c.channelProvider === undefined)
  );
  const [configMap, groupMap, lastMessageMap] = await Promise.all([
    batchGet(ctx.db, needConfig.map((c) => c.channelConfigId)),
    batchGet(ctx.db, needGroup.map((c) => c.groupChatId)),
    lastMessageFieldsByConversation(ctx, needMessage.map((c) => c._id)),
  ]);

  const out = new Map<string, InboxRowExtras>();
  for (const conversation of conversations) {
    const lastMessage =
      lastMessageMap.get(conversation._id) ??
      (denorm ? lastMessageFieldsFromConversation(conversation) : lastMessageFields(null));
    const groupChat =
      denorm && conversation.groupSubject !== undefined
        ? groupChatFromConversation(conversation)
        : groupChatSummary(conversation, groupMap).groupChat;
    // Espelho `channelProvider` (D11): o transporte sem ler o channelConfig.
    const config =
      conversation.channelConfigId && !(denorm && conversation.channelProvider !== undefined)
        ? configMap.get(conversation.channelConfigId) ?? null
        : null;
    const transport: ChannelTransport | null =
      denorm && conversation.channelProvider !== undefined
        ? conversation.channelProvider
        : config
          ? configTransport(config)
          : null;
    out.set(conversation._id, {
      ...lastMessage,
      groupChat,
      ...serviceWindowFields(conversation, transport),
    });
  }
  return out;
}

// Guard that every attachment belongs to `organizationId`. REST callers pass file
// ids directly, so this prevents attaching another org's file. No-op when empty.
// Returns the docs it read, for `takeAttachments`.
async function assertAttachmentsInOrg(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  attachments: Id<"files">[] | undefined
): Promise<Doc<"files">[]> {
  const files: Doc<"files">[] = [];
  for (const fileId of attachments ?? []) {
    const file = await ctx.db.get(fileId);
    if (!file || file.organizationId !== organizationId) {
      throw new Error("Anexo inválido para esta organização");
    }
    files.push(file);
  }
  return files;
}

// Build the metadata bag for an outbound reply from `replyToMessageId`. Carries
// `quoted.externalId` (the provider id used as the wuzapi StanzaId / Meta
// context.message_id) and `quotedMessageId` (our local id, for the UI link).
// Returns undefined when the target is missing or in another conversation — a bad
// reply reference is silently dropped rather than failing the send.
async function resolveReplyMeta(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  replyToMessageId: Id<"messages"> | undefined
): Promise<Record<string, unknown> | undefined> {
  if (!replyToMessageId) return undefined;
  const target = await ctx.db.get(replyToMessageId);
  if (!target || target.conversationId !== conversation._id) return undefined;
  const preview = previewOf(target.content);
  return {
    quotedMessageId: target._id,
    quoted: {
      messageId: target._id,
      ...(target.externalId ? { externalId: target.externalId } : {}),
      fromMe: target.direction === "outbound",
      ...(preview ? { preview } : {}),
    },
  };
}

// Resolve the WhatsApp config + destination phone for a conversation, mirroring
// the dispatch context resolution (per-conversation config, falling back to the
// org's default active whatsapp config). Used by mark-read / typing / reaction.
// WhatsApp-only and strict (Meta Messaging F0.2): a conversation of another
// channel never reaches the "first active WhatsApp" fallback, and the returned
// config is always a WhatsApp one (callers feed it to the WA-only `configProvider`).
async function resolveWhatsappTarget(
  ctx: MutationCtx,
  conversation: Doc<"conversations">
): Promise<{ config: Doc<"channelConfigs"> | null; toPhone: string | null }> {
  if (conversation.channel !== "whatsapp") return { config: null, toPhone: null };
  let config = conversation.channelConfigId
    ? await ctx.db.get(conversation.channelConfigId)
    : null;
  if (config && config.channel !== "whatsapp") config = null;
  if (!config) {
    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", conversation.organizationId))
      .collect();
    config = configs.find((c) => c.channel === "whatsapp" && c.status === "active") ?? null;
  }
  // Conversa de GRUPO: o destino é o JID da sala ("…@g.us"), que o wuzapi
  // aceita no mesmo campo `Phone` dos envios 1:1. Não há contato para resolver.
  if (conversation.kind === "group") {
    return { config, toPhone: conversation.externalChatId ?? null };
  }
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
  const toPhone = contact?.whatsappNumber ?? contact?.phone ?? null;
  return { config, toPhone };
}

// Get-or-create a conversation for a lead/channel pair (shared by
// createConversation, internalCreateConversation and internalReceiveMessage)
export async function getOrCreateConversation(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    leadId: Id<"leads">;
    channel: ConversationChannel;
    // Campanhas: carimba o número conectado ao criar (o ingest faz isso depois).
    channelConfigId?: Id<"channelConfigs">;
  }
): Promise<Id<"conversations">> {
  const existing = await ctx.db
    .query("conversations")
    .withIndex("by_lead_and_channel", (q) =>
      q.eq("leadId", args.leadId).eq("channel", args.channel)
    )
    .first();

  if (existing) {
    return existing._id;
  }

  const now = Date.now();

  const conversationId = await ctx.db.insert("conversations", {
    organizationId: args.organizationId,
    leadId: args.leadId,
    channel: args.channel,
    ...(await channelConfigPatchFor(ctx, {}, args.channelConfigId)),
    // Espelho do tipo de contato (PR1): a conversa nasce com o tipo do contato do lead.
    ...(await contactRelationMirrorFor(ctx.db, args.leadId)),
    status: "active",
    messageCount: 0,
    createdAt: now,
    updatedAt: now,
  });
  await emitConversationCreated(ctx, {
    organizationId: args.organizationId,
    conversationId,
    kind: "direct",
    channel: args.channel,
    leadId: args.leadId,
    channelConfigId: args.channelConfigId,
  });
  // Carteira por responsável: lead ainda sem número que ganha conversa num número COM responsável
  // é carimbado aqui (só com o módulo ligado), para o ingest dos outros números enxergar o sinal.
  // Só na criação da conversa e só quando o número tem responsável: sem custo no caminho comum.
  if (args.channelConfigId) {
    const config = await ctx.db.get(args.channelConfigId);
    if (config && config.organizationId === args.organizationId && (config.ownerMemberIds?.length ?? 0) > 0) {
      const lead = await ctx.db.get(args.leadId);
      if (lead) await stampLeadChannelIfUnset(ctx, lead, config._id);
    }
  }
  return conversationId;
}

// Leitura FIXA por execução (nunca por conversa) para `conversationAiMode`: o
// doc da org e os membros IA (poucos; mesma leitura do `findAttendantForConversation`).
async function loadAiModeContext(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const [org, aiMembers] = await Promise.all([
    ctx.db.get(organizationId),
    ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "ai"))
      .take(20),
  ]);
  return { org, aiMembers };
}

/** `kind` de conversa 1:1 no índice de tipo (ausente = legado, tratado como direta). */
const DIRECT_KINDS = [undefined, "direct"] as const;

/**
 * Carteira por responsável nas internas da REST/MCP: escopo do MEMBRO da chave (`actorMemberId`).
 * Sem ator (webhook, cron, ingest) = `SCOPE_ALL` sem leitura. Ator que não existe ou é de outra
 * org = `null` (quem chama responde como "nada encontrado": fail-closed).
 */
async function actorScopeOrNull(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  actorMemberId: Id<"teamMembers"> | undefined,
): Promise<MemberScope | null> {
  if (!actorMemberId) return SCOPE_ALL;
  const actor = await ctx.db.get(actorMemberId);
  if (!actor || actor.organizationId !== organizationId) return null;
  return await loadMemberScope(ctx, actor);
}

// Get conversations for organization
export const getConversations = query({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.optional(v.id("leads")),
    channel: v.optional(v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    )),
    assignedTo: v.optional(v.id("teamMembers")),
    // Default 50, teto 500 (validado no servidor).
    limit: v.optional(v.number()),
    // Lista do inbox: false/ausente = só ativas; true = só arquivadas.
    // Ignorado quando leadId é passado (painel do lead mostra tudo).
    archived: v.optional(v.boolean()),
    // MVP Central (filas do inbox) — opcionais; ausentes = comportamento antigo.
    // unitId/departmentId/noDepartment usam índice próprio (mais recentes por
    // última mensagem, até `limit`); assignedToMe filtra `conversations.assignedTo`
    // (responsável da CONVERSA, não do lead).
    unitId: v.optional(v.id("units")),
    departmentId: v.optional(v.id("departments")),
    assignedToMe: v.optional(v.boolean()),
    noDepartment: v.optional(v.boolean()),
    // Filtro por CONTA (D11): índice próprio [org, channelConfigId, archivedAt,
    // lastMessageAt], sem pós-filtro. Combinável com `channel` (pós-filtro).
    channelConfigId: v.optional(v.id("channelConfigs")),
    // Chip "Não lidas" (celular): só conversas com `unreadCount > 0`. Nas ativas
    // sem conta/setor/unidade usa o índice [org, archivedAt, unreadCount] (sem
    // pós-filtro); nos demais ramos vira pós-filtro com o piso de leitura.
    unreadOnly: v.optional(v.boolean()),
    // Chip "Minhas": só conversas em que EU sou o responsável do lead OU a
    // conversa foi roteada para mim (Central). O membro vem do `requireAuth`,
    // nunca de um arg. Pós-filtro no map final (o lead já está lido): olha as
    // mais recentes até o piso/`limit`, como `assignedTo`/`channel`; sem `mine`
    // a query não muda. Ignorado com `leadId`.
    mine: v.optional(v.boolean()),
    // Filtro por ETAPA do funil (`lead.stageId`): pós-filtro no map final, como
    // `mine`. Ignorado com `leadId`; grupo (sem lead) nunca casa. Etapa de outra
    // org não casa nada (compara com o lead já lido, que é da org).
    stageId: v.optional(v.id("stages")),
    // IA por conversa (`aiAttending`/`aiMode` em cada linha): "on" = só onde a IA
    // responde ou sugere, "off" = só onde não. Pós-filtro, ignorado com `leadId`.
    ai: v.optional(v.union(v.literal("on"), v.literal("off"))),
    // Tipo de contato (PR2, lib/contactRelationFilter.ts), pelo ESPELHO
    // `conversations.contactRelation`: "leads" = cliente + sem tipo (sem grupos),
    // "personal" = chip "Pessoais" (qualquer tipo fora do comercial), um tipo
    // específico, ou "none" = sem tipo (sem grupos). Ignorado com `leadId`.
    // Ramo padrão (e tipos específicos/"personal" em qualquer combinação): um
    // range por (valor, kind ausente|"direct") no índice
    // [org, contactRelation, kind, archivedAt, lastMessageAt] — grupo fica fora
    // pelo índice —, mesclados por última mensagem: `limit` exato. Com conta/
    // setor/unidade/não lidas por índice, "leads"/"none" ficam no ramo daquele
    // índice e o tipo vira pós-filtro com o piso de leitura (como `mine`).
    relation: v.optional(contactRelationFilterArgValidator),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    if (seesNoCustomerWork(me)) return [];
    // Carteira por responsável: admin/gerente/IA e org com o módulo desligado = `all` (nada muda).
    const scope = await loadMemberScope(ctx, me);
    const limit = clampLimit(args.limit, CONVERSATIONS_DEFAULT_LIMIT, CONVERSATIONS_MAX_LIMIT);
    // `leadId` vem do cliente e `by_lead_and_channel` não tem a org: confere a org do DOCUMENTO
    // antes de ler (lead inexistente ou de outra org = lista vazia, como as demais leituras).
    if (args.leadId) {
      const leadDoc = await ctx.db.get(args.leadId);
      if (!leadDoc || leadDoc.organizationId !== args.organizationId) return [];
    }
    const mineOnly = !args.leadId && args.mine === true;
    const unreadOnly = !args.leadId && args.unreadOnly === true;
    const stageOnly = !args.leadId && !!args.stageId;
    const aiFilter = args.leadId ? undefined : args.ai;
    // Ativas, sem conta/setor/unidade: o índice de não lidas já devolve só elas.
    const unreadByIndex =
      unreadOnly && !args.archived && !args.channelConfigId && !args.departmentId && !args.noDepartment && !args.unitId;
    // Tipo de contato (PR2). Tipos específicos e "personal" são conjuntos
    // pequenos: o índice de tipo vira o ramo principal mesmo combinado com
    // conta/setor/unidade/não lidas (esses viram pós-filtro). "leads"/"none"
    // cobrem quase a org inteira: com outro índice escolhido, o tipo é que vira
    // pós-filtro. Grupo não tem contato: fora de "leads"/"none" (pós-filtro).
    const relationFilter = args.leadId ? undefined : args.relation;
    const relationValues = relationFilter ? relationValuesForFilter(relationFilter) : null;
    // "leads"/"none" incluem o range de sem tipo, onde o resto da org cai.
    const relationWide = relationFilter ? filterIncludesUnclassified(relationFilter) : false;
    const otherIndexBranch =
      !!args.channelConfigId || !!args.departmentId || !!args.noDepartment || !!args.unitId || unreadByIndex;
    const relationByIndex = !!relationValues && (!relationWide || !otherIndexBranch);

    // Ramos da Central (setor/unidade): índices por [org, setor|unidade,
    // archivedAt, lastMessageAt] — ativas = eq(archivedAt, undefined),
    // arquivadas = gt(archivedAt, undefined), mais recentes primeiro, igual ao
    // ramo padrão (perf Convex I/O, onda 2). `noDepartment` = departmentId ausente.
    // Pós-filtros em memória (abaixo) rodam DEPOIS do take: unidade quando o
    // ramo escolhido foi o de setor, assignedToMe, assignedTo (lead) e channel.
    // Com algum deles, ler só `limit` devolveria menos que `limit` com
    // conversas existindo, e o front entende "acabou" (o "Carregar mais" some).
    // Piso de 200 linhas nesses casos; sem pós-filtro, `limit` exato.
    const hasPostFilter = !args.leadId && (
      ((args.departmentId || args.noDepartment) && !!args.unitId) ||
      (!!args.channelConfigId && (!!args.departmentId || !!args.noDepartment || !!args.unitId)) ||
      !!args.assignedToMe || !!args.assignedTo || !!args.channel || mineOnly ||
      (unreadOnly && !unreadByIndex) || stageOnly || !!aiFilter ||
      (!!relationValues && !relationByIndex) || (relationByIndex && otherIndexBranch)
    );
    // "Não lidas" por índice: a ordem do índice é por CONTADOR, não por tempo.
    // Com o piso, as mais recentes entram mesmo com contador pequeno (a lista sai
    // por tempo); acima do piso ainda trunca por contador.
    // Com `INBOX_UNREAD_TIME_INDEX=1` o ramo lê pelo índice por TEMPO (`hasUnread`)
    // e `limit` basta (sem piso); desligado = comportamento anterior.
    const unreadByTime = unreadByIndex && inboxUnreadTimeIndexEnabled();
    const readLimit = hasPostFilter || (unreadByIndex && !unreadByTime)
      ? Math.max(limit, CONVERSATIONS_POST_FILTER_READ_FLOOR)
      : limit;
    let conversations;
    // Filtro por ETAPA: lê até STAGE_FILTER_LEAD_CAP + 1 leads da etapa (índice
    // by_organization_and_stage). Etapa com ATÉ o teto: caminho exato (conversas de
    // cada lead por `by_lead`, os leads lidos viram o `leadMap`; contatos só dos
    // leads com conversa). Acima do teto: cai nos ramos gerais abaixo (pós-filtro por
    // `lead.stageId` sobre as conversas mais recentes, piso de 200), que privilegia
    // quem está ativo; ali "lote cheio = há mais" segue valendo (slice final).
    let stageLeadMap: Map<string, any> | null = null;
    const stageLeads = stageOnly
      ? await ctx.db.query("leads")
        .withIndex("by_organization_and_stage", (q) =>
          q.eq("organizationId", args.organizationId).eq("stageId", args.stageId!)
        )
        .order("desc")
        .take(STAGE_FILTER_LEAD_CAP + 1)
      : [];
    if (stageOnly && stageLeads.length <= STAGE_FILTER_LEAD_CAP) {
      const perLead = await Promise.all(stageLeads.map((l) =>
        ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", l._id)).take(10)
      ));
      stageLeadMap = new Map(stageLeads.map((l) => [l._id as string, l]));
      conversations = perLead.flat();
      // Membro restrito: conjunto completo (todas as conversas dos leads da etapa), filtrado ANTES do corte.
      conversations = await filterVisibleConversations(ctx, scope, conversations, stageLeadMap);
      if (args.channelConfigId) conversations = conversations.filter(c => c.channelConfigId === args.channelConfigId);
      if (args.archived) conversations = conversations.filter(c => !!c.archivedAt);
      else conversations = conversations.filter(c => !c.archivedAt);
      conversations.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
      // Sem filtro que dependa de lead/contato: corta antes de ler os contatos.
      if (!mineOnly && !args.assignedTo && !aiFilter && !args.assignedToMe && !unreadOnly &&
          !args.channel && !args.unitId && !args.departmentId && !args.noDepartment && !relationValues) {
        conversations = conversations.slice(0, limit);
      }
    } else if (!scope.all && !args.leadId) {
      // Membro restrito (carteira por responsável): a lista sai SÓ dos índices dele (números de que
      // é responsável, conversas atribuídas, leads atribuídos). Todo outro filtro (não lidas, tipo
      // de contato, setor, unidade, etapa…) vira pós-filtro sobre esse conjunto, com o piso de leitura.
      const scopedReadLimit =
        hasPostFilter || unreadOnly || !!relationFilter || !!args.departmentId || !!args.noDepartment || !!args.unitId
          ? Math.max(limit, CONVERSATIONS_POST_FILTER_READ_FLOOR)
          : limit;
      conversations = await listScopedConversations(ctx, scope, {
        organizationId: args.organizationId,
        archived: args.archived === true,
        readLimit: scopedReadLimit,
        channelConfigId: args.channelConfigId,
      });
    } else if (relationByIndex) {
      // Tipo de contato: um range por (valor, kind) — ausente = sem tipo; kind
      // ausente ou "direct" (grupo nunca entra: não tem contato) —, cada um com
      // as `readLimit` mais recentes; a união das top-N de cada range contém a
      // top-N da união, e o sort + slice finais devolvem exatamente ela.
      const ranges = await Promise.all(relationValues!.flatMap((value) =>
        DIRECT_KINDS.map((kind) =>
          ctx.db.query("conversations")
            .withIndex("by_org_and_contact_relation_and_kind_and_archived_and_last_msg", (q) => {
              const base = q.eq("organizationId", args.organizationId).eq("contactRelation", value).eq("kind", kind);
              return args.archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
            })
            .order("desc")
            .take(readLimit)
        )
      ));
      conversations = ranges.flat();
    } else if (!args.leadId && args.channelConfigId) {
      // Conta: o índice já devolve só as conversas daquele config e da org.
      // Setor/unidade/responsável ficam como pós-filtros abaixo.
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_channel_config_and_archived_and_last_message", (q) => {
          const base = q.eq("organizationId", args.organizationId).eq("channelConfigId", args.channelConfigId!);
          return args.archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
        })
        .order("desc")
        .take(readLimit);
    } else if (!args.leadId && (args.departmentId || args.noDepartment)) {
      const departmentId = args.departmentId ?? undefined;
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_department_and_archived_and_last_message", (q) => {
          const base = q.eq("organizationId", args.organizationId).eq("departmentId", departmentId);
          return args.archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
        })
        .order("desc")
        .take(readLimit);
    } else if (!args.leadId && args.unitId) {
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_unit_and_archived_and_last_message", (q) => {
          const base = q.eq("organizationId", args.organizationId).eq("unitId", args.unitId!);
          return args.archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
        })
        .order("desc")
        .take(readLimit);
    } else if (args.leadId && args.channel) {
      conversations = await ctx.db.query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", args.leadId!).eq("channel", args.channel!))
        .take(limit);
    } else if (args.leadId) {
      conversations = await ctx.db.query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", args.leadId!))
        .take(limit);
    } else if (unreadByTime) {
      // "Não lidas" por TEMPO: `hasUnread` (porta lib/unreadFields) + lastMessageAt
      // desc; `take(limit)` exato, "Carregar mais" funciona (lote cheio = há mais).
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_archived_and_has_unread_and_last_message", (q) =>
          q.eq("organizationId", args.organizationId).eq("archivedAt", undefined).eq("hasUnread", true)
        )
        .order("desc")
        .take(readLimit); // com pós-filtro `readLimit` é o piso; sem, é `limit`
    } else if (unreadByIndex) {
      // "Não lidas" nas ativas: só conversas com `unreadCount > 0` (o take não
      // gasta vagas com lidas). A ordem do índice é por contador; o sort final
      // reordena por última mensagem (lê até o piso, ver `readLimit`).
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_archived_and_unread", (q) =>
          q.eq("organizationId", args.organizationId).eq("archivedAt", undefined).gt("unreadCount", 0)
        )
        .order("desc")
        .take(readLimit);
    } else if (args.archived) {
      // Arquivadas: `archivedAt` presente (`gt(undefined)` — undefined é o menor
      // valor do índice). A ordem do índice é a de ARQUIVAMENTO (desc); a lista
      // é reordenada por última mensagem no sort final.
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_archived_and_last_message", (q) =>
          q.eq("organizationId", args.organizationId).gt("archivedAt", undefined)
        )
        .order("desc")
        .take(readLimit);
    } else {
      // Ativas: `archivedAt` ausente (`eq(undefined)` casa doc SEM o campo),
      // por última mensagem desc. O filtro de arquivadas sai do índice: antes
      // vinha depois do take e conversas arquivadas recentes "comiam" vagas.
      conversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_archived_and_last_message", (q) =>
          q.eq("organizationId", args.organizationId).eq("archivedAt", undefined)
        )
        .order("desc")
        .take(readLimit);
    }

    // Painel do lead: poucas conversas por lead (conjunto completo), o escopo filtra aqui.
    if (args.leadId) conversations = await filterVisibleConversations(ctx, scope, conversations);

    // Only filter by channel if we used the org-level index and channel was specified
    if (!args.leadId && args.channel) {
      conversations = conversations.filter(c => c.channel === args.channel);
    }
    // Painel do lead com conta: poucas conversas por lead, pós-filtro basta.
    if (args.leadId && args.channelConfigId) {
      conversations = conversations.filter(c => c.channelConfigId === args.channelConfigId);
    }

    if (!args.leadId) {
      conversations = conversations.filter(c =>
        args.archived ? !!c.archivedAt : !c.archivedAt
      );
      // Filtros da Central que não escolheram o índice acima (combinações).
      if (args.unitId) conversations = conversations.filter(c => c.unitId === args.unitId);
      if (args.departmentId) {
        conversations = conversations.filter(c => c.departmentId === args.departmentId);
      } else if (args.noDepartment) {
        conversations = conversations.filter(c => !c.departmentId);
      }
      if (args.assignedToMe) conversations = conversations.filter(c => c.assignedTo === me._id);
      if (unreadOnly) conversations = conversations.filter(c => (c.unreadCount ?? 0) > 0);
      // Conta como pós-filtro quando o ramo foi o do tipo de contato.
      if (relationByIndex && args.channelConfigId) {
        conversations = conversations.filter(c => c.channelConfigId === args.channelConfigId);
      }
      if (relationFilter) {
        conversations = conversations.filter(c =>
          matchesContactRelationFilter(c.contactRelation, relationFilter) && !(relationWide && c.kind === "group")
        );
      }
    }

    // Sem filtro no map (que depende de lead/contato/modo da IA): ordena e corta
    // ANTES das leituras por linha (lead, contato, responsável, extras) — só as
    // `limit` linhas devolvidas custam join, não o piso inteiro.
    if (!mineOnly && !args.assignedTo && !stageOnly && !aiFilter) {
      conversations.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
      conversations = conversations.slice(0, limit);
    }

    // Batch fetch related data
    const leadMap = stageLeadMap ?? await batchGet(ctx.db, conversations.map(c => c.leadId));
    // Caminho de etapa: contatos/responsáveis só dos leads que têm conversa no resultado.
    const leads: any[] = stageLeadMap
      ? conversations.map(c => (c.leadId ? stageLeadMap!.get(c.leadId) : undefined)).filter(Boolean)
      : Array.from(leadMap.values());
    const [contactMap, assigneeMap, extrasMap, aiCtx, holdAuthorMap] = await Promise.all([
      batchGet(ctx.db, leads.map((l: any) => l?.contactId)),
      batchGet(ctx.db, leads.map((l: any) => l?.assignedTo)).then(colleagueCards),
      inboxRowExtras(ctx, conversations),
      loadAiModeContext(ctx, args.organizationId),
      // Quem respondeu pelo app (selo da espera): só as conversas em espera têm `byMemberId`.
      batchGet(ctx.db, conversations.map(c => c.aiPauseInfo?.byMemberId)),
    ]);

    const conversationsWithData = conversations.map(conversation => {
      const lead = conversation.leadId ? leadMap.get(conversation.leadId) ?? null : null;
      const contact = lead?.contactId ? contactMap.get(lead.contactId) ?? null : null;
      const assignee = lead?.assignedTo ? assigneeMap.get(lead.assignedTo) ?? null : null;
      // Filtro por responsável é do LEAD: uma conversa de grupo não tem lead e
      // portanto nunca casa — sai da lista filtrada, como qualquer conversa sem
      // aquele responsável.
      if (mineOnly && lead?.assignedTo !== me._id && conversation.assignedTo !== me._id) return null;
      if (args.assignedTo && lead?.assignedTo !== args.assignedTo) return null;
      if (stageOnly && lead?.stageId !== args.stageId) return null;
      // Grupo vem `null`: sem indicador na linha e fora dos dois lados do filtro.
      const aiMode = listAiMode({ ...aiCtx, conversation, lead, contact });
      if (aiFilter && (aiMode === null || (aiMode !== "off") !== (aiFilter === "on"))) return null;
      const holdAuthorId = conversation.aiPauseInfo?.byMemberId;
      return {
        ...conversation,
        kind: conversation.kind ?? "direct",
        // Tipo de contato (PR1): o contato manda; sem contato, o espelho da conversa.
        contactRelation: effectiveRelation(contact, conversation),
        lead,
        contact,
        assignee,
        aiMode,
        aiAttending: aiMode === null ? null : aiMode !== "off",
        ...holdAuthorName(conversation, holdAuthorId ? holdAuthorMap.get(holdAuthorId) : null),
        ...autoReturnView(aiCtx.org, conversation),
        ...extrasMap.get(conversation._id)!,
      };
    }).filter(Boolean);

    // Só por tempo da última mensagem (a conversa não pula de lugar ao ser lida).
    conversationsWithData.sort(
      (a: any, b: any) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt)
    );

    // Ramos com pós-filtro (e o de não lidas) leem até o piso; o slice fica como garantia do contrato
    // do "Carregar mais" do front (lote cheio = há mais).
    return conversationsWithData.slice(0, limit);
  },
});

/**
 * Total de mensagens não lidas nas conversas ativas (badge da sidebar).
 * Mesmo gate de visibilidade do item de navegação (inbox:view_own).
 *
 * Lê no máximo `INBOX_UNREAD_SCAN_CAP` conversas não lidas (perf Convex I/O,
 * fase 2): é montada em toda tela (sidebar + tab bar) e reexecuta a cada
 * mensagem recebida. Com mais conversas não lidas que isso a soma fica
 * limitada a elas — o badge mostra "99+" bem antes. Arquivadas nem são lidas
 * (índice com `archivedAt` ausente): o ingest pode seguir somando
 * `unreadCount` numa conversa arquivada e nem todo caminho de arquivamento
 * (ex.: `groupChats.ts`) zera o contador. O filtro em JS é rede.
 */
export const getInboxUnreadCount = query({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const me = await requirePermission(ctx, args.organizationId, "inbox", "view_own");
    // D1: quem só tem `inbox:view_own` conta apenas as conversas de que é
    // responsável (`conversations.assignedTo`, o mesmo critério do chip "Minhas"),
    // por índice e sem ler lead. Quem vê tudo mantém a soma da org.
    if (!seesWholeInbox(me)) {
      const mine = await ctx.db
        .query("conversations")
        .withIndex("by_organization_and_assigned_and_archived_and_unread", (q) =>
          q
            .eq("organizationId", args.organizationId)
            .eq("assignedTo", me._id)
            .eq("archivedAt", undefined)
            .gt("unreadCount", 0)
        )
        .take(INBOX_UNREAD_SCAN_CAP);
      return mine.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0);
    }
    // Carteira por responsável: o restrito com `view_all` soma só a carteira dele — (a) cada número
    // de que é responsável e (b) as conversas atribuídas a ele, deduplicadas por id. Não há índice
    // [org, channelConfigId, archivedAt, unreadCount]: por número lê as `INBOX_UNREAD_SCAN_CAP`
    // (100) ativas mais recentes e soma as não lidas entre elas (o badge mostra "99+" bem antes).
    // A fonte "leads atribuídos a ele" fica de fora de propósito (custo: um range por lead numa
    // query montada em toda tela); essas conversas continuam visíveis na lista.
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) {
      const [byChannel, assigned] = await Promise.all([
        Promise.all(
          [...scope.ownedChannelIds].map((channelConfigId) =>
            ctx.db
              .query("conversations")
              .withIndex("by_organization_and_channel_config_and_archived_and_last_message", (q) =>
                q
                  .eq("organizationId", args.organizationId)
                  .eq("channelConfigId", channelConfigId as Id<"channelConfigs">)
                  .eq("archivedAt", undefined)
              )
              .order("desc")
              .take(INBOX_UNREAD_SCAN_CAP)
          )
        ),
        ctx.db
          .query("conversations")
          .withIndex("by_organization_and_assigned_and_archived_and_unread", (q) =>
            q
              .eq("organizationId", args.organizationId)
              .eq("assignedTo", scope.memberId)
              .eq("archivedAt", undefined)
              .gt("unreadCount", 0)
          )
          .take(INBOX_UNREAD_SCAN_CAP),
      ]);
      const counted = new Set<string>();
      let total = 0;
      for (const c of [...byChannel.flat(), ...assigned]) {
        if (counted.has(c._id) || c.archivedAt) continue;
        counted.add(c._id);
        total += c.unreadCount ?? 0;
      }
      return total;
    }
    const unreadConversations = await ctx.db
      .query("conversations")
      .withIndex("by_organization_and_archived_and_unread", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("archivedAt", undefined)
          .gt("unreadCount", 0)
      )
      .take(INBOX_UNREAD_SCAN_CAP);
    return unreadConversations
      .filter((c) => !c.archivedAt)
      .reduce((sum, c) => sum + (c.unreadCount ?? 0), 0);
  },
});

/** "Volta para a IA às HH:MM" (`lib/assumeIdle`): opção desligada esconde o instante que ficou gravado. */
function autoReturnView(
  org: AiModeOrg,
  conversation: Doc<"conversations">
): { aiAutoReturnAt: number | undefined } {
  const on = assumeIdleOf(org as Doc<"organizations"> | null) !== null;
  return { aiAutoReturnAt: on ? conversation.aiAutoReturnAt : undefined };
}

/** Nome de quem respondeu, só se o membro é da mesma org da conversa. */
function holdAuthorName(
  conversation: Doc<"conversations">,
  member: Doc<"teamMembers"> | null | undefined
): { aiPauseByName?: string } {
  return member && member.organizationId === conversation.organizationId ? { aiPauseByName: member.name } : {};
}

async function humanHoldAuthor(
  ctx: QueryCtx,
  conversation: Doc<"conversations">
): Promise<{ aiPauseByName?: string }> {
  const memberId = conversation.aiPauseInfo?.byMemberId;
  if (!memberId) return {};
  return holdAuthorName(conversation, await ctx.db.get(memberId));
}

/**
 * Uma conversa pelo id, no MESMO formato de um item de `getConversations`.
 *
 * Existe para o deep-link `/app/entrada?conversation=<id>` alcançar conversas
 * fora do take(200) da lista e conversas arquivadas. Retorna null se não existe;
 * quem não é da org leva o erro do requireAuth (isolamento multi-tenant).
 */
export const getConversationById = query({
  args: { conversationId: v.id("conversations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return null;
    if (!(await isActiveMemberOf(ctx, conversation.organizationId))) return null;

    const me = await requireAuth(ctx, conversation.organizationId);
    if (seesNoCustomerWork(me)) return null;

    const lead = await getLeadRef(ctx.db, conversation.leadId);
    // Carteira por responsável: fora da carteira = mesmo `null` de "não existe" (nada mais é lido).
    if (!(await canAccessConversation(ctx, me, conversation, lead))) return null;
    const [contact, assignee, extrasMap] = await Promise.all([
      lead?.contactId ? ctx.db.get(lead.contactId) : null,
      lead?.assignedTo ? ctx.db.get(lead.assignedTo) : null,
      inboxRowExtras(ctx, [conversation]),
    ]);

    const aiCtx = await loadAiModeContext(ctx, conversation.organizationId);
    const aiMode = listAiMode({ ...aiCtx, conversation, lead, contact });

    return {
      ...conversation,
      kind: conversation.kind ?? "direct",
      // Tipo de contato (PR1): o contato manda; sem contato, o espelho da conversa.
      contactRelation: effectiveRelation(contact, conversation),
      lead,
      contact,
      assignee: assignee ? colleagueCard(assignee) : null,
      aiMode,
      aiAttending: aiMode === null ? null : aiMode !== "off",
      // Nome de quem respondeu, para o selo da espera (`lib/humanHold`); só existe quando a resposta veio do app.
      ...(await humanHoldAuthor(ctx, conversation)),
      ...autoReturnView(aiCtx.org, conversation),
      ...extrasMap.get(conversation._id)!,
    };
  },
});

/**
 * Presença do contato ("digitando…") de UMA conversa — fase 4b.
 *
 * Lê só a linha de `conversationRuntime` (e a membership): não lê o doc da
 * conversa, então só reexecuta quando a presença muda, e a mudança de presença
 * não reexecuta mais a lista/thread. Isolamento pelo `organizationId` da
 * própria linha; não-membro recebe null. Sem `Date.now()`: o TTL de 12 s é
 * aplicado no cliente.
 */
export const getConversationPresence = query({
  args: { conversationId: v.id("conversations") },
  returns: v.union(
    v.null(),
    v.object({
      state: v.union(v.literal("composing"), v.literal("paused")),
      at: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const runtime = await getRuntime(ctx, args.conversationId);
    if (!runtime?.contactPresence) return null;
    // Mesmas leituras do `isActiveMemberOf` (userId + membership), mas com o doc do membro em mãos.
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const me = await getActiveMembership(ctx, runtime.organizationId, userId);
    if (!me) return null;
    if (seesNoCustomerWork(me)) return null;
    // Carteira por responsável: o doc da conversa só é lido para o membro RESTRITO (para os
    // demais a query segue sem depender dele, ver a reatividade acima).
    const scope = await loadMemberScope(ctx, me);
    if (!(await canSeeConversationId(ctx, scope, args.conversationId))) return null;
    const { state, at } = runtime.contactPresence;
    return { state, at };
  },
});

/**
 * "Digitando…" das conversas da org para a LISTA do inbox (uma assinatura por
 * coluna, cruzada no cliente por `conversationId`).
 *
 * Custo: lê só as linhas de `conversationRuntime` da org com presença depois
 * de `since` (índice `by_organization_and_presence_at`, `take(MAX)`), nunca a
 * tabela inteira nem o doc da conversa — então não reexecuta a lista e só roda
 * de novo quando uma dessas poucas linhas muda. `since` vem do cliente (query
 * não usa `Date.now()`): ele o mantém estável por alguns minutos para não
 * trocar a assinatura a cada tecla. O TTL de 12 s é aplicado no cliente sobre
 * `at`. Mesma visibilidade da lista (`getConversations`): qualquer membro ativo
 * da org; de outra org vem erro do `requireAuth`.
 */
export const getTypingConversations = query({
  args: { organizationId: v.id("organizations"), since: v.number() },
  returns: v.array(v.object({ conversationId: v.id("conversations"), at: v.number() })),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    if (seesNoCustomerWork(me)) return [];
    const scope = await loadMemberScope(ctx, me);
    const rows = await ctx.db
      .query("conversationRuntime")
      .withIndex("by_organization_and_presence_at", (q) =>
        q.eq("organizationId", args.organizationId).gt("contactPresence.at", args.since)
      )
      .order("desc")
      .take(TYPING_SCAN_CAP);
    const out: { conversationId: Id<"conversations">; at: number }[] = [];
    for (const row of rows) {
      if (row.contactPresence?.state === "composing") {
        // Carteira por responsável: só o restrito lê a conversa de cada linha (≤ TYPING_SCAN_CAP).
        if (!(await canSeeConversationId(ctx, scope, row.conversationId))) continue;
        out.push({ conversationId: row.conversationId, at: row.contactPresence.at });
      }
    }
    return out;
  },
});

const TYPING_SCAN_CAP = 50;

// Get messages for conversation — as `limit` mais RECENTES (default 50, teto
// 500), devolvidas em ordem ASC (mais antiga primeiro), como sempre. Antes era
// `take(500)` ASC, que numa conversa com mais de 500 mensagens trazia as 500
// mais ANTIGAS. A REST usa `internalGetMessages`, não esta.
export const getMessages = query({
  args: {
    conversationId: v.id("conversations"),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return [];
    if (!(await isActiveMemberOf(ctx, conversation.organizationId))) return [];

    const me = await requireAuth(ctx, conversation.organizationId);
    if (seesNoCustomerWork(me)) return [];
    // Carteira por responsável: ANTES de ler qualquer mensagem (e de gerar URL de anexo).
    if (!(await canAccessConversation(ctx, me, conversation))) return [];

    const limit = clampLimit(args.limit, MESSAGES_DEFAULT_LIMIT, MESSAGES_MAX_LIMIT);
    const messages = (
      await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", args.conversationId))
        .order("desc")
        .take(limit)
    ).reverse();

    // Batch fetch sender info
    const senderMap = colleagueCards(await batchGet(ctx.db, messages.map(m => m.senderId)));
    // Grupo: o autor é um MEMBRO, não um membro da equipe. `senderName` vem do
    // PushName e já viaja no doc; o contato só existe quando o telefone dele
    // já era conhecido (D3).
    const senderContactMap = await batchGet(ctx.db, messages.map(m => m.senderContactId));

    // Batch fetch attachment files
    const allAttachmentIds = messages.flatMap(m => m.attachments ?? []);
    const attachmentFileMap = await batchGet(ctx.db, allAttachmentIds);

    // Generate URLs for attachment files
    const attachmentUrlMap = new Map<string, string | null>();
    await Promise.all(
      Array.from(attachmentFileMap.entries()).map(async ([id, file]) => {
        const url = await ctx.storage.getUrl(file.storageId);
        attachmentUrlMap.set(id, url);
      })
    );

    const messagesWithSenders = messages.map(message => {
      const attachmentFiles = (message.attachments ?? []).map(fileId => {
        const file = attachmentFileMap.get(fileId);
        if (!file) return null;
        return {
          _id: file._id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          url: attachmentUrlMap.get(fileId) ?? null,
          // Dimensões da imagem (quando gravadas): a bolha reserva o espaço.
          ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
        };
      }).filter(Boolean);

      // `searchNorm` é só para o índice de busca: não viaja para o cliente.
      const { searchNorm: _searchNorm, ...messageFields } = message;
      // "Tentar novamente": o que a UI precisa para decidir o botão (só em saída
      // que falhou ou que o bridge está reenviando sozinho). lib/messageRetry.
      const deliveryRetry = deliveryRetryInfo(message);
      return {
        ...messageFields,
        sender: message.senderId ? senderMap.get(message.senderId) ?? null : null,
        senderContact: message.senderContactId
          ? senderContactMap.get(message.senderContactId) ?? null
          : null,
        attachmentFiles,
        ...(deliveryRetry ? { deliveryRetry } : {}),
      };
    });

    return messagesWithSenders;
  },
});

// Full-text search across the org's messages (busca do inbox). O recorte por
// data é aplicado em código — search index não suporta range em createdAt.
export const searchMessages = query({
  args: {
    organizationId: v.id("organizations"),
    searchQuery: v.string(),
    conversationId: v.optional(v.id("conversations")),
    dateFrom: v.optional(v.number()),
    dateTo: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      _id: v.id("messages"),
      conversationId: v.id("conversations"),
      content: v.string(),
      contentType: v.union(
        v.literal("text"),
        v.literal("image"),
        v.literal("file"),
        v.literal("audio")
      ),
      direction: v.union(v.literal("inbound"), v.literal("outbound"), v.literal("internal")),
      isInternal: v.boolean(),
      createdAt: v.number(),
      channel: v.string(),
      contactName: v.string(),
      // Texto de onde o termo foi encontrado (conteúdo, transcrição de voz ou
      // leitura da imagem).
      snippetText: v.string(),
      matchedTranscript: v.boolean(),
      matchedImage: v.boolean(),
      // Como o thread desenha a mensagem: bolha comum, rascunho da IA
      // (`metadata.aiDraft`, cartão de revisão) ou evento de transferência de
      // setor. A pesquisa dentro da conversa só salta para bolhas.
      kind: v.optional(v.union(v.literal("message"), v.literal("ai_draft"), v.literal("transfer"))),
    })
  ),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    if (seesNoCustomerWork(me)) return [];

    const term = args.searchQuery.trim();
    if (term.length < 2) return [];

    // Carteira por responsável. Busca dentro de UMA conversa: fora da carteira = `[]` (mesmo
    // resultado de conversa inexistente), antes de tocar o índice de busca.
    const scope = await loadMemberScope(ctx, me);
    if (args.conversationId && !(await canSeeConversationId(ctx, scope, args.conversationId))) return [];

    // Busca mais que o limite exibido para o filtro de data ainda ter material.
    // Sem acento (07/11/2026): `search_norm` (o `searchNorm` dobrado de conteúdo +
    // transcrição + leitura da imagem) com o termo dobrado. Os três índices
    // antigos (texto, transcrição, leitura da imagem) continuam com o termo cru:
    // mensagem gravada antes do campo (sem backfill) ainda é achada quando o
    // termo é digitado como está no texto.
    const foldedTerm = foldForSearch(term);
    const [normHits, contentHits, transcriptHits, imageHits] = await Promise.all([
      ctx.db
        .query("messages")
        .withSearchIndex("search_norm", (q) => {
          const scoped = q.search("searchNorm", foldedTerm).eq("organizationId", args.organizationId);
          return args.conversationId ? scoped.eq("conversationId", args.conversationId) : scoped;
        })
        .take(150),
      ctx.db
        .query("messages")
        .withSearchIndex("search_content", (q) => {
          const scoped = q.search("content", term).eq("organizationId", args.organizationId);
          return args.conversationId ? scoped.eq("conversationId", args.conversationId) : scoped;
        })
        .take(150),
      ctx.db
        .query("messages")
        .withSearchIndex("search_transcript", (q) => {
          const scoped = q
            .search("transcriptText", term)
            .eq("organizationId", args.organizationId);
          return args.conversationId ? scoped.eq("conversationId", args.conversationId) : scoped;
        })
        .take(150),
      ctx.db
        .query("messages")
        .withSearchIndex("search_image", (q) => {
          const scoped = q
            .search("imageDescription", term)
            .eq("organizationId", args.organizationId);
          return args.conversationId ? scoped.eq("conversationId", args.conversationId) : scoped;
        })
        .take(150),
    ]);

    const transcriptIds = new Set(transcriptHits.map((m) => m._id));
    const imageIds = new Set(imageHits.map((m) => m._id));
    const seen = new Set<string>();
    let results = [...normHits, ...contentHits, ...transcriptHits, ...imageHits].filter((m) => {
      if (seen.has(m._id)) return false;
      seen.add(m._id);
      return true;
    });
    // Relevância não é comparável entre índices — ordena por data (padrão de chat).
    results.sort((a, b) => b.createdAt - a.createdAt);

    if (args.dateFrom !== undefined) {
      results = results.filter((m) => m.createdAt >= args.dateFrom!);
    }
    if (args.dateTo !== undefined) {
      results = results.filter((m) => m.createdAt <= args.dateTo!);
    }
    // Carteira por responsável, busca na org inteira: o índice de busca não tem número nem
    // responsável, então os acertos de conversas fora da carteira saem AQUI, antes do corte de 50
    // (as 50 vêm só dos visíveis entre os lidos). Limitação aceita: a revocação continua limitada
    // aos 150 acertos de cada índice — numa org grande o restrito pode achar menos que 50 mesmo
    // havendo mais na carteira dele.
    let scopedConvMap: Map<string, any> | null = null;
    if (!scope.all && !args.conversationId) {
      scopedConvMap = await batchGet(ctx.db, results.map((m) => m.conversationId));
      const visible = await filterVisibleConversations(
        ctx,
        scope,
        Array.from(scopedConvMap.values()) as Doc<"conversations">[]
      );
      const visibleIds = new Set<string>(visible.map((c) => c._id));
      results = results.filter((m) => visibleIds.has(m.conversationId));
    }
    const top = results.slice(0, 50);

    const convMap = scopedConvMap
      ? new Map(top.map((m) => [m.conversationId as string, scopedConvMap!.get(m.conversationId)]))
      : await batchGet(ctx.db, top.map((m) => m.conversationId));
    const conversationsFound = Array.from(convMap.values());
    const leadMap = await batchGet(ctx.db, conversationsFound.map((c: any) => c?.leadId));
    const leadsFound = Array.from(leadMap.values());
    const contactMap = await batchGet(ctx.db, leadsFound.map((l: any) => l?.contactId));
    // Conversa de grupo não tem contato: a coluna "de quem" mostra o nome da
    // SALA, senão a linha do resultado apareceria em branco.
    // Fase 4c: o nome da sala vem da conversa (`groupSubject`); o doc do grupo
    // (com `participants`) só é lido para conversa ainda sem o campo.
    const denormRead = inboxDenormReadEnabled();
    const groupMap = await batchGet(
      ctx.db,
      conversationsFound.map((c: any) =>
        c && (!denormRead || c.groupSubject === undefined) ? c.groupChatId : undefined
      )
    );

    return top.map((m) => {
      const conv = convMap.get(m.conversationId);
      const lead = conv?.leadId ? leadMap.get(conv.leadId) : null;
      const contact = lead?.contactId ? contactMap.get(lead.contactId) : null;
      const groupSubject =
        denormRead && conv?.groupSubject !== undefined
          ? conv.groupSubject
          : conv?.groupChatId
            ? groupMap.get(conv.groupChatId)?.subject
            : undefined;
      const contactName = contact
        ? `${contact.firstName ?? ""} ${contact.lastName ?? ""}`.trim()
        : groupSubject ?? "";
      // De onde veio o termo (o trecho mostra esse texto): comparação sem
      // acento; o índice que achou vale quando a palavra só casou por prefixo.
      const contentMatches = foldedIncludesAllWords(m.content, foldedTerm);
      const matchedTranscript =
        !contentMatches &&
        !!m.transcriptText &&
        (transcriptIds.has(m._id) || foldedIncludesAllWords(m.transcriptText, foldedTerm));
      const matchedImage =
        !contentMatches &&
        !matchedTranscript &&
        !!m.imageDescription &&
        (imageIds.has(m._id) || foldedIncludesAllWords(m.imageDescription, foldedTerm));
      return {
        _id: m._id,
        conversationId: m.conversationId,
        content: m.content,
        contentType: m.contentType,
        direction: m.direction,
        isInternal: m.isInternal,
        createdAt: m.createdAt,
        channel: conv?.channel ?? "internal",
        contactName: contactName || lead?.name || "Contato",
        snippetText: matchedTranscript
          ? m.transcriptText!
          : matchedImage
            ? m.imageDescription!
            : m.content,
        matchedTranscript,
        matchedImage,
        kind: messageRenderKind(m.metadata),
      };
    });
  },
});

/** Toda palavra do termo (já dobrado) aparece no texto dobrado. */
function foldedIncludesAllWords(text: string, foldedTerm: string): boolean {
  const haystack = foldForSearch(text);
  const words = foldedTerm.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => haystack.includes(w));
}

/** Espelho de `ConversationThread`: transferência e rascunho da IA não são bolha. */
function messageRenderKind(metadata: unknown): "message" | "ai_draft" | "transfer" {
  const meta = (metadata ?? {}) as { kind?: unknown; transfer?: unknown; aiDraft?: { status?: unknown } };
  if (meta.kind === "transfer" && meta.transfer) return "transfer";
  if (meta.aiDraft && typeof meta.aiDraft.status === "string") return "ai_draft";
  return "message";
}

// Busca de Conversas por CONTATO (seção "Contatos", acima das mensagens).
// 1) Termo com cara de telefone (8+ dígitos): normaliza pela porta única
//    (`normalizeCampaignPhone` + DDI padrão da org) e acha por igualdade
//    (`findContactsByPhoneCandidates`: phone/whatsappNumber, variante do 9º
//    dígito). 2) Índice `search_contacts` (o `searchText` de `lib/searchText.ts`;
//    o último termo casa por prefixo). Ordem: telefone exato, depois quem casou
//    pela identidade (nome, e-mail, telefone, empresa, @), depois o resto
//    (só cidade/bio/setor). Por contato, sequencialmente: leads mais RECENTES
//    (`by_contact` desc — o ingest liga a conversa nova ao lead mais novo) e
//    as conversas mais recentes de cada lead (`by_lead` desc); para ao juntar
//    30 linhas. Teto: 20 contatos × 5 leads × 5 conversas.
// Grupos ficam de fora: `groupChats.search_name` é filtrado por sala, não por
// org, e não há índice barato do nome da sala na conversa.
// Mesmo gate de `getConversations`/`searchMessages` (`requireAuth`): quem vê a
// lista vê estes resultados, quem não é membro ativo leva o mesmo erro.
const CONTACT_SEARCH_CONTACTS = 20;
const CONTACT_SEARCH_LEADS_PER_CONTACT = 5;
const CONTACT_SEARCH_CONVERSATIONS_PER_LEAD = 5;
const CONTACT_SEARCH_MAX_RESULTS = 30;

export const searchConversationsByContact = query({
  args: {
    organizationId: v.id("organizations"),
    searchQuery: v.string(),
  },
  returns: v.array(
    v.object({
      conversationId: v.id("conversations"),
      contactId: v.id("contacts"),
      contactName: v.string(),
      // Contato sem nome: @ do Instagram, senão título do lead.
      fallbackName: v.union(v.string(), v.null()),
      // Só os 4 últimos dígitos (linha sem nome ainda se distingue).
      phoneSuffix: v.union(v.string(), v.null()),
      channel: v.string(),
      lastMessageAt: v.union(v.number(), v.null()),
      lastMessagePreview: v.union(v.string(), v.null()),
      lastMessageDirection: v.union(v.string(), v.null()),
      lastMessageContentType: v.union(v.string(), v.null()),
      lastMessageBridgeType: v.union(v.string(), v.null()),
      lastMessageRevoked: v.boolean(),
      unreadCount: v.number(),
      archived: v.boolean(),
      isGroup: v.literal(false),
      // Foto exibida do contato (já vem no doc lido; sem leitura nova).
      avatarUrl: v.optional(v.string()),
    })
  ),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    if (seesNoCustomerWork(me)) return [];
    const term = args.searchQuery.trim();
    if (term.length < 2) return [];
    const scope = await loadMemberScope(ctx, me);

    let exactPhone: Doc<"contacts">[] = [];
    if (phoneLikeDigits(term)) {
      const org = await ctx.db.get(args.organizationId);
      const normalized = normalizeCampaignPhone(term, resolveDefaultCountry(org?.settings));
      if (normalized.ok) {
        exactPhone = await findContactsByPhoneCandidates(ctx, args.organizationId, normalized.phone);
      }
    }
    const searched = await searchContactsByText(ctx, args.organizationId, term, CONTACT_SEARCH_CONTACTS);
    const contacts = rankContacts(exactPhone, searched, (c) => matchesIdentity(c, term))
      .filter((c) => c.organizationId === args.organizationId)
      .slice(0, CONTACT_SEARCH_CONTACTS);

    const rows: { contact: Doc<"contacts">; lead: Doc<"leads">; conversation: Doc<"conversations"> }[] = [];
    const seen = new Set<string>();
    for (const contact of contacts) {
      if (rows.length >= CONTACT_SEARCH_MAX_RESULTS) break;
      const leads = await ctx.db
        .query("leads")
        .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
        .order("desc")
        .take(CONTACT_SEARCH_LEADS_PER_CONTACT);
      const perContact: typeof rows = [];
      for (const lead of leads) {
        if (lead.organizationId !== args.organizationId) continue;
        const conversations = await ctx.db
          .query("conversations")
          .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
          .order("desc")
          .take(CONTACT_SEARCH_CONVERSATIONS_PER_LEAD);
        for (const conversation of conversations) {
          if (conversation.organizationId !== args.organizationId) continue;
          if (conversation.kind === "group") continue;
          if (seen.has(conversation._id)) continue;
          // Carteira por responsável: conversa fora da carteira não entra (o lead já está em mãos,
          // sem leitura nova); contato sem nenhuma conversa visível não aparece.
          if (!(await canSeeConversationDoc(ctx, scope, conversation, lead))) continue;
          seen.add(conversation._id);
          perContact.push({ contact, lead, conversation });
        }
      }
      // Dentro do contato, última mensagem primeiro.
      perContact.sort(
        (a, b) =>
          (b.conversation.lastMessageAt ?? b.conversation.createdAt) -
          (a.conversation.lastMessageAt ?? a.conversation.createdAt)
      );
      rows.push(...perContact);
    }
    const top = rows.slice(0, CONTACT_SEARCH_MAX_RESULTS);

    const extras = await inboxRowExtras(ctx, top.map((r) => r.conversation));
    return top.map(({ contact, lead, conversation }) => {
      const extra = extras.get(conversation._id)!;
      const digits = (contact.phone ?? contact.whatsappNumber ?? "").replace(/\D/g, "");
      return {
        conversationId: conversation._id,
        contactId: contact._id,
        contactName: `${contact.firstName ?? ""} ${contact.lastName ?? ""}`.trim(),
        fallbackName: contactFallbackName(contact, lead.title),
        phoneSuffix: digits.length >= 4 ? digits.slice(-4) : null,
        channel: conversation.channel,
        lastMessageAt: conversation.lastMessageAt ?? null,
        lastMessagePreview: extra.lastMessagePreview,
        lastMessageDirection: extra.lastMessageDirection,
        lastMessageContentType: extra.lastMessageContentType,
        lastMessageBridgeType: extra.lastMessageBridgeType,
        lastMessageRevoked: extra.lastMessageRevoked,
        unreadCount: conversation.unreadCount ?? 0,
        archived: !!conversation.archivedAt,
        isGroup: false as const,
        ...(contact.avatarUrl ? { avatarUrl: contact.avatarUrl } : {}),
      };
    });
  },
});

// ── Arquivar conversa + etiquetas ──

export const setConversationArchived = mutation({
  args: { conversationId: v.id("conversations"), archived: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);
    await setConversationArchivedCore(ctx, conversation, args.archived, member._id);
    return null;
  },
});

/**
 * Núcleo de arquivar/desarquivar (sem sessão; o chamador autorizou `inbox:reply` e a carteira).
 * App (`setConversationArchived`) e REST (`restInbox.internalRestSetArchived`).
 */
export async function setConversationArchivedCore(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  archived: boolean,
  byMemberId: Id<"teamMembers">
): Promise<void> {
  // Desarquivar uma sala de grupo é RETOMAR o acompanhamento, decisão de
  // `settings:manage` ("Acompanhar" no painel de canais). Deixar `inbox:reply`
  // desfazer isso devolvia ao inbox uma conversa meio-viva: visível, com
  // composer, mas com o grupo desmarcado.
  if (!archived && conversation.kind === "group") {
    await assertGroupConversationSendable(ctx, conversation);
  }
  const now = Date.now();
  await ctx.db.patch(conversation._id, {
    archivedAt: archived ? now : undefined,
    // Arquivar = dar a conversa por lida: zera o contador (badge e teto de
    // `getInboxUnreadCount`). Desarquivar NÃO restaura o contador.
    ...(archived ? { ...unreadFields(0), lastReadAt: now } : {}),
    updatedAt: now,
  });
  // Webhook `conversation.archived`/`unarchived` (frente M): app e REST passam pelo mesmo núcleo.
  if ((conversation.archivedAt !== undefined) !== archived) {
    await emitConversationArchived(ctx, { conversation, archived, byMemberId });
  }
}

// Exclui uma conversa SEM lead (leadId ausente ou apontando para lead já
// apagado — legado/teste de integração). Conversa com lead existente sai pela
// exclusão do lead; sala de grupo, pela exclusão do canal.
export const deleteOrphanConversation = mutation({
  args: { conversationId: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "leads", "full");
    await assertConversationAccess(ctx, member, conversation);
    if (conversation.kind === "group") {
      throw new Error("Sala de grupo não é excluída por aqui");
    }
    if (conversation.leadId) {
      const lead = await ctx.db.get(conversation.leadId);
      if (lead) throw new Error("A conversa tem lead: exclua o lead");
    }
    await hardDeleteOrphanConversation(ctx, {
      conversation,
      actorId: member._id,
      actorType: "human",
    });
    return null;
  },
});

export const internalContinueOrphanDelete = internalMutation({
  args: { conversationId: v.id("conversations"), leadId: v.optional(v.id("leads")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await continueOrphanConversationDelete(ctx, args.conversationId, args.leadId);
    return null;
  },
});

/**
 * Ops: limpa conversas órfãs de UMA org (lead inexistente/ausente). `dryRun`
 * (default TRUE) só relata. Recusa id de outra org, grupo e conversa cujo lead
 * existe; usa o mesmo núcleo de `deleteOrphanConversation`. Sem PII na saída.
 *
 *   npx convex run conversations:internalDeleteOrphanConversations '{"organizationId":"<org>","conversationIds":["<id>"]}'
 *   npx convex run conversations:internalDeleteOrphanConversations '{"organizationId":"<org>","conversationIds":["<id>"],"dryRun":false}'
 */
export const internalDeleteOrphanConversations = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    conversationIds: v.array(v.id("conversations")),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    deleted: v.array(v.id("conversations")),
    skipped: v.array(v.object({ conversationId: v.id("conversations"), reason: v.string() })),
  }),
  handler: async (ctx, args) => {
    if (args.conversationIds.length > 50) throw new Error("Máximo de 50 conversas por chamada");
    const dryRun = args.dryRun !== false;
    const deleted: Id<"conversations">[] = [];
    const skipped: { conversationId: Id<"conversations">; reason: string }[] = [];
    for (const conversationId of args.conversationIds) {
      const conversation = await ctx.db.get(conversationId);
      if (!conversation) {
        skipped.push({ conversationId, reason: "não encontrada" });
      } else if (conversation.organizationId !== args.organizationId) {
        skipped.push({ conversationId, reason: "outra organização" });
      } else if (conversation.kind === "group") {
        skipped.push({ conversationId, reason: "grupo" });
      } else if (conversation.leadId && (await ctx.db.get(conversation.leadId))) {
        skipped.push({ conversationId, reason: "lead existe" });
      } else {
        deleted.push(conversationId);
        if (!dryRun) {
          await hardDeleteOrphanConversation(ctx, { conversation, actorType: "system" });
        }
      }
    }
    return { dryRun, deleted, skipped };
  },
});

export const bulkSetConversationsArchived = mutation({
  args: {
    organizationId: v.id("organizations"),
    conversationIds: v.array(v.id("conversations")),
    archived: v.boolean(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const scope = await loadMemberScope(ctx, member);
    const now = Date.now();
    let changed = 0;
    for (const conversationId of args.conversationIds) {
      const conversation = await ctx.db.get(conversationId);
      if (!conversation || conversation.organizationId !== args.organizationId) continue;
      // Carteira por responsável: fora da carteira é pulada em silêncio, como um id de outra org.
      if (!(await canSeeConversationDoc(ctx, scope, conversation))) continue;
      // Mesmo motivo do `setConversationArchived`: desarquivar sala de grupo é
      // retomar o acompanhamento. Aqui a linha ruim é PULADA (uma ação em lote
      // não pode morrer por causa de um item).
      if (!args.archived && conversation.kind === "group") {
        try {
          await assertGroupConversationSendable(ctx, conversation);
        } catch {
          continue;
        }
      }
      await ctx.db.patch(conversationId, {
        archivedAt: args.archived ? now : undefined,
        // Mesma regra do `setConversationArchived`: arquivar zera o contador.
        ...(args.archived ? { ...unreadFields(0), lastReadAt: now } : {}),
        updatedAt: now,
      });
      if ((conversation.archivedAt !== undefined) !== args.archived) {
        await emitConversationArchived(ctx, { conversation, archived: args.archived, byMemberId: member._id });
      }
      changed++;
    }
    return changed;
  },
});

export const bulkApplyConversationLabel = mutation({
  args: {
    organizationId: v.id("organizations"),
    conversationIds: v.array(v.id("conversations")),
    labelId: v.id("conversationLabels"),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const label = await ctx.db.get(args.labelId);
    if (!label || label.organizationId !== args.organizationId) {
      throw new Error("Etiqueta não encontrada");
    }
    const scope = await loadMemberScope(ctx, member);
    const now = Date.now();
    let changed = 0;
    for (const conversationId of args.conversationIds) {
      const conversation = await ctx.db.get(conversationId);
      if (!conversation || conversation.organizationId !== args.organizationId) continue;
      // Carteira por responsável: fora da carteira é pulada em silêncio, como um id de outra org.
      if (!(await canSeeConversationDoc(ctx, scope, conversation))) continue;
      const current = conversation.labelIds ?? [];
      if (current.includes(args.labelId)) continue;
      await ctx.db.patch(conversationId, { labelIds: [...current, args.labelId], updatedAt: now });
      changed++;
    }
    return changed;
  },
});

export const listLabels = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      _id: v.id("conversationLabels"),
      name: v.string(),
      color: v.string(),
    })
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx, args.organizationId);
    const labels = await ctx.db
      .query("conversationLabels")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    labels.sort((a, b) => a.name.localeCompare(b.name));
    return labels.map((l) => ({ _id: l._id, name: l.name, color: l.color }));
  },
});

export const createLabel = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    color: v.string(),
  },
  returns: v.id("conversationLabels"),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const name = args.name.trim();
    if (!name || name.length > 30) throw new Error("Nome da etiqueta obrigatório (até 30 caracteres)");
    if (!/^#[0-9a-fA-F]{6}$/.test(args.color)) throw new Error("Cor inválida");
    const existing = await ctx.db
      .query("conversationLabels")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    if (existing.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Etiqueta "${name}" já existe`);
    }
    return await ctx.db.insert("conversationLabels", {
      organizationId: args.organizationId,
      name,
      color: args.color,
      createdAt: Date.now(),
    });
  },
});

export const deleteLabel = mutation({
  args: { labelId: v.id("conversationLabels") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const label = await ctx.db.get(args.labelId);
    if (!label) return null;
    await requirePermission(ctx, label.organizationId, "inbox", "reply");
    await ctx.db.delete(args.labelId);
    // Referências penduradas em conversations.labelIds são filtradas na leitura.
    return null;
  },
});

export const toggleConversationLabel = mutation({
  args: {
    conversationId: v.id("conversations"),
    labelId: v.id("conversationLabels"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);
    const label = await ctx.db.get(args.labelId);
    if (!label || label.organizationId !== conversation.organizationId) {
      throw new Error("Etiqueta não encontrada");
    }
    const current = conversation.labelIds ?? [];
    const next = current.includes(args.labelId)
      ? current.filter((id) => id !== args.labelId)
      : [...current, args.labelId];
    await ctx.db.patch(args.conversationId, { labelIds: next, updatedAt: Date.now() });
    return null;
  },
});

// Presença do contato (ChatPresence do bridge): telefone → contato → lead →
// conversa whatsapp. Contato desconhecido é no-op — presença nunca cria nada.
export const internalSetContactPresence = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    phone: v.string(),
    state: v.union(v.literal("composing"), v.literal("paused")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const contact = await ctx.db
      .query("contacts")
      .withIndex("by_organization_and_phone", (q) =>
        q.eq("organizationId", args.organizationId).eq("phone", args.phone)
      )
      .first();
    if (!contact) return null;

    const lead = await ctx.db
      .query("leads")
      .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
      .first();
    if (!lead || lead.organizationId !== args.organizationId) return null;

    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_lead_and_channel", (q) =>
        q.eq("leadId", lead._id).eq("channel", "whatsapp")
      )
      .first();
    if (!conversation) return null;

    // Fase 4b: presença vive em `conversationRuntime` — patch na conversa
    // reexecutaria a lista do inbox, o thread aberto e afins a cada "digitando".
    await upsertRuntime(
      ctx,
      { organizationId: conversation.organizationId, conversationId: conversation._id },
      { contactPresence: { state: args.state, at: Date.now() } }
    );
    return null;
  },
});

// Send message
export const sendMessage = mutation({
  args: {
    conversationId: v.id("conversations"),
    content: v.string(),
    contentType: v.optional(v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))),
    isInternal: v.optional(v.boolean()),
    attachments: v.optional(v.array(v.id("files"))),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
    replyToMessageId: v.optional(v.id("messages")),
    // Conversa de GRUPO: JIDs dos membros mencionados (LID ou telefone, como o
    // painel de membros os conhece) → `ContextInfo.MentionedJID` no envio.
    // O "@fulano" no texto é escolha de quem escreve; isto é o que faz o
    // WhatsApp destacar e notificar.
    mentions: v.optional(v.array(v.string())),
    // Tradução automática (F1): "auto" (padrão) | "off" (não traduzir esta) |
    // código (idioma de destino só desta mensagem). Sem o módulo, ignorado.
    language: v.optional(v.string()),
    // F3: o composer já traduziu — `content` é o texto traduzido e a mensagem
    // nasce `done`, sem desvio na porta.
    translation: v.optional(outboundTranslationArgValidator),
    // Aceite explícito de envio a número que o gateway disse NÃO ter WhatsApp
    // (`contacts.whatsappCheck`). Sem ele a mutation recusa com `NOT_ON_WHATSAPP:`.
    notOnWhatsappAck: v.optional(v.boolean()),
  },
  returns: v.id("messages"),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversation not found");

    const userMember = await requireAuth(ctx, conversation.organizationId);
    // Carteira por responsável. `replyToMessageId` não precisa de checagem própria:
    // `resolveReplyMeta` só aceita mensagem DESTA conversa (outra = citação descartada).
    await assertConversationAccess(ctx, userMember, conversation);
    // Modo leitura (B7): nota interna segue liberada; envio ao cliente não.
    if (!args.isInternal) await assertConversationSendAllowed(ctx, conversation);
    // Sala de grupo: as MESMAS guardas de `POST /api/v1/groups/send`
    // (acompanhado, não saímos, grupos ligados no número).
    await assertGroupConversationSendable(ctx, conversation);
    // Contato marcado "sem WhatsApp": avisar, não travar (aceite auditado).
    const notOnWhatsappAcked = args.isInternal
      ? false
      : await assertManualSendAllowed(ctx, conversation, args.notOnWhatsappAck, userMember);
    const attachedFiles = await assertAttachmentsInOrg(ctx, conversation.organizationId, args.attachments);
    // Carteira por responsável: o restrito só anexa o que subiu ou o que já está na carteira dele.
    const toStore = await takeAttachments(ctx, userMember, attachedFiles, { fileType: "message_attachment" });
    args = { ...args, attachments: args.attachments?.map(toStore) };
    const replyMeta = await resolveReplyMeta(ctx, conversation, args.replyToMessageId);

    // Menção só existe em grupo, e só vale para quem ESTÁ na sala: o JID entra
    // em `ContextInfo.MentionedJID` e notifica de verdade quem for citado.
    const mentions = await resolveGroupMentions(ctx, conversation, args.mentions);

    const now = Date.now();
    const translationInsert = await translationInsertFieldsFor(
      ctx,
      conversation,
      replyMeta ? { metadata: replyMeta } : {},
      args,
      now
    );

    // leadContact: actor (sendMessage: human, ou ai se agente; nota interna = nada)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: conversation.organizationId,
      conversationId: args.conversationId,
      ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
      direction: args.isInternal ? "internal" : "outbound",
      senderId: userMember._id,
      senderType: userMember.type === "ai" ? "ai" : "human",
      content: args.content,
      contentType: args.contentType || "text",
      attachments: args.attachments,
      isInternal: args.isInternal || false,
      mentionedUserIds: args.isInternal ? args.mentionedUserIds : undefined,
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
      ...translationInsert.fields,
      createdAt: now,
    }));
    if (notOnWhatsappAcked) await recordNotOnWhatsappAck(ctx, { messageId, member: userMember, now });
    if (translationInsert.untranslatedTarget) {
      await auditUntranslatedSend(ctx, {
        conversation,
        messageId,
        actor: userMember,
        targetLang: translationInsert.untranslatedTarget,
        now,
      });
    }

    // Link attachment files back to this message
    if (args.attachments && args.attachments.length > 0) {
      await Promise.all(
        args.attachments.map((fileId) =>
          ctx.db.patch(fileId, { messageId })
        )
      );
    }

    // Update conversation
    await ctx.db.patch(args.conversationId, {
      lastMessageAt: now,
      messageCount: conversation.messageCount + 1,
      updatedAt: now,
      ...(args.isInternal
        ? {}
        : firstResponsePatch(conversation, userMember.type === "ai" ? "ai" : "human", now)),
      // Respondido: some o "volta para a IA às HH:MM" (`lib/assumeIdle`).
      ...(args.isInternal ? {} : { aiAutoReturnAt: undefined }),
      ...(await lastMessagePatchForId(ctx, conversation, messageId)),
      ...(await metricsOutboundPatch(ctx, { conversation, senderType: userMember.type === "ai" ? "ai" : "human", at: now, isInternal: args.isInternal, author: outboundAuthor(userMember) })),
    });

    // Update lead activity
    const lead = await getLeadRef(ctx.db, conversation.leadId);
    if (lead) {
      await ctx.db.patch(lead._id, {
        lastActivityAt: now,
        updatedAt: now,
        conversationStatus: "active",
        // Carimbo de contato (lib/leadContact): nota interna não é contato.
        ...(args.isInternal ? {} : leadContactPatch(lead, { by: isAgentActor({ member: userMember }) ? "ai" : "human", at: now })),
        ...(await firstReplyPatch(ctx, { lead, at: now, isInternal: args.isInternal, author: outboundAuthor(userMember) })),
      });
    }

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: conversation.organizationId,
      entityType: "message",
      entityId: messageId,
      action: "create",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      metadata: {
        conversationId: args.conversationId,
        leadId: conversation.leadId,
        isInternal: args.isInternal,
      },
      description: buildAuditDescription({ action: "create", entityType: "message", metadata: { conversationId: args.conversationId, leadId: conversation.leadId, isInternal: args.isInternal } }),
      severity: "low",
      createdAt: now,
    });

    // Responder resolve os avisos de mensagem/transferência do próprio remetente.
    await resolveRepliedNotifications(ctx, { conversation, sender: userMember, isInternal: args.isInternal });

    // Log activity — a timeline é do LEAD; conversa de grupo (sem lead) fica
    // só no audit acima.
    if (conversation.leadId) {
      await ctx.db.insert("activities", {
        organizationId: conversation.organizationId,
        leadId: conversation.leadId,
        type: "message_sent",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        content: args.isInternal ? "Internal note added" : `Message sent via ${conversation.channel}`,
        metadata: { conversationId: args.conversationId, isInternal: args.isInternal },
        createdAt: now,
      });
    }

    // Trigger webhooks
    if (!args.isInternal) {
      // Sala de grupo tem evento próprio (simétrico ao `group.message.received`):
      // `message.sent` continua exclusivo do 1 a 1, sempre com `leadId`.
      await scheduleWebhookEvent(ctx, {
        organizationId: conversation.organizationId,
        event: conversation.kind === "group" ? "group.message.sent" : "message.sent",
        payload: {
          messageId,
          conversationId: args.conversationId,
          ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
          ...(conversation.kind === "group" ? { kind: "group" } : {}),
          channel: conversation.channel,
          senderType: userMember.type === "ai" ? "ai" : "human",
          senderId: userMember._id,
        },
      });
    }

    // Real channel dispatch (paced per conversation); channel gate lives in the port
    if (!args.isInternal) {
      await scheduleOutboundDispatch(ctx, conversation, messageId);
    }

    // "Só classificar": a fala HUMANA da equipe também arma o turno (porta única; sai cedo sem escrever).
    if (userMember.type !== "ai") {
      await maybeScheduleClassifyOnTeamMessage(ctx, { conversation, messageId, isInternal: args.isInternal });
    }
    // Painel v2 (PR-3): responder é assumir o repasse pendente (env HANDOFF_ACCEPT_ON_REPLY; regra em lib/handoffOnReply).
    if (userMember.type === "human") await maybeAcceptHandoffOnReply(ctx, { conversation, via: "reply_app", at: now, senderMemberId: userMember._id, isInternal: args.isInternal, lead });
    // Resposta humana: a IA espera (opção da conta; regra em lib/humanHold). Depois do aceite: pausa dele não encurta.
    if (userMember.type === "human") await noteHumanReply(ctx, { conversation, via: "app", at: now, senderMemberId: userMember._id, isInternal: args.isInternal, lead });

    // Agenda v2 (C1): confirmação de horário escrita por um HUMANO (gancho; custo zero sem pré-filtro positivo).
    await maybeScheduleConfirmationInterpretation(ctx, { organizationId: conversation.organizationId, conversationId: args.conversationId, messageId, content: args.content, contentType: args.contentType, sentAt: now, now, isInternal: args.isInternal, senderIsAi: userMember.type === "ai", isGroup: conversation.kind === "group", contactRelation: conversation.contactRelation, previous: { direction: conversation.lastMessageDirection, preview: conversation.lastMessagePreview, at: conversation.lastMessagePreviewAt ?? conversation.lastMessageAt } });

    // Nota de voz do TIME (ou da IA) também é transcrita: o atendente e os
    // colegas leem o que foi dito em vez de "[áudio enviado]". Mesmo gate do
    // áudio do cliente (toggle do canal OU atendente ativo), decidido na action.
    await scheduleAudioTranscription(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      isInternal: args.isInternal,
    });

    // PDF que a equipe mandou: o texto é lido (sem LLM) para a IA saber o que foi
    // enviado; nunca acorda a IA (porta única, `lib/mediaEnrichment`).
    await schedulePdfRead(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      isInternal: args.isInternal,
    });

    return messageId;
  },
});

// Forward an existing message into another conversation as a fresh outbound
// message. Copies content/contentType/attachments and stamps metadata.forwarded.
// Attachment file rows are DUPLICATED (files.messageId is 1:1 — re-pointing the
// originals would orphan them from the source message); the copies share the same
// storageId, so no bytes are re-uploaded. Requires inbox "reply"; the target
// conversation must belong to the same organization as the source message.
//
// O blob compartilhado tinha um efeito colateral: excluir um dos lados (cascata
// de lead ou botão de excluir arquivo) apagava o blob e deixava a outra cópia
// apontando para o vazio. A correção NÃO está aqui — a duplicação de linhas
// continua sendo o modelo — e sim em `lib/fileRefs.ts`: quem apaga arquivo só
// chama `ctx.storage.delete` quando nenhuma outra linha de `files` referencia
// aquele `storageId`.
export const forwardMessage = mutation({
  args: {
    messageId: v.id("messages"),
    targetConversationId: v.id("conversations"),
    // Aceite de envio a número sem WhatsApp confirmado (`NOT_ON_WHATSAPP:` sem ele).
    notOnWhatsappAck: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const source = await ctx.db.get(args.messageId);
    if (!source) throw new Error("Message not found");

    const target = await ctx.db.get(args.targetConversationId);
    if (!target) throw new Error("Conversation not found");

    const member = await requirePermission(ctx, source.organizationId, "inbox", "reply");
    if (target.organizationId !== source.organizationId) {
      throw new Error("Conversa de destino pertence a outra organização");
    }
    // Carteira por responsável: a ORIGEM e o DESTINO precisam estar na carteira (um escopo só).
    const scope = await loadMemberScope(ctx, member);
    if (!(await canSeeConversationId(ctx, scope, source.conversationId))) {
      throw new ConvexError(MESSAGE_NOT_FOUND);
    }
    await assertConversationVisible(ctx, scope, target);
    // Encaminhar é UM clique, sem confirmação, a partir de uma lista de nomes.
    // Uma sala de grupo nessa lista é o comprovante de Pix do cliente publicado
    // para dezenas de terceiros. Quem quer mandar algo num grupo abre a sala e
    // escreve lá (review de correção nº 1).
    if (target.kind === "group") {
      throw new Error(
        "Não é possível encaminhar para um grupo — abra a sala e envie a mensagem por lá"
      );
    }
    // Encaminhar DE uma sala de grupo para o 1 a 1 é igualmente um vazamento:
    // o que dezenas de terceiros escreveram não viaja para fora por um clique.
    const sourceConversation = await ctx.db.get(source.conversationId);
    if (sourceConversation?.kind === "group") {
      throw new Error("Não é possível encaminhar uma mensagem de grupo");
    }

    // Modo leitura (B7): encaminhar é envio ao cliente.
    await assertConversationSendAllowed(ctx, target);
    const notOnWhatsappAcked = await assertManualSendAllowed(ctx, target, args.notOnWhatsappAck, member);
    const now = Date.now();

    // Duplicate the attachment file rows so the forwarded copy owns its own
    // files.messageId links while sharing the underlying storageId.
    let attachments: Id<"files">[] | undefined;
    if (source.attachments && source.attachments.length > 0) {
      const sourceFileMap = await batchGet(ctx.db, source.attachments);
      const copies: Id<"files">[] = [];
      for (const fileId of source.attachments) {
        const file = sourceFileMap.get(fileId);
        if (!file) continue;
        const copyId = await insertFileRow(ctx, {
          organizationId: target.organizationId,
          storageId: file.storageId,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          fileType: "message_attachment",
          ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
          createdAt: now,
        });
        copies.push(copyId);
      }
      attachments = copies.length > 0 ? copies : undefined;
    }

    // Áudio já transcrito: a cópia leva a transcrição junto (mesmo blob, mesmo
    // texto) em vez de mandar o Whisper ouvir de novo.
    const sourceTranscription = source.metadata?.transcription as
      | { status?: string; text?: string }
      | undefined;
    const carriesTranscript =
      source.contentType === "audio" && sourceTranscription?.status === "done";

    // leadContact: via-applyOutbound (forwardMessage: human, ou ai se agente)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: target.organizationId,
      conversationId: target._id,
      leadId: target.leadId,
      direction: "outbound",
      senderId: member._id,
      senderType: member.type === "ai" ? "ai" : "human",
      content: source.content,
      contentType: source.contentType,
      attachments,
      isInternal: false,
      metadata: {
        forwarded: true,
        forwardedFromMessageId: source._id,
        ...(carriesTranscript ? { transcription: sourceTranscription } : {}),
      },
      ...(carriesTranscript && source.transcriptText
        ? { transcriptText: source.transcriptText }
        : {}),
      createdAt: now,
    }));

    // Link the duplicated files back to the new message.
    if (attachments && attachments.length > 0) {
      await Promise.all(attachments.map((fileId) => ctx.db.patch(fileId, { messageId })));
    }

    if (notOnWhatsappAcked) await recordNotOnWhatsappAck(ctx, { messageId, member, now });
    await applyOutboundMessageSideEffects(ctx, {
      conversation: target,
      member,
      messageId,
      now,
      humanReply: true,
      contact: isAgentActor({ member }) ? "ai" : "human",
    });
    // "Só classificar": encaminhar a um cliente é fala da equipe (1:1; grupo sai na porta).
    if (member.type !== "ai") await maybeScheduleClassifyOnTeamMessage(ctx, { conversation: target, messageId });

    if (!carriesTranscript) {
      await scheduleAudioTranscription(ctx, {
        messageId,
        contentType: source.contentType,
        attachments,
      });
    }

    return null;
  },
});

// Create conversation
export const createConversation = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    channel: v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    ),
  },
  returns: v.id("conversations"),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    // Carteira por responsável: o restrito só abre conversa para lead da carteira dele (regra do
    // lead: atribuído a ele, número dele ou conversa na carteira). Lead de outro, de outra org ou
    // inexistente = mesmo "não encontrado". Quem vê tudo segue sem leitura nova.
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) {
      const lead = await ctx.db.get(args.leadId);
      if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
        throw new ConvexError(LEAD_NOT_FOUND);
      }
    }

    return await getOrCreateConversation(ctx, args);
  },
});

// ── Internal functions (for httpAction context, no auth session) ──

// Internal: Get conversations for organization
export const internalGetConversations = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.optional(v.id("leads")),
    channel: v.optional(v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    )),
    assignedTo: v.optional(v.id("teamMembers")),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // `direct` (o DEFAULT) = só conversa 1 a 1, exatamente o que a rota
    // devolvia antes da v0.57. Uma sala de grupo não tem lead nem contato, e
    // integrações existentes iteram `c.lead.title` — devolvê-las por padrão
    // quebraria consumidores que nunca pediram grupos. `group` = só salas,
    // `all` = as duas.
    kind: v.optional(
      v.union(v.literal("direct"), v.literal("group"), v.literal("all"))
    ),
    // Filtro por conta (D11, REST F5): varre a org até juntar a página da conta, para manter o
    // cursor por `_creationTime` desta rota (o índice da conta ordena por lastMessageAt).
    channelConfigId: v.optional(v.id("channelConfigs")),
    // Carteira por responsável: o membro da chave de API. Ausente = sem escopo (uso do sistema).
    actorMemberId: v.optional(v.id("teamMembers")),
    // Sincronização incremental (frente M): documentos com `updatedAt >= updatedSince`, em ordem crescente, cursor próprio.
    updatedSince: v.optional(v.number()),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const kind = args.kind ?? "direct";
    const limit = Math.min(args.limit ?? 200, 500);
    const cursor = parseCursor(args.cursor);
    const overRead = limit + 1 + (cursor ? limit * 3 : 0);

    const scope = await actorScopeOrNull(ctx, args.organizationId, args.actorMemberId);
    if (!scope) return { conversations: [], nextCursor: null, hasMore: false };
    // Modo sincronização: TODAS as conversas (1:1 e salas de grupo, arquivadas inclusive), sem junções.
    if (args.updatedSince !== undefined) {
      const sync = decodeSyncCursor(args.cursor);
      if (sync === "invalid") throw new ConvexError("cursor inválido para updatedSince: use o nextCursor da resposta anterior");
      const page = await pageUpdatedSince(ctx, "conversations", {
        organizationId: args.organizationId,
        since: args.updatedSince,
        cursor: sync,
        limit,
        visible: scope.all ? undefined : (doc) => canSeeConversationDoc(ctx, scope, doc),
      });
      return { conversations: page.items as any[], nextCursor: page.nextCursor, hasMore: page.hasMore };
    }
    // `leadId` vem da REST e `by_lead_and_channel` não tem a org: confere a org do DOCUMENTO
    // antes de ler, para todo escopo (lead inexistente ou de outra org = lista vazia).
    if (args.leadId) {
      const leadDoc = await ctx.db.get(args.leadId);
      if (!leadDoc || leadDoc.organizationId !== args.organizationId) {
        return { conversations: [], nextCursor: null, hasMore: false };
      }
    }

    let rawConversations;
    if (!scope.all && !args.leadId) {
      // Membro restrito: a lista sai SÓ dos índices da carteira (números dele, conversas e leads
      // atribuídos), ativas + arquivadas, na ordem de criação desta rota. Nunca filtro depois de `take`.
      const [active, archived] = await Promise.all([false, true].map((isArchived) =>
        listScopedConversations(ctx, scope, {
          organizationId: args.organizationId,
          archived: isArchived,
          readLimit: overRead,
          channelConfigId: args.channelConfigId,
        })
      ));
      rawConversations = [...active, ...archived]
        .filter((c) => !cursor || c._creationTime <= cursor.ts)
        .sort((a, b) => b._creationTime - a._creationTime || (a._id < b._id ? 1 : -1))
        .slice(0, overRead);
    } else if (!scope.all && args.leadId) {
      // Painel do lead: o lead precisa estar na carteira (inexistente/de outra org = vazio).
      const lead = await ctx.db.get(args.leadId);
      if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadId(ctx, scope, args.leadId))) {
        return { conversations: [], nextCursor: null, hasMore: false };
      }
      const ofLead = await ctx.db.query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", args.leadId!))
        .order("desc")
        .take(overRead);
      rawConversations = await filterVisibleConversations(
        ctx, scope, ofLead.filter((c) => c.organizationId === args.organizationId),
      );
    } else if (args.leadId && args.channel) {
      rawConversations = await ctx.db.query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", args.leadId!).eq("channel", args.channel!))
        .order("desc")
        .take(overRead);
    } else if (args.leadId) {
      rawConversations = await ctx.db.query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", args.leadId!))
        .order("desc")
        .take(overRead);
    } else if (args.channelConfigId) {
      // Por conta: índice próprio (o `_creationTime` implícito mantém o cursor desta rota).
      rawConversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_channel_config", (q) => {
          const base = q.eq("organizationId", args.organizationId).eq("channelConfigId", args.channelConfigId!);
          return cursor ? base.lte("_creationTime", cursor.ts) : base;
        })
        .order("desc")
        .take(overRead);
    } else if (args.channel) {
      rawConversations = await ctx.db.query("conversations")
        .withIndex("by_organization_and_channel", (q) => {
          const base = q.eq("organizationId", args.organizationId).eq("channel", args.channel!);
          return cursor ? base.lte("_creationTime", cursor.ts) : base;
        })
        .order("desc")
        .take(overRead);
    } else {
      rawConversations = await ctx.db.query("conversations")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .order("desc")
        .take(overRead);
    }

    // JS filters
    const jsFilters: ((c: any) => boolean)[] = [];
    // Com `leadId`, quem vê tudo já filtra o canal no índice; o ramo do restrito (`filterVisibleConversations`) não.
    if ((!args.leadId || !scope.all) && args.channel) {
      jsFilters.push(c => c.channel === args.channel);
    }
    if (args.channelConfigId) {
      jsFilters.push((c) => c.channelConfigId === args.channelConfigId);
    }
    if (kind !== "all") {
      // `kind` ausente no doc = conversa antiga, que é sempre 1 a 1.
      jsFilters.push((c) => (c.kind ?? "direct") === kind);
    }
    if (cursor) {
      jsFilters.push(
        (c) =>
          c._creationTime < cursor.ts ||
          (c._creationTime === cursor.ts && c._id < cursor.id)
      );
    }

    let filtered = rawConversations;
    for (const fn of jsFilters) {
      filtered = filtered.filter(fn);
    }

    const { items: conversations, nextCursor, hasMore } = paginateResults(
      filtered, limit, buildCursorFromCreationTime
    );

    // Batch fetch related data
    const leadMap = await batchGet(ctx.db, conversations.map(c => c.leadId));
    const leads = Array.from(leadMap.values());
    const [contactMap, assigneeMap, extrasMap] = await Promise.all([
      batchGet(ctx.db, leads.map((l: any) => l?.contactId)),
      batchGet(ctx.db, leads.map((l: any) => l?.assignedTo)).then((m) => apiMemberCards(m, args.withMemberEmail)),
      inboxRowExtras(ctx, conversations),
    ]);

    const conversationsWithData = conversations.map(conversation => {
      const lead = conversation.leadId ? leadMap.get(conversation.leadId) ?? null : null;
      const contact = lead?.contactId ? contactMap.get(lead.contactId) ?? null : null;
      const assignee = lead?.assignedTo ? assigneeMap.get(lead.assignedTo) ?? null : null;
      if (args.assignedTo && lead?.assignedTo !== args.assignedTo) return null;
      return {
        ...conversation,
        // Explícito: quem pediu `kind=all` precisa distinguir as duas na mão.
        kind: conversation.kind ?? "direct",
        lead,
        contact,
        assignee,
        ...extrasMap.get(conversation._id)!,
      };
    }).filter(Boolean);

    return { conversations: conversationsWithData, nextCursor, hasMore };
  },
});

// Internal: Get messages for conversation. Guarda de org: conversa de outra
// org responde vazia (o chamador REST/runtime informa a org autenticada).
export const internalGetMessages = internalQuery({
  args: {
    conversationId: v.id("conversations"),
    organizationId: v.id("organizations"),
    // Carteira por responsável: o membro da chave de API. Ausente = sem escopo (uso do sistema).
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) return [];
    const scope = await actorScopeOrNull(ctx, args.organizationId, args.actorMemberId);
    if (!scope || !(await canSeeConversationDoc(ctx, scope, conversation))) return [];

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", args.conversationId))
      .take(500);

    return await decorateApiMessages(ctx, messages);
  },
});

/**
 * REST `GET /conversations/messages` (MCP `crm_get_messages`): página das mensagens MAIS RECENTES (ordem cronológica
 * dentro da página) + `nextCursor` para as anteriores. `null` = conversa inexistente, de outra org ou fora da carteira
 * (a rota responde 404); `"invalid_cursor"` = cursor que não é um `nextCursor` válido (400). `internalGetMessages` (as 500 mais antigas, array) fica para os chamadores internos.
 */
export const internalGetMessagesPage = internalQuery({
  args: {
    conversationId: v.id("conversations"),
    organizationId: v.id("organizations"),
    actorMemberId: v.optional(v.id("teamMembers")),
    limit: v.number(),
    cursor: v.optional(v.string()),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) return null;
    const scope = await actorScopeOrNull(ctx, args.organizationId, args.actorMemberId);
    if (!scope || !(await canSeeConversationDoc(ctx, scope, conversation))) return null;

    const numItems = Math.max(1, Math.min(Math.floor(args.limit), 500));
    let page;
    try {
      page = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", args.conversationId))
        .order("desc")
        .paginate({ numItems, cursor: args.cursor ?? null });
    } catch (error) {
      // Cursor que não veio de `nextCursor` (ou de outra consulta): a rota responde 400. Qualquer
      // outro erro (limite de leitura, falha interna) sobe como veio.
      if (args.cursor && isPaginationCursorError(error)) return "invalid_cursor";
      throw error;
    }

    const messages = await decorateApiMessages(ctx, [...page.page].reverse(), args.withMemberEmail);
    return {
      messages,
      hasMore: !page.isDone,
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});

/** Remetente (em cartão, `lib/memberView.ts`) + anexos com URL, sem `searchNorm`: o formato das mensagens na REST. */
async function decorateApiMessages(ctx: QueryCtx, messages: Doc<"messages">[], withMemberEmail?: boolean) {
  // Batch fetch sender info
  const senderMap = apiMemberCards(await batchGet(ctx.db, messages.map(m => m.senderId)), withMemberEmail);

  // Batch fetch attachment files
  const allAttachmentIds = messages.flatMap(m => m.attachments ?? []);
  const attachmentFileMap = await batchGet(ctx.db, allAttachmentIds);

  // Generate URLs for attachment files
  const attachmentUrlMap = new Map<string, string | null>();
  await Promise.all(
    Array.from(attachmentFileMap.entries()).map(async ([id, file]) => {
      const url = await ctx.storage.getUrl(file.storageId);
      attachmentUrlMap.set(id, url);
    })
  );

  const messagesWithSenders = messages.map(message => {
    const attachmentFiles = (message.attachments ?? []).map(fileId => {
      const file = attachmentFileMap.get(fileId);
      if (!file) return null;
      return {
        _id: file._id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        url: attachmentUrlMap.get(fileId) ?? null,
        // Dimensões da imagem (quando gravadas): a bolha reserva o espaço.
        ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
      };
    }).filter(Boolean);

    const { searchNorm: _searchNorm, ...messageFields } = message;
    return {
      ...messageFields,
      sender: message.senderId ? senderMap.get(message.senderId) ?? null : null,
      attachmentFiles,
    };
  });

  return messagesWithSenders;
}

// Internal: Send message
export const internalSendMessage = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    content: v.string(),
    contentType: v.optional(v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))),
    isInternal: v.optional(v.boolean()),
    attachments: v.optional(v.array(v.id("files"))),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
    replyToMessageId: v.optional(v.id("messages")),
    // Conversa de GRUPO: JIDs mencionados → `ContextInfo.MentionedJID` no envio
    // (mesma semântica do `mentions` da mutation pública `sendMessage`).
    mentions: v.optional(v.array(v.string())),
    teamMemberId: v.id("teamMembers"),
    // Tradução automática (F1): mesma semântica de `sendMessage`.
    language: v.optional(v.string()),
    translation: v.optional(outboundTranslationArgValidator),
    // Mesma semântica de `sendMessage.notOnWhatsappAck` (REST/MCP).
    notOnWhatsappAck: v.optional(v.boolean()),
    // REST: a chave usada. `apiKeyActsAs` decide agente × pessoa no aceite (`lib/agentActor`); `apiKeyId` vai à auditoria.
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    apiKeyId: v.optional(v.id("apiKeys")),
    // Carteira por responsável: SÓ `POST /inbound/lead` (nota do formulário numa conversa que a própria
    // rota acabou de criar) passa `true`; a carteira do membro da chave não barra a captura.
    systemIngest: v.optional(v.boolean()),
  },
  returns: v.id("messages"),
  handler: async (ctx, args) => {
    return await internalSendMessageCore(ctx, args);
  },
});

/**
 * Envio pela REST (`POST /api/v1/conversations/send` e `POST /api/v1/groups/send`; frente J da rodada de segurança):
 * o MESMO núcleo `internalSendMessageCore`, com o que só vale para quem chega por chave de API, nesta ordem:
 *  1. carteira e org (mesmo "não encontrada" do núcleo, antes de qualquer outra resposta);
 *  2. `idempotencyKey` (por org + escopo + ator, 24 h): a repetição devolve a 1ª mensagem (`created:false`) sem
 *     reenviar nem passar pelas guardas de novo; mesma chave com outros dados = `IDEMPOTENCY_KEY_REUSED:` (409);
 *  3. guardas de conversa (`lib/restSendGuard.assertRestSendAllowed`) e teto do agente (`takeAgentSendSlot`);
 *  4. envio pelo núcleo; aceite de opt-out humano auditado com severidade alta.
 * O app (`sendMessage`), o Telegram e o Copiloto não passam por aqui.
 */
export const internalSendMessageViaApi = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    content: v.string(),
    contentType: v.optional(v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))),
    isInternal: v.optional(v.boolean()),
    attachments: v.optional(v.array(v.id("files"))),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
    replyToMessageId: v.optional(v.id("messages")),
    mentions: v.optional(v.array(v.string())),
    teamMemberId: v.id("teamMembers"),
    language: v.optional(v.string()),
    translation: v.optional(outboundTranslationArgValidator),
    notOnWhatsappAck: v.optional(v.boolean()),
    optOutAck: v.optional(v.boolean()),
    idempotencyKey: v.optional(v.string()),
    idempotencyScope: v.optional(v.union(v.literal("send_message"), v.literal("group_send"))),
    // Chave usada (frente K): `apiKeyActsAs` decide agente × pessoa nas guardas e no teto; `apiKeyId` vai à auditoria.
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    apiKeyId: v.optional(v.id("apiKeys")),
  },
  returns: v.object({ messageId: v.id("messages"), created: v.boolean() }),
  handler: async (ctx, args) => {
    const { optOutAck, idempotencyKey, idempotencyScope, ...sendArgs } = args;
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || teamMember.organizationId !== conversation.organizationId) {
      throw new ConvexError(CONVERSATION_NOT_FOUND);
    }
    await assertConversationAccess(ctx, teamMember, conversation);

    const now = Date.now();
    const scope = idempotencyScope ?? "send_message";
    const fingerprint = fingerprintOf([
      args.conversationId,
      args.content,
      args.contentType ?? "text",
      args.isInternal === true,
      args.attachments ?? null,
      args.replyToMessageId ?? null,
      args.mentions ?? null,
      args.mentionedUserIds ?? null,
      args.language ?? null,
      args.translation ?? null,
    ]);
    if (idempotencyKey !== undefined) {
      const replay = await matchRestIdempotency(
        ctx,
        { organizationId: conversation.organizationId, scope, actorMemberId: teamMember._id, key: idempotencyKey, fingerprint, now },
        (message) => new ConvexError(message)
      );
      if (replay?.messageId) return { messageId: replay.messageId, created: false };
    }

    const isInternal = args.isInternal === true;
    const keyActs = { apiKeyActsAs: args.apiKeyActsAs };
    const { optOutAcked } = await assertRestSendAllowed(ctx, { conversation, member: teamMember, isInternal, optOutAck, now, ...keyActs });
    await takeAgentSendSlot(ctx, { conversation, member: teamMember, isInternal, now, ...keyActs });

    const messageId = await internalSendMessageCore(ctx, sendArgs);

    if (optOutAcked) {
      await ctx.db.insert("auditLogs", {
        organizationId: conversation.organizationId,
        entityType: "message",
        entityId: messageId,
        action: "create",
        actorId: teamMember._id,
        actorType: teamMember.type === "ai" ? "ai" : "human",
        metadata: {
          conversationId: args.conversationId, leadId: conversation.leadId, optOutAcknowledged: true, via: "api",
          ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}),
        },
        description: "Enviou mensagem para número em opt-out (aceite explícito)",
        severity: "high",
        createdAt: now,
      });
    }
    if (idempotencyKey !== undefined) {
      await recordRestIdempotency(ctx, {
        organizationId: conversation.organizationId,
        scope,
        actorMemberId: teamMember._id,
        key: idempotencyKey,
        fingerprint,
        conversationId: args.conversationId,
        messageId,
        now,
      });
    }
    return { messageId, created: true };
  },
});

/**
 * Corpo do `internalSendMessage` (envio como membro, sem sessão): REST, MCP e
 * o Telegram (`lib/telegramActions.ts`, depois da reautorização) chamam aqui.
 * Guarda de org e de grupo inclusas; o despacho sai por `scheduleOutboundDispatch`.
 */
export async function internalSendMessageCore(
  ctx: MutationCtx,
  args: {
    conversationId: Id<"conversations">;
    content: string;
    contentType?: "text" | "image" | "file" | "audio";
    isInternal?: boolean;
    attachments?: Id<"files">[];
    mentionedUserIds?: Id<"teamMembers">[];
    replyToMessageId?: Id<"messages">;
    mentions?: string[];
    teamMemberId: Id<"teamMembers">;
    /** Origem fora do app (Telegram F1): vai para `metadata.via` da mensagem e do audit. */
    via?: "telegram" | "telegram_auto" | "copilot";
    /** Tradução automática (F1): mesma semântica de `sendMessage`. */
    language?: string;
    translation?: { authoredText: string; sourceLang: string; targetLang: string; edited?: boolean };
    /** Aceite de envio a número sem WhatsApp confirmado (`lib/whatsappCheck`). */
    notOnWhatsappAck?: boolean;
    /** REST: chave usada (agente × pessoa no aceite; id na auditoria). */
    apiKeyActsAs?: "agent" | "person";
    apiKeyId?: Id<"apiKeys">;
    /** Entrada de sistema (`/inbound/lead`): não aplica a carteira do ator. Ver `internalSendMessage`. */
    systemIngest?: boolean;
    /**
     * Carimbo de contato do lead (`lib/leadContact`). Ausente = decide o ator: agente (membro IA ou chave
     * `actsAs:"agent"`) é `ai`, pessoa é `human`. A resposta ao cliente escrita pelo Copiloto passa `ai` SEMPRE,
     * confirmada por uma pessoa ou no modo automático do Telegram (o texto é da IA, como o rascunho aprovado). A
     * resposta que a pessoa digitou no bot do Telegram (`reply_customer`, mesmo com o envio automático após a
     * contagem) não passa nada: é `human`.
     */
    contactAs?: "human" | "ai";
  }
): Promise<Id<"messages">> {
  const teamMember = await ctx.db.get(args.teamMemberId);
  if (!teamMember) throw new Error("Team member not found");

  const conversation = await ctx.db.get(args.conversationId);
  if (!conversation) throw new Error("Conversation not found");
  // Guarda de org: o ator tem de pertencer à org da conversa (isolação de tenant). Mesma mensagem de
  // conversa inexistente: outra org = não existe (a REST responde 404 sem confirmar o id).
  if (teamMember.organizationId !== conversation.organizationId) {
    throw new Error("Conversation not found");
  }
  // Carteira por responsável: ANTES de qualquer efeito (mesmo "não encontrada" do envio do app).
  if (!args.systemIngest) await assertConversationAccess(ctx, teamMember, conversation);

  // Modo leitura (B7): vale para o app, a REST e o Telegram (mesmo núcleo).
  if (!args.isInternal) await assertConversationSendAllowed(ctx, conversation);
  // Sala de grupo: mesmas guardas do caminho do app e da rota REST de grupo.
  await assertGroupConversationSendable(ctx, conversation);
  const notOnWhatsappAcked = args.isInternal
    ? false
    : await assertManualSendAllowed(ctx, conversation, args.notOnWhatsappAck, teamMember, { actsAs: args.apiKeyActsAs });
  const attachedFiles = await assertAttachmentsInOrg(ctx, conversation.organizationId, args.attachments);
  const toStore = await takeAttachments(ctx, teamMember, attachedFiles, { fileType: "message_attachment" });
  args = { ...args, attachments: args.attachments?.map(toStore) };
  const replyMeta = await resolveReplyMeta(ctx, conversation, args.replyToMessageId);

  // Menção só existe em grupo, e só para quem está DENTRO da sala.
  const mentions = await resolveGroupMentions(ctx, conversation, args.mentions);

  const now = Date.now();
  const translationInsert = await translationInsertFieldsFor(
    ctx,
    conversation,
    replyMeta || args.via ? { metadata: { ...(replyMeta ?? {}), ...(args.via ? { via: args.via } : {}) } } : {},
    args,
    now
  );

  // leadContact: actor (REST/MCP/Telegram/Copiloto: agente ou Copiloto = ai, pessoa = human; nota e systemIngest = nada)
  const messageId = await ctx.db.insert("messages", withMessageSearch({
    organizationId: conversation.organizationId,
    conversationId: args.conversationId,
    ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
    direction: args.isInternal ? "internal" : "outbound",
    senderId: teamMember._id,
    senderType: teamMember.type === "ai" ? "ai" : "human",
    content: args.content,
    contentType: args.contentType || "text",
    attachments: args.attachments,
    isInternal: args.isInternal || false,
    mentionedUserIds: args.isInternal ? args.mentionedUserIds : undefined,
    ...(mentions && mentions.length > 0 ? { mentions } : {}),
    ...translationInsert.fields,
    createdAt: now,
  }));
  if (notOnWhatsappAcked) await recordNotOnWhatsappAck(ctx, { messageId, member: teamMember, now, via: "api", ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}) });
  if (translationInsert.untranslatedTarget) {
    await auditUntranslatedSend(ctx, {
      conversation,
      messageId,
      actor: teamMember,
      targetLang: translationInsert.untranslatedTarget,
      ...(args.via ? { via: args.via } : {}),
      now,
    });
  }

  // Link attachment files back to this message
  if (args.attachments && args.attachments.length > 0) {
    await Promise.all(
      args.attachments.map((fileId) =>
        ctx.db.patch(fileId, { messageId })
      )
    );
  }

  // Update conversation
  await ctx.db.patch(args.conversationId, {
    lastMessageAt: now,
    messageCount: conversation.messageCount + 1,
    updatedAt: now,
    ...(args.isInternal
      ? {}
      : firstResponsePatch(conversation, teamMember.type === "ai" ? "ai" : "human", now)),
    // Respondido: some o "volta para a IA às HH:MM" (`lib/assumeIdle`).
    ...(args.isInternal ? {} : { aiAutoReturnAt: undefined }),
    ...(await lastMessagePatchForId(ctx, conversation, messageId)),
    ...(await metricsOutboundPatch(ctx, { conversation, senderType: teamMember.type === "ai" ? "ai" : "human", at: now, isInternal: args.isInternal, author: outboundAuthor(teamMember, args) })),
  });

  // Update lead activity
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead) {
    const contactBy = args.contactAs ?? (agentActorOf(teamMember, args.apiKeyActsAs) ? "ai" : "human");
    await ctx.db.patch(lead._id, {
      lastActivityAt: now,
      updatedAt: now,
      conversationStatus: "active",
      // Carimbo de contato (lib/leadContact): nota interna não é contato, nem a entrada de sistema
      // (`systemIngest`: o texto do formulário do próprio lead gravado como saída no webchat legado do `/inbound/lead`).
      ...(args.isInternal || args.systemIngest ? {} : leadContactPatch(lead, { by: contactBy, at: now })),
      ...(await firstReplyPatch(ctx, { lead, at: now, isInternal: args.isInternal, author: outboundAuthor(teamMember, args) })),
    });
  }

  // Log audit entry
  await ctx.db.insert("auditLogs", {
    organizationId: conversation.organizationId,
    entityType: "message",
    entityId: messageId,
    action: "create",
    actorId: teamMember._id,
    actorType: teamMember.type === "ai" ? "ai" : "human",
    metadata: {
      conversationId: args.conversationId,
      leadId: conversation.leadId,
      isInternal: args.isInternal,
      ...(args.via ? { via: args.via } : {}),
      ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}),
    },
    description: buildAuditDescription({ action: "create", entityType: "message", metadata: { conversationId: args.conversationId, leadId: conversation.leadId, isInternal: args.isInternal } }),
    severity: "low",
    createdAt: now,
  });

  // Responder (Telegram, REST, MCP, Copiloto) resolve os avisos do próprio remetente humano.
  await resolveRepliedNotifications(ctx, { conversation, sender: teamMember, isInternal: args.isInternal });

  // Log activity — a timeline é do LEAD; conversa de grupo (sem lead) fica
  // só no audit acima.
  if (conversation.leadId) {
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: conversation.leadId,
      type: "message_sent",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      content: args.isInternal ? "Internal note added" : `Message sent via ${conversation.channel}`,
      metadata: { conversationId: args.conversationId, isInternal: args.isInternal },
      createdAt: now,
    });
  }

  // Trigger webhooks
  if (!args.isInternal) {
    // Sala de grupo tem evento próprio (simétrico ao `group.message.received`):
    // `message.sent` continua exclusivo do 1 a 1, sempre com `leadId`.
    await scheduleWebhookEvent(ctx, {
      organizationId: conversation.organizationId,
      event: conversation.kind === "group" ? "group.message.sent" : "message.sent",
      payload: {
        messageId,
        conversationId: args.conversationId,
        ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
        ...(conversation.kind === "group" ? { kind: "group" } : {}),
        channel: conversation.channel,
        senderType: teamMember.type === "ai" ? "ai" : "human",
        senderId: teamMember._id,
      },
    });
  }

  // Real channel dispatch (paced per conversation); channel gate lives in the port
  if (!args.isInternal) {
    await scheduleOutboundDispatch(ctx, conversation, messageId);
  }

  // "Só classificar": REST, MCP, Telegram (pessoa) e Copiloto (aprovado) são fala da equipe; o
  // auto-envio do assistente do Telegram (`telegram_auto`) é automação e não arma o turno.
  if (teamMember.type !== "ai" && args.via !== "telegram_auto") {
    await maybeScheduleClassifyOnTeamMessage(ctx, { conversation, messageId, isInternal: args.isInternal });
  }

  // Nota de voz do TIME (ou da IA) também é transcrita: o atendente e os
  // colegas leem o que foi dito em vez de "[áudio enviado]". Mesmo gate do
  // áudio do cliente (toggle do canal OU atendente ativo), decidido na action.
  await scheduleAudioTranscription(ctx, {
    messageId,
    contentType: args.contentType,
    attachments: args.attachments,
    isInternal: args.isInternal,
  });

  // PDF que a equipe mandou: texto lido (sem LLM), nunca acorda a IA.
  await schedulePdfRead(ctx, {
    messageId,
    contentType: args.contentType,
    attachments: args.attachments,
    isInternal: args.isInternal,
  });

  return messageId;
}

// Internal: Create conversation
export const internalCreateConversation = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    channel: v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    ),
    // v0.64 (inbound/lead): carimba o número do WhatsApp ao criar. Só aceita
    // canal da MESMA org (senão é ignorado).
    channelConfigId: v.optional(v.id("channelConfigs")),
    // Carteira por responsável: o membro da chave de API. Ausente = sem escopo (uso do sistema).
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.id("conversations"),
  handler: async (ctx, args) => {
    if (args.actorMemberId) {
      const scope = await actorScopeOrNull(ctx, args.organizationId, args.actorMemberId);
      if (!scope) throw new ConvexError(LEAD_NOT_FOUND);
      if (!scope.all) {
        const lead = await ctx.db.get(args.leadId);
        if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
          throw new ConvexError(LEAD_NOT_FOUND);
        }
      }
    }
    let channelConfigId = args.channelConfigId;
    if (channelConfigId) {
      const config = await ctx.db.get(channelConfigId);
      if (!config || config.organizationId !== args.organizationId) channelConfigId = undefined;
    }
    return await getOrCreateConversation(ctx, { ...args, channelConfigId });
  },
});

// Internal: Receive an inbound message from a contact (webhook ingress / external bridges).
// Idempotent on externalId: replaying the same provider message id is a no-op.
export const internalReceiveMessage = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    channel: v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    ),
    channelConfigId: v.optional(v.id("channelConfigs")),
    content: v.string(),
    contentType: v.optional(v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))),
    attachments: v.optional(v.array(v.id("files"))),
    externalId: v.optional(v.string()),
    metadata: v.optional(v.record(v.string(), v.any())),
    // REST `/receive` em Instagram/Messenger para contato sem identidade na conta: grava, mas não
    // acorda o atendente (a resposta não teria destinatário).
    skipAiEnqueue: v.optional(v.boolean()),
    // Carteira por responsável: SÓ a REST `/conversations/receive` informa o membro da chave de API.
    // O webhook/bridge/ingest não passa ator (sem escopo, como sempre).
    actorMemberId: v.optional(v.id("teamMembers")),
    // Entrada pela REST `/conversations/receive` (chave de API), nunca pelo canal real. Grava `metadata.via:
    // "api_receive"`, não prova nada sobre o número (não limpa "sem WhatsApp") e não destrava as guardas de envio
    // (`lastVerifiedInboundAt`). Ator agente: recusado em WhatsApp/Instagram/Messenger e não acorda o Atendente.
    viaApiReceive: v.optional(v.boolean()),
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    // Contatos fora do CRM: quem tem o número passa `...ignoredGateArg(config, phone)` (lib/ignoredChatsGate).
    ignoredGate: v.optional(ignoredGateValidator),
  },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => {
    // Par fora do CRM: nada é gravado e o anexo já baixado sai (null = no-op normal para quem chama).
    if (await discardIfIgnoredOnIngest(ctx, args)) return null;
    const viaApi = args.viaApiReceive === true;
    let apiAgent = false;
    if (viaApi) {
      const actor = args.actorMemberId ? await ctx.db.get(args.actorMemberId) : null;
      apiAgent = isAgentActor({ member: actor ?? { type: "ai" }, apiKey: args.apiKeyActsAs ? { actsAs: args.apiKeyActsAs } : null });
      if (apiAgent && isConnectedChannelOnly(args.channel)) {
        throw new ConvexError(`${HUMAN_ONLY_PREFIX} ${API_RECEIVE_AGENT_REFUSED}`);
      }
    }
    // A REST nunca escolhe a origem: `via` é sempre a dela.
    const metadata = viaApi ? { ...(args.metadata ?? {}), via: "api_receive" } : args.metadata;
    if (args.actorMemberId) {
      // Antes da idempotência: o id de uma mensagem existente não pode ser confirmado a quem não vê o lead.
      const scope = await actorScopeOrNull(ctx, args.organizationId, args.actorMemberId);
      if (!scope) throw new Error("Lead not found");
      if (!scope.all) {
        const scopedLead = await ctx.db.get(args.leadId);
        if (!scopedLead || scopedLead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, scopedLead))) {
          throw new Error("Lead not found");
        }
      }
    }
    // Idempotency: providers redeliver webhooks; the same externalId must not duplicate
    if (args.externalId) {
      const existing = await ctx.db
        .query("messages")
        .withIndex("by_organization_and_external_id", (q) =>
          q.eq("organizationId", args.organizationId).eq("externalId", args.externalId)
        )
        .first();
      if (existing) {
        await discardDuplicateAttachments(ctx, existing, args.attachments);
        return existing._id;
      }
    }

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    if (lead.organizationId !== args.organizationId) throw new Error("Lead not in organization");

    // Mensagem RECEBIDA prova que o número existe no WhatsApp: derruba o marcador
    // "sem WhatsApp" (lib/whatsappCheck) — o envio automático volta a valer.
    // Entrada pela REST não prova nada sobre o número: não derruba os marcadores.
    let inboundContact: Doc<"contacts"> | null = null;
    if (args.channel === "whatsapp" && lead.contactId) {
      inboundContact = await ctx.db.get(lead.contactId);
      if (!viaApi && inboundContact?.whatsappCheck?.status === "not_on_whatsapp") {
        await clearWhatsappCheck(ctx, inboundContact._id);
      }
      // O contato existe e respondeu: zera também o contador de `recipient_not_found`.
      if (!viaApi && inboundContact?.whatsappFails) await clearNotFoundFails(ctx, inboundContact._id);
    }

    // Comandos de teste ("/resetme", "/resetlist", "/resetother"): hard delete e
    // consulta dos leads da org de teste. Triplo gate em testReset.ts — sem a env
    // WA_TEST_RESET_PHONES (default) nada é interceptado; o telefone do remetente
    // precisa estar na allowlist. A mensagem de comando NÃO é persistida.
    const testCommand = parseTestCommand(args.content);
    if (testCommand) {
      const contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
      const phone = contact?.whatsappNumber ?? contact?.phone;
      if (phoneAllowedForReset(phone)) {
        if (testCommand.kind === "resetme") {
          await ctx.scheduler.runAfter(0, internal.testReset.internalHardResetByPhone, {
            organizationId: args.organizationId,
            phone: phone!,
          });
        } else {
          // A resposta volta pelo mesmo canal: garante a conversa aqui (o
          // comando não persiste, então ela pode ainda não existir).
          const conversationId = await getOrCreateConversation(ctx, {
            organizationId: args.organizationId,
            leadId: args.leadId,
            channel: args.channel,
          });
          await ctx.scheduler.runAfter(0, internal.testReset.internalRunTestCommand, {
            organizationId: args.organizationId,
            conversationId,
            senderPhone: phone!,
            command: testCommand.kind,
            arg: testCommand.kind === "resetother" ? testCommand.arg : "",
          });
        }
        return null;
      }
    }

    const conversationId = await getOrCreateConversation(ctx, {
      organizationId: args.organizationId,
      leadId: args.leadId,
      channel: args.channel,
    });
    const conversation = (await ctx.db.get(conversationId))!;

    const now = Date.now();

    // leadContact: customer (importado do histórico = nada)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: args.organizationId,
      conversationId,
      leadId: args.leadId,
      direction: "inbound",
      senderType: "contact",
      content: args.content,
      contentType: args.contentType || "text",
      attachments: args.attachments,
      externalId: args.externalId,
      metadata: metadata,
      isInternal: false,
      createdAt: now,
    }));

    // Link attachment files back to this message
    if (args.attachments && args.attachments.length > 0) {
      await Promise.all(
        args.attachments.map((fileId) => ctx.db.patch(fileId, { messageId }))
      );
    }

    // Sino + Telegram (D20, B2): agrupa 20 s por membro para quem atende com a
    // IA fora do comando (com ou sem Telegram). Nunca derruba o inbound.
    try {
      await maybeBufferInboundForRelay(ctx, conversation, lead, messageId, now);
    } catch (e) {
      console.error(`[relay] buffer da mensagem nova: ${e instanceof Error ? e.name : "erro"}`);
    }

    // Instagram/Messenger: primeira inbound vinda de anúncio abre a janela de
    // 7 dias (Click-to-Messenger / Click-to-Direct). WhatsApp não passa aqui.
    const openedByAd =
      (args.channel === "instagram" || args.channel === "messenger") &&
      conversation.firstInboundAt === undefined &&
      conversation.windowOpenedByAdAt === undefined &&
      (metadata?.referral as { source?: unknown } | undefined)?.source === "ADS";

    // Update conversation (reopen if closed — an inbound message revives it);
    // stamp which connected number it belongs to so egress uses the right credentials
    await ctx.db.patch(conversationId, {
      ...(openedByAd ? { windowOpenedByAdAt: now } : {}),
      status: "active",
      lastMessageAt: now,
      lastInboundAt: now, // (re)opens the 24h customer-service window
      ...verifiedInboundPatch(conversation, now, viaApi),
      messageCount: conversation.messageCount + 1,
      ...unreadFields((conversation.unreadCount ?? 0) + 1), // zerado por markConversationRead
      updatedAt: now,
      ...firstInboundPatch(conversation, now),
      ...(await channelConfigPatchFor(ctx, conversation, args.channelConfigId)),
      ...(await lastMessagePatchForId(ctx, conversation, messageId)),
      ...(await metricsInboundPatch(ctx, { conversation, contentType: args.contentType, metadata: metadata, at: now })),
    });

    // Foto de perfil do WhatsApp (bridge, 1 a 1): porta única de agendamento.
    // Caminho quente sem o que fazer = 1 leitura indexada de `contactAvatars`
    // (o contato e a conversa já foram lidos acima).
    if (args.channel === "whatsapp" && inboundContact) {
      await maybeScheduleContactAvatar(ctx, {
        contact: inboundContact,
        conversation,
        channelConfigId: args.channelConfigId,
        importedFromHistory: metadata?.importedFromHistory === true,
      });
    }

    // Origem do anúncio (Meta Click-to-WhatsApp): primeiro toque, só com o
    // módulo de atribuição ligado (lib/leadAttribution).
    const attribution =
      !lead.attribution && metadata?.referral
        ? attributionFromReferral(metadata.referral, now)
        : null;
    const recordAttribution =
      attribution !== null && (await getModules(ctx, args.organizationId)).attribution;

    // Update lead activity
    await ctx.db.patch(args.leadId, {
      lastActivityAt: now,
      updatedAt: now,
      conversationStatus: "active",
      ...(recordAttribution ? { attribution: attribution! } : {}),
      // Carimbo de contato (lib/leadContact). Inbound importado do histórico NÃO carimba: aqui `now` é a hora da
      // importação, não a da mensagem (a data original não chega a esta mutation), e um "cliente escreveu agora"
      // falso tiraria o lead do alerta. A REST `/receive` (`viaApiReceive`) conta como cliente.
      ...(metadata?.importedFromHistory === true ? {} : leadContactPatch(lead, { by: "customer", at: now })),
    });

    // Log activity
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId: args.leadId,
      type: "message_received",
      actorType: "system",
      content: `Message received via ${args.channel}`,
      metadata: { conversationId, externalId: args.externalId },
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "message.received",
      payload: {
        messageId,
        conversationId,
        leadId: args.leadId,
        channel: args.channel,
        senderType: "contact",
        contactId: lead.contactId,
        externalId: args.externalId,
      },
    });

    // Campanhas: resposta a campanha (→ replied) e palavra-chave de opt-out
    // (→ lista de supressão). No-op para conversas sem campanha.
    const freshConversation = (await ctx.db.get(conversationId))!;
    await applyCampaignInboundHooks(ctx, {
      conversation: freshConversation,
      text: args.content,
      now,
    });

    // Voice notes: transcription is a no-op unless the channel config opts in
    // (or the attendant is active) — decided inside autoTranscribe.
    await scheduleAudioTranscription(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
    });
    // PDF do cliente: texto lido no recebimento (gate `attendantActive`, sem LLM).
    await schedulePdfRead(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      metadata: metadata,
    });

    // Tradução automática (F1): no-op sem o módulo; grupo e mensagem do
    // aparelho são recusados pelo gate (lib/translationGate). A conversa já
    // lida acima vai junto (sem leitura extra).
    await scheduleMessageTranslation(ctx, { messageId, role: "inbound", conversation: freshConversation });

    // Imagens: o passe de visão também é no-op silencioso a menos que o gate
    // (org com IA ativa + aiConfig.visionEnabled + canal/atendente) passe, e
    // figurinha nunca é descrita — tudo isso é decidido DENTRO de autoDescribe.
    if (args.contentType === "image" && args.attachments && args.attachments.length > 0) {
      await ctx.scheduler.runAfter(0, internal.vision.autoDescribe, { messageId });
    }

    // Agenda: imagem ou arquivo do cliente pode ser o comprovante do sinal de um pedido dele (só com pedido esperando; nunca lança).
    // Entrada REST de chave agente não vale como comprovante do cliente.
    if (!apiAgent) {
      await maybeRecordDepositReceipt(ctx, { organizationId: args.organizationId, contactId: lead.contactId, messageId, contentType: args.contentType ?? "text", metadata, now });
    }

    // Agenda (bloco 3): "SIM" ao lembrete com a pergunta canônica confirma presença sem a IA. Custo zero
    // fora da lista branca; quando confirma, esta mensagem NÃO vai ao Atendente (a função agendada a
    // devolve a ele se, relida, a confirmação não acontecer). Nunca lança.
    // Entrada REST de chave agente não confirma presença em nome do cliente.
    const presenceDeferred = apiAgent
      ? false
      : await maybeSchedulePresenceConfirm(ctx, {
          organizationId: args.organizationId,
          messageId,
          content: args.content,
          contentType: args.contentType,
          enqueueAi: !args.skipAiEnqueue,
          now,
        });

    // Atendente IA: ENFILEIRA (aiReplyQueue) — nunca inferência direta daqui.
    // O enqueue re-checa elegibilidade (org opt-in, agente, pausa, opt-out…)
    // e é um no-op barato quando a IA está desligada.
    // Entrada REST de chave agente não acorda o Atendente nativo (dois robôs conversando entre si).
    if (!args.skipAiEnqueue && !apiAgent && !presenceDeferred) {
      await ctx.scheduler.runAfter(0, internal.attendant.internalEnqueueFromInbound, {
        messageId,
      });
    }

    return messageId;
  },
});

/**
 * Internal: grava uma mensagem que saiu do NOSSO número mas NÃO pelo CRM —
 * alguém digitou no app do celular pareado ao bridge (`Info.IsFromMe: true`).
 *
 * Espelha `internalReceiveMessage`, com as diferenças que a direção obriga:
 *  - `direction: "outbound"` + `senderType: "human"` SEM `senderId` (não foi um
 *    membro do CRM; a UI mostra "pelo aparelho" a partir de `metadata.via`);
 *  - NÃO mexe em `lastInboundAt` — a janela de 24h só reabre com mensagem do
 *    contato, e mentir aqui liberaria envio livre fora da janela;
 *  - NÃO incrementa `unreadCount` — não há nada para o time ler;
 *  - NÃO enfileira o atendente IA nem dispara visão: o gatilho desses é
 *    mensagem DO CONTATO, e a mensagem já foi entregue (nada a despachar);
 *  - TRANSCREVE a nota de voz (mesmo gate do áudio do cliente), para o
 *    atendente e o time lerem o que foi dito pelo celular — exceto a que veio
 *    da importação de histórico (`metadata.importedFromHistory`).
 *
 * O eco do que o próprio CRM enviou chega por aqui também; morre na
 * idempotência de `externalId` logo abaixo (gravado por `internalMarkDispatched`).
 */
export const internalReceiveDeviceMessage = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    // Meta Messaging F1 (D6): eco do Instagram/Messenger enviado fora do CRM
    // (Business Suite, app do celular). Ausente = WhatsApp (bridge), como antes.
    channel: v.optional(v.union(v.literal("whatsapp"), v.literal("instagram"), v.literal("messenger"))),
    channelConfigId: v.optional(v.id("channelConfigs")),
    content: v.string(),
    contentType: v.optional(v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))),
    attachments: v.optional(v.array(v.id("files"))),
    externalId: v.string(),
    sentAt: v.optional(v.number()),
    metadata: v.optional(v.record(v.string(), v.any())),
    // Contatos fora do CRM: mesma semântica de `internalReceiveMessage.ignoredGate`.
    ignoredGate: v.optional(ignoredGateValidator),
  },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => {
    if (await discardIfIgnoredOnIngest(ctx, args)) return null;
    const existing = await ctx.db
      .query("messages")
      .withIndex("by_organization_and_external_id", (q) =>
        q.eq("organizationId", args.organizationId).eq("externalId", args.externalId)
      )
      .first();
    if (existing) {
      await discardDuplicateAttachments(ctx, existing, args.attachments);
      return existing._id;
    }

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    if (lead.organizationId !== args.organizationId) throw new Error("Lead not in organization");

    const channel = args.channel ?? "whatsapp";
    const conversationId = await getOrCreateConversation(ctx, {
      organizationId: args.organizationId,
      leadId: args.leadId,
      channel,
    });
    const conversation = (await ctx.db.get(conversationId))!;

    const now = Date.now();
    // `sentAt` é o carimbo do WhatsApp. Serve para a ordenação da conversa, mas
    // nunca para o futuro (relógio do aparelho adiantado furaria a ordem).
    const sentAt = args.sentAt && args.sentAt <= now ? args.sentAt : now;
    // Saudação/ausência automática do WhatsApp Business (Painel v2, PR-2): marca e não carimba primeira resposta.
    const autoReply = await resolveDeviceAutoReply(ctx, { channel, conversation, contentType: args.contentType, content: args.content, sentAt, metadata: args.metadata });

    // Painel v2: o MESMO objeto vai ao insert e ao gancho de métricas (toda marca do metadata, como `autoReply`, entra aqui).
    const deviceMetadata: Record<string, unknown> = { ...(args.metadata ?? {}), via: "device", ...autoReply };
    const deviceAuthor = { via: "device" as const, channelConfigId: args.channelConfigId ?? conversation.channelConfigId };
    // leadContact: device (classifyMessageContact: digitado = human, autoReply/viaApp = automated)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: args.organizationId,
      conversationId,
      leadId: args.leadId,
      direction: "outbound",
      senderType: "human",
      content: args.content,
      contentType: args.contentType || "text",
      attachments: args.attachments,
      externalId: args.externalId,
      metadata: deviceMetadata,
      deliveryStatus: "sent",
      isInternal: false,
      createdAt: sentAt,
    }));

    if (args.attachments && args.attachments.length > 0) {
      await Promise.all(args.attachments.map((fileId) => ctx.db.patch(fileId, { messageId })));
    }

    // Nunca ANDA PARA TRÁS. Na recuperação de histórico esta mutation recebe
    // mensagens antigas, e sobrescrever `lastMessageAt` com a data delas jogaria
    // a conversa para baixo no inbox (ou, pior, para cima com data errada).
    const lastMessageAt = Math.max(conversation.lastMessageAt ?? 0, sentAt);

    await ctx.db.patch(conversationId, {
      status: "active",
      lastMessageAt,
      messageCount: conversation.messageCount + 1,
      updatedAt: now,
      // Humano respondendo pelo app do celular também é primeira resposta.
      ...(autoReply.autoReply ? {} : firstResponsePatch(conversation, "human", sentAt)),
      ...(autoReply.autoReply || args.metadata?.importedFromHistory === true ? {} : { aiAutoReturnAt: undefined }),
      ...(await channelConfigPatchFor(ctx, conversation, args.channelConfigId)),
      ...(await lastMessagePatchForId(ctx, conversation, messageId)),
      ...(await metricsOutboundPatch(ctx, { conversation, senderType: "human", at: sentAt, metadata: deviceMetadata, author: deviceAuthor })),
    });

    // Carimbo de contato (lib/leadContact) pela MESMA regra do backfill: digitado no celular = humano; saudação/
    // ausência do WhatsApp Business (`autoReply`) e eco de outro app (`viaApp` other/page_inbox) = automático. Usa
    // `sentAt` (data original; a porta faz Math.max, então histórico antigo nunca regride o carimbo).
    const deviceContact = classifyMessageContact({ direction: "outbound", senderType: "human", metadata: deviceMetadata });
    await ctx.db.patch(args.leadId, {
      lastActivityAt: Math.max(lead.lastActivityAt ?? 0, sentAt),
      updatedAt: now,
      conversationStatus: "active",
      ...(deviceContact.by ? leadContactPatch(lead, { by: deviceContact.by, at: sentAt }) : {}),
      ...(await firstReplyPatch(ctx, { lead, at: sentAt, metadata: deviceMetadata, author: deviceAuthor })),
    });

    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId: args.leadId,
      type: "message_sent",
      actorType: "human",
      content:
        channel === "whatsapp"
          ? "Mensagem enviada pelo aparelho (fora do CRM)"
          : "Mensagem enviada fora do CRM",
      metadata: { conversationId, externalId: args.externalId, via: "device" },
      createdAt: sentAt,
    });

    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "message.sent",
      payload: {
        messageId,
        conversationId,
        leadId: args.leadId,
        channel,
        senderType: "human",
        via: "device",
        externalId: args.externalId,
      },
    });

    // "Só classificar": fala do corretor pelo aparelho (`fromMe`) arma o turno, exceto histórico
    // importado (mensagem antiga). A conversa lida acima ainda traz o `lastInboundAt` anterior.
    // Eco de Instagram/Messenger vindo de outro app (ManyChat, automação do Business Suite) também não.
    if (args.metadata?.importedFromHistory !== true && !isOtherAppEcho(args.metadata)) {
      await maybeScheduleClassifyOnTeamMessage(ctx, { conversation, messageId });
    }
    // Painel v2 (PR-3): resposta pelo celular assume o repasse (histórico, eco de outro app e automática ficam de fora na lib).
    await maybeAcceptHandoffOnReply(ctx, { conversation, via: "reply_device", at: sentAt, channelConfigId: args.channelConfigId, metadata: { ...(args.metadata ?? {}), ...autoReply }, lead });
    // Resposta pelo celular: a IA espera (na MESMA transação, para o commit de um turno em voo enxergar a pausa).
    await noteHumanReply(ctx, { conversation, via: "device", at: sentAt, channelConfigId: args.channelConfigId, content: args.content, contentType: args.contentType, metadata: { ...(args.metadata ?? {}), ...autoReply }, lead });

    // Áudio gravado no celular: transcrito (histórico importado não — ver lib).
    await scheduleAudioTranscription(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      metadata: args.metadata,
    });
    await schedulePdfRead(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      metadata: args.metadata,
    });

    // Tradução automática (F1): no-op sem o módulo; grupo e mensagem do
    // aparelho são recusados pelo gate (lib/translationGate).
    await scheduleMessageTranslation(ctx, { messageId, role: "inbound" });

    // Agenda v2 (C1): "Ok, confirmado quinta 10h" digitado no celular (gancho; histórico importado e mensagem velha são ignorados).
    await maybeScheduleConfirmationInterpretation(ctx, { organizationId: args.organizationId, conversationId, messageId, content: args.content, contentType: args.contentType, sentAt, now, contactRelation: conversation.contactRelation, importedFromHistory: args.metadata?.importedFromHistory === true, previous: { direction: conversation.lastMessageDirection, preview: conversation.lastMessagePreview, at: conversation.lastMessagePreviewAt ?? conversation.lastMessageAt } });

    return messageId;
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Conversa de GRUPO (v0.57)
// ─────────────────────────────────────────────────────────────────────────────
//
// Diferenças estruturais em relação ao 1:1, todas deliberadas:
//  - SEM lead e SEM contato: a sala não é um lead (D2), e o membro que fala
//    não vira contato automaticamente (D3) — só amarramos `senderContactId`
//    quando o telefone dele JÁ é um contato da org.
//  - A conversa NÃO é criada aqui: ela nasce quando alguém marca "acompanhar"
//    (`groupChats.setMonitored`). Mensagem de grupo não monitorado é descartada
//    na porta (D4) — inclusive a de um grupo que o CRM nem conhece.
//  - SEM ganchos de campanha (D13): "SAIR" escrito por um membro dentro do
//    grupo não pode marcar opt-out de ninguém.
//  - SEM enfileirar o atendente: a IA de grupo é um produto próprio, com
//    gatilho por menção e tetos próprios (F4). O ponto de extensão está
//    marcado no fim desta mutation.

/** Contexto do grupo para o ingest: existe, está monitorado, e tem conversa? */
export const internalGetGroupIngestTarget = internalQuery({
  args: { channelConfigId: v.id("channelConfigs"), jid: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const group = await ctx.db
      .query("groupChats")
      .withIndex("by_channel_config_and_jid", (q) =>
        q.eq("channelConfigId", args.channelConfigId).eq("jid", args.jid)
      )
      .first();
    if (!group) return null;
    return {
      groupChatId: group._id,
      organizationId: group.organizationId,
      monitored: group.monitored === true && group.conversationId !== undefined,
      conversationId: group.conversationId ?? null,
      subject: group.subject,
      // Política de mídia (v0.62): o ingest decide ANTES do download.
      mediaPolicy: group.mediaPolicy ?? null,
      aiMode: group.ai?.mode,
      aiKeywords: group.ai?.keywords,
    };
  },
});

/**
 * Mídia que a política do grupo não baixou (v0.62): o descriptor já chega
 * CIFRADO da action de ingest e vai para `deferredGroupMedia` na MESMA
 * transação que grava a mensagem — nunca existe mensagem com `mediaDeferred`
 * sem a linha que permite baixá-la (ou o contrário).
 */
const deferredMediaArg = v.optional(
  v.object({
    descriptorEncrypted: v.string(),
    kind: v.string(),
    mimeType: v.optional(v.string()),
    filename: v.optional(v.string()),
    fileLength: v.optional(v.number()),
    expiresAt: v.number(),
  })
);

async function insertDeferredGroupMedia(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    channelConfigId: Id<"channelConfigs">;
    messageId: Id<"messages">;
    deferredMedia: Infer<typeof deferredMediaArg>;
    now: number;
  }
): Promise<void> {
  if (!args.deferredMedia) return;
  await ctx.db.insert("deferredGroupMedia", {
    organizationId: args.organizationId,
    messageId: args.messageId,
    channelConfigId: args.channelConfigId,
    ...args.deferredMedia,
    createdAt: args.now,
  });
}

const groupSenderArgs = {
  senderLid: v.optional(v.string()),
  senderPhone: v.optional(v.string()),
  senderName: v.optional(v.string()),
};

/**
 * Grupo conhecido mas NÃO monitorado: nada é gravado como mensagem, mas o que
 * o evento revelou sobre a sala (atividade recente, nome de quem falou) é
 * barato e útil — é o que faz a lista de grupos mostrar "ativo há 5 min" antes
 * de alguém decidir acompanhar. Nenhum conteúdo de mensagem é persistido.
 */
export const internalTouchGroupActivity = internalMutation({
  args: {
    groupChatId: v.id("groupChats"),
    at: v.number(),
    ...groupSenderArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const group = await ctx.db.get(args.groupChatId);
    if (!group) return null;
    await recordParticipantFromMessage(
      ctx,
      group,
      { lid: args.senderLid, phone: args.senderPhone, name: args.senderName },
      args.at
    );
    return null;
  },
});

/** Mensagem de um MEMBRO num grupo monitorado. */
export const internalReceiveGroupMessage = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    groupChatId: v.id("groupChats"),
    channelConfigId: v.id("channelConfigs"),
    externalId: v.string(),
    content: v.string(),
    contentType: v.optional(
      v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))
    ),
    attachments: v.optional(v.array(v.id("files"))),
    mentions: v.optional(v.array(v.string())),
    quotedParticipantJid: v.optional(v.string()),
    sentAt: v.optional(v.number()),
    metadata: v.optional(v.record(v.string(), v.any())),
    deferredMedia: deferredMediaArg,
    ...groupSenderArgs,
  },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => {
    // Idempotência: o gateway reentrega, e a importação de histórico reinjeta.
    const existing = await ctx.db
      .query("messages")
      .withIndex("by_organization_and_external_id", (q) =>
        q.eq("organizationId", args.organizationId).eq("externalId", args.externalId)
      )
      .first();
    if (existing) {
      await discardDuplicateAttachments(ctx, existing, args.attachments);
      return existing._id;
    }

    const group = await ctx.db.get(args.groupChatId);
    if (!group || group.organizationId !== args.organizationId) return null;
    if (!group.monitored || !group.conversationId) return null;
    const conversation = await ctx.db.get(group.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) return null;

    const now = Date.now();
    const sentAt = args.sentAt && args.sentAt <= now ? args.sentAt : now;

    // D3: o vínculo com um contato só existe se o telefone JÁ for conhecido.
    const senderContactId = await recordParticipantFromMessage(
      ctx,
      group,
      { lid: args.senderLid, phone: args.senderPhone, name: args.senderName },
      sentAt
    );

    // leadContact: none (sala de grupo, sem lead)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: args.organizationId,
      conversationId: conversation._id,
      direction: "inbound",
      senderType: "contact",
      content: args.content,
      contentType: args.contentType || "text",
      attachments: args.attachments,
      externalId: args.externalId,
      ...(args.senderLid ? { senderLid: args.senderLid } : {}),
      ...(args.senderPhone ? { senderPhone: args.senderPhone } : {}),
      ...(args.senderName ? { senderName: args.senderName } : {}),
      ...(senderContactId ? { senderContactId } : {}),
      ...(args.mentions && args.mentions.length > 0 ? { mentions: args.mentions } : {}),
      ...(args.quotedParticipantJid
        ? { quotedParticipantJid: args.quotedParticipantJid }
        : {}),
      metadata: args.metadata,
      isInternal: false,
      createdAt: sentAt,
    }));

    if (args.attachments && args.attachments.length > 0) {
      await Promise.all(args.attachments.map((fileId) => ctx.db.patch(fileId, { messageId })));
    }
    await insertDeferredGroupMedia(ctx, {
      organizationId: args.organizationId,
      channelConfigId: args.channelConfigId,
      messageId,
      deferredMedia: args.deferredMedia,
      now,
    });

    await ctx.db.patch(conversation._id, {
      status: "active",
      lastMessageAt: Math.max(conversation.lastMessageAt ?? 0, sentAt),
      lastInboundAt: sentAt,
      messageCount: conversation.messageCount + 1,
      ...unreadFields((conversation.unreadCount ?? 0) + 1),
      updatedAt: now,
      ...(await lastMessagePatchForId(ctx, conversation, messageId)),
      ...(await metricsInboundPatch(ctx, { conversation, contentType: args.contentType, metadata: args.metadata, at: sentAt })),
    });

    // Foto da sala: o doc do grupo e a conversa JÁ estão lidos; o carimbo
    // `avatarNextCheckAt` decide sem nenhuma leitura nem escrita no caso comum.
    await maybeScheduleGroupAvatar(ctx, { group, conversation });

    // `activities` exige leadId e a timeline é do lead — num grupo o rastro da
    // sala vive em `groupChats.timeline`, e uma linha por mensagem a encheria.

    // Campanha para grupos (F5): SÓ `replied`. Nada de opt-out por palavra-chave
    // aqui — é o D13, e `applyCampaignInboundHooks` continua fora do grupo.
    await applyCampaignGroupReplyHook(ctx, { conversation, now: sentAt });

    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "group.message.received",
      payload: {
        messageId,
        conversationId: conversation._id,
        groupChatId: group._id,
        jid: group.jid,
        subject: group.subject,
        senderLid: args.senderLid,
        senderPhone: args.senderPhone,
        senderName: args.senderName,
        contactId: senderContactId,
        externalId: args.externalId,
      },
    });

    // Mídia: MESMOS gates do 1:1 (decididos dentro de cada action; sem o
    // interruptor ligado são no-op barato).
    await scheduleAudioTranscription(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
    });
    await schedulePdfRead(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      metadata: args.metadata,
    });

    // Tradução automática (F1): grupo nunca é traduzido — a conversa já
    // carregada vai junto e a porta sai sem nenhuma leitura (review #10).
    await scheduleMessageTranslation(ctx, { messageId, role: "inbound", conversation });
    if (args.contentType === "image" && args.attachments && args.attachments.length > 0) {
      await ctx.scheduler.runAfter(0, internal.vision.autoDescribe, { messageId });
    }

    // Mencionaram o NOSSO número: alguém do time precisa ver isso hoje, não na
    // próxima vez que abrir o inbox. Sem LLM — é comparação de JID.
    // A F4 acrescentou o alerta por PALAVRA (`ai.alertKeywords`), que reusa o
    // mesmo tipo de notificação: também é "olhe esta sala agora", também sem LLM.
    // O canal só é lido quando há menção a comparar (perf Convex I/O, fase 3):
    // sem `mentions`, `mentionsUs` é falso de qualquer jeito.
    const alertKeyword = matchesKeyword(args.content, group.ai?.alertKeywords);
    const config =
      args.mentions && args.mentions.length > 0 ? await ctx.db.get(args.channelConfigId) : null;
    if (mentionsUs(args.mentions, config?.bridgeLid, config?.bridgePhone) || alertKeyword) {
      const mentionCopy = (count: number, locale: UiLocale) =>
        notificationCopy(
          {
            type: "group_mention",
            groupName: group.subject,
            senderName: args.senderName,
            preview: args.content,
            ...(alertKeyword ? { keyword: alertKeyword } : {}),
            count,
          },
          { locale }
        );
      const recipients = await membersWithPermission(
        ctx,
        args.organizationId,
        "inbox",
        "reply"
      );
      for (const recipient of recipients) {
        await createNotification(ctx, {
          organizationId: args.organizationId,
          memberId: recipient._id,
          type: "group_mention",
          copyFor: (locale) => mentionCopy(1, locale),
          conversationId: conversation._id,
          channel: conversation.channel,
          groupChatId: group._id,
          // B2: menções da mesma sala em 10 min (contados da primeira) viram
          // um aviso só no sino ("3 menções…").
          // Cada menção é um evento: vai ao Telegram mesmo agrupada no sino (review B2).
          coalesce: {
            key: coalesceKeys.groupMention(group._id),
            windowMs: GROUP_MENTION_WINDOW_MS,
            render: mentionCopy,
            telegramOnPatch: true,
            // O push só vibra de novo depois da janela de renotify (5 min).
            pushOnlyAfterRenotifyWindow: true,
          },
        });
      }
    }

    // AGENTE DE GRUPO (F4). Deliberadamente NÃO é
    // `internal.attendant.internalEnqueueFromInbound`: o atendente 1:1
    // responderia a TODA mensagem de TODO membro e chamaria tools de lead numa
    // conversa que não tem lead. Quem decide se a IA foi CHAMADA (menção,
    // citação, nosso número, palavra-chave) e se ela PODE responder é o próprio
    // `groupAgent` — aqui só agendamos, e a mutation sai no-op barato quando a
    // org não tem IA. Grupo com a IA desligada (`ai.mode !== "mention"`) nem
    // agenda (perf Convex I/O, fase 3): a 1ª coisa que `internalEnqueueFromGroup`
    // faria seria reler mensagem, conversa, org e sala só para sair no-op.
    if (group.ai?.mode === "mention") {
      await ctx.scheduler.runAfter(0, internal.groupAgent.internalEnqueueFromGroup, {
        messageId,
      });
    }
    // Radar de oportunidade (§9.3): opt-in por grupo, em LOTE de 15 min. A
    // mutation faz o coalescing — mensagem nova não agenda um lote novo.
    if (group.ai?.opportunityRadar === true && args.content.trim().length >= RADAR_MIN_CHARS) {
      await ctx.scheduler.runAfter(0, internal.groupAgent.internalScheduleRadar, {
        groupChatId: group._id,
      });
    }
    return messageId;
  },
});

/**
 * Mensagem que saiu do NOSSO número dentro do grupo — o eco do que o CRM
 * enviou (morre na idempotência de `externalId`) ou o que alguém digitou no app
 * do celular. Mesmas regras do 1:1 (v0.56): `outbound` sem `senderId`, sem
 * mexer em `lastInboundAt` nem em `unreadCount`, sem visão; a nota de voz é
 * transcrita (mesmo gate do áudio do membro).
 */
export const internalReceiveGroupDeviceMessage = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    groupChatId: v.id("groupChats"),
    channelConfigId: v.id("channelConfigs"),
    externalId: v.string(),
    content: v.string(),
    contentType: v.optional(
      v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))
    ),
    attachments: v.optional(v.array(v.id("files"))),
    mentions: v.optional(v.array(v.string())),
    quotedParticipantJid: v.optional(v.string()),
    sentAt: v.optional(v.number()),
    metadata: v.optional(v.record(v.string(), v.any())),
    deferredMedia: deferredMediaArg,
  },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("messages")
      .withIndex("by_organization_and_external_id", (q) =>
        q.eq("organizationId", args.organizationId).eq("externalId", args.externalId)
      )
      .first();
    if (existing) {
      await discardDuplicateAttachments(ctx, existing, args.attachments);
      return existing._id;
    }

    const group = await ctx.db.get(args.groupChatId);
    if (!group || group.organizationId !== args.organizationId) return null;
    if (!group.monitored || !group.conversationId) return null;
    const conversation = await ctx.db.get(group.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) return null;

    const now = Date.now();
    const sentAt = args.sentAt && args.sentAt <= now ? args.sentAt : now;

    // leadContact: none (sala de grupo, sem lead)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: args.organizationId,
      conversationId: conversation._id,
      direction: "outbound",
      senderType: "human",
      content: args.content,
      contentType: args.contentType || "text",
      attachments: args.attachments,
      externalId: args.externalId,
      ...(args.mentions && args.mentions.length > 0 ? { mentions: args.mentions } : {}),
      ...(args.quotedParticipantJid
        ? { quotedParticipantJid: args.quotedParticipantJid }
        : {}),
      metadata: { ...(args.metadata ?? {}), via: "device" },
      deliveryStatus: "sent",
      isInternal: false,
      createdAt: sentAt,
    }));

    if (args.attachments && args.attachments.length > 0) {
      await Promise.all(args.attachments.map((fileId) => ctx.db.patch(fileId, { messageId })));
    }
    await insertDeferredGroupMedia(ctx, {
      organizationId: args.organizationId,
      channelConfigId: args.channelConfigId,
      messageId,
      deferredMedia: args.deferredMedia,
      now,
    });

    // Nunca anda para trás: a importação de histórico traz mensagens antigas.
    await ctx.db.patch(conversation._id, {
      status: "active",
      lastMessageAt: Math.max(conversation.lastMessageAt ?? 0, sentAt),
      messageCount: conversation.messageCount + 1,
      updatedAt: now,
      ...(await lastMessagePatchForId(ctx, conversation, messageId)),
      ...(await metricsOutboundPatch(ctx, { conversation, senderType: "human", at: sentAt, metadata: args.metadata, author: null })),
    });
    // Mesma granularidade de 1 min do ingest inbound (perf Convex I/O, fase 3):
    // "ativo há X" não precisa de mais, e cada patch reexecuta quem leu a sala.
    const groupLastMessageAt = Math.max(group.lastMessageAt ?? 0, sentAt);
    if (groupLastMessageAt - (group.lastMessageAt ?? 0) >= GROUP_ACTIVITY_GRANULARITY_MS) {
      await ctx.db.patch(group._id, {
        lastMessageAt: groupLastMessageAt,
        updatedAt: now,
      });
    }

    // Áudio adiado (política de mídia) não tem anexo ainda: quem agenda é o
    // download sob demanda (`groupMedia.internalCompleteDeferredMedia`).
    await scheduleAudioTranscription(ctx, {
      messageId,
      contentType: args.contentType,
      attachments: args.attachments,
      metadata: args.metadata,
    });

    // Tradução automática (F1): grupo nunca é traduzido — a conversa já
    // carregada vai junto e a porta sai sem nenhuma leitura (review #10).
    await scheduleMessageTranslation(ctx, { messageId, role: "inbound", conversation });

    return messageId;
  },
});

/**
 * Ordem do status de entrega: só sobe (`failed` é tratado à parte — sempre
 * aplica). Compartilhada pelo recibo de grupo e pelo 1 a 1.
 */
const DELIVERY_RANK = { sent: 1, delivered: 2, read: 3, failed: 0 } as const;

/**
 * Recibo de entrega/leitura dentro de um grupo.
 *
 * Num grupo o recibo chega UMA VEZ POR MEMBRO, então `deliveryStatus` só pode
 * subir no PRIMEIRO de cada tipo (é o que o próprio WhatsApp mostra: dois ticks
 * quando o primeiro recebeu, azul quando o primeiro leu) e quem confirmou vai
 * para `messages.readBy` — a UI da F2 mostra "lido por N".
 */
export const internalApplyGroupReceipt = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    externalIds: v.array(v.string()),
    status: v.union(v.literal("delivered"), v.literal("read"), v.literal("failed")),
    readerJid: v.optional(v.string()),
    at: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const externalId of args.externalIds) {
      const message = await ctx.db
        .query("messages")
        .withIndex("by_organization_and_external_id", (q) =>
          q.eq("organizationId", args.organizationId).eq("externalId", externalId)
        )
        .first();
      if (!message) continue;

      // Primeira leitura vence: se o membro já está em `readBy`, a lista fica
      // como está (o `at` da releitura NÃO é atualizado). `appendReadBy` sempre
      // devolve array novo — sem esta guarda todo "read" repetido reescrevia a
      // mensagem e reexecutava o Inbox inteiro (perf Convex I/O, fase 3).
      const alreadyRead =
        !!args.readerJid && (message.readBy ?? []).some((r) => r.jid === args.readerJid);
      const readBy =
        args.readerJid && args.status === "read" && !alreadyRead
          ? appendReadBy(message.readBy, args.readerJid, args.at)
          : message.readBy;

      // Nunca rebaixa: read > delivered > sent. Um membro que só recebeu não
      // pode apagar o "lido" que outro já confirmou.
      const current = message.deliveryStatus ?? "sent";
      const next =
        DELIVERY_RANK[args.status] > DELIVERY_RANK[current] || args.status === "failed"
          ? args.status
          : current;

      const statusChanged = next !== message.deliveryStatus;
      const patch: { deliveryStatus?: typeof next; readBy?: typeof readBy } = {};
      if (statusChanged) patch.deliveryStatus = next;
      if (readBy !== message.readBy) patch.readBy = readBy;
      // Recibo que não muda nada (o "delivered" do 2º membro em diante, o "read"
      // repetido) não escreve — nem `patch({})`.
      if (Object.keys(patch).length === 0) continue;
      await ctx.db.patch(message._id, patch);

      // Campanha com público `groups` posta NA SALA, e a linha da mensagem
      // carrega `metadata.campaign`. Sem esta chamada, `campaignRecipients`
      // ficava em `sent` para sempre e o relatório por sala mostrava entrega
      // zero numa campanha que entregou tudo (review de correção nº 16).
      // Só na TRANSIÇÃO do status agregado da mensagem: o recibo por MEMBRO
      // depois disso não muda o destinatário (`transitionRecipient` já não
      // rebaixava; agora nem é consultado).
      if (message.metadata?.campaign && statusChanged) {
        await applyCampaignDeliveryUpdate(ctx, {
          messageId: message._id,
          status: next,
          now: args.at,
        });
      }
    }
    return null;
  },
});

/**
 * "Digitando…" dentro de um grupo. A v1 guarda só o estado agregado (alguém
 * está digitando) no mesmo campo do 1:1 — quem digita por nome é refinamento
 * da UI (F2), e o campo por participante não existe ainda.
 */
export const internalSetGroupPresence = internalMutation({
  args: {
    channelConfigId: v.id("channelConfigs"),
    jid: v.string(),
    state: v.union(v.literal("composing"), v.literal("paused")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const group = await ctx.db
      .query("groupChats")
      .withIndex("by_channel_config_and_jid", (q) =>
        q.eq("channelConfigId", args.channelConfigId).eq("jid", args.jid)
      )
      .first();
    if (!group || !group.monitored || !group.conversationId) return null;
    const conversation = await ctx.db.get(group.conversationId);
    if (!conversation) return null;
    // Fase 4b: presença vive em `conversationRuntime` — patch na conversa
    // reexecutaria a lista do inbox, o thread aberto e afins a cada "digitando".
    await upsertRuntime(
      ctx,
      { organizationId: conversation.organizationId, conversationId: conversation._id },
      { contactPresence: { state: args.state, at: Date.now() } }
    );
    return null;
  },
});

// Internal: send a WhatsApp template message (re-engagement outside the 24h window).
// Served by REST `POST /api/v1/conversations/send-template` (and the MCP tool over it).
// Opt-out follows the same rule as `POST /conversations/start` (`startConversationCore`):
// refused with `OPT_OUT_ERROR_PREFIX` (REST 409 `optOut: true`) unless `optOutAck: true`,
// refused for `ai` members (HUMAN_ACK_REQUIRED_ERROR, like `notOnWhatsappAck`), and the
// acknowledged send is audited with severity `high`.
// `idempotencyKey` (optional, scoped per org + acting member): same key + same data within 24 h returns the first message
// without sending again (`created: false`); same key + other data = 409.
// Validation errors are `ConvexError` (REST 4xx), never a plain Error (500).
export const internalSendTemplate = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    teamMemberId: v.id("teamMembers"),
    templateName: v.string(),
    languageCode: v.string(),
    components: v.optional(v.array(v.any())),
    optOutAck: v.optional(v.boolean()),
    idempotencyKey: v.optional(v.string()),
    // REST: chave usada (agente × pessoa no aceite de opt-out; id na auditoria).
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    apiKeyId: v.optional(v.id("apiKeys")),
  },
  returns: v.object({ messageId: v.id("messages"), created: v.boolean() }),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new ConvexError("Membro não encontrado nesta organização");

    const conversation = await ctx.db.get(args.conversationId);
    // Conversa de outra org responde igual à inexistente (não confirma que o id existe).
    if (!conversation || teamMember.organizationId !== conversation.organizationId) {
      throw new ConvexError(CONVERSATION_NOT_FOUND);
    }
    await assertConversationAccess(ctx, teamMember, conversation);

    const now = Date.now();
    const fingerprint = fingerprintOf([
      args.conversationId,
      args.templateName,
      args.languageCode,
      args.components ?? null,
    ]);
    if (args.idempotencyKey !== undefined) {
      const replay = await matchRestIdempotency(
        ctx,
        {
          organizationId: conversation.organizationId,
          scope: "send_template",
          // Escopo por ator: a mesma chave de dois agentes da org são envios diferentes.
          actorMemberId: teamMember._id,
          key: args.idempotencyKey,
          fingerprint,
          now,
        },
        (message) => new ConvexError(message)
      );
      if (replay?.messageId) return { messageId: replay.messageId, created: false };
    }

    await assertOutboundAllowed(ctx, conversation.organizationId, now);
    if (conversation.channel !== "whatsapp") {
      if (conversation.channel === "instagram" || conversation.channel === "messenger") {
        throw new ConvexError("Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro.");
      }
      throw new ConvexError("Templates só valem em conversas de WhatsApp");
    }

    // Templates are exclusive to the official WhatsApp Cloud API. Reject them for a
    // bridge config before scheduling any dispatch — never call a template on the
    // gateway. Resolve the provider the same way dispatch does: the conversation's
    // config, falling back to the org's default active whatsapp config.
    // A conversa já é WhatsApp (guard acima), então o fallback "primeiro
    // WhatsApp ativo" nunca roda para outro canal; um channelConfigId de outro
    // canal é ignorado antes do `configProvider` (WA-only, fail-closed).
    let config = conversation.channelConfigId
      ? await ctx.db.get(conversation.channelConfigId)
      : null;
    if (config && config.channel !== "whatsapp") config = null;
    if (!config) {
      const configs = await ctx.db
        .query("channelConfigs")
        .withIndex("by_organization", (q) => q.eq("organizationId", conversation.organizationId))
        .collect();
      config = configs.find((c) => c.channel === "whatsapp" && c.status === "active") ?? null;
    }
    if (config && configProvider(config) === "bridge") {
      throw new ConvexError(
        "Templates são exclusivos da WhatsApp Cloud API oficial e não estão disponíveis no canal bridge"
      );
    }
    // Contatos fora do CRM: decide pelo número já resolvido acima (sem `ignoredCount` = sem leitura).
    await assertConversationSendNotIgnored(ctx, conversation, config);

    // Opt-out (mesma regra do /start): avisar, não travar — mas o aceite é explícito e auditado.
    // Telefone como o dispatch o lê; sem DDI também casa com o opt-out guardado com DDI.
    // Mesma regra do `POST /conversations/send` (`lib/restSendGuard.conversationRecipientOptedOut`).
    const optedOut = await conversationRecipientOptedOut(ctx, conversation);
    if (optedOut && args.optOutAck !== true) {
      throw new ConvexError(
        `${OPT_OUT_ERROR_PREFIX} Este número pediu para não receber mensagens. Confirme que quer continuar mesmo assim.`
      );
    }
    // O aceite é SEMPRE de uma pessoa (mesma regra do `notOnWhatsappAck` e do /start).
    // Prefixo `HUMAN_ONLY:`: a REST responde 403 `human_ack_required`, como no `/conversations/send`.
    if (optedOut && isAgentActor({ member: teamMember, apiKey: { actsAs: args.apiKeyActsAs } })) {
      throw new ConvexError(`${HUMAN_ONLY_PREFIX} ${HUMAN_ACK_REQUIRED_ERROR}`);
    }
    // Agente: as mesmas guardas de conversa e o mesmo teto do `POST /conversations/send` (o template é o jeito de
    // reabrir a janela, mas não passa por cima de humano, do Atendente nativo nem de "não é cliente").
    await assertAgentConversationGuards(ctx, { conversation, member: teamMember, now, apiKeyActsAs: args.apiKeyActsAs });
    await takeAgentSendSlot(ctx, { conversation, member: teamMember, isInternal: false, now, apiKeyActsAs: args.apiKeyActsAs });

    // Best-effort rendered body — the real text lives in Meta's template definition
    // leadContact: actor (template: human, ou ai se agente)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: conversation.organizationId,
      conversationId: args.conversationId,
      leadId: conversation.leadId,
      direction: "outbound",
      senderId: teamMember._id,
      senderType: teamMember.type === "ai" ? "ai" : "human",
      content: `[template] ${args.templateName}`,
      contentType: "text",
      isInternal: false,
      metadata: {
        template: {
          name: args.templateName,
          languageCode: args.languageCode,
          ...(args.components ? { components: args.components } : {}),
        },
      },
      createdAt: now,
    }));

    await ctx.db.patch(args.conversationId, {
      lastMessageAt: now,
      messageCount: conversation.messageCount + 1,
      updatedAt: now,
      ...(await lastMessagePatchForId(ctx, conversation, messageId)),
      ...(await metricsOutboundPatch(ctx, { conversation, senderType: teamMember.type === "ai" ? "ai" : "human", at: now, author: outboundAuthor(teamMember, args) })),
    });

    const lead = await getLeadRef(ctx.db, conversation.leadId);
    if (lead) {
      await ctx.db.patch(lead._id, {
        lastActivityAt: now,
        updatedAt: now,
        conversationStatus: "active",
        // Carimbo de contato (lib/leadContact): agente = IA, pessoa = humano.
        ...leadContactPatch(lead, { by: agentActorOf(teamMember, args.apiKeyActsAs) ? "ai" : "human", at: now }),
        ...(await firstReplyPatch(ctx, { lead, at: now, author: outboundAuthor(teamMember, args) })),
      });
    }

    await ctx.db.insert("auditLogs", {
      organizationId: conversation.organizationId,
      entityType: "message",
      entityId: messageId,
      action: "create",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      metadata: {
        conversationId: args.conversationId,
        leadId: conversation.leadId,
        templateName: args.templateName,
        ...(optedOut ? { optOutAcknowledged: true } : {}),
        ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}),
      },
      description: optedOut
        ? `Enviou template no WhatsApp para número em opt-out (aceite explícito)`
        : buildAuditDescription({ action: "create", entityType: "message", metadata: { conversationId: args.conversationId, leadId: conversation.leadId } }),
      severity: optedOut ? "high" : "low",
      createdAt: now,
    });

    if (conversation.leadId) {
      await ctx.db.insert("activities", {
        organizationId: conversation.organizationId,
        leadId: conversation.leadId,
        type: "message_sent",
        actorId: teamMember._id,
        actorType: teamMember.type === "ai" ? "ai" : "human",
        content: `Template "${args.templateName}" enviado via whatsapp`,
        metadata: { conversationId: args.conversationId, templateName: args.templateName },
        createdAt: now,
      });
    }

    await scheduleWebhookEvent(ctx, {
      organizationId: conversation.organizationId,
      event: "message.sent",
      payload: {
        messageId,
        conversationId: args.conversationId,
        leadId: conversation.leadId,
        channel: conversation.channel,
        senderType: teamMember.type === "ai" ? "ai" : "human",
        senderId: teamMember._id,
      },
    });

    await scheduleOutboundDispatch(ctx, conversation, messageId);

    if (args.idempotencyKey !== undefined) {
      await recordRestIdempotency(ctx, {
        organizationId: conversation.organizationId,
        scope: "send_template",
        actorMemberId: teamMember._id,
        key: args.idempotencyKey,
        fingerprint,
        conversationId: args.conversationId,
        messageId,
        now,
      });
    }

    return { messageId, created: true };
  },
});

// Internal: lookup a message by provider id (early idempotency check for ingest actions)
export const internalGetMessageByExternalId = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    externalId: v.string(),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db
      .query("messages")
      .withIndex("by_organization_and_external_id", (q) =>
        q.eq("organizationId", args.organizationId).eq("externalId", args.externalId)
      )
      .first();
  },
});

// Internal: Update delivery status of an outbound message by provider id (e.g. WhatsApp wamid)
export const internalUpdateDeliveryStatus = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    externalId: v.string(),
    status: v.union(
      v.literal("sent"),
      v.literal("delivered"),
      v.literal("read"),
      v.literal("failed")
    ),
    errorDetail: v.optional(v.string()),
    errorCode: v.optional(v.number()),
  },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => {
    const message = await ctx.db
      .query("messages")
      .withIndex("by_organization_and_external_id", (q) =>
        q.eq("organizationId", args.organizationId).eq("externalId", args.externalId)
      )
      .first();

    if (!message) {
      console.warn(`Delivery status for unknown externalId: ····${args.externalId.slice(-4)}`);
      return null;
    }

    // Nunca rebaixa e nunca reescreve igual (perf Convex I/O, fase 3): o
    // webhook da Meta/bridge chega fora de ordem e repetido, e cada patch
    // reexecutava as queries do Inbox que leram a mensagem. `failed` sempre
    // aplica (com o detalhe do erro, quando vier). Status que não sobe = no-op,
    // sem escrita e sem consultar o hook de campanha.
    const current = message.deliveryStatus ?? "sent";
    const isFailed = args.status === "failed";
    const statusChanged = args.status !== message.deliveryStatus;
    // Sem status gravado, qualquer recibo vale (inclusive o "sent" da Meta).
    const rises =
      message.deliveryStatus === undefined ||
      DELIVERY_RANK[args.status] > DELIVERY_RANK[current];
    // `failed` repetido com o MESMO detalhe/código não reescreve o metadata
    // nem chama o hook. Código DIFERENTE conta como mudança mesmo sem detalhe:
    // é como 131049/131050 se distinguem no hook de campanha.
    const detailChanged =
      isFailed && !!args.errorDetail && message.metadata?.deliveryError !== args.errorDetail;
    const codeChanged =
      isFailed && !!args.errorCode && message.metadata?.deliveryErrorCode !== args.errorCode;
    const writeError = detailChanged || codeChanged;
    if (!(isFailed ? statusChanged || writeError : rises)) {
      return message._id;
    }

    await ctx.db.patch(message._id, {
      ...(statusChanged ? { deliveryStatus: args.status } : {}),
      ...(writeError
        ? {
            metadata: {
              ...(message.metadata ?? {}),
              ...(args.errorDetail ? { deliveryError: args.errorDetail } : {}),
              ...(args.errorCode ? { deliveryErrorCode: args.errorCode } : {}),
            },
          }
        : {}),
    });
    if (statusChanged) {
      if (isFailed) await emitMessageSendFailed(ctx, message, { errorCode: args.errorCode, detail: args.errorDetail });
      else await emitMessageStatusUpdated(ctx, message, args.status);
    }

    // Campanhas: delivered/read/failed do webhook. Só mensagem de campanha
    // (mesma guarda do recibo de grupo) — fora dela o hook só consultava
    // `campaignRecipients.by_message` para não achar nada.
    if (message.metadata?.campaign) {
      await applyCampaignDeliveryUpdate(ctx, {
        messageId: message._id,
        status: args.status,
        errorCode: args.errorCode,
        errorDetail: args.errorDetail,
      });
    }

    return message._id;
  },
});

/**
 * Recibo por watermark (Meta Messaging F1, §4): toda outbound da conversa com
 * `createdAt <= watermark` sobe para `status` (nunca rebaixa, nunca toca
 * `failed`). Messenger manda watermark em delivery/read; o read do Instagram
 * vem por mid e chega aqui com o `createdAt` daquela mensagem. Limitado às
 * 200 mais recentes até a marca.
 */
export const internalMarkDeliveredUpToWatermark = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    watermark: v.number(),
    status: v.union(v.literal("delivered"), v.literal("read")),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_conversation_and_created", (q) =>
        q.eq("conversationId", args.conversationId).lte("createdAt", args.watermark)
      )
      .order("desc")
      .take(200);
    const raised: typeof rows = [];
    for (const m of rows) {
      if (m.direction !== "outbound" || !m.deliveryStatus || m.deliveryStatus === "failed") continue;
      if (DELIVERY_RANK[args.status] <= DELIVERY_RANK[m.deliveryStatus]) continue;
      await ctx.db.patch(m._id, { deliveryStatus: args.status });
      raised.push(m);
    }
    // UM evento agregado (`messageIds[]`, até 200) em vez de um job por mensagem.
    await emitMessagesStatusUpdated(ctx, raised, args.status);
    return raised.length;
  },
});

// A single reaction stored on a message's metadata.reactions array. One entry per
// distinct `sender` — the CONTACT is "contact"; a team member is their teamMemberId.
export interface StoredReaction {
  emoji: string;
  sender: string;
  senderName?: string;
  at: number;
}

// Upsert-or-remove one reaction on a message identified by its provider id. Shared
// by the inbound bridge path (contact reactions) and the outbound reaction path
// (team member reactions), so it is provider-agnostic. An empty `emoji` REMOVES the
// sender's reaction; a non-empty one replaces any prior reaction from that sender.
// Never bumps conversation counters — a reaction is not a message.
export const internalApplyReaction = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    targetExternalId: v.string(),
    emoji: v.string(),
    sender: v.string(),
    senderName: v.optional(v.string()),
    at: v.number(),
  },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => {
    const message = await ctx.db
      .query("messages")
      .withIndex("by_organization_and_external_id", (q) =>
        q.eq("organizationId", args.organizationId).eq("externalId", args.targetExternalId)
      )
      .first();

    if (!message) {
      // Target not found (e.g. reaction to a pre-integration message) — drop it.
      console.warn(`Reaction for unknown externalId: ${args.targetExternalId}`);
      return null;
    }

    const prior = (message.metadata?.reactions as StoredReaction[] | undefined) ?? [];
    const withoutSender = Array.isArray(prior)
      ? prior.filter((r) => r && r.sender !== args.sender)
      : [];
    const next =
      args.emoji.length > 0
        ? [
            ...withoutSender,
            {
              emoji: args.emoji,
              sender: args.sender,
              ...(args.senderName ? { senderName: args.senderName } : {}),
              at: args.at,
            },
          ]
        : withoutSender;

    await ctx.db.patch(message._id, {
      metadata: { ...(message.metadata ?? {}), reactions: next },
    });
    return message._id;
  },
});

const bridgeMessageMutationArgs = {
  organizationId: v.id("organizations"),
  channelConfigId: v.optional(v.id("channelConfigs")),
  targetExternalId: v.string(),
  isGroup: v.boolean(),
  fromMe: v.boolean(),
  chatPhone: v.optional(v.string()),
  groupJid: v.optional(v.string()),
  senderLid: v.optional(v.string()),
  senderPhone: v.optional(v.string()),
  at: v.number(),
};

// "Apagar para todos" vindo do bridge: marca `metadata.revoked` (nunca apaga a
// linha nem o conteúdo — o front esconde). Só o autor (ou admin do grupo)
// apaga; alvo desconhecido ou pedido de quem não pode é ignorado em silêncio.
export const internalApplyMessageRevoke = internalMutation({
  args: bridgeMessageMutationArgs,
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => await applyBridgeRevoke(ctx, args),
});

// Edição vinda do bridge: troca `content`, guarda o PRIMEIRO original em
// `metadata.previousContent` (cap 2000). Não re-enfileira IA nem transcrição.
export const internalApplyMessageEdit = internalMutation({
  args: { ...bridgeMessageMutationArgs, newContent: v.string() },
  returns: v.union(v.id("messages"), v.null()),
  handler: async (ctx, args) => await applyBridgeEdit(ctx, args),
});

// ── Reactions / read receipts / typing (public, permission-gated) ──

// React to a message as the current team member. `emoji: ""` removes the member's
// reaction. Patches metadata.reactions locally (optimistic) and, on a WhatsApp
// conversation, schedules a best-effort provider push (wuzapi /chat/react or the
// Meta reaction message). Requires inbox "reply".
export const reactToMessage = mutation({
  args: {
    messageId: v.id("messages"),
    emoji: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message) throw new Error("Message not found");
    const conversation = await ctx.db.get(message.conversationId);
    if (!conversation) throw new Error("Conversation not found");

    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    // Carteira por responsável: a conversa já está em mãos (o mesmo "não encontrada" de outra org).
    await assertConversationAccess(ctx, member, conversation);

    const now = Date.now();
    const prior = (message.metadata?.reactions as StoredReaction[] | undefined) ?? [];
    const withoutSender = Array.isArray(prior)
      ? prior.filter((r) => r && r.sender !== member._id)
      : [];
    const next =
      args.emoji.length > 0
        ? [...withoutSender, { emoji: args.emoji, sender: member._id, senderName: member.name, at: now }]
        : withoutSender;
    // Instagram/Messenger: o que a Meta não reproduz fica dito na própria mensagem
    // (`reactionNote`): Messenger não tem reação de saída; Instagram só aceita ❤️.
    const metaSurface =
      conversation.channel === "instagram" || conversation.channel === "messenger" ? conversation.channel : null;
    const nextMetadata: Record<string, unknown> = { ...(message.metadata ?? {}), reactions: next };
    if (metaSurface) {
      const note = reactionNoteFor(metaSurface, args.emoji, !!message.externalId);
      if (note) nextMetadata.reactionNote = note;
      else delete nextMetadata.reactionNote;
    }
    await ctx.db.patch(message._id, { metadata: nextMetadata });

    // Provider push: WhatsApp (bridge/Meta) e Instagram/Messenger; o resto fica local.
    if (conversation.channel === "whatsapp") {
      await ctx.scheduler.runAfter(0, internal.whatsapp.internalDispatchReaction, {
        messageId: message._id,
        emoji: args.emoji,
      });
    } else if (metaSurface) {
      await ctx.scheduler.runAfter(0, internal.metaMessaging.internalDispatchReaction, {
        messageId: message._id,
        emoji: args.emoji.length > 0 ? args.emoji : null,
      });
    }
    return null;
  },
});

// Mark the recent inbound messages of a conversation as read. The local
// watermark is `conversation.lastReadAt` (+ `unreadCount: 0`) — a single patch;
// since the perf Convex I/O fase 2 nothing writes `messages.metadata.readAt`
// anymore (it rewrote the whole metadata, `raw` included, of up to 20 messages
// per call, and every write re-ran the inbox queries). For a BRIDGE whatsapp
// conversation it also sends the read receipts to the gateway (Meta already
// best-effort marks read on dispatch, so we don't duplicate it there). A
// repeated call with nothing new since `lastReadAt` writes NOTHING.
// Requires inbox "view_own" (resolves the reader's own notifications); the
// read receipt and `unreadCount` need "view_all".
export const markConversationRead = mutation({
  args: {
    conversationId: v.id("conversations"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversation not found");

    // `view_own` basta para resolver os avisos do PRÓPRIO leitor; o recibo de
    // leitura e o `unreadCount` (estado da conversa inteira) exigem `view_all`.
    const reader = await requirePermission(ctx, conversation.organizationId, "inbox", "view_own");
    await assertConversationAccess(ctx, reader, conversation);
    await markConversationReadCore(ctx, conversation, reader);
    return null;
  },
});

/**
 * Núcleo de "marcar como lida" (sem sessão): o chamador autorizou `inbox:view_own` e a carteira.
 * Usado por `markConversationRead` (app) e pela REST (`restInbox.internalRestMarkRead`).
 * Devolve `true` quando o contador da conversa foi zerado agora.
 */
export async function markConversationReadCore(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  reader: Doc<"teamMembers">
): Promise<boolean> {
  const args = { conversationId: conversation._id };
  // B1: abrir a conversa lê os avisos DELA para ESTE membro (mensagem nova,
  // transferência, rascunho) — os de outros membros ficam como estão.
  await resolveEntityNotifications(ctx, {
    organizationId: conversation.organizationId,
    target: { conversationId: args.conversationId },
    memberId: reader._id,
    resolvedByMemberId: reader._id,
    reason: "conversation_opened",
    types: ["new_message", "conversation_transferred", "ai_draft_pending"],
  });

  if (!seesWholeInbox(reader)) return false;

  const now = Date.now();
  const lastReadAt = conversation.lastReadAt ?? 0;

  // Cap the batch: the newest 20 messages. (Older history is left as-is.)
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", args.conversationId))
    .order("desc")
    .take(20);
  // Inbound GRAVADO depois da última leitura (dedupe pelo `lastReadAt`).
  // Compara `_creationTime`, não `createdAt`: em grupo e em mensagem do
  // aparelho `createdAt` é o `sentAt` do WhatsApp, que pode ser ANTERIOR ao
  // `lastReadAt` (mídia lenta, reconexão) — a mensagem ficaria sem recibo.
  // O ingest lê/patcha este mesmo doc da conversa, então o OCC serializa os
  // dois e o `_creationTime` fica do lado certo da marca d'água.
  const newInbound = recent.filter(
    (m) => m.direction === "inbound" && m._creationTime > lastReadAt
  );
  if (newInbound.length === 0 && (conversation.unreadCount ?? 0) === 0) return false;

  // Zera o contador de não lidas da equipe (badge da sidebar + destaque na
  // lista) e avança a marca d'água — independe dos recibos logo abaixo.
  await ctx.db.patch(args.conversationId, { ...unreadFields(0), lastReadAt: now });
  // Foto de perfil do contato: só ao abrir com não lidas (o front chama esta
  // mutation a cada mensagem vista, a cada ~400 ms; sem não lidas retornamos
  // acima sem ler nada). Custo: lead + contato + 1 linha lateral; vencida →
  // agenda `internalMaybeSchedule`. Contato antigo SEM não lidas ganha a foto
  // quando escrever de novo (o ingest dispara o mesmo gatilho).
  if (
    conversation.channel === "whatsapp" &&
    conversation.kind !== "group" &&
    conversation.channelConfigId &&
    contactAvatarFetchEnabled()
  ) {
    const avatarLead = await getLeadRef(ctx.db, conversation.leadId);
    const avatarContact =
      avatarLead && avatarLead.organizationId === conversation.organizationId && avatarLead.contactId
        ? await ctx.db.get(avatarLead.contactId)
        : null;
    await maybeScheduleContactAvatar(ctx, { contact: avatarContact, conversation });
  }

  // Foto da sala (mesmo padrão): só ao abrir com não lidas; 1 leitura do doc do grupo.
  if (conversation.kind === "group" && conversation.groupChatId && contactAvatarFetchEnabled()) {
    const avatarGroup = await ctx.db.get(conversation.groupChatId);
    if (avatarGroup && avatarGroup.organizationId === conversation.organizationId) {
      await maybeScheduleGroupAvatar(ctx, { group: avatarGroup, conversation });
    }
  }

  // Instagram/Messenger: "visto" para o cliente (best-effort, um POST por leitura).
  if (conversation.channel === "instagram" || conversation.channel === "messenger") {
    await ctx.scheduler.runAfter(0, internal.metaMessaging.internalSenderAction, {
      conversationId: args.conversationId,
      action: "mark_seen",
    });
    return true;
  }

  // Recibo só para quem tem id do provedor. `metadata.readAt` legado (antes da
  // fase 2) continua respeitado, para não reenviar recibo de mensagem antiga
  // na primeira leitura de uma conversa ainda sem `lastReadAt`.
  const unread = newInbound.filter((m) => !!m.externalId && !m.metadata?.readAt);
  if (unread.length === 0) return true;

  if (conversation.channel === "whatsapp") {
    const { config, toPhone } = await resolveWhatsappTarget(ctx, conversation);
    if (config && configProvider(config) === "bridge" && toPhone) {
      if (conversation.kind === "group") {
        // Em grupo o `markread` do wuzapi precisa de DOIS endereços:
        // `ChatPhone` = a sala, `SenderPhone` = o AUTOR da mensagem lida.
        // Como cada mensagem tem um autor diferente, sai uma chamada por
        // autor (e mensagem sem autor conhecido fica de fora — mandar o JID
        // do grupo como remetente faria o gateway recusar o lote inteiro).
        const byAuthor = new Map<string, string[]>();
        for (const m of unread) {
          const author =
            m.senderLid ?? (m.senderPhone ? `${m.senderPhone}@s.whatsapp.net` : null);
          if (!author) continue;
          byAuthor.set(author, [...(byAuthor.get(author) ?? []), m.externalId!]);
        }
        for (const [author, ids] of byAuthor) {
          await ctx.scheduler.runAfter(0, internal.whatsapp.internalBridgeMarkRead, {
            configId: config._id,
            chatPhone: toPhone,
            senderPhone: author,
            externalIds: ids,
          });
        }
      } else {
        await ctx.scheduler.runAfter(0, internal.whatsapp.internalBridgeMarkRead, {
          configId: config._id,
          chatPhone: toPhone,
          externalIds: unread.map((m) => m.externalId!),
        });
      }
    }
  }
  return true;
}

// ── Controle explícito da IA por conversa (flag durável — nada de heurística
// de "escanear mensagens recentes"; a elegibilidade do atendente lê isto) ──

// Pausa/retoma o atendente IA nesta conversa. Pausa = indefinida até reativar.
export const setAiPaused = mutation({
  args: {
    conversationId: v.id("conversations"),
    paused: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);
    await setAiPausedCore(ctx, { conversation, member, paused: args.paused });
    return null;
  },
});

/**
 * Núcleo de "Pausar/retomar a IA" (sem sessão; o chamador autorizou `inbox:reply` e a carteira).
 * App (`setAiPaused`) e REST (`restInbox.internalRestSetAiPaused`, `via: "api"` na atividade).
 */
export async function setAiPausedCore(
  ctx: MutationCtx,
  params: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    paused: boolean;
    via?: "api";
    /** REST: a chave age como agente (`lib/restAgentOwnership.isRestAgent`). O app nunca passa: quem clica é pessoa. */
    agent?: boolean;
  }
): Promise<void> {
  const { conversation, member } = params;
  const now = Date.now();
  // Retomar carimba `aiResumedAt` para que mensagem do aparelho anterior à retomada, entregue depois, não pause de
  // novo. Só com a espera por resposta ligada (ou marcada na conversa): sem a opção, nada muda.
  const stampResume =
    !params.paused &&
    (conversation.aiPauseInfo !== undefined || isHumanHoldOn(await ctx.db.get(conversation.organizationId)));
  await ctx.db.patch(conversation._id, {
    // Só a pausa feita por agente fica marcada; qualquer outra (pessoa no app, retomada) limpa.
    ...aiPauseFields(params.paused ? Number.MAX_SAFE_INTEGER : undefined, params.agent === true ? member._id : undefined),
    ...(stampResume ? { aiResumedAt: now } : {}),
    updatedAt: now,
  });
  // Pessoa pausou: se o cliente está sem resposta, começa a contar a volta à IA (`lib/assumeIdle`).
  if (params.paused && params.agent !== true && member.type === "human") {
    await armAssumeIdle(ctx, conversation._id, { takeoverBy: member._id });
  }

  if (conversation.leadId) {
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: conversation.leadId,
      type: "note",
      actorId: member._id,
      actorType: member.type === "ai" ? "ai" : "human",
      content: params.paused ? "IA pausada nesta conversa" : "IA reativada nesta conversa",
      metadata: { conversationId: conversation._id, ...(params.via ? { via: params.via } : {}) },
      createdAt: now,
    });
  }
}

// "Assumir conversa": pausa a IA E atribui o lead ao humano numa só transação.
// O commit transacional do atendente (internalCommitAiReply) relê estes campos —
// uma run de IA em voo aborta o envio ao ver a pausa/atribuição.
export const assumeConversation = mutation({
  args: { conversationId: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);
    await assumeConversationCore(ctx, { conversation, member });
    return null;
  },
});

/** Núcleo de "Assumir conversa" (sem sessão; o chamador autorizou `inbox:reply` e a org). */
export async function assumeConversationCore(
  ctx: MutationCtx,
  params: { conversation: Doc<"conversations">; member: Doc<"teamMembers">; via?: "telegram" | "telegram_auto" | "copilot" }
): Promise<void> {
  const { conversation, member } = params;
  const args = { conversationId: conversation._id };
  const now = Date.now();
  await ctx.db.patch(args.conversationId, {
    ...aiPauseFields(Number.MAX_SAFE_INTEGER),
    updatedAt: now,
  });

  // Follow-ups que a IA tinha agendado aqui passam a ser de quem assumiu —
  // com aviso no sino, nunca sumindo em silêncio.
  await escalateFollowUpsOfConversation(
    ctx,
    args.conversationId,
    `${member.name} assumiu a conversa`,
    { assignTo: member._id }
  );

  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead) {
    await assignLeadCore(ctx, {
      lead,
      toMemberId: member._id,
      actor: member,
      via: "assume",
      notify: "none",
      audit: { description: `Assumiu a conversa e o lead '${lead.title}'`, metadata: { assumedConversation: true } },
      activity: "caller", // logo abaixo: "assumiu a conversa" sai mesmo quando o lead já era dele
      now,
    });
  }

  if (conversation.leadId) {
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: conversation.leadId,
      type: "assignment",
      actorId: member._id,
      actorType: "human",
      content: `${member.name} assumiu a conversa (IA pausada)`,
      metadata: { conversationId: args.conversationId, ...(params.via ? { via: params.via } : {}) },
      createdAt: now,
    });
  }

  // Cliente já esperando ao assumir: a contagem da volta à IA começa agora (`lib/assumeIdle`).
  if (member.type === "human") await armAssumeIdle(ctx, args.conversationId, { takeoverBy: member._id });
}

// Send a typing indicator ("composing") / stopped ("paused") to the contact.
// Best-effort and stateless — bridge whatsapp only (Meta Cloud API has no typing
// presence in this integration); silently no-ops otherwise. Requires inbox "reply".
export const sendTypingState = mutation({
  args: {
    conversationId: v.id("conversations"),
    state: v.union(v.literal("composing"), v.literal("paused")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversation not found");

    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);

    if (conversation.channel === "instagram" || conversation.channel === "messenger") {
      // Meta Messaging F2: typing_on/typing_off, só dentro da janela de serviço.
      // `typing_on` com throttle de 5 s por conversa; `typing_off` só se houve `on`.
      const now = Date.now();
      if (!metaConversationWindow(conversation.channel, conversation, now).open) return null;
      const runtime = await getRuntime(ctx, conversation._id);
      const ref = { organizationId: conversation.organizationId, conversationId: conversation._id };
      if (args.state === "composing") {
        if (runtime?.metaTypingAt !== undefined && now - runtime.metaTypingAt < 5000) return null;
        await upsertRuntime(ctx, ref, { metaTypingAt: now }, runtime);
      } else {
        if (runtime?.metaTypingAt === undefined) return null;
        await upsertRuntime(ctx, ref, { metaTypingAt: undefined }, runtime);
      }
      await ctx.scheduler.runAfter(0, internal.metaMessaging.internalSenderAction, {
        conversationId: conversation._id,
        action: args.state === "composing" ? "typing_on" : "typing_off",
      });
      return null;
    }
    if (conversation.channel !== "whatsapp") return null;
    const { config, toPhone } = await resolveWhatsappTarget(ctx, conversation);
    if (config && configProvider(config) === "bridge" && toPhone) {
      await ctx.scheduler.runAfter(0, internal.whatsapp.internalBridgeSendPresence, {
        configId: config._id,
        toPhone,
        state: args.state,
      });
    }
    return null;
  },
});

const LIST_FIELDS_BACKFILL_PAGE_SIZE = 200;

/**
 * Backfill da desnormalização da lista do inbox (perf Convex I/O, fase 4c):
 * prévia da última mensagem NÃO interna (onda 2: nota interna/rascunho da IA
 * deixaram de ser prévia — rodar de novo re-deriva as prévias "Nota: …"),
 * nome/contagem do grupo e provider do canal.
 * Grava só o que falta/difere (idempotente); `dryRun` (default) só conta.
 * Em `dryRun:false` se re-agenda pelo cursor até o fim.
 *
 *   npx convex run conversations:internalBackfillListFields '{"dryRun":true}'
 *   npx convex run conversations:internalBackfillListFields '{"dryRun":false}'
 */
export const internalBackfillListFields = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    organizationId: v.optional(v.id("organizations")),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    patched: v.number(),
    lastMessageFixed: v.number(),
    groupFixed: v.number(),
    providerFixed: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const paginationOpts = {
      numItems: LIST_FIELDS_BACKFILL_PAGE_SIZE,
      cursor: args.cursor ?? null,
    };
    const page = args.organizationId
      ? await ctx.db
          .query("conversations")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId!))
          .paginate(paginationOpts)
      : await ctx.db.query("conversations").paginate(paginationOpts);

    const configCache = new Map<string, Doc<"channelConfigs"> | null>();
    let patched = 0;
    let lastMessageFixed = 0;
    let groupFixed = 0;
    let providerFixed = 0;
    for (const conversation of page.page) {
      // Última NÃO interna (onda 2 de I/O); desconhecida = não mexe na prévia.
      const found = await findLastPreviewMessage(ctx, conversation._id);
      const lastMessage = found.unknown ? undefined : found.message;
      const group =
        conversation.kind === "group" && conversation.groupChatId
          ? await ctx.db.get(conversation.groupChatId)
          : null;
      let config: Doc<"channelConfigs"> | null = null;
      if (conversation.channelConfigId) {
        if (!configCache.has(conversation.channelConfigId)) {
          configCache.set(conversation.channelConfigId, await ctx.db.get(conversation.channelConfigId));
        }
        config = configCache.get(conversation.channelConfigId) ?? null;
      }
      const plan = listFieldsBackfillPatch(conversation, { lastMessage, group, config });
      if (Object.keys(plan.patch).length === 0) continue;
      patched++;
      if (plan.lastMessage) lastMessageFixed++;
      if (plan.group) groupFixed++;
      if (plan.provider) providerFixed++;
      // Sem `updatedAt`: espelho de dado existente, não mudança da conversa.
      if (!dryRun) await ctx.db.patch(conversation._id, plan.patch);
    }

    const continueCursor = page.isDone ? null : page.continueCursor;
    let scheduledNext = false;
    if (!dryRun && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.conversations.internalBackfillListFields, {
        dryRun: false,
        cursor: page.continueCursor,
        ...(args.organizationId ? { organizationId: args.organizationId } : {}),
      });
      scheduledNext = true;
    }

    return {
      dryRun,
      scanned: page.page.length,
      patched,
      lastMessageFixed,
      groupFixed,
      providerFixed,
      isDone: page.isDone,
      continueCursor,
      scheduledNext,
    };
  },
});
