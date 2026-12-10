// @vitest-environment node
/**
 * Teste de BUILD da sentinela de plataforma: `platformSentinel.ts` LÊ org, assinatura e fatura (está em
 * `SUBSCRIPTION_FILES` do `entitlementsPort.test.ts`), mas só pode ESCREVER em `platformAlerts` (estado
 * das condições e carimbos). Toda escrita de cobrança passa pela porta `applySubscriptionChange`.
 *
 * HEURÍSTICA (lê o fonte, sem AST; comentários removidos antes): todo `ctx.db.insert(`/`patch(`/
 * `replace(`/`delete(` precisa citar `"platformAlerts"` como 1º argumento, ou usar o `_id` de uma
 * variável `row` lida de `.query("platformAlerts")`.
 */
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Linhas com escrita fora de `platformAlerts`. */
export function findForeignWrites(src: string): number[] {
  const code = stripComments(src);
  const rowsFromAlerts = new Set<string>();
  for (const m of code.matchAll(/(?:const|let)\s+(\w+)\s*=\s*await\s+ctx\.db\s*\.query\(\s*["']platformAlerts["']\s*\)/g)) {
    rowsFromAlerts.add(m[1]!);
  }
  const lines: number[] = [];
  // Aceita a chamada quebrada em linhas (`ctx.db\n  .patch(`); a linha reportada é a do método.
  for (const m of code.matchAll(/ctx\s*\.\s*db\s*\.\s*(insert|patch|replace|delete)\s*\(\s*([^,)]+)/g)) {
    const first = m[2]!.trim();
    if (/^["']platformAlerts["']$/.test(first)) continue;
    const idOf = /^(\w+)\._id$/.exec(first);
    if (m[1] !== "insert" && idOf && rowsFromAlerts.has(idOf[1]!)) continue;
    const methodAt = m.index! + m[0].indexOf(m[1]!);
    lines.push(code.slice(0, methodAt).split("\n").length);
  }
  return lines;
}

/** Linhas que importam ou usam a porta de escrita do plano (a sentinela nunca escreve cobrança). */
export function findBillingPortUse(src: string): number[] {
  const lines: number[] = [];
  stripComments(src)
    .split("\n")
    .forEach((line, i) => {
      if (/entitlementsOps|applySubscriptionChange|setBillingStatus/.test(line)) lines.push(i + 1);
    });
  return lines;
}

describe("heurística (auto-teste)", () => {
  test("aceita platformAlerts e o _id de uma linha lida dela; pega o resto", () => {
    const ok = [
      `const row = await ctx.db.query("platformAlerts").withIndex("by_kind", (q) => q.eq("kind", k)).unique();`,
      `if (row) await ctx.db.patch(row._id, { a: 1 });`,
      `else await ctx.db.insert("platformAlerts", { kind });`,
    ].join("\n");
    expect(findForeignWrites(ok)).toEqual([]);
    expect(findForeignWrites(`await ctx.db.insert("orgSubscriptions", {})`)).toEqual([1]);
    expect(findForeignWrites(`await ctx.db.patch(org._id, { billing })`)).toEqual([1]);
    expect(findForeignWrites(`await ctx.db.patch("organizations", id, {})`)).toEqual([1]);
    expect(findForeignWrites(`const row = await ctx.db.get(id);\nawait ctx.db.delete(row._id)`)).toEqual([2]);
    // Quebrada em linhas.
    expect(findForeignWrites(`await ctx.db\n  .patch(org._id, { billing })`)).toEqual([2]);
    expect(findForeignWrites(`await ctx.db\n  .insert(\n    "orgSubscriptions", {})`)).toEqual([2]);
    expect(findForeignWrites(`await ctx.db\n  .insert("platformAlerts", { kind })`)).toEqual([]);
  });

  test("pega import e uso da porta de escrita do plano", () => {
    expect(findBillingPortUse(`import { applySubscriptionChange } from "./lib/entitlementsOps";`)).toEqual([1]);
    expect(findBillingPortUse(`x\nawait setBillingStatus(ctx, {})`)).toEqual([2]);
    expect(findBillingPortUse(`// applySubscriptionChange só em comentário`)).toEqual([]);
  });
});

describe("platformSentinel.ts só escreve em platformAlerts", () => {
  const src = readFileSync(path.join(__dirname, "platformSentinel.ts"), "utf8");
  test("nenhuma escrita em org, assinatura, fatura ou outra tabela", () => {
    expect(findForeignWrites(src)).toEqual([]);
  });
  test("não importa nem usa entitlementsOps (applySubscriptionChange/setBillingStatus)", () => {
    expect(findBillingPortUse(src)).toEqual([]);
  });
});
