// @vitest-environment node
/**
 * Guard de build do manifesto do registro oficial de MCP (`mcp-server/server.json`). O registro recusa a publicação quando o
 * nome não bate com `mcpName` do pacote no npm ou quando a descrição passa de 100 caracteres, e uma versão diferente da do
 * npm aponta para um pacote que não existe. Também mantém o número de tools escrito nos READMEs igual ao do código.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = path.join(__dirname, "..");
const MCP = path.join(ROOT, "mcp-server");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

const pkg = readJson(path.join(MCP, "package.json"));
const server = readJson(path.join(MCP, "server.json"));
const toolCount = readdirSync(path.join(MCP, "src/tools"))
  .filter((f) => f.endsWith(".ts"))
  .reduce((n, f) => n + [...readFileSync(path.join(MCP, "src/tools", f), "utf8").matchAll(/server\.tool\(\s*"[a-z_]+"/g)].length, 0);

describe("manifesto do registro oficial de MCP", () => {
  test("nome do registro = mcpName do pacote, no namespace do GitHub do dono do repositório", () => {
    expect(pkg.mcpName).toBe("io.github.ericmil87/hnbcrm");
    expect(server.name).toBe(pkg.mcpName);
  });

  test("versão e pacote batem com o package.json", () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages).toHaveLength(1);
    expect(server.packages[0]).toMatchObject({ registryType: "npm", identifier: pkg.name, version: pkg.version, transport: { type: "stdio" } });
  });

  test("descrição cabe no limite do registro e a chave é marcada como segredo", () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
    const vars = Object.fromEntries(server.packages[0].environmentVariables.map((v: { name: string }) => [v.name, v]));
    expect(vars.HNBCRM_API_URL.isRequired).toBe(true);
    expect(vars.HNBCRM_API_KEY).toMatchObject({ isRequired: true, isSecret: true });
  });

  test("o número de tools escrito no pacote e nos READMEs é o do código", () => {
    expect(toolCount).toBeGreaterThan(80);
    expect(Number(/(\d+) tools/.exec(pkg.description)?.[1])).toBe(toolCount);
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    const counts = [...readme.matchAll(/(\d+) tools/g)].map((m) => Number(m[1]));
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every((n) => n === toolCount), `README.md: ${counts.join(", ")} ≠ ${toolCount}`).toBe(true);
  });
});
