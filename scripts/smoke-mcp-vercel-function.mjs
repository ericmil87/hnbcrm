// Smoke test of the Vercel function for the remote MCP server (api/mcp.js), run in CI after mcp-server is built.
// It talks to a fake HNBCRM API on 127.0.0.1 that accepts only the key "good"; no real backend is ever called.
import { createServer } from "node:http";
import assert from "node:assert/strict";

const mod = await import("../api/mcp.js");
const { buildHandler, toPublicPath, GET, POST, MCP_PUBLIC_PATH, VERCEL_MAX_BODY_BYTES } = mod;
assert.equal(MCP_PUBLIC_PATH, "/mcp");
assert.ok(VERCEL_MAX_BODY_BYTES < 4.5 * 1024 * 1024, "must stay under Vercel's 4.5 MB body limit");

// 1. Without HNBCRM_API_URL the function never builds a handler and answers 503.
delete process.env.HNBCRM_API_URL;
assert.equal(buildHandler({}), null);
assert.equal(buildHandler({ HNBCRM_API_URL: "http://example.com" }), null, "plain http to a public host is refused");
assert.equal((await POST(new Request("https://hnbcrm.com/api/mcp", { method: "POST", body: "{}" }))).status, 503);
assert.equal(typeof GET, "function");

// 2. /api/mcp is served as /mcp; other paths are left alone.
assert.equal(new URL(toPublicPath(new Request("https://hnbcrm.com/api/mcp?x=1")).url).pathname, "/mcp");
assert.equal(new URL(toPublicPath(new Request("https://hnbcrm.com/other")).url).pathname, "/other");

// 3. With a (fake) API the handler behaves like the hnbcrm-mcp-http command.
const api = createServer((req, res) => {
  const ok = req.headers["x-api-key"] === "good";
  res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
  res.end(ok ? JSON.stringify({ agent: { name: "Smoke" }, organization: { name: "Demo" } }) : JSON.stringify({ error: "Invalid API key" }));
}).listen(0, "127.0.0.1");
await new Promise((r) => api.once("listening", r));
const apiUrl = `http://127.0.0.1:${api.address().port}`;

try {
  const handler = buildHandler({ HNBCRM_API_URL: apiUrl, HNBCRM_MCP_RESOURCE_METADATA_URL: "https://hnbcrm.com/.well-known/oauth-protected-resource" });
  assert.ok(handler, "handler builds with a loopback API URL");
  const call = (init, key) =>
    handler(
      toPublicPath(
        new Request("https://hnbcrm.com/api/mcp", {
          method: "POST",
          ...init,
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(key ? { Authorization: `Bearer ${key}` } : {}), ...init?.headers },
        }),
      ),
    );
  const rpc = (method, id, params = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

  const noKey = await call({ body: rpc("tools/list", 1) });
  assert.equal(noKey.status, 401);
  assert.match(noKey.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/hnbcrm\.com\/\.well-known\/oauth-protected-resource"/);
  assert.equal((await call({ body: rpc("tools/list", 1) }, "bad")).status, 401);
  assert.equal((await handler(new Request("https://hnbcrm.com/mcp", { method: "GET" }))).status, 405);

  const init = await call(
    { body: rpc("initialize", 1, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } }) },
    "good",
  );
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("mcp-session-id"), null, "stateless: no session id");
  const list = await call({ body: rpc("tools/list", 2) }, "good");
  assert.equal(list.status, 200);
  const tools = (await list.json()).result.tools;
  assert.ok(tools.length >= 100, `expected 100+ tools, got ${tools.length}`);
  console.log(`api/mcp.js OK: 503 without config, 401 with OAuth pointer, ${tools.length} tools with a valid key`);
} finally {
  api.close();
}
