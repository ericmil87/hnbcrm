#!/usr/bin/env node
/**
 * Remote MCP server (Streamable HTTP, stateless) on node:http. All the logic lives in webHandler.ts; this file only turns
 * node's request into a web Request and writes the Response back. Each caller authenticates with its own HNBCRM API key
 * (`Authorization: Bearer <key>`). Configuration: HNBCRM_API_URL (required), HOST, PORT, HNBCRM_MCP_PATH,
 * HNBCRM_MCP_ALLOWED_ORIGINS, HNBCRM_MCP_RESOURCE_METADATA_URL, plus the same HNBCRM_TIMEOUT_MS / HNBCRM_READ_ONLY /
 * HNBCRM_MAX_WRITES_PER_MINUTE as stdio. Run it behind HTTPS (reverse proxy or platform TLS).
 */
import "./httpMode.js";
import { createServer as createNodeServer, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { HttpConfigError, httpConfigFromEnv, jsonRpcError, type HttpConfig } from "./httpCore.js";
import { createMcpHandler, headerRecord } from "./webHandler.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

function toWebRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  // Only the path matters to the handler; never build the URL from the client's Host header.
  return new Request(new URL(req.url ?? "/", "http://localhost"), {
    method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
    signal,
    // Node needs this to send a streamed body.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

export function startHttpServer(config: HttpConfig) {
  const handle = createMcpHandler(config, { version });

  const server = createNodeServer(async (req, res) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const response = await handle(toWebRequest(req, abort.signal));
      res.writeHead(response.status, headerRecord(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(jsonRpcError(-32603, "Internal error"));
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
