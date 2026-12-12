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


const ALL_SRC = readdirSync(TOOLS_DIR)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => readFileSync(path.join(TOOLS_DIR, f), "utf8"));
const GROUPS_SRC = readFileSync(path.join(TOOLS_DIR, "groups.ts"), "utf8");
const SCHEMA_SRC = readFileSync(path.join(__dirname, "schema.ts"), "utf8");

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

  test("a permissão 'Requires X:Y' da descrição é a de ROUTE_PERMISSIONS", () => {
    for (const [name, route] of Object.entries(NEW)) {
      const all = [...byName(name).block.matchAll(/Requires ([a-z_]+):([a-z_]+)\./g)];
      expect(all.length, name).toBeGreaterThan(0);
      const [, category, level] = all[all.length - 1];
      expect(ROUTE_PERMISSIONS[route], name).toMatchObject({ category, level });
    }
  });

  test("nenhuma chamada client.* de nenhuma tool alcança 'activate' (nem por template ou variável)", () => {
    for (const src of ALL_SRC) {
      for (const m of src.matchAll(/client\.(?:get|post|put|delete|patch)\(([\s\S]{0,200}?)\)/g)) {
        expect(m[1].toLowerCase(), m[0]).not.toContain("activate");
      }
      expect(src).not.toMatch(/group-posts\/activate/);
    }
  });

  test("crm_reject_group_post exige confirm, é destrutiva e confirm não entra no corpo", () => {
    const rej = byName("crm_reject_group_post").block;
    expect(rej).toContain("confirm: z.literal(true)");
    expect(rej).toContain("destructiveHint: true");
    expect(rej).toMatch(/const \{ confirm: _confirm, \.\.\.body \} = args/);
    expect(rej).toMatch(/client\.post\("\/api\/v1\/group-posts\/reject", body\)/);
  });

  test("crm_set_group_monitored é destrutiva, exige confirm ao parar e confirm não entra no corpo", () => {
    const t = byName("crm_set_group_monitored").block;
    expect(t).toContain("destructiveHint: true");
    expect(t).toMatch(/!args\.monitored && args\.confirm !== true/);
    expect(t).toMatch(/const body = \{ groupChatId: args\.groupChatId, monitored: args\.monitored \}/);
    expect(t).toMatch(/client\.post\("\/api\/v1\/groups\/monitor", body\)/);
    expect(t).toMatch(/DELETES the stored participant list/);
  });

  test("GETs novos são readOnly; mensagens de grupo e atrasadas têm teto de limit", () => {
    for (const [name, route] of Object.entries(NEW)) {
      if (route.startsWith("GET ")) expect(byName(name).block, name).toContain("readOnlyHint: true");
    }
    expect(byName("crm_get_group_messages").block).toContain("z.number().int().min(1).max(200)");
    expect(byName("crm_list_overdue_tasks").block).toContain("z.number().int().min(1).max(500)");
  });

  test("crm_list_overdue_tasks avisa da ordem, da página vazia com hasMore e do cursor opaco", () => {
    const b = byName("crm_list_overdue_tasks").block;
    expect(b).toMatch(/most recently overdue first/);
    expect(b).toMatch(/EMPTY with hasMore: true/);
    expect(b).toMatch(/keep paging with nextCursor/);
    expect(b).toMatch(/cursor is opaque/);
  });

  test("crm_update_group_post não ativa e avisa que post ativo exige campaigns:full", () => {
    const b = byName("crm_update_group_post").block;
    expect(b).toMatch(/never changes the status/);
    expect(b).toMatch(/ACTIVE post requires campaigns:full/);
    expect(b).toMatch(/does not activate or resume/);
    expect(b).toMatch(/resumed with campaigns:manage, EXCEPT when its targets, schedule or content were edited by someone without campaigns:full/);
    expect(b).not.toMatch(/stays that way until a human activates it/);
  });

  test("o zod de content.ai espelha o validador do schema.ts (mesmos campos, mesma obrigatoriedade)", () => {
    // Convex: campos do bloco `ai` de groupPostContentValidator.
    const cFrom = SCHEMA_SRC.indexOf("const groupPostContentValidator");
    const cBlock = SCHEMA_SRC.slice(cFrom, SCHEMA_SRC.indexOf("const groupPostPendingValidator"));
    const aiBlock = cBlock.slice(cBlock.indexOf("ai: v.optional("));
    const convex: Record<string, boolean> = {};
    for (const m of aiBlock.matchAll(/\n {6}(\w+): (v\.optional\()?/g)) convex[m[1]] = !m[2];

    const zFrom = GROUPS_SRC.indexOf("    ai: z");
    const zBlock = GROUPS_SRC.slice(zFrom, GROUPS_SRC.indexOf("What gets published"));
    const zod: Record<string, boolean> = {};
    for (const part of zBlock.split(/\n {8}(?=\w+: z)/).slice(1)) {
      const key = /^(\w+): z/.exec(part)![1];
      zod[key] = !/\.optional\(\)/.test(part.split(/\n {6}\}\)/)[0].split(/\n {8}\w+: z/)[0]);
    }
    expect(zod).toEqual(convex);
    expect(Object.values(convex).filter(Boolean).length).toBeGreaterThanOrEqual(5);
  });

  test("a tool não deixa publicar sem aprovação: onMissedApproval só 'skip'", () => {
    expect(GROUPS_SRC).toContain('onMissedApproval: z\n          .enum(["skip"])');
    expect(GROUPS_SRC).not.toMatch(/enum\(\[[^\]]*"send"/);
  });

  test("library.order é obrigatório no zod como no schema.ts", () => {
    expect(GROUPS_SRC).toMatch(/order: z\.enum\(\["sequential", "random"\]\)\.describe\("Required"\)/);
    expect(SCHEMA_SRC).toMatch(/order: v\.union\(v\.literal\("sequential"\), v\.literal\("random"\)\)/);
  });
});
