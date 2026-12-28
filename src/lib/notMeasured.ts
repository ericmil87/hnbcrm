/**
 * As duas únicas frases para número sem medição. "Não medido" nunca é zero: a tela e a planilha dizem uma delas.
 */
import { t } from "@lingui/core/macro";

/** Nunca medido nesta conta. */
export const notMeasured = () => t`Não medido`;

/** A medição existe, mas não cobre as datas escolhidas. */
export const notMeasuredInDates = () => t`Não medido nestas datas`;

/** `since` = desde quando há medição; `null` = nunca houve. */
export const notMeasuredText = (since: string | null) => (since === null ? notMeasured() : notMeasuredInDates());
