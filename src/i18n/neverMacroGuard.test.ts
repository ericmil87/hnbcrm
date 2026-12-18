// Guarda: arquivos que rodam FORA das esteiras que expandem as macros do Lingui (config do Vite em
// Node, service worker, embed, build do prerender) ou que são dado de outro guarda. Uma macro neles
// passa no tsc e nos testes e só quebra no `vite build` (ou leva `@/i18n`, com localStorage e
// import.meta.glob, para dentro do service worker). A pasta `convex/` inteira segue a mesma regra.
// Lista: scripts/i18n/never-macro.json (docs/architecture/i18n.md).
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN = /from\s+["'](@lingui\/[^"']+|@\/i18n(?:\/(?:index|Trans|defineCopy))?|(?:\.\.?\/)+i18n(?:\/(?:index|Trans|defineCopy))?)["']/;
const LIST: string[] = JSON.parse(readFileSync("scripts/i18n/never-macro.json", "utf8"));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "_generated") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("arquivos que não podem usar macro do Lingui", () => {
  it("a lista aponta para arquivos que existem", () => {
    for (const file of LIST) expect(statSync(file).isFile(), file).toBe(true);
  });

  it("nenhum da lista importa @lingui/* nem a instância de src/i18n", () => {
    const bad = LIST.filter((file) => FORBIDDEN.test(readFileSync(file, "utf8")));
    expect(bad).toEqual([]);
  });

  it("nada em convex/ importa @lingui/* nem src/i18n", () => {
    const bad = walk("convex").filter((file) => /from\s+["'](@lingui\/|[^"']*src\/i18n)/.test(readFileSync(file, "utf8")));
    expect(bad).toEqual([]);
  });
});
