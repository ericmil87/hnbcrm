// Regras puras do painel "Saúde do canal": consulta única sob demanda (sem
// assinatura reativa), janela de 7 dias e piso entre atualizações manuais.

export const WINDOW_DAYS = 7;
/** Intervalo mínimo entre buscas manuais. */
export const MIN_REFRESH_INTERVAL_MS = 60_000;
/** Mínimo de envios na janela para o alerta de falha alta fazer sentido. */
export const HIGH_FAILURE_MIN_SENT = 10;
export const HIGH_FAILURE_RATE = 0.1;

/** Início da janela móvel, calculado no momento de cada busca. */
export function statsWindowStart(now: number): number {
  return now - WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

/** Atualização manual liberada: nunca buscou ou já passou o piso. */
export function canRefresh(lastFetchedAt: number | null, now: number): boolean {
  if (lastFetchedAt === null) return true;
  return now - lastFetchedAt >= MIN_REFRESH_INTERVAL_MS;
}

export interface ChannelHealthRates {
  failureRate: number;
  deliveredRate: number;
  highFailure: boolean;
}

export function deriveHealth(stats: { sent: number; delivered: number; failed: number }): ChannelHealthRates {
  const failureRate = stats.sent > 0 ? stats.failed / stats.sent : 0;
  const deliveredRate = stats.sent > 0 ? stats.delivered / stats.sent : 0;
  const highFailure = stats.sent >= HIGH_FAILURE_MIN_SENT && failureRate > HIGH_FAILURE_RATE;
  return { failureRate, deliveredRate, highFailure };
}
