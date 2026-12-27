/**
 * Catálogo dos motivos de perda (`leads.lossReasonKey`): chaves estáveis e a lista curta por ramo.
 * Módulo puro (sem import de servidor): o front importa daqui. Os rótulos moram no front
 * (`src/lib/lostReasonLabels.ts`), nunca aqui. Chave gravada não se renomeia nem se remove.
 */
export const LOST_REASON_KEYS = [
  "price",
  "no_response",
  "chose_competitor",
  "timing",
  "not_qualified",
  "financing_denied",
  "no_matching_option",
  "insurance_not_accepted",
  "no_available_slot",
  "no_vacancy",
  "plans_changed",
  "shipping",
  "out_of_stock",
  "payment_method",
  "schedule_mismatch",
  "missing_feature",
  "out_of_area",
  "other",
] as const;

export type LostReasonKey = (typeof LOST_REASON_KEYS)[number];

export const DEFAULT_LOST_REASONS: readonly LostReasonKey[] = [
  "price",
  "no_response",
  "chose_competitor",
  "timing",
  "not_qualified",
  "other",
];

/** Por ramo (`organizations.onboardingMeta.industry`), na ordem da tela. */
export const LOST_REASONS_BY_SEGMENT: Readonly<Record<string, readonly LostReasonKey[]>> = {
  imobiliaria: ["price", "no_response", "chose_competitor", "financing_denied", "no_matching_option", "timing", "other"],
  saude: ["price", "no_response", "insurance_not_accepted", "no_available_slot", "chose_competitor", "timing", "other"],
  hotelaria: ["price", "no_response", "no_vacancy", "chose_competitor", "plans_changed", "other"],
  ecommerce: ["price", "no_response", "shipping", "out_of_stock", "payment_method", "chose_competitor", "other"],
  educacao: ["price", "no_response", "schedule_mismatch", "no_matching_option", "chose_competitor", "timing", "other"],
  saas: ["price", "no_response", "chose_competitor", "missing_feature", "timing", "not_qualified", "other"],
  servicos: ["price", "no_response", "chose_competitor", "timing", "out_of_area", "not_qualified", "other"],
};

/** Lista do ramo; ramo ausente ou desconhecido cai no padrão geral (`financeiro`, legado, é `servicos`). */
export function lostReasonsForSegment(segment: string | null | undefined): readonly LostReasonKey[] {
  const key = (segment ?? "").toLowerCase();
  const mapped = key === "financeiro" ? "servicos" : key;
  return Object.prototype.hasOwnProperty.call(LOST_REASONS_BY_SEGMENT, mapped) ? LOST_REASONS_BY_SEGMENT[mapped] : DEFAULT_LOST_REASONS;
}

/** Qualquer chave do catálogo vale, de qualquer ramo (o ramo da conta pode mudar). */
export function isLostReasonKey(value: unknown): value is LostReasonKey {
  return (LOST_REASON_KEYS as readonly unknown[]).includes(value);
}
