/**
 * E2E 09/12: `customerData` incompleto no `POST /checkouts` levou 400. Só vai completo; erro 4xx do
 * Asaas expõe só `errors[].code`; a mensagem só fala em documento/e-mail quando o código aponta isso.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { completeCheckoutCustomerData, checkoutCustomerData } from "./cardCheckout";
import { asaasErrorCodes, AsaasError, getCustomer } from "./asaasApi";
import { checkoutErrorFor, CHECKOUT_BAD_DATA, CHECKOUT_BAD_REQUEST, CHECKOUT_UNAVAILABLE, isDocumentOrEmailCode } from "./asaasCheckout";

const FULL = {
  name: "Acme Ltda", cpfCnpj: "11222333000181", email: "financeiro@acme.com.br", phone: "11900000000",
  address: "Rua Falsa", addressNumber: 100, postalCode: "01001000", province: "Centro", city: 15873,
};

describe("completeCheckoutCustomerData", () => {
  test("completo passa; faltando qualquer campo (ou inteiro inválido) = não manda", () => {
    expect(completeCheckoutCustomerData(FULL)).toEqual(FULL);
    // Org nova: só o que o formulário tem.
    expect(completeCheckoutCustomerData({ name: "Acme", cpfCnpj: "11222333000181", email: "a@b.invalid", phone: "11900000000" })).toBeUndefined();
    for (const k of Object.keys(FULL) as (keyof typeof FULL)[]) {
      const { [k]: _omit, ...rest } = FULL;
      expect(completeCheckoutCustomerData(rest)).toBeUndefined();
    }
    expect(completeCheckoutCustomerData({ ...FULL, city: 0 })).toBeUndefined();
    expect(completeCheckoutCustomerData({ ...FULL, addressNumber: 1.5 })).toBeUndefined();
    expect(completeCheckoutCustomerData({ ...FULL, address: "  " })).toBeUndefined();
  });

  test("sem cliente no Asaas: nada vai (nem chama a API)", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await checkoutCustomerData({ billingName: "Acme", document: "11.222.333/0001-81", billingEmail: "a@b.invalid", billingPhone: "11900000000" })).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("getCustomer (endereço para o checkout)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const stubCustomer = (body: Record<string, unknown>) => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  };

  test("número e cidade viram inteiros (código da cidade, não o nome)", async () => {
    stubCustomer({ name: "Acme", addressNumber: "100", city: 15873, cityName: "São Paulo", mobilePhone: "11900000000" });
    expect(await getCustomer("cus_fake")).toMatchObject({ addressNumber: 100, city: 15873, phone: "11900000000" });
  });

  test("S/N e cidade ausente ficam de fora: o bloco não fica completo e nada vai", async () => {
    stubCustomer({ ...FULL, addressNumber: "S/N", city: null, mobilePhone: "11900000000" });
    const c = await getCustomer("cus_fake");
    expect(c.addressNumber).toBeUndefined();
    expect(c.city).toBeUndefined();
    expect(await checkoutCustomerData({ existingCustomerId: "cus_fake" })).toBeUndefined();
  });

  test("cliente com endereço completo: vai com os dados do formulário por cima", async () => {
    stubCustomer({ ...FULL, addressNumber: "100", mobilePhone: "11911111111" });
    expect(await checkoutCustomerData({ existingCustomerId: "cus_fake", billingPhone: "11900000000" })).toEqual(FULL);
  });
});

describe("erros 4xx do Asaas", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("asaasErrorCodes: só códigos com forma de identificador, sem description, até 5, sem repetir", () => {
    expect(asaasErrorCodes({ errors: [{ code: "invalid_object", description: "O campo x deve ser informado." }] })).toEqual(["invalid_object"]);
    expect(asaasErrorCodes({ errors: [{ code: "a b@c" }, { code: 12 }, {}, null] })).toEqual([]);
    expect(asaasErrorCodes({ errors: Array.from({ length: 8 }, (_, i) => ({ code: `c${i}` })) })).toHaveLength(5);
    expect(asaasErrorCodes({ errors: [{ code: "x" }, { code: "x" }] })).toEqual(["x"]);
    expect(asaasErrorCodes("texto")).toEqual([]);
    expect(asaasErrorCodes(null)).toEqual([]);
  });

  test("o adaptador anexa os códigos ao AsaasError do 4xx (corpo nunca na mensagem)", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ errors: [{ code: "invalid_customerData", description: "segredo-falso" }] }), { status: 400 })));
    const err = await getCustomer("cus_fake").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AsaasError);
    expect((err as AsaasError).codes).toEqual(["invalid_customerData"]);
    expect((err as AsaasError).message).not.toContain("segredo-falso");
  });

  test("mensagem: documento/e-mail só com código claro; outro 400 é genérico; 5xx indisponível", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(isDocumentOrEmailCode("invalid_cpfCnpj")).toBe(true);
      expect(isDocumentOrEmailCode("invalid_email")).toBe(true);
      expect(isDocumentOrEmailCode("invalid_object")).toBe(false);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /checkouts: HTTP 400", 400, ["invalid_cpfCnpj"])).data).toBe(CHECKOUT_BAD_DATA);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /checkouts: HTTP 400", 400, ["invalid_object"])).data).toBe(CHECKOUT_BAD_REQUEST);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /checkouts: HTTP 400", 400)).data).toBe(CHECKOUT_BAD_REQUEST);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /checkouts: HTTP 422", 422, ["invalid_email"])).data).toBe(CHECKOUT_BAD_DATA);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /checkouts: HTTP 503", 503)).data).toBe(CHECKOUT_UNAVAILABLE);
    } finally {
      spy.mockRestore();
    }
  });
});
