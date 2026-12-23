// @vitest-environment node
/**
 * GUARD DE BUILD — porta única da disponibilidade: só `lib/catalogAvailabilityOps.ts` grava `availability`,
 * `quantity`, a nota e os carimbos em `catalogItems`. Usa o verificador de tipos: acha todo `db.insert`,
 * `db.replace` e `db.patch` cujo alvo é um item do catálogo e olha os campos do objeto gravado (spread incluso).
 *
 * Quem grava o item INTEIRO (cadastro, formulário, massa, importação, desfazer) pode, desde que a mesma declaração chame
 * `stampAvailabilityChange` (carimbos, correção do 0 e histórico). Limite: o guard vê a chamada, não o uso do resultado;
 * o comportamento é provado em `catalogAvailability.test.ts`.
 *
 * A mesma varredura cobra a porta de gravação `lib/catalogItemStore.ts` (vocabulário da busca e total da organização):
 * inserir, regravar, excluir ou mudar texto, `visible` ou visibilidade de um item só por `openItemWrites`, com `flush`.
 */
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const PORT = "lib/catalogAvailabilityOps.ts";
const STORE = "lib/catalogItemStore.ts";
/** Mudam o que `lib/catalogWords.ts` e `lib/catalogFacets.ts` contam. */
const COUNTED = ["searchText", "visible", "visibility", "countedAs", "ownerMemberId", "category", "brand", "tags"];
const RAW_WRITES: Record<string, string> = {
  "opsCatalog.ts:internalBackfillCatalogScope": "grava a visibilidade que o item já tinha (ausente = team): a contagem não muda",
};
const GUARDED = [
  "availability",
  "quantity",
  "availabilityNote",
  "availabilityUpdatedAt",
  "availabilityUpdatedBy",
  "availabilityCheckedAt",
];

/** Escrita ainda fora da regra: `arquivo:declaração` → motivo. Vazia de propósito. */
const PENDING: Record<string, string> = {};

const CONVEX = __dirname;

function program() {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(CONVEX, "tsconfig.json"), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  })!;
  const files = config.fileNames.filter((f) => !/\.test\.tsx?$/.test(f));
  return ts.createProgram(files, config.options);
}

type Write = { key: string; line: number; method: string; raw: boolean; fields: string[]; counted: string[]; stamped: boolean };

function writes(): Write[] {
  const prog = program();
  const checker = prog.getTypeChecker();
  const isItemId = (node: ts.Expression) => {
    if (ts.isStringLiteralLike(node)) return node.text === "catalogItems";
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const table = type.getProperty("__tableName");
    if (!table) return false;
    const tableType = checker.getTypeOfSymbolAtLocation(table, node);
    const parts = tableType.isUnion() ? tableType.types : [tableType];
    return parts.some((p) => p.isStringLiteral() && p.value === "catalogItems");
  };
  const found: Write[] = [];
  for (const sf of prog.getSourceFiles()) {
    const rel = path.relative(CONVEX, sf.fileName).split(path.sep).join("/");
    if (rel.startsWith("..") || rel.startsWith("_generated") || rel.includes("node_modules")) continue;
    if (/\.test\.tsx?$/.test(rel)) continue;
    const stamping = new Set<string>();
    const local: Omit<Write, "stamped">[] = [];
    const visit = (node: ts.Node, owner: string) => {
      let name = owner;
      if (!name && ts.isFunctionDeclaration(node)) name = node.name?.text ?? "";
      if (!name && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) name = node.name.text;
      if (ts.isCallExpression(node) && node.expression.getText(sf) === "stampAvailabilityChange") stamping.add(`${rel}:${name}`);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ["insert", "replace", "patch", "delete"].includes(node.expression.name.text)
      ) {
        const method = node.expression.name.text;
        const receiver = node.expression.expression;
        const raw = /(^|\.)db$/.test(receiver.getText(sf));
        const viaStore = !raw && ["hasRoom", "flush"].every((name) => checker.getTypeAtLocation(receiver).getProperty(name));
        // Formas `db.patch(id, valor)`, `db.patch("tabela", id, valor)`, `items.insert(valor)` e `items.replace(item, valor)`.
        const [first] = node.arguments;
        const value = node.arguments[node.arguments.length - 1];
        if (first && value && (viaStore || (raw && isItemId(first)))) {
          const type = checker.getTypeAtLocation(value);
          const opaque = (type.flags & ts.TypeFlags.Any) !== 0 || type.getStringIndexType() !== undefined;
          const has = (names: string[]) =>
            method === "delete" ? [] : opaque ? ["<objeto sem tipo>"] : names.filter((f) => type.getProperty(f) !== undefined);
          local.push({
            key: `${rel}:${name}`, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, method, raw,
            fields: has(GUARDED), counted: has(COUNTED),
          });
        }
      }
      ts.forEachChild(node, (child) => visit(child, name));
    };
    visit(sf, "");
    found.push(...local.map((w) => ({ ...w, stamped: stamping.has(w.key) })));
  }
  return found;
}

describe("porta única da disponibilidade", () => {
  const every = writes();
  // A porta de gravação repassa o que recebe: quem responde pelos campos é quem a chama.
  const all = every.filter((w) => w.fields.length > 0 && !w.key.startsWith(`${STORE}:`));

  test("a varredura enxerga as escritas da própria porta (controle)", () => {
    expect(all.some((w) => w.key === `${PORT}:setItemAvailabilityCore`)).toBe(true);
  });

  test("e as do item inteiro, todas com o carimbo (controle)", () => {
    const stamped = new Set(all.filter((w) => w.stamped).map((w) => w.key));
    expect([...stamped].sort()).toEqual([
      "catalog.ts:bulkUpdateProducts", "catalogImportRuns.ts:undoRun",
      "lib/catalogItemOps.ts:createItemCore", "lib/catalogItemOps.ts:importItemsCore", "lib/catalogItemOps.ts:updateItemCore",
    ]);
  });

  test("ninguém fora da porta grava disponibilidade em catalogItems", () => {
    const offenders = all
      .filter((w) => !w.key.startsWith(`${PORT}:`) && !w.stamped && !(w.key in PENDING))
      .map((w) => `${w.key} (linha ${w.line}): ${w.fields.join(", ")}`);
    expect(
      offenders,
      "Mude disponibilidade por setItemAvailabilityCore; numa escrita do item inteiro, use stampAvailabilityChange.",
    ).toEqual([]);
  });

  test("PENDING sem entrada velha", () => {
    const keys = new Set(all.map((w) => w.key));
    expect(Object.keys(PENDING).filter((key) => !keys.has(key))).toEqual([]);
  });

  test("item só é inserido, regravado, excluído ou muda o que é contado pela porta de gravação", () => {
    const risky = every.filter((w) => w.raw && (w.method !== "patch" || w.counted.length > 0));
    const inStore = risky.filter((w) => w.key.startsWith(`${STORE}:`)).map((w) => w.method);
    expect(inStore.sort(), "controle").toEqual(["delete", "insert", "patch", "replace"]);
    const outside = risky.filter((w) => !w.key.startsWith(`${STORE}:`)).map((w) => w.key);
    expect(outside, "Use openItemWrites (lib/catalogItemStore.ts): por fora, o vocabulário da busca e o teto de itens desandam.").toEqual(
      Object.keys(RAW_WRITES),
    );
  });

  test("quem abre a porta de gravação fecha com flush", () => {
    const bodies = ["catalog.ts", "lib/catalogItemOps.ts", "catalogImportRuns.ts", "opsCatalog.ts"].flatMap((file) =>
      readFileSync(path.join(CONVEX, file), "utf8").split(/^(?=export const |(?:export )?(?:async )?function )/m).filter((body) => /openItemWrites\(|itemWritesByOrg\(ctx\)/.test(body)),
    );
    expect(bodies.length).toBeGreaterThanOrEqual(8);
    expect(bodies.filter((body) => !/\.flush\(\)/.test(body)).map((body) => body.slice(0, 60))).toEqual([]);
  });
}, 120_000);
