// @vitest-environment node
/**
 * Guard de BUILD da liberação do catálogo: o modo global (`platformModuleReleases`) não é lido em caminho quente
 * (atendente, busca, telas do catálogo). Só `lib/catalogRelease.ts` toca a tabela, e só os arquivos abaixo o importam.
 *
 * Se falhou: o que roda com o módulo já decidido olha só a organização (`settings.catalog`, `settings.modules`), sem
 * ler o modo. Arquivo novo que precisa mesmo da regra (ligar o módulo, /admin, ops) entra em `IMPORTERS` com o motivo.
 * Acesso novo à tabela vira função em `lib/catalogRelease.ts`, não outra entrada em `TABLE_FILES`.
 *
 * Limite: leitura do fonte, um nível. Não vê quem chama uma função exportada por um arquivo da lista.
 */
import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;

const TABLE_FILES = ["lib/catalogRelease.ts", "schemaPlatform.ts"];

const IMPORTERS: Record<string, string> = {
  "lib/orgModulesOps.ts": "gate da transição desligado → ligado",
  "orgModules.ts": "getModuleReleases (tela de Configurações)",
  "platformAdmin.ts": "detalhe da organização no /admin",
  "platformModules.ts": "painel /admin",
  "opsCatalog.ts": "operações pelo terminal",
};

const sources = (readdirSync(CONVEX_DIR, { recursive: true }) as string[])
  .map((f) => f.split(path.sep).join("/"))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.startsWith("_generated/"))
  .map((file) => ({ file, source: readFileSync(path.join(CONVEX_DIR, file), "utf8") }));

/** `from "…/catalogRelease"` e `import("…/catalogRelease")`. */
const IMPORTS_RELEASE = /(?:from\s*|import\s*\(\s*)["'][^"']*\/catalogRelease["']/;

const filesWhere = (match: (source: string) => boolean) =>
  sources.filter((s) => match(s.source)).map((s) => s.file).sort();

describe("catalogReleasePort", () => {
  test("a tabela do modo global só aparece no schema e na porta", () => {
    expect(filesWhere((s) => s.includes("platformModuleReleases"))).toEqual(TABLE_FILES);
  });

  test("só a lista importa lib/catalogRelease", () => {
    expect(filesWhere((s) => IMPORTS_RELEASE.test(s))).toEqual(Object.keys(IMPORTERS).sort());
  });
});
