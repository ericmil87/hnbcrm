import { v } from "convex/values";
import { ConvexError } from "convex/values";
import { query, mutation, internalQuery, internalMutation } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requirePermission, getActiveMembership, isMembershipRevoked, requireAccountWithEmail } from "./lib/auth";
import { assertPlanWritable } from "./lib/readOnly";
import { buildAuditDescription } from "./lib/auditDescription";
import { batchGet } from "./lib/batchGet";
import { permissionsValidator } from "./schema";
import { isAgentActor } from "./lib/agentActor";
import { modulesOf } from "./lib/orgModules";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { DEFAULT_ORG_TIMEZONE } from "./lib/restParams";
import { DEFAULT_COUNTRY_CODE } from "./lib/phone";
import { hasPermission, completeLegacyPermissions, type Permissions } from "./lib/permissions";
import {
  effectiveKeyPermissions,
  intersectPermissions,
  isReadOnlyPermissions,
  isSubsetOf,
  withoutDisabledModules,
  memberPermissions,
  presetPermissions,
} from "./lib/apiKeyModel";

/**
 * Projeção da chave para a tela (P2-1): nunca `keyHash` nem o estado do limite por minuto
 * (`rateWindowStart`/`rateWindowCount`). `readOnly` = permissões efetivas sem nenhum nível de escrita.
 */
const apiKeyViewValidator = v.object({
  _id: v.id("apiKeys"),
  _creationTime: v.number(),
  organizationId: v.id("organizations"),
  teamMemberId: v.id("teamMembers"),
  name: v.string(),
  isActive: v.boolean(),
  lastUsed: v.optional(v.number()),
  expiresAt: v.optional(v.number()),
  createdAt: v.number(),
  permissions: v.optional(permissionsValidator),
  actsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
  createdBy: v.optional(v.id("teamMembers")),
  readOnly: v.boolean(),
});

function apiKeyView(key: Doc<"apiKeys">, member: Doc<"teamMembers"> | null | undefined, modules: { catalog: boolean }) {
  return {
    _id: key._id,
    _creationTime: key._creationTime,
    organizationId: key.organizationId,
    teamMemberId: key.teamMemberId,
    name: key.name,
    isActive: key.isActive,
    ...(key.lastUsed !== undefined ? { lastUsed: key.lastUsed } : {}),
    ...(key.expiresAt !== undefined ? { expiresAt: key.expiresAt } : {}),
    createdAt: key.createdAt,
    ...(key.permissions ? { permissions: key.permissions } : {}),
    ...(key.actsAs ? { actsAs: key.actsAs } : {}),
    ...(key.createdBy ? { createdBy: key.createdBy } : {}),
    readOnly: isReadOnlyPermissions(withoutDisabledModules(effectiveKeyPermissions(member, key.permissions), modules)),
  };
}

// Get API keys for organization (requires apiKeys:view)
export const getApiKeys = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(apiKeyViewValidator),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "apiKeys", "view");

    const apiKeys = await ctx.db
      .query("apiKeys")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    const memberMap = await batchGet(ctx.db, apiKeys.map((k) => k.teamMemberId));
    const modules = modulesOf(await ctx.db.get(args.organizationId));
    return apiKeys.map((key) => apiKeyView(key, memberMap.get(key.teamMemberId), modules));
  },
});

// List API keys with team member names (requires apiKeys:view)
export const listApiKeysWithMembers = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      ...apiKeyViewValidator.fields,
      teamMemberName: v.union(v.string(), v.null()),
      teamMemberType: v.union(v.literal("human"), v.literal("ai"), v.null()),
      createdByName: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "apiKeys", "view");

    const apiKeys = await ctx.db
      .query("apiKeys")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const memberMap = await batchGet(ctx.db, [
      ...apiKeys.map((k) => k.teamMemberId),
      ...apiKeys.flatMap((k) => (k.createdBy ? [k.createdBy] : [])),
    ]);

    const modules = modulesOf(await ctx.db.get(args.organizationId));
    return apiKeys.map((key) => {
      const member = memberMap.get(key.teamMemberId);
      const creator = key.createdBy ? memberMap.get(key.createdBy) : undefined;
      return {
        ...apiKeyView(key, member, modules),
        teamMemberName: member?.name ?? null,
        createdByName: creator?.name ?? null,
        teamMemberType: member ? (member.type === "ai" ? ("ai" as const) : ("human" as const)) : null,
      };
    });
  },
});

// Revoke API key (requires apiKeys:manage)
export const revokeApiKey = mutation({
  args: {
    apiKeyId: v.id("apiKeys"),
    organizationId: v.id("organizations"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const apiKey = await ctx.db.get(args.apiKeyId);
    if (!apiKey) throw new Error("Chave de API não encontrada");
    if (apiKey.organizationId !== args.organizationId) throw new Error("Chave de API não pertence a esta organização");

    const userMember = await requirePermission(ctx, args.organizationId, "apiKeys", "manage");

    const now = Date.now();

    await ctx.db.patch(args.apiKeyId, {
      isActive: false,
    });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "apiKey",
      entityId: args.apiKeyId,
      action: "delete",
      actorId: userMember._id,
      actorType: "human",
      metadata: { name: apiKey.name },
      description: buildAuditDescription({ action: "delete", entityType: "apiKey", metadata: { name: apiKey.name } }),
      severity: "high",
      createdAt: now,
    });

    return null;
  },
});

// Get API keys for a specific team member (requires apiKeys:view)
export const getApiKeysForMember = query({
  args: {
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
  },
  returns: v.array(apiKeyViewValidator),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "apiKeys", "view");

    const member = await ctx.db.get(args.teamMemberId);
    if (!member || member.organizationId !== args.organizationId) return [];
    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_team_member", (q) => q.eq("teamMemberId", args.teamMemberId))
      .collect();
    const modules = modulesOf(await ctx.db.get(args.organizationId));
    return keys.filter((k) => k.organizationId === args.organizationId).map((k) => apiKeyView(k, member, modules));
  },
});

// Internal: Get API key by hash (checks isActive + expiresAt)
export const getByKeyHash = internalQuery({
  args: { keyHash: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const apiKey = await ctx.db
      .query("apiKeys")
      .withIndex("by_key_hash_and_active", (q) => q.eq("keyHash", args.keyHash).eq("isActive", true))
      .first();

    if (!apiKey) return null;

    // Check expiration
    if (apiKey.expiresAt && apiKey.expiresAt < Date.now()) {
      return null;
    }

    // A chave vale só enquanto o membro dono dela for da MESMA org e não
    // tiver sido removido — remover alguém tem de cortar a API também.
    const teamMember = await ctx.db.get(apiKey.teamMemberId);
    if (
      !teamMember ||
      teamMember.organizationId !== apiKey.organizationId ||
      isMembershipRevoked(teamMember)
    ) {
      return null;
    }
    // Criada por OUTRO membro que depois foi removido: a chave cai junto (mesma resposta de chave inválida).
    // Chave antiga sem `createdBy` segue como antes.
    if (apiKey.createdBy && apiKey.createdBy !== apiKey.teamMemberId) {
      const creator = await ctx.db.get(apiKey.createdBy);
      if (!creator || creator.organizationId !== apiKey.organizationId || isMembershipRevoked(creator)) return null;
    }
    return {
      ...apiKey,
      teamMember,
      // Para o router zerar as categorias de módulo desligado.
      modules: { catalog: modulesOf(await ctx.db.get(apiKey.organizationId)).catalog },
    };
  },
});

// Basic per-key rate limiting (fixed 1-minute window). Piggybacks on the
// lastUsed write that every authenticated API request already performs.
export const RATE_LIMIT_MESSAGE = "Rate limit exceeded — try again in a minute";
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_PER_WINDOW = 300;

// Internal: Update last used + enforce the per-key rate limit
export const updateLastUsed = internalMutation({
  args: { apiKeyId: v.id("apiKeys") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const apiKey = await ctx.db.get(args.apiKeyId);
    if (!apiKey) return null;

    const now = Date.now();
    let windowStart = apiKey.rateWindowStart ?? now;
    let count = (apiKey.rateWindowCount ?? 0) + 1;
    if (now - windowStart >= RATE_WINDOW_MS) {
      windowStart = now;
      count = 1;
    }
    if (count > RATE_LIMIT_PER_WINDOW) {
      throw new Error(RATE_LIMIT_MESSAGE);
    }

    await ctx.db.patch(args.apiKeyId, {
      lastUsed: now,
      rateWindowStart: windowStart,
      rateWindowCount: count,
    });

    return null;
  },
});

/**
 * `GET /api/v1/me` (P1-1): quem é a chave. Sem e-mail, sem hash, sem estado do limite. `permissions` = as
 * EFETIVAS (interseção chave ∩ membro); `key.actsAs` = o efetivo (`lib/agentActor`): chave antiga sem o campo
 * responde pelo tipo do membro.
 */
export const internalWhoAmI = internalQuery({
  args: { apiKeyId: v.id("apiKeys") },
  returns: v.union(
    v.null(),
    v.object({
      organization: v.object({
        id: v.id("organizations"),
        name: v.string(),
        slug: v.string(),
        timezone: v.string(),
        defaultCountryCode: v.string(),
        modules: v.array(v.string()),
        agenda: v.object({
          aiBookingMode: v.union(v.literal("off"), v.literal("propose"), v.literal("auto")),
          aiChangesEnabled: v.boolean(),
        }),
      }),
      member: v.object({
        id: v.id("teamMembers"),
        name: v.string(),
        type: v.union(v.literal("human"), v.literal("ai")),
        role: v.string(),
      }),
      key: v.object({
        id: v.id("apiKeys"),
        name: v.string(),
        actsAs: v.union(v.literal("agent"), v.literal("person")),
        expiresAt: v.union(v.number(), v.null()),
        readOnly: v.boolean(),
        hasOwnPermissions: v.boolean(),
      }),
      permissions: v.record(v.string(), v.string()),
      limits: v.object({ requestsPerMinute: v.number(), windowSeconds: v.number() }),
      /** Feed de eventos (`GET /api/v1/events`) ligado na org; desligado = a rota responde 409. */
      eventFeed: v.object({ enabled: v.boolean() }),
    })
  ),
  handler: async (ctx, args) => {
    const key = await ctx.db.get(args.apiKeyId);
    if (!key) return null;
    const [org, member] = await Promise.all([ctx.db.get(key.organizationId), ctx.db.get(key.teamMemberId)]);
    if (!org || !member || member.organizationId !== org._id) return null;
    const modules = modulesOf(org);
    const permissions = withoutDisabledModules(effectiveKeyPermissions(member, key.permissions), modules);
    // Módulo desligado: a categoria nem aparece na resposta.
    const shown: Record<string, string> = { ...(permissions as unknown as Record<string, string>) };
    if (!modules.catalog) delete shown.catalog;
    const schedDoc = modules.scheduling
      ? await ctx.db
          .query("schedSettings")
          .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
          .first()
      : null;
    const sched = resolveSchedSettings(schedDoc);
    const feedSettings = await ctx.db
      .query("eventFeedSettings")
      .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
      .first();
    const aiBookingMode = !modules.scheduling ? "off" : sched.ai.book === "auto" && sched.ai.autoAck === undefined ? "propose" : sched.ai.book;
    return {
      organization: {
        id: org._id,
        name: org.name,
        slug: org.slug,
        timezone: org.settings.timezone || DEFAULT_ORG_TIMEZONE,
        defaultCountryCode: org.settings.defaultCountryCode || DEFAULT_COUNTRY_CODE,
        modules: (Object.keys(modules) as Array<keyof typeof modules>).filter((k) => modules[k] === true).sort(),
        agenda: { aiBookingMode, aiChangesEnabled: modules.scheduling && sched.ai.changeToolsEnabled },
      },
      member: { id: member._id, name: member.name, type: member.type === "ai" ? ("ai" as const) : ("human" as const), role: member.role },
      key: {
        id: key._id,
        name: key.name,
        actsAs: isAgentActor({ member, apiKey: key }) ? ("agent" as const) : ("person" as const),
        expiresAt: key.expiresAt ?? null,
        readOnly: isReadOnlyPermissions(permissions),
        hasOwnPermissions: key.permissions !== undefined,
      },
      permissions: shown,
      limits: { requestsPerMinute: RATE_LIMIT_PER_WINDOW, windowSeconds: RATE_WINDOW_MS / 1000 },
      eventFeed: { enabled: feedSettings?.enabled === true },
    };
  },
});

// Internal: quem cria chave precisa de `apiKeys: manage` (a MESMA permissão de revogar, P2-2) e conta com e-mail.
export const verifyKeyManager = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.union(v.null(), v.object({ _id: v.id("teamMembers") })),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    // Sessão anônima legada não gera API key (ela sobreviveria à sessão).
    await requireAccountWithEmail(ctx, userId);

    const userMember = await getActiveMembership(ctx, args.organizationId, userId);
    if (!userMember) return null;
    if (!hasPermission(memberPermissions(userMember), "apiKeys", "manage")) return null;
    return { _id: userMember._id };
  },
});

export const API_KEY_ABOVE_MEMBER_ERROR = "A chave não pode ter permissões acima das do membro";
export const API_KEY_ABOVE_CREATOR_ERROR = "Não é possível criar uma chave com permissões acima das suas";
export const API_KEY_PERSON_ERROR =
  "Só a própria pessoa pode criar uma chave que age como ela, e precisa confirmar o aviso";
export const API_KEY_AI_PERSON_ERROR = "Chave de membro de IA sempre age como agente";
export const API_KEY_OTHER_MEMBER_ERROR =
  "Só um administrador cria chave para outro membro. Você pode criar uma chave para você mesmo.";

// Internal: Store a hashed API key (called from nodeActions.createApiKey)
export const insertApiKey = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    name: v.string(),
    keyHash: v.string(),
    actorId: v.id("teamMembers"),
    expiresAt: v.optional(v.number()),
    /** Subconjunto explícito das permissões do membro (recusa ampliar). Vence `preset`. */
    permissions: v.optional(permissionsValidator),
    /** `member` (padrão) = sem permissões próprias; `readOnly`/`attendance` = gravadas já cruzadas com o membro. */
    preset: v.optional(v.union(v.literal("readOnly"), v.literal("attendance"), v.literal("member"))),
    actsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    /** Aceite explícito de "esta chave age como eu, inclusive em confirmações" (só com `actsAs: "person"`). */
    confirmActsAsPerson: v.optional(v.boolean()),
  },
  returns: v.id("apiKeys"),
  handler: async (ctx, args) => {
    // Modo leitura (B7): não cria chave nova (as existentes seguem; a REST de escrita é outro gate).
    await assertPlanWritable(ctx, args.organizationId, "criar chaves de API");
    // Chave de A amarrada a membro de B herdaria o papel de B e poria um
    // actorId de fora nos logs de A.
    const member = await ctx.db.get(args.teamMemberId);
    if (!member || member.organizationId !== args.organizationId) {
      throw new Error("Membro não pertence a esta organização");
    }
    if (isMembershipRevoked(member)) {
      throw new Error("Membro removido não pode receber chave de API");
    }
    const creator = await ctx.db.get(args.actorId);
    if (!creator || creator.organizationId !== args.organizationId || isMembershipRevoked(creator)) {
      throw new Error("Not authorized");
    }
    const creatorPerms = memberPermissions(creator);
    if (!hasPermission(creatorPerms, "apiKeys", "manage")) throw new Error("Permissão insuficiente");
    // Chave para OUTRO membro (pessoa ou IA) só um admin cria; quem gerencia chaves sem ser admin cria só a
    // própria. Fecha o desvio de um gerente rebaixado criando chave para o membro IA (exceção legada de edit_own).
    const forOther = member._id !== creator._id;
    if (forOther && creator.role !== "admin") throw new ConvexError(API_KEY_OTHER_MEMBER_ERROR);

    // Permissões próprias da chave: subconjunto explícito OU preset (já cruzado com o membro) OU nenhuma.
    const fromMember = memberPermissions(member);
    let keyPermissions: Permissions | undefined;
    if (args.permissions) {
      const requested = completeLegacyPermissions(args.permissions as Permissions) as Permissions;
      // `catalog` derivado (não pedido) nunca passa do membro nem de quem cria: não pode recusar a criação.
      if (args.permissions.catalog === undefined) {
        requested.catalog = intersectPermissions(requested, intersectPermissions(fromMember, creatorPerms)).catalog;
      }
      if (!isSubsetOf(requested, fromMember)) throw new ConvexError(API_KEY_ABOVE_MEMBER_ERROR);
      if (!isSubsetOf(requested, creatorPerms)) throw new ConvexError(API_KEY_ABOVE_CREATOR_ERROR);
      keyPermissions = requested;
    } else if (args.preset) {
      keyPermissions = presetPermissions(args.preset, member);
    }
    // Criada por outra pessoa: grava SEMPRE o retrato (preset ∩ membro ∩ criador). A chave nunca fica "sem
    // permissões próprias" e não cresce se o membro for promovido depois (a efetiva só acompanha para baixo).
    // "Completo do membro" sem retrato só na chave que a pessoa cria para si.
    if (forOther) keyPermissions = intersectPermissions(intersectPermissions(keyPermissions ?? fromMember, fromMember), creatorPerms);
    const effective = keyPermissions ? intersectPermissions(keyPermissions, fromMember) : fromMember;
    if (!isSubsetOf(effective, creatorPerms)) throw new ConvexError(API_KEY_ABOVE_CREATOR_ERROR);

    // Agente × pessoa: membro IA = sempre agente; humano = agente por padrão; pessoa só pela própria
    // pessoa, com o aceite explícito.
    let actsAs: "agent" | "person" = "agent";
    if (member.type === "ai") {
      if (args.actsAs === "person") throw new ConvexError(API_KEY_AI_PERSON_ERROR);
    } else if (args.actsAs === "person") {
      if (member._id !== creator._id || args.confirmActsAsPerson !== true) throw new ConvexError(API_KEY_PERSON_ERROR);
      actsAs = "person";
    }

    const now = Date.now();

    const apiKeyId = await ctx.db.insert("apiKeys", {
      organizationId: args.organizationId,
      teamMemberId: args.teamMemberId,
      name: args.name,
      keyHash: args.keyHash,
      isActive: true,
      createdAt: now,
      actsAs,
      createdBy: creator._id,
      ...(keyPermissions ? { permissions: keyPermissions } : {}),
      ...(args.expiresAt && { expiresAt: args.expiresAt }),
    });

    const readOnly = isReadOnlyPermissions(
      withoutDisabledModules(effective, modulesOf(await ctx.db.get(args.organizationId))),
    );
    const metadata = {
      name: args.name,
      teamMemberId: args.teamMemberId,
      expiresAt: args.expiresAt,
      actsAs,
      preset: args.permissions ? "custom" : (args.preset ?? "member"),
      snapshot: forOther,
      readOnly,
      // Aceite gravado: "esta chave age como eu, inclusive em confirmações".
      ...(actsAs === "person" ? { actsAsPersonAck: { by: creator._id, at: now } } : {}),
    };
    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "apiKey",
      entityId: apiKeyId,
      action: "create",
      actorId: args.actorId,
      actorType: "human",
      metadata,
      description: buildAuditDescription({ action: "create", entityType: "apiKey", metadata: { name: args.name, teamMemberId: args.teamMemberId } }),
      severity: "high",
      createdAt: now,
    });

    return apiKeyId;
  },
});
