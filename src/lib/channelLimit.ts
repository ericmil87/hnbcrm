/** Todos os canais do plano estão em uso (sem limite = nunca). */
export function channelLimitReached(active: number, limit: number | null | undefined): boolean {
  return limit != null && Number.isFinite(limit) && limit > 0 && active >= limit;
}
