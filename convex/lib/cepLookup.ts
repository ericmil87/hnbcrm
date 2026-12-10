/**
 * Busca de CEP no SERVIDOR (T3, D-A de 09/12/2026) e validação do endereço de cobrança. O navegador
 * nunca chama o provedor: o CSP do app só libera o próprio domínio e o Convex, o ViaCEP não vê o IP de
 * quem paga, e o limite de taxa e a troca de provedor ficam aqui.
 *
 * Provedor: ViaCEP (`https://viacep.com.br/ws/<8 dígitos>/json/`). O CEP entra só como 8 dígitos (nada
 * do usuário vai para a URL além disso). Timeout curto; qualquer falha de rede/formato = `unavailable`
 * (quem chama segue sem o endereço: o pré-preenchimento nunca bloqueia a venda). `{erro: true}` =
 * `not_found`. CEP e endereço nunca vão a log.
 */

export const CEP_LOOKUP_TIMEOUT_MS = 4_000;
/** Limite de taxa (janela fixa em `authEmailThrottle`): por pessoa e por org. A recusa não prolonga o bloqueio. */
export const CEP_RATE_LIMITS = [
  { scope: "user", windowMs: 10 * 60_000, limit: 20 },
  { scope: "org", windowMs: 60 * 60_000, limit: 60 },
] as const;
export const cepRateKey = (scope: "user" | "org", id: string) => `cep-lookup ${scope}:${id}`;
const VIACEP_URL = (cep: string) => `https://viacep.com.br/ws/${cep}/json/`;

/** Limites do formulário de endereço (o checkout do Asaas aceita mais; aqui é contra lixo). */
export const ADDRESS_LIMITS = { street: 120, complement: 60, province: 80, city: 80, number: 6 } as const;

export type CepFound = {
  status: "found";
  /** 8 dígitos. */
  postalCode: string;
  /** `null` = CEP geral (cidade inteira, sem rua): o formulário pede rua e bairro. */
  street: string | null;
  province: string | null;
  city: string;
  /** UF (2 letras maiúsculas). */
  state: string;
  /** Código IBGE do município (7 dígitos) ou `null` se o provedor não mandou. */
  cityCode: string | null;
};
export type CepLookupResult = CepFound | { status: "not_found" } | { status: "unavailable" };

/** "01310-100", " 01310100 " -> "01310100"; qualquer outra coisa -> null. Puro. */
export function normalizeCep(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const d = raw.replace(/[\s.-]/g, "");
  if (!/^\d{8}$/.test(d) || /^0{8}$/.test(d)) return null;
  return d;
}

/** Texto curto do provedor: sem caracteres de controle, espaços colapsados, até `max`. `null` se vazio. */
function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

/** Resposta do ViaCEP -> resultado. Puro (testado sem rede). */
export function parseViaCep(cep: string, body: unknown): CepLookupResult {
  if (!body || typeof body !== "object") return { status: "unavailable" };
  const b = body as Record<string, unknown>;
  if (b.erro === true || b.erro === "true") return { status: "not_found" };
  const city = cleanText(b.localidade, ADDRESS_LIMITS.city);
  const state = typeof b.uf === "string" && /^[A-Z]{2}$/.test(b.uf.trim()) ? b.uf.trim() : null;
  if (!city || !state) return { status: "unavailable" };
  const ibge = typeof b.ibge === "string" && /^\d{7}$/.test(b.ibge.trim()) ? b.ibge.trim() : null;
  return {
    status: "found",
    postalCode: cep,
    street: cleanText(b.logradouro, ADDRESS_LIMITS.street),
    province: cleanText(b.bairro, ADDRESS_LIMITS.province),
    city,
    state,
    cityCode: ibge,
  };
}

/** Busca no provedor. Nunca lança: falha = `unavailable`. `fetchImpl` só para teste. */
export async function lookupCep(cep: string, fetchImpl: typeof fetch = fetch): Promise<CepLookupResult> {
  const normalized = normalizeCep(cep);
  if (!normalized) return { status: "not_found" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CEP_LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetchImpl(VIACEP_URL(normalized), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    // 400 = formato inválido para o provedor (não deveria chegar aqui): tratado como não encontrado.
    if (res.status === 400) return { status: "not_found" };
    if (!res.ok) return { status: "unavailable" };
    return parseViaCep(normalized, await res.json());
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

// ── Endereço do formulário (startCheckout) ──────────────────────────────────

export type BillingAddressInput = {
  postalCode: string;
  addressNumber?: string;
  complement?: string;
  /** Só quando a busca não trouxe rua (CEP geral) ou a pessoa corrigiu. */
  street?: string;
  province?: string;
};

export type NormalizedAddressInput = {
  postalCode: string;
  /** Só dígitos; ausente = sem número. */
  addressNumber?: string;
  complement?: string;
  street?: string;
  province?: string;
};

export const ADDRESS_CEP_INVALID = "CEP inválido. Informe os 8 números do CEP.";
export const ADDRESS_NUMBER_INVALID = "Número do endereço inválido. Use só números, ou deixe em branco se não houver.";
export const ADDRESS_TEXT_INVALID = "Confira a rua, o bairro e o complemento do endereço.";
export const ADDRESS_CEP_NOT_FOUND = "Não encontramos esse CEP. Confira os números e tente de novo.";
export const ADDRESS_STREET_REQUIRED = "Informe a rua e o bairro do endereço de cobrança.";

/** Valida e normaliza o que o formulário mandou (sem rede). Puro. */
export function normalizeBillingAddressInput(
  input: BillingAddressInput
): { ok: true; value: NormalizedAddressInput } | { ok: false; error: string } {
  const postalCode = normalizeCep(input.postalCode);
  if (!postalCode) return { ok: false, error: ADDRESS_CEP_INVALID };
  const out: NormalizedAddressInput = { postalCode };
  const rawNumber = (input.addressNumber ?? "").trim();
  if (rawNumber && !/^s\/?n$/i.test(rawNumber)) {
    if (!new RegExp(`^\\d{1,${ADDRESS_LIMITS.number}}$`).test(rawNumber) || /^0+$/.test(rawNumber)) return { ok: false, error: ADDRESS_NUMBER_INVALID };
    out.addressNumber = rawNumber.replace(/^0+/, "");
  }
  for (const [k, max] of [["complement", ADDRESS_LIMITS.complement], ["street", ADDRESS_LIMITS.street], ["province", ADDRESS_LIMITS.province]] as const) {
    const raw = input[k];
    if (raw === undefined) continue;
    if (raw.length > max * 2) return { ok: false, error: ADDRESS_TEXT_INVALID };
    const v = cleanText(raw, max);
    if (v) out[k] = v;
  }
  return { ok: true, value: out };
}

export type StoredBillingAddress = {
  postalCode: string;
  street: string;
  addressNumber?: string;
  complement?: string;
  province: string;
  city: string;
  state: string;
  cityCode?: string;
};

/**
 * Endereço a gravar = formulário + busca do servidor. Cidade, UF e IBGE SEMPRE da busca; rua e bairro do
 * formulário (se a pessoa corrigiu ou o CEP é geral) ou da busca. Puro.
 *  - `not_found`: recusa (o CEP não existe);
 *  - `unavailable`: `null` (segue sem endereço; a página do Asaas pede);
 *  - achou sem rua/bairro e o formulário não mandou: recusa pedindo rua e bairro.
 */
export function resolveBillingAddress(
  input: NormalizedAddressInput,
  lookup: CepLookupResult
): { ok: true; value: StoredBillingAddress | null } | { ok: false; error: string } {
  if (lookup.status === "not_found") return { ok: false, error: ADDRESS_CEP_NOT_FOUND };
  if (lookup.status === "unavailable") return { ok: true, value: null };
  const street = input.street ?? lookup.street;
  const province = input.province ?? lookup.province;
  if (!street || !province) return { ok: false, error: ADDRESS_STREET_REQUIRED };
  return {
    ok: true,
    value: {
      postalCode: input.postalCode,
      street,
      ...(input.addressNumber ? { addressNumber: input.addressNumber } : {}),
      ...(input.complement ? { complement: input.complement } : {}),
      province,
      city: lookup.city,
      state: lookup.state,
      ...(lookup.cityCode ? { cityCode: lookup.cityCode } : {}),
    },
  };
}
