import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import {
  VIP_TRIAL_DAYS,
  adminActionLabel,
  isLiveSubscriptionError,
  isStaleVipError,
  liveInfoOf,
  liveSubscriptionLines,
  parseAdminError,
  vipActionFor,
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
  hasPendingPayment: false,
};

describe("VIP action and badge come from the server verdict", () => {
  it("offers exactly what canSetVip / canUnsetVip say", () => {
    expect(vipActionFor({ canSetVip: true, canUnsetVip: false })).toBe("set");
    expect(vipActionFor({ canSetVip: false, canUnsetVip: true })).toBe("unset");
    expect(vipActionFor({ canSetVip: false, canUnsetVip: false })).toBeNull();
  });
  it("labels", () => {
    expect(vipActionLabel("set", false)).toBe("Tornar VIP");
    expect(vipActionLabel("unset", true)).toBe("Retirar VIP");
    expect(vipActionLabel("unset", false)).toMatch(/Iniciar teste/);
  });
  it("VIP for the marked ones, a quieter Legado for plain legacy, nothing for paying orgs", () => {
    expect(vipBadge({ vip: true, quiet: true })).toEqual({ label: "VIP", variant: "brand" });
    expect(vipBadge({ vip: true, quiet: false })).toEqual({ label: "Legado", variant: "default" });
    expect(vipBadge({ vip: false, quiet: false })).toBeNull();
  });
  it("uses the backend's trial days", () => {
    expect(VIP_TRIAL_DAYS).toBe(TRIAL_EXTENSION_DAYS);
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
    const lines = liveSubscriptionLines({ ...live, chargeCents: null, billingCycle: null, currentPeriodEnd: null, paymentMethod: "invoice" });
    expect(lines).toEqual([{ label: "Forma de pagamento", value: "Fatura" }]);
  });
});

describe("error mapping (every code of the contract)", () => {
  const e = (data: unknown) => new ConvexError(data as never);
  it("parses an object, a JSON string and plain text defensively", () => {
    expect(parseAdminError(e({ code: "already_vip", message: "m" })).code).toBe("already_vip");
    expect(parseAdminError(e(JSON.stringify({ code: "not_vip", message: "m" }))).code).toBe("not_vip");
    expect(parseAdminError(new Error('Uncaught ConvexError: {"code":"bad_days","message":"x"}')).code).toBe("bad_days");
    expect(parseAdminError(e("Texto simples")).message).toBe("Texto simples");
    expect(parseAdminError(null)).toEqual({ code: null, message: null, data: null });
  });
  it.each([
    ["reason_required", /motivo/],
    ["not_found", /Não encontramos/],
    ["already_vip", /já é VIP/],
    ["not_vip", /não está mais no VIP/],
    ["bad_days", /3, 7, 14, 30 dias/],
    ["live_subscription", /continua cobrando o cliente até você cancelá-la no Asaas, à mão/],
  ])("%s has a friendly PT-BR message", (code, re) => {
    expect(vipErrorMessage(e({ code, message: "english or server text" }), "fallback")).toMatch(re);
  });
  it("unknown code keeps the server PT-BR text, then the fallback", () => {
    expect(vipErrorMessage(e({ code: "other", message: "Algo do servidor." }), "fb")).toBe("Algo do servidor.");
    expect(vipErrorMessage(new Error("Server Error"), "fb")).toBe("fb");
    expect(vipErrorMessage(undefined, "fb")).toBe("fb");
  });
  it("detects the live-subscription race and the stale codes", () => {
    const err = e({ code: "live_subscription", message: "m", live: { ...live }, manualStep: "x" });
    expect(isLiveSubscriptionError(err)).toBe(true);
    expect(liveInfoOf(err)).toEqual(live);
    expect(liveInfoOf(e({ code: "already_vip" }))).toBeNull();
    expect(isStaleVipError(e({ code: "already_vip" }))).toBe(true);
    expect(isStaleVipError(e({ code: "reason_required" }))).toBe(false);
  });
});

describe("admin action labels", () => {
  it("knows the contract actions and keeps unknown ones readable", () => {
    expect(adminActionLabel("vip.set")).toBe("Conta marcada como VIP");
    expect(adminActionLabel("vip.unset")).toBe("Conta tirada do VIP");
    expect(adminActionLabel("trial.extend")).toBe("Teste estendido");
    expect(adminActionLabel("x.y")).toBe("x.y");
  });
});
