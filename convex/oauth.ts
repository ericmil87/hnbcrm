/**
 * OAuth 2.1 for the remote MCP server: clients, consent, codes and grants. Pure rules in `lib/oauth.ts`; the HTTP
 * endpoints in `oauthHttp.ts`; the consent screen is `/oauth/consentir` in the app.
 *
 * Tokens are generated with the platform CSPRNG in actions / HTTP actions only, and the database keeps hashes only.
 * The access token is an ordinary API key created by `createApiKeyRecord` (every rule of a key made in the app applies),
 * for the person who approved, acting as an agent. Who may connect = who may create API keys (`apiKeys: manage`).
 */
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { createApiKeyRecord } from "./apiKeys";
import { getActiveMembership, isMembershipRevoked, requireAccountWithEmail } from "./lib/auth";
import { memberPermissions } from "./lib/apiKeyModel";
import { hasPermission } from "./lib/permissions";
import {
  AUTH_CODE_TTL_MS,
  DCR_MAX_PER_MINUTE,
  OAUTH_ACCESS_TOKEN_TTL_MS,
  allowedLevels,
  checkAuthorizeParams,
  clientRedirectUrl,
  grantedScope,
  hashToken,
  isLoopbackRedirect,
  mcpResource,
  newAuthorizationCode,
  oauthIssuer,
  parseScope,
  redirectUriMatches,
  type OAuthAccessLevel,
} from "./lib/oauth";

export const OAUTH_OFF_ERROR = "O login por OAuth não está ativo";
export const OAUTH_INVALID_REQUEST_ERROR = "Pedido de conexão inválido ou expirado. Volte ao aplicativo e tente de novo.";
export const OAUTH_NOT_ALLOWED_ERROR = "Você precisa poder gerenciar chaves de API nesta organização para conectar um agente.";
export const OAUTH_LEVEL_ERROR = "Este aplicativo pediu só leitura";

const levelValidator = v.union(v.literal("readOnly"), v.literal("member"));

/** Authorization request as the consent screen receives it (the query string of `/oauth/consentir`). */
const requestArgs = {
  clientId: v.string(),
  redirectUri: v.string(),
  codeChallenge: v.string(),
  state: v.optional(v.string()),
  scope: v.optional(v.string()),
  resource: v.optional(v.string()),
};

type RequestArgs = { clientId: string; redirectUri: string; codeChallenge: string; state?: string; scope?: string; resource?: string };

function issuerOrNull(): string | null {
  return oauthIssuer(process.env.OAUTH_ISSUER);
}

async function clientById(ctx: QueryCtx | MutationCtx, clientId: string): Promise<Doc<"oauthClients"> | null> {
  if (clientId.length > 200) return null;
  return await ctx.db
    .query("oauthClients")
    .withIndex("by_client_id", (q) => q.eq("clientId", clientId))
    .unique();
}

/** Client + checked request, or null. Never trusts the redirect URI before it matches the registered ones. */
async function validRequest(ctx: QueryCtx | MutationCtx, issuer: string, args: RequestArgs) {
  const client = await clientById(ctx, args.clientId);
  if (!client || !redirectUriMatches(client.redirectUris, args.redirectUri)) return null;
  if (checkAuthorizeParams(args, issuer)) return null;
  const parsed = parseScope(args.scope);
  if (!parsed.ok) return null;
  return { client, scopes: parsed.scopes };
}

/** The member who may connect an agent in this org, or null. */
async function connectingMember(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, userId: Id<"users">) {
  const member = await getActiveMembership(ctx, organizationId, userId);
  if (!member || !hasPermission(memberPermissions(member), "apiKeys", "manage")) return null;
  return member;
}

// ---- Registration (DCR) ----

export const registerClient = internalMutation({
  args: { clientId: v.string(), clientName: v.string(), redirectUris: v.array(v.string()) },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), reason: v.literal("rate_limited") })),
  handler: async (ctx, args) => {
    const now = Date.now();
    const recent = await ctx.db
      .query("oauthClients")
      .withIndex("by_created_at", (q) => q.gt("createdAt", now - 60_000))
      .take(DCR_MAX_PER_MINUTE);
    if (recent.length >= DCR_MAX_PER_MINUTE) return { ok: false as const, reason: "rate_limited" as const };
    await ctx.db.insert("oauthClients", { ...args, createdAt: now });
    return { ok: true as const };
  },
});

export const getClient = internalQuery({
  args: { clientId: v.string() },
  returns: v.union(v.null(), v.object({ clientName: v.string(), redirectUris: v.array(v.string()) })),
  handler: async (ctx, args) => {
    const client = await clientById(ctx, args.clientId);
    return client ? { clientName: client.clientName, redirectUris: client.redirectUris } : null;
  },
});

// ---- Consent screen ----

/**
 * What the consent screen shows: who is asking, where the answer goes, which levels it may offer and the orgs where
 * this person may connect an agent. `null` = invalid or expired request (or OAuth off): the screen shows an error and
 * never redirects anywhere.
 */
export const describeAuthorization = query({
  args: requestArgs,
  returns: v.union(
    v.null(),
    v.object({
      clientName: v.string(),
      redirectHost: v.string(),
      loopback: v.boolean(),
      levels: v.array(levelValidator),
      organizations: v.array(v.object({ organizationId: v.id("organizations"), name: v.string() })),
    }),
  ),
  handler: async (ctx, args) => {
    const issuer = issuerOrNull();
    if (!issuer) return null;
    const valid = await validRequest(ctx, issuer, args);
    if (!valid) return null;
    const organizations: { organizationId: Id<"organizations">; name: string }[] = [];
    const userId = await getAuthUserId(ctx);
    if (userId) {
      const memberships = await ctx.db
        .query("teamMembers")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .take(50);
      for (const m of memberships) {
        if (isMembershipRevoked(m) || !hasPermission(memberPermissions(m), "apiKeys", "manage")) continue;
        if (organizations.some((o) => o.organizationId === m.organizationId)) continue;
        const org = await ctx.db.get(m.organizationId);
        if (org) organizations.push({ organizationId: org._id, name: org.name });
      }
    }
    return {
      clientName: valid.client.clientName,
      redirectHost: new URL(args.redirectUri).host,
      loopback: isLoopbackRedirect(args.redirectUri),
      levels: allowedLevels(valid.scopes),
      organizations,
    };
  },
});

/** Stores the code (hash only) after re-checking the whole request and the person's right to connect. */
export const storeAuthorizationCode = internalMutation({
  args: {
    ...requestArgs,
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    level: levelValidator,
    codeHash: v.string(),
  },
  returns: v.object({ issuer: v.string() }),
  handler: async (ctx, args) => {
    const issuer = issuerOrNull();
    if (!issuer) throw new ConvexError(OAUTH_OFF_ERROR);
    const valid = await validRequest(ctx, issuer, args);
    if (!valid) throw new ConvexError(OAUTH_INVALID_REQUEST_ERROR);
    await requireAccountWithEmail(ctx, args.userId);
    const member = await connectingMember(ctx, args.organizationId, args.userId);
    if (!member) throw new ConvexError(OAUTH_NOT_ALLOWED_ERROR);
    if (!allowedLevels(valid.scopes).includes(args.level)) throw new ConvexError(OAUTH_LEVEL_ERROR);
    const now = Date.now();
    await ctx.db.insert("oauthAuthCodes", {
      codeHash: args.codeHash,
      clientId: args.clientId,
      redirectUri: args.redirectUri,
      codeChallenge: args.codeChallenge,
      resource: mcpResource(issuer),
      scope: grantedScope(args.level, valid.scopes),
      level: args.level,
      organizationId: args.organizationId,
      teamMemberId: member._id,
      expiresAt: now + AUTH_CODE_TTL_MS,
      createdAt: now,
    });
    return { issuer };
  },
});

export const checkDenial = internalQuery({
  args: requestArgs,
  returns: v.union(v.null(), v.object({ issuer: v.string() })),
  handler: async (ctx, args) => {
    const issuer = issuerOrNull();
    if (!issuer) return null;
    return (await validRequest(ctx, issuer, args)) ? { issuer } : null;
  },
});

/** "Permitir": returns where the browser goes next (the client's redirect URI with `code`, `state` and `iss`). */
export const approveAuthorization = action({
  args: { ...requestArgs, organizationId: v.id("organizations"), level: levelValidator },
  returns: v.object({ redirectUrl: v.string() }),
  handler: async (ctx, args): Promise<{ redirectUrl: string }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Entre na sua conta para continuar");
    const code = newAuthorizationCode();
    const { issuer } = await ctx.runMutation(internal.oauth.storeAuthorizationCode, {
      ...args,
      userId,
      codeHash: await hashToken(code),
    });
    return { redirectUrl: clientRedirectUrl(args.redirectUri, { code, state: args.state, iss: issuer }) };
  },
});

/** "Cancelar": back to the client with `error=access_denied`, only to a redirect URI that matches the registration. */
export const denyAuthorization = action({
  args: requestArgs,
  returns: v.object({ redirectUrl: v.string() }),
  handler: async (ctx, args): Promise<{ redirectUrl: string }> => {
    const ok = await ctx.runQuery(internal.oauth.checkDenial, args);
    if (!ok) throw new ConvexError(OAUTH_INVALID_REQUEST_ERROR);
    return { redirectUrl: clientRedirectUrl(args.redirectUri, { error: "access_denied", state: args.state, iss: ok.issuer }) };
  },
});

// ---- Token endpoint ----

const tokenResult = v.union(
  v.object({ ok: v.literal(true), scope: v.string(), expiresIn: v.number() }),
  v.object({ ok: v.literal(false), error: v.string(), description: v.string() }),
);
type TokenResult = { ok: true; scope: string; expiresIn: number } | { ok: false; error: string; description: string };

const invalidGrant = (description: string): TokenResult => ({ ok: false, error: "invalid_grant", description });

async function revokeGrant(ctx: MutationCtx, grantId: Id<"oauthGrants">, now: number) {
  const grant = await ctx.db.get(grantId);
  if (!grant) return;
  if (!grant.revokedAt) await ctx.db.patch(grantId, { revokedAt: now });
  const key = await ctx.db.get(grant.apiKeyId);
  if (key?.isActive) await ctx.db.patch(key._id, { isActive: false });
}

export const redeemAuthorizationCode = internalMutation({
  args: {
    codeHash: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    /** S256 of the code_verifier the client sent, computed by the HTTP action. */
    verifierChallenge: v.string(),
    resource: v.optional(v.string()),
    accessTokenHash: v.string(),
    refreshTokenHash: v.string(),
  },
  returns: tokenResult,
  handler: async (ctx, args): Promise<TokenResult> => {
    const now = Date.now();
    const row = await ctx.db
      .query("oauthAuthCodes")
      .withIndex("by_code_hash", (q) => q.eq("codeHash", args.codeHash))
      .unique();
    if (!row) return invalidGrant("código inválido");
    if (row.usedAt !== undefined) {
      // Código usado duas vezes: pode ter vazado. Corta o que ele emitiu (RFC 9700 §4.5).
      if (row.grantId) await revokeGrant(ctx, row.grantId, now);
      return invalidGrant("código já usado");
    }
    if (row.expiresAt < now) return invalidGrant("código expirado");
    if (row.clientId !== args.clientId) return invalidGrant("código de outro cliente");
    if (row.redirectUri !== args.redirectUri) return invalidGrant("redirect_uri diferente do pedido");
    if (row.codeChallenge !== args.verifierChallenge) return invalidGrant("code_verifier não confere (PKCE)");
    if (args.resource !== undefined && args.resource !== row.resource) {
      return { ok: false, error: "invalid_target", description: "resource diferente do pedido" };
    }
    await ctx.db.patch(row._id, { usedAt: now });

    const client = await clientById(ctx, row.clientId);
    let apiKeyId: Id<"apiKeys">;
    try {
      apiKeyId = await createApiKeyRecord(
        ctx,
        {
          organizationId: row.organizationId,
          teamMemberId: row.teamMemberId,
          actorId: row.teamMemberId,
          name: `OAuth: ${client?.clientName ?? "Cliente MCP"}`.slice(0, 80),
          keyHash: args.accessTokenHash,
          expiresAt: now + OAUTH_ACCESS_TOKEN_TTL_MS,
          preset: row.level satisfies OAuthAccessLevel,
          actsAs: "agent",
        },
        { oauthClientId: row.clientId },
      );
    } catch {
      // Perdeu a permissão, saiu da org ou a org está em modo leitura desde o consentimento.
      return invalidGrant("a conexão não pode mais ser criada para esta conta");
    }
    const grantId = await ctx.db.insert("oauthGrants", {
      apiKeyId,
      clientId: row.clientId,
      organizationId: row.organizationId,
      teamMemberId: row.teamMemberId,
      resource: row.resource,
      scope: row.scope,
      refreshTokenHash: args.refreshTokenHash,
      createdAt: now,
    });
    await ctx.db.patch(row._id, { grantId });
    return { ok: true, scope: row.scope, expiresIn: Math.floor(OAUTH_ACCESS_TOKEN_TTL_MS / 1000) };
  },
});

export const refreshGrant = internalMutation({
  args: {
    refreshTokenHash: v.string(),
    clientId: v.string(),
    resource: v.optional(v.string()),
    newAccessTokenHash: v.string(),
    newRefreshTokenHash: v.string(),
  },
  returns: tokenResult,
  handler: async (ctx, args): Promise<TokenResult> => {
    const now = Date.now();
    const grant = await ctx.db
      .query("oauthGrants")
      .withIndex("by_refresh_token_hash", (q) => q.eq("refreshTokenHash", args.refreshTokenHash))
      .unique();
    if (!grant || grant.revokedAt !== undefined) return invalidGrant("refresh_token inválido ou revogado");
    if (grant.clientId !== args.clientId) return invalidGrant("refresh_token de outro cliente");
    if (args.resource !== undefined && args.resource !== grant.resource) {
      return { ok: false, error: "invalid_target", description: "resource diferente do pedido" };
    }
    const key = await ctx.db.get(grant.apiKeyId);
    const member = await ctx.db.get(grant.teamMemberId);
    // A chave revogada no app (ou o membro removido) encerra a conexão.
    if (!key || !key.isActive || !member || member.organizationId !== grant.organizationId || isMembershipRevoked(member)) {
      await revokeGrant(ctx, grant._id, now);
      return invalidGrant("conexão encerrada");
    }
    await ctx.db.patch(key._id, { keyHash: args.newAccessTokenHash, expiresAt: now + OAUTH_ACCESS_TOKEN_TTL_MS });
    await ctx.db.patch(grant._id, { refreshTokenHash: args.newRefreshTokenHash, refreshedAt: now });
    return { ok: true, scope: grant.scope, expiresIn: Math.floor(OAUTH_ACCESS_TOKEN_TTL_MS / 1000) };
  },
});
