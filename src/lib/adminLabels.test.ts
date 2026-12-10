import { describe, expect, it } from "vitest";
import { PRESENCE_AREAS } from "../../convex/lib/platformPresence";
import {
  ADMIN_ORG_STATUSES,
  adminActivityTitle,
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
