import { v, ConvexError } from "convex/values";
import { noteChannelConnected } from "./lib/platformActivation";
import { emitChannelConnected } from "./lib/channelHealthSignals";
import { assertModule, modulesOf } from "./lib/orgModules";
import { configTransport, isWhatsappTransport } from "./lib/channelTransport";
import { fetchDebugToken, graphGetJson, isGraphAuthError } from "./lib/metaHealth";
import {
  query,
  action,
  mutation,
  internalQuery,
  internalMutation,
  internalAction,
  MutationCtx,
  QueryCtx,
  ActionCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { requireAuth, requirePermission, requireAccountWithEmail, assertAssignableMember } from "./lib/auth";
import { MAX_CHANNEL_OWNERS, buildMemberScope, normalizeOwnerIds, ownsChannel, seesWholeOrg } from "./lib/memberScope";
import { assertPlanWritable } from "./lib/readOnly";
import { patchChannelTranscriptionCore } from "./lib/attendantConfigOps";
import { applyOnboardingDefaultsToNewChannel } from "./lib/onboardingChannelDefaults";
import { buildAuditDescription } from "./lib/auditDescription";
import { encryptSecret, decryptSecret, secretLast4 } from "./lib/secretCrypto";
import { normalizeHistoryDays, normalizeHistoryLimit } from "./lib/bridgeHistory";
import {
  BRIDGE_PRESENCE_AFTER_CONNECT_MS,
  bridgeFetchJson,
  bridgeWebhookUrl,
  normalizeBridgeBaseUrl,
  resolveBridgePhone,
} from "./lib/bridgeGateway";
import { runBridgeReconnectStep, type ReconnectStep } from "./lib/channelReconnectCore";
import { auditIgnoredListDroppedWithChannel } from "./lib/ignoredChatsOps";
import { deleteDeviceAutoTexts } from "./lib/humanHold";
import { friendlyPairingError } from "./lib/pairingErrors";
import { consumePairingAttempt } from "./lib/pairingQuota";
import { normalizeCampaignPhone } from "./lib/phone";
import { resolveDefaultCountry } from "./lib/orgPhone";
import { formatTime } from "./lib/telegramNotifications";
// Old importers (`channelHealth.ts`) keep `import { bridgeFetchJson } from "./channelConfigs"`.
export { bridgeFetchJson };
import { pauseCampaignsForChannel } from "./lib/campaignHooks";
import { deleteBlobIfUnreferenced } from "./lib/fileRefs";
import { deleteFileRow } from "./lib/storageUsage";
import { resolveEntityNotifications } from "./lib/notificationResolve";
import {
  buildBridgeConnectRequest,
  buildBridgeHmacConfigRequest,
  buildBridgeAdminUsersRequest,
  buildBridgeLogoutRequest,
  buildBridgeProvisionRequest,
  buildBridgeQrRequest,
  buildBridgeStatusRequest,
  mapBridgeSessionState,
  parseBridgeProvisionResponse,
  parseBridgeQrResponse,
  parseBridgeStatusResponse,
  phoneFromAdminUsers,
  phoneFromJid,
  type BridgeHttpRequest,
  type BridgeSessionState,
} from "./lib/bridgeSession";

const bridgeSessionStateValidator = v.union(
  v.literal("connected"),
  v.literal("connecting"),
  v.literal("qr"),
  v.literal("disconnected"),
  v.literal("banned"),
  v.literal("logged_out"),
  v.literal("temporarily_banned"),
  v.literal("outdated")
);



const GRAPH_API_BASE = "https://graph.facebook.com/v23.0";

// Widened for internal readers; the PUBLIC createChannelConfig stays WhatsApp-only (Instagram/Messenger
// configs are created only by metaMessaging.internalUpsertMetaChannelConfigs after OAuth).
const channelValidator = v.union(v.literal("whatsapp"), v.literal("instagram"), v.literal("messenger"));
const providerValidator = v.union(v.literal("meta"), v.literal("bridge"));
const statusValidator = v.union(v.literal("active"), v.literal("disabled"), v.literal("error"));

// Normalize the provider of a WhatsApp config. Legacy rows predate the `provider`
// field, so undefined always means the original Meta Cloud API transport.
// WhatsApp-only and FAIL-CLOSED (Meta Messaging F0.2): a config of another channel
// (instagram/messenger) throws instead of silently becoming "meta". Generic
// transport decisions use `configTransport` (lib/channelTransport.ts).
export function configProvider(config: {
  channel?: string;
  provider?: "meta" | "bridge" | null;
}): "meta" | "bridge" {
  if (config.channel !== undefined && config.channel !== "whatsapp") {
    throw new Error(`configProvider: config não é WhatsApp (channel=${config.channel})`);
  }
  return config.provider === "bridge" ? "bridge" : "meta";
}


// Masked shape returned to clients — encrypted fields never leave the server.
// Shape stays backward-compatible for Meta configs; bridge-only fields are null
// on Meta configs and Meta-only fields are null on bridge configs.
type MetaMaskExtras = {
  metaAuthState: "ok" | "reauth_required" | "revoked" | null;
  metaSubscribed: boolean | null;
  metaConnectedBy: { memberId: Id<"teamMembers">; name: string } | null;
  hasMetaToken: boolean;
  metaAuthDetail: string | null;
  metaDataAccessExpiresAt: number | null;
  metaLastHealthAt: number | null;
  metaAvatarUrl: string | null;
};
const NO_META_EXTRAS: MetaMaskExtras = {
  metaAuthState: null,
  metaSubscribed: null,
  metaConnectedBy: null,
  hasMetaToken: false,
  metaAuthDetail: null,
  metaDataAccessExpiresAt: null,
  metaLastHealthAt: null,
  metaAvatarUrl: null,
};

/** URL assinada da foto do NEGÓCIO (uma leitura de `files`); `null` sem foto ou de outra org. */
async function accountAvatarUrl(ctx: QueryCtx, config: Doc<"channelConfigs">): Promise<string | null> {
  if (!config.metaAccountAvatarFileId) return null;
  const file = await ctx.db.get(config.metaAccountAvatarFileId);
  if (!file || file.organizationId !== config.organizationId) return null;
  return await ctx.storage.getUrl(file.storageId as Id<"_storage">);
}

function maskConfig(config: Doc<"channelConfigs">, meta: MetaMaskExtras = NO_META_EXTRAS) {
  return {
    // Meta Messaging (Instagram/Messenger). Token NUNCA sai: só `hasMetaToken`.
    transport: configTransport(config),
    metaConnectionId: config.metaConnectionId ?? null,
    messengerPageId: config.messengerPageId ?? null,
    instagramAccountId: config.instagramAccountId ?? null,
    metaAccountLabel: config.metaAccountLabel ?? null,
    metaAccountHandle: config.metaAccountHandle ?? null,
    metaAuthState: meta.metaAuthState,
    metaSubscribed: meta.metaSubscribed,
    metaConnectedBy: meta.metaConnectedBy,
    hasMetaToken: meta.hasMetaToken,
    metaAuthDetail: meta.metaAuthDetail,
    metaDataAccessExpiresAt: meta.metaDataAccessExpiresAt,
    metaLastHealthAt: meta.metaLastHealthAt,
    metaAvatarUrl: meta.metaAvatarUrl,
    disabledByModuleAt: config.disabledByModuleAt ?? null,
    _id: config._id,
    organizationId: config.organizationId,
    channel: config.channel,
    // Listagem genérica: `configProvider` é WA-only (fail-closed). Canal Meta Messaging
    // devolve null aqui; o transporte está em `transport`.
    provider: config.channel === "whatsapp" ? configProvider(config) : null,
    displayName: config.displayName,
    // Meta fields
    phoneNumberId: config.phoneNumberId ?? null,
    wabaId: config.wabaId ?? null,
    displayPhoneNumber: config.displayPhoneNumber ?? null,
    verifyToken: config.verifyToken ?? null,
    appSecretMasked: config.appSecretLast4 ? `…${config.appSecretLast4}` : null,
    accessTokenMasked: config.accessTokenLast4 ? `…${config.accessTokenLast4}` : null,
    hasAppSecret: config.appSecretEncrypted != null,
    hasToken: config.accessTokenEncrypted != null,
    // Bridge fields
    bridgeBaseUrl: config.bridgeBaseUrl ?? null,
    bridgeInstanceId: config.bridgeInstanceId ?? null,
    bridgeTokenMasked: config.bridgeTokenLast4 ? `…${config.bridgeTokenLast4}` : null,
    hasBridgeToken: config.bridgeTokenEncrypted != null,
    bridgeSessionState: config.bridgeSessionState ?? null,
    autoTranscribeAudio: config.autoTranscribeAudio ?? false,
    // Bridge: o celular continua notificando? Ausente = true (padrão do CRM).
    bridgePhoneNotifications: config.bridgePhoneNotifications ?? true,
    // Histórico do aparelho (só bridge). Os números vêm já normalizados para os
    // limites aceitos, então a UI mostra o valor que de fato vale em runtime —
    // e não um campo vazio que o servidor silenciosamente trataria como default.
    bridgeHistoryEnabled: config.bridgeHistoryEnabled === true,
    bridgeHistoryLimit: normalizeHistoryLimit(config.bridgeHistoryLimit),
    bridgeHistoryDays: normalizeHistoryDays(config.bridgeHistoryDays),
    bridgeHistoryLastSyncAt: config.bridgeHistoryLastSyncAt ?? null,
    bridgeHistoryLastResult: config.bridgeHistoryLastResult ?? null,
    // Carteira por responsável: ids dos responsáveis pelo número (pode conter membro removido;
    // a UI cruza com a equipe ativa). Ausente = [].
    ownerMemberIds: config.ownerMemberIds ?? [],
    status: config.status,
    lastHealthCheckAt: config.lastHealthCheckAt ?? null,
    healthDetail: config.healthDetail ?? null,
    createdAt: config.createdAt,
    updatedAt: config.updatedAt,
  };
}

// List channel configs for an organization (masked secrets)
export const getChannelConfigs = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");

    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    // Configs Meta Messaging: 1 leitura de conexão + 1 de membro por config (poucas linhas).
    const out = [];
    for (const config of configs) {
      let extras = NO_META_EXTRAS;
      if (config.metaConnectionId) {
        const conn = await ctx.db.get(config.metaConnectionId);
        if (conn && conn.organizationId === config.organizationId) {
          const member = await ctx.db.get(conn.connectedByMemberId);
          extras = {
            metaAuthState: conn.authState,
            metaSubscribed: conn.subscribedAt !== undefined,
            metaConnectedBy: member ? { memberId: member._id, name: member.name } : null,
            hasMetaToken: conn.tokenEncrypted !== "",
            metaAuthDetail: conn.authDetail ?? null,
            metaDataAccessExpiresAt: conn.dataAccessExpiresAt ?? null,
            metaLastHealthAt: conn.lastHealthAt ?? null,
            metaAvatarUrl: await accountAvatarUrl(ctx, config),
          };
        }
      }
      out.push(maskConfig(config, extras));
    }
    return out;
  },
});

/** "WhatsApp ····1234" quando o canal não tem nome próprio. */
function whatsappFallbackLabel(phone: string | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `WhatsApp ····${digits.slice(-4)}` : "WhatsApp";
}

/**
 * Contas de canal da org para o inbox (D11): rótulo, @ e estado, juntados no
 * front por `channelConfigId`. O rótulo NUNCA é copiado nas conversas. Lê N
 * configs da org (tipicamente 1 a 5) + a conexão Meta de cada um. Nunca token,
 * nunca `phoneNumberId`; telefone só com os 4 últimos dígitos.
 */
export const getInboxChannelAccounts = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      _id: v.id("channelConfigs"),
      channel: channelValidator,
      transport: v.union(v.literal("meta"), v.literal("bridge"), v.literal("instagram"), v.literal("messenger")),
      label: v.string(),
      handle: v.union(v.string(), v.null()),
      avatarUrl: v.union(v.string(), v.null()),
      status: statusValidator,
      authState: v.union(v.literal("ok"), v.literal("reauth_required"), v.literal("revoked"), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    // Módulo desligado = UI do Instagram/Messenger some (D12); WhatsApp segue.
    const modules = modulesOf(await ctx.db.get(args.organizationId));
    const metaOn = modules.metaMessaging;
    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(100);
    // Carteira por responsável: o membro restrito só vê os números de que é responsável. O escopo
    // sai das linhas já lidas (sem leitura extra; quem vê tudo nem monta o conjunto).
    const scope = modules.memberScope && !seesWholeOrg(member)
      ? buildMemberScope(member, true, configs)
      : null;
    const out = [];
    for (const config of configs) {
      if (scope && !ownsChannel(scope, config._id)) continue;
      const isMeta = config.channel === "instagram" || config.channel === "messenger";
      if (isMeta && (!metaOn || config.disabledByModuleAt !== undefined)) continue;
      const transport = configTransport(config);
      let label: string;
      let handle: string | null = null;
      let authState: "ok" | "reauth_required" | "revoked" | null = null;
      if (config.channel === "whatsapp") {
        const phone = config.displayPhoneNumber ?? config.bridgePhone;
        label = config.displayName?.trim() || whatsappFallbackLabel(phone);
        const digits = (phone ?? "").replace(/\D/g, "");
        handle = digits.length >= 4 ? `····${digits.slice(-4)}` : null;
      } else {
        if (config.channel === "instagram") {
          label = config.metaAccountHandle || config.metaAccountLabel || config.displayName || "Instagram";
        } else {
          label = config.metaAccountLabel || config.displayName || "Messenger";
        }
        handle = config.metaAccountHandle ?? null;
        if (config.metaConnectionId) {
          const conn = await ctx.db.get(config.metaConnectionId);
          if (conn && conn.organizationId === config.organizationId) authState = conn.authState;
        }
      }
      out.push({
        _id: config._id,
        channel: config.channel,
        transport,
        label,
        handle,
        avatarUrl: isMeta ? await accountAvatarUrl(ctx, config) : null,
        status: config.status,
        authState,
      });
    }
    return out;
  },
});

const META_STATS_CONVERSATIONS = 50;
const META_STATS_MESSAGES_PER_CONVERSATION = 40;

/**
 * Estatísticas de UMA conta Instagram/Messenger: conversas pelo índice da conta
 * (as 50 mais recentes, não arquivadas) e as últimas mensagens de cada uma.
 * `sampled` avisa quando algum teto cortou.
 */
async function metaAccountStats(ctx: QueryCtx, config: Doc<"channelConfigs">, since: number) {
  const conversations = await ctx.db
    .query("conversations")
    .withIndex("by_organization_and_channel_config_and_archived_and_last_message", (q) =>
      q.eq("organizationId", config.organizationId).eq("channelConfigId", config._id).eq("archivedAt", undefined)
    )
    .order("desc")
    .take(META_STATS_CONVERSATIONS);
  let sent = 0;
  let delivered = 0;
  let read = 0;
  let failed = 0;
  let inbound = 0;
  let lastInboundAt: number | null = null;
  let lastOutboundAt: number | null = null;
  let sampled = conversations.length === META_STATS_CONVERSATIONS;
  for (const conv of conversations) {
    const messages = await ctx.db
      .query("messages")
      .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conv._id))
      .order("desc")
      .take(META_STATS_MESSAGES_PER_CONVERSATION);
    if (messages.length === META_STATS_MESSAGES_PER_CONVERSATION) sampled = true;
    for (const m of messages) {
      if (m.isInternal) continue;
      if (m.direction === "outbound") {
        if (lastOutboundAt === null || m.createdAt > lastOutboundAt) lastOutboundAt = m.createdAt;
        if (m.createdAt < since) continue;
        sent++;
        if (m.deliveryStatus === "delivered") delivered++;
        else if (m.deliveryStatus === "read") {
          delivered++;
          read++;
        } else if (m.deliveryStatus === "failed") failed++;
      } else if (m.direction === "inbound") {
        if (lastInboundAt === null || m.createdAt > lastInboundAt) lastInboundAt = m.createdAt;
        if (m.createdAt >= since) inbound++;
      }
    }
  }
  return { sent, delivered, read, failed, inbound, lastInboundAt, lastOutboundAt, sampled };
}

// Saúde do canal WhatsApp: métricas de entrega sobre as mensagens recentes da
// org (janela `since`, teto de CHANNEL_STATS_SCAN_CAP — `sampled` avisa quando
// o teto cortou).
// Teto de mensagens lidas por chamada: a query é reativa e relê tudo a cada
// mensagem nova da org, então o custo de Database I/O é proporcional a ele.
// Acima do teto, os números viram amostra das mensagens mais recentes (`sampled`).
export const CHANNEL_STATS_SCAN_CAP = 300;

export const getChannelStats = query({
  args: {
    organizationId: v.id("organizations"),
    since: v.number(), // timestamp do início da janela (calculado no cliente)
    // Instagram/Messenger (F4): conta a conta pedida. Ausente ou WhatsApp = o
    // cálculo de sempre (todas as conversas WhatsApp da org).
    configId: v.optional(v.id("channelConfigs")),
  },
  returns: v.object({
    sent: v.number(),
    delivered: v.number(),
    read: v.number(),
    failed: v.number(),
    inbound: v.number(),
    lastInboundAt: v.union(v.number(), v.null()),
    lastOutboundAt: v.union(v.number(), v.null()),
    sampled: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");

    if (args.configId) {
      const config = await ctx.db.get(args.configId);
      if (!config || config.organizationId !== args.organizationId) {
        throw new ConvexError("Canal não encontrado.");
      }
      if (config.channel === "instagram" || config.channel === "messenger") {
        return await metaAccountStats(ctx, config, args.since);
      }
    }

    const recent = await ctx.db
      .query("messages")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(CHANNEL_STATS_SCAN_CAP);

    // Só mensagens de conversas WhatsApp contam para a saúde do canal.
    const convIds = Array.from(new Set(recent.map((m) => m.conversationId)));
    const convDocs = await Promise.all(convIds.map((id) => ctx.db.get(id)));
    const whatsappConvIds = new Set(
      convDocs.filter((c) => c?.channel === "whatsapp").map((c) => c!._id)
    );

    let sent = 0;
    let delivered = 0;
    let read = 0;
    let failed = 0;
    let inbound = 0;
    let lastInboundAt: number | null = null;
    let lastOutboundAt: number | null = null;

    for (const m of recent) {
      if (!whatsappConvIds.has(m.conversationId) || m.isInternal) continue;
      if (m.direction === "outbound") {
        if (lastOutboundAt === null) lastOutboundAt = m.createdAt;
        if (m.createdAt < args.since) continue;
        sent++;
        if (m.deliveryStatus === "delivered") delivered++;
        else if (m.deliveryStatus === "read") {
          delivered++;
          read++;
        } else if (m.deliveryStatus === "failed") failed++;
      } else if (m.direction === "inbound") {
        if (lastInboundAt === null) lastInboundAt = m.createdAt;
        if (m.createdAt >= args.since) inbound++;
      }
    }

    return {
      sent,
      delivered,
      read,
      failed,
      inbound,
      lastInboundAt,
      lastOutboundAt,
      sampled: recent.length === CHANNEL_STATS_SCAN_CAP,
    };
  },
});

// Create a channel config — encrypts secrets, then persists via internal mutation.
// `provider` defaults to "meta" for backward compatibility. Meta configs require
// the 5 Cloud API fields; bridge configs require the 3 gateway fields. Mixing
// fields across providers is rejected.
export const createChannelConfig = action({
  args: {
    organizationId: v.id("organizations"),
    channel: v.literal("whatsapp"),
    provider: v.optional(providerValidator),
    displayName: v.string(),
    // Meta Cloud API fields
    phoneNumberId: v.optional(v.string()),
    wabaId: v.optional(v.string()),
    verifyToken: v.optional(v.string()),
    appSecret: v.optional(v.string()),
    accessToken: v.optional(v.string()),
    // Bridge (whatsmeow/wuzapi) fields
    bridgeBaseUrl: v.optional(v.string()),
    bridgeInstanceId: v.optional(v.string()),
    bridgeToken: v.optional(v.string()),
  },
  returns: v.id("channelConfigs"),
  handler: async (ctx, args): Promise<Id<"channelConfigs">> => {
    // settings:manage + conta com e-mail (sessão anônima legada não conecta número).
    await ctx.runQuery(internal.channelConfigs.internalRequireSettingsManage, {
      organizationId: args.organizationId,
    });
    const provider = args.provider ?? "meta";

    if (provider === "meta") {
      const { phoneNumberId, wabaId, verifyToken, appSecret, accessToken } = args;
      if (!phoneNumberId || !wabaId || !verifyToken || !appSecret || !accessToken) {
        throw new Error(
          "Configuração Meta exige phoneNumberId, wabaId, verifyToken, appSecret e accessToken"
        );
      }
      if (args.bridgeBaseUrl || args.bridgeInstanceId || args.bridgeToken) {
        throw new Error("Campos de bridge não se aplicam a um canal Meta");
      }
      const [appSecretEncrypted, accessTokenEncrypted] = await Promise.all([
        encryptSecret(appSecret),
        encryptSecret(accessToken),
      ]);
      return await ctx.runMutation(internal.channelConfigs.internalInsertConfig, {
        organizationId: args.organizationId,
        channel: args.channel,
        provider: "meta",
        displayName: args.displayName,
        phoneNumberId: phoneNumberId.trim(),
        wabaId: wabaId.trim(),
        verifyToken: verifyToken.trim(),
        appSecretEncrypted,
        accessTokenEncrypted,
        appSecretLast4: secretLast4(appSecret),
        accessTokenLast4: secretLast4(accessToken),
      });
    }

    // provider === "bridge"
    const { bridgeBaseUrl, bridgeInstanceId, bridgeToken } = args;
    if (!bridgeBaseUrl || !bridgeInstanceId || !bridgeToken) {
      throw new Error("Configuração bridge exige bridgeBaseUrl, bridgeInstanceId e bridgeToken");
    }
    if (args.phoneNumberId || args.wabaId || args.verifyToken || args.appSecret || args.accessToken) {
      throw new Error("Campos Meta não se aplicam a um canal bridge");
    }
    const normalizedUrl = normalizeBridgeBaseUrl(bridgeBaseUrl);
    const instanceId = bridgeInstanceId.trim();
    if (!instanceId) throw new Error("bridgeInstanceId não pode ser vazio");
    const bridgeTokenEncrypted = await encryptSecret(bridgeToken);
    return await ctx.runMutation(internal.channelConfigs.internalInsertConfig, {
      organizationId: args.organizationId,
      channel: args.channel,
      provider: "bridge",
      displayName: args.displayName,
      bridgeBaseUrl: normalizedUrl,
      bridgeInstanceId: instanceId,
      bridgeTokenEncrypted,
      bridgeTokenLast4: secretLast4(bridgeToken),
    });
  },
});

// Update a channel config — re-encrypts any provided secrets. The provider of an
// existing config cannot change; internalPatchConfig rejects fields that don't
// belong to the config's provider.
export const updateChannelConfig = action({
  args: {
    configId: v.id("channelConfigs"),
    displayName: v.optional(v.string()),
    // Meta fields
    phoneNumberId: v.optional(v.string()),
    wabaId: v.optional(v.string()),
    verifyToken: v.optional(v.string()),
    appSecret: v.optional(v.string()),
    accessToken: v.optional(v.string()),
    // Bridge fields
    bridgeBaseUrl: v.optional(v.string()),
    bridgeInstanceId: v.optional(v.string()),
    bridgeToken: v.optional(v.string()),
    // Bridge only: celular continua tocando (true/ausente) ou legado online (false).
    bridgePhoneNotifications: v.optional(v.boolean()),
    // Shared (both providers)
    autoTranscribeAudio: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const patch: Record<string, string | boolean> = {};
    if (args.displayName !== undefined) patch.displayName = args.displayName;
    if (args.phoneNumberId !== undefined) patch.phoneNumberId = args.phoneNumberId.trim();
    if (args.wabaId !== undefined) patch.wabaId = args.wabaId.trim();
    if (args.verifyToken !== undefined) patch.verifyToken = args.verifyToken.trim();
    if (args.appSecret !== undefined) {
      patch.appSecretEncrypted = await encryptSecret(args.appSecret);
      patch.appSecretLast4 = secretLast4(args.appSecret);
    }
    if (args.accessToken !== undefined) {
      patch.accessTokenEncrypted = await encryptSecret(args.accessToken);
      patch.accessTokenLast4 = secretLast4(args.accessToken);
    }
    if (args.bridgeBaseUrl !== undefined) patch.bridgeBaseUrl = normalizeBridgeBaseUrl(args.bridgeBaseUrl);
    if (args.bridgeInstanceId !== undefined) patch.bridgeInstanceId = args.bridgeInstanceId.trim();
    if (args.bridgeToken !== undefined) {
      patch.bridgeTokenEncrypted = await encryptSecret(args.bridgeToken);
      patch.bridgeTokenLast4 = secretLast4(args.bridgeToken);
    }
    if (args.autoTranscribeAudio !== undefined) patch.autoTranscribeAudio = args.autoTranscribeAudio;
    if (args.bridgePhoneNotifications !== undefined) {
      patch.bridgePhoneNotifications = args.bridgePhoneNotifications;
    }

    await ctx.runMutation(internal.channelConfigs.internalPatchConfig, {
      configId: args.configId,
      patch,
    });
    // O patch só passa em canal bridge (BRIDGE_FIELDS): aplica já no gateway.
    // Best effort — a action sai calada se o canal não estiver ativo.
    if (args.bridgePhoneNotifications !== undefined) {
      await ctx.scheduler.runAfter(0, internal.channelHealth.internalBridgeApplyPresence, {
        configId: args.configId,
      });
    }
    return null;
  },
});

// Enable/disable a channel config
export const setChannelConfigStatus = mutation({
  args: {
    configId: v.id("channelConfigs"),
    status: v.union(v.literal("active"), v.literal("disabled")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) throw new Error("Channel config not found");

    const userMember = await requirePermission(ctx, config.organizationId, "settings", "manage");

    // Meta Messaging (D12): reativar canal Instagram/Messenger exige o módulo ligado e
    // conexão em "ok"; a reativação manual limpa a marca de desativação pelo módulo.
    const isMetaMessaging = config.channel === "instagram" || config.channel === "messenger";
    if (isMetaMessaging && args.status === "active") {
      await assertModule(ctx, config.organizationId, "metaMessaging");
      const conn = config.metaConnectionId ? await ctx.db.get(config.metaConnectionId) : null;
      if (!conn || conn.authState !== "ok") {
        throw new ConvexError("Reconecte a conta antes de ativar este canal.");
      }
    }

    const now = Date.now();
    await ctx.db.patch(args.configId, {
      status: args.status,
      updatedAt: now,
      ...(isMetaMessaging && args.status === "active" ? { disabledByModuleAt: undefined } : {}),
    });

    await ctx.db.insert("auditLogs", {
      organizationId: config.organizationId,
      entityType: "channelConfig",
      entityId: args.configId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: { before: { status: config.status }, after: { status: args.status } },
      metadata: { name: config.displayName, channel: config.channel },
      description: buildAuditDescription({ action: "update", entityType: "channelConfig", metadata: { name: config.displayName } }),
      severity: "medium",
      createdAt: now,
    });
    return null;
  },
});

/**
 * Carteira por responsável: define os membros responsáveis por um número (até
 * `MAX_CHANNEL_OWNERS`, humanos ativos da mesma org). Lista vazia limpa o campo. Não exige o
 * módulo ligado (o admin pode preparar os responsáveis antes de ligar). Mesmo conjunto = nada
 * muda (sem escrita nem auditoria). Edição de configuração não é bloqueada pelo modo leitura,
 * como os demais ajustes de um número existente (só criar canal é).
 */
export const setChannelOwners = mutation({
  args: {
    channelConfigId: v.id("channelConfigs"),
    ownerMemberIds: v.array(v.id("teamMembers")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.channelConfigId);
    if (!config) throw new ConvexError("Número não encontrado");
    const userMember = await requirePermission(ctx, config.organizationId, "settings", "manage");
    // Quem define a carteira não pode ser alguém que a carteira restringe: um `agent` com
    // `settings:manage` explícito se faria responsável por qualquer número.
    if (!seesWholeOrg(userMember)) {
      throw new ConvexError("Só administradores e gerentes definem os responsáveis pelos números.");
    }
    await requireAccountWithEmail(ctx);

    const next = normalizeOwnerIds(args.ownerMemberIds);
    if (next.length > MAX_CHANNEL_OWNERS) {
      throw new ConvexError(`Cada número aceita no máximo ${MAX_CHANNEL_OWNERS} responsáveis.`);
    }
    for (const memberId of next) {
      const owner = await assertAssignableMember(ctx, config.organizationId, memberId);
      if (owner.type !== "human") {
        throw new ConvexError(`${owner.name} é um membro de IA e não pode ser responsável por um número.`);
      }
    }

    const before = config.ownerMemberIds ?? [];
    const beforeSet = new Set<string>(before);
    if (before.length === next.length && next.every((id) => beforeSet.has(id))) return null;

    const now = Date.now();
    await ctx.db.patch(args.channelConfigId, {
      ownerMemberIds: next.length > 0 ? next : undefined,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: config.organizationId,
      entityType: "channelConfig",
      entityId: args.channelConfigId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: { before: { ownerMemberIds: before }, after: { ownerMemberIds: next } },
      metadata: { name: config.displayName, channel: config.channel, channelOwners: true },
      description: next.length > 0
        ? `Definiu os responsáveis pelo número ${config.displayName}`
        : `Removeu os responsáveis pelo número ${config.displayName}`,
      severity: "high",
      createdAt: now,
    });
    // Número entrou na carteira de alguém: carimba os leads legados das conversas DESTE número
    // (o ops só escreve com o módulo ligado; desligado ele sai sem ler conversas).
    if (next.length > 0) {
      await ctx.scheduler.runAfter(0, internal.opsMemberScope.internalBackfillLeadChannel, {
        organizationId: config.organizationId,
        channelConfigId: args.channelConfigId,
        dryRun: false,
      });
    }
    return null;
  },
});

// Delete a channel config
export const deleteChannelConfig = mutation({
  args: { configId: v.id("channelConfigs"), force: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) throw new Error("Channel config not found");

    const userMember = await requirePermission(ctx, config.organizationId, "settings", "manage");
    let forcedConversations: number | undefined;

    // Meta Messaging: as conversas (e as identidades PSID/IGSID) apontam para ESTE config; excluir
    // com histórico deixa tudo órfão e a reconexão duplicaria contatos. Desconectar preserva.
    if (config.channel === "instagram" || config.channel === "messenger") {
      // Contagem limitada: o front só precisa de uma ordem de grandeza para confirmar.
      const convs = await ctx.db
        .query("conversations")
        .withIndex("by_organization_and_channel_config", (q) =>
          q.eq("organizationId", config.organizationId).eq("channelConfigId", config._id)
        )
        .take(1000);
      if (convs.length > 0) {
        if (!args.force) {
          throw new ConvexError({
            code: "has_conversations",
            conversations: convs.length,
            message: "Este canal tem conversas. Use Desconectar ou confirme a exclusão.",
          });
        }
        // Forçado: as conversas ficam com channelConfigId morto até a reconexão religá-las.
        forcedConversations = convs.length;
      }
    }

    // Encerra a sessão no gateway ANTES de perder as credenciais com a linha.
    //
    // Sem isto a instância continua logada e recebendo eventos para sempre: ela
    // vira uma órfã que gasta um slot de aparelho vinculado da conta do WhatsApp
    // e entrega webhook que o ingress descarta. Foi exatamente assim que duas
    // órfãs vivas apareceram no gateway de produção — excluir/reparear canal era
    // o caminho normal e ninguém desvinculava nada.
    if (
      config.channel === "whatsapp" &&
      configProvider(config) === "bridge" &&
      config.bridgeBaseUrl &&
      config.bridgeTokenEncrypted
    ) {
      await ctx.scheduler.runAfter(0, internal.channelConfigs.internalLogoutBridgeInstance, {
        baseUrl: config.bridgeBaseUrl,
        tokenEncrypted: config.bridgeTokenEncrypted,
        instanceId: config.bridgeInstanceId,
      });
    }

    // Grupos de WhatsApp (v0.57): a sala e a conversa dela pertencem ao CANAL —
    // sem o número não há como ler nem responder, e os docs virariam órfãos
    // apontando para um canal que não existe. A cascata é batched e
    // auto-reagendada (apaga também mensagens e blobs de mídia).
    //
    // As conversas 1:1 NÃO entram: elas pertencem a LEADS e sobrevivem à troca
    // de número — o histórico do cliente não é do canal.
    await ctx.scheduler.runAfter(0, internal.groupChats.internalCascadeDeleteChannelGroups, {
      channelConfigId: args.configId,
    });
    // Contatos fora do CRM: a lista do número some na cascata acima; fica registrado quantos eram.
    await auditIgnoredListDroppedWithChannel(ctx, { channel: config, actor: userMember, now: Date.now() });
    // Textos automáticos aprendidos são do número (`lib/humanHold.ts`).
    await deleteDeviceAutoTexts(ctx, args.configId);

    await ctx.db.delete(args.configId);

    // Meta Messaging: a foto do negócio (blob + linha de `files`) vai junto com o canal.
    if (config.metaAccountAvatarFileId) {
      const avatar = await ctx.db.get(config.metaAccountAvatarFileId);
      if (avatar && avatar.organizationId === config.organizationId) {
        await deleteBlobIfUnreferenced(ctx, avatar);
        await deleteFileRow(ctx, avatar);
      }
    }

    // Meta Messaging: a conexão (credencial) some junto quando nenhum outro canal a usa.
    let metaConnectionDeleted = false;
    if ((config.channel === "instagram" || config.channel === "messenger") && config.metaConnectionId) {
      const others = await ctx.db
        .query("channelConfigs")
        .withIndex("by_meta_connection", (q) => q.eq("metaConnectionId", config.metaConnectionId))
        .take(2);
      if (others.length === 0) {
        const conn = await ctx.db.get(config.metaConnectionId);
        if (conn && conn.organizationId === config.organizationId) {
          await ctx.db.delete(conn._id);
          metaConnectionDeleted = true;
        }
      }
    }

    await ctx.db.insert("auditLogs", {
      organizationId: config.organizationId,
      entityType: "channelConfig",
      entityId: args.configId,
      action: "delete",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      metadata: {
        name: config.displayName,
        channel: config.channel,
        ...(config.channel !== "whatsapp" ? { metaConnectionDeleted } : {}),
        ...(forcedConversations !== undefined ? { forced: true, conversations: forcedConversations } : {}),
        ...(config.channel === "whatsapp"
          ? {
              provider: configProvider(config),
              ...(configProvider(config) === "meta"
                ? { phoneNumberId: config.phoneNumberId }
                : { bridgeInstanceId: config.bridgeInstanceId }),
            }
          : {}),
      },
      description: buildAuditDescription({ action: "delete", entityType: "channelConfig", metadata: { name: config.displayName } }),
      severity: "high",
      createdAt: Date.now(),
    });
    return null;
  },
});

/**
 * Descobre o telefone pareado de uma instância bridge.
 *
 * `/session/status` seria o lugar óbvio, mas devolve `jid: ""` mesmo logado
 * (medido no gateway real), então quando ele não traz nada caímos na listagem
 * admin — disponível só no gateway GERENCIADO, que é onde o CRM tem o admin
 * token. Em gateway self-hosted isto devolve undefined e o número acaba sendo
 * aprendido pelo tráfego (primeira mensagem nossa que chega pelo webhook).
 */

// Instagram/Messenger: `debug_token` (mesma observação do cron diário) + leitura do
// nome/@ da conta com o token da conexão. Token só decifrado aqui, nunca devolvido.
async function checkMetaMessagingHealth(
  ctx: ActionCtx,
  config: Doc<"channelConfigs">
): Promise<{ ok: boolean; verifiedName?: string; error?: string }> {
  const record = async (healthDetail: string) => {
    await ctx.runMutation(internal.channelConfigs.internalRecordHealthCheck, {
      configId: config._id,
      forceStamp: true,
      keepStatus: true,
      ok: true,
      healthDetail,
    });
  };
  const conn: Doc<"metaConnections"> | null = config.metaConnectionId
    ? await ctx.runQuery(internal.metaMessaging.internalGetMetaConnection, { connectionId: config.metaConnectionId })
    : null;
  if (!conn || conn.organizationId !== config.organizationId || conn.authState === "revoked" || !conn.tokenEncrypted) {
    const error = "Conta desconectada. Conecte novamente em Configurações → Canais.";
    await record(error);
    return { ok: false, error };
  }
  const appId = process.env.META_MESSAGING_APP_ID;
  const appSecret = process.env.META_MESSAGING_APP_SECRET;
  if (!appId || !appSecret) {
    const error = "Instagram/Messenger não está configurado neste ambiente.";
    await record(error);
    return { ok: false, error };
  }

  const pageToken = await decryptSecret(conn.tokenEncrypted);
  const dbg = await fetchDebugToken({ pageToken, appId, appSecret });
  if (dbg.kind === "unavailable") {
    const error = "Não foi possível falar com a Meta agora. Tente de novo em instantes.";
    await record(error);
    return { ok: false, error };
  }
  const applied: { outcome: string } = await ctx.runMutation(internal.metaMessaging.internalApplyHealthObservation, {
    connectionId: conn._id,
    observation: dbg.observation,
    source: "test",
  });
  if (applied.outcome === "degraded") {
    const error = "A Meta não aceita mais a autorização desta conta. Reconecte em Configurações → Canais.";
    await record(error);
    return { ok: false, error };
  }

  const isIg = config.channel === "instagram";
  const accountId = isIg ? config.instagramAccountId : config.messengerPageId;
  if (!accountId) {
    const error = "Conta desconectada. Conecte novamente em Configurações → Canais.";
    await record(error);
    return { ok: false, error };
  }
  const profile = await graphGetJson(
    `${encodeURIComponent(accountId)}?fields=${isIg ? "username" : "name"}`,
    pageToken
  );
  if (!profile || !profile.ok) {
    if (isGraphAuthError(profile)) {
      await ctx.runMutation(internal.metaMessaging.internalMarkConnectionReauthRequired, {
        connectionId: conn._id,
        detail: "A Meta recusou a autorização desta Página.",
        source: "test",
      });
    }
    const error = profile
      ? "A Meta recusou a leitura da conta. Reconecte em Configurações → Canais."
      : "Não foi possível falar com a Meta agora. Tente de novo em instantes.";
    await record(error);
    return { ok: false, error };
  }
  const raw = isIg ? profile.body.username : profile.body.name;
  const verifiedName = typeof raw === "string" && raw ? (isIg ? `@${raw}` : raw) : undefined;
  await record(`Conectado como ${verifiedName ?? "conta da Meta"}`);
  return { ok: true, ...(verifiedName ? { verifiedName } : {}) };
}

// Health check: Graph API lookup with the decrypted token ("Test connection").
// For a bridge config this instead probes the wuzapi session status and maps it
// to a pairing state, recording it the same way (internalRecordHealthCheck).
export const checkChannelHealth = action({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({
    ok: v.boolean(),
    displayPhoneNumber: v.optional(v.string()),
    verifiedName: v.optional(v.string()),
    error: v.optional(v.string()),
    // Bridge-only: the pairing state so the UI can react immediately.
    bridgeSessionState: v.optional(bridgeSessionStateValidator),
    // Bridge-only: contas que perderam este número por causa desta conexão.
    displacedFrom: v.optional(v.array(v.string())),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    ok: boolean;
    displayPhoneNumber?: string;
    verifiedName?: string;
    error?: string;
    bridgeSessionState?: BridgeSessionState;
    displacedFrom?: string[];
  }> => {
    // Permission-checked read (runs with the caller's auth context)
    const config = await ctx.runQuery(internal.channelConfigs.internalGetConfigForMember, {
      configId: args.configId,
    });

    // Org de demonstração: nenhum probe sai para Graph/wuzapi.
    if (
      await ctx.runQuery(internal.orgModules.internalIsDemoOrg, {
        organizationId: config.organizationId,
      })
    ) {
      return {
        ok: true,
        ...(config.displayPhoneNumber ? { displayPhoneNumber: config.displayPhoneNumber } : {}),
        verifiedName: "Demonstração",
      };
    }

    // Transporte genérico: Instagram/Messenger têm probe próprio (F4); nunca cair
    // no probe da Graph do WhatsApp com outro canal.
    const transport = configTransport(config);
    if (!isWhatsappTransport(transport)) {
      return await checkMetaMessagingHealth(ctx, config);
    }

    // Bridge health check: probe GET /session/status on the gateway and map the
    // connected/loggedIn flags to a pairing state + PT-BR detail.
    if (transport === "bridge") {
      if (!config.bridgeBaseUrl || !config.bridgeTokenEncrypted) {
        return { ok: false, error: "Configuração bridge incompleta — reconfigure o canal" };
      }
      try {
        const token = await decryptSecret(config.bridgeTokenEncrypted);
        const probe = await bridgeFetchJson(
          buildBridgeStatusRequest({ baseUrl: config.bridgeBaseUrl, token })
        );
        const status = parseBridgeStatusResponse(probe.httpOk, probe.status, probe.body);
        if (!status.ok) {
          await ctx.runMutation(internal.channelConfigs.internalRecordHealthCheck, {
            configId: args.configId,
            forceStamp: true,
            ok: false,
            healthDetail: status.error,
            bridgeSessionState: "disconnected",
          });
          return { ok: false, error: status.error, bridgeSessionState: "disconnected" };
        }
        const mapped = mapBridgeSessionState({
          connected: status.connected,
          loggedIn: status.loggedIn,
          jid: status.jid,
        });
        const ok = mapped.state === "connected";
        // Só vale a pena caçar o número quando a sessão está de pé.
        const phone = ok
          ? mapped.phone ??
            (await resolveBridgePhone({
              fromStatusJid: status.jid,
              baseUrl: config.bridgeBaseUrl,
              instanceId: config.bridgeInstanceId,
            }))
          : mapped.phone;
        const displaced = await ctx.runMutation(internal.channelConfigs.internalRecordHealthCheck, {
          configId: args.configId,
          forceStamp: true,
          ok,
          displayPhoneNumber: phone ? `+${phone}` : undefined,
          bridgePhone: phone,
          healthDetail: phone ? `Conectado como +${phone}` : mapped.healthDetail,
          bridgeSessionState: mapped.state,
        });
        if (ok) {
          await ctx.scheduler.runAfter(0, internal.channelHealth.internalBridgeApplyPresence, {
            configId: args.configId,
          });
        }
        return {
          ok,
          displayPhoneNumber: phone ? `+${phone}` : undefined,
          error: ok ? undefined : mapped.healthDetail,
          bridgeSessionState: mapped.state,
          ...(displaced.length > 0 ? { displacedFrom: displaced } : {}),
        };
      } catch (e) {
        const error = e instanceof Error ? e.message : "Falha ao consultar o gateway bridge";
        await ctx.runMutation(internal.channelConfigs.internalRecordHealthCheck, {
          configId: args.configId,
          forceStamp: true,
          ok: false,
          healthDetail: error,
          bridgeSessionState: "disconnected",
        });
        return { ok: false, error, bridgeSessionState: "disconnected" };
      }
    }
    if (!config.accessTokenEncrypted || !config.phoneNumberId) {
      return { ok: false, error: "Configuração Meta incompleta — reconfigure o canal" };
    }

    let result: { ok: boolean; displayPhoneNumber?: string; verifiedName?: string; error?: string };
    try {
      const accessToken = await decryptSecret(config.accessTokenEncrypted);
      const response = await fetch(
        `${GRAPH_API_BASE}/${config.phoneNumberId}?fields=display_phone_number,verified_name`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const body = await response.json();
      if (!response.ok) {
        result = { ok: false, error: body?.error?.message ?? `Graph API error (HTTP ${response.status})` };
      } else {
        result = { ok: true, displayPhoneNumber: body.display_phone_number, verifiedName: body.verified_name };
      }
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : "Health check failed" };
    }

    await ctx.runMutation(internal.channelConfigs.internalRecordHealthCheck, {
      configId: args.configId,
      forceStamp: true,
      ok: result.ok,
      displayPhoneNumber: result.displayPhoneNumber,
      healthDetail: result.ok
        ? `Connected: ${result.verifiedName ?? ""} ${result.displayPhoneNumber ?? ""}`.trim()
        : result.error ?? "Health check failed",
    });

    return result;
  },
});

type PairingMode = "qr" | "code";
type PairingResult = {
  state: "qr" | "code" | "connected" | "error";
  qrCode?: string;
  linkingCode?: string;
  displayPhoneNumber?: string;
  displacedFrom?: string[];
  error?: string;
  attemptsLeft?: number;
};
const pairingResultValidator = v.object({
  state: v.union(v.literal("qr"), v.literal("code"), v.literal("connected"), v.literal("error")),
  qrCode: v.optional(v.string()),
  linkingCode: v.optional(v.string()),
  displayPhoneNumber: v.optional(v.string()),
  displacedFrom: v.optional(v.array(v.string())),
  error: v.optional(v.string()),
  attemptsLeft: v.optional(v.number()),
});

function assertBridgeWhatsapp(config: Doc<"channelConfigs">) {
  if (config.channel !== "whatsapp" || configProvider(config) !== "bridge") {
    throw new Error("QR só se aplica a canais do provider bridge");
  }
}

function pairingResultFromStep(step: ReconnectStep, mode: PairingMode, attemptsLeft?: number): PairingResult {
  const base = {
    ...(step.displayPhoneNumber ? { displayPhoneNumber: step.displayPhoneNumber } : {}),
    ...(step.displacedFrom ? { displacedFrom: step.displacedFrom } : {}),
    ...(attemptsLeft !== undefined ? { attemptsLeft } : {}),
  };
  if (step.state === "connected") return { state: "connected", ...base };
  if (step.state === "error") {
    // Detalhe técnico só no log do servidor; ao cliente vai a mensagem traduzida.
    console.warn(`[pairing] ${mode} falhou: ${step.error ?? "sem detalhe"}`);
    return { state: "error", error: friendlyPairingError(step.error), ...base };
  }
  return {
    // "waiting" (nenhum QR/código ainda) é espera, não erro: segue no modo pedido, sem `error`.
    // A UI mantém o último `linkingCode`/`qrCode` entre polls (o poll de código nunca o reenvia).
    state: mode,
    ...(step.qrCode ? { qrCode: step.qrCode } : {}),
    ...(step.linkingCode ? { linkingCode: step.linkingCode } : {}),
    ...base,
  };
}

// Porta única do pareamento web (QR ou código de conexão). Autorização do chamador:
// `getBridgeQrCode` (settings:manage) ou `startBridgePairing` (settings:manage + conta com e-mail).
// O QR e o código vão só na resposta: nunca persistidos nem logados.
async function startPairing(
  ctx: ActionCtx,
  config: Doc<"channelConfigs">,
  args: { mode: PairingMode; phone?: string; defaultCountry: string; timezone: string; memberId?: Id<"teamMembers"> },
): Promise<PairingResult & { sessionState?: BridgeSessionState }> {
  assertBridgeWhatsapp(config);
  if (args.mode === "qr") {
    const step = await runBridgeReconnectStep(ctx, { config, mode: "qr" });
    return { ...pairingResultFromStep(step, "qr"), sessionState: step.sessionState };
  }
  const norm = normalizeCampaignPhone(args.phone ?? "", args.defaultCountry);
  if (!norm.ok || norm.phone.length < 10) {
    return { state: "error", error: "Número inválido. Informe o número do WhatsApp com DDD (ex.: 11 98765-4321)." };
  }
  // Estados que parear de novo não resolve (mesma regra do Telegram: `canStartReconnect` não os aceita).
  const st = config.bridgeSessionState;
  if (st === "banned" || st === "temporarily_banned" || st === "outdated") {
    return {
      state: "error",
      error:
        st === "outdated"
          ? "Este número precisa de uma atualização do gateway antes de reconectar. Fale com o suporte."
          : "O WhatsApp restringiu este número. Parear de novo não resolve; aguarde a liberação ou fale com o suporte.",
    };
  }
  const quota = await ctx.runMutation(internal.channelConfigs.internalConsumePairingAttempt, {
    configId: config._id,
    organizationId: config.organizationId,
    ...(args.memberId ? { actorId: args.memberId } : {}),
  });
  if (quota.busy) {
    return { state: "error", error: "Já existe um pedido de reconexão em andamento pelo Telegram. Conclua ou cancele por lá e tente de novo." };
  }
  if (!quota.allowed) {
    return {
      state: "error",
      attemptsLeft: 0,
      error: `Limite de 3 códigos por hora. Tente de novo às ${formatTime(quota.resetsAt, args.timezone)}.`,
    };
  }
  const refs = { configId: config._id, organizationId: config.organizationId };
  const step = await runBridgeReconnectStep(ctx, { config, mode: "code", phase: "start", phoneDigits: norm.phone });
  if (step.state === "error" || step.state === "connected" || !step.linkingCode) {
    // Nenhum código saiu (falha do gateway ou canal já conectado): a tentativa volta.
    await ctx.runMutation(internal.channelConfigs.internalRefundPairingAttempt, refs);
    return pairingResultFromStep(step, "code", quota.attemptsLeft + 1);
  }
  await ctx.runMutation(internal.channelConfigs.internalAuditPairingRequested, {
    ...refs,
    ...(args.memberId ? { actorId: args.memberId } : {}),
  });
  return pairingResultFromStep(step, "code", quota.attemptsLeft);
}

export const startBridgePairing = action({
  args: {
    configId: v.id("channelConfigs"),
    mode: v.union(v.literal("qr"), v.literal("code")),
    phone: v.optional(v.string()),
  },
  returns: pairingResultValidator,
  handler: async (ctx, args): Promise<PairingResult> => {
    const pairing = await ctx.runQuery(internal.channelConfigs.internalGetPairingContext, { configId: args.configId });
    const res = await startPairing(ctx, pairing.config, {
      mode: args.mode,
      phone: args.phone,
      defaultCountry: pairing.defaultCountry,
      timezone: pairing.timezone,
      memberId: pairing.memberId,
    });
    const { sessionState: _ignored, ...out } = res;
    return out;
  },
});

export const pollBridgePairing = action({
  args: { configId: v.id("channelConfigs"), mode: v.union(v.literal("qr"), v.literal("code")) },
  returns: pairingResultValidator,
  handler: async (ctx, args): Promise<PairingResult> => {
    const pairing = await ctx.runQuery(internal.channelConfigs.internalGetPairingContext, { configId: args.configId });
    assertBridgeWhatsapp(pairing.config);
    // Poll só lê o estado: nunca pede código novo nem consome cota.
    const step = await runBridgeReconnectStep(ctx, { config: pairing.config, mode: args.mode, phase: "poll" });
    return pairingResultFromStep(step, args.mode);
  },
});

// Bridge pairing (QR) used by Settings. Same single port as `startBridgePairing({ mode: "qr" })`;
// keeps its historic shape/permission (settings:manage). NEVER returns the instance token.
export const getBridgeQrCode = action({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({
    state: bridgeSessionStateValidator,
    qrCode: v.optional(v.string()),
    displayPhoneNumber: v.optional(v.string()),
    error: v.optional(v.string()),
    // Contas que perderam este número por causa deste pareamento (a UI avisa).
    displacedFrom: v.optional(v.array(v.string())),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    state: BridgeSessionState;
    qrCode?: string;
    displayPhoneNumber?: string;
    error?: string;
    displacedFrom?: string[];
  }> => {
    const config = await ctx.runQuery(internal.channelConfigs.internalGetConfigForMember, {
      configId: args.configId,
    });
    const res = await startPairing(ctx, config, { mode: "qr", defaultCountry: "55", timezone: "America/Sao_Paulo" });
    return {
      state: res.sessionState ?? "disconnected",
      ...(res.qrCode ? { qrCode: res.qrCode } : {}),
      ...(res.displayPhoneNumber ? { displayPhoneNumber: res.displayPhoneNumber } : {}),
      ...(res.error ? { error: res.error } : {}),
      ...(res.displacedFrom ? { displacedFrom: res.displacedFrom } : {}),
    };
  },
});

// Managed provisioning availability: the platform can host its own wuzapi
// gateway (env WA_BRIDGE_DEFAULT_URL + WA_BRIDGE_ADMIN_TOKEN). When both are
// set, users can provision without typing a URL or admin token — the admin
// token stays server-side; only availability + the public URL reach clients.
export const getBridgeProvisionDefaults = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    managedAvailable: v.boolean(),
    managedGatewayUrl: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx, args.organizationId);
    const url = process.env.WA_BRIDGE_DEFAULT_URL?.trim() || null;
    const managedAvailable = !!url && !!process.env.WA_BRIDGE_ADMIN_TOKEN?.trim();
    return { managedAvailable, managedGatewayUrl: managedAvailable ? url : null };
  },
});

// Assisted provisioning: create a wuzapi instance via POST /admin/users (admin
// token is EPHEMERAL — passed straight to the gateway, never persisted), then
// create the bridge channelConfig with the generated per-instance token encrypted.
// Two modes: managed (useManagedGateway — URL + admin token come from the env,
// never from the client) or custom (client supplies both, as before).
// Permission: settings/manage (checked up-front, before hitting the gateway).
export const provisionBridgeChannel = action({
  args: {
    organizationId: v.id("organizations"),
    displayName: v.string(),
    bridgeBaseUrl: v.optional(v.string()),
    adminToken: v.optional(v.string()),
    // Opcional: sem ele o servidor monta `${CONVEX_SITE_URL}/webhooks/bridge`.
    webhookUrl: v.optional(v.string()),
    useManagedGateway: v.optional(v.boolean()),
  },
  returns: v.id("channelConfigs"),
  handler: async (ctx, args): Promise<Id<"channelConfigs">> => {
    // Guard BEFORE calling the gateway admin API — don't let a non-admin provision.
    await ctx.runQuery(internal.channelConfigs.internalRequireSettingsManage, {
      organizationId: args.organizationId,
    });
    // Modo leitura (B7): recusa ANTES de criar a instância no gateway (senão sobra instância
    // órfã quando o insert do canal for recusado).
    await ctx.runQuery(internal.channelConfigs.internalAssertPlanWritable, {
      organizationId: args.organizationId,
      now: Date.now(),
    });

    // The env admin token is only ever sent to the env URL — never to a
    // client-supplied one (a client URL + env token would leak the token).
    let baseUrl: string;
    let adminToken: string;
    if (args.useManagedGateway) {
      const managedUrl = process.env.WA_BRIDGE_DEFAULT_URL?.trim();
      const managedToken = process.env.WA_BRIDGE_ADMIN_TOKEN?.trim();
      if (!managedUrl || !managedToken) {
        throw new Error(
          "Servidor gerenciado indisponível — WA_BRIDGE_DEFAULT_URL e WA_BRIDGE_ADMIN_TOKEN precisam estar configurados no Convex"
        );
      }
      baseUrl = normalizeBridgeBaseUrl(managedUrl);
      adminToken = managedToken;
    } else {
      baseUrl = normalizeBridgeBaseUrl(args.bridgeBaseUrl ?? "");
      adminToken = (args.adminToken ?? "").trim();
      if (!adminToken) throw new Error("Admin token é obrigatório para provisionar a instância");
    }
    let webhook = (args.webhookUrl ?? "").trim();
    if (!webhook) {
      const site = process.env.CONVEX_SITE_URL?.trim();
      if (!site) {
        throw new Error(
          "CONVEX_SITE_URL não configurado no Convex e nenhuma URL de webhook foi informada — não dá para montar o webhook do bridge"
        );
      }
      webhook = bridgeWebhookUrl(site);
    }

    // The per-instance token (secret) and the instance name (= bridgeInstanceId,
    // the ingress routing key). The name must be what the gateway echoes in the
    // webhook so ingress can route it. VALIDAR against the live gateway in U6.
    const instanceToken = crypto.randomUUID().replace(/-/g, "");
    const instanceName = `org_${args.organizationId}_${Date.now().toString(36)}`;

    // O wuzapi assina webhooks por instância com a hmac_key do usuário — que só
    // pode ser definida na CRIAÇÃO. Precisa ser o mesmo segredo que o ingress
    // verifica (WA_BRIDGE_HMAC_SECRET), senão todo webhook chega sem assinatura
    // e é rejeitado com 401.
    const hmacKey = process.env.WA_BRIDGE_HMAC_SECRET;
    if (!hmacKey || hmacKey.length < 32) {
      throw new Error(
        "WA_BRIDGE_HMAC_SECRET não configurado no Convex (mín. 32 caracteres) — configure antes de provisionar"
      );
    }

    const provisionRes = await bridgeFetchJson(
      buildBridgeProvisionRequest({
        baseUrl,
        adminToken,
        name: instanceName,
        token: instanceToken,
        webhook,
        hmacKey,
      })
    );
    const provision = parseBridgeProvisionResponse(
      provisionRes.httpOk,
      provisionRes.status,
      provisionRes.body
    );
    if (!provision.ok) {
      throw new Error(provision.error);
    }

    // Ativa a assinatura HMAC no cache vivo do gateway (bug do upstream: o
    // AddUser grava a chave no banco, mas o assinador lê do cache, que só
    // carregaria no restart). Sem isso, webhooks sairiam sem assinatura e o
    // ingress rejeitaria tudo com 401.
    const hmacRes = await bridgeFetchJson(
      buildBridgeHmacConfigRequest({ baseUrl, token: instanceToken, hmacKey })
    );
    if (!hmacRes.httpOk) {
      throw new Error(
        `Instância criada no gateway, mas falhou ao ativar a assinatura HMAC (HTTP ${hmacRes.status}). ` +
          "Remova a instância no gateway (DELETE /admin/users/{id}/full) e provisione novamente."
      );
    }

    // Reuse the existing bridge-create path: encrypt the instance token + persist.
    const bridgeTokenEncrypted = await encryptSecret(instanceToken);
    return await ctx.runMutation(internal.channelConfigs.internalInsertConfig, {
      organizationId: args.organizationId,
      channel: "whatsapp",
      provider: "bridge",
      displayName: args.displayName,
      bridgeBaseUrl: baseUrl,
      bridgeInstanceId: instanceName,
      bridgeTokenEncrypted,
      bridgeTokenLast4: secretLast4(instanceToken),
    });
  },
});

// ── Internal functions ──

// Internal: full config for actions (includes encrypted fields — never expose to clients)
export const internalGetConfig = internalQuery({
  args: { configId: v.id("channelConfigs") },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db.get(args.configId);
  },
});

// Internal: config lookup with the caller's permission enforced (for user-triggered actions)
export const internalGetConfigForMember = internalQuery({
  args: { configId: v.id("channelConfigs") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) throw new Error("Channel config not found");
    await requirePermission(ctx, config.organizationId, "settings", "manage");
    return config;
  },
});

// Internal: pairing context for the web actions — settings:manage + account with e-mail,
// plus the org timezone / default dial code and the acting member (audit).
export const internalGetPairingContext = internalQuery({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({
    config: v.any(),
    memberId: v.id("teamMembers"),
    timezone: v.string(),
    defaultCountry: v.string(),
  }),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) throw new Error("Channel config not found");
    const member = await requirePermission(ctx, config.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    const org = await ctx.db.get(config.organizationId);
    return {
      config,
      memberId: member._id,
      timezone: org?.settings?.timezone || "America/Sao_Paulo",
      defaultCountry: resolveDefaultCountry(org?.settings),
    };
  },
});

// Internal: consumes one code attempt of the shared 3/h ceiling (same `telegramReconnects`
// row as the Telegram reconnect; never touches `token` or the Telegram fields).
export const internalConsumePairingAttempt = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    organizationId: v.id("organizations"),
    actorId: v.optional(v.id("teamMembers")),
  },
  returns: v.object({ allowed: v.boolean(), attemptsLeft: v.number(), resetsAt: v.number(), busy: v.optional(v.boolean()) }),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config || config.organizationId !== args.organizationId) throw new Error("Channel config not found");
    const now = Date.now();
    const row = await ctx.db
      .query("telegramReconnects")
      .withIndex("by_channel_config", (q) => q.eq("channelConfigId", args.configId))
      .first();
    // Tentativa do Telegram em curso: não dispara um segundo pairphone.
    if (row?.token && row.until && row.until > now) {
      const w = consumePairingAttempt(row, now);
      return { allowed: false, busy: true, attemptsLeft: Math.max(0, w.attemptsLeft), resetsAt: w.resetsAt };
    }
    const res = consumePairingAttempt(row, now);
    if (!res.allowed) return { allowed: false, attemptsLeft: 0, resetsAt: res.resetsAt };
    if (row) await ctx.db.patch(row._id, { ...res.next, updatedAt: now });
    else {
      await ctx.db.insert("telegramReconnects", {
        organizationId: args.organizationId,
        channelConfigId: args.configId,
        ...res.next,
        updatedAt: now,
      });
    }
    return { allowed: true, attemptsLeft: res.attemptsLeft, resetsAt: res.resetsAt };
  },
});

// Internal: gives one attempt back (gateway failure / no code issued), like the Telegram `refund`.
export const internalRefundPairingAttempt = internalMutation({
  args: { configId: v.id("channelConfigs"), organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("telegramReconnects")
      .withIndex("by_channel_config", (q) => q.eq("channelConfigId", args.configId))
      .first();
    if (!row || row.organizationId !== args.organizationId) return null;
    await ctx.db.patch(row._id, { attempts: Math.max(0, row.attempts - 1), updatedAt: Date.now() });
    return null;
  },
});

// Internal: audit of an issued code (only when a code actually left the gateway).
export const internalAuditPairingRequested = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    organizationId: v.id("organizations"),
    actorId: v.optional(v.id("teamMembers")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    // Never the code, the QR, the phone or the token: only who, which channel and how.
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "channelConfig",
      entityId: args.configId,
      action: "update",
      ...(args.actorId ? { actorId: args.actorId, actorType: "human" as const } : { actorType: "system" as const }),
      metadata: { event: "channel.pairing_requested", via: "web", mode: "code" },
      description: "Pediu o código de conexão do WhatsApp pela web",
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

// Internal: enforce settings/manage for an org (used by actions that must guard
// BEFORE side effects, e.g. calling the gateway admin API during provisioning).
/** Recusa criar canal em modo leitura (chamada pela action antes de tocar o gateway). */
export const internalAssertPlanWritable = internalQuery({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertPlanWritable(ctx, args.organizationId, "criar canais", args.now);
    return null;
  },
});

export const internalRequireSettingsManage = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    // Porta de recurso da plataforma (gateway gerenciado, chaves de IA, grupos):
    // sessão anônima legada não passa, mesmo sendo admin da própria org.
    await requireAccountWithEmail(ctx);
    return null;
  },
});

// Internal: webhook routing lookup by Meta phone_number_id
export const internalGetConfigByPhoneNumberId = internalQuery({
  args: { phoneNumberId: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db
      .query("channelConfigs")
      .withIndex("by_phone_number_id", (q) => q.eq("phoneNumberId", args.phoneNumberId))
      .first();
  },
});

// Internal: bridge ingress routing lookup by wuzapi instance id
export const internalGetConfigByBridgeInstanceId = internalQuery({
  args: { bridgeInstanceId: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db
      .query("channelConfigs")
      .withIndex("by_bridge_instance", (q) => q.eq("bridgeInstanceId", args.bridgeInstanceId))
      .first();
  },
});

// Internal: GET handshake lookup by verify token (active configs only)
export const internalGetActiveConfigByVerifyToken = internalQuery({
  args: { verifyToken: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const config = await ctx.db
      .query("channelConfigs")
      .withIndex("by_verify_token", (q) => q.eq("verifyToken", args.verifyToken))
      .first();
    return config && config.status === "active" ? config : null;
  },
});

// Internal: resolve an org's default active config for a channel (single-config orgs)
export const internalGetDefaultActiveConfig = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    channel: channelValidator,
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    return configs.find((c) => c.channel === args.channel && c.status === "active") ?? null;
  },
});

// Internal: insert config (admin-only via caller's auth context; audit-logged without secret values)
export const internalInsertConfig = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    channel: v.literal("whatsapp"),
    provider: providerValidator,
    displayName: v.string(),
    // Meta fields (present when provider === "meta")
    phoneNumberId: v.optional(v.string()),
    wabaId: v.optional(v.string()),
    verifyToken: v.optional(v.string()),
    appSecretEncrypted: v.optional(v.string()),
    accessTokenEncrypted: v.optional(v.string()),
    appSecretLast4: v.optional(v.string()),
    accessTokenLast4: v.optional(v.string()),
    // Bridge fields (present when provider === "bridge")
    bridgeBaseUrl: v.optional(v.string()),
    bridgeInstanceId: v.optional(v.string()),
    bridgeTokenEncrypted: v.optional(v.string()),
    bridgeTokenLast4: v.optional(v.string()),
  },
  returns: v.id("channelConfigs"),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "settings", "manage");

    if (args.provider === "meta") {
      // phoneNumberId routes webhooks and verifyToken resolves the handshake —
      // both must be unique across the whole deployment
      const existingPhone = await ctx.db
        .query("channelConfigs")
        .withIndex("by_phone_number_id", (q) => q.eq("phoneNumberId", args.phoneNumberId))
        .first();
      if (existingPhone) throw new Error("Este phone number ID já está conectado");
      const existingToken = await ctx.db
        .query("channelConfigs")
        .withIndex("by_verify_token", (q) => q.eq("verifyToken", args.verifyToken))
        .first();
      if (existingToken) throw new Error("Este verify token já está em uso — gere outro");
    } else {
      // bridgeInstanceId is the ingress routing key — unique across the deployment
      const existingInstance = await ctx.db
        .query("channelConfigs")
        .withIndex("by_bridge_instance", (q) => q.eq("bridgeInstanceId", args.bridgeInstanceId))
        .first();
      if (existingInstance) throw new Error("Esta instância do bridge já está conectada");
    }

    await assertPlanWritable(ctx, args.organizationId, "criar canais");
    const now = Date.now();
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId: args.organizationId,
      channel: args.channel,
      provider: args.provider,
      displayName: args.displayName,
      phoneNumberId: args.phoneNumberId,
      wabaId: args.wabaId,
      verifyToken: args.verifyToken,
      appSecretEncrypted: args.appSecretEncrypted,
      accessTokenEncrypted: args.accessTokenEncrypted,
      appSecretLast4: args.appSecretLast4,
      accessTokenLast4: args.accessTokenLast4,
      bridgeBaseUrl: args.bridgeBaseUrl,
      bridgeInstanceId: args.bridgeInstanceId,
      bridgeTokenEncrypted: args.bridgeTokenEncrypted,
      bridgeTokenLast4: args.bridgeTokenLast4,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "channelConfig",
      entityId: configId,
      action: "create",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      metadata: {
        name: args.displayName,
        channel: args.channel,
        provider: args.provider,
        ...(args.provider === "meta"
          ? { phoneNumberId: args.phoneNumberId }
          : { bridgeInstanceId: args.bridgeInstanceId }),
      },
      description: buildAuditDescription({ action: "create", entityType: "channelConfig", metadata: { name: args.displayName } }),
      severity: "high",
      createdAt: now,
    });

    // Primeiro número depois da conversa de configuração com o pacote
    // recomendado: nasce com a transcrição ligada (regra e condições em
    // `lib/onboardingChannelDefaults.ts`; org sem conversa aplicada não muda).
    // Painel /admin: número Meta gravado com as credenciais = canal conectado (bridge conta na 1ª sessão `connected`).
    if (args.provider === "meta") await noteChannelConnected(ctx, configId, now);

    const created = await ctx.db.get(configId);
    if (created) await applyOnboardingDefaultsToNewChannel(ctx, { config: created, member: userMember });
    if (created && args.provider === "meta") await emitChannelConnected(ctx, created, { firstTime: true });

    return configId;
  },
});

const AUDITED_BOOLEAN_FIELDS = ["autoTranscribeAudio", "bridgePhoneNotifications"] as const;

// Internal: patch config (admin-only via caller's auth context; audit logs field names, not values)
export const internalPatchConfig = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    patch: v.record(v.string(), v.union(v.string(), v.boolean())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) throw new Error("Channel config not found");

    const userMember = await requirePermission(ctx, config.organizationId, "settings", "manage");

    // Instagram/Messenger: só campos de EXIBIÇÃO (token vive em metaConnections).
    if (config.channel === "instagram" || config.channel === "messenger") {
      const META_DISPLAY_FIELDS = new Set(["displayName", "metaAccountLabel", "metaAccountHandle"]);
      for (const field of Object.keys(args.patch)) {
        if (!META_DISPLAY_FIELDS.has(field)) throw new Error(`Field not updatable: ${field}`);
      }
      const nowMeta = Date.now();
      await ctx.db.patch(args.configId, { ...args.patch, updatedAt: nowMeta });
      await ctx.db.insert("auditLogs", {
        organizationId: config.organizationId,
        entityType: "channelConfig",
        entityId: args.configId,
        action: "update",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        metadata: { name: config.displayName, channel: config.channel, fields: Object.keys(args.patch) },
        description: buildAuditDescription({ action: "update", entityType: "channelConfig", metadata: { name: config.displayName } }),
        severity: "medium",
        createdAt: nowMeta,
      });
      return null;
    }
    if (config.channel !== "whatsapp") {
      throw new ConvexError("Edição de credenciais não é suportada para este canal.");
    }
    const provider = configProvider(config);
    const META_FIELDS = new Set([
      "phoneNumberId", "wabaId", "verifyToken",
      "appSecretEncrypted", "accessTokenEncrypted", "appSecretLast4", "accessTokenLast4",
    ]);
    const BRIDGE_FIELDS = new Set([
      "bridgeBaseUrl", "bridgeInstanceId", "bridgeTokenEncrypted", "bridgeTokenLast4",
      "bridgePhoneNotifications",
    ]);
    // Os campos de histórico (bridgeHistory*) NÃO entram aqui de propósito: quem
    // os escreve é `bridge.internalPatchBridgeHistory`, porque gravá-los sem
    // ecoar o teto no gateway deixa o CRM e o gateway discordando em silêncio.

    // Shared fields apply to both providers, so they sit outside the
    // provider-exclusivity check below.
    const SHARED_FIELDS = new Set(["displayName", "autoTranscribeAudio"]);
    const allowedFields = new Set([...SHARED_FIELDS, ...META_FIELDS, ...BRIDGE_FIELDS]);
    for (const field of Object.keys(args.patch)) {
      if (!allowedFields.has(field)) throw new Error(`Field not updatable: ${field}`);
      // A config's provider is immutable — reject fields from the other provider
      if (provider === "meta" && BRIDGE_FIELDS.has(field)) {
        throw new Error("Campos de bridge não se aplicam a um canal Meta");
      }
      if (provider === "bridge" && META_FIELDS.has(field)) {
        throw new Error("Campos Meta não se aplicam a um canal bridge");
      }
    }

    const patchPhoneNumberId = typeof args.patch.phoneNumberId === "string" ? args.patch.phoneNumberId : undefined;
    if (patchPhoneNumberId && patchPhoneNumberId !== config.phoneNumberId) {
      const existing = await ctx.db
        .query("channelConfigs")
        .withIndex("by_phone_number_id", (q) => q.eq("phoneNumberId", patchPhoneNumberId))
        .first();
      if (existing) throw new Error("Este phone number ID já está conectado");
    }
    const patchVerifyToken = typeof args.patch.verifyToken === "string" ? args.patch.verifyToken : undefined;
    if (patchVerifyToken && patchVerifyToken !== config.verifyToken) {
      const existing = await ctx.db
        .query("channelConfigs")
        .withIndex("by_verify_token", (q) => q.eq("verifyToken", patchVerifyToken))
        .first();
      if (existing) throw new Error("Este verify token já está em uso — gere outro");
    }
    const patchBridgeInstanceId =
      typeof args.patch.bridgeInstanceId === "string" ? args.patch.bridgeInstanceId : undefined;
    if (patchBridgeInstanceId && patchBridgeInstanceId !== config.bridgeInstanceId) {
      const existing = await ctx.db
        .query("channelConfigs")
        .withIndex("by_bridge_instance", (q) => q.eq("bridgeInstanceId", patchBridgeInstanceId))
        .first();
      if (existing) throw new Error("Esta instância do bridge já está conectada");
    }

    // Patch só de transcrição: porta única (patch + audit) do core.
    const patchKeys = Object.keys(args.patch);
    if (patchKeys.length === 1 && typeof args.patch.autoTranscribeAudio === "boolean") {
      return await patchChannelTranscriptionCore(ctx, {
        config,
        member: userMember,
        enabled: args.patch.autoTranscribeAudio,
        via: "settings",
      });
    }

    const now = Date.now();
    await ctx.db.patch(args.configId, { ...args.patch, updatedAt: now });

    // Audit which fields changed — never the values (they may be secrets)
    const changedFields = Object.keys(args.patch)
      .filter((f) => !f.endsWith("Last4"))
      .map((f) => f.replace(/Encrypted$/, ""));
    // Interruptores booleanos (não são segredo) entram com antes/depois.
    const before: Record<string, boolean | null> = {};
    const after: Record<string, boolean> = {};
    for (const f of AUDITED_BOOLEAN_FIELDS) {
      const next = args.patch[f];
      if (typeof next === "boolean") {
        before[f] = config[f] ?? null;
        after[f] = next;
      }
    }
    await ctx.db.insert("auditLogs", {
      organizationId: config.organizationId,
      entityType: "channelConfig",
      entityId: args.configId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      ...(Object.keys(after).length > 0 ? { changes: { before, after } } : {}),
      metadata: {
        name: config.displayName,
        channel: config.channel,
        changedFields,
        ...(args.patch.autoTranscribeAudio !== undefined ? { via: "settings" } : {}),
      },
      description: buildAuditDescription({ action: "update", entityType: "channelConfig", metadata: { name: config.displayName } }),
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

/**
 * Um número do WhatsApp pertence a UM canal só, no deployment inteiro.
 *
 * Chamado quando uma sessão bridge fica "connected" e o telefone finalmente se
 * torna conhecido (antes do QR ser lido não há como saber qual número é). Todo
 * OUTRO canal bridge com o mesmo telefone é desativado na hora, dentro desta
 * mesma transação — é o que impede a janela em que os dois ficam ativos e a
 * mensagem do contato é ingerida nas duas contas.
 *
 * Desativa, NÃO apaga: a org deslocada perde o canal, não o histórico, e um
 * admin consegue reativar depois de reparear (o que, por sua vez, desloca este).
 *
 * O logout no gateway (desvincular o aparelho de fato) é agendado à parte, por
 * ser chamada de rede. Mesmo que ele falhe, o lado do CRM já está fechado.
 */
async function claimBridgePhone(
  ctx: MutationCtx,
  params: { config: Doc<"channelConfigs">; phone: string; now: number }
): Promise<string[]> {
  const rivals = await ctx.db
    .query("channelConfigs")
    .withIndex("by_bridge_phone", (q) => q.eq("bridgePhone", params.phone))
    .collect();

  const displaced: string[] = [];
  for (const rival of rivals) {
    if (rival._id === params.config._id) continue;
    if (rival.channel !== "whatsapp" || configProvider(rival) !== "bridge") continue;
    if (rival.status === "disabled") continue; // já fora do ar — nada a fazer

    const claimingOrg = await ctx.db.get(params.config.organizationId);
    const claimingName = claimingOrg?.name ?? "outra conta";
    const reason = `Número reconectado em "${claimingName}" — este canal foi desativado. Um número do WhatsApp só pode estar ativo em uma conta.`;

    await ctx.db.patch(rival._id, {
      status: "disabled",
      bridgeSessionState: "disconnected",
      healthDetail: reason,
      updatedAt: params.now,
    });

    // A org deslocada precisa conseguir descobrir POR QUE o canal dela morreu.
    await ctx.db.insert("auditLogs", {
      organizationId: rival.organizationId,
      entityType: "channelConfig",
      entityId: rival._id,
      action: "update",
      actorType: "system",
      metadata: {
        name: rival.displayName,
        bridgeInstanceId: rival.bridgeInstanceId,
        phone: params.phone,
        claimedBy: claimingName,
      },
      description: reason,
      severity: "high",
      createdAt: params.now,
    });

    // Campanha rodando neste canal para AGORA — o canal não envia mais.
    await pauseCampaignsForChannel(ctx, rival._id, reason, params.now);

    // Desvincula o aparelho no gateway (rede → fora da transação).
    if (rival.bridgeBaseUrl && rival.bridgeTokenEncrypted) {
      await ctx.scheduler.runAfter(0, internal.channelConfigs.internalLogoutBridgeInstance, {
        baseUrl: rival.bridgeBaseUrl,
        tokenEncrypted: rival.bridgeTokenEncrypted,
        instanceId: rival.bridgeInstanceId,
      });
    }

    const rivalOrg = await ctx.db.get(rival.organizationId);
    displaced.push(rivalOrg?.name ?? rival.displayName);
  }

  return displaced;
}

/**
 * Encerra a sessão de uma instância no gateway (best-effort).
 *
 * Recebe as credenciais por argumento em vez do `configId` porque os dois
 * chamadores precisam disso: a exclusão de canal já apagou a linha quando esta
 * ação roda, e o deslocamento aponta para um canal que não é o da chamada.
 */
export const internalLogoutBridgeInstance = internalAction({
  args: {
    baseUrl: v.string(),
    tokenEncrypted: v.string(),
    instanceId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    try {
      const token = await decryptSecret(args.tokenEncrypted);
      const res = await bridgeFetchJson(
        buildBridgeLogoutRequest({ baseUrl: args.baseUrl, token })
      );
      // 500 "não estava logado" é o resultado desejado por outro caminho.
      if (!res.httpOk) {
        console.warn(
          `Logout da instância bridge ${args.instanceId ?? "?"} não confirmou (HTTP ${res.status})`
        );
      }
    } catch (e) {
      // Nunca derruba o fluxo que agendou: o CRM já desativou o canal, e um
      // aparelho vinculado sobrando é problema menor que um erro no pareamento.
      console.warn(
        `Falha ao encerrar a sessão bridge ${args.instanceId ?? "?"}: ${e instanceof Error ? e.message : e}`
      );
    }
    return null;
  },
});

/**
 * Sem nenhuma mudança observável, o health check só re-carimba
 * `lastHealthCheckAt` a cada 6 h. O único leitor é o "testado em …" do
 * card em Configurações → Canais; reescrever o canal a cada tick de 15 min
 * reexecutava o Inbox inteiro em todas as abas (perf Convex I/O, fase 3).
 */
export const HEALTH_STAMP_INTERVAL_MS = 6 * 60 * 60 * 1000;

// Internal: store health check outcome
export const internalRecordHealthCheck = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    ok: v.boolean(),
    displayPhoneNumber: v.optional(v.string()),
    // Bridge: telefone pareado em dígitos — a chave de exclusividade.
    bridgePhone: v.optional(v.string()),
    healthDetail: v.string(),
    // Bridge-only: persist the whatsmeow pairing state for the card badge.
    bridgeSessionState: v.optional(bridgeSessionStateValidator),
    // "Testar conexão" (ação do usuário): carimba `lastHealthCheckAt` mesmo sem
    // mudança, para o "testado em" do card refletir o clique.
    forceStamp: v.optional(v.boolean()),
    // Cron de saúde: o alvo foi lido na PÁGINA, e entre a leitura e a sonda
    // passa o tick inteiro (até 50 × 8 s). Se o canal foi desativado nesse
    // meio-tempo, não grava nada — igual a `internalApplyUnhealthyObservation`.
    skipIfDisabled: v.optional(v.boolean()),
    // Instagram/Messenger: o resultado do teste NÃO muda `status` (o webhook descarta
    // canal que não esteja "active"); o estado da credencial vive em `metaConnections`.
    keepStatus: v.optional(v.boolean()),
  },
  // Nomes das contas que perderam este número para esta conexão (vazio é o
  // caso normal). A UI avisa quem acabou de parear o que foi encerrado.
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) return [];
    if (args.skipIfDisabled && config.status === "disabled") return [];

    const now = Date.now();

    const connected = args.bridgeSessionState === "connected";
    const wasConnected = config.bridgeSessionState === "connected";

    // Exclusividade ANTES de gravar este canal como ativo: se o mesmo número
    // estava em outra conta, aquela sai primeiro, e nunca há um instante em que
    // os dois valem. Só na TRANSIÇÃO (número novo neste canal, ou o canal
    // acabou de conectar) — o tick de 15 min de um canal que segue conectado
    // com o mesmo número não varre `by_bridge_phone` de novo (perf Convex I/O,
    // fase 3). Consequência aceita: se um rival conectar o MESMO número DEPOIS,
    // é a reivindicação DELE (na conexão dele) que desativa este canal.
    // `forceStamp` ("Testar conexão" e a op `internalResolveBridgePhone`)
    // reivindica SEMPRE: é a porta para limpar dois canais ativos com o mesmo
    // número que nasceram sem claim (legado pré-v0.56, `internalBackfillBridgePhone`).
    // Canal DESATIVADO nunca reivindica número, em caminho nenhum: foi
    // justamente um claim que o desativou (ou o admin), e a sonda dele pode
    // chegar antes do logout agendado com o gateway ainda dizendo "connected" —
    // reivindicar ali desativaria o canal LEGÍTIMO que acabou de parear
    // (cron com alvo lido na página, ou "Testar conexão" num canal desativado).
    const displaced =
      connected &&
      config.status !== "disabled" &&
      args.bridgePhone &&
      (args.bridgePhone !== config.bridgePhone || !wasConnected || args.forceStamp === true)
        ? await claimBridgePhone(ctx, { config, phone: args.bridgePhone, now })
        : [];

    // Patch só com o que MUDOU de fato: todo patch no canal reexecuta as
    // queries do Inbox que leram o config (`getConversations` faz batchGet de
    // `channelConfigs`), em todas as abas abertas.
    const patch: Partial<Doc<"channelConfigs">> = {};
    // A failing check marks the config as errored; a passing one restores
    // active only if it wasn't deliberately disabled
    const status = args.keepStatus
      ? config.status
      : args.ok
        ? (config.status === "disabled" ? "disabled" : "active")
        : "error";
    if (status !== config.status) patch.status = status;
    const displayPhoneNumber = args.displayPhoneNumber ?? config.displayPhoneNumber;
    if (displayPhoneNumber !== config.displayPhoneNumber) patch.displayPhoneNumber = displayPhoneNumber;
    if (args.bridgePhone && args.bridgePhone !== config.bridgePhone) patch.bridgePhone = args.bridgePhone;
    if (args.healthDetail !== config.healthDetail) patch.healthDetail = args.healthDetail;
    const sessionStateChanged =
      !!args.bridgeSessionState && args.bridgeSessionState !== config.bridgeSessionState;
    if (sessionStateChanged) patch.bridgeSessionState = args.bridgeSessionState;
    // Campanhas: idade do número = 1ª vez que a sessão ficou "connected"
    if (connected && config.bridgeConnectedAt === undefined) {
      patch.bridgeConnectedAt = now;
      // Painel /admin: 1ª conexão do canal (e da org). Antes do patch, que carimba `bridgeConnectedAt`.
      await noteChannelConnected(ctx, args.configId, now);
    }
    // T02: conectou de novo → zera o marcador de queda e o dedupe do alerta,
    // para a PRÓXIMA queda voltar a notificar. Só o campo que EXISTE no doc.
    if (connected) {
      for (const key of [
        "bridgeUnhealthySince",
        "bridgeSessionAlertedAt",
        "bridgeSessionDetail",
        "bridgeSessionExpiresAt",
      ] as const) {
        if (config[key] !== undefined) patch[key] = undefined;
      }
    }
    // B1: sessão voltou → o aviso "perdeu a conexão" deixa de valer (lido, com motivo).
    // Só se um alerta foi emitido (o tick de 15 min não paga leitura à toa).
    if (connected && config.bridgeSessionAlertedAt !== undefined) {
      await resolveEntityNotifications(ctx, {
        organizationId: config.organizationId,
        target: { channelId: args.configId },
        reason: "channel_reconnected",
        types: ["channel_session_lost"],
      });
    }
    const observableChange = Object.keys(patch).length > 0;
    // "testado em …" do card: com mudança, carimba junto; sem mudança, só
    // a cada HEALTH_STAMP_INTERVAL_MS (o card não precisa de precisão de 15 min).
    if (
      observableChange ||
      args.forceStamp ||
      now - (config.lastHealthCheckAt ?? 0) >= HEALTH_STAMP_INTERVAL_MS
    ) {
      patch.lastHealthCheckAt = now;
    }
    if (observableChange) patch.updatedAt = now;
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(args.configId, patch);
    }
    // Webhook `channel.connected` (o "voltou" do `channel.session_lost`): só na TRANSIÇÃO para conectado.
    if (connected && !wasConnected) {
      await emitChannelConnected(ctx, { ...config, ...patch }, { firstTime: config.bridgeConnectedAt === undefined });
    }

    // Campanhas: sessão banida/desconectada pausa o que estiver rodando neste
    // canal — só na TRANSIÇÃO para esse estado (o worker de campanha já trava
    // envio com a sessão fora de "connected").
    if (
      sessionStateChanged &&
      (args.bridgeSessionState === "banned" || args.bridgeSessionState === "disconnected")
    ) {
      await pauseCampaignsForChannel(
        ctx,
        args.configId,
        args.bridgeSessionState === "banned"
          ? "Número BANIDO pelo WhatsApp — sessão do bridge encerrada"
          : "Sessão do bridge desconectada — reconecte em Configurações → Canais",
        now
      );
    }
    return displaced;
  },
});

// Internal: decrypt a bridge config's credentials for server-side gateway calls.
// Decrypt only ever runs in an action (never a query/mutation) — U2/U3 use this
// to talk to the wuzapi REST API. Never expose the returned token to clients.
export const internalGetBridgeCredentials = internalAction({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({
    baseUrl: v.string(),
    instanceId: v.string(),
    token: v.string(),
  }),
  handler: async (ctx, args): Promise<{ baseUrl: string; instanceId: string; token: string }> => {
    const config = await ctx.runQuery(internal.channelConfigs.internalGetConfig, {
      configId: args.configId,
    });
    if (!config) throw new Error("Channel config not found");
    if (config.channel !== "whatsapp" || configProvider(config) !== "bridge") {
      throw new ConvexError("Este canal não é um número de WhatsApp via bridge.");
    }
    if (!config.bridgeBaseUrl || !config.bridgeInstanceId || !config.bridgeTokenEncrypted) {
      throw new Error("Config bridge incompleta — faltam bridgeBaseUrl, bridgeInstanceId ou token");
    }
    const token = await decryptSecret(config.bridgeTokenEncrypted);
    return { baseUrl: config.bridgeBaseUrl, instanceId: config.bridgeInstanceId, token };
  },
});

export { statusValidator as channelConfigStatusValidator };

/**
 * Aprende o LID e o telefone do NOSSO número a partir de uma mensagem que SAIU
 * dele dentro de um grupo (review de correção nº 22).
 *
 * Em gateway self-hosted o CRM não sabia quem é. `GET /session/status` devolve
 * `jid: ""` mesmo logado (medido em 3 instâncias) e `GET /admin/users` exige o
 * admin token, que só existe no gateway GERENCIADO. Com os dois campos vazios,
 * três regras nasciam mortas ao mesmo tempo: o gatilho da IA por MENÇÃO nunca
 * casava, o evento `GroupInfo` nunca detectava que NÓS fomos removidos, e o
 * público "membros de grupo" das campanhas mandava DM para o próprio número.
 *
 * A mensagem `fromMe` de grupo resolve os três de graça: em grupo o `Chat` é a
 * sala e o `Info.Sender`/`Info.SenderAlt` somos nós. Só PREENCHE o que está
 * vazio — jamais sobrescreve o que o pareamento gravou.
 *
 * O telefone passa pelo MESMO `claimBridgePhone` do health check, na mesma
 * transação: aprender um número aqui não pode furar a regra "um número, uma
 * conta" que a v0.56 fechou.
 */
export const internalLearnBridgeIdentity = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    lid: v.optional(v.string()),
    phone: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config || config.channel !== "whatsapp" || configProvider(config) !== "bridge") return null;

    const lid = config.bridgeLid ? undefined : args.lid?.trim() || undefined;
    const phoneDigits = args.phone?.replace(/\D/g, "") || undefined;
    const phone = config.bridgePhone ? undefined : phoneDigits;
    if (!lid && !phone) return null;

    const now = Date.now();
    if (phone) {
      await claimBridgePhone(ctx, { config, phone, now });
    }
    await ctx.db.patch(args.configId, {
      ...(lid ? { bridgeLid: lid } : {}),
      ...(phone ? { bridgePhone: phone } : {}),
      updatedAt: now,
    });
    return null;
  },
});

/**
 * Backfill idempotente de `bridgePhone` a partir de `displayPhoneNumber`.
 *
 * Canais pareados ANTES desta versão não têm a chave de exclusividade, e sem ela
 * a regra "um número, uma conta" só passaria a valer no próximo pareamento —
 * deixando de fora justamente as duplicatas que já existem. Devolve quantos
 * foram preenchidos e quantos números aparecem em mais de um canal ativo (o que
 * precisa de decisão humana: não dá para adivinhar qual conta fica).
 *
 * Roda com: `npx convex run channelConfigs:internalBackfillBridgePhone '{}'`
 */
export const internalBackfillBridgePhone = internalMutation({
  args: {},
  returns: v.object({
    patched: v.number(),
    conflicts: v.array(v.object({ phone: v.string(), canais: v.array(v.string()) })),
  }),
  handler: async (ctx) => {
    const configs = await ctx.db.query("channelConfigs").collect();
    let patched = 0;

    for (const config of configs) {
      if (config.channel !== "whatsapp" || configProvider(config) !== "bridge") continue;
      if (config.bridgePhone) continue;
      const digits = (config.displayPhoneNumber ?? "").replace(/\D/g, "");
      if (!digits) continue;
      await ctx.db.patch(config._id, { bridgePhone: digits });
      patched++;
    }

    // Relê para enxergar o que o backfill acabou de escrever.
    const after = await ctx.db.query("channelConfigs").collect();
    const byPhone = new Map<string, string[]>();
    for (const config of after) {
      if (config.channel !== "whatsapp" || configProvider(config) !== "bridge") continue;
      if (!config.bridgePhone || config.status === "disabled") continue;
      const list = byPhone.get(config.bridgePhone) ?? [];
      list.push(`${config.displayName} (${config._id})`);
      byPhone.set(config.bridgePhone, list);
    }

    const conflicts = [...byPhone.entries()]
      .filter(([, canais]) => canais.length > 1)
      .map(([phone, canais]) => ({ phone, canais }));

    return { patched, conflicts };
  },
});

/**
 * Ops: descobre o número pareado de um canal bridge e aplica a exclusividade.
 *
 * Mesmo núcleo do health check (`resolveBridgePhone` + `internalRecordHealthCheck`),
 * sem a superfície pública — serve para preencher a chave em canais pareados
 * ANTES desta versão, sem depender de alguém abrir a tela. Devolve o telefone e
 * quais contas perderam o número.
 *
 * Roda com:
 * `npx convex run channelConfigs:internalResolveBridgePhone '{"configId":"…"}'`
 */
export const internalResolveBridgePhone = internalAction({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({
    phone: v.union(v.string(), v.null()),
    displacedFrom: v.array(v.string()),
    detail: v.string(),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{ phone: string | null; displacedFrom: string[]; detail: string }> => {
    const config = await ctx.runQuery(internal.channelConfigs.internalGetConfig, {
      configId: args.configId,
    });
    if (!config) throw new Error("Canal não encontrado");
    if (config.channel !== "whatsapp" || configProvider(config) !== "bridge" || !config.bridgeBaseUrl || !config.bridgeTokenEncrypted) {
      return { phone: null, displacedFrom: [], detail: "Canal não é bridge ou está incompleto" };
    }

    const token = await decryptSecret(config.bridgeTokenEncrypted);
    const probe = await bridgeFetchJson(
      buildBridgeStatusRequest({ baseUrl: config.bridgeBaseUrl, token })
    );
    const status = parseBridgeStatusResponse(probe.httpOk, probe.status, probe.body);
    if (!status.ok || !status.loggedIn || !status.connected) {
      return {
        phone: null,
        displacedFrom: [],
        detail: "Sessão não está conectada — nada a reivindicar",
      };
    }

    const phone = await resolveBridgePhone({
      fromStatusJid: status.jid,
      baseUrl: config.bridgeBaseUrl,
      instanceId: config.bridgeInstanceId,
    });
    if (!phone) {
      return {
        phone: null,
        displacedFrom: [],
        detail: "Número não descoberto (gateway não gerenciado ou instância sem JID)",
      };
    }

    const displacedFrom = await ctx.runMutation(
      internal.channelConfigs.internalRecordHealthCheck,
      {
        configId: args.configId,
        // Op deliberada: reivindica o número mesmo com o canal já conectado.
        forceStamp: true,
        ok: true,
        displayPhoneNumber: `+${phone}`,
        bridgePhone: phone,
        healthDetail: `Conectado como +${phone}`,
        bridgeSessionState: "connected",
      }
    );

    return {
      phone,
      displacedFrom,
      detail:
        displacedFrom.length > 0
          ? `Número +${phone} reivindicado — desconectado de: ${displacedFrom.join(", ")}`
          : `Número +${phone} registrado neste canal`,
    };
  },
});
