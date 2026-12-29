import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { isLostReasonKey, type LostReasonKey } from "../../convex/lib/lostReasons";
import { composeLostReason, LOST_REASON_TEXT } from "../../convex/lib/lostReasonText";

/** Rótulo de cada chave do catálogo `convex/lib/lostReasons.ts`. */
export const LOST_REASON_LABELS = defineCopy<Record<LostReasonKey, string>>(() => ({
  price: t({ message: "Preço", context: "motivo de perda" }),
  no_response: t`Parou de responder`,
  chose_competitor: t`Fechou com outro`,
  timing: t`Não é o momento`,
  not_qualified: t`Fora do perfil`,
  financing_denied: t`Crédito não aprovado`,
  no_matching_option: t`Não temos o que procurava`,
  insurance_not_accepted: t`Convênio não atendido`,
  no_available_slot: t`Sem horário disponível`,
  no_vacancy: t`Sem vaga na data`,
  plans_changed: t`Mudou de planos`,
  shipping: t`Frete ou prazo de entrega`,
  out_of_stock: t`Produto em falta`,
  payment_method: t`Forma de pagamento`,
  schedule_mismatch: t`Horário ou turno`,
  missing_feature: t`Faltou um recurso`,
  out_of_area: t`Fora da área atendida`,
  other: t`Outro`,
}));

/**
 * Motivo para a tela, no idioma de quem vê: rótulo da chave (+ detalhe); sem chave, o texto gravado.
 * O detalhe que é só o rótulo pt-BR de reserva (que o servidor manda ao bundle antigo) não se repete.
 */
export function lostReasonDisplay(key: unknown, detail: string | null | undefined): string {
  const text = detail?.trim() ?? "";
  if (!isLostReasonKey(key)) return text;
  return composeLostReason(LOST_REASON_LABELS[key], text, [LOST_REASON_TEXT["pt-BR"][key]]);
}
