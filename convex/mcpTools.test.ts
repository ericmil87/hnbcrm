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
  // Upload binário em duas etapas (URL assinada + PUT do arquivo): não cabe numa tool de texto.
  "POST /api/v1/files/upload-url": "upload binário",
  "POST /api/v1/files": "upload binário (registro do arquivo enviado)",
  "GET /api/v1/files/:id/url": "arquivos (rota com :id, sem tool por ora)",
  "DELETE /api/v1/files/:id": "arquivos (exclusão, sem tool por ora)",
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
  // A DECIDIR (orquestrador): rotas de leitura/escrita que poderiam virar tool e hoje não têm.
  "POST /api/v1/conversations/send-template": "a decidir: envio de template Meta",
  "GET /api/v1/lead-sources": "a decidir: leitura de referência",
  "GET /api/v1/audit-logs": "a decidir: leitura de auditoria",
  "GET /api/v1/handoffs/pending": "a decidir: crm_list_handoffs já filtra por status em GET /handoffs",
  "GET /api/v1/field-definitions": "exposta como resource MCP (hnbcrm://fields), não como tool",
  "GET /api/v1/tasks/overdue": "a decidir (frente C?): tarefas atrasadas",
  "POST /api/v1/tasks/assign": "a decidir (frente C?): atribuir tarefa (crm_update_task cobre?)",
  "GET /api/v1/campaigns/recipients": "a decidir (frente B?): destinatários da campanha",
  "GET /api/v1/campaigns/safe-defaults": "a decidir (frente B?): padrões seguros",
  "POST /api/v1/campaigns/preview-audience": "a decidir (frente B?): prévia de público",
  "POST /api/v1/campaigns/update": "a decidir (frente B?): editar rascunho",
  "POST /api/v1/campaigns/delete": "a decidir (frente B?): excluir campanha (campaigns:full)",
  "POST /api/v1/campaigns/retry-failed": "a decidir (frente B?): reenviar falhas",
  "GET /api/v1/groups/messages": "a decidir (frente C?): mensagens do grupo",
  "POST /api/v1/groups/monitor": "a decidir (frente C?): acompanhar grupo (settings:manage)",
  "POST /api/v1/groups/sync": "a decidir (frente C?): sincronizar grupos (settings:manage)",
  "POST /api/v1/group-posts/update": "a decidir (frente C?): editar publicação",
  "POST /api/v1/group-posts/activate": "a decidir (frente C?): ativar publicação (campaigns:full)",
  "POST /api/v1/group-posts/reject": "a decidir (frente C?): recusar pendente",
  "GET /api/v1/whatsapp/tier": "a decidir: leitura do limite do portfólio Meta",
  "POST /api/v1/whatsapp/templates/sync": "a decidir: sincronizar templates Meta",
  "DELETE /api/v1/opt-outs": "a decidir: remover opt-out (campaigns:full) — deve ser humano",
};

/**
 * Tools que ainda não têm o objeto de hints (4º argumento de `server.tool`). A lista só pode ENCOLHER: tool nova sem
 * hints falha; tool desta lista que ganhou hints também falha até sair daqui.
 */
const TOOLS_WITHOUT_HINTS_YET = new Set([
  "crm_list_conversations",
  "crm_get_messages",
  "crm_send_message",
  "crm_list_whatsapp_channels",
  "crm_start_conversation",
  "crm_request_handoff",
  "crm_list_handoffs",
  "crm_accept_handoff",
  "crm_reject_handoff",
  "crm_create_lead",
  "crm_list_leads",
  "crm_get_lead",
  "crm_update_lead",
  "crm_delete_lead",
  "crm_move_lead",
  "crm_assign_lead",
  "crm_list_boards",
  "crm_list_team",
]);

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
