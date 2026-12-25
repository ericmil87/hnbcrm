// @vitest-environment node
/**
 * Guard de BUILD da liberação do catálogo: o modo global (`platformModuleReleases`) não é lido em caminho quente
 * (atendente, busca, telas do catálogo). Só `lib/catalogRelease.ts` toca a tabela, e só os arquivos abaixo o importam.
 *
 * Se falhou: o que roda com o módulo já decidido olha só a organização (`settings.catalog`, `settings.modules`), sem
 * ler o modo. Arquivo novo que precisa mesmo da regra (ligar o módulo, /admin, ops) entra em `IMPORTERS` com o motivo.
 * Acesso novo à tabela vira função em `lib/catalogRelease.ts`, não outra entrada em `TABLE_FILES`.
 *
 * `export … from` da porta é proibido em qualquer arquivo, também nos da lista.
 *
 * Limite: leitura do fonte, um nível. Não vê quem chama uma função exportada por um arquivo da lista, nem o caminho
 * montado em tempo de execução (`import(`./lib/${nome}`)`), nem `import { x }` seguido de `export { x }`.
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

/** Caminho da porta entre quaisquer aspas, com ou sem extensão. */
const PORT_PATH = String.raw`["'\x60][^"'\x60]*\/catalogRelease(?:\.(?:js|ts|jsx|tsx))?["'\x60]`;

/** `from …`, `import …` sem nomes, `import(…)` e `require(…)`. */
const IMPORTS_RELEASE = new RegExp(String.raw`(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)` + PORT_PATH);

/** `export * from`, `export * as x from`, `export { … } from` e as formas `export type`. */
const REEXPORTS_RELEASE = new RegExp(
  String.raw`\bexport\s+(?:type\s+)?(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*` + PORT_PATH,
);

const filesWhere = (match: (source: string) => boolean) =>
  sources.filter((s) => match(s.source)).map((s) => s.file).sort();

describe("catalogReleasePort", () => {
  test("a tabela do modo global só aparece no schema e na porta", () => {
    expect(filesWhere((s) => s.includes("platformModuleReleases"))).toEqual(TABLE_FILES);
  });

  test("só a lista importa lib/catalogRelease", () => {
    expect(filesWhere((s) => IMPORTS_RELEASE.test(s))).toEqual(Object.keys(IMPORTERS).sort());
  });

  test("ninguém reexporta a porta, nem os arquivos da lista", () => {
    expect(filesWhere((s) => REEXPORTS_RELEASE.test(s))).toEqual([]);
  });

  test.each([
    `import { canEnableCatalog } from "./lib/catalogRelease";`,
    `import { canEnableCatalog } from './lib/catalogRelease.js';`,
    `import type { ModuleReleaseMode } from "../lib/catalogRelease.ts";`,
    `import * as port from "./catalogRelease.jsx";`,
    `import "./lib/catalogRelease.tsx";`,
    `const port = await import("./lib/catalogRelease");`,
    "const port = await import(`./lib/catalogRelease`);",
    "const port = await import(\n  `./lib/catalogRelease.js`\n);",
    `const port = require("./lib/catalogRelease");`,
  ])("o leitor marca a importação: %s", (sample) => {
    expect(IMPORTS_RELEASE.test(sample)).toBe(true);
  });

  test.each([
    `export * from "./lib/catalogRelease";`,
    `export * as port from './lib/catalogRelease.js';`,
    `export { canEnableCatalog } from "./lib/catalogRelease.ts";`,
    `export type { ModuleReleaseMode } from "./catalogRelease";`,
    "export {\n  canEnableCatalog,\n  catalogReleaseOf,\n} from `./lib/catalogRelease`;",
  ])("o leitor marca a reexportação: %s", (sample) => {
    expect(REEXPORTS_RELEASE.test(sample)).toBe(true);
  });

  test.each([
    `import { x } from "./lib/catalogReleaseOps";`,
    `import { x } from "./lib/catalogSettings";`,
    `// a regra mora em lib/catalogRelease.ts`,
  ])("o leitor não marca: %s", (sample) => {
    expect(IMPORTS_RELEASE.test(sample) || REEXPORTS_RELEASE.test(sample)).toBe(false);
  });
});
