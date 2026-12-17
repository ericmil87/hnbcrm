import { describe, expect, it } from "vitest";
import type { KeyCheckResult } from "../mcp-server/src/httpCore";
import { createMcpHandler } from "../mcp-server/src/webHandler";

const API = "https://api.hnbcrm.example";
const MCP = "https://mcp.hnbcrm.example/mcp";
const ACCEPT = "application/json, text/event-stream";

function handler(verdicts: Record<string, KeyCheckResult> = { good: "ok" }, extra: { resourceMetadataUrl?: string; allowedOrigins?: string[] } = {}) {
  const checked: string[] = [];
  const handle = createMcpHandler(
    { apiUrl: API, path: "/mcp", allowedOrigins: extra.allowedOrigins ?? [], maxBodyBytes: 4096, resourceMetadataUrl: extra.resourceMetadataUrl },
    {
      version: "9.9.9",
      keyCheck: {
        check: async (key: string) => {
          checked.push(key);
          return verdicts[key] ?? "invalid";
        },
      },
    },
  );
  return { handle, checked };
}

function rpc(method: string, params: unknown = {}, headers: Record<string, string> = { Authorization: "Bearer good" }) {
  return new Request(MCP, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: ACCEPT, ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

const INIT = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };

describe("remote MCP web handler: refusals before the MCP transport", () => {
  it("answers the health check without a key", async () => {
    const ok = await handler().handle(new Request("https://mcp.hnbcrm.example/healthz"));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, version: "9.9.9" });
  });

  it("404s other paths and 405s anything but POST", async () => {
    const { handle } = handler();
    expect((await handle(new Request("https://mcp.hnbcrm.example/other", { method: "POST" }))).status).toBe(404);
    const get = await handle(new Request(MCP));
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });

  it("refuses a browser origin that is not on the list, and lets listed ones through", async () => {
    expect((await handler().handle(rpc("tools/list", {}, { Authorization: "Bearer good", Origin: "https://evil.example" }))).status).toBe(403);
    const listed = handler({ good: "ok" }, { allowedOrigins: ["https://claude.ai"] });
    expect((await listed.handle(rpc("tools/list", {}, { Authorization: "Bearer good", Origin: "https://claude.ai" }))).status).toBe(200);
  });

  it("401s a missing or bad key with a Bearer challenge, before reading the body", async () => {
    const { handle, checked } = handler();
    const missing = await handle(rpc("tools/list", {}, {}));
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe('Bearer realm="hnbcrm", error="invalid_token"');
    expect(checked).toEqual([]);
    const bad = await handle(rpc("tools/list", {}, { Authorization: "Bearer nope" }));
    expect(bad.status).toBe(401);
    expect(checked).toEqual(["nope"]);
    // Never echo the key back.
    expect(await bad.text()).not.toContain("nope");
  });

  it("points the 401 to the OAuth metadata when it is configured", async () => {
    const meta = "https://hnbcrm.example/.well-known/oauth-protected-resource/mcp";
    const res = await handler({}, { resourceMetadataUrl: meta }).handle(rpc("tools/list", {}, {}));
    expect(res.headers.get("www-authenticate")).toBe(`Bearer realm="hnbcrm", error="invalid_token", resource_metadata="${meta}"`);
  });

  it("503s with Retry-After when the HNBCRM API cannot confirm the key", async () => {
    const res = await handler({ good: "unavailable" }).handle(rpc("tools/list"));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
  });

  it("413s a body over the limit and 400s one that is not JSON", async () => {
    const { handle } = handler();
    const big = new Request(MCP, {
      method: "POST",
      headers: { Authorization: "Bearer good", "Content-Type": "application/json", Accept: ACCEPT },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(5000) } }),
    });
    expect((await handle(big)).status).toBe(413);
    const junk = new Request(MCP, { method: "POST", headers: { Authorization: "Bearer good", Accept: ACCEPT }, body: "{not json" });
    expect((await handle(junk)).status).toBe(400);
  });
});

describe("remote MCP web handler: MCP over HTTP", () => {
  it("initializes statelessly (no session id) and lists every tool", async () => {
    const { handle } = handler();
    const init = await handle(rpc("initialize", INIT));
    expect(init.status).toBe(200);
    expect(init.headers.get("mcp-session-id")).toBeNull();
    const initBody = await init.json();
    expect(initBody.result.serverInfo.name).toBeTruthy();

    const list = await handle(rpc("tools/list"));
    expect(list.status).toBe(200);
    const { result } = await list.json();
    expect(result.tools.length).toBeGreaterThanOrEqual(100);
    expect(new Set(result.tools.map((t: { name: string }) => t.name)).size).toBe(result.tools.length);
  });

  it("asks the key check on every request, so a revoked key stops working once KeyCheck forgets it", async () => {
    const verdicts: Record<string, KeyCheckResult> = { good: "ok" };
    const { handle } = handler(verdicts);
    expect((await handle(rpc("tools/list"))).status).toBe(200);
    verdicts.good = "invalid";
    expect((await handle(rpc("tools/list"))).status).toBe(401);
  });
});
