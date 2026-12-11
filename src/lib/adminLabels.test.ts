import { describe, expect, it } from "vitest";
import { PRESENCE_AREAS } from "../../convex/lib/platformPresence";
import {
  ADMIN_ORG_STATUSES,
  adminActivityTitle,
  adminDayMonth,
  adminInitials,
  adminPlanCycle,
  adminRelative,
  adminShortDate,
  ownerLine,
  personLines,
  adminAddonChips,
  adminChargeMethod,
  adminCycleLabel,
  adminPriceLock,
  adminSubscriptionPayment,
  adminInvoiceKind,
  adminInvoiceStatus,
  adminOrgStatus,
  adminPaymentMethod,
  adminPlanLabel,
  PRESENCE_AREA_LABELS,
  presenceAreaLabel,
} from "./adminLabels";

describe("adminLabels", () => {
  it("labels every presence area the backend allows", () => {
    for (const area of PRESENCE_AREAS) expect(PRESENCE_AREA_LABELS[area], area).toBeTruthy();
    expect(presenceAreaLabel("pipeline")).toBe("Funil");
    expect(presenceAreaLabel("inventado")).toBe("Outra tela");
  });
  it("labels every org status, reusing the billing wording", () => {
    for (const s of ADMIN_ORG_STATUSES) expect(adminOrgStatus(s).label).toBeTruthy();
    expect(adminOrgStatus("trial").label).toBe("Teste grátis");
    expect(adminOrgStatus("legacy").label).toBe("Legado");
  });
  it("reads plan labels from plans.ts", () => {
    expect(adminPlanLabel("profissional")).toBe("Profissional");
    expect(adminPlanLabel(null)).toBe("Sem plano");
  });
  it("labels invoices", () => {
    expect(adminInvoiceStatus("paid")).toEqual({ label: "Paga", tone: "success" });
    expect(adminInvoiceKind("credit_pack")).toBe("Pacote de atendimentos");
    expect(adminInvoiceKind("novo")).toBe("novo");
    expect(adminPaymentMethod(null)).toBe("—");
    expect(adminPaymentMethod("card")).toBe("Cartão");
  });
  it("builds the activity title without any free text", () => {
    expect(adminActivityTitle("create", "lead")).toBe("Criou · lead");
    expect(adminActivityTitle("zap", "thing")).toBe("zap · thing");
  });
  it("labels subscription details", () => {
    expect(adminCycleLabel("quarterly")).toBe("Trimestral");
    expect(adminCycleLabel(null)).toBe("—");
    expect(adminSubscriptionPayment("overdue")).toEqual({ label: "Em atraso", tone: "error" });
    expect(adminSubscriptionPayment(null)).toBeNull();
    expect(adminPriceLock("founder")).toBe("Preço de fundador");
    expect(adminPriceLock(null)).toBe("Sem trava");
  });
});

describe("payment extras", () => {
  it("adminAddonChips lists only what is on", () => {
    expect(adminAddonChips({ groupsAddon: false, extraChannels: 0, units: 1 })).toEqual([]);
    expect(adminAddonChips({ groupsAddon: true, extraChannels: 2, units: 3 })).toEqual(["+2 canais", "3 unidades", "Grupos"]);
    expect(adminAddonChips({ groupsAddon: false, extraChannels: 1, units: 1 })).toEqual(["+1 canal"]);
    expect(adminAddonChips(null)).toEqual([]);
  });
  it("adminChargeMethod: absent = invoice", () => {
    expect(adminChargeMethod("card")).toBe("Cartão");
    expect(adminChargeMethod("invoice")).toBe("Fatura");
    expect(adminChargeMethod(undefined)).toBe("Fatura");
  });
});

describe("personLines / ownerLine", () => {
  it("name and e-mail stay on two lines", () => {
    expect(personLines({ name: "Bia", email: "bia@acme.com" })).toEqual({ primary: "Bia", secondary: "bia@acme.com" });
    expect(ownerLine({ name: "Bia", email: "bia@acme.com" })).toBe("Bia · bia@acme.com");
  });
  it("a name equal to the e-mail (any case, padded) counts as no name: never repeated", () => {
    expect(personLines({ name: "x@y.com", email: "x@y.com" })).toEqual({ primary: "x@y.com", secondary: null });
    expect(personLines({ name: " X@Y.com ", email: "x@y.COM" })).toEqual({ primary: "x@y.COM", secondary: null });
    expect(ownerLine({ name: "x@y.com", email: "x@y.com" })).toBe("x@y.com");
  });
  it("no name or blank name falls back to the e-mail; no e-mail keeps the name", () => {
    expect(personLines({ name: null, email: "a@b.com" })).toEqual({ primary: "a@b.com", secondary: null });
    expect(personLines({ name: "  ", email: "a@b.com" })).toEqual({ primary: "a@b.com", secondary: null });
    expect(personLines({ name: "Ana", email: null })).toEqual({ primary: "Ana", secondary: null });
  });
  it("nothing known is nothing shown (no filler sentence)", () => {
    expect(personLines(null)).toEqual({ primary: null, secondary: null });
    expect(personLines({ name: null, email: null })).toEqual({ primary: null, secondary: null });
    expect(ownerLine(null)).toBeNull();
  });
});

describe("adminInitials", () => {
  it("first two words that start with a letter or digit; never punctuation", () => {
    expect(adminInitials("Ana Maria Souza")).toBe("AM");
    expect(adminInitials("Clínica Maria Teresa de Teste (Tester)")).toBe("CM");
    expect(adminInitials("Clínica (Tester)")).toBe("C");
    expect(adminInitials("Rise - Soluções de Marketing")).toBe("RS");
    expect(adminInitials("3M Brasil")).toBe("3B");
    expect(adminInitials("clínica")).toBe("C");
    expect(adminInitials("ana@x.com")).toBe("A");
    expect(adminInitials(null)).toBe("?");
    expect(adminInitials("(((")).toBe("?");
  });
});

describe("compact dates and plan line", () => {
  const sp = (m: number, d: number, h = 12) => Date.UTC(2026, m - 1, d, h + 3);
  it("short date and day/month use the given time zone", () => {
    expect(adminShortDate(sp(12, 10), "America/Sao_Paulo")).toBe("10/12/26");
    expect(adminDayMonth(sp(12, 10), "America/Sao_Paulo")).toBe("10/12");
    expect(adminShortDate(Number.NaN)).toBe("—");
  });
  it("relative stays short: relative within a week, compact date after", () => {
    const now = sp(12, 10);
    expect(adminRelative(now - 5 * 60_000, now)).toBe("há 5 min");
    expect(adminRelative(now - 3 * 86_400_000, now)).toBe("há 3 dias");
    expect(adminRelative(sp(11, 1), now, "America/Sao_Paulo")).toBe("01/11/26");
  });
  it("plan and cycle in one line", () => {
    expect(adminPlanCycle("essencial", "monthly")).toBe("Essencial · Mensal");
    expect(adminPlanCycle("essencial", null)).toBe("Essencial");
    expect(adminPlanCycle(null, null)).toBe("Sem plano");
  });
});
