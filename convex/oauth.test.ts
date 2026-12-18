/// <reference types="vite/client" />
/**
 * OAuth do MCP remoto: regras puras (`lib/oauth.ts`) e o fluxo completo pelas rotas HTTP com convex-test
 * (registro → authorize → consentimento → token → API com a chave emitida → refresh girado → revogação).
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";
import {
  OAUTH_ACCESS_TOKEN_TTL_MS,
  allowedLevels,
  authorizationServerMetadata,
  checkAuthorizeParams,
  grantedScope,
  hashToken,
  isValidCodeVerifier,
  newAccessToken,
  oauthIssuer,
  parseClientRegistration,
  parseScope,
  protectedResourceMetadata,
  redirectUriMatches,
  s256,
  validateRedirectUri,
} from "./lib/oauth";
import { OAUTH_LEVEL_ERROR, OAUTH_NOT_ALLOWED_ERROR } from "./oauth";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 17, 12, 0);
const ISSUER = "https://crm.example.test";
const REDIRECT = "https://agent.example.test/callback";
// RFC 7636, apêndice B.
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("regras puras (lib/oauth)", () => {
  test("issuer: só https, sem barra final; ausente = desligado", () => {
    expect(oauthIssuer(undefined)).toBeNull();
    expect(oauthIssuer("")).toBeNull();
    expect(oauthIssuer("http://hnbcrm.com")).toBeNull();
    expect(oauthIssuer("https://hnbcrm.com/?x=1")).toBeNull();
    expect(oauthIssuer("https://hnbcrm.com/")).toBe("https://hnbcrm.com");
    expect(oauthIssuer(" https://hnbcrm.com ")).toBe("https://hnbcrm.com");
  });

  test("metadados: recurso = endereço do MCP; só S256 e cliente público; iss na resposta", () => {
    expect(protectedResourceMetadata(ISSUER)).toMatchObject({ resource: `${ISSUER}/mcp`, authorization_servers: [ISSUER] });
    const as = authorizationServerMetadata(ISSUER);
    expect(as).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      registration_endpoint: `${ISSUER}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    });
    // Sem CIMD por enquanto: o Claude só usa CIMD com o campo abaixo; sem ele, registra por DCR.
    expect(as).not.toHaveProperty("client_id_metadata_document_supported");
  });

  test("redirect_uri: https, ou http só em localhost; nunca fragmento, usuário ou outro esquema", () => {
    expect(validateRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBeNull();
    expect(validateRedirectUri("http://localhost:33418/callback")).toBeNull();
    expect(validateRedirectUri("http://127.0.0.1/callback")).toBeNull();
    expect(validateRedirectUri("http://example.com/callback")).not.toBeNull();
    expect(validateRedirectUri("https://a.test/cb#x")).not.toBeNull();
    expect(validateRedirectUri("https://u:p@a.test/cb")).not.toBeNull();
    expect(validateRedirectUri("javascript:alert(1)")).not.toBeNull();
    expect(validateRedirectUri("not a url")).not.toBeNull();
  });

  test("redirect_uri confere: exato; em localhost a porta pode mudar (RFC 8252)", () => {
    const reg = ["https://a.test/cb", "http://127.0.0.1/callback"];
    expect(redirectUriMatches(reg, "https://a.test/cb")).toBe(true);
    expect(redirectUriMatches(reg, "https://a.test:8443/cb")).toBe(false);
    expect(redirectUriMatches(reg, "https://a.test/cb2")).toBe(false);
    expect(redirectUriMatches(reg, "http://127.0.0.1:51234/callback")).toBe(true);
    expect(redirectUriMatches(reg, "http://127.0.0.1:51234/other")).toBe(false);
    expect(redirectUriMatches(reg, "http://localhost:51234/callback")).toBe(false);
  });

  test("registro: só cliente público; nome limpo; redirect_uris obrigatório", () => {
    expect(parseClientRegistration({}).ok).toBe(false);
    expect(parseClientRegistration({ redirect_uris: ["http://evil.test/cb"] }).ok).toBe(false);
    expect(parseClientRegistration({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }).ok).toBe(false);
    expect(parseClientRegistration({ redirect_uris: [REDIRECT], grant_types: ["client_credentials"] }).ok).toBe(false);
    const ok = parseClientRegistration({ redirect_uris: [REDIRECT, REDIRECT], client_name: "Claude\n\u0000 Code" });
    expect(ok).toEqual({ ok: true, value: { clientName: "Claude Code", redirectUris: [REDIRECT] } });
    const noName = parseClientRegistration({ redirect_uris: [REDIRECT] });
    expect(noName.ok && noName.value.clientName).toBe("Cliente MCP");
  });

  test("escopos: leitura é sempre o padrão; escrita só se pedida", () => {
    expect(parseScope(undefined)).toEqual({ ok: true, scopes: ["crm:read", "crm:write"] });
    expect(parseScope("admin").ok).toBe(false);
    expect(allowedLevels(["crm:read"])).toEqual(["readOnly"]);
    expect(allowedLevels(["crm:read", "crm:write"])).toEqual(["readOnly", "member"]);
    expect(grantedScope("readOnly", ["crm:read", "crm:write", "offline_access"])).toBe("crm:read offline_access");
    expect(grantedScope("member", ["crm:write"])).toBe("crm:read crm:write");
  });

  test("PKCE S256 (vetor da RFC 7636) e formato do verificador", async () => {
    expect(await s256(VERIFIER)).toBe(CHALLENGE);
    expect(isValidCodeVerifier(VERIFIER)).toBe(true);
    expect(isValidCodeVerifier("curto")).toBe(false);
    expect(checkAuthorizeParams({ responseType: "code", codeChallenge: CHALLENGE, codeChallengeMethod: "plain" }, ISSUER)?.error).toBe("invalid_request");
    expect(checkAuthorizeParams({ responseType: "token", codeChallenge: CHALLENGE }, ISSUER)?.error).toBe("unsupported_response_type");
    expect(checkAuthorizeParams({ codeChallenge: CHALLENGE, resource: "https://outro.test/mcp" }, ISSUER)?.error).toBe("invalid_target");
    expect(checkAuthorizeParams({ codeChallenge: CHALLENGE, resource: `${ISSUER}/mcp` }, ISSUER)).toBeNull();
  });

  test("o token é uma chave de API comum e o hash é o mesmo da busca de chaves", async () => {
    const token = newAccessToken();
    expect(token).toMatch(/^hnbcrm_[A-Za-z0-9_-]{32}$/);
    expect(newAccessToken()).not.toBe(token);
    expect(await hashToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
  });
});

// ---- Fluxo completo ----

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("OAUTH_ISSUER", ISSUER);
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const READ_ONLY_MEMBER: Permissions = {
  leads: "view_all", contacts: "view", inbox: "view_all", tasks: "view_all", reports: "view",
  team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view", agenda: "view_all",
};

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Demo", slug: "org-demo", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent", permissions?: Permissions) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, email: `${name.toLowerCase()}@example.test`, role, type: "human", status: "active",
        ...(permissions ? { permissions } : {}), createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const reader = await mk("Leitor", "agent", READ_ONLY_MEMBER);
    return { organizationId, admin, reader };
  });
}

type Seed = Awaited<ReturnType<typeof seed>>;

const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function register(redirectUris = [REDIRECT]) {
  const res = await t.fetch("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Agente de Teste", redirect_uris: redirectUris, token_endpoint_auth_method: "none" }),
  });
  expect(res.status).toBe(201);
  const body = await res.json();
  return body.client_id as string;
}

function request(clientId: string, extra: Record<string, string> = {}) {
  return { clientId, redirectUri: REDIRECT, codeChallenge: CHALLENGE, state: "xyz", ...extra };
}

async function approve(s: Seed, clientId: string, level: "readOnly" | "member" = "readOnly", extra: Record<string, string> = {}) {
  const { redirectUrl } = await as(s.admin.userId).action(api.oauth.approveAuthorization, {
    ...request(clientId, extra),
    organizationId: s.organizationId,
    level,
  });
  const url = new URL(redirectUrl);
  expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
  expect(url.searchParams.get("state")).toBe("xyz");
  expect(url.searchParams.get("iss")).toBe(ISSUER);
  return url.searchParams.get("code")!;
}

async function token(params: Record<string, string>) {
  const res = await t.fetch("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, json: await res.json(), headers: res.headers };
}

const exchange = (clientId: string, code: string, verifier = VERIFIER) =>
  token({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ISSUER}/mcp` });

async function me(key: string) {
  const res = await t.fetch("/api/v1/me", { headers: { "X-API-Key": key } });
  return { status: res.status, json: res.status === 200 ? await res.json() : null };
}

describe("rotas OAuth", () => {
  test("sem OAUTH_ISSUER tudo responde 404 (desligado)", async () => {
    vi.stubEnv("OAUTH_ISSUER", "");
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/oauth/authorize"]) {
      expect((await t.fetch(path)).status, path).toBe(404);
    }
    expect((await t.fetch("/oauth/register", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await t.fetch("/oauth/token", { method: "POST", body: "" })).status).toBe(404);
  });

  test("metadados publicados, sem cache privado e legíveis de qualquer origem", async () => {
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await t.fetch(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect((await res.json()).resource).toBe(`${ISSUER}/mcp`);
    }
    const as = await t.fetch("/.well-known/oauth-authorization-server");
    expect((await as.json()).issuer).toBe(ISSUER);
    expect((await t.fetch("/oauth/token", { method: "OPTIONS" })).status).toBe(204);
  });

  test("registro recusa cliente confidencial e endereço http público", async () => {
    const bad = await t.fetch("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["http://evil.test/cb"] }) });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("invalid_redirect_uri");
    expect((await t.fetch("/oauth/register", { method: "POST", body: "{nope" })).status).toBe(400);
    const clientId = await register();
    expect(clientId).toMatch(/^hnbcrm_client_/);
  });

  test("authorize: cliente ou retorno desconhecido = erro aqui, nunca redireciona; resto volta ao cliente", async () => {
    const clientId = await register();
    const base = { response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: "S256", state: "s1" };
    const go = (p: Record<string, string>) => t.fetch(`/oauth/authorize?${new URLSearchParams(p)}`);

    expect((await go({ ...base, client_id: "hnbcrm_client_nao_existe" })).status).toBe(400);
    const evil = await go({ ...base, redirect_uri: "https://evil.test/cb" });
    expect(evil.status).toBe(400);
    expect(evil.headers.get("location")).toBeNull();

    const noPkce = await go({ ...base, code_challenge: "" });
    expect(noPkce.status).toBe(302);
    const back = new URL(noPkce.headers.get("location")!);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("error")).toBe("invalid_request");
    expect(back.searchParams.get("state")).toBe("s1");

    const plain = new URL((await go({ ...base, code_challenge_method: "plain" })).headers.get("location")!);
    expect(plain.searchParams.get("error")).toBe("invalid_request");

    const ok = await go({ ...base, scope: "crm:read offline_access", resource: `${ISSUER}/mcp` });
    expect(ok.status).toBe(302);
    const consent = new URL(ok.headers.get("location")!);
    expect(`${consent.origin}${consent.pathname}`).toBe(`${ISSUER}/oauth/consentir`);
    expect(Object.fromEntries(consent.searchParams)).toEqual({
      client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, state: "s1", scope: "crm:read offline_access", resource: `${ISSUER}/mcp`,
    });
  });
});

describe("consentimento", () => {
  test("a tela recebe o nome do cliente, os níveis e só as orgs onde a pessoa pode conectar", async () => {
    const s = await seed();
    const clientId = await register();
    const forAdmin = await as(s.admin.userId).query(api.oauth.describeAuthorization, request(clientId));
    expect(forAdmin).toEqual({
      clientName: "Agente de Teste",
      redirectHost: "agent.example.test",
      loopback: false,
      levels: ["readOnly", "member"],
      organizations: [{ organizationId: s.organizationId, name: "Org Demo" }],
    });
    const forReader = await as(s.reader.userId).query(api.oauth.describeAuthorization, request(clientId));
    expect(forReader?.organizations).toEqual([]);
    expect(await t.query(api.oauth.describeAuthorization, request(clientId, { redirectUri: "https://evil.test/cb" }))).toBeNull();
    const readScope = await t.query(api.oauth.describeAuthorization, request(clientId, { scope: "crm:read" }));
    expect(readScope?.levels).toEqual(["readOnly"]);
  });

  test("quem não gerencia chaves não conecta; nível acima do pedido é recusado; sem login é recusado", async () => {
    const s = await seed();
    const clientId = await register();
    await expect(
      as(s.reader.userId).action(api.oauth.approveAuthorization, { ...request(clientId), organizationId: s.organizationId, level: "readOnly" }),
    ).rejects.toThrow(OAUTH_NOT_ALLOWED_ERROR);
    await expect(
      as(s.admin.userId).action(api.oauth.approveAuthorization, {
        ...request(clientId, { scope: "crm:read" }), organizationId: s.organizationId, level: "member",
      }),
    ).rejects.toThrow(OAUTH_LEVEL_ERROR);
    await expect(
      t.action(api.oauth.approveAuthorization, { ...request(clientId), organizationId: s.organizationId, level: "readOnly" }),
    ).rejects.toThrow();
    expect(await t.run((ctx) => ctx.db.query("oauthAuthCodes").collect())).toHaveLength(0);
  });

  test("cancelar volta ao cliente com access_denied", async () => {
    await seed();
    const clientId = await register();
    const { redirectUrl } = await t.action(api.oauth.denyAuthorization, request(clientId));
    const url = new URL(redirectUrl);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("xyz");
    await expect(t.action(api.oauth.denyAuthorization, request(clientId, { redirectUri: "https://evil.test/cb" }))).rejects.toThrow();
  });
});

describe("token", () => {
  test("código vira uma chave de agente, só leitura por padrão, que funciona na API", async () => {
    const s = await seed();
    const clientId = await register();
    const code = await approve(s, clientId);
    expect((await exchange(clientId, code, "x".repeat(43))).json.error).toBe("invalid_grant"); // PKCE errado
    const res = await exchange(clientId, code);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toMatchObject({ token_type: "Bearer", expires_in: OAUTH_ACCESS_TOKEN_TTL_MS / 1000, scope: "crm:read" });
    expect(res.json.access_token).toMatch(/^hnbcrm_/);
    expect(res.json.refresh_token).toMatch(/^hnbcrm_rt_/);

    const who = await me(res.json.access_token);
    expect(who.status).toBe(200);
    expect(who.json.member.id).toBe(s.admin.memberId);
    expect(who.json.key).toMatchObject({ name: "OAuth: Agente de Teste", actsAs: "agent", readOnly: true });
    expect(who.json.key.expiresAt).toBe(NOW + OAUTH_ACCESS_TOKEN_TTL_MS);

    const audit = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audit.find((a) => a.entityType === "apiKey")?.metadata).toMatchObject({ oauthClientId: clientId, preset: "readOnly" });
    const stored = JSON.stringify(await t.run(async (ctx) => [await ctx.db.query("oauthGrants").collect(), await ctx.db.query("oauthAuthCodes").collect()]));
    expect(stored).not.toContain(res.json.access_token);
    expect(stored).not.toContain(res.json.refresh_token);
    expect(stored).not.toContain(code);
  });

  test("acesso completo só quando a pessoa escolhe", async () => {
    const s = await seed();
    const clientId = await register();
    const res = await exchange(clientId, await approve(s, clientId, "member"));
    expect(res.json.scope).toBe("crm:read crm:write");
    const who = await me(res.json.access_token);
    expect(who.json.key.readOnly).toBe(false);
    expect(who.json.permissions).toEqual(DEFAULT_PERMISSIONS.admin);
  });

  test("código vale uma vez: reuso corta a chave emitida", async () => {
    const s = await seed();
    const clientId = await register();
    const code = await approve(s, clientId);
    const first = await exchange(clientId, code);
    expect(first.status).toBe(200);
    const again = await exchange(clientId, code);
    expect(again.status).toBe(400);
    expect(again.json.error).toBe("invalid_grant");
    expect((await me(first.json.access_token)).status).toBe(401);
  });

  test("código expirado, de outro cliente ou com outro retorno é recusado", async () => {
    const s = await seed();
    const clientId = await register();
    const other = await register();
    const code = await approve(s, clientId);
    expect((await exchange(other, code)).json.error).toBe("invalid_grant");
    const wrongRedirect = await token({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: `${REDIRECT}2`, code_verifier: VERIFIER });
    expect(wrongRedirect.json.error).toBe("invalid_grant");
    vi.setSystemTime(NOW + 3 * 60_000);
    expect((await exchange(clientId, code)).json.error).toBe("invalid_grant");
  });

  test("refresh gira os dois tokens; o antigo para de valer; revogar no app encerra a conexão", async () => {
    const s = await seed();
    const clientId = await register();
    const first = await exchange(clientId, await approve(s, clientId));
    vi.setSystemTime(NOW + 60 * 60_000);
    const second = await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: first.json.refresh_token });
    expect(second.status).toBe(200);
    expect(second.json.access_token).not.toBe(first.json.access_token);
    expect((await me(first.json.access_token)).status).toBe(401);
    const who = await me(second.json.access_token);
    expect(who.status).toBe(200);
    expect(who.json.key.expiresAt).toBe(NOW + 60 * 60_000 + OAUTH_ACCESS_TOKEN_TTL_MS);
    // refresh antigo já não vale; refresh de outro cliente também não
    expect((await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: first.json.refresh_token })).json.error).toBe("invalid_grant");
    expect((await token({ grant_type: "refresh_token", client_id: "outro", refresh_token: second.json.refresh_token })).json.error).toBe("invalid_grant");

    // Revoga a chave como o app faz: a conexão acaba no próximo refresh.
    await t.run(async (ctx) => {
      const grant = (await ctx.db.query("oauthGrants").first())!;
      await ctx.db.patch(grant.apiKeyId, { isActive: false });
    });
    const after = await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: second.json.refresh_token });
    expect(after.json.error).toBe("invalid_grant");
    expect((await t.run((ctx) => ctx.db.query("oauthGrants").first()))?.revokedAt).toBeDefined();
  });

  test("pedidos malformados", async () => {
    expect((await token({ grant_type: "password", client_id: "x" })).json.error).toBe("unsupported_grant_type");
    expect((await token({ grant_type: "authorization_code" })).status).toBe(401);
    expect((await token({ grant_type: "authorization_code", client_id: "x", code: "c", redirect_uri: REDIRECT })).json.error).toBe("invalid_request");
    expect((await token({ grant_type: "refresh_token", client_id: "x" })).json.error).toBe("invalid_request");
  });
});
