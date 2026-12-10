import { describe, expect, it } from "vitest";
import {
  EMPTY_CHECKOUT_FORM,
  canStartCheckout,
  checkoutButtonLabel,
  checkoutSummary,
  formatCpfCnpj,
  invoiceStatusLabel,
  isCheckoutReady,
  isPaymentProcessingMessage,
  priceSourceNote,
  applyPrefill,
  openInvoiceUrl,
  summaryFromPreview,
  paymentNotice,
  toCheckoutArgs,
  needsManualAck,
  cardUiCanSubmit,
  submitLabel,
  formatChargeDay,
  safeAsaasUrl,
  parseCheckoutReturn,
  validateCheckoutForm,
  type CheckoutForm,
} from "./checkoutForm";

const CPF = "529.982.247-25";
const CNPJ = "11.222.333/0001-81";
const ok: CheckoutForm = {
  ...EMPTY_CHECKOUT_FORM,
  billingName: "Acme Ltda",
  document: CPF,
  billingEmail: "financeiro@acme.com.br",
};

describe("máscara de CPF/CNPJ", () => {
  it("CPF até 11 dígitos", () => {
    expect(formatCpfCnpj("52998224725")).toBe("529.982.247-25");
    expect(formatCpfCnpj("5299")).toBe("529.9");
    expect(formatCpfCnpj("529.982")).toBe("529.982");
  });
  it("CNPJ com 12 a 14 dígitos, sem passar de 14", () => {
    expect(formatCpfCnpj("11222333000181")).toBe(CNPJ);
    expect(formatCpfCnpj("11222333000181999")).toBe(CNPJ);
    expect(formatCpfCnpj("112223330001")).toBe("11.222.333/0001");
  });
  it("ignora letras", () => {
    expect(formatCpfCnpj("abc")).toBe("");
  });
});

describe("validação do formulário", () => {
  it("completo é válido; vazio acusa nome, documento e e-mail", () => {
    expect(validateCheckoutForm(ok)).toEqual({});
    expect(isCheckoutReady(ok)).toBe(true);
    expect(Object.keys(validateCheckoutForm(EMPTY_CHECKOUT_FORM)).sort()).toEqual(["billingEmail", "billingName", "document"]);
  });
  it("CPF e CNPJ por dígitos verificadores", () => {
    expect(validateCheckoutForm({ ...ok, document: CNPJ }).document).toBeUndefined();
    expect(validateCheckoutForm({ ...ok, document: "529.982.247-26" }).document).toContain("inválido");
    expect(validateCheckoutForm({ ...ok, document: "111.111.111-11" }).document).toContain("inválido");
    expect(validateCheckoutForm({ ...ok, document: "123" }).document).toContain("inválido");
  });
  it("e-mail e nome", () => {
    expect(validateCheckoutForm({ ...ok, billingEmail: "toni" }).billingEmail).toBeTruthy();
    expect(validateCheckoutForm({ ...ok, billingName: " a " }).billingName).toBeTruthy();
  });
  it("add-on Grupos só no Essencial", () => {
    expect(validateCheckoutForm({ ...ok, plan: "profissional", groupsAddon: true }).groupsAddon).toBeTruthy();
    expect(validateCheckoutForm({ ...ok, plan: "essencial", groupsAddon: true }).groupsAddon).toBeUndefined();
  });
});

describe("argumentos do startCheckout", () => {
  it("documento só com dígitos, e-mail em minúsculas, add-on só no Essencial", () => {
    const a = toCheckoutArgs({ ...ok, billingEmail: " Fin@Acme.com.br ", plan: "essencial", groupsAddon: true });
    expect(a).toEqual({
      plan: "essencial",
      cycle: "monthly",
      groupsAddon: true,
      billingName: "Acme Ltda",
      document: "52998224725",
      billingEmail: "fin@acme.com.br",
    });
    expect(toCheckoutArgs({ ...ok, plan: "profissional", groupsAddon: true }).groupsAddon).toBeUndefined();
  });
});

describe("resumo do valor pelo catálogo", () => {
  const now = 1_000;
  it("mensal e anual (2 meses grátis)", () => {
    const m = checkoutSummary({ plan: "profissional", cycle: "monthly", groupsAddon: false, now });
    expect(m).toMatchObject({ monthlyBrl: 497, chargeBrl: 497, yearly: null });
    const y = checkoutSummary({ plan: "profissional", cycle: "yearly", groupsAddon: false, now });
    expect(y).toMatchObject({ monthlyBrl: 497, chargeBrl: 4970, yearly: { paidMonths: 10, freeMonths: 2 } });
  });
  it("add-on Grupos soma 99 no Essencial e é ignorado nos outros", () => {
    expect(checkoutSummary({ plan: "essencial", cycle: "monthly", groupsAddon: true, now })?.monthlyBrl).toBe(296);
    expect(checkoutSummary({ plan: "escala", cycle: "monthly", groupsAddon: true, now })?.monthlyBrl).toBe(997);
  });
  it("preço combinado vence a tabela", () => {
    const s = checkoutSummary({ plan: "essencial", cycle: "monthly", groupsAddon: false, priceLock: { kind: "founder", discountPct: 30 }, now });
    expect(s?.monthlyBrl).toBeCloseTo(137.9, 5);
    expect(s?.listMonthlyBrl).toBe(197);
    expect(s?.lockApplied).toBe(true);
  });
});

describe("recusa em processamento e origem do preço", () => {
  it("pagamento em processamento é aviso", () => {
    expect(isPaymentProcessingMessage("Recebemos um pagamento e ele está sendo processado; aguarde alguns minutos.")).toBe(true);
    expect(isPaymentProcessingMessage("CPF ou CNPJ inválido.")).toBe(false);
  });
  it("preço especial só quando veio da trava", () => {
    expect(priceSourceNote("price_lock")).toBe("Preço especial da sua conta aplicado nesta fatura.");
    expect(priceSourceNote("table")).toBeNull();
    expect(priceSourceNote(undefined)).toBeNull();
  });
});

describe("prévia do servidor", () => {
  const lines = [{ id: "plan", label: "Plano Profissional", amountBrl: 497 }];
  it("mensal", () => {
    const r = summaryFromPreview({ chargeBrl: 497, listBrl: 497, monthlyBrl: 497, priceSource: "table", lines, cycleMonths: 1 });
    expect(r.summary).toEqual({ monthlyBrl: 497, listMonthlyBrl: 497, chargeBrl: 497, yearly: null, lockApplied: false });
    expect(r.lines).toEqual(lines);
    expect(r.refusal).toBeNull();
  });
  it("anual com preço combinado: lista do ciclo vira lista mensal", () => {
    const r = summaryFromPreview({ chargeBrl: 3479, listBrl: 4970, monthlyBrl: 347.9, priceSource: "price_lock", lines, cycleMonths: 10 });
    expect(r.summary?.listMonthlyBrl).toBe(497);
    expect(r.summary?.yearly).toEqual({ paidMonths: 10, freeMonths: 2 });
    expect(r.summary?.lockApplied).toBe(true);
  });
  it("recusa vira aviso e some o valor", () => {
    const r = summaryFromPreview({ chargeBrl: null, listBrl: null, monthlyBrl: null, priceSource: null, lines: [], cycleMonths: 1, refusal: "Sua conta já tem um plano ativo." });
    expect(r).toEqual({ summary: null, lines: [], refusal: "Sua conta já tem um plano ativo." });
  });
});

describe("pré-preenchimento", () => {
  const prefill = { billingName: "Acme Ltda", billingEmail: "fin@acme.com.br", document: "11222333000181" };
  it("preenche os campos vazios, com máscara no documento", () => {
    const f = applyPrefill(EMPTY_CHECKOUT_FORM, prefill);
    expect(f).toMatchObject({ billingName: "Acme Ltda", billingEmail: "fin@acme.com.br", document: "11.222.333/0001-81" });
  });
  it("não sobrescreve o que o usuário já digitou", () => {
    const f = applyPrefill({ ...EMPTY_CHECKOUT_FORM, billingName: "Meu Nome", document: "529.982.247-25" }, prefill);
    expect(f.billingName).toBe("Meu Nome");
    expect(f.document).toBe("529.982.247-25");
    expect(f.billingEmail).toBe("fin@acme.com.br");
  });
  it("campo nulo no prefill deixa o campo como está", () => {
    const f = applyPrefill(EMPTY_CHECKOUT_FORM, { billingName: "Acme", billingEmail: null, document: null });
    expect(f).toMatchObject({ billingName: "Acme", billingEmail: "", document: "" });
  });
  it("celular e endereço salvos entram só nos campos vazios", () => {
    const saved = { postalCode: "01310100", street: "Avenida Paulista", addressNumber: "1000", complement: "sala 3", province: "Bela Vista", city: "São Paulo", state: "SP" };
    const f = applyPrefill(EMPTY_CHECKOUT_FORM, { ...prefill, billingPhone: "11912345678", billingAddress: saved });
    expect(f.phone).toBe("(11) 91234-5678");
    expect(f.address).toMatchObject({ postalCode: "01310-100", addressNumber: "1000", complement: "sala 3" });
    const typed = applyPrefill({ ...EMPTY_CHECKOUT_FORM, phone: "(21) 98888-7777", address: { postalCode: "20000-000", addressNumber: "1", noNumber: false, complement: "", street: "", province: "" } }, { ...prefill, billingPhone: "11912345678", billingAddress: saved });
    expect(typed.phone).toBe("(21) 98888-7777");
    expect(typed.address?.postalCode).toBe("20000-000");
  });
  it("endereço vai no startCheckout só no cartão", () => {
    const address = { postalCode: "01310-100", addressNumber: "1000", noNumber: false, complement: "", street: "", province: "" };
    const card = toCheckoutArgs({ ...EMPTY_CHECKOUT_FORM, address }, { cardUi: true });
    expect(card).toMatchObject({ method: "card", billingAddress: { postalCode: "01310100", addressNumber: "1000" } });
    expect(toCheckoutArgs({ ...EMPTY_CHECKOUT_FORM, method: "invoice", address }, { cardUi: true })).not.toHaveProperty("billingAddress");
    expect(toCheckoutArgs({ ...EMPTY_CHECKOUT_FORM, address })).not.toHaveProperty("billingAddress");
  });
  it("sem prefill, devolve o formulário como está", () => {
    expect(applyPrefill(EMPTY_CHECKOUT_FORM, null)).toBe(EMPTY_CHECKOUT_FORM);
    expect(applyPrefill(EMPTY_CHECKOUT_FORM, undefined)).toBe(EMPTY_CHECKOUT_FORM);
  });
});

describe("fatura a abrir", () => {
  const inv = (status: "pending" | "paid" | "overdue" | "canceled", dueDate: number, invoiceUrl: string | null) => ({ status, dueDate, invoiceUrl });
  it("a pendente ou vencida mais recente com link", () => {
    expect(openInvoiceUrl([inv("paid", 3, "https://p"), inv("overdue", 1, "https://old"), inv("pending", 2, "https://new")])).toBe("https://new");
  });
  it("ignora paga, cancelada e sem link; sem nada, null", () => {
    expect(openInvoiceUrl([inv("paid", 3, "https://p"), inv("canceled", 2, "https://c"), inv("pending", 1, null)])).toBeNull();
    expect(openInvoiceUrl([])).toBeNull();
    expect(openInvoiceUrl(undefined)).toBeNull();
  });
});

describe("estados e rótulos", () => {
  it("quem abre o checkout", () => {
    expect(canStartCheckout("trial")).toBe(true);
    expect(canStartCheckout("read_only")).toBe(true);
    expect(canStartCheckout("canceled")).toBe(true);
    expect(canStartCheckout("active")).toBe(false);
    expect(canStartCheckout("past_due")).toBe(false);
  });
  it("botão", () => {
    expect(checkoutButtonLabel(false)).toBe("Assinar plano");
    expect(checkoutButtonLabel(true)).toBe("Trocar plano");
  });
  it("status de fatura traduzido", () => {
    expect(invoiceStatusLabel("paid")).toBe("Paga");
    expect(invoiceStatusLabel("pending")).toBe("Aguardando pagamento");
    expect(invoiceStatusLabel("overdue")).toBe("Em atraso");
  });
  it("aviso do pagamento da assinatura", () => {
    expect(paymentNotice({ paymentStatus: "pending", hasSubscription: true })?.text).toContain("Aguardando o pagamento da 1ª fatura");
    expect(paymentNotice({ paymentStatus: "overdue", hasSubscription: true })?.tone).toBe("error");
    // org encerrada: sem "aguardando a 1ª fatura" nem "em atraso"
    expect(paymentNotice({ paymentStatus: "pending", hasSubscription: true }, "canceled")).toBeNull();
    expect(paymentNotice({ paymentStatus: "overdue", hasSubscription: true }, "canceled")).toBeNull();
    expect(paymentNotice({ paymentStatus: "ok", hasSubscription: true })).toBeNull();
    expect(paymentNotice(undefined)).toBeNull();
  });
});

describe("safeHttpsUrl", () => {
  it("só aceita https", async () => {
    const { safeHttpsUrl, openInvoiceUrl } = await import("./checkoutForm");
    expect(safeHttpsUrl("https://www.asaas.com/i/x")).toBe("https://www.asaas.com/i/x");
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("http://x")).toBeNull();
    expect(safeHttpsUrl(null)).toBeNull();
    expect(openInvoiceUrl([{ status: "pending", invoiceUrl: "javascript:x", dueDate: 1 } as never])).toBeNull();
  });
});

describe("cartão recorrente: método, aceite e URLs", () => {
  it("sem cardUi o payload é o de sempre (sem method)", () => {
    expect(toCheckoutArgs(ok)).not.toHaveProperty("method");
    expect(toCheckoutArgs({ ...ok, method: "invoice" })).not.toHaveProperty("method");
  });
  it("com cardUi sempre manda method; cartão é o padrão e não manda aceite", () => {
    const a = toCheckoutArgs(ok, { cardUi: true });
    expect(a).toMatchObject({ method: "card" });
    expect(a).not.toHaveProperty("manualPaymentAck");
  });
  it("mensal por fatura manda o aceite; anual por fatura não", () => {
    expect(toCheckoutArgs({ ...ok, method: "invoice", manualPaymentAck: true }, { cardUi: true })).toMatchObject({ method: "invoice", manualPaymentAck: true });
    expect(toCheckoutArgs({ ...ok, method: "invoice", cycle: "yearly" }, { cardUi: true })).not.toHaveProperty("manualPaymentAck");
  });
  it("mensal por fatura só envia com o aceite", () => {
    expect(needsManualAck({ method: "invoice", cycle: "monthly" })).toBe(true);
    expect(cardUiCanSubmit({ method: "invoice", cycle: "monthly", manualPaymentAck: false })).toBe(false);
    expect(cardUiCanSubmit({ method: "invoice", cycle: "monthly", manualPaymentAck: true })).toBe(true);
    expect(cardUiCanSubmit({ method: "invoice", cycle: "yearly" })).toBe(true);
    expect(cardUiCanSubmit({ method: "card", cycle: "monthly" })).toBe(true);
  });
  it("rótulo do botão e data", () => {
    expect(submitLabel({})).toBe("Pagar no cartão");
    expect(submitLabel({ method: "invoice" })).toBe("Gerar fatura");
    expect(formatChargeDay("2026-12-14")).toBe("14/12/2026");
    expect(formatChargeDay(null)).toBeNull();
    expect(formatChargeDay("14/12")).toBeNull();
  });
  it("só o host do Asaas é destino válido", () => {
    expect(safeAsaasUrl("https://www.asaas.com/checkoutSession/show?id=x")).not.toBeNull();
    expect(safeAsaasUrl("https://sandbox.asaas.com/c/1")).not.toBeNull();
    expect(safeAsaasUrl("https://asaas.com.evil.io/c")).toBeNull();
    expect(safeAsaasUrl("http://www.asaas.com/c")).toBeNull();
    expect(safeAsaasUrl("javascript:alert(1)")).toBeNull();
    expect(safeAsaasUrl(undefined)).toBeNull();
  });
  it("?checkout= só aceita os três valores", () => {
    expect(parseCheckoutReturn("ok")).toBe("ok");
    expect(parseCheckoutReturn("cancelado")).toBe("cancelado");
    expect(parseCheckoutReturn("expirado")).toBe("expirado");
    expect(parseCheckoutReturn("x")).toBeNull();
    expect(parseCheckoutReturn(null)).toBeNull();
  });
});
