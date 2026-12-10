/**
 * E2E 09/12: `customerData` incompleto no `POST /checkouts` levou 400. Só vai completo; erro 4xx do
 * Asaas expõe só `errors[].code`; a mensagem só fala em documento/e-mail quando o código aponta isso.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { checkoutCustomerDataFrom, checkoutPrefillFor, completeCheckoutCustomerData } from "./cardCheckout";
import { asaasErrorCodes, asaasErrorFields, AsaasError, getCustomer } from "./asaasApi";
import { checkoutErrorFor, CHECKOUT_BAD_DATA, CHECKOUT_BAD_REQUEST, CHECKOUT_UNAVAILABLE, isDocumentOrEmailCode } from "./asaasCheckout";

const FULL = {
  name: "Acme Ltda", cpfCnpj: "11222333000181", email: "financeiro@acme.com.br", phone: "11900000000",
  address: "Rua Falsa", addressNumber: 100, postalCode: "01001000", province: "Centro", city: 3550308,
};
const ADDRESS = { postalCode: "01001000", street: "Rua Falsa", addressNumber: "100", province: "Centro", city: "São Paulo", state: "SP", cityCode: "3550308" };
const PAYER = { billingName: "Acme Ltda", document: "11.222.333/0001-81", billingEmail: "financeiro@acme.com.br", billingPhone: "11900000000", billingAddress: ADDRESS };

describe("completeCheckoutCustomerData (sonda 09/12: city opcional)", () => {
  test("completo passa; faltando qualquer campo obrigatório (ou inteiro inválido) = não manda", () => {
    expect(completeCheckoutCustomerData(FULL)).toEqual(FULL);
    // Org nova: só o que o formulário tem (o 400 do E2E).
    expect(completeCheckoutCustomerData({ name: "Acme", cpfCnpj: "11222333000181", email: "a@b.invalid", phone: "11900000000" })).toBeUndefined();
    for (const k of ["name", "cpfCnpj", "email", "phone", "address", "addressNumber", "postalCode", "province"] as const) {
      const { [k]: _omit, ...rest } = FULL;
      expect(completeCheckoutCustomerData(rest), k).toBeUndefined();
    }
    expect(completeCheckoutCustomerData({ ...FULL, addressNumber: 1.5 })).toBeUndefined();
    expect(completeCheckoutCustomerData({ ...FULL, address: "  " })).toBeUndefined();
  });

  test("sem city ou city inválida: vai sem a cidade (o CEP basta)", () => {
    const { city: _c, ...noCity } = FULL;
    expect(completeCheckoutCustomerData(noCity)).toEqual(noCity);
    expect(completeCheckoutCustomerData({ ...FULL, city: 0 })).toEqual(noCity);
  });
});

describe("rota A: customerData do formulário ou do gravado (T4)", () => {
  test("completo: documento só dígitos, número e IBGE inteiros, complemento quando há", () => {
    expect(checkoutCustomerDataFrom(PAYER)).toEqual(FULL);
    expect(checkoutCustomerDataFrom({ ...PAYER, billingAddress: { ...ADDRESS, complement: "Sala 2" } })).toEqual({ ...FULL, complement: "Sala 2" });
  });

  test("sem IBGE: vai sem city; sem número (S/N), sem endereço, sem celular ou sem documento: não vai", () => {
    const { cityCode: _cc, ...noIbge } = ADDRESS;
    const { city: _c, ...noCity } = FULL;
    expect(checkoutCustomerDataFrom({ ...PAYER, billingAddress: noIbge })).toEqual(noCity);
    const { addressNumber: _n, ...sn } = ADDRESS;
    expect(checkoutCustomerDataFrom({ ...PAYER, billingAddress: sn })).toBeUndefined();
    expect(checkoutCustomerDataFrom({ ...PAYER, billingAddress: null })).toBeUndefined();
    expect(checkoutCustomerDataFrom({ ...PAYER, billingPhone: null })).toBeUndefined();
    expect(checkoutCustomerDataFrom({ ...PAYER, document: null })).toBeUndefined();
  });

  test("prefill: A com tudo; senão B com o cliente existente; senão nada", () => {
    expect(checkoutPrefillFor(PAYER, "cus_fake_org")).toEqual({ customerData: FULL });
    expect(checkoutPrefillFor({ ...PAYER, billingAddress: null }, "cus_fake_org")).toEqual({ customer: "cus_fake_org" });
    expect(checkoutPrefillFor({ ...PAYER, billingAddress: null }, null)).toBeNull();
    expect(checkoutPrefillFor({}, undefined)).toBeNull();
  });
});

describe("getCustomer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const stubCustomer = (body: Record<string, unknown>) => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  };

  test("número e cidade viram inteiros (código da cidade, não o nome); S/N e cidade ausente ficam de fora", async () => {
    stubCustomer({ name: "Acme", addressNumber: "100", city: 15873, cityName: "São Paulo", mobilePhone: "11900000000" });
    expect(await getCustomer("cus_fake")).toMatchObject({ addressNumber: 100, city: 15873, phone: "11900000000" });
    stubCustomer({ ...FULL, addressNumber: "S/N", city: null, mobilePhone: "11900000000" });
    const c = await getCustomer("cus_fake");
    expect(c.addressNumber).toBeUndefined();
    expect(c.city).toBeUndefined();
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

  test("asaasErrorFields: só nomes da lista fixa, nunca trecho da descrição (T2)", () => {
    // Forma real do spike (passo 2) e da sonda de 09/12: `invalid_object` com o campo no texto.
    const body = {
      errors: [
        { code: "invalid_object", description: "O campo phone deve existir para o customer informado." },
        { code: "invalid_object", description: "O campo postalCode deve existir para o customer informado." },
        { code: "invalid_object", description: "O CPF/CNPJ 12345678900 informado é inválido." },
        { code: "invalid_object", description: "O e-mail fulano@exemplo.invalid não é válido; campo address ausente." },
        { code: "invalid_object", description: "items[0].name deve ter no máximo 30 caracteres" },
        { code: "x", description: "mobilePhone, addressNumberX, cityName e nomes parecidos não contam" },
      ],
    };
    const fields = asaasErrorFields(body);
    expect(fields).toEqual(["phone", "address", "postalCode", "cpfCnpj", "email", "name", "items"]);
    expect(fields.join(",")).not.toMatch(/\d|@|fulano/);
    expect(asaasErrorFields({ errors: [{ description: 42 }, null, {}] })).toEqual([]);
    expect(asaasErrorFields("texto")).toEqual([]);
  });

  test("o adaptador anexa os campos ao AsaasError; o log mostra códigos e campos, nunca a descrição", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    const description = "O campo addressNumber deve existir; CPF 12345678900 do fulano@exemplo.invalid";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ errors: [{ code: "invalid_object", description }] }), { status: 400 })));
    const err = (await getCustomer("cus_fake").catch((e: unknown) => e)) as AsaasError;
    expect(err.fields).toEqual(["addressNumber", "cpfCnpj"]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(checkoutErrorFor(err).data).toBe(CHECKOUT_BAD_DATA);
      const logged = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(logged).toContain("códigos: invalid_object campos: addressNumber,cpfCnpj");
      for (const leak of ["12345678900", "fulano", "exemplo.invalid", "deve existir", description]) expect(logged).not.toContain(leak);
    } finally {
      spy.mockRestore();
    }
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
      // Código genérico, campo no texto: CPF/e-mail volta a dizer "documento e e-mail"; endereço não.
      expect(checkoutErrorFor(new AsaasError("Asaas POST /customers: HTTP 400", 400, ["invalid_object"], ["cpfCnpj"])).data).toBe(CHECKOUT_BAD_DATA);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /customers: HTTP 400", 400, ["invalid_object"], ["email"])).data).toBe(CHECKOUT_BAD_DATA);
      expect(checkoutErrorFor(new AsaasError("Asaas POST /checkouts: HTTP 400", 400, ["invalid_object"], ["address", "postalCode"])).data).toBe(CHECKOUT_BAD_REQUEST);
      // A mensagem genérica não manda conferir dados que estão certos.
      expect(CHECKOUT_BAD_REQUEST).not.toMatch(/confira/i);
    } finally {
      spy.mockRestore();
    }
  });
});
