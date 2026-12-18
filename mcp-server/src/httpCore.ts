/**
 * Pure pieces of the remote (Streamable HTTP) MCP server, kept free of the MCP SDK so the root test suite can import them
 * (the CI installs only the root). http.ts wires them to node:http and the SDK transport.
 */
import { createHash } from "node:crypto";

type Env = Record<string, string | undefined>;
type Headers = Record<string, string | string[] | undefined>;

export const DEFAULT_PORT = 8787;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_MCP_PATH = "/mcp";
/** A 16 MB upload travels as ~21.4 MB of base64 inside the JSON-RPC body. */
export const DEFAULT_MAX_BODY_BYTES = 24 * 1024 * 1024;
/** How long a key that /api/v1/me accepted is trusted without asking again. */
export const KEY_CHECK_TTL_MS = 60_000;
const KEY_CACHE_MAX = 1000;

export interface HttpConfig {
  apiUrl: string;
  host: string;
  port: number;
  path: string;
  /** Browser origins allowed to call the server. Empty = any request carrying an Origin header is refused. */
  allowedOrigins: string[];
  maxBodyBytes: number;
  /**
   * Where the OAuth protected-resource metadata (RFC 9728) lives. When set, every 401 points to it in WWW-Authenticate,
   * which is how Claude and ChatGPT find the sign-in server. Unset = API key only (no OAuth yet).
   */
  resourceMetadataUrl?: string;
}

export class HttpConfigError extends Error {}

function isLoopback(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function httpConfigFromEnv(env: Env): HttpConfig {
  const apiUrl = env.HNBCRM_API_URL?.trim().replace(/\/+$/, "");
  if (!apiUrl) throw new HttpConfigError("Missing required environment variable: HNBCRM_API_URL");
  let parsed: URL;
  try {
    parsed = new URL(apiUrl);
  } catch {
    throw new HttpConfigError("HNBCRM_API_URL is not a valid URL");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback(parsed.hostname))) {
    throw new HttpConfigError("HNBCRM_API_URL must be https:// (http:// only for localhost)");
  }
  // In the remote server the "local disk" is the host's, shared by every caller: reading files from it is never allowed.
  if (env.HNBCRM_UPLOAD_DIR?.trim()) {
    throw new HttpConfigError("HNBCRM_UPLOAD_DIR is not allowed in the HTTP server: uploads must come as base64");
  }
  const port = Number(env.PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpConfigError("PORT must be an integer between 1 and 65535");
  const path = env.HNBCRM_MCP_PATH?.trim() || DEFAULT_MCP_PATH;
  if (!path.startsWith("/")) throw new HttpConfigError("HNBCRM_MCP_PATH must start with /");
  const allowedOrigins = (env.HNBCRM_MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  const resourceMetadataUrl = env.HNBCRM_MCP_RESOURCE_METADATA_URL?.trim() || undefined;
  if (resourceMetadataUrl) {
    let meta: URL;
    try {
      meta = new URL(resourceMetadataUrl);
    } catch {
      throw new HttpConfigError("HNBCRM_MCP_RESOURCE_METADATA_URL is not a valid URL");
    }
    if (meta.protocol !== "https:" && !(meta.protocol === "http:" && isLoopback(meta.hostname))) {
      throw new HttpConfigError("HNBCRM_MCP_RESOURCE_METADATA_URL must be https:// (http:// only for localhost)");
    }
    // It goes inside a quoted header parameter: refuse anything that could break out of the quotes.
    if (/["\\\s]/.test(resourceMetadataUrl)) throw new HttpConfigError("HNBCRM_MCP_RESOURCE_METADATA_URL has invalid characters");
  }
  return {
    apiUrl,
    host: env.HOST?.trim() || DEFAULT_HOST,
    port,
    path,
    allowedOrigins,
    maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
    resourceMetadataUrl,
  };
}

function header(headers: Headers, name: string): string | undefined {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

/** The caller's HNBCRM API key: `Authorization: Bearer <key>` (what MCP clients send) or `X-API-Key: <key>`. */
export function apiKeyFromHeaders(headers: Headers): string | undefined {
  const auth = header(headers, "authorization");
  const bearer = auth && /^Bearer\s+(\S+)\s*$/i.exec(auth)?.[1];
  const key = bearer || header(headers, "x-api-key")?.trim();
  return key && key.length <= 512 ? key : undefined;
}

/** Requests without Origin (server-to-server MCP clients) pass; a browser Origin must be in the allow list. */
export function originAllowed(origin: string | undefined, allowed: string[]): boolean {
  if (!origin) return true;
  return allowed.includes(origin.replace(/\/+$/, ""));
}

export type KeyCheckResult = "ok" | "invalid" | "unavailable";

/**
 * Checks a key against GET /api/v1/me and remembers accepted keys (by SHA-256, never the key itself) for a minute, so an
 * invalid key gets a real HTTP 401 (what clients need to start an auth flow) without one extra API call per MCP request.
 */
export class KeyCheck {
  private cache = new Map<string, number>();

  constructor(
    private apiUrl: string,
    private fetchImpl: typeof fetch = fetch,
    private now: () => number = Date.now,
  ) {}

  async check(key: string): Promise<KeyCheckResult> {
    const id = createHash("sha256").update(key).digest("hex");
    const until = this.cache.get(id);
    if (until !== undefined && until > this.now()) return "ok";
    this.cache.delete(id);
    let status: number;
    try {
      const res = await this.fetchImpl(`${this.apiUrl}/api/v1/me`, { headers: { "X-API-Key": key } });
      status = res.status;
      await res.body?.cancel();
    } catch {
      return "unavailable";
    }
    if (status === 401 || status === 403) return "invalid";
    if (status < 200 || status >= 300) return "unavailable";
    if (this.cache.size >= KEY_CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(id, this.now() + KEY_CHECK_TTL_MS);
    return "ok";
  }
}

/** WWW-Authenticate value for a 401. With OAuth metadata configured, it carries the `resource_metadata` pointer clients need. */
export function bearerChallenge(resourceMetadataUrl?: string): string {
  const base = 'Bearer realm="hnbcrm", error="invalid_token"';
  return resourceMetadataUrl ? `${base}, resource_metadata="${resourceMetadataUrl}"` : base;
}

/** JSON-RPC error body for refusals that happen before the MCP transport sees the request. */
export function jsonRpcError(code: number, message: string) {
  return JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });
}
