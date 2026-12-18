import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

/**
 * Texto do aceite de IA/LGPD: fonte única da tela de IA (`ActivationCard`,
 * `ActivationWizardCard`) e do chat de onboarding (`CartaoAceiteBlock`). É o texto
 * jurídico da tela de IA; qualquer mudança é feita aqui.
 */
export type AiLgpdPart = string | { strong: string };

export const AI_LGPD_PARAGRAPHS: readonly (readonly AiLgpdPart[])[] = defineCopy(() => [
  /* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */
  [
    "Ao ativar, dados de clientes (mensagens, nomes, contexto do CRM) são processados por provedores de IA nos EUA em modo ",
    { strong: "zero-retention" },
    " (não são retidos nem usados para treino no caminho padrão da plataforma).",
  ],
  /* eslint-enable lingui/no-unlocalized-strings */
  [
    t`Sua organização é a controladora dos dados. Confirme que sua política de privacidade divulga o uso de IA no atendimento e a transferência internacional de dados (LGPD, art. 33).`,
  ],
]);

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const AI_LGPD_ACK_LABEL =
  "Confirmo que minha política de privacidade divulga o uso de IA e a transferência internacional de dados";
/* eslint-enable lingui/no-unlocalized-strings */

/** Texto corrido de um parágrafo (sem marcação). */
export function aiLgpdPlainText(paragraph: readonly AiLgpdPart[]): string {
  return paragraph.map((p) => (typeof p === "string" ? p : p.strong)).join("");
}

/**
 * Resumo HUMANO do aceite (cartão "Ativar a sua IA" do onboarding): curto e sem
 * juridiquês. NÃO substitui o aceite: o texto completo (`AI_LGPD_PARAGRAPHS`) fica em
 * "Ver detalhes" e a caixa com `AI_LGPD_ACK_LABEL` continua sendo marcada pela pessoa.
 */
export const AI_LGPD_HUMAN_SUMMARY: readonly string[] = defineCopy(() => [
  t`As conversas dos seus clientes são processadas por provedores de IA parceiros, inclusive fora do Brasil, em um modo que não guarda as mensagens nem as usa para treinar a IA, no caminho padrão.`,
  t`A sua empresa é a responsável pelos dados dos seus clientes.`,
]);

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_LGPD_DETAILS_LABEL = "Ver detalhes";
