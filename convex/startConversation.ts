/**
 * "Nova conversa" — um membro da equipe ABRE uma conversa de WhatsApp a partir
 * do inbox (ou da ficha do contato), com um número novo ou um contato que já
 * existe, escolhendo opcionalmente o funil/estágio do lead.
 *
 * Toda conversa 1:1 pendura num lead, então o lead sempre existe ao final;
 * o que é opcional para quem usa é escolher ONDE ele nasce. Contato com lead
 * nesta org → reaproveita o lead (o mesmo critério de `ensureLeadForContact`:
 * o atendido por uma pessoa, senão o mais recente; com a carteira por responsável ligada, o lead DO NÚMERO escolhido,
 * `lib/leadChannel.ts`); lead com conversa de WhatsApp → reaproveita a conversa.
 * Por isso a mutation é idempotente: chamar de novo para o mesmo número só
 * devolve a conversa que já existe (é o que o botão "Abrir conversa" faz).
 *
 * Bridge: ANTES de escrever qualquer coisa, pergunta ao WhatsApp (wuzapi
 * `POST /user/check`, as duas grafias BR numa chamada) se o número existe e
 * adota o JID devolvido como telefone canônico — o mesmo que as campanhas fazem
 * em `checkNumberAndSend`. Sem isso, um celular registrado SEM o 9º dígito
 * virava contato/lead/conversa num número inexistente (bug real de 02/10/2026:
 * "no LID found for 5581981392929@s.whatsapp.net") e a resposta do celular
 * criava um segundo contato. Meta não tem endpoint de checagem: segue o número
 * normalizado. Por isso `startConversation` é uma ACTION (fetch) que delega a
 * escrita à `internalStartConversation`.
 *
 * A primeira mensagem segue o MESMO caminho de saída de `sendMessage`
 * (`applyOutboundMessageSideEffects`: bump de conversa/lead, audit, activity,
 * webhook `message.sent` e dispatch com pacing) — nada de canal paralelo.
 */
import { HUMAN_ONLY_PREFIX, isAgentActor, type ApiKeyActsAs } from "./lib/agentActor";
import { v, ConvexError, type Infer } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  query,
  ActionCtx,
  QueryCtx,
  MutationCtx,
  internalAction,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { getModules } from "./lib/orgModules";
import { Doc, Id } from "./_generated/dataModel";
import { isMembershipRevoked, requireAuth, requirePermission } from "./lib/auth";
import { ownsChannel, type MemberScope } from "./lib/memberScope";
import { canSeeContactDoc, canSeeConversationDoc, canSeeLeadDoc, loadMemberScope } from "./lib/memberScopeDb";
import {
  peekLeadForChannel,
  leadChannelInsertFields,
  resolveLeadForChannel,
  type PortfolioChannel,
} from "./lib/leadChannel";
import { modulesOf } from "./lib/orgModules";
import {
  assertAgentContactGuard,
  assertAgentMayOpenConversation,
  assertAgentMayReopen,
  assertRestSendAllowed,
  takeAgentSendSlot,
} from "./lib/restSendGuard";
import { assertAgentMayChangeContactNumber } from "./lib/restAgentOwnership";
import { assertOutboundAllowed } from "./lib/readOnly";
import { permissionsValidator } from "./schema";
import { completeLegacyPermissions, hasPermission, resolvePermissions, type Permissions, type Role } from "./lib/permissions";
import { configProvider } from "./channelConfigs";
import { getOrCreateConversation } from "./conversations";
import { findOrCreateContactByPhone, findContactsByPhoneCandidates } from "./lib/inboundRouting";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { maybeScheduleClassifyOnTeamMessage } from "./lib/teamMessageClassify";
import { buildAuditDescription } from "./lib/auditDescription";
import { buildSearchText } from "./lib/searchText";
import { formatPhoneForDisplay } from "./lib/phone";
import { resolveDefaultCountry } from "./lib/orgPhone";
import { leadCreationStagePatch } from "./lib/leadStageMove";
import { bumpLeadCreated } from "./lib/metricsHooks";
import { initialAssignmentFields, recordInitialAssignment } from "./lib/leadAssign";
import { decryptSecret } from "./lib/secretCrypto";
import { assertPairNotIgnored } from "./lib/ignoredChatsGate";
import {
  META_FREE_TEXT_ERROR,
  NOT_ON_WHATSAPP_ERROR,
  OPT_OUT_ERROR_PREFIX,
  canSendFreeTextOnStart,
  cleanNamePart,
  isCanonicalPhone,
  phoneLookupCandidates,
  phoneSpellingVariants,
  pickCanonicalFromCheck,
  resolveStartPhone,
} from "./lib/startConversation";
import type { CheckedWhatsappUser } from "./lib/startConversation";
import { checkBridgeNumber } from "./lib/bridgeNumberCheck";
import { channelConfigPatchFor } from "./lib/conversationListFields";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { withMessageSearch } from "./lib/messageSearch";
import { HUMAN_ACK_REQUIRED_ERROR, LOOKUP_MIN_GAP_MS, canonicalContactPatch, contactNumberWasChecked, isMarkedNotOnWhatsapp, reserveWhatsappLookup, setWhatsappCheck } from "./lib/whatsappCheck";

const TEAM_SOURCE_NAME = "Conversa iniciada pela equipe";
const MAX_CONTENT_CHARS = 4096;
const CHECK_TIMEOUT_MS = 8000;

// ─────────────────────────────────────────────────────────────────────────────
// Lookups compartilhados (prévia e mutation leem o MESMO estado)
// ─────────────────────────────────────────────────────────────────────────────

type Ctx = QueryCtx | MutationCtx;

function memberPermissions(member: Doc<"teamMembers">): Permissions {
  return resolvePermissions(member.role as Role, (member as any).permissions as Permissions | undefined);
}

/**
 * Quem está iniciando a conversa. Na UI vem da sessão (`ctx.auth`); na REST/MCP
 * vem do membro dono da API key (`actorMemberId`), com as permissões da chave
 * (`keyPermissions`) somadas como TETO: o membro E a chave precisam ter o nível
 * (fail-closed — uma chave restrita não ganha o que o membro tem).
 */
type StartActorArgs = {
  actorMemberId: Id<"teamMembers">;
  keyPermissions?: Infer<typeof permissionsValidator>;
  /** Chave usada: agente × pessoa no aceite de opt-out (`lib/agentActor`) e id na auditoria. */
  apiKeyActsAs?: ApiKeyActsAs;
  apiKeyId?: Id<"apiKeys">;
};
type StartActor = {
  member: Doc<"teamMembers">;
  can: (category: keyof Permissions, level: string) => boolean;
  /** Agente (membro IA ou chave `actsAs: "agent"`): nunca dá aceite "só de pessoa". */
  agent: boolean;
  apiKeyId?: Id<"apiKeys">;
  /** `actsAs` da chave, repassado às guardas e ao teto do agente (`lib/restSendGuard`). */
  apiKeyActsAs?: "agent" | "person";
};

async function resolveStartActor(
  ctx: Ctx,
  organizationId: Id<"organizations">,
  actor?: StartActorArgs
): Promise<StartActor> {
  if (!actor) {
    const member = await requirePermission(ctx, organizationId, "inbox", "reply");
    const perms = memberPermissions(member);
    return { member, can: (c, l) => hasPermission(perms, c, l), agent: isAgentActor({ member }) };
  }
  const member = await ctx.db.get(actor.actorMemberId);
  if (!member || member.organizationId !== organizationId || isMembershipRevoked(member)) {
    throw new Error("Membro não encontrado nesta organização");
  }
  const perms = memberPermissions(member);
  // Chave antiga pode não ter `campaigns`: hasPermission trata ausente como "none".
  const keyPerms = actor.keyPermissions ? (completeLegacyPermissions(actor.keyPermissions) as Permissions) : undefined;
  const can = (c: keyof Permissions, l: string) =>
    hasPermission(perms, c, l) && (keyPerms === undefined || hasPermission(keyPerms, c, l));
  if (!can("inbox", "reply")) throw new Error("Permissão insuficiente");
  return {
    member,
    can,
    agent: isAgentActor({ member, apiKey: { actsAs: actor.apiKeyActsAs } }),
    ...(actor.apiKeyId ? { apiKeyId: actor.apiKeyId } : {}),
    ...(actor.apiKeyActsAs ? { apiKeyActsAs: actor.apiKeyActsAs } : {}),
  };
}

const actorArgs = {
  actorMemberId: v.id("teamMembers"),
  keyPermissions: v.optional(permissionsValidator),
  apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
  apiKeyId: v.optional(v.id("apiKeys")),
};

/** Repassa os campos opcionais da chave entre as etapas da action (sem `undefined` nos args). */
function keyFields(actor: StartActorArgs) {
  return {
    ...(actor.keyPermissions ? { keyPermissions: actor.keyPermissions } : {}),
    ...(actor.apiKeyActsAs ? { apiKeyActsAs: actor.apiKeyActsAs } : {}),
    ...(actor.apiKeyId ? { apiKeyId: actor.apiKeyId } : {}),
  };
}

/** Mesmo texto do número de outra org: não confirma que o número existe. */
const CHANNEL_NOT_FOUND_ERROR = "Número de WhatsApp não encontrado nesta organização";

/**
 * Carteira por responsável: o membro restrito só inicia conversa (e só checa número no gateway)
 * por um número de que é responsável. Quem vê tudo passa sem leitura extra.
 */
async function assertCanStartFrom(
  ctx: Ctx,
  member: Doc<"teamMembers">,
  channelConfigId: Id<"channelConfigs">
): Promise<MemberScope> {
  const scope = await loadMemberScope(ctx, member);
  if (!ownsChannel(scope, channelConfigId)) throw new ConvexError(CHANNEL_NOT_FOUND_ERROR);
  return scope;
}

/** Recusa reabrir uma conversa existente que o membro restrito não vê (trocaria o número dela para o dele). */
export const START_HIDDEN_CONVERSATION_ERROR =
  "Este contato já é atendido por outra pessoa da equipe. Peça a um gestor para transferir a conversa para você.";

async function findContactByPhone(
  ctx: Ctx,
  organizationId: Id<"organizations">,
  phone: string
): Promise<Doc<"contacts"> | null> {
  // Mesma escolha determinística do ingest (o contato mais antigo).
  return (await findContactsByPhoneCandidates(ctx, organizationId, phone))[0] ?? null;
}

/** DDI padrão da org (telefone digitado sem código de país). */
async function orgDefaultCountry(ctx: Ctx, organizationId: Id<"organizations">): Promise<string> {
  const org = await ctx.db.get(organizationId);
  return resolveDefaultCountry(org?.settings);
}

async function isOptedOut(ctx: Ctx, organizationId: Id<"organizations">, phone: string): Promise<boolean> {
  for (const candidate of phoneLookupCandidates(phone)) {
    const row = await ctx.db
      .query("optOuts")
      .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", organizationId).eq("phone", candidate))
      .first();
    if (row) return true;
  }
  return false;
}

/** Leads do contato nesta org, do mais recente ao mais antigo (a mesma leitura de `ensureLeadForContact`). */
async function contactLeadsInOrg(
  ctx: Ctx,
  organizationId: Id<"organizations">,
  contactId: Id<"contacts">
): Promise<Doc<"leads">[]> {
  const leads = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", contactId))
    .order("desc")
    .take(50);
  return leads.filter((l) => l.organizationId === organizationId);
}

async function findWhatsappConversation(ctx: Ctx, leadId: Id<"leads">): Promise<Doc<"conversations"> | null> {
  return await ctx.db
    .query("conversations")
    .withIndex("by_lead_and_channel", (q) => q.eq("leadId", leadId).eq("channel", "whatsapp"))
    .first();
}

async function activeBoards(ctx: Ctx, organizationId: Id<"organizations">): Promise<Doc<"boards">[]> {
  const boards = await ctx.db
    .query("boards")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .collect();
  return boards
    .filter((b) => b.archivedAt === undefined && b.deletionStartedAt === undefined)
    .sort((a, b) => a.order - b.order);
}

async function boardStages(ctx: Ctx, boardId: Id<"boards">): Promise<Doc<"stages">[]> {
  return await ctx.db
    .query("stages")
    .withIndex("by_board_and_order", (q) => q.eq("boardId", boardId))
    .take(100);
}

/** Telefone do contato para o envio (o dispatch lê `whatsappNumber ?? phone`). */
function contactRawPhone(contact: Doc<"contacts">): string | undefined {
  return contact.whatsappNumber ?? contact.phone ?? undefined;
}

function contactDisplayName(contact: Doc<"contacts">): string {
  return [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Canais que dá para usar (sem exigir settings:view)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Números de WhatsApp ativos da org, para o modal "Nova conversa". Basta ser
 * membro: o agente não tem `settings:view` (o que `getChannelConfigs` exige) e
 * mesmo assim precisa escolher por qual número falar. Por isso a forma devolvida
 * é uma ALLOWLIST estrita — nenhum token, segredo, URL de gateway ou id de
 * instância sai daqui (nem mascarado).
 */
export const listSendableWhatsappChannels = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      _id: v.id("channelConfigs"),
      provider: v.union(v.literal("meta"), v.literal("bridge")),
      displayName: v.string(),
      phoneDisplay: v.union(v.string(), v.null()),
      connected: v.boolean(),
      sessionState: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    return await listSendableChannelsCore(ctx, args.organizationId, member);
  },
});

const sendableChannelValidator = v.object({
  _id: v.id("channelConfigs"),
  provider: v.union(v.literal("meta"), v.literal("bridge")),
  displayName: v.string(),
  phoneDisplay: v.union(v.string(), v.null()),
  connected: v.boolean(),
  sessionState: v.union(v.string(), v.null()),
});

/**
 * Mesma lista para a REST (`GET /api/v1/conversations/channels`): o ator é o
 * membro dono da API key; basta ser membro ativo da org (a rota já exigiu
 * `inbox:view_own` da chave).
 */
export const internalListSendableChannelsForMember = internalQuery({
  args: { organizationId: v.id("organizations"), actorMemberId: v.id("teamMembers") },
  returns: v.array(sendableChannelValidator),
  handler: async (ctx, args) => {
    const member = await ctx.db.get(args.actorMemberId);
    if (!member || member.organizationId !== args.organizationId || isMembershipRevoked(member)) {
      throw new Error("Membro não encontrado nesta organização");
    }
    return await listSendableChannelsCore(ctx, args.organizationId, member);
  },
});

/** Instagram/Messenger: a janela de atendimento só abre quando a pessoa escreve primeiro. */
export const META_NO_START_ERROR =
  "Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro.";

const restChannelValidator = v.object({
  _id: v.id("channelConfigs"),
  channel: v.union(v.literal("whatsapp"), v.literal("instagram"), v.literal("messenger")),
  transport: v.union(v.literal("meta"), v.literal("bridge"), v.literal("instagram"), v.literal("messenger")),
  accountLabel: v.string(),
  handle: v.union(v.string(), v.null()),
  canStart: v.boolean(),
  connected: v.boolean(),
  provider: v.optional(v.union(v.literal("meta"), v.literal("bridge"))),
  displayName: v.string(),
  phoneDisplay: v.union(v.string(), v.null()),
  sessionState: v.union(v.string(), v.null()),
});

/**
 * Lista da REST (`GET /conversations/channels`): WhatsApp (iniciáveis) + contas
 * Instagram/Messenger ativas (`canStart:false`). Só rótulo e @ da conta; nunca
 * id de Página/IG, token ou telefone completo. A query pública
 * `listSendableWhatsappChannels` (seletor "Nova conversa") continua só WhatsApp.
 */
export const internalListChannelsForRest = internalQuery({
  args: { organizationId: v.id("organizations"), actorMemberId: v.id("teamMembers") },
  returns: v.array(restChannelValidator),
  handler: async (ctx, args) => {
    const member = await ctx.db.get(args.actorMemberId);
    if (!member || member.organizationId !== args.organizationId || isMembershipRevoked(member)) {
      throw new Error("Membro não encontrado nesta organização");
    }
    const out: Infer<typeof restChannelValidator>[] = [];
    const scope = await loadMemberScope(ctx, member);
    for (const c of await listSendableChannelsCore(ctx, args.organizationId, member, scope)) {
      const digits = (c.phoneDisplay ?? "").replace(/\D/g, "");
      out.push({
        _id: c._id,
        channel: "whatsapp",
        transport: c.provider,
        accountLabel: c.displayName,
        handle: digits.length >= 4 ? `····${digits.slice(-4)}` : null,
        canStart: true,
        connected: c.connected,
        provider: c.provider,
        displayName: c.displayName,
        phoneDisplay: c.phoneDisplay,
        sessionState: c.sessionState,
      });
    }
    if (!(await getModules(ctx, args.organizationId)).metaMessaging) return out;
    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(100);
    for (const c of configs) {
      if ((c.channel !== "instagram" && c.channel !== "messenger") || c.status !== "active") continue;
      if (c.disabledByModuleAt !== undefined) continue;
      if (!ownsChannel(scope, c._id)) continue;
      const conn = c.metaConnectionId ? await ctx.db.get(c.metaConnectionId) : null;
      const label =
        c.channel === "instagram"
          ? c.metaAccountHandle || c.metaAccountLabel || c.displayName || "Instagram"
          : c.metaAccountLabel || c.displayName || "Messenger";
      out.push({
        _id: c._id,
        channel: c.channel,
        transport: c.channel,
        accountLabel: label,
        handle: c.metaAccountHandle ?? null,
        canStart: false,
        connected: !!conn && conn.organizationId === c.organizationId && conn.authState === "ok",
        displayName: label,
        phoneDisplay: null,
        sessionState: null,
      });
    }
    return out;
  },
});

/** `scope`: o do membro, quando quem chama já o carregou. Restrito = só os números dele. */
async function listSendableChannelsCore(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  member: Doc<"teamMembers">,
  preloadedScope?: MemberScope
) {
  {
    const args = { organizationId }; // mantém o corpo original (que lia args.organizationId)
    const scope = preloadedScope ?? (await loadMemberScope(ctx, member));
    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(50);
    return configs
      .filter((c) => c.channel === "whatsapp" && c.status === "active" && ownsChannel(scope, c._id))
      .map((c) => {
        const provider = configProvider(c);
        const phone = c.bridgePhone
          ? formatPhoneForDisplay(c.bridgePhone)
          : c.displayPhoneNumber ?? null;
        return {
          _id: c._id,
          provider,
          displayName: c.displayName,
          phoneDisplay: phone || null,
          // Meta: `status: "active"` já é o resultado do health check da Cloud
          // API. Bridge: só "connected" na sessão whatsmeow entrega mensagem.
          connected: provider === "meta" ? true : c.bridgeSessionState === "connected",
          sessionState: provider === "bridge" ? c.bridgeSessionState ?? null : null,
        };
      });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Checagem do número no WhatsApp (bridge)
// ─────────────────────────────────────────────────────────────────────────────

const startContextReturns = v.object({
  provider: v.union(v.literal("meta"), v.literal("bridge")),
  phoneToCheck: v.string(),
  // Grafias do número que JÁ são contato na org — desempate quando o gateway
  // confirma as duas e só devolve LID (ver `pickCanonicalFromCheck`).
  knownPhones: v.array(v.string()),
  // Marcador `not_on_whatsapp` (checkedAt) de contato que já tem ESTE número: a
  // action responde dele, sem gateway, enquanto tiver menos de 10 min.
  notOnWhatsappAt: v.optional(v.number()),
  // Contato que já tem este número: a consulta ao gateway passa pelo orçamento dele.
  budgetContactId: v.optional(v.id("contacts")),
  organizationId: v.id("organizations"),
  bridge: v.optional(
    v.object({
      baseUrl: v.optional(v.string()),
      tokenEncrypted: v.optional(v.string()),
      sessionState: v.optional(v.string()),
    })
  ),
});

type StartContext = {
  provider: "meta" | "bridge";
  phoneToCheck: string;
  knownPhones: string[];
  notOnWhatsappAt?: number;
  budgetContactId?: Id<"contacts">;
  organizationId: Id<"organizations">;
  bridge?: { baseUrl?: string; tokenEncrypted?: string; sessionState?: string };
};

/**
 * Canal + telefone a checar. INTERNA: devolve o token cifrado do gateway — só
 * a action o lê, nunca um cliente. Lança os mesmos erros PT-BR da mutation
 * (canal de outra org/inativo, telefone inválido, contato sem telefone).
 */
const startContextArgs = {
  organizationId: v.id("organizations"),
  channelConfigId: v.id("channelConfigs"),
  phone: v.optional(v.string()),
  contactId: v.optional(v.id("contacts")),
};

type StartContextArgs = {
  organizationId: Id<"organizations">;
  channelConfigId: Id<"channelConfigs">;
  phone?: string;
  contactId?: Id<"contacts">;
};

export const internalStartContext = internalQuery({
  args: startContextArgs,
  returns: startContextReturns,
  handler: async (ctx, args): Promise<StartContext> => {
    const actor = await resolveStartActor(ctx, args.organizationId);
    return await startContextCore(ctx, args, actor.member);
  },
});

/** Variante da REST/MCP: o ator é o membro da API key. */
export const internalStartContextForMember = internalQuery({
  args: { ...startContextArgs, ...actorArgs },
  returns: startContextReturns,
  handler: async (ctx, args): Promise<StartContext> => {
    const { actorMemberId, keyPermissions, apiKeyActsAs, apiKeyId, ...rest } = args;
    const actor = await resolveStartActor(ctx, args.organizationId, { actorMemberId, keyPermissions, apiKeyActsAs, apiKeyId });
    return await startContextCore(ctx, rest, actor.member);
  },
});

async function startContextCore(
  ctx: QueryCtx,
  args: StartContextArgs,
  member: Doc<"teamMembers">
): Promise<StartContext> {
  {
    const channel = await ctx.db.get(args.channelConfigId);
    if (channel && channel.organizationId === args.organizationId) {
      await assertCanStartFrom(ctx, member, channel._id);
    }
    if (channel && channel.organizationId === args.organizationId && channel.channel !== "whatsapp") {
      throw new ConvexError(META_NO_START_ERROR);
    }
    if (!channel || channel.organizationId !== args.organizationId || channel.channel !== "whatsapp") {
      throw new ConvexError(CHANNEL_NOT_FOUND_ERROR);
    }
    if (channel.status !== "active") {
      throw new ConvexError(`O número «${channel.displayName}» não está ativo — escolha outro ou reconecte em Configurações → Canais`);
    }
    const defaultCountry = await orgDefaultCountry(ctx, args.organizationId);
    let raw: string | undefined = args.phone;
    if (args.contactId) {
      const c = await ctx.db.get(args.contactId);
      if (!c || c.organizationId !== args.organizationId) throw new ConvexError("Contato não encontrado");
      raw = contactRawPhone(c) ?? args.phone;
      if (!raw) throw new ConvexError("Este contato não tem telefone — informe um número");
    }
    const r = resolveStartPhone(raw, defaultCountry);
    if (!r.ok) throw new ConvexError(r.error);
    // Contatos fora do CRM: recusa antes da consulta ao gateway (doc do número já lido).
    await assertPairNotIgnored(ctx, channel, r.phone);
    const provider = configProvider(channel);
    const knownPhones: string[] = [];
    for (const candidate of phoneLookupCandidates(r.phone)) {
      const rows = await findContactsByPhoneCandidates(ctx, args.organizationId, candidate);
      if (rows.some((row) => [row.phone, row.whatsappNumber].some((x) => (x ?? "").replace(/\D+/g, "") === candidate))) {
        knownPhones.push(candidate);
      }
    }
    // Guarda barata (sem gateway): contato do número (qualquer grafia) já marcado.
    const markedCandidates: Doc<"contacts">[] = [];
    if (args.contactId) {
      const c = await ctx.db.get(args.contactId);
      if (c) markedCandidates.push(c);
    }
    for (const candidate of phoneLookupCandidates(r.phone)) {
      markedCandidates.push(...(await findContactsByPhoneCandidates(ctx, args.organizationId, candidate)));
    }
    let notOnWhatsappAt: number | undefined;
    let budgetContactId: Id<"contacts"> | undefined;
    for (const c of markedCandidates) {
      if (c.organizationId === args.organizationId && !budgetContactId && contactNumberWasChecked(c, r.phone, defaultCountry)) {
        budgetContactId = c._id;
      }
      if (
        c.organizationId === args.organizationId &&
        isMarkedNotOnWhatsapp(c) &&
        contactNumberWasChecked(c, r.phone, defaultCountry) &&
        c.whatsappCheck
      ) {
        notOnWhatsappAt = Math.max(notOnWhatsappAt ?? 0, c.whatsappCheck.checkedAt);
      }
    }
    return {
      provider,
      phoneToCheck: r.phone,
      knownPhones,
      organizationId: args.organizationId,
      ...(budgetContactId ? { budgetContactId } : {}),
      ...(notOnWhatsappAt !== undefined ? { notOnWhatsappAt } : {}),
      ...(provider === "bridge"
        ? {
            bridge: {
              ...(channel.bridgeBaseUrl ? { baseUrl: channel.bridgeBaseUrl } : {}),
              ...(channel.bridgeTokenEncrypted ? { tokenEncrypted: channel.bridgeTokenEncrypted } : {}),
              ...(channel.bridgeSessionState ? { sessionState: channel.bridgeSessionState } : {}),
            },
          }
        : {}),
    };
  }
}

type NumberCheck =
  | { status: "on_whatsapp"; canonicalPhone: string; phoneDisplay: string; changed: boolean; ambiguous?: boolean; lid?: string; checked?: CheckedWhatsappUser[] }
  | { status: "not_on_whatsapp"; phone: string; checked?: CheckedWhatsappUser[]; fromMarker?: boolean }
  | { status: "unverified"; reason: "meta" | "bridge_offline" | "gateway_error"; phone: string; detail?: string };

const checkedUsersValidator = v.array(
  v.object({ phone: v.string(), onWhatsapp: v.boolean(), jid: v.optional(v.string()) })
);

const numberCheckReturns = v.union(
  v.object({
    status: v.literal("on_whatsapp"),
    canonicalPhone: v.string(),
    phoneDisplay: v.string(),
    changed: v.boolean(),
    ambiguous: v.optional(v.boolean()),
    lid: v.optional(v.string()),
    // Diagnóstico: o que o gateway respondeu para cada grafia perguntada.
    checked: v.optional(checkedUsersValidator),
  }),
  v.object({
    status: v.literal("not_on_whatsapp"),
    phone: v.string(),
    checked: v.optional(checkedUsersValidator),
    // Respondido do marcador recente, sem consultar o gateway.
    fromMarker: v.optional(v.boolean()),
  }),
  v.object({
    status: v.literal("unverified"),
    reason: v.union(v.literal("meta"), v.literal("bridge_offline"), v.literal("gateway_error")),
    phone: v.string(),
    detail: v.optional(v.string()),
  })
);

/**
 * Pergunta ao gateway (POST /user/check) pelas duas grafias do número. Nunca
 * lança por problema do gateway: indisponível = `unverified` e quem chama
 * decide (o início segue sem confirmação; só o "não tem WhatsApp" barra).
 */
async function runBridgeNumberCheck(ctx: ActionCtx, context: StartContext): Promise<NumberCheck> {
  const phone = context.phoneToCheck;
  if (context.provider !== "bridge") return { status: "unverified", reason: "meta", phone };
  const bridge = context.bridge;
  if (!bridge?.baseUrl || !bridge.tokenEncrypted || bridge.sessionState !== "connected") {
    return { status: "unverified", reason: "bridge_offline", phone };
  }
  // Marcador recente do próprio número: responde sem gateway (mesma janela de 10 min).
  if (context.notOnWhatsappAt !== undefined && Date.now() - context.notOnWhatsappAt < LOOKUP_MIN_GAP_MS) {
    return { status: "not_on_whatsapp", phone, fromMarker: true };
  }
  // Número que JÁ tem contato: a consulta passa pelo orçamento POR CONTATO (10 min /
  // 3 por dia, o mesmo do self-heal e do retry). Sem vaga, responde do último
  // resultado (marcador) em vez de perguntar de novo. Número SEM contato fica fora do
  // orçamento (não há onde reservar): a ação exige membro autenticado com `inbox:reply`
  // e é uma consulta por clique/chamada.
  if (context.budgetContactId) {
    const reserved = await ctx.runMutation(internal.startConversation.internalReserveStartLookup, {
      organizationId: context.organizationId,
      contactId: context.budgetContactId,
    });
    if (!reserved) {
      if (context.notOnWhatsappAt !== undefined) return { status: "not_on_whatsapp", phone, fromMarker: true };
      return {
        status: "unverified",
        reason: "gateway_error",
        phone,
        detail: "Consultas ao WhatsApp deste contato no limite por enquanto — tente mais tarde",
      };
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const token = await decryptSecret(bridge.tokenEncrypted);
    // Núcleo compartilhado com o worker de campanha (lib/bridgeNumberCheck):
    // /user/check nas duas grafias + /user/lid quando só veio LID.
    const res = await checkBridgeNumber({
      baseUrl: bridge.baseUrl,
      token,
      phone,
      knownPhones: context.knownPhones,
      signal: controller.signal,
    });
    if (!res.ok) return { status: "unverified", reason: "gateway_error", phone, detail: res.error };
    if (!res.onWhatsapp) return { status: "not_on_whatsapp", phone, checked: res.checked };
    return {
      status: "on_whatsapp",
      canonicalPhone: res.canonicalPhone,
      phoneDisplay: formatPhoneForDisplay(res.canonicalPhone),
      changed: res.canonicalPhone !== phone,
      checked: res.checked,
      ...(res.ambiguous ? { ambiguous: true } : {}),
      ...(res.lid ? { lid: res.lid } : {}),
    };
  } catch (e) {
    return {
      status: "unverified",
      reason: "gateway_error",
      phone,
      detail: e instanceof Error ? e.message.slice(0, 200) : "Erro de rede",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function loadStartContext(
  ctx: ActionCtx,
  args: {
    organizationId: Id<"organizations">;
    channelConfigId: Id<"channelConfigs">;
    phone?: string;
    contactId?: Id<"contacts">;
  },
  actor?: StartActorArgs
): Promise<StartContext> {
  const base = {
    organizationId: args.organizationId,
    channelConfigId: args.channelConfigId,
    ...(args.phone !== undefined ? { phone: args.phone } : {}),
    ...(args.contactId ? { contactId: args.contactId } : {}),
  };
  if (actor) {
    return await ctx.runQuery(internal.startConversation.internalStartContextForMember, {
      ...base,
      actorMemberId: actor.actorMemberId,
      ...keyFields(actor),
    });
  }
  return await ctx.runQuery(internal.startConversation.internalStartContext, base);
}

/**
 * O número (digitado ou do contato) tem WhatsApp? No bridge pergunta ao
 * gateway e devolve o telefone CANÔNICO (para celular BR antigo, sem o 9).
 * Meta não tem como checar → `unverified/meta`.
 */
export const checkWhatsappNumber = action({
  args: {
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    phone: v.optional(v.string()),
    contactId: v.optional(v.id("contacts")),
  },
  returns: numberCheckReturns,
  handler: async (ctx, args): Promise<NumberCheck> => {
    const context = await loadStartContext(ctx, args);
    return await runBridgeNumberCheck(ctx, context);
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Prévia
// ─────────────────────────────────────────────────────────────────────────────

const previewReturns = v.object({
  phone: v.union(v.string(), v.null()),
  phoneDisplay: v.union(v.string(), v.null()),
  phoneValid: v.boolean(),
  phoneError: v.union(v.string(), v.null()),
  contact: v.union(
    v.null(),
    v.object({ id: v.id("contacts"), name: v.string(), phone: v.union(v.string(), v.null()) })
  ),
  lead: v.union(
    v.null(),
    v.object({
      id: v.id("leads"),
      title: v.string(),
      boardName: v.union(v.string(), v.null()),
      stageName: v.union(v.string(), v.null()),
      archived: v.boolean(),
    })
  ),
  conversation: v.union(
    v.null(),
    v.object({
      id: v.id("conversations"),
      archived: v.boolean(),
      channelConfigId: v.union(v.id("channelConfigs"), v.null()),
    })
  ),
  optedOut: v.boolean(),
  defaultBoard: v.union(
    v.null(),
    v.object({
      id: v.id("boards"),
      name: v.string(),
      stages: v.array(v.object({ id: v.id("stages"), name: v.string() })),
    })
  ),
  canCreateContact: v.boolean(),
  canCreateLead: v.boolean(),
});

/**
 * O que acontece se eu iniciar a conversa com este número/contato? Mostra no
 * modal "este número já é o contato X / já tem o lead Y / já tem conversa".
 * Lê exatamente o que a mutation vai ler (mesmos helpers).
 */
export const previewStartConversation = query({
  args: {
    organizationId: v.id("organizations"),
    phone: v.optional(v.string()),
    contactId: v.optional(v.id("contacts")),
    /** `phone` já veio do gateway (checkWhatsappNumber): não re-normalizar (re-poria o 9). */
    phoneIsCanonical: v.optional(v.boolean()),
    /**
     * Carteira por responsável: número escolhido no modal. Com o módulo ligado o lead é POR
     * número, então a prévia só acerta o lead com ele. Opcional (cliente antigo).
     */
    channelConfigId: v.optional(v.id("channelConfigs")),
  },
  returns: previewReturns,
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const perms = memberPermissions(member);
    const org = await ctx.db.get(args.organizationId);
    const defaultCountry = resolveDefaultCountry(org?.settings);
    const scope = await loadMemberScope(ctx, member, org);

    let contact: Doc<"contacts"> | null = null;
    let phone: string | null = null;
    let phoneError: string | null = null;
    // Carteira: o telefone é de um contato fora da carteira (a prévia o trata como telefone de ninguém).
    let hiddenPhoneContact = false;

    if (args.contactId) {
      let c = await ctx.db.get(args.contactId);
      // Carteira: contato fora da carteira = o mesmo "contato não encontrado" de um id inexistente.
      if (c && !scope.all && !(await canSeeContactDoc(ctx, scope, c))) c = null;
      // Prévia NÃO lança para contato inexistente/de outra org: ela roda num
      // useQuery alimentado por deep-link (`?nova=<id>`), e um throw ali
      // derrubaria a tela inteira. A mutation, essa sim, recusa.
      contact = c && c.organizationId === args.organizationId ? c : null;
      const raw = contact ? contactRawPhone(contact) ?? args.phone : undefined;
      if (!contact) {
        phoneError = "Contato não encontrado";
      } else if (raw) {
        const r = resolveStartPhone(raw, defaultCountry);
        if (r.ok) phone = r.phone;
        else phoneError = r.error;
      } else {
        phoneError = "Este contato não tem telefone — informe um número";
      }
    } else if (args.phoneIsCanonical && isCanonicalPhone(args.phone)) {
      phone = args.phone;
      contact = await findContactByPhone(ctx, args.organizationId, phone);
      // Carteira: contato do telefone fora da carteira = a resposta de um telefone que ninguém tem
      // (a prévia não vira oráculo "telefone -> nome"; a mutation cria o lead do restrito no número dele).
      if (contact && !scope.all && !(await canSeeContactDoc(ctx, scope, contact))) {
        contact = null;
        hiddenPhoneContact = true;
      }
    } else {
      const r = resolveStartPhone(args.phone, defaultCountry);
      if (r.ok) {
        phone = r.phone;
        contact = await findContactByPhone(ctx, args.organizationId, phone);
        if (contact && !scope.all && !(await canSeeContactDoc(ctx, scope, contact))) {
          contact = null;
          hiddenPhoneContact = true;
        }
      } else {
        phoneError = r.error;
      }
    }

    // Carteira por responsável: o lead que a mutation vai usar NESTE número, e nada de um lead que
    // o restrito não vê (título, funil, etapa e conversa de outro corretor nunca saem daqui).
    // Módulo desligado: a mesma leitura de sempre (o mais recente), sem leitura extra.
    const moduleOn = modulesOf(org).memberScope;
    let lead: Doc<"leads"> | null = null;
    if (contact) {
      const contactLeads = await contactLeadsInOrg(ctx, args.organizationId, contact._id);
      let previewChannel: PortfolioChannel | null = null;
      if (moduleOn && args.channelConfigId) {
        const ch = await ctx.db.get(args.channelConfigId);
        if (ch && ch.organizationId === args.organizationId) {
          previewChannel = { _id: ch._id, ownerMemberIds: ch.ownerMemberIds };
        }
      }
      if (previewChannel || scope.all) {
        lead = await peekLeadForChannel(ctx, contactLeads, previewChannel, moduleOn, "whatsapp");
      } else {
        // Restrito sem o número na prévia (cliente antigo): o primeiro lead que ele vê.
        for (const l of contactLeads) {
          if (await canSeeLeadDoc(ctx, scope, l)) {
            lead = l;
            break;
          }
        }
      }
      // Lead sem número que a mutation vai ADOTAR para o número do próprio membro conta como dele.
      const adoptable = !!lead && !!previewChannel && lead.channelConfigId === undefined && ownsChannel(scope, previewChannel._id);
      if (lead && !scope.all && !adoptable && !(await canSeeLeadDoc(ctx, scope, lead))) lead = null;
    }
    const foundConversation = lead ? await findWhatsappConversation(ctx, lead._id) : null;
    // Conversa que o restrito não vê some da prévia (rede de segurança: o core recusa com
    // START_HIDDEN_CONVERSATION_ERROR). Quem vê tudo: sem leitura extra.
    const conversation = foundConversation && (await canSeeConversationDoc(ctx, scope, foundConversation, lead))
      ? foundConversation
      : null;

    let leadInfo: {
      id: Id<"leads">;
      title: string;
      boardName: string | null;
      stageName: string | null;
      archived: boolean;
    } | null = null;
    if (lead) {
      const board = await ctx.db.get(lead.boardId);
      const stage = await ctx.db.get(lead.stageId);
      leadInfo = {
        id: lead._id,
        title: lead.title,
        boardName: board?.name ?? null,
        stageName: stage?.name ?? null,
        archived: lead.archivedAt !== undefined,
      };
    }

    let defaultBoard = null;
    if (!lead) {
      const boards = await activeBoards(ctx, args.organizationId);
      const board = boards.find((b) => b.isDefault) ?? boards[0];
      if (board) {
        const stages = await boardStages(ctx, board._id);
        defaultBoard = {
          id: board._id,
          name: board.name,
          stages: stages.map((s) => ({ id: s._id, name: s.name })),
        };
      }
    }

    return {
      phone,
      phoneDisplay: phone ? formatPhoneForDisplay(phone) : null,
      phoneValid: phone !== null,
      phoneError,
      contact: contact
        ? {
            id: contact._id,
            name: contactDisplayName(contact),
            phone: contactRawPhone(contact) ? formatPhoneForDisplay(contactRawPhone(contact)!) : null,
          }
        : null,
      lead: leadInfo,
      conversation: conversation
        ? {
            id: conversation._id,
            archived: conversation.archivedAt !== undefined,
            channelConfigId: conversation.channelConfigId ?? null,
          }
        : null,
      optedOut: phone && !hiddenPhoneContact ? await isOptedOut(ctx, args.organizationId, phone) : false,
      defaultBoard,
      canCreateContact: hasPermission(perms, "contacts", "edit"),
      canCreateLead: hasPermission(perms, "leads", "edit_own"),
    };
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Mutation
// ─────────────────────────────────────────────────────────────────────────────

async function findOrCreateTeamSource(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  now: number
): Promise<Id<"leadSources">> {
  const sources = await ctx.db
    .query("leadSources")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .collect();
  const existing = sources.find((s) => s.name === TEAM_SOURCE_NAME);
  if (existing) return existing._id;
  return await ctx.db.insert("leadSources", {
    organizationId,
    name: TEAM_SOURCE_NAME,
    type: "phone",
    isActive: true,
    createdAt: now,
  });
}

/** Board/estágio ESCOLHIDOS pelo usuário: inválido é erro, nunca fallback mudo. */
async function resolveTargetPipeline(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  boardId: Id<"boards"> | undefined,
  stageId: Id<"stages"> | undefined
): Promise<{ board: Doc<"boards">; stage: Doc<"stages"> }> {
  let board: Doc<"boards"> | null = null;
  if (boardId) {
    board = await ctx.db.get(boardId);
    if (!board || board.organizationId !== organizationId) throw new ConvexError("Funil não encontrado");
    if (board.archivedAt !== undefined || board.deletionStartedAt !== undefined) {
      throw new ConvexError(`O funil «${board.name}» está arquivado — escolha outro`);
    }
  } else if (stageId) {
    const stage = await ctx.db.get(stageId);
    if (!stage || stage.organizationId !== organizationId) throw new ConvexError("Estágio não encontrado");
    board = await ctx.db.get(stage.boardId);
    if (!board || board.archivedAt !== undefined || board.deletionStartedAt !== undefined) {
      throw new ConvexError("O funil deste estágio está arquivado — escolha outro");
    }
  } else {
    const boards = await activeBoards(ctx, organizationId);
    board = boards.find((b) => b.isDefault) ?? boards[0] ?? null;
    if (!board) throw new ConvexError("Nenhum funil ativo — crie um funil antes de iniciar conversas");
  }

  const stages = await boardStages(ctx, board._id);
  if (stageId) {
    const stage = stages.find((s) => s._id === stageId);
    if (!stage) throw new ConvexError(`O estágio escolhido não pertence ao funil «${board.name}»`);
    return { board, stage };
  }
  if (!stages[0]) throw new ConvexError(`O funil «${board.name}» não tem estágios`);
  return { board, stage: stages[0] };
}

const startArgs = {
  organizationId: v.id("organizations"),
  channelConfigId: v.id("channelConfigs"),
  phone: v.optional(v.string()),
  contactId: v.optional(v.id("contacts")),
  firstName: v.optional(v.string()),
  lastName: v.optional(v.string()),
  boardId: v.optional(v.id("boards")),
  stageId: v.optional(v.id("stages")),
  content: v.optional(v.string()),
  optOutAck: v.optional(v.boolean()),
};

const internalStartReturns = {
  conversationId: v.id("conversations"),
  leadId: v.id("leads"),
  contactId: v.id("contacts"),
  createdContact: v.boolean(),
  createdLead: v.boolean(),
  createdConversation: v.boolean(),
  unarchived: v.boolean(),
  channelSwitched: v.boolean(),
  messageId: v.optional(v.id("messages")),
  canonicalPhone: v.string(),
  phoneChanged: v.boolean(),
};

type InternalStartResult = {
  conversationId: Id<"conversations">;
  leadId: Id<"leads">;
  contactId: Id<"contacts">;
  createdContact: boolean;
  createdLead: boolean;
  createdConversation: boolean;
  unarchived: boolean;
  channelSwitched: boolean;
  messageId?: Id<"messages">;
  canonicalPhone: string;
  phoneChanged: boolean;
};

/**
 * A escrita (contato → lead → conversa → 1ª mensagem). Chamada pela action
 * `startConversation` depois da checagem no gateway; a identidade do usuário
 * propaga pelo `ctx.runMutation`, então o RBAC continua valendo aqui.
 *
 * `phoneIsCanonical: true` = `phone` é o número que o WHATSAPP confirmou (JID):
 * só valida dígitos e NÃO re-normaliza (re-normalizar re-poria o 9 — o bug).
 * Nesse caso o contato escolhido/encontrado cujo número gravado diverge é
 * corrigido para o canônico (o gravado era inalcançável).
 */
export const internalStartConversation = internalMutation({
  args: { ...startArgs, phoneIsCanonical: v.optional(v.boolean()) },
  returns: v.object(internalStartReturns),
  handler: async (ctx, args): Promise<InternalStartResult> => {
    const actor = await resolveStartActor(ctx, args.organizationId);
    return await startConversationCore(ctx, args, actor);
  },
});

/**
 * Variante da REST/MCP: o ator é o membro da API key (`actorMemberId`). Mesma
 * escrita, mesmas regras — inclusive `contacts:edit` para criar contato e
 * `leads:edit_own` para criar lead (o lead nasce com esse membro de dono).
 */
export const internalStartConversationForMember = internalMutation({
  args: { ...startArgs, phoneIsCanonical: v.optional(v.boolean()), ...actorArgs },
  returns: v.object(internalStartReturns),
  handler: async (ctx, args): Promise<InternalStartResult> => {
    const { actorMemberId, keyPermissions, apiKeyActsAs, apiKeyId, ...rest } = args;
    const actor = await resolveStartActor(ctx, args.organizationId, { actorMemberId, keyPermissions, apiKeyActsAs, apiKeyId });
    return await startConversationCore(ctx, rest, actor);
  },
});

type StartWriteArgs = {
  organizationId: Id<"organizations">;
  channelConfigId: Id<"channelConfigs">;
  phone?: string;
  contactId?: Id<"contacts">;
  firstName?: string;
  lastName?: string;
  boardId?: Id<"boards">;
  stageId?: Id<"stages">;
  content?: string;
  optOutAck?: boolean;
  phoneIsCanonical?: boolean;
};

async function startConversationCore(
  ctx: MutationCtx,
  args: StartWriteArgs,
  actor: StartActor
): Promise<InternalStartResult> {
  {
    const member = actor.member;
    const actorType = member.type === "ai" ? "ai" : "human";
    const now = Date.now();
    // Modo leitura (B7): não abre conversa nova nem reabre uma para enviar.
    await assertOutboundAllowed(ctx, args.organizationId, now);

    // 1. Canal (Carteira por responsável: o restrito só inicia pelo número de que é responsável)
    const channel = await ctx.db.get(args.channelConfigId);
    const scope = channel && channel.organizationId === args.organizationId
      ? await assertCanStartFrom(ctx, member, channel._id)
      : null;
    if (channel && channel.organizationId === args.organizationId && channel.channel !== "whatsapp") {
      throw new ConvexError(META_NO_START_ERROR);
    }
    if (!channel || channel.organizationId !== args.organizationId || channel.channel !== "whatsapp" || !scope) {
      throw new ConvexError(CHANNEL_NOT_FOUND_ERROR);
    }
    if (channel.status !== "active") {
      throw new ConvexError(`O número «${channel.displayName}» não está ativo — escolha outro ou reconecte em Configurações → Canais`);
    }
    const provider = configProvider(channel);

    // 2. Mensagem: validada ANTES de escrever qualquer coisa (servidor não
    //    confia na UI — Meta não aceita texto livre fora da janela de 24 h).
    const content = (args.content ?? "").trim();
    if (content && !canSendFreeTextOnStart(provider)) throw new ConvexError(META_FREE_TEXT_ERROR);
    if (content.length > MAX_CONTENT_CHARS) {
      throw new ConvexError(`Mensagem longa demais (máx. ${MAX_CONTENT_CHARS} caracteres)`);
    }

    // 3. Telefone + contato
    const canonical = args.phoneIsCanonical === true;
    if (canonical && !isCanonicalPhone(args.phone)) throw new ConvexError("Telefone inválido — confira os dígitos");
    const defaultCountry = await orgDefaultCountry(ctx, args.organizationId);
    let contact: Doc<"contacts"> | null = null;
    let switchedFromContactId: Id<"contacts"> | undefined;
    let phone: string;
    if (args.contactId) {
      const c = await ctx.db.get(args.contactId);
      if (!c || c.organizationId !== args.organizationId) throw new ConvexError("Contato não encontrado");
      contact = c;
      if (canonical) {
        phone = args.phone!;
        // O WhatsApp confirmou outra grafia e JÁ existe um contato com ela
        // (caso real de 02/10: o bug criou 5581981392929 e o ingest criou
        // 558181392929). Usar o contato canônico evita dois contatos com o
        // mesmo telefone; o escolhido fica como está, para a equipe excluir.
        const canonicalOwner = await ctx.db
          .query("contacts")
          .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", args.organizationId).eq("phone", phone))
          .first();
        if (canonicalOwner && canonicalOwner._id !== c._id) {
          switchedFromContactId = c._id;
          contact = canonicalOwner;
        }
      } else {
        const raw = contactRawPhone(c) ?? args.phone;
        if (!raw) throw new ConvexError("Este contato não tem telefone — informe um número");
        const r = resolveStartPhone(raw, defaultCountry);
        if (!r.ok) throw new ConvexError(r.error);
        phone = r.phone;
      }
    } else if (canonical) {
      phone = args.phone!;
      contact = await findContactByPhone(ctx, args.organizationId, phone);
    } else {
      const r = resolveStartPhone(args.phone, defaultCountry);
      if (!r.ok) throw new ConvexError(r.error);
      phone = r.phone;
      contact = await findContactByPhone(ctx, args.organizationId, phone);
    }

    // 3b. Contatos fora do CRM neste número: recusa sem aceite, antes de criar contato/lead/conversa.
    await assertPairNotIgnored(ctx, channel, phone);

    // 4. Supressão: avisar, não travar — mas o aceite é explícito e auditado.
    const optedOut = await isOptedOut(ctx, args.organizationId, phone);
    if (optedOut && args.optOutAck !== true) {
      throw new ConvexError(
        `${OPT_OUT_ERROR_PREFIX} Este número pediu para não receber mensagens. Confirme que quer continuar mesmo assim.`
      );
    }
    // O aceite é SEMPRE de uma pessoa (mesma regra do `notOnWhatsappAck`): agente (membro `ai` ou chave
    // `actsAs: "agent"`) não aceita.
    // Prefixo `HUMAN_ONLY:`: a REST responde 403 `human_ack_required`, como no `/conversations/send`.
    if (optedOut && actor.agent) throw new ConvexError(`${HUMAN_ONLY_PREFIX} ${HUMAN_ACK_REQUIRED_ERROR}`);

    // 5. Contato (cria só com permissão de contatos, como `createContact`)
    let createdContact = false;
    let previousPhone: string | undefined;
    if (!contact) {
      if (!actor.can("contacts", "edit")) {
        throw new ConvexError("Permissão insuficiente para criar contatos");
      }
      const contactId = await findOrCreateContactByPhone(ctx, {
        organizationId: args.organizationId,
        phone,
        firstName: cleanNamePart(args.firstName),
        lastName: cleanNamePart(args.lastName),
      });
      contact = (await ctx.db.get(contactId))!;
      createdContact = true;
      await ctx.db.insert("auditLogs", {
        organizationId: args.organizationId,
        entityType: "contact",
        entityId: contactId,
        action: "create",
        actorId: member._id,
        actorType,
        metadata: { phone, via: "start_conversation" },
        description: buildAuditDescription({ action: "create", entityType: "contact", metadata: {} }),
        severity: "low",
        createdAt: now,
      });
    } else {
      // Contato escolhido sem telefone (ou com telefone formatado à mão): grava
      // o número normalizado no campo que o dispatch lê, sem mexer no resto.
      const patch: Partial<Doc<"contacts">> = {};
      if (canonical) {
        // O WhatsApp confirmou OUTRA grafia: o número gravado era inalcançável.
        // Regra única em `lib/whatsappCheck.canonicalContactPatch` (também usada
        // pelo self-heal do dispatch): `whatsappNumber` é o que o dispatch lê;
        // `phone` só troca quando é o MESMO número noutra grafia.
        const { patch: canonicalPatch, previousPhone: prev } = canonicalContactPatch(contact, phone);
        Object.assign(patch, canonicalPatch);
        previousPhone = prev;
      } else {
        if (!contact.phone) patch.phone = phone;
        if (!contact.whatsappNumber) patch.whatsappNumber = phone;
      }
      // Agente não dá número a um contato que uma pessoa atende, nem o número de um cliente atendido. Completar com o
      // MESMO número que o contato já tem (ou a grafia que o WhatsApp confirmou) não é troca.
      if (actor.agent) {
        await assertAgentMayChangeContactNumber(ctx, {
          contact,
          next: patch,
          member,
          apiKeyActsAs: actor.apiKeyActsAs,
          respellingAllowed: true,
        });
      }
      if (Object.keys(patch).length > 0) {
        await ctx.db.patch(contact._id, { ...patch, searchText: buildSearchText({ ...contact, ...patch }), updatedAt: now });
        contact = (await ctx.db.get(contact._id))!;
      }
    }

    // O WhatsApp confirmou o número (JID): marca "verificado" para os envios
    // seguintes não precisarem perguntar de novo (lib/whatsappCheck).
    if (canonical) await setWhatsappCheck(ctx, contact._id, "verified", now);

    // 6. Lead: reaproveita o atendido por uma pessoa, senão o mais recente; sem lead, cria no funil escolhido.
    //    Carteira por responsável (módulo ligado + sinal de carteira): o lead é o DESTE número
    //    (lib/leadChannel.ts) — o membro que fala com um cliente de outro corretor ganha o próprio
    //    lead e a própria conversa, sem ler nem mexer no lead do outro.
    const portfolioChannel: PortfolioChannel = { _id: channel._id, ownerMemberIds: channel.ownerMemberIds };
    const contactLeads = await contactLeadsInOrg(ctx, args.organizationId, contact._id);
    const resolvedLead = await resolveLeadForChannel(ctx, {
      organizationId: args.organizationId,
      contactLeads,
      channel: portfolioChannel,
      inboundChannel: "whatsapp",
    });
    let lead: Doc<"leads"> | null = resolvedLead.leadId
      ? resolvedLead.isolate
        ? await ctx.db.get(resolvedLead.leadId) // pode ter acabado de ser carimbado (adoção)
        : contactLeads.find((l) => l._id === resolvedLead.leadId) ?? null
      : null;
    let createdLead = false;
    if (!lead) {
      if (!actor.can("leads", "edit_own")) {
        throw new ConvexError("Permissão insuficiente para criar leads");
      }
      const { board, stage } = await resolveTargetPipeline(ctx, args.organizationId, args.boardId, args.stageId);
      const org = await ctx.db.get(args.organizationId);
      const title = contactDisplayName(contact) || formatPhoneForDisplay(phone);
      const sourceId = await findOrCreateTeamSource(ctx, args.organizationId, now);
      // Dono = quem iniciou, NUNCA o atendente IA — mesmo com
      // `aiConfig.autoAssign` ligado. Quem abre a conversa de propósito é dono
      // dela; entregar o lead à IA faria o atendente responder por cima de uma
      // abordagem que a pessoa acabou de começar.
      const channelFields = leadChannelInsertFields(resolvedLead, portfolioChannel);
      const currency = org?.settings.currency || "USD";
      const initial = await initialAssignmentFields(ctx, { organizationId: args.organizationId, assignedTo: member._id, stage, now });
      const leadId = await ctx.db.insert("leads", {
        organizationId: args.organizationId,
        title,
        contactId: contact._id,
        boardId: board._id,
        stageId: stage._id,
        assignedTo: member._id,
        ...initial,
        ...channelFields,
        value: 0,
        currency,
        priority: "medium",
        temperature: "cold",
        sourceId,
        tags: [],
        customFields: {},
        conversationStatus: "new",
        ...leadCreationStagePatch(stage, now),
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await bumpLeadCreated(ctx, { organizationId: args.organizationId, sourceId, at: now });
      await recordInitialAssignment(ctx, {
        organizationId: args.organizationId, leadId, lead: { assignedTo: member._id, ...channelFields, value: 0, currency },
        initial, actorMemberId: member._id, via: "start", stage, now,
      });
      lead = (await ctx.db.get(leadId))!;
      createdLead = true;
      await ctx.db.insert("auditLogs", {
        organizationId: args.organizationId,
        entityType: "lead",
        entityId: leadId,
        action: "create",
        actorId: member._id,
        actorType,
        metadata: { title, contactId: contact._id, source: "start_conversation" },
        description: buildAuditDescription({ action: "create", entityType: "lead", metadata: { title, contactId: contact._id } }),
        severity: "medium",
        createdAt: now,
      });
      await ctx.db.insert("activities", {
        organizationId: args.organizationId,
        leadId,
        type: "created",
        actorId: member._id,
        actorType,
        content: `Lead "${title}" criado ao iniciar conversa no WhatsApp`,
        metadata: { contactId: contact._id, via: "start_conversation" },
        createdAt: now,
      });
      await scheduleWebhookEvent(ctx, {
        organizationId: args.organizationId,
        event: "lead.created",
        payload: { leadId, title, contactId: contact._id, boardId: board._id, stageId: stage._id },
      });
    }

    // 7. Conversa
    const existing = await findWhatsappConversation(ctx, lead._id);
    // Carteira por responsável: com o lead por número a conversa resolvida já é a do número dele.
    // Rede de segurança: se ainda assim for uma conversa que o restrito NÃO vê (reabrir trocaria o
    // número dela para o dele), recusa; a transação desfaz o que veio antes.
    if (existing && !(await canSeeConversationDoc(ctx, scope, existing, lead))) {
      throw new ConvexError(START_HIDDEN_CONVERSATION_ERROR);
    }
    const conversationId = await getOrCreateConversation(ctx, {
      organizationId: args.organizationId,
      leadId: lead._id,
      channel: "whatsapp",
      channelConfigId: args.channelConfigId,
    });
    const createdConversation = existing === null;
    let conversation = (await ctx.db.get(conversationId))!;
    const convPatch: Partial<Doc<"conversations">> = {};
    // Igual às campanhas: a conversa passa a sair pelo número escolhido.
    const channelSwitched = !createdConversation && conversation.channelConfigId !== args.channelConfigId;
    Object.assign(convPatch, await channelConfigPatchFor(ctx, conversation, args.channelConfigId));
    const unarchived = conversation.archivedAt !== undefined;
    if (unarchived) convPatch.archivedAt = undefined;
    // Com 1ª mensagem quem decide é o 7b (a transação desfaz esta escrita).
    if (actor.agent && !content && !createdConversation && (channelSwitched || unarchived)) {
      await assertAgentMayReopen(ctx, { conversation, member, apiKeyActsAs: actor.apiKeyActsAs });
    }
    if (actor.agent && !content && createdConversation) {
      await assertAgentMayOpenConversation(ctx, { conversation, member, apiKeyActsAs: actor.apiKeyActsAs });
    }
    if (Object.keys(convPatch).length > 0) {
      await ctx.db.patch(conversationId, { ...convPatch, updatedAt: now });
      conversation = (await ctx.db.get(conversationId))!;
    }

    // 7b. Agente com 1ª mensagem: numa conversa que JÁ existia valem as guardas do envio REST (conversa assumida por
    // humano, Atendente nativo, "não é cliente"); nova ou não, a mensagem conta no teto do agente. Recusa = a
    // transação desfaz o que veio antes.
    if (content && actor.agent) {
      const keyActs = { apiKeyActsAs: actor.apiKeyActsAs };
      if (!createdConversation) {
        await assertRestSendAllowed(ctx, { conversation, member, isInternal: false, optOutAck: args.optOutAck, now, ...keyActs });
      } else {
        // Conversa nova: guarda de contato ("não é cliente"), pessoa atendendo o lead e repasse pendente; a transação desfaz contato/lead/conversa.
        await assertAgentContactGuard(ctx, { conversation, member, ...keyActs });
      }
      await takeAgentSendSlot(ctx, { conversation, member, isInternal: false, now, ...keyActs });
    }

    // 8. Registro: activity no lead + audit da conversa (high com aceite de opt-out)
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId: lead._id,
      type: "note",
      actorId: member._id,
      actorType,
      content: createdConversation
        ? `Conversa iniciada pela equipe via WhatsApp (${channel.displayName})`
        : `Conversa reaberta pela equipe via WhatsApp (${channel.displayName})`,
      metadata: { conversationId, channelConfigId: args.channelConfigId, via: "start_conversation" },
      createdAt: now,
    });
    const auditMetadata = {
      leadId: lead._id,
      contactId: contact._id,
      channelConfigId: args.channelConfigId,
      provider,
      createdContact,
      createdLead,
      createdConversation,
      channelSwitched,
      unarchived,
      ...(optedOut ? { optOutAcknowledged: true } : {}),
      ...(actor.apiKeyId ? { apiKeyId: actor.apiKeyId } : {}),
      ...(previousPhone ? { previousPhone, phone } : {}),
      ...(switchedFromContactId ? { switchedFromContactId } : {}),
    };
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "conversation",
      entityId: conversationId,
      action: createdConversation ? "create" : "update",
      actorId: member._id,
      actorType,
      metadata: auditMetadata,
      description: optedOut
        ? `Iniciou conversa no WhatsApp com número em opt-out (aceite explícito)`
        : createdConversation
          ? `Iniciou conversa no WhatsApp (${channel.displayName})`
          : `Reabriu conversa no WhatsApp (${channel.displayName})`,
      severity: optedOut ? "high" : "low",
      createdAt: now,
    });

    // 9. Primeira mensagem (só bridge) — mesmo caminho de saída do sendMessage.
    let messageId: Id<"messages"> | undefined;
    if (content) {
      // leadContact: via-applyOutbound (human, ou ai se agente)
      messageId = await ctx.db.insert("messages", withMessageSearch({
        organizationId: args.organizationId,
        conversationId,
        leadId: lead._id,
        direction: "outbound",
        senderId: member._id,
        senderType: actorType,
        content,
        contentType: "text",
        isInternal: false,
        createdAt: now,
      }));
      await applyOutboundMessageSideEffects(ctx, {
        conversation,
        member,
        messageId,
        now,
        activityContent: `Message sent via ${conversation.channel}`,
        // Agente (membro IA ou chave `actsAs:"agent"`) = IA; pessoa = humano (`lib/agentActor`).
        contact: actor.agent ? "ai" : "human",
      });
      // "Só classificar": primeira mensagem ao REABRIR uma conversa em que o cliente já falou é fala
      // da equipe (conversa nova não tem `lastInboundAt`: a porta recusa).
      if (actorType === "human") await maybeScheduleClassifyOnTeamMessage(ctx, { conversation, messageId });
    }

    return {
      conversationId,
      leadId: lead._id,
      contactId: contact._id,
      createdContact,
      createdLead,
      createdConversation,
      unarchived,
      channelSwitched,
      ...(messageId ? { messageId } : {}),
      canonicalPhone: phone,
      phoneChanged: previousPhone !== undefined,
    };
  }
}

/**
 * Inicia (ou reabre) a conversa. No bridge, checa o número no WhatsApp ANTES de
 * qualquer escrita: "não tem WhatsApp" em todas as grafias → erro sem gravar
 * nada; no WhatsApp → grava o número canônico (JID); checagem indisponível →
 * segue com o número normalizado e devolve `verified: false`.
 */
const startResultValidator = v.object({
  ...internalStartReturns,
  verified: v.boolean(),
  verifyReason: v.optional(v.union(v.literal("meta"), v.literal("bridge_offline"), v.literal("gateway_error"))),
});

export const startConversation = action({
  args: startArgs,
  returns: startResultValidator,
  handler: async (ctx, args): Promise<StartResult> => {
    return await runStartConversation(ctx, args);
  },
});

/**
 * Variante da REST (`POST /api/v1/conversations/start`) e do MCP
 * (`crm_start_conversation`): o MESMO caminho da action da UI — checagem no
 * gateway (`/user/check` + `/user/lid`), telefone canônico e a escrita —, com
 * o ator vindo da API key.
 */
export const internalStartConversationAsMember = internalAction({
  args: { ...startArgs, ...actorArgs },
  returns: startResultValidator,
  handler: async (ctx, args): Promise<StartResult> => {
    const { actorMemberId, keyPermissions, apiKeyActsAs, apiKeyId, ...rest } = args;
    return await runStartConversation(ctx, rest, { actorMemberId, keyPermissions, apiKeyActsAs, apiKeyId });
  },
});

/** Reserva UMA consulta no orçamento do contato (lib/whatsappCheck `reserveWhatsappLookup`). */
export const internalReserveStartLookup = internalMutation({
  args: { organizationId: v.id("organizations"), contactId: v.id("contacts") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact || contact.organizationId !== args.organizationId) return true;
    return (await reserveWhatsappLookup(ctx, contact._id, Date.now(), { startFlow: true })).ok;
  },
});

/**
 * Grava `contacts.whatsappCheck = not_on_whatsapp` no contato escolhido (ou nos
 * contatos que já têm o número, em qualquer grafia). Nunca cria contato.
 */
export const internalMarkNumberNotOnWhatsapp = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    contactId: v.optional(v.id("contacts")),
    phone: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const ids = new Set<Id<"contacts">>();
    if (args.contactId) {
      const c = await ctx.db.get(args.contactId);
      if (c && c.organizationId === args.organizationId) ids.add(c._id);
    } else {
      for (const candidate of phoneLookupCandidates(args.phone)) {
        for (const row of await findContactsByPhoneCandidates(ctx, args.organizationId, candidate)) ids.add(row._id);
      }
    }
    // Só marca o contato cujo número ATUAL é o que foi perguntado ao gateway
    // (o operador pode ter digitado outro número; o contato escolhido fica como está).
    const defaultCountry = await orgDefaultCountry(ctx, args.organizationId);
    for (const id of ids) {
      const c = await ctx.db.get(id);
      if (c && contactNumberWasChecked(c, args.phone, defaultCountry)) {
        await setWhatsappCheck(ctx, id, "not_on_whatsapp", now);
      }
    }
    return null;
  },
});

type StartResult = InternalStartResult & { verified: boolean; verifyReason?: "meta" | "bridge_offline" | "gateway_error" };

async function runStartConversation(
  ctx: ActionCtx,
  args: Omit<StartWriteArgs, "phoneIsCanonical">,
  actor?: StartActorArgs
): Promise<StartResult> {
  const context = await loadStartContext(ctx, args, actor);
  const check = await runBridgeNumberCheck(ctx, context);
  if (check.status === "not_on_whatsapp") {
    // Os dois formatos foram recusados pelo gateway: marca o contato (se já
    // existir) para os envios automáticos não insistirem nesse número. Resposta
    // vinda do próprio marcador não o renova (senão a janela nunca fecharia).
    if (!check.fromMarker) await ctx.runMutation(internal.startConversation.internalMarkNumberNotOnWhatsapp, {
      organizationId: args.organizationId,
      ...(args.contactId ? { contactId: args.contactId } : {}),
      phone: check.phone,
    });
    throw new ConvexError(NOT_ON_WHATSAPP_ERROR);
  }
  const writeArgs = {
    ...args,
    // Verificado: o número do WhatsApp manda. Sem verificação: o caminho de
    // sempre (normaliza o digitado / usa o do contato), sem tocar no contato.
    ...(check.status === "on_whatsapp" ? { phone: check.canonicalPhone, phoneIsCanonical: true } : {}),
  };
  const result: InternalStartResult = actor
    ? await ctx.runMutation(internal.startConversation.internalStartConversationForMember, {
        ...writeArgs,
        actorMemberId: actor.actorMemberId,
        ...keyFields(actor),
      })
    : await ctx.runMutation(internal.startConversation.internalStartConversation, writeArgs);
  return {
    ...result,
    verified: check.status === "on_whatsapp",
    ...(check.status === "unverified" ? { verifyReason: check.reason } : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Ops: sonda crua do gateway para um telefone (diagnóstico de grafia/LID)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Devolve as respostas CRUAS do wuzapi para um telefone: `POST /user/check`
 * (uma chamada por grafia e uma com as duas), `POST /user/info` e
 * `GET /user/lid/{phone}`. Só ops (`npx convex run --prod …`), nunca UI —
 * serve para medir o que o gateway sabe de um número antes de mexer na regra
 * de canonicalização. Não escreve nada.
 */
export const internalProbeGatewayNumber = internalAction({
  args: { channelConfigId: v.id("channelConfigs"), phone: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const ch = await ctx.runQuery(internal.startConversation.internalProbeChannel, { channelConfigId: args.channelConfigId });
    if (!ch) return { error: "canal sem bridge" };
    const token = await decryptSecret(ch.tokenEncrypted);
    const base = ch.baseUrl.replace(/\/+$/, "");
    const headers = { "Content-Type": "application/json", token };
    const call = async (method: string, path: string, body?: unknown) => {
      try {
        const res = await fetch(`${base}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
        const text = await res.text();
        let json: unknown = text;
        try { json = JSON.parse(text); } catch { /* texto cru */ }
        return { status: res.status, body: json };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    };
    const variants = phoneSpellingVariants(args.phone);
    const out: Record<string, unknown> = { variants };
    for (const p of variants) out[`check:${p}`] = await call("POST", "/user/check", { Phone: [p] });
    out["check:both"] = await call("POST", "/user/check", { Phone: variants });
    for (const p of variants) out[`info:${p}`] = await call("POST", "/user/info", { Phone: [p] });
    for (const p of variants) out[`lid:${p}`] = await call("GET", `/user/lid/${p}`);
    return out;
  },
});

export const internalProbeChannel = internalQuery({
  args: { channelConfigId: v.id("channelConfigs") },
  returns: v.union(v.null(), v.object({ baseUrl: v.string(), tokenEncrypted: v.string() })),
  handler: async (ctx, args) => {
    const c = await ctx.db.get(args.channelConfigId);
    if (!c?.bridgeBaseUrl || !c.bridgeTokenEncrypted) return null;
    return { baseUrl: c.bridgeBaseUrl, tokenEncrypted: c.bridgeTokenEncrypted };
  },
});
