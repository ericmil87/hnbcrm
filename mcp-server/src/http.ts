#!/usr/bin/env node
/**
 * Remote MCP server (Streamable HTTP, stateless). Each caller authenticates with its own HNBCRM API key
 * (`Authorization: Bearer <key>`); every POST builds a fresh server + transport bound to that key, so no state or key is
 * shared between callers. Configuration: HNBCRM_API_URL (required), HOST, PORT, HNBCRM_MCP_PATH,
 * HNBCRM_MCP_ALLOWED_ORIGINS, plus the same HNBCRM_TIMEOUT_MS / HNBCRM_READ_ONLY / HNBCRM_MAX_WRITES_PER_MINUTE as stdio.
 * Run it behind HTTPS (reverse proxy or platform TLS).
 */
import "./httpMode.js";
import { createServer as createNodeServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./index.js";
import { HttpConfigError, KeyCheck, apiKeyFromHeaders, httpConfigFromEnv, jsonRpcError, originAllowed, type HttpConfig } from "./httpCore.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

class BodyTooLarge extends Error {}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function send(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(body);
}

export function startHttpServer(config: HttpConfig) {
  const keyCheck = new KeyCheck(config.apiUrl);

  const server = createNodeServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz" && req.method === "GET") return send(res, 200, JSON.stringify({ ok: true, version }));
    if (url.pathname !== config.path) return send(res, 404, jsonRpcError(-32000, "Not found"));
    if (!originAllowed(req.headers.origin, config.allowedOrigins)) return send(res, 403, jsonRpcError(-32000, "Origin not allowed"));
    // Stateless server: no SSE stream to resume and no session to delete.
    if (req.method !== "POST") return send(res, 405, jsonRpcError(-32000, "Method not allowed"), { Allow: "POST" });

    const key = apiKeyFromHeaders(req.headers);
    const unauthorized = { "WWW-Authenticate": 'Bearer realm="hnbcrm", error="invalid_token"' };
    if (!key) return send(res, 401, jsonRpcError(-32001, "Missing API key: send Authorization: Bearer <HNBCRM API key>"), unauthorized);
    const verdict = await keyCheck.check(key);
    if (verdict === "invalid") return send(res, 401, jsonRpcError(-32001, "Invalid or revoked API key"), unauthorized);
    if (verdict === "unavailable") return send(res, 503, jsonRpcError(-32000, "HNBCRM API unavailable, try again"), { "Retry-After": "5" });

    let body: unknown;
    try {
      body = await readJsonBody(req, config.maxBodyBytes);
    } catch (e) {
      if (e instanceof BodyTooLarge) return send(res, 413, jsonRpcError(-32000, "Request body too large"));
      return send(res, 400, jsonRpcError(-32700, "Parse error"));
    }

    const mcp = createServer(config.apiUrl, key);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      // Never echo internals (or the key) back; the tools already turn API errors into tool results.
      send(res, 500, jsonRpcError(-32603, "Internal error"));
    }
  });

  // A slow or stuck client must not hold a socket forever.
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  server.listen(config.port, config.host, () => {
    console.error(`hnbcrm-mcp ${version} (HTTP) listening on http://${config.host}:${config.port}${config.path}`);
  });
  return server;
}

try {
  startHttpServer(httpConfigFromEnv(process.env));
} catch (e) {
  console.error(e instanceof HttpConfigError ? e.message : "Fatal error starting the HTTP server");
  process.exit(1);
}
