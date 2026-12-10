/**
 * Busca de CEP (T3): parse do ViaCEP (achou, não achou, CEP geral sem rua), tempo esgotado, validação
 * do endereço do formulário e a montagem do endereço gravado (cidade/UF/IBGE sempre do servidor).
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ADDRESS_CEP_INVALID,
  ADDRESS_CEP_NOT_FOUND,
  ADDRESS_NUMBER_INVALID,
  ADDRESS_STREET_REQUIRED,
  ADDRESS_TEXT_INVALID,
  CEP_LOOKUP_TIMEOUT_MS,
  lookupCep,
  normalizeBillingAddressInput,
  normalizeCep,
  parseViaCep,
  resolveBillingAddress,
  type CepFound,
} from "./cepLookup";

const SE = { cep: "01001-000", logradouro: "Praça da Sé", complemento: "lado ímpar", bairro: "Sé", localidade: "São Paulo", uf: "SP", ibge: "3550308" };
const FOUND: CepFound = { status: "found", postalCode: "01001000", street: "Praça da Sé", province: "Sé", city: "São Paulo", state: "SP", cityCode: "3550308" };

describe("normalizeCep", () => {
  test("8 dígitos com ou sem máscara; o resto é inválido", () => {
    expect(normalizeCep("01001-000")).toBe("01001000");
    expect(normalizeCep(" 01.001-000 ")).toBe("01001000");
    for (const bad of ["0100100", "010010000", "00000000", "abcdefgh", "01001-00a", "", undefined, null]) expect(normalizeCep(bad as string)).toBeNull();
  });
});

describe("parseViaCep", () => {
  test("achou: rua, bairro, cidade, UF e IBGE", () => {
    expect(parseViaCep("01001000", SE)).toEqual(FOUND);
  });

  test("não achou: {erro: true} (v1) e {erro: \"true\"} (v2)", () => {
    expect(parseViaCep("99999999", { erro: true })).toEqual({ status: "not_found" });
    expect(parseViaCep("99999999", { erro: "true" })).toEqual({ status: "not_found" });
  });

  test("CEP geral (cidade inteira): sem rua nem bairro", () => {
    expect(parseViaCep("13560970", { ...SE, logradouro: "", bairro: "", localidade: "São Carlos", ibge: "3548906" })).toEqual({
      status: "found", postalCode: "13560970", street: null, province: null, city: "São Carlos", state: "SP", cityCode: "3548906",
    });
  });

  test("resposta estranha: sem cidade/UF válidas = indisponível; IBGE fora do formato sai; texto saneado e cortado", () => {
    expect(parseViaCep("01001000", { ...SE, uf: "São Paulo" })).toEqual({ status: "unavailable" });
    expect(parseViaCep("01001000", { ...SE, localidade: " " })).toEqual({ status: "unavailable" });
    expect(parseViaCep("01001000", null)).toEqual({ status: "unavailable" });
    expect(parseViaCep("01001000", { ...SE, ibge: "35503" })).toMatchObject({ cityCode: null });
    const r = parseViaCep("01001000", { ...SE, logradouro: "Rua\u0000  com\ncontrole " + "x".repeat(300) }) as CepFound;
    expect(r.street?.startsWith("Rua com controle")).toBe(true);
    expect(r.street!.length).toBeLessThanOrEqual(120);
  });
});

describe("lookupCep (rede)", () => {
  afterEach(() => vi.useRealTimers());
  const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  test("URL só com os 8 dígitos; achou, não achou, 400, 5xx e falha de rede", async () => {
    const f = reply(SE);
    expect(await lookupCep("01001-000", f)).toEqual(FOUND);
    expect((f as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]).toBe("https://viacep.com.br/ws/01001000/json/");
    expect(await lookupCep("99999999", reply({ erro: "true" }))).toEqual({ status: "not_found" });
    expect(await lookupCep("99999999", reply({}, 400))).toEqual({ status: "not_found" });
    expect(await lookupCep("01001000", reply({}, 503))).toEqual({ status: "unavailable" });
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await lookupCep("01001000", down)).toEqual({ status: "unavailable" });
    const never = vi.fn();
    expect(await lookupCep("abc", never as unknown as typeof fetch)).toEqual({ status: "not_found" });
    expect(never).not.toHaveBeenCalled();
  });

  test("tempo esgotado: aborta e devolve indisponível", async () => {
    vi.useFakeTimers();
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
    ) as unknown as typeof fetch;
    const p = lookupCep("01001000", hang);
    await vi.advanceTimersByTimeAsync(CEP_LOOKUP_TIMEOUT_MS + 1);
    expect(await p).toEqual({ status: "unavailable" });
  });
});

describe("endereço do formulário", () => {
  test("normaliza CEP, número (só dígitos; vazio ou S/N = sem número) e textos", () => {
    expect(normalizeBillingAddressInput({ postalCode: "01001-000", addressNumber: "0100", complement: " Sala  2 " })).toEqual({
      ok: true, value: { postalCode: "01001000", addressNumber: "100", complement: "Sala 2" },
    });
    expect(normalizeBillingAddressInput({ postalCode: "01001000", addressNumber: "s/n" })).toEqual({ ok: true, value: { postalCode: "01001000" } });
    expect(normalizeBillingAddressInput({ postalCode: "01001000", addressNumber: "  " })).toEqual({ ok: true, value: { postalCode: "01001000" } });
    expect(normalizeBillingAddressInput({ postalCode: "0100" })).toEqual({ ok: false, error: ADDRESS_CEP_INVALID });
    for (const n of ["12A", "1234567", "0", "-1", "1.5"]) expect(normalizeBillingAddressInput({ postalCode: "01001000", addressNumber: n })).toEqual({ ok: false, error: ADDRESS_NUMBER_INVALID });
    expect(normalizeBillingAddressInput({ postalCode: "01001000", street: "x".repeat(500) })).toEqual({ ok: false, error: ADDRESS_TEXT_INVALID });
  });

  test("gravado = formulário + busca: cidade/UF/IBGE sempre do servidor; rua/bairro do formulário vencem", () => {
    const input = { postalCode: "01001000", addressNumber: "100" };
    expect(resolveBillingAddress(input, FOUND)).toEqual({
      ok: true,
      value: { postalCode: "01001000", street: "Praça da Sé", addressNumber: "100", province: "Sé", city: "São Paulo", state: "SP", cityCode: "3550308" },
    });
    expect(resolveBillingAddress({ ...input, street: "Rua Corrigida", province: "Centro" }, FOUND)).toMatchObject({
      ok: true, value: { street: "Rua Corrigida", province: "Centro", city: "São Paulo" },
    });
  });

  test("CEP geral exige rua e bairro; não achou recusa; busca fora do ar segue sem endereço", () => {
    const geral: CepFound = { ...FOUND, street: null, province: null };
    expect(resolveBillingAddress({ postalCode: "13560970" }, geral)).toEqual({ ok: false, error: ADDRESS_STREET_REQUIRED });
    expect(resolveBillingAddress({ postalCode: "13560970", street: "Rua A", province: "Centro" }, geral)).toMatchObject({ ok: true, value: { street: "Rua A" } });
    expect(resolveBillingAddress({ postalCode: "99999999" }, { status: "not_found" })).toEqual({ ok: false, error: ADDRESS_CEP_NOT_FOUND });
    expect(resolveBillingAddress({ postalCode: "01001000" }, { status: "unavailable" })).toEqual({ ok: true, value: null });
    const { cityCode: _c, ...noIbge } = FOUND;
    expect((resolveBillingAddress({ postalCode: "01001000" }, { ...noIbge, cityCode: null }) as { value: object }).value).not.toHaveProperty("cityCode");
  });
});
