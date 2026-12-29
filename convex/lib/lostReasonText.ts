/**
 * Rótulos dos motivos de perda como DADO, para o que o servidor escreve (exportação no idioma de quem
 * pediu; pt-BR de reserva na Central, no desfecho e no Copiloto). As telas usam as macros de
 * `src/lib/lostReasonLabels.ts`; `lostReasonLabels.test.ts` quebra se os dois divergirem.
 */
import { isLostReasonKey, type LostReasonKey } from "./lostReasons";
import type { UiLocale } from "./uiLocale";

type Labels = Record<LostReasonKey, string>;

export const LOST_REASON_TEXT: Record<UiLocale, Labels> = {
  "pt-BR": {
    price: "Preço",
    no_response: "Parou de responder",
    chose_competitor: "Fechou com outro",
    timing: "Não é o momento",
    not_qualified: "Fora do perfil",
    financing_denied: "Crédito não aprovado",
    no_matching_option: "Não temos o que procurava",
    insurance_not_accepted: "Convênio não atendido",
    no_available_slot: "Sem horário disponível",
    no_vacancy: "Sem vaga na data",
    plans_changed: "Mudou de planos",
    shipping: "Frete ou prazo de entrega",
    out_of_stock: "Produto em falta",
    payment_method: "Forma de pagamento",
    schedule_mismatch: "Horário ou turno",
    missing_feature: "Faltou um recurso",
    out_of_area: "Fora da área atendida",
    other: "Outro",
  },
  es: {
    price: "Precio",
    no_response: "Dejó de responder",
    chose_competitor: "Cerró con otro",
    timing: "No es el momento",
    not_qualified: "Fuera del perfil",
    financing_denied: "Crédito no aprobado",
    no_matching_option: "No tenemos lo que buscaba",
    insurance_not_accepted: "Seguro médico no aceptado",
    no_available_slot: "Sin horario disponible",
    no_vacancy: "Sin disponibilidad en la fecha",
    plans_changed: "Cambió de planes",
    shipping: "Envío o plazo de entrega",
    out_of_stock: "Producto agotado",
    payment_method: "Forma de pago",
    schedule_mismatch: "Horario o turno",
    missing_feature: "Faltó una función",
    out_of_area: "Fuera del área de atención",
    other: "Otro",
  },
  en: {
    price: "Price",
    no_response: "Stopped replying",
    chose_competitor: "Went with someone else",
    timing: "Not the right time",
    not_qualified: "Not a good fit",
    financing_denied: "Financing not approved",
    no_matching_option: "We don't have what they wanted",
    insurance_not_accepted: "Insurance not accepted",
    no_available_slot: "No time slot available",
    no_vacancy: "No availability on the date",
    plans_changed: "Changed plans",
    shipping: "Shipping cost or delivery time",
    out_of_stock: "Out of stock",
    payment_method: "Payment method",
    schedule_mismatch: "Schedule or shift",
    missing_feature: "Missing a feature",
    out_of_area: "Outside the service area",
    other: "Other",
  },
};

/** Motivo como se mostra: rótulo da chave (+ detalhe, se houver); sem chave do catálogo, o texto. */
export function lostReasonLine(
  key: string | null | undefined,
  detail: string | null | undefined,
  locale: UiLocale = "pt-BR"
): string {
  const text = detail?.trim() ?? "";
  if (!isLostReasonKey(key)) return text;
  return composeLostReason(LOST_REASON_TEXT[locale][key], text, [LOST_REASON_TEXT["pt-BR"][key]]);
}

/** "Rótulo · detalhe"; detalhe que só repete o rótulo não entra. */
export function composeLostReason(label: string, detail: string, repeats: readonly string[] = []): string {
  return detail && detail !== label && !repeats.includes(detail) ? `${label} · ${detail}` : label;
}
