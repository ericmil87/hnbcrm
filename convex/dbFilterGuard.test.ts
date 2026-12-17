// @vitest-environment node
/**
 * Teste de BUILD: nenhuma consulta ao banco usa `.filter((q) => q.…)` (varre a tabela
 * inteira). Regra do repositório: `.withIndex(...)`. O último caso, a busca da conta de
 * senha em `authHelpers.queryAuthAccountForCurrentUser`, passou para o índice
 * `userIdAndProvider` da biblioteca de login.
 *
 * O padrão pega o filtro do Convex (`q.eq`, `q.and`, `q.field`…), não `Array.filter`
 * com uma variável chamada `q` que não chama esses métodos.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const DB_FILTER = /\.filter\(\s*\(?\s*q\s*\)?\s*=>\s*q\.(?:and|or|not|eq|neq|lt|lte|gt|gte|field)\s*\(/g;

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) acc.push(p);
  }
  return acc;
}

describe("consultas ao banco sem .filter", () => {
  test("o padrão reconhece o filtro do Convex e ignora Array.filter", () => {
    const hit = (src: string) => (src.match(DB_FILTER) ?? []).length;
    expect(hit('.filter((q) =>\n        q.and(\n          q.eq(q.field("a"), 1)')).toBe(1);
    expect(hit('.filter((q) => q.eq(q.field("a"), 1))')).toBe(1);
    expect(hit(".filter(q => q.field('a'))")).toBe(1);
    expect(hit(".filter((q) => !isApplicable(q))")).toBe(0);
    expect(hit(".filter((q) => q.suspicious)")).toBe(0);
  });

  test("nenhum arquivo do backend usa .filter((q) => q.…) em consulta", () => {
    const offenders = walk(CONVEX_DIR)
      .map((p) => ({ rel: path.relative(CONVEX_DIR, p), src: readFileSync(p, "utf8") }))
      .filter((f) => (f.src.match(DB_FILTER) ?? []).length > 0)
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});
