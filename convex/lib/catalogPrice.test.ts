import { describe, expect, test } from "vitest";
import {
  effectivePrice,
  nextPriceChange,
  validateScheduledPrices,
  withEffectivePrice,
  type PricedItem,
} from "./catalogPrice";

// Meia-noite de São Paulo (UTC-3): o servidor só compara instantes, quem escolhe o fuso é a tela.
const day = (d: number) => Date.UTC(2027, 0, d, 3);
const item = (extra: Partial<PricedItem> = {}): PricedItem => ({ priceCents: 10000, ...extra });
const promo = item({ scheduledPrices: [{ priceCents: 8000, startsAt: day(10), endsAt: day(15), label: "Janeiro" }] });
const at = (it: PricedItem, now: number) => effectivePrice(it, now).priceCents;

describe("effectivePrice", () => {
  test("bordas da faixa: início vale, fim já não vale", () => {
    expect(at(promo, 0)).toBe(10000);
    expect(at(promo, day(10) - 1)).toBe(10000);
    expect(at(promo, day(10))).toBe(8000);
    expect(at(promo, day(15) - 1)).toBe(8000);
    expect(at(promo, day(15))).toBe(10000);
  });

  test("devolve origem, rótulo, fim e preço base", () => {
    expect(effectivePrice(promo, day(12))).toEqual({
      priceCents: 8000, source: "scheduled", label: "Janeiro", endsAt: day(15), basePriceCents: 10000,
    });
    expect(effectivePrice(promo, day(20))).toEqual({ priceCents: 10000, source: "base", basePriceCents: 10000 });
  });

  test("faixa sem fim, faixa futura e faixa passada", () => {
    const open = item({ scheduledPrices: [{ priceCents: 12000, startsAt: day(10) }] });
    expect(at(open, day(9))).toBe(10000);
    expect(effectivePrice(open, day(400))).toEqual({ priceCents: 12000, source: "scheduled", basePriceCents: 10000 });
    expect(at(item({ scheduledPrices: [{ priceCents: 1, startsAt: day(10), endsAt: day(11) }] }), day(30))).toBe(10000);
  });

  test("faixas encostadas: no instante da virada vale a que começa", () => {
    const lots = item({
      scheduledPrices: [
        { priceCents: 8000, startsAt: day(1), endsAt: day(10) },
        { priceCents: 9000, startsAt: day(10), endsAt: day(20) },
      ],
    });
    expect([at(lots, day(10) - 1), at(lots, day(10)), at(lots, day(20))]).toEqual([8000, 9000, 10000]);
  });

  test("sobreposição de dado antigo: vence o início mais recente, em qualquer ordem da lista", () => {
    const ranges = [
      { priceCents: 8000, startsAt: day(1) },
      { priceCents: 9000, startsAt: day(5), endsAt: day(20) },
    ];
    expect(at(item({ scheduledPrices: ranges }), day(7))).toBe(9000);
    expect(at(item({ scheduledPrices: [...ranges].reverse() }), day(7))).toBe(9000);
    expect(at(item({ scheduledPrices: ranges }), day(25))).toBe(8000);
    const tie = [{ priceCents: 900, startsAt: day(1) }, { priceCents: 800, startsAt: day(1) }];
    expect(at(item({ scheduledPrices: tie }), day(2))).toBe(800);
    expect(at(item({ scheduledPrices: [...tie].reverse() }), day(2))).toBe(800);
  });

  test("sob consulta ignora faixa que tenha sobrado no cadastro", () => {
    const quote = item({ priceCents: 0, priceMode: "on_quote", scheduledPrices: [{ priceCents: 500, startsAt: day(1) }] });
    expect(effectivePrice(quote, day(2)).source).toBe("base");
    expect(nextPriceChange(quote, 0)).toBeNull();
    expect(withEffectivePrice(quote, day(2))).toBe(quote);
  });
});

describe("withEffectivePrice", () => {
  test("sem faixa vigente é o próprio item", () => {
    expect(withEffectivePrice(promo, day(1))).toBe(promo);
  });

  test("promoção sem 'de' no cadastro mostra o preço base como anterior", () => {
    const shown = withEffectivePrice(promo, day(12));
    expect(shown).toEqual({ priceCents: 8000, compareAtPriceCents: 10000 });
    expect(withEffectivePrice(shown, day(12))).toEqual(shown);
    expect(promo.priceCents).toBe(10000);
  });

  test("o 'de' do cadastro fica; reajuste para cima não inventa nem mantém 'de' menor", () => {
    const withBefore = { ...promo, compareAtPriceCents: 13000 };
    expect(withEffectivePrice(withBefore, day(12)).compareAtPriceCents).toBe(13000);
    const raise = item({ compareAtPriceCents: 11000, scheduledPrices: [{ priceCents: 12000, startsAt: day(1) }] });
    expect(withEffectivePrice(raise, day(2))).toEqual({ priceCents: 12000 });
  });

  test("'a partir de' troca o valor e não ganha 'de'; variações ficam como estão", () => {
    const from = { ...promo, priceMode: "from" as const, variants: [{ name: "P", priceCents: 700 }] };
    expect(withEffectivePrice(from, day(12))).toEqual({ priceCents: 8000, priceMode: "from", variants: from.variants });
  });
});

describe("nextPriceChange", () => {
  test("início, fim e nada mais", () => {
    expect(nextPriceChange(promo, day(1))).toBe(day(10));
    expect(nextPriceChange(promo, day(10))).toBe(day(15));
    expect(nextPriceChange(promo, day(15))).toBeNull();
  });

  test("virada entre faixas de mesmo valor não é mudança", () => {
    const same = item({
      scheduledPrices: [
        { priceCents: 8000, startsAt: day(1), endsAt: day(10) },
        { priceCents: 8000, startsAt: day(10), endsAt: day(20) },
      ],
    });
    expect(nextPriceChange(same, day(2))).toBe(day(20));
  });
});

describe("validateScheduledPrices", () => {
  const range = (from: number, to?: number, extra: object = {}) => ({
    priceCents: 100, startsAt: day(from), ...(to === undefined ? {} : { endsAt: day(to) }), ...extra,
  });
  const run = (ranges: ReturnType<typeof range>[], priceMode?: "on_quote" | "from") => () =>
    validateScheduledPrices({ priceMode }, ranges, { timeZone: "America/Sao_Paulo" });

  test("ordena, apara o rótulo, aceita encostadas, passadas e a última sem fim", () => {
    expect(run([range(20), range(1, 10, { label: "  Lote 1 " }), range(10, 20, { label: "  " })])()).toEqual([
      range(1, 10, { label: "Lote 1" }),
      range(10, 20),
      range(20),
    ]);
    expect(run([])()).toEqual([]);
    expect(run([], "on_quote")()).toEqual([]);
  });

  test("sobreposição nomeia as duas, por rótulo ou data", () => {
    expect(run([range(1, 11, { label: "Lote 1" }), range(10, 20)])).toThrow(
      /As faixas "Lote 1" \(01\/01\/2027.*e de 10\/01\/2027.*se sobrepõem/,
    );
    expect(run([range(1), range(10, 20, { label: "Lote 2" })])).toThrow(/não tem fim.*"Lote 2".*última/);
    expect(run([range(1), range(10)])).toThrow(/não tem fim/);
    expect(run([range(5, 9), range(5, 9)])).toThrow(/se sobrepõem/);
  });

  test("recusas", () => {
    expect(run([range(1, 2)], "on_quote")).toThrow(/sob consulta/);
    expect(run([1, 3, 5, 7, 9, 11].map((d) => range(d, d + 1)))).toThrow(/no máximo 5/);
    for (const priceCents of [0, -1, 1.5, NaN, Infinity, 1_000_000_001]) {
      expect(run([range(1, 2, { priceCents })]), String(priceCents)).toThrow(/valor maior que zero/);
    }
    for (const startsAt of [0, -1, 1.5, NaN, Infinity, Date.UTC(2101, 0, 1)]) {
      expect(run([range(1, undefined, { startsAt })]), String(startsAt)).toThrow(/data de início/);
    }
    expect(run([range(1, 2, { endsAt: Infinity })])).toThrow(/data de fim/);
    expect(run([range(2, 2)])).toThrow(/depois do início/);
    expect(run([range(3, 2)])).toThrow(/depois do início/);
    expect(run([range(1, 2, { label: "x".repeat(81) })])).toThrow(/80 caracteres/);
    expect(run([range(1, 2, { label: "a\nb" })])).toThrow(/uma linha/);
    expect(run([range(1, 2, { priceCents: 1_000_000_000, label: "x".repeat(80) })])).not.toThrow();
  });
});
