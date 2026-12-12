// @vitest-environment node
/**
 * Guarda de build GERAL do MCP (`mcp-server/`). O pacote tem `node_modules` próprio e o CI instala só a raiz, então este
 * teste LÊ o fonte das tools (como `mcpSchedulingTools.test.ts`): toda tool chama rotas que existem em
 * `ROUTE_PERMISSIONS` com o método certo, nomes únicos no padrão `crm_*`/`calendar_*`, toda tool tem hints, todo
 * `register*Tools` está no índice, a contagem documentada é DERIVADA do fonte, e toda rota REST tem tool ou está na lista
 * de exceções comentada abaixo.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { ROUTE_PERMISSIONS } from "./router";

const ROOT = path.join(__dirname, "..");
const TOOLS_DIR = path.join(ROOT, "mcp-server/src/tools");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

type Tool = { name: string; file: string; block: string; calls: string[] };

function parseTools(): Tool[] {
  const out: Tool[] = [];
  for (const file of readdirSync(TOOLS_DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const src = readFileSync(path.join(TOOLS_DIR, file), "utf8");
    const starts = [...src.matchAll(/server\.tool\(\s*"([^"]+)"/g)];
    starts.forEach((m, i) => {
      const block = src.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index : src.length);
      const calls = [...block.matchAll(/client\.(get|post|put|delete)\(\s*"(\/api\/v1\/[^"]+)"/g)].map(
        (c) => `${c[1].toUpperCase()} ${c[2]}`
      );
      out.push({ name: m[1], file, block, calls });
    });
  }
  return out;
}
const TOOLS = parseTools();
const TOTAL = TOOLS.length;

/**
 * Rotas de `ROUTE_PERMISSIONS` que de propósito NÃO têm tool no MCP. Cada entrada diz o porquê. Rota nova sem tool:
 * acrescente a tool OU a rota aqui, com o motivo. (As rotas públicas, sem API key, ficam em `PUBLIC_API_ROUTES` e nem
 * entram no mapa.)
 */
const ROUTES_WITHOUT_TOOL: Record<string, string> = {
  // Não é API key: JWT do usuário no onboarding conversacional do app.
  "POST /api/onboarding/stream": "onboarding do app (JWT, não API key)",
  // Ingestão por sistemas externos (formulário/site, provedor de canal), não ação de agente.
  "POST /api/v1/conversations/receive": "ingestão externa de mensagens",
  // O router do Convex não tem parâmetro de caminho: as formas com `:id` só casam o caminho literal. A leitura usa
  // GET /api/v1/files/url?fileId= (crm_get_file_url); o upload, upload-url + /files (crm_upload_file).
  "GET /api/v1/files/:id/url": "rota com :id (não casa no router do Convex); a tool usa GET /api/v1/files/url",
  "DELETE /api/v1/files/:id": "rota com :id (não casa no router do Convex); exclusão de arquivo sem tool por ora",
  // Captura do site: dispara boas-vindas automáticas e conversa com a mensagem do formulário. O agente cria lead
  // interno por POST /api/v1/leads/create (crm_create_lead), que não envia nada ao cliente.
  "POST /api/v1/inbound/lead": "captura do site (boas-vindas/conversa); agentes usam crm_create_lead → leads/create",
  // Exportação/importação: operação de administrador (settings:manage), com arquivos e confirmação humana.
  "POST /api/v1/exports": "export/import é tarefa de admin",
  "GET /api/v1/exports": "export/import é tarefa de admin",
  "GET /api/v1/exports/get": "export/import é tarefa de admin",
  "GET /api/v1/exports/download": "export/import é tarefa de admin",
  "POST /api/v1/imports": "export/import é tarefa de admin",
  "GET /api/v1/imports": "export/import é tarefa de admin",
  "GET /api/v1/imports/get": "export/import é tarefa de admin",
  "POST /api/v1/imports/mapping": "export/import é tarefa de admin",
  "POST /api/v1/imports/preview": "export/import é tarefa de admin",
  "POST /api/v1/imports/confirm": "export/import é tarefa de admin",
  "POST /api/v1/imports/rollback": "export/import é tarefa de admin",
  "GET /api/v1/imports/failed-rows": "export/import é tarefa de admin",
  // Decisões da rodada 0.8.0: rotas que ficam sem tool de propósito.
  "GET /api/v1/audit-logs": "auditoria é leitura de administrador, sem tool por ora",
  "GET /api/v1/handoffs/pending": "coberta por crm_list_handoffs com status=pending",
  "GET /api/v1/campaigns/recipients": "destinatários da campanha: leitura volumosa, sem tool por ora (crm_get_campaign traz os contadores)",
  "POST /api/v1/group-posts/activate": "ativar publicação é ato humano no app",
  "DELETE /api/v1/opt-outs": "remover opt-out deve ser decisão humana (campaigns:full)",
};

/**
 * Tools que ainda não têm o objeto de hints (4º argumento de `server.tool`). A lista só pode ENCOLHER: tool nova sem
 * hints falha; tool desta lista que ganhou hints também falha até sair daqui.
 */
const TOOLS_WITHOUT_HINTS_YET = new Set<string>([]);

const DOC_COUNTS: Array<{ file: string; pattern: RegExp; hint: string }> = [
  { file: "mcp-server/package.json", pattern: /(\d+) tools to manage/, hint: '"description": "MCP server for HNBCRM — N tools to manage …"' },
  { file: "mcp-server/README.md", pattern: /\*\*(\d+) tools across \d+ categories\*\*/, hint: "**N tools across … categories** (intro)" },
  { file: "CLAUDE.md", pattern: /\((\d+) `crm_\*`\/`calendar_\*` tools\)/, hint: "seção Layout: `mcp-server/` MCP server (N `crm_*`/`calendar_*` tools)" },
];

describe("MCP: todas as tools", () => {
  test("o extrator achou as tools; nomes únicos e no padrão crm_*/calendar_*", () => {
    expect(TOTAL).toBeGreaterThan(80);
    const names = TOOLS.map((t) => t.name);
    const dup = names.filter((n, i) => names.indexOf(n) !== i);
    expect(dup, `tools com nome repetido: ${dup.join(", ")}`).toEqual([]);
    const bad = names.filter((n) => !/^(crm|calendar)_[a-z][a-z0-9_]*$/.test(n));
    expect(bad, "nome fora do padrão crm_*/calendar_* (snake_case)").toEqual([]);
  });

  test("toda tool tem hints (readOnlyHint/destructiveHint/idempotentHint/openWorldHint)", () => {
    const hasHints = (t: Tool) => /\b(readOnly|destructive|idempotent|openWorld)Hint\s*:/.test(t.block);
    const missing = TOOLS.filter((t) => !hasHints(t) && !TOOLS_WITHOUT_HINTS_YET.has(t.name)).map((t) => `${t.file}:${t.name}`);
    expect(missing, "tools sem objeto de hints (4º argumento de server.tool, ex. { readOnlyHint: true })").toEqual([]);
    const fixed = TOOLS.filter((t) => hasHints(t) && TOOLS_WITHOUT_HINTS_YET.has(t.name)).map((t) => t.name);
    const gone = [...TOOLS_WITHOUT_HINTS_YET].filter((n) => !TOOLS.some((t) => t.name === n));
    expect([...fixed, ...gone], "remova de TOOLS_WITHOUT_HINTS_YET (convex/mcpTools.test.ts): já tem hints ou não existe mais").toEqual([]);
  });

  test("toda tool chama ao menos uma rota, e toda rota chamada existe em ROUTE_PERMISSIONS com o mesmo método", () => {
    const noCall = TOOLS.filter((t) => t.calls.length === 0).map((t) => `${t.file}:${t.name}`);
    expect(noCall, 'tools sem chamada client.get/post/put("/api/v1/…") literal').toEqual([]);
    const unknown = TOOLS.flatMap((t) => t.calls.filter((c) => !(c in ROUTE_PERMISSIONS)).map((c) => `${t.name} → ${c}`));
    expect(unknown, "rota (método + caminho) inexistente em ROUTE_PERMISSIONS (convex/router.ts)").toEqual([]);
  });

  test("todo register*Tools dos arquivos de tools é importado e chamado no índice", () => {
    const index = read("mcp-server/src/index.ts");
    for (const file of readdirSync(TOOLS_DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
      const src = readFileSync(path.join(TOOLS_DIR, file), "utf8");
      for (const [, fn] of src.matchAll(/export function (register\w+Tools)\(/g)) {
        expect(index, `${fn} (${file}) não importado em mcp-server/src/index.ts`).toContain(`from "./tools/${file.replace(/\.ts$/, ".js")}"`);
        expect(index, `${fn} (${file}) não chamado em mcp-server/src/index.ts`).toContain(`${fn}(server, client)`);
      }
    }
  });

  test("a contagem documentada bate com as tools do fonte", () => {
    for (const { file, pattern, hint } of DOC_COUNTS) {
      const found = pattern.exec(read(file))?.[1];
      expect(
        Number(found),
        `${file}: o fonte tem ${TOTAL} tools, o texto diz ${found ?? "(padrão não encontrado)"}. Atualize para ${TOTAL} em: ${hint}`
      ).toBe(TOTAL);
    }
  });

  test("toda tool registrada aparece na página de desenvolvedores, e os selos 'N tools' somam o total", () => {
    const page = read("src/pages/DevelopersPage.tsx");
    const missing = TOOLS.map((t) => t.name).filter((name) => !page.includes(`name="${name}"`));
    expect(missing, `tools sem linha (<ToolRow name="…">) em src/pages/DevelopersPage.tsx: ${missing.join(", ")}`).toEqual([]);
    const badges = [...page.matchAll(/<Badge variant="brand">(\d+) tools<\/Badge>/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    expect(badges, "a soma dos selos 'N tools' da página precisa bater com o total de tools do MCP").toBe(TOTAL);
  });

  test("toda rota REST tem tool ou está em ROUTES_WITHOUT_TOOL (com motivo), e a lista não tem sobra", () => {
    const covered = new Set(TOOLS.flatMap((t) => t.calls));
    const uncovered = Object.keys(ROUTE_PERMISSIONS).filter((k) => !covered.has(k) && !(k in ROUTES_WITHOUT_TOOL));
    expect(uncovered, "rota sem tool no MCP: crie a tool ou acrescente a rota em ROUTES_WITHOUT_TOOL (convex/mcpTools.test.ts) com o motivo").toEqual([]);
    const stale = Object.keys(ROUTES_WITHOUT_TOOL).filter((k) => covered.has(k) || !(k in ROUTE_PERMISSIONS));
    expect(stale, "remova de ROUTES_WITHOUT_TOOL (convex/mcpTools.test.ts): a rota já tem tool ou não existe mais").toEqual([]);
  });

  test("a versão do servidor vem do package.json (um lugar só)", () => {
    const index = read("mcp-server/src/index.ts");
    expect(index).toMatch(/createRequire\(import\.meta\.url\)\("\.\.\/package\.json"\)/);
    expect(index).toContain("version: PACKAGE_VERSION");
    expect(index).not.toMatch(/version:\s*"\d+\.\d+\.\d+"/);
  });

  test("o pacote npm não leva testes nem scripts (files restrito a dist/, README, LICENSE)", () => {
    const pkg = JSON.parse(read("mcp-server/package.json"));
    expect(pkg.files).toEqual(["dist/**/*.js", "dist/**/*.d.ts", "README.md", "LICENSE"]);
    const tsconfig = JSON.parse(read("mcp-server/tsconfig.json"));
    expect(tsconfig.compilerOptions.rootDir).toBe("./src");
    expect(tsconfig.exclude ?? []).toContain("src/**/*.test.ts");
  });
});
