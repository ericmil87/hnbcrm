// @vitest-environment node
/**
 * Teste de BUILD da criação de propostas do Copiloto: toda linha de
 * `pendingActions` nasce em `lib/pendingActionCreate.createPendingAction`, que
 * insere E agenda o vencimento. Um `insert` direto cria uma proposta que fica
 * `pending` para sempre (96 em PROD em 12/2026).
 *
 * HEURÍSTICA (lê os fontes, sem AST): acha `insert("pendingActions"` com
 * qualquer aspas e espaço, inclusive quebrado em linhas. Limite: nome da tabela
 * vindo de variável escapa.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const HELPER = "lib/pendingActionCreate.ts";
const INSERT_RE = /\.insert\s*\(\s*["'`]pendingActions["'`]/g;

const linesOf = (src: string) => [...src.matchAll(INSERT_RE)].map((m) => src.slice(0, m.index).split("\n").length);

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts")) acc.push(p);
  }
  return acc;
}
const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");

describe("criação de pendingActions", () => {
  test("a heurística pega insert quebrado em linhas e ignora outras tabelas", () => {
    expect(linesOf('await ctx.db\n  .insert(\n    "pendingActions", {})')).toEqual([2]);
    expect(linesOf("ctx.db.insert('pendingActions', x)")).toEqual([1]);
    expect(linesOf('ctx.db.insert("tasks", x); ctx.db.query("pendingActions")')).toEqual([]);
  });

  test("só o ajudante insere em pendingActions", () => {
    const offenders = walk(CONVEX_DIR)
      .filter((f) => rel(f) !== HELPER)
      .flatMap((f) => linesOf(readFileSync(f, "utf8")).map((line) => `${rel(f)}:${line}`));
    expect(offenders, `Use createPendingAction (${HELPER}), que agenda o vencimento`).toEqual([]);
  });

  test("o ajudante insere e agenda o vencimento", () => {
    const src = readFileSync(path.join(CONVEX_DIR, HELPER), "utf8");
    expect(linesOf(src)).toHaveLength(1);
    expect(src).toMatch(/scheduler\.runAt\([\s\S]*internalExpirePendingAction/);
  });
});
