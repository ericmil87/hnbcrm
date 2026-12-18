/**
 * OAuth HTTP endpoints for the remote MCP server (rules in `lib/oauth.ts`, storage in `oauth.ts`). The app's domain
 * forwards these paths here (vercel.json), so `OAUTH_ISSUER` is the app's origin (https://hnbcrm.com), not this
 * deployment's. Without `OAUTH_ISSUER` every endpoint answers 404: the feature is off.
 */
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  OAUTH_JSON_HEADERS,
  OAUTH_PREFLIGHT_HEADERS,
  authorizationServerMetadata,
  checkAuthorizeParams,
  clientRedirectUrl,
  hashToken,
  isValidCodeVerifier,
  newAccessToken,
  newClientId,
  newRefreshToken,
  oauthIssuer,
  parseClientRegistration,
  protectedResourceMetadata,
  redirectUriMatches,
  s256,
} from "./lib/oauth";

/** Largest body accepted on /oauth/register and /oauth/token. */
const MAX_OAUTH_BODY_BYTES = 16 * 1024;

function issuer(): string | null {
  return oauthIssuer(process.env.OAUTH_ISSUER);
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...OAUTH_JSON_HEADERS, ...extra } });
}

function oauthError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

/** Plain-text error page for a request we cannot send back to the client (unknown client or redirect URI). */
function badAuthorizeRequest(message: string): Response {
  return new Response(`Pedido de conexão inválido: ${message}.`, {
    status: 400,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_OAUTH_BODY_BYTES) return null;
  const text = await request.text();
  return new TextEncoder().encode(text).length > MAX_OAUTH_BODY_BYTES ? null : text;
}

export const oauthPreflight = httpAction(async () => {
  if (!issuer()) return notFound();
  return new Response(null, { status: 204, headers: OAUTH_PREFLIGHT_HEADERS });
});

export const protectedResourceMetadataHttp = httpAction(async () => {
  const iss = issuer();
  if (!iss) return notFound();
  return json(protectedResourceMetadata(iss), 200, { "Cache-Control": "public, max-age=300" });
});

export const authorizationServerMetadataHttp = httpAction(async () => {
  const iss = issuer();
  if (!iss) return notFound();
  return json(authorizationServerMetadata(iss), 200, { "Cache-Control": "public, max-age=300" });
});

export const registerClientHttp = httpAction(async (ctx, request) => {
  if (!issuer()) return notFound();
  const text = await readBody(request);
  if (text === null) return oauthError("invalid_client_metadata", "corpo grande demais", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "corpo JSON inválido");
  }
  const parsed = parseClientRegistration(body);
  if (!parsed.ok) return oauthError(parsed.error, parsed.description);
  const clientId = newClientId();
  const stored = await ctx.runMutation(internal.oauth.registerClient, { clientId, ...parsed.value });
  if (!stored.ok) return oauthError("temporarily_unavailable", "muitos registros agora, tente em um minuto", 429);
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: parsed.value.clientName,
      redirect_uris: parsed.value.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
});

/**
 * GET /oauth/authorize: checks the client and its redirect URI, then sends the browser to the consent screen in the
 * app with the same (validated) parameters. Errors go back to the client only once its redirect URI is verified.
 */
export const authorizeHttp = httpAction(async (ctx, request) => {
  const iss = issuer();
  if (!iss) return notFound();
  const q = new URL(request.url).searchParams;
  const clientId = q.get("client_id") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  if (!clientId) return badAuthorizeRequest("client_id ausente");
  const client = await ctx.runQuery(internal.oauth.getClient, { clientId });
  if (!client) return badAuthorizeRequest("aplicativo não registrado");
  if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) return badAuthorizeRequest("endereço de retorno não registrado");

  const opt = (name: string) => q.get(name) ?? undefined;
  const params = {
    clientId,
    redirectUri,
    codeChallenge: q.get("code_challenge") ?? "",
    state: opt("state"),
    scope: opt("scope"),
    resource: opt("resource"),
  };
  const problem = checkAuthorizeParams(
    { ...params, responseType: q.get("response_type"), codeChallengeMethod: q.get("code_challenge_method") ?? "" },
    iss,
  );
  if (problem) {
    const to = clientRedirectUrl(redirectUri, { error: problem.error, error_description: problem.description, state: params.state, iss });
    return new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store" } });
  }
  const consent = new URL(`${iss}/oauth/consentir`);
  consent.searchParams.set("client_id", params.clientId);
  consent.searchParams.set("redirect_uri", params.redirectUri);
  consent.searchParams.set("code_challenge", params.codeChallenge);
  for (const name of ["state", "scope", "resource"] as const) {
    const value = params[name];
    if (value !== undefined) consent.searchParams.set(name, value);
  }
  return new Response(null, { status: 302, headers: { Location: consent.toString(), "Cache-Control": "no-store" } });
});

/** POST /oauth/token (form-urlencoded): `authorization_code` with PKCE, or `refresh_token` (rotated every time). */
export const tokenHttp = httpAction(async (ctx, request) => {
  if (!issuer()) return notFound();
  const text = await readBody(request);
  if (text === null) return oauthError("invalid_request", "corpo grande demais", 413);
  const form = new URLSearchParams(text);
  const grantType = form.get("grant_type");
  const clientId = form.get("client_id") ?? "";
  if (!clientId) return oauthError("invalid_client", "client_id ausente", 401);
  const resource = form.get("resource") ?? undefined;

  const accessToken = newAccessToken();
  const refreshToken = newRefreshToken();
  let result;
  if (grantType === "authorization_code") {
    const code = form.get("code");
    const redirectUri = form.get("redirect_uri");
    const verifier = form.get("code_verifier");
    if (!code || !redirectUri) return oauthError("invalid_request", "code e redirect_uri são obrigatórios");
    if (!isValidCodeVerifier(verifier)) return oauthError("invalid_request", "code_verifier (PKCE) ausente ou inválido");
    result = await ctx.runMutation(internal.oauth.redeemAuthorizationCode, {
      codeHash: await hashToken(code),
      clientId,
      redirectUri,
      verifierChallenge: await s256(verifier),
      resource,
      accessTokenHash: await hashToken(accessToken),
      refreshTokenHash: await hashToken(refreshToken),
    });
  } else if (grantType === "refresh_token") {
    const presented = form.get("refresh_token");
    if (!presented) return oauthError("invalid_request", "refresh_token ausente");
    result = await ctx.runMutation(internal.oauth.refreshGrant, {
      refreshTokenHash: await hashToken(presented),
      clientId,
      resource,
      newAccessTokenHash: await hashToken(accessToken),
      newRefreshTokenHash: await hashToken(refreshToken),
    });
  } else {
    return oauthError("unsupported_grant_type", "use authorization_code ou refresh_token");
  }
  if (!result.ok) return oauthError(result.error, result.description);
  return json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: result.expiresIn,
    refresh_token: refreshToken,
    scope: result.scope,
  });
});
