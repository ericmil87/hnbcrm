// @vitest-environment node
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";

// Guard de build: a biblioteca de login não pode voltar para versões com falhas conhecidas.
// @convex-dev/auth < 0.0.99: força bruta no código de verificação (redefinição de senha) e na senha
// contornando o limite de tentativas (GHSA-hmvv-g278-4x95, GHSA-8294-qrgq-r2pw, GHSA-c3rg-jwq9-3233) e
// alteração de documento de outra tabela por id vindo do cliente (GHSA-579h-4cfp-fh53).
// @auth/core < 0.41.3: GHSA-7rqj-j65f-68wh, GHSA-xmf8-cvqr-rfgj, GHSA-x445-f3h2-j279.
// Lê o package-lock.json (o que o CI e o deploy instalam), não o package.json.
const MIN_VERSIONS: Record<string, string> = {
  "@convex-dev/auth": "0.0.99",
  "@auth/core": "0.41.3",
};

function parse(version: string): number[] {
  return version.split("-")[0].split(".").map((n) => Number(n));
}

function atLeast(version: string, min: string): boolean {
  const a = parse(version);
  const b = parse(min);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

test("atLeast compara versões semver simples", () => {
  expect(atLeast("0.0.100", "0.0.99")).toBe(true);
  expect(atLeast("0.0.99", "0.0.99")).toBe(true);
  expect(atLeast("0.0.80", "0.0.99")).toBe(false);
  expect(atLeast("0.41.3", "0.41.3")).toBe(true);
  expect(atLeast("0.37.4", "0.41.3")).toBe(false);
  expect(atLeast("1.0.0", "0.41.3")).toBe(true);
});

test("biblioteca de login instalada sem as falhas conhecidas", () => {
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
    packages: Record<string, { version?: string }>;
  };
  for (const [name, min] of Object.entries(MIN_VERSIONS)) {
    const installed = lock.packages[`node_modules/${name}`]?.version;
    expect(installed, `${name} ausente do package-lock.json`).toBeTypeOf("string");
    expect(atLeast(installed as string, min), `${name} ${installed} < ${min}`).toBe(true);
  }
});
