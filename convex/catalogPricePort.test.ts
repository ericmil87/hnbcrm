// @vitest-environment node
/**
 * GUARD DE BUILD — preço que vai ao cliente passa pela porta `lib/catalogPrice.ts`.
 *
 * Nos arquivos que MOSTRAM ou SOMAM preço, toda leitura de `priceCents`/`compareAtPriceCents` (`x.campo`,
 * `x["campo"]` ou desestruturação) tem de estar na lista fechada abaixo, com o motivo, na função e na
 * quantidade declaradas. Uso novo falha o build: passe o item por `withEffectivePrice`/`effectivePrice`
 * ou, se o valor já veio resolvido (ou não tem faixa), acrescente a entrada dizendo por quê.
 *
 * Limites: não vê o campo que viaja por spread (`{ ...item }`), por chave montada em variável, nem arquivo
 * fora de `CONSUMERS`. Consumidor novo de preço entra na lista.
 */
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const PRICE_FIELDS = new Set(["priceCents", "compareAtPriceCents"]);

/** Arquivo → `função: expressão` → [quantidade, motivo]. */
const CONSUMERS: Record<string, Record<string, [number, string]>> = {
  "attendantCatalog.ts": {},
  "catalogSend.ts": {
    "pickerRow: p.priceCents": [1, "`searchForSend` passa o item por pricedAt(args.now)"],
    "pickerRow: p.compareAtPriceCents": [2, "idem"],
    "pickerRow: variant.priceCents": [2, "variação não tem faixa"],
  },
  "catalogPairings.ts": {
    "previewPairing: p.priceCents": [1, "`g.products` passa por pricedAt(args.now)"],
  },
  "lib/catalogQuotedPrice.ts": {
    "deniedRightValue: u.priceCents": [1, "CatalogUsage: o valor que saiu no texto"],
    "confirmedWrongValue: u.priceCents": [1, "CatalogUsage: o valor que saiu no texto"],
    "confirmedWrongValue: u.compareAtPriceCents": [1, "idem"],
  },
  "lib/catalogAi.ts": {
    "hasPromo: price.compareAtPriceCents": [2, "CaptionPrice: já resolvido por quem montou a legenda"],
    "hasPromo: price.priceCents": [1, "idem: o anterior só vale se for maior que ele"],
    "priceValueText: price.priceCents": [1, "CaptionPrice já resolvido"],
    "productPriceText: price.compareAtPriceCents": [1, "CaptionPrice já resolvido"],
    "offerSignature: p.priceCents": [1, "compara cadastros em query (sem `now`), não exibe"],
    "offerSignature: p.compareAtPriceCents": [1, "idem"],
    "offerSignature: r.priceCents": [1, "a própria faixa, na comparação de cadastros"],
    "offerSignature: v.priceCents": [1, "variação não tem faixa"],
    "variantPrices: product.priceCents": [2, "`session.products`: já passou por withEffectivePrice"],
    "variantPrices: v.priceCents": [1, "variação não tem faixa"],
    "mayBeAboveMinimum: item.priceCents": [1, "recebe `session.products` ou CatalogUsage: já vigente"],
    "viewForModel: v.priceCents": [1, "variação não tem faixa; só decide se há marcador"],
    "wholePrice: product.priceCents": [2, "`session.products`: já passou por withEffectivePrice"],
    "wholePrice: v.priceCents": [1, "variação não tem faixa"],
    "variantPrice: variant.priceCents": [2, "variação não tem faixa"],
    "renderCatalogReply: price.priceCents": [1, "resultado de wholePrice/variantPrice, já vigente"],
    "renderCatalogReply: price.compareAtPriceCents": [1, "resultado de wholePrice/variantPrice, já vigente"],
    "renderCatalogReply: product.compareAtPriceCents": [2, "`session.products`: já passou por withEffectivePrice"],
    "renderCatalogReply: variant?.priceCents": [1, "variação não tem faixa"],
    "renderCatalogReply: variant.priceCents": [1, "variação não tem faixa"],
  },
  "lib/catalogOrder.ts": {
    "snapshotItems: usage.priceCents": [1, "valor calculado por composeOrder (já vigente)"],
    "composeOrder: product.priceCents": [1, "`product` é o resultado de withEffectivePrice"],
    "composeOrder: variant?.priceCents": [2, "variação não tem faixa"],
  },
  "lib/catalogRestView.ts": {
    "restItemReader: price.compareAtPriceCents": [2, "`price` é o resultado de itemPricing; sai ao lado do preço do cadastro"],
    "restItemReader: price.current.priceCents": [1, "itemPricing já resolveu o vigente"],
  },
  "lib/catalogSend.ts": {
    "captionPrice: product.priceCents": [1, "quem chama resolve: priceAt, ou item sem faixa / pendente"],
    "captionPrice: product.compareAtPriceCents": [2, "idem"],
    "resolveSendItem: variant?.priceCents": [1, "variação não tem faixa"],
    "resolveSendItem: variant!.priceCents": [1, "variação não tem faixa"],
  },
};

/** Leituras de preço de um fonte, como `função: expressão` (função = a declaração nomeada mais próxima). */
function priceReads(code: string): Map<string, number> {
  const source = ts.createSourceFile("x.ts", code, ts.ScriptTarget.Latest, true);
  const found = new Map<string, number>();
  const visit = (node: ts.Node, scope: string) => {
    let here = scope;
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) here = node.name.getText();
    else if (ts.isVariableDeclaration(node) && ts.isSourceFile(node.parent.parent.parent)) here = node.name.getText();
    let read: string | null = null;
    if (ts.isPropertyAccessExpression(node) && PRICE_FIELDS.has(node.name.text)) read = node.getText();
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && PRICE_FIELDS.has(node.argumentExpression.text)) {
      read = node.getText();
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = (node.propertyName ?? node.name).getText();
      if (PRICE_FIELDS.has(name)) read = `{ ${name} }`;
    }
    if (read) found.set(`${here}: ${read}`, (found.get(`${here}: ${read}`) ?? 0) + 1);
    ts.forEachChild(node, (child) => visit(child, here));
  };
  visit(source, "(topo)");
  return found;
}

/** O que sobra (uso não declarado) e o que falta (entrada velha). */
function violations(code: string, allowed: Record<string, [number, string]>): string[] {
  const reads = priceReads(code);
  return [...new Set([...reads.keys(), ...Object.keys(allowed)])]
    .filter((key) => (reads.get(key) ?? 0) !== (allowed[key]?.[0] ?? 0))
    .map((key) => `${key} (no código: ${reads.get(key) ?? 0}, declarado: ${allowed[key]?.[0] ?? 0})`);
}

const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8");

describe("porta do preço vigente", () => {
  test.each(Object.keys(CONSUMERS))("%s só lê preço nos usos declarados", (file) => {
    expect(violations(read(file), CONSUMERS[file])).toEqual([]);
  });

  test("os pontos de entrada aplicam o preço vigente", () => {
    expect(read("lib/catalogAi.ts")).toContain("session.products.push(withEffectivePrice(product, session.now))");
    expect(read("lib/catalogOrder.ts")).toContain("withEffectivePrice(line.product, session.now)");
    expect(read("lib/catalogSend.ts")).toContain("withEffectivePrice(pending, now)");
    expect(read("catalogSend.ts")).toContain("pickerRow(priced(p))");
    expect(read("catalogPairings.ts")).toContain("g.products.map(priced)");
    expect(read("attendantCatalog.ts")).toContain("createCatalogSession(Date.now())");
  });

  test("o guard pega uso direto novo, inclusive repetido e desestruturado", () => {
    const file = "lib/catalogOrder.ts";
    const code = read(file);
    for (const added of [
      "\nfunction vitrine(item: { priceCents: number }) { return item.priceCents; }",
      '\nfunction vitrine(item: any) { return item["compareAtPriceCents"]; }',
      "\nfunction vitrine({ priceCents }: { priceCents: number }) { return priceCents; }",
    ]) {
      expect(violations(code + added, CONSUMERS[file]).join(), added).toContain("vitrine");
    }
    // Segunda leitura igual numa função já declarada também conta.
    const twice = code.replace("const picked = pickVariant(product, line.variant);", "const raw = [line.product.priceCents];\n    const picked = pickVariant(product, line.variant);");
    expect(twice).not.toBe(code);
    expect(violations(twice, CONSUMERS[file]).join()).toContain("composeOrder: line.product.priceCents");
  });
});
