// @vitest-environment node
/**
 * Guard de build das tools `crm_catalog_*`. O `mcp-server/` tem `node_modules` próprio (o CI instala só a raiz), então o
 * fonte é LIDO pela AST: os parâmetros de cada tool (e da linha do lote) têm de ser exatamente os do OpenAPI da rota. A REST
 * recusa campo desconhecido, então um nome a mais vira 400 e um a menos some da ferramenta.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { OPENAPI_SPEC } from "./openapiSpec";

const SOURCE = readFileSync(path.join(__dirname, "../mcp-server/src/tools/catalog.ts"), "utf8");
const FILE = ts.createSourceFile("catalog.ts", SOURCE, ts.ScriptTarget.Latest, true);
const spec = JSON.parse(OPENAPI_SPEC);

const TOOLS: Record<string, [method: "get" | "post", route: string]> = {
  crm_catalog_search: ["get", "/api/v1/catalog/items"],
  crm_catalog_get_item: ["get", "/api/v1/catalog/items/get"],
  crm_catalog_list_fields: ["get", "/api/v1/catalog/fields"],
  crm_catalog_create_item: ["post", "/api/v1/catalog/items/create"],
  crm_catalog_update_item: ["post", "/api/v1/catalog/items/update"],
  crm_catalog_set_availability: ["post", "/api/v1/catalog/items/availability"],
  crm_catalog_upsert_items: ["post", "/api/v1/catalog/items/upsert"],
  crm_catalog_archive_item: ["post", "/api/v1/catalog/items/archive"],
  crm_catalog_flag_item: ["post", "/api/v1/catalog/items/flag"],
};

const declarations = new Map<string, ts.Expression>();
const calls = new Map<string, ts.NodeArray<ts.Expression>>();
(function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) declarations.set(node.name.text, node.initializer);
  if (ts.isCallExpression(node) && node.expression.getText(FILE) === "server.tool") {
    calls.set((node.arguments[0] as ts.StringLiteral).text, node.arguments);
  }
  ts.forEachChild(node, visit);
})(FILE);

/** O literal de objeto de um esquema: segue `z.object({…}).strict()` e nomes declarados no arquivo. */
function literalOf(node: ts.Expression): ts.ObjectLiteralExpression {
  if (ts.isObjectLiteralExpression(node)) return node;
  if (ts.isIdentifier(node)) return literalOf(declarations.get(node.text)!);
  const call = node as ts.CallExpression;
  const access = call.expression as ts.PropertyAccessExpression;
  return literalOf(access.name.text === "object" ? call.arguments[0] : access.expression);
}

/** Nome → texto do esquema, com os `...spread` resolvidos (a última declaração vence). */
function shape(node: ts.Expression): Record<string, string> {
  const out: Record<string, string> = {};
  for (const prop of literalOf(node).properties) {
    if (ts.isSpreadAssignment(prop)) Object.assign(out, shape(prop.expression));
    else if (ts.isShorthandPropertyAssignment(prop)) out[prop.name.text] = declarations.get(prop.name.text)!.getText(FILE);
    else if (ts.isPropertyAssignment(prop)) out[prop.name.getText(FILE)] = prop.initializer.getText(FILE);
  }
  return out;
}

const paramsOf = (name: string) => shape(calls.get(name)![2]);
const bodyOf = (route: string) => spec.paths[route].post.requestBody.content["application/json"].schema.properties;

describe("MCP do catálogo", () => {
  test("uma tool por rota /catalog, chamando a sua", () => {
    expect([...calls.keys()].sort()).toEqual(Object.keys(TOOLS).sort());
    const routes = Object.keys(spec.paths).filter((p) => p.startsWith("/api/v1/catalog/"));
    expect(Object.values(TOOLS).map(([, route]) => route).sort()).toEqual(routes.sort());
    for (const [name, [method, route]] of Object.entries(TOOLS)) {
      const text = calls.get(name)!.map((a) => a.getText(FILE)).join("\n");
      expect(text, name).toContain(`client.${method}("${route}"`);
    }
  });

  test("os parâmetros são exatamente os do OpenAPI", () => {
    for (const [name, [method, route]] of Object.entries(TOOLS)) {
      const expected =
        method === "get"
          ? (spec.paths[route].get.parameters ?? []).map((p: { name: string }) => p.name)
          : Object.keys(bodyOf(route));
      expect(Object.keys(paramsOf(name)).sort(), name).toEqual(expected.sort());
    }
  });

  test("a linha do lote tem os campos do OpenAPI e recusa os outros, como as listas aninhadas", () => {
    const expected = Object.keys(bodyOf("/api/v1/catalog/items/upsert").items.items.properties);
    expect(Object.keys(shape(declarations.get("upsertLine")!)).sort()).toEqual(expected.sort());
    for (const nested of ["upsertLine", "attribute", "variant"]) expect(declarations.get(nested)!.getText(FILE), nested).toContain(".strict()");
  });

  test("lote: dryRun obrigatório, até 100, com a prévia recomendada", () => {
    const params = paramsOf("crm_catalog_upsert_items");
    expect(params.dryRun).toMatch(/^z\.boolean\(\)\.describe/);
    expect(params.items).toContain(".max(100)");
    expect(calls.get("crm_catalog_upsert_items")![1].getText(FILE)).toContain("dryRun=true first");
  });

  test("criar e gravar em lote mandam Idempotency-Key", () => {
    for (const name of ["crm_catalog_create_item", "crm_catalog_upsert_items"]) {
      expect(calls.get(name)![4].getText(FILE), name).toContain("args, createWriteOptions(idempotencyKey)");
    }
  });

  test("só as três leituras são readOnly e nada é destrutivo (a API não apaga)", () => {
    for (const name of Object.keys(TOOLS)) {
      const hints = calls.get(name)![3].getText(FILE);
      expect(hints, name).toContain(`readOnlyHint: ${TOOLS[name][0] === "get"}`);
      expect(hints, name).toContain("destructiveHint: false");
    }
  });
});
