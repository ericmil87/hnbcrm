// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Catraca do lint de i18n (eslint.i18n.config.js): `scripts/i18n/done.json` cobre o `src/` inteiro e
 * `scripts/i18n/pending.json` lista os arquivos ainda dispensados da regra de texto fora de macro.
 * A lista de pendentes só diminui: arquivo novo nunca entra, e o teto abaixo só baixa.
 */
const PENDING_CEILING = 110;

const read = (name: string): string[] => JSON.parse(readFileSync(`scripts/i18n/${name}`, "utf8"));

describe("catraca do lint de i18n", () => {
  it("done.json cobre o src inteiro", () => {
    expect(read("done.json")).toEqual(["src/**/*.{ts,tsx}"]);
  });

  it("pending.json não passa do teto (para tirar um arquivo, baixe o teto junto)", () => {
    const pending = read("pending.json");
    expect(pending.length, "arquivo novo não entra em pending.json: use t/<Trans> (.claude/rules/i18n.md)").toBeLessThanOrEqual(PENDING_CEILING);
    expect(new Set(pending).size).toBe(pending.length);
    expect([...pending].sort()).toEqual(pending);
  });

  it("todo arquivo pendente existe (arquivo apagado ou renomeado sai da lista)", () => {
    expect(read("pending.json").filter((file) => !existsSync(file))).toEqual([]);
  });
});
