// @vitest-environment node
/**
 * Teste de BUILD da porta "fala da equipe arma o turno de classificação" (`lib/teamMessageClassify.ts`).
 *
 * 1. Só a porta agenda `internal.attendant.internalEnqueueFromTeamMessage` (o carimbo/coalescing mora lá).
 * 2. Os escritores de mensagem HUMANA 1:1 listados abaixo chamam a porta. Esta lista é a decisão
 *    explícita do que arma o turno: escritor novo de mensagem humana 1:1 entra aqui (e chama a porta)
 *    ou ganha uma exceção com motivo.
 *
 * Fora de propósito (não chamam a porta): atendente (commits), campanha, boas-vindas do site, follow-up,
 * agente de grupo, publicação de grupo, nota de transferência, `internalSendTemplate` (corpo é só o nome
 * do template), seeds/demo, grupos (`internalReceiveGroup*`).
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários removidos antes).
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT = "lib/teamMessageClassify.ts";
const ENQUEUE = /internalEnqueueFromTeamMessage/;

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

/** Escritor → quantas chamadas da porta o arquivo tem (mínimo). */
const WRITERS: Record<string, number> = {
  "conversations.ts": 4, // sendMessage, internalSendMessageCore (REST/MCP/Telegram/Copiloto), forwardMessage, internalReceiveDeviceMessage
  "scheduledMessages.ts": 1, // deliver
  "startConversation.ts": 1, // primeira mensagem ao reabrir conversa
  "attendant.ts": 1, // acceptAiDraftCore (rascunho aprovado por humano)
};

describe("porta da fala da equipe no modo classify", () => {
  test("só a porta e o receptor (attendant.ts) citam o enqueue da equipe", () => {
    const offenders: string[] = [];
    for (const file of walk(CONVEX_DIR)) {
      const rel = path.relative(CONVEX_DIR, file).split(path.sep).join("/");
      if (rel === PORT || rel === "attendant.ts") continue;
      if (ENQUEUE.test(stripComments(readFileSync(file, "utf8")))) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  test("os escritores de mensagem humana 1:1 chamam maybeScheduleClassifyOnTeamMessage", () => {
    for (const [rel, min] of Object.entries(WRITERS)) {
      const src = stripComments(readFileSync(path.join(CONVEX_DIR, rel), "utf8"));
      const calls = (src.match(/maybeScheduleClassifyOnTeamMessage\(/g) ?? []).length;
      expect(calls, rel).toBeGreaterThanOrEqual(min);
    }
  });

  test("a porta não escreve: nada de insert/patch/replace/delete no arquivo", () => {
    const src = stripComments(readFileSync(path.join(CONVEX_DIR, PORT), "utf8"));
    expect(src).not.toMatch(/ctx\.db\.(insert|patch|replace|delete)\(/);
  });
});
