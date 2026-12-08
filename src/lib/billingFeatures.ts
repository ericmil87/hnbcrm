/**
 * Chaves do que depende do contrato do backend "upgrade justo + canais" (plano de 08/12/2026).
 * Ficam `false` até o backend entregar; o front novo já existe atrás delas (Views testadas por props),
 * então ligar é trocar o valor aqui e ligar os dados em `PlanCheckout`.
 */
export const BILLING_NEXT = {
  /** Stepper de canais e "Grupos com IA" nos modais Assinar e Trocar plano. */
  channelsStepper: false,
  /** Troca de plano no cartão sem ir ao Asaas, com pró-rata (`UpgradeQuote`). */
  proratedUpgrade: false,
  /** Campo "Celular (WhatsApp)" nos dados de cobrança. */
  billingPhone: false,
  /** "Adicionar canal" no painel e CTA na tela de números. */
  addChannelCta: false,
} as const;

/** Deep link do painel que abre o modal de trocar plano no passo de canais. */
export const ADD_CHANNEL_PATH = "/app/configuracoes?secao=billing&acao=adicionar-canal";
