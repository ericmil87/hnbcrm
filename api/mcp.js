/**
 * Vercel Function for the remote MCP server at https://<site>/mcp (vercel.json rewrites /mcp here).
 *
 * It runs the very same handler as the `hnbcrm-mcp-http` command (mcp-server/src/webHandler.ts): API key or OAuth token
 * checked against /api/v1/me on every request, stateless, one server per request. mcp-server/dist is built by the
 * installCommand in vercel.json, because the root install does not include the MCP SDK.
 *
 * Environment (Vercel project settings):
 * - HNBCRM_API_URL (required): https URL of the Convex HTTP API (the *.convex.site of the deployment).
 * - HNBCRM_MCP_RESOURCE_METADATA_URL (optional): https URL of the OAuth protected-resource metadata. Set it once the
 *   OAuth endpoints are deployed, so every 401 points clients to the sign-in.
 * - HNBCRM_MCP_ALLOWED_ORIGINS, HNBCRM_READ_ONLY, HNBCRM_MAX_WRITES_PER_MINUTE, HNBCRM_TIMEOUT_MS: as in the README.
 * Without HNBCRM_API_URL every request gets 503, so a preview without the variable never talks to any backend.
 */
import { createRequire } from "node:module";
import { HttpConfigError, httpConfigFromEnv, jsonRpcError } from "../mcp-server/dist/httpCore.js";
import { createMcpHandler } from "../mcp-server/dist/webHandler.js";

const { version } = createRequire(import.meta.url)("../mcp-server/package.json");

/** Public path of the endpoint. The rewrite delivers it as /api/mcp; both are served as this one. */
export const MCP_PUBLIC_PATH = "/mcp";
/** Vercel refuses function bodies above 4.5 MB before our code runs; say it ourselves a little earlier. */
export const VERCEL_MAX_BODY_BYTES = 4 * 1024 * 1024;

let handler;

function notConfigured() {
  return new Response(jsonRpcError(-32000, "MCP server not configured"), {
    status: 503,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** Builds the handler from the environment once per instance; `null` when the environment is incomplete. */
export function buildHandler(env = process.env) {
  if (!env.HNBCRM_API_URL?.trim()) return null;
  try {
    const config = httpConfigFromEnv({ ...env, HNBCRM_MCP_PATH: MCP_PUBLIC_PATH });
    return createMcpHandler({ ...config, maxBodyBytes: Math.min(config.maxBodyBytes, VERCEL_MAX_BODY_BYTES) }, { version });
  } catch (e) {
    if (e instanceof HttpConfigError) return null;
    throw e;
  }
}

/** Serves /api/mcp as /mcp, so the handler sees one path whichever way the request arrived. */
export function toPublicPath(request) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/mcp") return request;
  url.pathname = MCP_PUBLIC_PATH;
  return new Request(url, request);
}

async function handle(request) {
  if (handler === undefined) handler = buildHandler();
  if (!handler) return notConfigured();
  return handler(toPublicPath(request));
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
