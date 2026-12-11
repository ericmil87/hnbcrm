import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import {
  VIP_TRIAL_DAYS,
  acknowledgedItemKeys,
  activatesPlanOf,
  isLiveChangedError,
  liveSaleWarning,
  adminActionLabel,
  isLiveSubscriptionError,
  isStaleVipError,
  liveInfoOf,
  liveSubscriptionLines,
  parseAdminError,
  vipActionsFor,
  adminActionDetailLines,
  liveItemLabel,
  liveItemSummary,
  vipActionLabel,
  vipBadge,
  vipErrorMessage,
  vipReasonError,
  type LiveSubscriptionInfo,
} from "./adminVip";
import { TRIAL_EXTENSION_DAYS } from "../../convex/lib/trialExtension";

const live: LiveSubscriptionInfo = {
  billingStatus: "active",
  plan: "escala",
  billingCycle: "monthly",
  chargeCents: 19900,
  paymentMethod: "card",
  currentPeriodEnd: Date.UTC(2027, 0, 10),
  cancelAt: null,
  hasPendingPayment: true,
  items: [
    { kind: "subscription", providerId: "sub_111", plan: "escala", billingCycle: "monthly", valueCents: 19900, since: Date.UTC(2026, 5, 1) },
    { kind: "open_checkout", providerId: "chk_222", plan: "empresa", billingCycle: "yearly", valueCents: 99000, since: null },
  ],
};

describe("VIP actions and badge come from the server verdict", () => {
  it("plain legacy gets both actions, a marked VIP only 'unset', a paying org only 'set'", () => {
    expect(vipActionsFor({ canSetVip: true, canUnsetVip: true })).toEqual(["set", "unset"]);
    expect(vipActionsFor({ canSetVip: false, canUnsetVip: true })).toEqual(["unset"]);
    expect(vipActionsFor({ canSetVip: true, canUnsetVip: false })).toEqual(["set"]);
    expect(vipActionsFor({ canSetVip: false, canUnsetVip: false })).toEqual([]);
  });
  it("labels", () => {
    expect(vipActionLabel("set", false)).toBe("Tornar VIP");
    expect(vipActionLabel("unset", true)).toBe("Retirar VIP");
    expect(vipActionLabel("unset", false)).toBe("Iniciar teste (sair do legado)");
  });
  it("VIP for the marked ones, a quieter Legado for plain legacy, nothing for paying orgs", () => {
    expect(vipBadge({ vip: true, legacyPlain: false })).toEqual({ label: "VIP", variant: "brand" });
    expect(vipBadge({ vip: false, legacyPlain: true })).toEqual({ label: "Legado", variant: "default" });
    expect(vipBadge({ vip: false, legacyPlain: false })).toBeNull();
  });
  it("uses the backend's trial days", () => {
    expect(VIP_TRIAL_DAYS).toBe(TRIAL_EXTENSION_DAYS);
  });
});

describe("live items", () => {
  it("names each kind in plain PT-BR and summarizes plan, cycle and value", () => {
    expect(liveItemLabel("subscription")).toBe("Assinatura recorrente");
    expect(liveItemLabel("pending_upgrade")).toMatch(/upgrade/);
    expect(liveItemLabel("open_checkout")).toMatch(/Checkout/);
    expect(liveItemLabel("open_adjustment")).toMatch(/ajuste/);
    expect(liveItemSummary(live.items[0])).toMatch(/Escala · Mensal · R\$\s?199,00/);
    expect(liveItemSummary({ ...live.items[1], plan: null, billingCycle: null, valueCents: null })).toBe("");
  });
});

describe("reason", () => {
  it("3 to 200 characters after cleaning spaces", () => {
    expect(vipReasonError("  a  ")).toMatch(/mínimo 3/);
    expect(vipReasonError("abc")).toBeNull();
    expect(vipReasonError("a".repeat(201))).toMatch(/200/);
  });
});

describe("live subscription warning", () => {
  it("lists the figures without provider ids", () => {
    const lines = liveSubscriptionLines({ ...live, hasPendingPayment: true, cancelAt: Date.UTC(2027, 1, 1) });
    const text = lines.map((l) => `${l.label}: ${l.value}`).join("\n");
    expect(text).toMatch(/199,00/);
    expect(text).toMatch(/Mensal/i);
    expect(text).toMatch(/Cartão/);
    expect(text).toMatch(/10\/01\/2027/);
    expect(text).toMatch(/Cancelamento já agendado/);
    expect(text).toMatch(/pagamento aguardando/);
  });
  it("skips what is unknown", () => {
    const lines = liveSubscriptionLines({ ...live, chargeCents: null, billingCycle: null, currentPeriodEnd: null, paymentMethod: "invoice", hasPendingPayment: false });
    expect(lines).toEqual([{ label: "Forma de pagamento", value: "Fatura" }]);
  });
});

describe("error mapping (every code of the contract)", () => {
  const e = (data: unknown) => new ConvexError(data as never);
  it("parses an object, a JSON string and plain text defensively", () => {
    expect(parseAdminError(e({ code: "already_vip", message: "m" })).code).toBe("already_vip");
    expect(parseAdminError(e(JSON.stringify({ code: "not_legacy", message: "m" }))).code).toBe("not_legacy");
    expect(parseAdminError(new Error('Uncaught ConvexError: {"code":"bad_days","message":"x"}')).code).toBe("bad_days");
    expect(parseAdminError(e("Texto simples")).message).toBe("Texto simples");
    expect(parseAdminError(null)).toEqual({ code: null, message: null, data: null });
  });
  it.each([
    ["reason_required", /motivo/],
    ["not_found", /Não encontramos/],
    ["already_vip", /já é VIP/],
    ["not_legacy", /não está mais sem plano/],
    ["no_pending_cancel", /Não há cancelamento pendente/],
    ["bad_days", /3, 7, 14, 30 dias/],
    ["live_subscription", /continua cobrando o cliente até você cancelar cada item, à mão/],
  ])("%s has a friendly PT-BR message", (code, re) => {
    expect(vipErrorMessage(e({ code, message: "english or server text" }), "fallback")).toMatch(re);
  });
  it("unknown code keeps the server PT-BR text, then the fallback", () => {
    expect(vipErrorMessage(e({ code: "other", message: "Algo do servidor." }), "fb")).toBe("Algo do servidor.");
    expect(vipErrorMessage(new Error("Server Error"), "fb")).toBe("fb");
    expect(vipErrorMessage(undefined, "fb")).toBe("fb");
  });
  it("detects the live-subscription race and the stale codes", () => {
    const err = e({ code: "live_subscription", message: "m", live: JSON.parse(JSON.stringify(live)), manualSteps: ["x"] });
    expect(isLiveSubscriptionError(err)).toBe(true);
    expect(liveInfoOf(err)).toEqual(live);
    expect(isStaleVipError(e({ code: "no_pending_cancel" }))).toBe(true);
    expect(isStaleVipError(e({ code: "not_legacy" }))).toBe(true);
    expect(liveInfoOf(e({ code: "already_vip" }))).toBeNull();
    expect(isStaleVipError(e({ code: "already_vip" }))).toBe(true);
    expect(isStaleVipError(e({ code: "reason_required" }))).toBe(false);
  });
});

describe("admin action labels", () => {
  it("knows the contract actions and keeps unknown ones readable", () => {
    expect(adminActionLabel("vip.set")).toBe("Conta marcada como VIP");
    expect(adminActionLabel("vip.unset")).toBe("Conta tirada do VIP");
    expect(adminActionLabel("vip.provider_cancel_confirmed")).toBe("Cancelamento no Asaas declarado");
    expect(adminActionLabel("trial.extend")).toBe("Teste estendido");
    expect(adminActionLabel("x.y")).toBe("x.y");
  });
});

describe("history details", () => {
  it("vip.set: lists the items left charging and the provider ids", () => {
    const details = JSON.stringify({ before: {}, liveItems: live.items, providerIds: { subscription: "sub_111", checkout: "chk_222", adjustmentRef: null } });
    const lines = adminActionDetailLines("vip.set", details);
    expect(lines.map((l) => l.label)).toEqual(["Assinatura recorrente", "Id no Asaas", "Checkout de cartão em aberto", "Id no Asaas", "Assinatura", "Checkout"]);
    expect(lines.filter((l) => l.mono).map((l) => l.value)).toEqual(["sub_111", "chk_222", "sub_111", "chk_222"]);
  });
  it("vip.provider_cancel_confirmed: lists the items; bad or missing JSON gives nothing", () => {
    expect(adminActionDetailLines("vip.provider_cancel_confirmed", JSON.stringify({ items: [live.items[0]] })).map((l) => l.value)).toEqual([expect.stringMatching(/199,00/), "sub_111"]);
    expect(adminActionDetailLines("vip.set", "{not json")).toEqual([]);
    expect(adminActionDetailLines("vip.set", null)).toEqual([]);
    expect(adminActionDetailLines("trial.extend", JSON.stringify({ days: 7 }))).toEqual([]);
  });
});

describe("acceptance bound to the list shown", () => {
  it("keys are '<kind>:<providerId>' exactly as the server compares them", () => {
    expect(acknowledgedItemKeys(live.items)).toEqual(["subscription:sub_111", "open_checkout:chk_222"]);
    expect(acknowledgedItemKeys([{ kind: "open_adjustment", providerId: null }])).toEqual(["open_adjustment:"]);
  });
  it("detects the 'changed' refusal and the plan a pending sale would activate", () => {
    const changed = new ConvexError({ code: "live_subscription", message: "m", changed: true, activatesPlan: "escala" } as never);
    expect(isLiveChangedError(changed)).toBe(true);
    expect(isLiveChangedError(new ConvexError({ code: "live_subscription", message: "m", changed: false } as never))).toBe(false);
    expect(isLiveChangedError(new ConvexError({ code: "already_vip", changed: true } as never))).toBe(false);
    expect(activatesPlanOf(changed)).toBe("escala");
    expect(activatesPlanOf(new Error("x"))).toBeNull();
    expect(liveSaleWarning("escala")).toMatch(/ativa o plano Escala como assinante, sem passar pelo teste/);
    expect(liveSaleWarning(null)).toMatch(/plano da venda/);
  });
});
