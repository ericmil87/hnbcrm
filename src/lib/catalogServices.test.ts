// Tela: serviços e formas de preço no formulário, na lista e na exportação.
import { describe, expect, it } from "vitest";
import { catalogPriceLabel, EMPTY_CATALOG_FORM, formFromProduct, productFromForm } from "./catalogForm";
import { EMPTY_FILTERS, activeFilterCount } from "./catalogFilters";
import { filterFromScreen } from "./catalogExportUi";

const money = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;

describe("formulário", () => {
  it("sob consulta não pede preço e esquece o preço riscado", () => {
    const result = productFromForm({
      ...EMPTY_CATALOG_FORM,
      name: "Consórcio",
      itemType: "service",
      priceMode: "on_quote",
      price: "",
      compareAtPrice: "99,90",
    });
    expect(result.ok && result.product).toMatchObject({ itemType: "service", priceMode: "on_quote", priceCents: 0 });
    expect(result.ok && result.product.compareAtPriceCents).toBeUndefined();
  });

  it("'a partir de' exige o valor inicial", () => {
    const missing = productFromForm({ ...EMPTY_CATALOG_FORM, name: "Seguro", priceMode: "from", price: "" });
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.errors.price).toMatch(/valor inicial/);
    const ok = productFromForm({ ...EMPTY_CATALOG_FORM, name: "Seguro", priceMode: "from", price: "49,90" });
    expect(ok.ok && ok.product).toMatchObject({ priceMode: "from", priceCents: 4990 });
  });

  it("produto novo continua sendo produto com preço fixo; o tipo sempre vai ao servidor", () => {
    const result = productFromForm({ ...EMPTY_CATALOG_FORM, name: "Base", price: "29,90" });
    expect(result.ok && result.product).toMatchObject({ itemType: "product", priceMode: "fixed", priceCents: 2990 });
  });

  it("abrir um item sob consulta deixa o preço vazio (o 0 guardado não é preço)", () => {
    const form = formFromProduct({ name: "Consórcio", itemType: "service", priceMode: "on_quote", priceCents: 0, availability: "available", visible: true });
    expect(form).toMatchObject({ itemType: "service", priceMode: "on_quote", price: "" });
  });

  it("preço na tela nunca é R$ 0,00 para sob consulta", () => {
    expect(catalogPriceLabel({ priceCents: 0, priceMode: "on_quote" }, money)).toBe("Sob consulta");
    expect(catalogPriceLabel({ priceCents: 4990, priceMode: "from" }, money)).toBe("A partir de R$ 49,90");
    expect(catalogPriceLabel({ priceCents: 2990 }, money)).toBe("R$ 29,90");
  });
});

describe("lista", () => {
  it("o tipo conta como filtro ligado", () => {
    expect(activeFilterCount({ ...EMPTY_FILTERS, itemType: "servicos" })).toBe(1);
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
  });

  it("a exportação leva o filtro de tipo", () => {
    expect(filterFromScreen("", { ...EMPTY_FILTERS, itemType: "servicos" })).toEqual({ itemType: "service" });
    expect(filterFromScreen("", EMPTY_FILTERS)).toEqual({});
  });
});
