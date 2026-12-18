// @vitest-environment node
// A referência para agentes de IA (llms.txt, llms-full.txt) e a especificação OpenAPI são geradas pelo backend Convex de
// PRODUÇÃO. Para buscadores e agentes acharem tudo no domínio do produto (hnbcrm.com/llms.txt é onde o padrão llmstxt.org manda
// procurar), o vercel.json repassa esses caminhos ao Convex. A Vercel aplica os rewrites em ordem e o primeiro que casa vence,
// então eles precisam vir antes do rewrite genérico que entrega o app (spa-fallback).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");
const vercel = JSON.parse(read("vercel.json")) as { rewrites: { source: string; destination: string }[] };

const PROD_SITE = "https://careful-anaconda-127.convex.site";

function firstRewrite(path: string) {
  return vercel.rewrites.find((rw) => new RegExp(`^${rw.source.replace(/:[a-z]+\(/gi, "(")}$`).test(path));
}

describe("vercel.json: documentação para agentes no domínio do produto", () => {
  it.each([
    ["/llms.txt", `${PROD_SITE}/llms.txt`],
    ["/llms-full.txt", `${PROD_SITE}/llms-full.txt`],
    ["/openapi.json", `${PROD_SITE}/api/v1/openapi.json`],
  ])("%s vai para o backend de produção, antes do app", (path, destination) => {
    expect(firstRewrite(path)?.destination).toBe(destination);
  });

  it("o backend de destino é o de PRODUÇÃO descrito no CLAUDE.md, nunca o de DEV", () => {
    const claude = read("CLAUDE.md");
    expect(claude).toMatch(/PROD `careful-anaconda-127`/);
    for (const rw of vercel.rewrites.filter((r) => r.destination.includes(".convex."))) {
      expect(rw.destination.startsWith(`${PROD_SITE}/`), rw.source).toBe(true);
    }
  });

  it("as rotas existem no backend (convex/router.ts)", () => {
    const router = read("convex/router.ts");
    for (const p of ["/llms.txt", "/llms-full.txt", "/api/v1/openapi.json"]) expect(router).toContain(`path: "${p}"`);
  });

  it("o robots.txt aponta a referência para agentes", () => {
    expect(read("public/robots.txt")).toMatch(/https:\/\/hnbcrm\.com\/llms\.txt/);
  });
});
