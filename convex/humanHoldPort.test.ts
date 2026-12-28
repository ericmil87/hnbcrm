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
    const found: string[] = [];
    for (const f of files) {
      if (DOC_FILES.includes(f.rel)) continue;
      for (const value of pauseWrites(f.src)) found.push(`${f.rel} | ${value}`);
    }
    // Lista FECHADA do que hoje menciona o campo como chave sem gravar a conversa (tipo, validador, cópia em memória,
    // saída de leitura, trilha) mais o próprio `aiPauseFields`. Linha nova aqui exige provar que não é escrita;
    // escrita nova espalha `...aiPauseFields(...)`.
    expect(found.sort()).toEqual([...NOT_A_WRITE].sort());
  });

  test("o detector pega as formas de escrita", () => {
    for (const code of [
      "patch(id, { aiPausedUntil: pausedUntil })",
      "patch(id, { aiPausedUntil: params.paused ? MAX : undefined })",
      "patch(id, { aiPausedUntil, updatedAt })",
      "patch(id, {\n  updatedAt,\n  aiPausedUntil\n})",
      'patch(id, { "aiPausedUntil": x })',
      "row.aiPausedUntil = x;",
      'row["aiPausedUntil"] = x;',
    ]) {
      expect(pauseWrites(code), code).toHaveLength(1);
    }
    for (const code of ["if (c.aiPausedUntil === undefined) return;", "const a = c.aiPausedUntil ?? 0;"]) {
      expect(pauseWrites(code), code).toEqual([]);
    }
  });
});

/** Texto publicado (llms.txt, OpenAPI): cita o nome do campo, não é código. */
const DOC_FILES = ["llmsTxt.ts", "openapiSpec.ts"];

/** Cada linha em que `aiPausedUntil` aparece como chave de objeto, atalho `{ aiPausedUntil }` ou alvo de atribuição. */
function pauseWrites(src: string): string[] {
  const forms = [
    /\baiPausedUntil["']?\]?\s*\??:/g,
    /(?<=[{,]\s*)aiPausedUntil(?=\s*[,}])/g,
    /(?:\.|\[["'])aiPausedUntil(?:["']\])?\s*=(?!=)/g,
  ];
  return forms.flatMap((form) =>
    [...src.matchAll(form)].map((m) => {
      const end = src.indexOf("\n", m.index);
      return src.slice(src.lastIndexOf("\n", m.index) + 1, end === -1 ? src.length : end).trim();
    })
  );
}

const NOT_A_WRITE: string[] = [
  "attendant.ts | conversation: { ...conversation, aiPausedUntil: undefined },",
  "attendant.ts | conversation: { ...conversation, aiPausedUntil: undefined },",
  "restInbox.ts | aiPausedUntil: v.union(v.number(), v.null()),",
  "restInbox.ts | aiPausedUntil: conversation.aiPausedUntil ?? null,",
  "schema.ts | aiPausedUntil: v.optional(v.number()),",
  "lib/copilotAttendantTools.ts | aiPausedUntil: conversation.aiPausedUntil ?? null,",
  "lib/conversationAiMode.ts | aiPausedUntil: number | undefined;",
  "lib/conversationAiMode.ts | aiPausedUntil: until,",
  "lib/conversationAiMode.ts | export function isAiPaused(aiPausedUntil: number | undefined, now?: number): boolean {",
  'lib/humanHold.ts | changes: { after: { [layered ? "heldUntil" : "aiPausedUntil"]: until } },',
  // Ramo de ternário (o `:` é do ternário), já dentro de `aiPauseFields(...)`.
  'lib/telegramActions.ts | typeof before.aiPausedUntil === "number" ? before.aiPausedUntil : undefined,',
];
