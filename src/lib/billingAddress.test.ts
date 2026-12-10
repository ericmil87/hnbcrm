import { describe, expect, it } from "vitest";
import {
  EMPTY_ADDRESS,
  addressFromPrefill,
  cepDigits,
  formatAddressNumber,
  formatCep,
  lookupFor,
  lookupFromPrefill,
  lookupView,
  toBillingAddressArgs,
  validateAddress,
  type AddressLookupState,
  type CepLookupResult,
} from "./billingAddress";

const found = (over: Partial<Extract<CepLookupResult, { status: "found" }>> = {}): AddressLookupState => ({
  cep: "01310100",
  phase: "done",
  result: { status: "found", postalCode: "01310100", street: "Avenida Paulista", province: "Bela Vista", city: "São Paulo", state: "SP", cityCode: "3550308", ...over },
});

describe("endereço de cobrança", () => {
  it("máscara do CEP e do número", () => {
    expect(formatCep("01310100")).toBe("01310-100");
    expect(formatCep("0131")).toBe("0131");
    expect(formatCep("01310-1009999")).toBe("01310-100");
    expect(cepDigits("01310-100")).toBe("01310100");
    expect(formatAddressNumber("12a3456789")).toBe("123456");
  });

  it("achou: mostra Rua, Bairro — Cidade/UF e não abre rua nem bairro", () => {
    const v = lookupView(found());
    expect(v.summary).toBe("Avenida Paulista, Bela Vista — São Paulo/SP");
    expect(v.manualStreet).toBe(false);
    expect(v.manualProvince).toBe(false);
  });

  it("achou sem rua ou sem bairro: abre só o que falta", () => {
    const v = lookupView(found({ street: null }));
    expect(v.manualStreet).toBe(true);
    expect(v.manualProvince).toBe(false);
    expect(v.summary).toBe("Bela Vista — São Paulo/SP");
    const both = lookupView(found({ street: null, province: null }));
    expect(both.summary).toBe("São Paulo/SP");
    expect(both.manualStreet && both.manualProvince).toBe(true);
  });

  it("indisponível ou limite: rua e bairro à mão com aviso", () => {
    for (const status of ["unavailable", "rate_limited"] as const) {
      const v = lookupView({ cep: "01310100", phase: "done", result: { status } });
      expect(v.manualStreet && v.manualProvince).toBe(true);
      expect(v.hint).toMatch(/Informe a rua e o bairro/);
      expect(v.error).toBeNull();
    }
  });

  it("não achou e inválido: erro no campo do CEP", () => {
    expect(lookupView({ cep: "01310100", phase: "done", result: { status: "not_found" } }).error).toMatch(/Não encontramos esse CEP/);
    expect(lookupView({ cep: "01310100", phase: "done", result: { status: "invalid" } }).error).toMatch(/CEP inválido/);
  });

  it("busca de outro CEP não vale", () => {
    expect(lookupFor(found(), "01310-100")).not.toBeNull();
    expect(lookupFor(found(), "99999-999")).toBeNull();
    expect(lookupView({ cep: "01310100", phase: "loading" }).loading).toBe(true);
  });

  it("validação: CEP, número ou sem número, rua e bairro quando abertos", () => {
    const ok = { ...EMPTY_ADDRESS, postalCode: "01310-100", addressNumber: "1000" };
    expect(validateAddress(ok, lookupView(found()))).toEqual({});
    expect(validateAddress({ ...ok, addressNumber: "" }, lookupView(found())).addressNumber).toBeDefined();
    expect(validateAddress({ ...ok, addressNumber: "", noNumber: true }, lookupView(found()))).toEqual({});
    expect(validateAddress({ ...ok, postalCode: "0131" }, lookupView(null)).postalCode).toMatch(/CEP inválido/);
    expect(validateAddress(ok, lookupView(null)).postalCode).toBeDefined();
    expect(validateAddress(ok, lookupView({ cep: "01310100", phase: "loading" })).postalCode).toBe("Buscando o CEP…");
    expect(validateAddress(ok, lookupView({ cep: "01310100", phase: "done", result: { status: "not_found" } })).postalCode).toMatch(/Não encontramos/);
    const manual = lookupView(found({ street: null, province: null }));
    expect(validateAddress(ok, manual)).toEqual({ street: "Informe a rua.", province: "Informe o bairro." });
    expect(validateAddress({ ...ok, street: "Rua A", province: "Centro" }, manual)).toEqual({});
  });

  it("argumentos do startCheckout: só o digitado vai, Sem número não manda número", () => {
    expect(toBillingAddressArgs({ ...EMPTY_ADDRESS, postalCode: "01310-100", addressNumber: "1000" })).toEqual({ postalCode: "01310100", addressNumber: "1000" });
    expect(
      toBillingAddressArgs({ ...EMPTY_ADDRESS, postalCode: "01310-100", addressNumber: "12", noNumber: true, complement: " sala 3 ", street: " Rua A ", province: "Centro" }),
    ).toEqual({ postalCode: "01310100", complement: "sala 3", street: "Rua A", province: "Centro" });
  });

  it("prefill do endereço salvo: campos do form e busca já concluída", () => {
    const saved = { postalCode: "01310100", street: "Avenida Paulista", addressNumber: "1000", complement: null, province: "Bela Vista", city: "São Paulo", state: "SP" };
    expect(addressFromPrefill(saved)).toMatchObject({ postalCode: "01310-100", addressNumber: "1000", noNumber: false, street: "", province: "" });
    expect(addressFromPrefill({ ...saved, addressNumber: null }).noNumber).toBe(true);
    expect(lookupView(lookupFromPrefill(saved)).summary).toBe("Avenida Paulista, Bela Vista — São Paulo/SP");
  });
});
