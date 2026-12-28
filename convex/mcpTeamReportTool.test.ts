// @vitest-environment node
/**
 * Tool `crm_get_team_report`: lida do fonte (o `mcp-server/` tem `node_modules` próprio). Os parâmetros são exatamente os
 * do OpenAPI da rota.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { OPENAPI_SPEC } from "./openapiSpec";

const source = readFileSync(path.join(__dirname, "../mcp-server/src/tools/pipeline.ts"), "utf8");
const block = source.slice(source.indexOf('"crm_get_team_report"'));
const route = JSON.parse(OPENAPI_SPEC).paths["/api/v1/reports/team"].get;

describe("MCP: crm_get_team_report", () => {
  test("parâmetros iguais aos do OpenAPI, chamando a rota em GET e só leitura", () => {
    const schema = /\n {4}\{\n([\s\S]*?)\n {4}\},\n/.exec(block)![1];
    const names = [...schema.matchAll(/^ {6}(\w+): z\./gm)].map((m) => m[1]);
    expect(names).toEqual(route.parameters.map((p: { name: string }) => p.name));
    for (const name of names) expect(block, name).toContain(`params.${name} = args.${name}`);
    expect(block).toContain('client.get("/api/v1/reports/team", params)');
    expect(block).toContain("readOnlyHint: true");
    expect(block).toContain("nextStep");
  });
});
