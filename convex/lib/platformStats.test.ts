import { describe, expect, it } from "vitest";
import { monthlyRecurringCents, previousSpDay, spDayKey, spDayStart, statusBucket, PLATFORM_METRICS } from "./platformStats";

const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);

describe("dia civil de São Paulo (UTC−3)", () => {
  it("vira à meia-noite de SP (03:00 UTC), não à meia-noite UTC", () => {
    expect(spDayKey(Date.UTC(2026, 11, 10, 2, 59, 59, 999))).toBe("2026-12-09");
    expect(spDayKey(Date.UTC(2026, 11, 10, 3, 0, 0, 0))).toBe("2026-12-10");
    expect(spDayKey(Date.UTC(2026, 11, 11, 0, 30))).toBe("2026-12-10");
  });

  it("spDayStart é o inverso e recusa formato/data inválidos", () => {
    expect(spDayStart("2026-12-10")).toBe(Date.UTC(2026, 11, 10, 3));
    expect(spDayKey(spDayStart("2026-12-10")!)).toBe("2026-12-10");
    expect(spDayKey(spDayStart("2026-12-10")! - 1)).toBe("2026-12-09");
    expect(spDayStart("2026-02-30")).toBeNull();
    expect(spDayStart("10/12/2026")).toBeNull();
  });

  it("dia anterior atravessa mês e ano", () => {
    expect(previousSpDay("2026-03-01")).toBe("2026-02-28");
    expect(previousSpDay("2027-01-01")).toBe("2026-12-31");
  });
});

describe("métricas", () => {
  it("união fixa (contrato com o suporte)", () => {
    expect([...PLATFORM_METRICS]).toEqual([
      "signups",
      "orgsCreated",
      "trialsStarted",
      "subscriptionsActivated",
      "subscriptionsCanceled",
      "paymentsCount",
      "paymentsCents",
      "refundsCents",
      "ticketsOpened",
      "channelsConnected",
      "orgsActivated",
      "firstPayments",
      "activeUsers",
      "activeOrgs",
      "orgsFirstAiAttendance",
    ]);
  });
});

type Billing = NonNullable<Parameters<typeof monthlyRecurringCents>[0]["billing"]>;
const org = (billing: Partial<Billing> | undefined, demoMode = false) => ({
  billing: billing ? ({ updatedAt: 0, status: "active", plan: "profissional", ...billing } as Billing) : undefined,
  settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(demoMode ? { demoMode: true } : {}) },
});

describe("monthlyRecurringCents (MRR)", () => {
  it("usa chargeCents da assinatura; anual ÷ 12; trimestral ÷ 3", () => {
    expect(monthlyRecurringCents(org({}), { chargeCents: 49700, billingCycle: "monthly" }, NOW)).toBe(49700);
    expect(monthlyRecurringCents(org({}), { chargeCents: 497000, billingCycle: "yearly" }, NOW)).toBe(41417);
    expect(monthlyRecurringCents(org({}), { chargeCents: 150000, billingCycle: "quarterly" }, NOW)).toBe(50000);
  });

  it("past_due conta; legacy, sem billing, trial, read_only, canceled não", () => {
    const sub = { chargeCents: 19700, billingCycle: "monthly" as const };
    expect(monthlyRecurringCents(org({ status: "past_due" }), sub, NOW)).toBe(19700);
    for (const status of ["legacy", "trial", "read_only", "canceled"] as const) {
      expect(monthlyRecurringCents(org({ status }), sub, NOW), status).toBe(0);
    }
    expect(monthlyRecurringCents(org(undefined), sub, NOW)).toBe(0);
    expect(monthlyRecurringCents(org({ plan: undefined }), sub, NOW)).toBe(0);
  });

  it("exclui VIP (quiet) e org de demonstração", () => {
    const sub = { chargeCents: 99700, billingCycle: "monthly" as const };
    expect(monthlyRecurringCents(org({ quiet: true }), sub, NOW)).toBe(0);
    expect(monthlyRecurringCents(org({}, true), sub, NOW)).toBe(0);
  });

  it("100% de desconto (cobrança zero) = 0", () => {
    expect(monthlyRecurringCents(org({}), { chargeCents: 0, billingCycle: "monthly" }, NOW)).toBe(0);
    expect(monthlyRecurringCents(org({}), { billingCycle: "monthly", discount: { kind: "commercial", pct: 100 } }, NOW)).toBe(0);
  });

  it("sem chargeCents: tabela + add-ons + desconto válido; anual = 10 mensalidades ÷ 12", () => {
    // Essencial 197 + 2 canais extras (2 × 79) + Grupos 99 = 454
    const ess = org({ plan: "essencial", extraChannels: 2, addons: { groups: true } });
    expect(monthlyRecurringCents(ess, null, NOW)).toBe(45400);
    expect(monthlyRecurringCents(ess, { billingCycle: "yearly" }, NOW)).toBe(Math.round((454 * 10 * 100) / 12));
    expect(monthlyRecurringCents(ess, { billingCycle: "monthly", discount: { kind: "founder", pct: 50 } }, NOW)).toBe(22700);
    // Desconto vencido não vale.
    expect(monthlyRecurringCents(ess, { billingCycle: "monthly", discount: { kind: "founder", pct: 50, until: NOW - 1 } }, NOW)).toBe(45400);
    // Trava de preço do plano (founder) substitui a base.
    expect(monthlyRecurringCents(org({ plan: "profissional", priceLock: { kind: "founder", monthlyBrl: 297 } }), null, NOW)).toBe(29700);
  });

  it("statusBucket: sem billing = legacy", () => {
    expect(statusBucket({ billing: undefined })).toBe("legacy");
    expect(statusBucket(org({ status: "trial" }))).toBe("trial");
  });
});
