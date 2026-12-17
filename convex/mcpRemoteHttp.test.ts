import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOST,
  DEFAULT_MCP_PATH,
  DEFAULT_PORT,
  HttpConfigError,
  KeyCheck,
  KEY_CHECK_TTL_MS,
  apiKeyFromHeaders,
  bearerChallenge,
  httpConfigFromEnv,
  originAllowed,
} from "../mcp-server/src/httpCore";

describe("remote MCP: config", () => {
  it("defaults to loopback, port 8787 and /mcp", () => {
    const c = httpConfigFromEnv({ HNBCRM_API_URL: "https://example.convex.site/" });
    expect(c).toMatchObject({ apiUrl: "https://example.convex.site", host: DEFAULT_HOST, port: DEFAULT_PORT, path: DEFAULT_MCP_PATH, allowedOrigins: [] });
    expect(DEFAULT_HOST).toBe("127.0.0.1");
  });

  it("requires an https API URL (http only for localhost)", () => {
    expect(() => httpConfigFromEnv({})).toThrow(HttpConfigError);
    expect(() => httpConfigFromEnv({ HNBCRM_API_URL: "http://example.com" })).toThrow(/https/);
    expect(() => httpConfigFromEnv({ HNBCRM_API_URL: "not a url" })).toThrow(HttpConfigError);
    expect(httpConfigFromEnv({ HNBCRM_API_URL: "http://127.0.0.1:3210" }).apiUrl).toBe("http://127.0.0.1:3210");
  });

  it("never lets the remote server read the host's disk for uploads", () => {
    expect(() => httpConfigFromEnv({ HNBCRM_API_URL: "https://x.convex.site", HNBCRM_UPLOAD_DIR: "/srv" })).toThrow(/HNBCRM_UPLOAD_DIR/);
  });

  it("parses port, path and the origin allow list", () => {
    const c = httpConfigFromEnv({
      HNBCRM_API_URL: "https://x.convex.site",
      PORT: "9000",
      HNBCRM_MCP_PATH: "/agents/mcp",
      HNBCRM_MCP_ALLOWED_ORIGINS: "https://a.example, https://b.example/",
    });
    expect(c).toMatchObject({ port: 9000, path: "/agents/mcp", allowedOrigins: ["https://a.example", "https://b.example"] });
    expect(() => httpConfigFromEnv({ HNBCRM_API_URL: "https://x.convex.site", PORT: "abc" })).toThrow(/PORT/);
    expect(() => httpConfigFromEnv({ HNBCRM_API_URL: "https://x.convex.site", HNBCRM_MCP_PATH: "mcp" })).toThrow(/HNBCRM_MCP_PATH/);
  });
});

describe("remote MCP: request checks", () => {
  it("reads the key from Bearer or X-API-Key", () => {
    expect(apiKeyFromHeaders({ authorization: "Bearer abc123" })).toBe("abc123");
    expect(apiKeyFromHeaders({ authorization: "bearer abc123 " })).toBe("abc123");
    expect(apiKeyFromHeaders({ "x-api-key": "k2" })).toBe("k2");
    expect(apiKeyFromHeaders({ authorization: "Basic Zm9v" })).toBeUndefined();
    expect(apiKeyFromHeaders({})).toBeUndefined();
    expect(apiKeyFromHeaders({ "x-api-key": "x".repeat(600) })).toBeUndefined();
  });

  it("refuses browser origins that are not allowed (DNS rebinding)", () => {
    expect(originAllowed(undefined, [])).toBe(true);
    expect(originAllowed("https://evil.example", [])).toBe(false);
    expect(originAllowed("https://a.example/", ["https://a.example"])).toBe(true);
  });
});

describe("remote MCP: key check", () => {
  function fakeFetch(status: number) {
    const calls: string[] = [];
    const impl = (async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push(`${url} ${init?.headers?.["X-API-Key"]}`);
      return new Response("{}", { status });
    }) as unknown as typeof fetch;
    return { impl, calls };
  }

  it("accepts a key /me accepts and caches it for a minute", async () => {
    let now = 1_000;
    const f = fakeFetch(200);
    const check = new KeyCheck("https://x.convex.site", f.impl, () => now);
    expect(await check.check("good")).toBe("ok");
    expect(await check.check("good")).toBe("ok");
    expect(f.calls).toEqual(["https://x.convex.site/api/v1/me good"]);
    now += KEY_CHECK_TTL_MS + 1;
    expect(await check.check("good")).toBe("ok");
    expect(f.calls).toHaveLength(2);
  });

  it("does not cache refused keys, and tells refusal from outage", async () => {
    const refused = fakeFetch(401);
    const check = new KeyCheck("https://x.convex.site", refused.impl);
    expect(await check.check("bad")).toBe("invalid");
    expect(await check.check("bad")).toBe("invalid");
    expect(refused.calls).toHaveLength(2);
    expect(await new KeyCheck("https://x", fakeFetch(500).impl).check("k")).toBe("unavailable");
    const throwing = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect(await new KeyCheck("https://x", throwing).check("k")).toBe("unavailable");
  });
});

describe("remote MCP: OAuth discovery pointer", () => {
  const base = { HNBCRM_API_URL: "https://example.convex.site" };

  it("is off by default and the 401 challenge carries no pointer", () => {
    expect(httpConfigFromEnv(base).resourceMetadataUrl).toBeUndefined();
    expect(bearerChallenge()).toBe('Bearer realm="hnbcrm", error="invalid_token"');
  });

  it("points 401s to the protected-resource metadata when configured", () => {
    const url = "https://hnbcrm.example/.well-known/oauth-protected-resource/mcp";
    expect(httpConfigFromEnv({ ...base, HNBCRM_MCP_RESOURCE_METADATA_URL: url }).resourceMetadataUrl).toBe(url);
    expect(bearerChallenge(url)).toBe(`Bearer realm="hnbcrm", error="invalid_token", resource_metadata="${url}"`);
  });

  it("refuses a metadata URL that is not https or could break the header", () => {
    for (const bad of ["http://hnbcrm.example/meta", "not a url", 'https://hnbcrm.example/a"b', "https://hnbcrm.example/a\\b"]) {
      expect(() => httpConfigFromEnv({ ...base, HNBCRM_MCP_RESOURCE_METADATA_URL: bad })).toThrow(HttpConfigError);
    }
    expect(httpConfigFromEnv({ ...base, HNBCRM_MCP_RESOURCE_METADATA_URL: "http://localhost:3000/meta" }).resourceMetadataUrl).toBe(
      "http://localhost:3000/meta",
    );
  });
});

describe("remote MCP: wiring guards", () => {
  const http = readFileSync(new URL("../mcp-server/src/http.ts", import.meta.url), "utf8");
  const web = readFileSync(new URL("../mcp-server/src/webHandler.ts", import.meta.url), "utf8");
  const index = readFileSync(new URL("../mcp-server/src/index.ts", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../mcp-server/package.json", import.meta.url), "utf8"));

  it("sets HTTP mode before index.ts can auto-start the stdio server", () => {
    for (const src of [http, web]) {
      const firstImport = src.split("\n").find((l) => l.startsWith("import "));
      expect(firstImport).toBe('import "./httpMode.js";');
    }
    expect(index).toMatch(/if \(process\.env\.HNBCRM_API_URL && !process\.env\.HNBCRM_MCP_HTTP\)/);
  });

  it("is stateless and builds one server per request with the caller's own key", () => {
    expect(web).toMatch(/sessionIdGenerator: undefined/);
    expect(web).toMatch(/createServer\(config\.apiUrl, key\)/);
    expect(web).toMatch(/WWW-Authenticate/);
  });

  it("keeps node:http as a thin adapter over the one handler", () => {
    expect(http).toMatch(/createMcpHandler\(config, \{ version \}\)/);
    expect(http).not.toMatch(/createServer\(config\.apiUrl/);
    // The request URL is never built from the client's Host header.
    expect(http).toMatch(/new URL\(req\.url \?\? "\/", "http:\/\/localhost"\)/);
  });

  it("ships as a second bin without changing the published files", () => {
    expect(pkg.bin).toMatchObject({ "hnbcrm-mcp": "dist/index.js", "hnbcrm-mcp-http": "dist/http.js" });
  });
});
