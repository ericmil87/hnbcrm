import { t } from "@lingui/core/macro";

/**
 * Endereço de cobrança do checkout no cartão: CEP com máscara, busca no servidor (`lookupPostalCode`),
 * rua e bairro editáveis só quando o servidor não os traz, validação e argumentos do `startCheckout`.
 * Lógica pura; o CEP e o endereço nunca vão para log.
 */

export interface AddressFields {
  postalCode: string;
  addressNumber: string;
  noNumber: boolean;
  complement: string;
  street: string;
  province: string;
}

export const EMPTY_ADDRESS: AddressFields = {
  postalCode: "",
  addressNumber: "",
  noNumber: false,
  complement: "",
  street: "",
  province: "",
};

/** Resposta de `api.billing.lookupPostalCode`. */
export type CepLookupResult =
  | { status: "found"; postalCode: string; street: string | null; province: string | null; city: string; state: string; cityCode: string | null }
  | { status: "invalid" | "not_found" | "unavailable" | "rate_limited" };

/** Busca em andamento ou concluída para um CEP (8 dígitos). */
export type AddressLookupState = { cep: string; phase: "loading" } | { cep: string; phase: "done"; result: CepLookupResult } | null;

export const NUMBER_MAX_DIGITS = 6;

export function cepDigits(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 8);
}

/** "01310-100" enquanto digita. */
export function formatCep(raw: string): string {
  const d = cepDigits(raw);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

export function isCompleteCep(raw: string): boolean {
  return cepDigits(raw).length === 8;
}

/** Número do endereço: só dígitos, até 6. */
export function formatAddressNumber(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, NUMBER_MAX_DIGITS);
}

/** Estado da busca para o CEP atual (busca de outro CEP não vale). */
export function lookupFor(state: AddressLookupState, postalCode: string): AddressLookupState {
  return state && state.cep === cepDigits(postalCode) ? state : null;
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const CEP_NOT_FOUND_TEXT = "Não encontramos esse CEP. Confira os números e tente de novo.";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const CEP_INVALID_TEXT = "CEP inválido. Informe os 8 números do CEP.";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const CEP_UNAVAILABLE_TEXT = "Não conseguimos buscar o CEP agora. Informe a rua e o bairro.";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const CEP_LOOKUP_HINT = "Usamos para preencher a página de pagamento: você só digita o cartão.";

export interface LookupView {
  loading: boolean;
  /** "Rua X, Bairro — Cidade/UF" quando o servidor achou o CEP. */
  summary: string | null;
  /** Campos Rua e Bairro abertos para digitar. */
  manualStreet: boolean;
  manualProvince: boolean;
  /** Erro do campo CEP (CEP inexistente ou inválido). */
  error: string | null;
  /** Aviso (busca indisponível). */
  hint: string | null;
}

const IDLE_VIEW: LookupView = { loading: false, summary: null, manualStreet: false, manualProvince: false, error: null, hint: null };

/** O que mostrar a partir da busca do CEP atual. */
export function lookupView(state: AddressLookupState): LookupView {
  if (!state) return IDLE_VIEW;
  if (state.phase === "loading") return { ...IDLE_VIEW, loading: true };
  const r = state.result;
  switch (r.status) {
    case "found": {
      const street = r.street?.trim() || null;
      const province = r.province?.trim() || null;
      const head = [street, province].filter(Boolean).join(", ");
      const place = `${r.city}/${r.state}`;
      return {
        ...IDLE_VIEW,
        summary: head ? `${head} — ${place}` : place,
        manualStreet: street === null,
        manualProvince: province === null,
      };
    }
    case "not_found":
      return { ...IDLE_VIEW, error: CEP_NOT_FOUND_TEXT };
    case "invalid":
      return { ...IDLE_VIEW, error: CEP_INVALID_TEXT };
    default:
      // unavailable / rate_limited: o servidor completa cidade e UF depois; rua e bairro à mão.
      return { ...IDLE_VIEW, manualStreet: true, manualProvince: true, hint: CEP_UNAVAILABLE_TEXT };
  }
}

export type AddressErrors = Partial<Record<"postalCode" | "addressNumber" | "street" | "province", string>>;

/** Validação do bloco (só no cartão). */
export function validateAddress(addr: AddressFields, view: LookupView): AddressErrors {
  const errors: AddressErrors = {};
  if (!isCompleteCep(addr.postalCode)) errors.postalCode = CEP_INVALID_TEXT;
  else if (view.error) errors.postalCode = view.error;
  else if (view.loading) errors.postalCode = t`Buscando o CEP…`;
  else if (!view.summary && !view.manualStreet) errors.postalCode = t`Confirme o CEP para continuar.`;
  if (!addr.noNumber && addr.addressNumber.trim() === "") errors.addressNumber = t`Informe o número ou marque “Sem número”.`;
  if (view.manualStreet && addr.street.trim() === "") errors.street = t`Informe a rua.`;
  if (view.manualProvince && addr.province.trim() === "") errors.province = t`Informe o bairro.`;
  return errors;
}

/** Argumento `billingAddress` do `startCheckout` (só rua e bairro digitados vão; o resto o servidor completa). */
export function toBillingAddressArgs(addr: AddressFields): {
  postalCode: string;
  addressNumber?: string;
  complement?: string;
  street?: string;
  province?: string;
} {
  const out: { postalCode: string; addressNumber?: string; complement?: string; street?: string; province?: string } = {
    postalCode: cepDigits(addr.postalCode),
  };
  const number = addr.noNumber ? "" : formatAddressNumber(addr.addressNumber);
  if (number) out.addressNumber = number;
  const complement = addr.complement.trim();
  if (complement) out.complement = complement;
  const street = addr.street.trim();
  if (street) out.street = street;
  const province = addr.province.trim();
  if (province) out.province = province;
  return out;
}

/** Endereço salvo (`getCheckoutPrefill`). */
export interface PrefillAddress {
  postalCode: string;
  street: string;
  addressNumber: string | null;
  complement: string | null;
  province: string;
  city: string;
  state: string;
}

/** Campos do form a partir do endereço salvo (rua e bairro vêm da busca, não do form). */
export function addressFromPrefill(p: PrefillAddress): AddressFields {
  return {
    postalCode: formatCep(p.postalCode),
    addressNumber: p.addressNumber ? formatAddressNumber(p.addressNumber) : "",
    noNumber: !p.addressNumber,
    complement: p.complement ?? "",
    street: "",
    province: "",
  };
}

/** A busca "concluída" que equivale ao endereço salvo (evita chamar o servidor de novo). */
export function lookupFromPrefill(p: PrefillAddress): AddressLookupState {
  return {
    cep: cepDigits(p.postalCode),
    phase: "done",
    result: { status: "found", postalCode: cepDigits(p.postalCode), street: p.street || null, province: p.province || null, city: p.city, state: p.state, cityCode: null },
  };
}

export function isEmptyAddress(addr: AddressFields | undefined): boolean {
  return !addr || (cepDigits(addr.postalCode) === "" && addr.addressNumber === "" && addr.complement === "" && !addr.noNumber);
}
