export const NO_CONTACT_DAYS_MIN = 1;
export const NO_CONTACT_DAYS_MAX = 365;
export const NO_CONTACT_DAYS_DEFAULT = 30;

/** Texto digitado -> inteiro válido (1..365) ou null (vazio, decimal, fora da faixa, lixo). Usado enquanto digita. */
export function parseNoContactDays(text: string): number | null {
  const s = text.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= NO_CONTACT_DAYS_MIN && n <= NO_CONTACT_DAYS_MAX ? n : null;
}

/** Ao confirmar (blur/Enter): trunca decimal e prende na faixa; vazio ou inválido cai em `fallback`. */
export function clampNoContactDays(text: string, fallback: number): number {
  const n = Math.trunc(Number(text.trim().replace(",", ".")));
  if (!text.trim() || !Number.isFinite(n)) return fallback;
  return Math.min(NO_CONTACT_DAYS_MAX, Math.max(NO_CONTACT_DAYS_MIN, n));
}
