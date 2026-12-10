// @vitest-environment node
/**
 * Log da agenda sem dado pessoal: o `message` de um erro pode carregar nome, telefone ou texto do cliente (ConvexError
 * montado com dado do agendamento, erro de validação com o valor). `console.*` dos arquivos da agenda registra só o
 * NOME/tipo do erro (`e instanceof Error ? e.name : typeof e`). Heurística por linha (sem AST): `console.x(` e
 * `e.message`/`err.message`/`error.message` na MESMA linha.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const LOG_WITH_MESSAGE = /console\.(log|warn|error|info)\([^;]*\b(e|err|error)\.message/;

const scanned = (): string[] => [
  ...readdirSync(path.join(CONVEX_DIR, "lib"))
    .filter((f) => /^sched.*\.ts$/.test(f) && !f.includes(".test"))
    .map((f) => `lib/${f}`),
  ...readdirSync(CONVEX_DIR).filter((f) => /^scheduling.*\.ts$/.test(f) && !f.includes(".test")),
];

describe("logs da agenda: só o tipo do erro, nunca `e.message`", () => {
  test("auto-teste da heurística", () => {
    expect(LOG_WITH_MESSAGE.test('console.warn("x:", e instanceof Error ? e.message : e);')).toBe(true);
    expect(LOG_WITH_MESSAGE.test('console.warn(JSON.stringify({ error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));')).toBe(true);
    expect(LOG_WITH_MESSAGE.test('console.warn("x:", e instanceof Error ? e.name : typeof e);')).toBe(false);
  });

  test("lib/sched*.ts e scheduling*.ts: nenhum console.* com a mensagem do erro", () => {
    const files = scanned();
    expect(files.length).toBeGreaterThan(20);
    const offenders: string[] = [];
    for (const f of files) {
      readFileSync(path.join(CONVEX_DIR, f), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (LOG_WITH_MESSAGE.test(line)) offenders.push(`${f}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  test("attendant.ts: o evento schedGroupMarkFailed loga só o tipo do erro", () => {
    const lines = readFileSync(path.join(CONVEX_DIR, "attendant.ts"), "utf8").split("\n").filter((l) => l.includes("schedGroupMarkFailed"));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).not.toMatch(/\.message/);
  });
});
