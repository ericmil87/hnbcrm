/**
 * OAuth 2.1 for the remote MCP server (hnbcrm.com/mcp). Pure helpers, no database: metadata documents, validation of
 * client registration and of the authorization request, PKCE (S256 only) and token generation.
 *
 * Model: a public client (no secret) registers itself (RFC 7591), sends the person to `/oauth/authorize`, the person
 * approves in the app (`/oauth/consentir`) and the client exchanges the code at `/oauth/token`. The access token IS an
 * ordinary HNBCRM API key (`hnbcrm_...`, stored as SHA-256 in `apiKeys`), bound to the person who approved, acting as an
 * agent, read-only unless they chose otherwise. Revoking that key in the app ends the connection (refresh fails).
 *
 * Off by default: every OAuth route answers 404 until `OAUTH_ISSUER` is set in the Convex deployment.
 */
import { sha256Hex } from "./auditText";

/** Scopes the server understands. `crm:write` only makes "full access" a choice on the consent screen. */
export const OAUTH_SCOPES = ["crm:read", "crm:write", "offline_access"] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** Access level the person picks on the consent screen; maps to an API key preset (`lib/apiKeyModel.ts`). */
export type OAuthAccessLevel = "readOnly" | "member";

/** How long an authorization code can be exchanged. */
export const AUTH_CODE_TTL_MS = 2 * 60_000;
/** Validity of the access token (the API key). PROVISIONAL, Eric decides. A refresh extends it. */
export const OAUTH_ACCESS_TOKEN_TTL_MS = 90 * 24 * 60 * 60_000;
/** Dynamic client registration: at most this many new clients per minute, across the whole deployment. */
export const DCR_MAX_PER_MINUTE = 30;
export const MAX_REDIRECT_URIS = 10;
export const MAX_REDIRECT_URI_LENGTH = 2000;
export const MAX_CLIENT_NAME_LENGTH = 100;
export const MAX_STATE_LENGTH = 1000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `OAUTH_ISSUER` normalized (https, no trailing slash, no query), or null when OAuth is off or the value is invalid. */
export function oauthIssuer(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.search || url.hash || url.username || url.password) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The protected resource: the MCP endpoint. Tokens are only issued for exactly this URL. */
export function mcpResource(issuer: string): string {
  return `${issuer}/mcp`;
}

/** RFC 9728 protected-resource metadata. */
export function protectedResourceMetadata(issuer: string) {
  return {
    resource: mcpResource(issuer),
    authorization_servers: [issuer],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "HNBCRM",
    resource_documentation: `${issuer}/developers`,
  };
}

/** RFC 8414 authorization-server metadata. Public clients with PKCE S256 only. */
export function authorizationServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${issuer}/developers`,
  };
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** A redirect URI a client may register: https, or http on a loopback host (desktop/CLI clients). Never a fragment. */
export function validateRedirectUri(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length === 0) return "redirect_uri ausente";
  if (uri.length > MAX_REDIRECT_URI_LENGTH) return "redirect_uri longo demais";
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return "redirect_uri inválido";
  }
  if (url.hash || uri.includes("#")) return "redirect_uri não pode ter fragmento (#)";
  if (url.username || url.password) return "redirect_uri não pode ter usuário ou senha";
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return null;
  return "redirect_uri precisa ser https (ou http em localhost)";
}

/**
 * Does `candidate` match one of the registered redirect URIs? Exact string match, except that on a loopback host the
 * port may differ (RFC 8252 §7.3: native clients pick a free port each time).
 */
export function redirectUriMatches(registered: readonly string[], candidate: string): boolean {
  if (registered.includes(candidate)) return true;
  let c: URL;
  try {
    c = new URL(candidate);
  } catch {
    return false;
  }
  if (c.protocol !== "http:" || !isLoopbackHost(c.hostname) || c.hash) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return (
        u.protocol === "http:" &&
        u.hostname.toLowerCase() === c.hostname.toLowerCase() &&
        u.pathname === c.pathname &&
        u.search === c.search
      );
    } catch {
      return false;
    }
  });
}

/** Is this redirect URI on the person's own computer? The consent screen warns about it. */
export function isLoopbackRedirect(uri: string): boolean {
  try {
    return isLoopbackHost(new URL(uri).hostname);
  } catch {
    return false;
  }
}

/** Client registration (RFC 7591), validated. Only public clients using the authorization code flow. */
export type ClientRegistration = { clientName: string; redirectUris: string[] };

export function parseClientRegistration(body: unknown): { ok: true; value: ClientRegistration } | { ok: false; error: string; description: string } {
  const bad = (description: string, error = "invalid_client_metadata") => ({ ok: false as const, error, description });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("corpo JSON inválido");
  const b = body as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) return bad("redirect_uris é obrigatório", "invalid_redirect_uri");
  if (uris.length > MAX_REDIRECT_URIS) return bad(`no máximo ${MAX_REDIRECT_URIS} redirect_uris`, "invalid_redirect_uri");
  for (const u of uris) {
    const err = validateRedirectUri(u);
    if (err) return bad(err, "invalid_redirect_uri");
  }
  const method = b.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") return bad("só clientes públicos (token_endpoint_auth_method none)");
  const grants = b.grant_types;
  if (grants !== undefined) {
    if (!Array.isArray(grants) || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
      return bad("grant_types aceitos: authorization_code, refresh_token");
    }
  }
  const responses = b.response_types;
  if (responses !== undefined && (!Array.isArray(responses) || responses.some((r) => r !== "code"))) {
    return bad("response_types aceito: code");
  }
  const rawName = typeof b.client_name === "string" ? b.client_name : "";
  // Sem controle nem quebra de linha: o nome aparece na tela de consentimento e no nome da chave.
  const clientName = rawName.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CLIENT_NAME_LENGTH);
  return { ok: true, value: { clientName: clientName || "Cliente MCP", redirectUris: [...new Set(uris as string[])] } };
}

/** Scopes asked for. Absent = `crm:read crm:write` (the person still chooses, read-only is the default). */
export function parseScope(scope: string | null | undefined): { ok: true; scopes: OAuthScope[] } | { ok: false } {
  const parts = (scope ?? "").split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { ok: true, scopes: ["crm:read", "crm:write"] };
  const known = new Set<string>(OAUTH_SCOPES);
  if (parts.some((p) => !known.has(p))) return { ok: false };
  return { ok: true, scopes: [...new Set(parts)] as OAuthScope[] };
}

/** Levels the consent screen may offer for the requested scopes. Read-only is always first (the default). */
export function allowedLevels(scopes: readonly OAuthScope[]): OAuthAccessLevel[] {
  return scopes.includes("crm:write") ? ["readOnly", "member"] : ["readOnly"];
}

/** Scope string actually granted, returned by the token endpoint. */
export function grantedScope(level: OAuthAccessLevel, requested: readonly OAuthScope[]): string {
  const out: string[] = ["crm:read"];
  if (level === "member") out.push("crm:write");
  if (requested.includes("offline_access")) out.push("offline_access");
  return out.join(" ");
}

/** PKCE code challenge (S256): base64url of 32 bytes = 43 characters. */
export function isValidCodeChallenge(challenge: unknown): challenge is string {
  return typeof challenge === "string" && /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

/** PKCE code verifier (RFC 7636 §4.1). */
export function isValidCodeVerifier(verifier: unknown): verifier is string {
  return typeof verifier === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier);
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** S256 transform of a code verifier. */
export async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** Random token from the platform CSPRNG. Call only in actions / HTTP actions, never in queries or mutations. */
export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return base64url(buf);
}

/** Access token = an ordinary API key, same shape as `nodeActions.createApiKey` (`hnbcrm_` + 24 random bytes). */
export function newAccessToken(): string {
  return `hnbcrm_${randomToken(24)}`;
}
export function newRefreshToken(): string {
  return `hnbcrm_rt_${randomToken(32)}`;
}
export function newAuthorizationCode(): string {
  return `hnbcrm_code_${randomToken(32)}`;
}
export function newClientId(): string {
  return `hnbcrm_client_${randomToken(16)}`;
}

/** Same hash as the API key lookup (`nodeActions.hashString`: SHA-256 hex). */
export const hashToken = sha256Hex;

/** Authorization request parameters, as sent to `/oauth/authorize` and forwarded to the consent screen. */
export type AuthorizeParams = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scope?: string;
  resource?: string;
};

/**
 * Validates everything except the client and its redirect URI (that needs the database). `null` = fine.
 * Errors here are sent back to the (already verified) redirect URI as `error=invalid_request` etc.
 */
export function checkAuthorizeParams(
  p: { responseType?: string | null; codeChallengeMethod?: string | null } & Partial<AuthorizeParams>,
  issuer: string,
): { error: "invalid_request" | "unsupported_response_type" | "invalid_scope" | "invalid_target"; description: string } | null {
  if (p.responseType !== undefined && p.responseType !== "code") {
    return { error: "unsupported_response_type", description: "response_type precisa ser code" };
  }
  if (!isValidCodeChallenge(p.codeChallenge)) return { error: "invalid_request", description: "code_challenge (PKCE) ausente ou inválido" };
  if (p.codeChallengeMethod !== undefined && p.codeChallengeMethod !== "S256") {
    return { error: "invalid_request", description: "code_challenge_method precisa ser S256" };
  }
  if (p.state !== undefined && p.state.length > MAX_STATE_LENGTH) return { error: "invalid_request", description: "state longo demais" };
  if (!parseScope(p.scope).ok) return { error: "invalid_scope", description: "scope desconhecido" };
  if (p.resource !== undefined && p.resource !== mcpResource(issuer)) {
    return { error: "invalid_target", description: "resource precisa ser o endereço do MCP" };
  }
  return null;
}

/** Redirect back to the client with `code` or `error`, plus `state` and `iss` (RFC 9207). */
export function clientRedirectUrl(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

/** Headers for every OAuth JSON answer: never cached, readable from any origin (public clients, no cookies). */
export const OAUTH_JSON_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "Access-Control-Allow-Origin": "*",
};

export const OAUTH_PREFLIGHT_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};
