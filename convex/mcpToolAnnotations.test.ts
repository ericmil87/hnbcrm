// @vitest-environment node
/**
 * Guard de build das anotações das tools do MCP. Os diretórios de conectores (Claude, ChatGPT) recusam uma tool sem `title`
 * e sem as dicas de comportamento, e o cliente usa essas dicas para decidir quando pedir confirmação ao usuário. Como o
 * `mcp-server/` tem `node_modules` próprio (o CI instala só a raiz), este teste LÊ o fonte das tools em vez de importá-las,
 * como `mcpSchedulingTools.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const TOOLS_DIR = path.join(__dirname, "..", "mcp-server/src/tools");

type Annotated = { name: string; file: string; annotations: Record<string, string> };

function parseTools(): Annotated[] {
  const out: Annotated[] = [];
  for (const file of readdirSync(TOOLS_DIR).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(path.join(TOOLS_DIR, file), "utf8");
    const starts = [...src.matchAll(/server\.tool\(\s*"([a-z_]+)"/g)];
    starts.forEach((m, i) => {
      const block = src.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index : src.length);
      // As anotações são o único objeto literal de uma linha que contém `readOnlyHint` antes do handler `async (`.
      const head = block.slice(0, block.indexOf("async ("));
      const ann = /\{\s*(title:[^\n]*?)\s*\},?\s*$/m.exec(head);
      const annotations: Record<string, string> = {};
      if (ann) {
        for (const kv of ann[1].matchAll(/(\w+):\s*("(?:[^"\\]|\\.)*"|true|false)/g)) annotations[kv[1]] = kv[2];
      }
      out.push({ name: m[1], file, annotations });
    });
  }
  return out;
}

const TOOLS = parseTools();
const HINTS = ["readOnlyHint", "destructiveHint", "openWorldHint"] as const;

describe("anotações das tools do MCP", () => {
  test("o extrator achou as tools (sanidade)", () => {
    expect(TOOLS.length).toBeGreaterThan(80);
  });

  test("toda tool tem title e as três dicas declaradas como true/false", () => {
    const faltando = TOOLS.filter(
      (t) => !t.annotations.title || HINTS.some((h) => t.annotations[h] !== "true" && t.annotations[h] !== "false"),
    ).map((t) => `${t.file}: ${t.name}`);
    expect(faltando).toEqual([]);
  });

  test("os títulos são únicos, curtos e legíveis", () => {
    const titles = TOOLS.map((t) => JSON.parse(t.annotations.title) as string);
    expect(new Set(titles).size).toBe(titles.length);
    for (const title of titles) {
      expect(title.length, title).toBeLessThanOrEqual(60);
      expect(title, title).toMatch(/^[A-Z]/);
      expect(title, title).not.toMatch(/_/);
    }
  });

  test("tool só de leitura nunca é destrutiva", () => {
    const erradas = TOOLS.filter((t) => t.annotations.readOnlyHint === "true" && t.annotations.destructiveHint !== "false").map((t) => t.name);
    expect(erradas).toEqual([]);
  });

  test("excluir é destrutivo e não é só leitura", () => {
    for (const t of TOOLS.filter((x) => /_delete_|^crm_delete|_cancel_/.test(x.name))) {
      expect(t.annotations.destructiveHint, t.name).toBe("true");
      expect(t.annotations.readOnlyHint, t.name).toBe("false");
    }
  });

  test("o que fala com o cliente pelo WhatsApp é marcado como mundo aberto", () => {
    for (const name of ["crm_send_message", "crm_start_conversation", "crm_send_template_message", "crm_send_group_message", "crm_launch_campaign"]) {
      const t = TOOLS.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t!.annotations.openWorldHint, name).toBe("true");
    }
  });

  test("listar, buscar e ler são só leitura", () => {
    for (const t of TOOLS.filter((x) => /^(crm|calendar)_(list|get|find|search)_/.test(x.name))) {
      expect(t.annotations.readOnlyHint, t.name).toBe("true");
    }
  });
});
