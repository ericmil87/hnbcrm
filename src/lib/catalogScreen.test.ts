import { describe, expect, it } from "vitest";
import { EMPTY_CATALOG_FORM, formFromProduct, productFromForm } from "./catalogForm";
import { batches, planImport, runImport } from "./catalogImportRun";

describe("formulário do catálogo", () => {
  it("ida e volta preserva o que a tela não edita na variação", () => {
    const variants = [{ name: "Cor 1", quantity: 3, code: "SKU-1", priceCents: 990 }];
    const form = formFromProduct({
      code: "A1",
      name: "Base",
      priceCents: 2970,
      availability: "available",
      visible: true,
      variants,
      attributes: [{ name: "Tipo", value: "Pele oleosa: sim" }],
      imageUrls: ["https://x.test/a.png"],
    });
    expect(form.price).toBe("29,70");
    expect(form.variants).toBe("Cor 1: 3");
    const result = productFromForm({ ...form, variants: "Cor 1: 7\nCor 2" }, variants);
    expect(result.ok && result.product.variants).toEqual([
      { name: "Cor 1", code: "SKU-1", priceCents: 990, quantity: 7 },
      { name: "Cor 2" },
    ]);
    expect(result.ok && result.product.attributes).toEqual([{ name: "Tipo", value: "Pele oleosa: sim" }]);
  });

  it("aponta o campo com erro", () => {
    const result = productFromForm({ ...EMPTY_CATALOG_FORM, price: "a combinar", attributes: "sem dois pontos" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors).sort()).toEqual(["attributes", "name", "price"]);
  });

  it("usa a validação do servidor", () => {
    const result = productFromForm({ ...EMPTY_CATALOG_FORM, name: "x", price: "1", images: "http://x.test/a.png" });
    expect(!result.ok && result.message).toMatch(/https/);
  });
});

describe("importação na tela", () => {
  it("exige nome e preço", () => {
    expect(planImport("produto,custo\nBase,10").ok).toBe(false);
    expect(planImport("").ok).toBe(false);
  });

  it("separa válidas de inválidas e acha código repetido no arquivo inteiro", () => {
    const plan = planImport('id,nome,preco,custo\n1,Base,"29,70",10\n2,Cera,grátis,1\n1,Outra,5,1\n3,Pó,5,1');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.items.map((i) => i.line)).toEqual([2, 5]);
    expect(plan.errors.map((e) => [e.line, e.message])).toEqual([
      [3, 'Preço ilegível: "grátis"'],
      [4, "Código repetido (linha 2)"],
    ]);
    expect(plan.mapping.ignored).toEqual(["custo"]);
  });

  it("envia em lotes e traduz o índice do erro para a linha", async () => {
    expect(batches([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    const items = Array.from({ length: 150 }, (_, i) => ({ line: i + 2, input: { name: `P${i}`, priceCents: 1 } }));
    const sizes: number[] = [];
    const totals = await runImport(items, async (products) => {
      sizes.push(products.length);
      return { created: products.length - 1, updated: 0, unchanged: 0, errors: [{ index: 0, name: products[0].name, message: "x" }] };
    });
    expect(sizes).toEqual([100, 50]);
    expect(totals.created).toBe(148);
    expect(totals.errors.map((e) => e.line)).toEqual([2, 102]);
  });
});
