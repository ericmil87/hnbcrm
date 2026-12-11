// @vitest-environment node
/**
 * Guard de build do MCP (frente C: tarefas, grupos, fontes de lead). Lê o fonte das tools (o `mcp-server/` tem
 * `node_modules` próprio): cada tool nova aponta para uma rota existente em `ROUTE_PERMISSIONS`, com o método certo;
 * nomes únicos; nenhuma tool ativa publicação em grupo; rejeitar pendência exige `confirm`.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { ROUTE_PERMISSIONS } from "./router";

const TOOLS_DIR = path.join(__dirname, "..", "mcp-server/src/tools");

type Tool = { name: string; block: string; calls: string[] };
function parseTools(): Tool[] {
  const out: Tool[] = [];
  for (const file of readdirSync(TOOLS_DIR).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(path.join(TOOLS_DIR, file), "utf8");
    const starts = [...src.matchAll(/server\.tool\(\s*"([a-z_]+)"/g)];
    starts.forEach((m, i) => {
      const block = src.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index : src.length);
      const calls = [...block.matchAll(/client\.(get|post|put)\(\s*"(\/api\/v1\/[^"]+)"/g)].map(
        (c) => `${c[1].toUpperCase()} ${c[2]}`,
      );
      out.push({ name: m[1], block, calls });
    });
  }
  return out;
}
const TOOLS = parseTools();
const byName = (n: string) => TOOLS.find((t) => t.name === n)!;

const NEW: Record<string, string> = {
  crm_assign_task: "POST /api/v1/tasks/assign",
  crm_list_overdue_tasks: "GET /api/v1/tasks/overdue",
  crm_get_group_messages: "GET /api/v1/groups/messages",
  crm_set_group_monitored: "POST /api/v1/groups/monitor",
  crm_sync_groups: "POST /api/v1/groups/sync",
  crm_update_group_post: "POST /api/v1/group-posts/update",
  crm_reject_group_post: "POST /api/v1/group-posts/reject",
  crm_list_lead_sources: "GET /api/v1/lead-sources",
};

describe("MCP: tarefas, grupos e fontes de lead", () => {
  test("nomes únicos", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test.each(Object.entries(NEW))("%s chama %s, que existe em ROUTE_PERMISSIONS", (name, route) => {
    const t = byName(name);
    expect(t, name).toBeDefined();
    expect(t.calls).toEqual([route]);
    expect(ROUTE_PERMISSIONS[route]).toBeDefined();
  });

  test("nenhuma tool chama a ativação de publicação em grupo", () => {
    for (const t of TOOLS) expect(t.block, t.name).not.toContain("/api/v1/group-posts/activate");
  });

  test("crm_reject_group_post exige confirm e é destrutiva; GETs são readOnly", () => {
    const rej = byName("crm_reject_group_post").block;
    expect(rej).toContain("confirm: z.literal(true)");
    expect(rej).toContain("destructiveHint: true");
    for (const [name, route] of Object.entries(NEW)) {
      if (route.startsWith("GET ")) expect(byName(name).block, name).toContain("readOnlyHint: true");
    }
  });

  test("crm_update_group_post diz que não ativa; crm_get_group_messages tem teto", () => {
    expect(byName("crm_update_group_post").block).toMatch(/never changes the status/);
    expect(byName("crm_get_group_messages").block).toContain(".max(200)");
  });
});
