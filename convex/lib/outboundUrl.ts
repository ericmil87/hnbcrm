/**
 * Destinos de saída que o ADMIN da org escolhe (webhook de saída, base URL do
 * provider de IA custom). Mesma regra do `safeFetch` (`checkUrl`): só https,
 * sem usuário/senha na URL, sem nome interno (`localhost`, `*.internal`…) e
 * sem IP literal privado/reservado. Porta 443 ou 1024–65535 (receptores como
 * n8n e servidores de modelo costumam usar porta alta).
 *
 * Núcleo puro (sem Node): roda em mutation, query e action. A checagem de DNS
 * (nome público que resolve para IP interno) fica no `safeFetch`, que valida o
 * IP resolvido e conecta nele.
 */
import { checkUrl, SAFE_FETCH_MESSAGES, type SafeFetchErrorCode } from "./safeFetch";

export const OUTBOUND_URL_PORTS = { allowUnprivilegedPorts: true } as const;

export type OutboundUrlCheck = { ok: true } | { ok: false; code: SafeFetchErrorCode; message: string };

export function checkOutboundUrl(raw: string): OutboundUrlCheck {
  const c = checkUrl(raw, OUTBOUND_URL_PORTS);
  return c.ok ? { ok: true } : { ok: false, code: c.code, message: SAFE_FETCH_MESSAGES[c.code] };
}

/** Lança com mensagem em PT-BR (sem ecoar a URL) quando o destino não é aceito. */
export function assertOutboundUrl(raw: string, label: string): void {
  const c = checkOutboundUrl(raw);
  if (!c.ok) throw new Error(`${label}: ${c.message}`);
}
