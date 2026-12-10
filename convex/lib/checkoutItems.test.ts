/**
 * Itens da página do cartão (T5): nome ≤ 30 e descrição ≤ 150 em TODAS as combinações de plano, ciclo,
 * canais extras e add-on; soma dos itens = valor da cobrança (o vínculo compara o valor da assinatura).
 */
import { describe, expect, test } from "vitest";
import { checkoutItems, ITEM_DESCRIPTION_MAX, ITEM_NAME_MAX } from "./checkoutItems";
import { CHECKOUT_PLANS, priceCheckout, type CheckoutCycle } from "./checkoutPricing";
import { PLANS } from "./plans";

const NOW = Date.UTC(2026, 11, 9, 15);
const cents = (items: { value: number }[]) => items.reduce((s, i) => s + Math.round(i.value * 100), 0);

describe("checkoutItems", () => {
  test("todas as combinações: limites de tamanho e soma exata", () => {
    let combos = 0;
    for (const plan of CHECKOUT_PLANS) {
      const maxExtra = PLANS[plan].maxExtraChannels ?? 20;
      for (const cycle of ["monthly", "yearly"] as CheckoutCycle[]) {
        for (const groupsAddon of PLANS[plan].groupsAddonMax !== undefined ? [false, true] : [false]) {
          for (let extraChannels = 0; extraChannels <= maxExtra; extraChannels++) {
            const priced = priceCheckout({ plan, cycle, groupsAddon, billing: { extraChannels }, now: NOW });
            if (!priced.ok) throw new Error("preço");
            const items = checkoutItems({ plan, cycle, groupsAddon, extraChannels, chargeBrl: priced.price.chargeBrl });
            const label = `${plan}/${cycle}/${groupsAddon}/${extraChannels}`;
            for (const i of items) {
              expect(i.name.length, label).toBeLessThanOrEqual(ITEM_NAME_MAX);
              expect(i.name.length, label).toBeGreaterThan(0);
              expect(i.description.length, label).toBeLessThanOrEqual(ITEM_DESCRIPTION_MAX);
              expect(i.value, label).toBeGreaterThan(0);
              expect(i.quantity).toBe(1);
            }
            expect(cents(items), label).toBe(Math.round(priced.price.chargeBrl * 100));
            expect(items.length, label).toBe(1 + (extraChannels > 0 ? 1 : 0) + (groupsAddon ? 1 : 0));
            combos++;
          }
        }
      }
    }
    expect(combos).toBeGreaterThan(10);
  });

  test("Essencial + 1 canal + Grupos (mensal): três linhas, 197 + 79 + 99 = 375 (sonda S7)", () => {
    const items = checkoutItems({ plan: "essencial", cycle: "monthly", groupsAddon: true, extraChannels: 1, chargeBrl: 375 });
    expect(items.map((i) => [i.name, i.value])).toEqual([
      ["HNBCRM Essencial", 197],
      ["1 canal extra", 79],
      ["Grupos com IA", 99],
    ]);
  });

  test("anual: canais e add-on a 10 meses; o maior nome (Profissional anual) cabe em 30", () => {
    const items = checkoutItems({ plan: "profissional", cycle: "yearly", groupsAddon: false, extraChannels: 2, chargeBrl: (497 + 2 * 79) * 10 });
    expect(items[0].name).toBe("HNBCRM Profissional (anual)");
    expect(items[1]).toMatchObject({ name: "2 canais extras", value: 1580 });
    expect(cents(items)).toBe((497 + 158) * 1000);
  });

  test("trava de preço / desconto: o desconto fica na linha do plano; soma continua exata", () => {
    const priced = priceCheckout({
      plan: "essencial", cycle: "monthly", groupsAddon: true,
      billing: { plan: "essencial", extraChannels: 1, priceLock: { kind: "founder", monthlyBrl: 147, discountPct: 10 } }, now: NOW,
    });
    if (!priced.ok) throw new Error("preço");
    const items = checkoutItems({ plan: "essencial", cycle: "monthly", groupsAddon: true, extraChannels: 1, chargeBrl: priced.price.chargeBrl });
    expect(cents(items)).toBe(Math.round(priced.price.chargeBrl * 100));
    expect(items[1].value).toBe(79);
    expect(items[2].value).toBe(99);
    expect(items[0].value).toBeLessThan(147);
  });

  test("valor negociado abaixo dos extras: 1 item com a composição na descrição", () => {
    const items = checkoutItems({ plan: "essencial", cycle: "monthly", groupsAddon: true, extraChannels: 3, chargeBrl: 150 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: "HNBCRM Essencial", value: 150 });
    expect(items[0].description).toContain("3 canais extras");
    expect(items[0].description).toContain("Grupos com IA");
  });

  test("Grupos só conta no plano que tem o add-on", () => {
    const items = checkoutItems({ plan: "escala", cycle: "monthly", groupsAddon: true, extraChannels: 0, chargeBrl: 997 });
    expect(items).toHaveLength(1);
  });
});
