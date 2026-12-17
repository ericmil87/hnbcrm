/**
 * The remote MCP server as one fetch-style handler: `(Request) => Promise<Response>`. It runs the same way under node:http
 * (http.ts adapts it), a Vercel function, or any other host that speaks web-standard Request/Response, so the hosting choice
 * does not change the security checks. Stateless: every POST builds a fresh server + transport bound to the caller's key.
 */
import "./httpMode.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createServer } from "./index.js";
import { KeyCheck, apiKeyFromHeaders, bearerChallenge, jsonRpcError, originAllowed, type HttpConfig } from "./httpCore.js";

export type McpHandlerConfig = Pick<HttpConfig, "apiUrl" | "path" | "allowedOrigins" | "maxBodyBytes" | "resourceMetadataUrl">;

export interface McpHandlerDeps {
  version: string;
  keyCheck?: Pick<KeyCheck, "check">;
}

class BodyTooLarge extends Error {}

function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

function reply(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
}

async function readJsonBody(request: Request, limit: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLarge();
  if (!request.body) throw new SyntaxError("Empty body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export { headerRecord };

export function createMcpHandler(config: McpHandlerConfig, deps: McpHandlerDeps) {
  const keyCheck = deps.keyCheck ?? new KeyCheck(config.apiUrl);
  const unauthorized = (description: string) =>
    reply(401, jsonRpcError(-32001, description), { "WWW-Authenticate": bearerChallenge(config.resourceMetadataUrl) });

  return async function handleMcpRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz" && request.method === "GET") return reply(200, JSON.stringify({ ok: true, version: deps.version }));
    if (url.pathname !== config.path) return reply(404, jsonRpcError(-32000, "Not found"));
    if (!originAllowed(request.headers.get("origin") ?? undefined, config.allowedOrigins)) {
      return reply(403, jsonRpcError(-32000, "Origin not allowed"));
    }
    // Stateless server: no SSE stream to resume and no session to delete.
    if (request.method !== "POST") return reply(405, jsonRpcError(-32000, "Method not allowed"), { Allow: "POST" });

    const key = apiKeyFromHeaders(headerRecord(request.headers));
    if (!key) return unauthorized("Missing API key: send Authorization: Bearer <HNBCRM API key>");
    const verdict = await keyCheck.check(key);
    if (verdict === "invalid") return unauthorized("Invalid or revoked API key");
    if (verdict === "unavailable") return reply(503, jsonRpcError(-32000, "HNBCRM API unavailable, try again"), { "Retry-After": "5" });

    let body: unknown;
    try {
      body = await readJsonBody(request, config.maxBodyBytes);
    } catch (e) {
      if (e instanceof BodyTooLarge) return reply(413, jsonRpcError(-32000, "Request body too large"));
      return reply(400, jsonRpcError(-32700, "Parse error"));
    }

    const mcp = createServer(config.apiUrl, key);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await mcp.connect(transport);
      return await transport.handleRequest(request, { parsedBody: body });
    } catch {
      // Never echo internals (or the key) back; the tools already turn API errors into tool results.
      return reply(500, jsonRpcError(-32603, "Internal error"));
    } finally {
      // JSON response mode: the Response body is complete before handleRequest resolves, so closing here is safe.
      void transport.close();
      void mcp.close();
    }
  };
}
