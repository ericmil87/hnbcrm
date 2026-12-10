import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SUBSCRIPTION_DESCRIPTION_MAX,
  currentPlanAddons,
  descriptionNeedsUpdate,
  expectedSubscriptionDescription,
  subscriptionDescription,
} from "./subscriptionDescription";
import { setSubscriptionDescription, updateSubscription } from "./asaasApi";

describe("subscriptionDescription", () => {
  it("plano + ciclo + extras + Grupos com IA, em PT-BR", () => {
    expect(subscriptionDescription({ plan: "essencial", cycle: "monthly", extraChannels: 2, groupsAddon: true })).toBe(
      "HNBCRM Essencial mensal + 2 canais extras + Grupos com IA"
    );
    expect(subscriptionDescription({ plan: "profissional", cycle: "yearly" })).toBe("HNBCRM Profissional anual");
    expect(subscriptionDescription({ plan: "escala", cycle: "monthly", extraChannels: 1 })).toBe("HNBCRM Escala mensal + 1 canal extra");
  });

  it("Grupos com IA só no plano que tem o add-on; extras inválidos somem", () => {
    expect(subscriptionDescription({ plan: "profissional", cycle: "monthly", groupsAddon: true })).toBe("HNBCRM Profissional mensal");
    for (const n of [0, -1, Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
      expect(subscriptionDescription({ plan: "essencial", cycle: "monthly", extraChannels: n })).toBe("HNBCRM Essencial mensal");
    }
  });

  it("nunca passa do limite (corte defensivo)", () => {
    const d = subscriptionDescription({ plan: "empresa", cycle: "yearly", extraChannels: 10 ** 15, groupsAddon: true });
    expect(d.length).toBeLessThanOrEqual(SUBSCRIPTION_DESCRIPTION_MAX);
  });
});

describe("expectedSubscriptionDescription", () => {
  const billing = { plan: "essencial" as const, status: "active", extraChannels: 1, addons: { groups: true } };
  const sub = { providerSubscriptionId: "sub_1", billingCycle: "monthly" as const, addons: { extraChannels: 2, groupsAddon: true } };

  it("assinatura vinculada: plano atual com os add-ons em vigor (billing, mesma fonte do ciclo de vida)", () => {
    expect(expectedSubscriptionDescription(billing, sub)).toBe("HNBCRM Essencial mensal + 1 canal extra + Grupos com IA");
    expect(currentPlanAddons(billing)).toEqual({ groupsAddon: true, extraChannels: 1 });
    expect(currentPlanAddons(undefined)).toEqual({ groupsAddon: false, extraChannels: 0 });
  });

  it("plano pendente (checkout pago aguardando ativação) vale", () => {
    expect(expectedSubscriptionDescription({ status: "trial", plan: "essencial" }, { ...sub, addons: {}, pendingPlanChange: { plan: "escala" } })).toBe(
      "HNBCRM Escala mensal"
    );
    // Add-ons do checkout ainda não ativado vêm da assinatura gravada com ele.
    expect(expectedSubscriptionDescription({ status: "trial", plan: "essencial" }, { ...sub, pendingPlanChange: { plan: "essencial" } })).toBe(
      "HNBCRM Essencial mensal + 2 canais extras + Grupos com IA"
    );
  });

  it("troca agendada vale (o PUT de valor/ciclo dela já foi feito)", () => {
    expect(
      expectedSubscriptionDescription(billing, { ...sub, scheduledChange: { plan: "profissional", cycle: "yearly", groupsAddon: false, extraChannels: 0 } })
    ).toBe("HNBCRM Profissional anual");
  });

  it("não mexe: sem assinatura (legacy), cancelamento agendado, cancelada, sem plano, trimestral", () => {
    expect(expectedSubscriptionDescription({ status: "legacy" }, { billingCycle: "monthly" })).toBeNull();
    expect(expectedSubscriptionDescription(billing, null)).toBeNull();
    expect(expectedSubscriptionDescription(undefined, sub)).toBeNull();
    expect(expectedSubscriptionDescription(billing, { ...sub, cancelAt: 1 })).toBeNull();
    expect(expectedSubscriptionDescription({ ...billing, status: "canceled" }, sub)).toBeNull();
    expect(expectedSubscriptionDescription({ status: "legacy" }, sub)).toBeNull();
    expect(expectedSubscriptionDescription(billing, { ...sub, billingCycle: "quarterly" })).toBeNull();
  });

  it("descriptionNeedsUpdate: só vazia ou no formato antigo; formato novo diferente nunca é sobrescrito", () => {
    expect(descriptionNeedsUpdate(null, "HNBCRM Essencial mensal")).toBe(true);
    expect(descriptionNeedsUpdate("", "HNBCRM Essencial mensal")).toBe(true);
    expect(descriptionNeedsUpdate("HNBCRM · plano Essencial", "HNBCRM Essencial mensal")).toBe(true);
    expect(descriptionNeedsUpdate("HNBCRM · plano Profissional (anual)", "HNBCRM Essencial mensal")).toBe(true);
    expect(descriptionNeedsUpdate(" HNBCRM Essencial mensal ", "HNBCRM Essencial mensal")).toBe(false);
    expect(descriptionNeedsUpdate("HNBCRM Profissional mensal", "HNBCRM Essencial mensal")).toBe(false);
  });
});

describe("porta asaasApi: corpo do PUT da descrição", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("setSubscriptionDescription manda SÓ description + updatePendingPayments:false (nunca value/nextDueDate)", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, method: String(init.method), body: JSON.parse(String(init.body)) });
        return new Response("{}", { status: 200 });
      })
    );
    await setSubscriptionDescription("sub_1", "HNBCRM Essencial mensal");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url.endsWith("/subscriptions/sub_1")).toBe(true);
    // Sandbox 09/12: `true` reaplicaria o valor atual da assinatura nas cobranças PENDING.
    expect(calls[0].body).toEqual({ description: "HNBCRM Essencial mensal", updatePendingPayments: false });

    await updateSubscription("sub_1", { value: 197, cycle: "MONTHLY", description: "HNBCRM Essencial mensal", updatePendingPayments: true });
    expect(calls[1].body).toEqual({ value: 197, cycle: "MONTHLY", description: "HNBCRM Essencial mensal", updatePendingPayments: true });
  });
});
