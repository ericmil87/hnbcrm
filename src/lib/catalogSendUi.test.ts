import { describe, expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import {
  MAX_PRODUCTS_PER_SEND,
  messagesHint,
  previewParts,
  refreshSelection,
  selectionLabel,
  sendWarnings,
  withAvailability,
  sendItemsArg,
  sentToast,
  setVariant,
  toggleProduct,
  type PickerProduct,
} from "./catalogSendUi";

const product = (n: number, over: Partial<PickerProduct> = {}): PickerProduct => ({
  _id: `p${n}` as Id<"catalogItems">,
  code: `C${n}`,
  name: `Produto ${n}`,
  priceCents: 1000 + n,
  availability: "available",
  visible: true,
  imageUrls: [`https://img.test/${n}.jpg`],
  variants: [],
  ...over,
});

describe("seleção", () => {
  it("marca, desmarca e não passa do limite", () => {
    let selection = toggleProduct([], product(1));
    selection = toggleProduct(selection, product(2));
    expect(selection.map((s) => s.product.code)).toEqual(["C1", "C2"]);
    expect(toggleProduct(selection, product(1)).map((s) => s.product.code)).toEqual(["C2"]);
    let full = selection;
    for (let i = 3; i <= MAX_PRODUCTS_PER_SEND + 3; i++) full = toggleProduct(full, product(i));
    expect(full).toHaveLength(MAX_PRODUCTS_PER_SEND);
  });

  it("variação escolhida vai no envio; vazio volta ao produto", () => {
    const p = product(1, { variants: [{ name: "Rosa", priceCents: 500 }] });
    const selection = setVariant(toggleProduct([], p), p._id, "Rosa");
    expect(sendItemsArg(selection)).toEqual([{ productId: "p1", variant: "Rosa" }]);
    expect(sendItemsArg(setVariant(selection, p._id, ""))).toEqual([{ productId: "p1" }]);
  });
});

describe("prévia e textos", () => {
  it("mostra a mesma sequência do servidor", () => {
    const selection = [product(1), product(2, { imageUrls: [] })].reduce((acc, p) => toggleProduct(acc, p), [] as ReturnType<typeof toggleProduct>);
    const parts = previewParts(selection, "Olha só:", "BRL");
    expect(parts.map((p) => [p.kind, p.text])).toEqual([
      ["text", "Olha só:"],
      ["photo", "Produto 1\nR$ 10,01"],
      ["text", "• Produto 2 por R$ 10,02"],
    ]);
  });

  it("contador, aviso de mensagens e confirmação", () => {
    expect(selectionLabel(1)).toBe("Seleção: 1 de 10");
    expect(selectionLabel(3)).toBe("Seleção: 3 de 10");
    expect(messagesHint(1)).toBe("Será enviada 1 mensagem.");
    expect(messagesHint(4)).toBe("Serão 4 mensagens, enviadas uma a uma.");
    expect(sentToast(1)).toBe("Enviados: 1 item");
    expect(sentToast(3)).toBe("Enviados: 3 itens");
  });
});

describe("disponibilidade no envio", () => {
  it("avisa reservado e indisponível, pela variação escolhida quando ela tem situação própria", () => {
    const sold = product(1, { availability: "unavailable" });
    const onRequest = product(2, { availability: "on_request" });
    const withVariant = product(3, { variants: [{ name: "Azul", availability: "reserved" }] });
    expect(
      sendWarnings([{ product: sold }, { product: onRequest }, { product: withVariant, variant: "Azul" }, { product: product(4) }]),
    ).toEqual([
      { id: "p1", label: "Produto 1", availability: "unavailable" },
      { id: "p3", label: "Produto 3 — Azul", availability: "reserved" },
    ]);
  });

  it("a prévia usa a linha atual do servidor; fora da busca ou sem a variação fica a escolhida", () => {
    const a = product(1);
    const b = product(2, { variants: [{ name: "Azul" }] });
    const fresh = refreshSelection(
      [{ product: a }, { product: b, variant: "Azul" }, { product: product(3) }],
      [product(1, { priceCents: 500 }), product(2, { priceCents: 700 })],
    );
    expect(fresh.map((s) => s.product.priceCents)).toEqual([500, 1002, 1003]);
  });

  it("troca só a disponibilidade, sem mexer quando não há mudança pendente", () => {
    const a = product(1);
    expect(withAvailability(a, "reserved").availability).toBe("reserved");
    expect(withAvailability(a, undefined)).toBe(a);
  });
});
