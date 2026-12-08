import { describe, expect, test } from "vitest";
import {
  CARD_GRACE_DAYS,
  checkoutAbandoned,
  cardGraceFor,
  checkoutExternalReference,
  last4Of,
  matchSubscription,
  newCheckoutNonce,
  nextReconcileDelay,
  parseCardCheckoutFlag,
  parseCheckoutExternalReference,
  type PendingCheckout,
  type SubscriptionCandidate,
} from "./checkoutLink";

const ORG = "k57abcdefghijklmnopqrstuv0123456";
const OTHER = "k57zzzzzzzzzzzzzzzzzzzzzz9999999";
const DAY = 86_400_000;
const pending: PendingCheckout = {
  checkoutId: "3bd00821-a87f-4a05-8010-cae7fa62e32d",
  kind: "new",
  plan: "profissional",
  cycle: "monthly",
  groupsAddon: false,
  monthlyCents: 49_700,
  valueCents: 49_700,
  nextDueDate: "2027-01-06",
  nonce: "a1b2c3d4e5f6a7b8c9d0e1f2",
  createdAt: 1_000,
  expiresAt: 1_000 + 60 * 60_000,
};
// Forma da assinatura relida no spike (`03x-subscription-api-cartao-d30.json`), com o elo do checkout.
const sub = (over: Partial<SubscriptionCandidate> = {}): SubscriptionCandidate => ({
  id: "sub_hkqpvqvm76iggh4z",
  customer: "cus_000010284466",
  value: 497.0,
  cycle: "MONTHLY",
  billingType: "CREDIT_CARD",
  checkoutSession: pending.checkoutId,
  externalReference: null,
  status: "ACTIVE",
  deleted: false,
  ...over,
});
const match = (c: SubscriptionCandidate, ownerOrgId: string | null = null) => matchSubscription(pending, c, { organizationId: ORG, ownerOrgId });

describe("matchSubscription", () => {
  test("checkoutSession igual + cartão + ciclo + valor em centavos = vincula", () => {
    expect(match(sub())).toEqual({ ok: true });
  });
  test("o Asaas NÃO copia o externalReference do checkout (E2E 08/12): sem checkoutSession, nem o nosso externalReference vincula", () => {
    expect(match(sub({ checkoutSession: null, externalReference: checkoutExternalReference(ORG, pending.nonce) }))).toEqual({ ok: false, reason: "no_link_key" });
    // O caso real do sandbox: checkoutSession igual e externalReference null.
    expect(match(sub({ externalReference: null }))).toEqual({ ok: true });
  });
  test("sem elo nenhum (assinatura criada por API, checkoutSession null) não vincula", () => {
    expect(match(sub({ checkoutSession: null }))).toEqual({ ok: false, reason: "no_link_key" });
  });
  test("checkoutSession de OUTRO checkout recusa mesmo com o nosso externalReference", () => {
    expect(match(sub({ checkoutSession: "outro", externalReference: checkoutExternalReference(ORG, pending.nonce) }))).toEqual({
      ok: false,
      reason: "checkout_session",
    });
  });
  test("externalReference de outra org/nonce recusa; o id puro da org é tolerado", () => {
    expect(match(sub({ externalReference: checkoutExternalReference(OTHER, pending.nonce) }))).toEqual({ ok: false, reason: "external_reference" });
    expect(match(sub({ externalReference: checkoutExternalReference(ORG, "ffffffffffffffffffffffff") }))).toEqual({ ok: false, reason: "external_reference" });
    expect(match(sub({ externalReference: ORG }))).toEqual({ ok: true });
  });
  test("fatura (UNDEFINED), ciclo, valor, inativa e dono em outra org recusam", () => {
    expect(match(sub({ billingType: "UNDEFINED" }))).toEqual({ ok: false, reason: "billing_type" });
    expect(match(sub({ cycle: "YEARLY" }))).toEqual({ ok: false, reason: "cycle" });
    expect(match(sub({ value: 497.01 }))).toEqual({ ok: false, reason: "value" });
    expect(match(sub({ value: undefined }))).toEqual({ ok: false, reason: "value" });
    expect(match(sub({ status: "INACTIVE" }))).toEqual({ ok: false, reason: "inactive" });
    expect(match(sub({ deleted: true }))).toEqual({ ok: false, reason: "inactive" });
    expect(match(sub(), OTHER)).toEqual({ ok: false, reason: "owned_elsewhere" });
    expect(match(sub(), ORG)).toEqual({ ok: true });
  });
  test("§3.3: criada a partir do dia (Brasília) de createdAt − 5 min; o Asaas só dá o dia", () => {
    const createdAt = Date.UTC(2026, 11, 7, 3, 2); // 07/12 00:02 BRT: −5 min cai em 06/12
    const p = { ...pending, createdAt };
    const m = (dateCreated?: string) => matchSubscription(p, sub({ dateCreated }), { organizationId: ORG, ownerOrgId: null });
    expect(m("2026-12-07")).toEqual({ ok: true });
    expect(m("2026-12-06")).toEqual({ ok: true });
    expect(m("2026-12-05")).toEqual({ ok: false, reason: "too_old" });
    expect(m("2026-12-07 10:00:00")).toEqual({ ok: true });
    expect(m(undefined)).toEqual({ ok: true });
    const midday = { ...pending, createdAt: Date.UTC(2026, 11, 7, 15) };
    expect(matchSubscription(midday, sub({ dateCreated: "2026-12-06" }), { organizationId: ORG, ownerOrgId: null })).toEqual({ ok: false, reason: "too_old" });
  });

  test("valor em reais com ponto flutuante casa pelos centavos", () => {
    expect(matchSubscription({ ...pending, valueCents: 497_000, cycle: "yearly" }, sub({ value: 4970.0, cycle: "YEARLY" }), { organizationId: ORG, ownerOrgId: null })).toEqual({ ok: true });
    expect(matchSubscription({ ...pending, valueCents: 19_710 }, sub({ value: 197.1 }), { organizationId: ORG, ownerOrgId: null })).toEqual({ ok: true });
  });
});

describe("externalReference e nonce", () => {
  test("round-trip e formatos estranhos", () => {
    const nonce = newCheckoutNonce();
    expect(nonce).toMatch(/^[a-f0-9]{24}$/);
    expect(newCheckoutNonce()).not.toBe(nonce);
    expect(parseCheckoutExternalReference(checkoutExternalReference(ORG, nonce))).toEqual({ organizationId: ORG, nonce });
    expect(parseCheckoutExternalReference(ORG)).toBeNull();
    expect(parseCheckoutExternalReference("spike-org-1")).toBeNull();
    expect(parseCheckoutExternalReference(null)).toBeNull();
    expect(parseCheckoutExternalReference(`${ORG}:XYZ`)).toBeNull();
  });
});

describe("flag BILLING_CARD_CHECKOUT (D7)", () => {
  test("ausente, off e lixo = desligado; on = todos; orgs: = só a lista", () => {
    expect(parseCardCheckoutFlag(undefined, ORG)).toBe(false);
    expect(parseCardCheckoutFlag("", ORG)).toBe(false);
    expect(parseCardCheckoutFlag("off", ORG)).toBe(false);
    expect(parseCardCheckoutFlag("true", ORG)).toBe(false);
    expect(parseCardCheckoutFlag("on", ORG)).toBe(true);
    expect(parseCardCheckoutFlag(" ON ", ORG)).toBe(true);
    expect(parseCardCheckoutFlag(`orgs:${ORG}`, ORG)).toBe(true);
    expect(parseCardCheckoutFlag(`orgs: ${OTHER} , ${ORG} `, ORG)).toBe(true);
    expect(parseCardCheckoutFlag(`orgs:${OTHER}`, ORG)).toBe(false);
    expect(parseCardCheckoutFlag("orgs:", ORG)).toBe(false);
  });
});

describe("carência e conciliação", () => {
  test("carência só para teste válido: trialEndsAt + 3 dias", () => {
    expect(cardGraceFor({ status: "trial", trialEndsAt: 10 * DAY }, DAY)).toBe(10 * DAY + CARD_GRACE_DAYS * DAY);
    expect(cardGraceFor({ status: "trial", trialEndsAt: DAY }, 2 * DAY)).toBeUndefined();
    expect(cardGraceFor({ status: "read_only", trialEndsAt: 10 * DAY }, DAY)).toBeUndefined();
    expect(cardGraceFor({ status: "legacy" }, DAY)).toBeUndefined();
    expect(cardGraceFor(null, DAY)).toBeUndefined();
  });
  test("cadeia 5 min / 30 min / 2 h / 24 h contada da criação; depois acaba", () => {
    expect(nextReconcileDelay(0, 0, 0)).toBe(5 * 60_000);
    expect(nextReconcileDelay(0, 1, 5 * 60_000)).toBe(25 * 60_000);
    expect(nextReconcileDelay(0, 2, 30 * 60_000)).toBe(90 * 60_000);
    expect(nextReconcileDelay(0, 3, 2 * 3_600_000)).toBe(22 * 3_600_000);
    expect(nextReconcileDelay(0, 4, 0)).toBeNull();
    expect(nextReconcileDelay(0, 1, DAY)).toBe(0);
  });
  test("abandonado só 1 h depois de expirar", () => {
    expect(checkoutAbandoned(pending, pending.expiresAt)).toBe(false);
    expect(checkoutAbandoned(pending, pending.expiresAt + 60 * 60_000 + 1)).toBe(true);
  });
  test("final do cartão: só os 4 dígitos", () => {
    expect(last4Of("****2220")).toBe("2220");
    expect(last4Of(null)).toBeUndefined();
    expect(last4Of("****")).toBeUndefined();
  });
});
