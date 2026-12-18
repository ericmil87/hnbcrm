// @vitest-environment node
// O servidor MCP remoto roda como função da Vercel em hnbcrm.com/mcp (api/mcp.js), com o mesmo tratamento de pedidos do comando
// hnbcrm-mcp-http (mcp-server/src/webHandler.ts). O login OAuth mora no backend Convex de PRODUÇÃO e o vercel.json repassa os
// caminhos de descoberta e de login para lá. A Vercel aplica os rewrites em ordem e o primeiro que casa vence, então todos
// precisam vir antes do rewrite genérico que entrega o app (spa-fallback). O comportamento da função é testado no CI por
// scripts/smoke-mcp-vercel-function.mjs, depois do build do mcp-server (dist não é versionado).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");
const vercel = JSON.parse(read("vercel.json")) as {
  installCommand?: string;
  rewrites: { source: string; destination: string }[];
};

const PROD_SITE = "https://careful-anaconda-127.convex.site";
const OAUTH_PATHS = [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/oauth/register",
  "/oauth/authorize",
  "/oauth/token",
];

function firstRewrite(path: string) {
  return vercel.rewrites.find((rw) => new RegExp(`^${rw.source.replace(/:[a-z]+\(/gi, "(")}$`).test(path));
}

describe("vercel.json: MCP remoto em hnbcrm.com/mcp", () => {
  it("/mcp vai para a função, antes do app", () => {
    expect(firstRewrite("/mcp")?.destination).toBe("/api/mcp");
  });

  it.each(OAUTH_PATHS)("%s vai para o backend de PRODUÇÃO, antes do app", (path) => {
    expect(firstRewrite(path)?.destination).toBe(`${PROD_SITE}${path}`);
  });

  it("a tela de consentimento fica no app (não é repassada ao backend)", () => {
    expect(firstRewrite("/oauth/consentir")?.destination).toBe("/spa-fallback.html");
  });

  it("o backend de destino é o de PRODUÇÃO descrito no CLAUDE.md, nunca o de DEV", () => {
    expect(read("CLAUDE.md")).toMatch(/PROD `careful-anaconda-127`/);
    for (const rw of vercel.rewrites.filter((r) => r.destination.includes(".convex."))) {
      expect(rw.destination.startsWith(`${PROD_SITE}/`), rw.source).toBe(true);
    }
  });

  it("a instalação da Vercel compila o mcp-server, de que a função depende", () => {
    // Keeps the root and mcp-server installs that the Convex deploy's typecheck needs (ops-dev-prod.md).
    expect(vercel.installCommand).toMatch(/^npm install && npm install --prefix mcp-server && /);
    expect(vercel.installCommand).toContain("npm run build --prefix mcp-server");
  });
});

describe("api/mcp.js: a função usa o mesmo tratamento do servidor HTTP", () => {
  const fn = read("api/mcp.js");

  it("importa o handler compilado do mcp-server, que existe na fonte", () => {
    expect(fn).toContain('from "../mcp-server/dist/webHandler.js"');
    expect(fn).toContain('from "../mcp-server/dist/httpCore.js"');
    expect(existsSync(resolve(root, "mcp-server/src/webHandler.ts"))).toBe(true);
    const core = read("mcp-server/src/httpCore.ts");
    for (const name of ["HttpConfigError", "httpConfigFromEnv", "jsonRpcError"]) expect(core).toMatch(new RegExp(`export (class|function|const) ${name}\\b`));
    expect(read("mcp-server/src/webHandler.ts")).toMatch(/export function createMcpHandler\b/);
  });

  it("sem HNBCRM_API_URL não monta o handler (prévia sem variável nunca fala com backend)", () => {
    expect(fn).toMatch(/if \(!env\.HNBCRM_API_URL\?\.trim\(\)\) return null;/);
    expect(fn).toContain("MCP server not configured");
  });

  it("serve sempre como /mcp e respeita o limite de corpo da Vercel", () => {
    expect(fn).toContain('HNBCRM_MCP_PATH: MCP_PUBLIC_PATH');
    expect(fn).toMatch(/Math\.min\(config\.maxBodyBytes, VERCEL_MAX_BODY_BYTES\)/);
    for (const m of ["GET", "POST", "DELETE", "OPTIONS"]) expect(fn).toContain(`export const ${m} = handle;`);
  });

  it("o CI roda a fumaça da função depois de compilar o mcp-server", () => {
    const ci = read(".github/workflows/ci.yml");
    const build = ci.indexOf("npm run build\n");
    const smoke = ci.indexOf("node scripts/smoke-mcp-vercel-function.mjs");
    expect(build).toBeGreaterThan(-1);
    expect(smoke).toBeGreaterThan(build);
    expect(existsSync(resolve(root, "scripts/smoke-mcp-vercel-function.mjs"))).toBe(true);
  });
});
