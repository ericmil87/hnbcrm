// @vitest-environment node
/**
 * Teste de BUILD da porta "a IA espera quando a equipe responde" (`lib/humanHold.ts`).
 *
 * 1. Os ganchos de resposta humana são os MESMOS do aceite por resposta: quem chama `maybeAcceptHandoffOnReply`
 *    chama `noteHumanReply`, na mesma quantidade.
 * 2. Só a porta grava a origem `human_reply` e escreve em `deviceAutoTexts`.
 * 3. Toda escrita de `conversations.aiPausedUntil` passa por `aiPauseFields` (senão a marca de uma pausa antiga
 *    sobraria numa pausa nova, e o agente de fora leria "a equipe respondeu").
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários removidos antes).
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT = "lib/humanHold.ts";

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "_generated" || name === "node_modules") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

const files = walk(CONVEX_DIR).map((file) => ({
  rel: path.relative(CONVEX_DIR, file).split(path.sep).join("/"),
  src: stripComments(readFileSync(file, "utf8")),
}));

/** Chamadas (não a declaração). */
const calls = (src: string, name: string) => (src.match(new RegExp(`(?<!function )\\b${name}\\(`, "g")) ?? []).length;

describe("porta da espera por resposta humana", () => {
  test("cada gancho de resposta humana chama noteHumanReply", () => {
    const hooks = files.filter((f) => calls(f.src, "maybeAcceptHandoffOnReply") > 0);
    expect(hooks.map((f) => f.rel).sort()).toEqual(["conversations.ts", "lib/outboundSideEffects.ts"]);
    for (const f of hooks) {
      expect(calls(f.src, "noteHumanReply"), f.rel).toBe(calls(f.src, "maybeAcceptHandoffOnReply"));
    }
    const others = files.filter((f) => f.rel !== PORT && calls(f.src, "noteHumanReply") > 0).map((f) => f.rel);
    expect(others.sort()).toEqual(hooks.map((f) => f.rel).sort());
  });

  test("só a porta grava a origem human_reply", () => {
    const writers = files.filter((f) => /source:\s*"human_reply"\s*as const/.test(f.src)).map((f) => f.rel);
    expect(writers).toEqual([PORT]);
  });

  test("só a porta escreve em deviceAutoTexts", () => {
    const writers = files.filter((f) => /insert\(\s*"deviceAutoTexts"/.test(f.src)).map((f) => f.rel);
    expect(writers).toEqual([PORT]);
  });

  test("escrita de aiPausedUntil só por aiPauseFields", () => {
    // `aiPausedUntil:` seguido de um VALOR (não de um validador, tipo ou leitura).
    const literalWrite = /\baiPausedUntil:\s*(Number\.|now\b|until\b|Date\.|undefined\s*,\s*aiPausedByAgentId)/;
    const offenders = files.filter((f) => f.rel !== "lib/conversationAiMode.ts" && f.rel !== PORT && literalWrite.test(f.src)).map((f) => f.rel);
    // `seed*`/validadores não gravam valor literal; um novo escritor deve espalhar `...aiPauseFields(...)`.
    expect(offenders).toEqual([]);
  });
});
