import { describe, expect, test } from "vitest";
import {
  buildProductSendParts,
  MAX_PRODUCTS_PER_SEND,
  resolveSendItem,
  sendSelectionError,
  type SendableProduct,
} from "./catalogSend";
import { productCaption, productLine } from "./catalogAi";
import { withTeamOrigin, TEAM_SEND_WINDOW_MS } from "./catalogOrder";
import { summarizeSales } from "./catalogOrderReport";

const product = (over: Partial<SendableProduct> = {}): SendableProduct => ({
  code: "A",
  name: "Gloss Aurora",
  priceCents: 3250,
  compareAtPriceCents: 3590,
  availability: "available",
  imageUrls: ["https://img.test/a.webp"],
  variants: [],
  ...over,
});

describe("legenda única (IA e equipe)", () => {
  test("nome numa linha, preço e preço anterior na outra; situação quando não está disponível", () => {
    expect(productCaption("Gloss", { priceCents: 3250, compareAtPriceCents: 3590, availability: "available" })).toBe(
      "Gloss\nR$ 32,50 (de R$ 35,90)",
    );
    expect(productLine("Base", { priceCents: 900, availability: "on_request" })).toBe("Base por R$ 9,00 (sob encomenda)");
  });
});

describe("produto escolhido", () => {
  test("sem variação usa o preço e a foto do produto", () => {
    expect(resolveSendItem(product())).toEqual({
      code: "A",
      label: "Gloss Aurora",
      imageUrl: "https://img.test/a.webp",
      price: { priceCents: 3250, compareAtPriceCents: 3590, availability: "available" },
    });
  });

  test("variação com preço próprio mostra só o preço dela; sem preço, o do produto", () => {
    const p = product({ variants: [{ name: "Rosa", priceCents: 2000, availability: "unavailable" }, { name: "Nude" }] });
    expect(resolveSendItem(p, "Rosa")).toMatchObject({
      variant: "Rosa",
      label: "Gloss Aurora — Rosa",
      price: { priceCents: 2000, availability: "unavailable" },
    });
    expect(resolveSendItem(p, "Rosa")!.price.compareAtPriceCents).toBeUndefined();
    expect(resolveSendItem(p, "Nude")!.price).toEqual({ priceCents: 3250, compareAtPriceCents: 3590, availability: "available" });
    expect(resolveSendItem(p, "Azul")).toBeNull();
  });

  test("limite de produtos por envio", () => {
    expect(sendSelectionError(0)).toMatch(/ao menos um/);
    expect(sendSelectionError(MAX_PRODUCTS_PER_SEND)).toBeNull();
    expect(sendSelectionError(MAX_PRODUCTS_PER_SEND + 1)).toMatch(/até 10/);
  });
});

describe("sequência enviada", () => {
  const a = resolveSendItem(product())!;
  const b = resolveSendItem(product({ code: "B", name: "Lixa", priceCents: 30, compareAtPriceCents: undefined, imageUrls: [] }))!;
  const c = resolveSendItem(product({ code: "C", name: "Base", priceCents: 1800, compareAtPriceCents: 2000, imageUrls: ["https://img.test/c.webp"] }))!;

  test("abertura, uma foto por produto e os sem foto juntos no fim", () => {
    const parts = buildProductSendParts({ intro: "  Separei estas opções:  ", items: [b, a, c] });
    expect(parts.map((p) => [p.kind, p.text])).toEqual([
      ["text", "Separei estas opções:"],
      ["photo", "Gloss Aurora\nR$ 32,50 (de R$ 35,90)"],
      ["photo", "Base\nR$ 18,00 (de R$ 20,00)"],
      ["text", "• Lixa por R$ 0,30"],
    ]);
    expect(parts[0].items).toEqual([]);
    expect(parts[3].items.map((i) => i.code)).toEqual(["B"]);
  });

  test("foto que não ficou pronta vai para a lista; repetido sai uma vez; sem abertura não há balão vazio", () => {
    const parts = buildProductSendParts({ intro: "   ", items: [a, c, a, b], photoReady: (url) => url.endsWith("c.webp") });
    expect(parts.map((p) => p.kind)).toEqual(["photo", "text"]);
    expect(parts[1].text).toBe("• Gloss Aurora por R$ 32,50 (de R$ 35,90)\n• Lixa por R$ 0,30");
  });
});

describe("venda por envio da equipe", () => {
  const now = 1_000_000_000_000;
  test("item sem origem enviado na janela vira 'team'; origem da IA e envio antigo não mudam", () => {
    const items = [
      { code: "A", quantity: 1 },
      { code: "B", quantity: 2, origin: "recommendation" as const },
      { code: "C", quantity: 1 },
      { code: "D", quantity: 1 },
    ];
    const sends = [
      { code: "A", sentAt: now - 1000 },
      { code: "B", sentAt: now - 1000 },
      { code: "C", sentAt: now - TEAM_SEND_WINDOW_MS - 1 },
    ];
    expect(withTeamOrigin(items, sends, now).map((i) => i.origin)).toEqual(["team", "recommendation", undefined, undefined]);
  });

  test("o relatório soma o vendido por envio da equipe à parte", () => {
    const totals = summarizeSales([
      {
        status: "closed",
        totalCents: 7000,
        items: [
          { code: "A", quantity: 2, unitPriceCents: 1000, origin: "team" },
          { code: "B", quantity: 1, unitPriceCents: 5000, origin: "recommendation" },
        ],
      },
    ] as Parameters<typeof summarizeSales>[0]);
    expect(totals).toMatchObject({ teamCents: 2000, teamUnits: 2, recommendationCents: 5000, pairingCents: 0 });
  });
});

describe("preço com vigência no envio", () => {
  const product = {
    code: "V1",
    name: "Curso Azul",
    priceCents: 10000,
    availability: "available" as const,
    imageUrls: [],
    variants: [{ name: "Turma A" }, { name: "Turma B", priceCents: 9000 }],
    scheduledPrices: [{ priceCents: 8000, startsAt: 1000, endsAt: 2000 }],
  };
  const text = (now: number, variant?: string) =>
    buildProductSendParts({ items: [resolveSendItem(product, variant)!], now })[0].text;

  test("a montagem resolve o preço no instante dado", () => {
    expect(text(1000)).toBe("• Curso Azul por R$ 80,00 (de R$ 100,00)");
    expect(text(2000)).toBe("• Curso Azul por R$ 100,00");
    // Variação sem preço próprio segue o produto; com preço próprio não tem faixa.
    expect(text(1500, "Turma A")).toBe("• Curso Azul — Turma A por R$ 80,00 (de R$ 100,00)");
    expect(text(1500, "Turma B")).toBe("• Curso Azul — Turma B por R$ 90,00");
  });

  test("com `now` o item já sai resolvido", () => {
    const item = resolveSendItem(product, undefined, 1500)!;
    expect(item.price).toEqual({ priceCents: 8000, compareAtPriceCents: 10000, availability: "available" });
    expect(item).not.toHaveProperty("pending");
  });
});
