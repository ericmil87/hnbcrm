/**
 * Tetos do formulário público (`POST /api/v1/forms/public/submit`). PURO, sem ctx.
 *
 * A rota não tem login, então sem teto qualquer um podia:
 *  - mandar milhares de envios por minuto num formulário (lead, atividade, audit e webhook
 *    por envio, além de e-mail para a equipe);
 *  - usar a confirmação ao remetente para lotar a caixa de um terceiro com e-mails do nosso
 *    domínio (basta digitar o e-mail da vítima num formulário com confirmação ligada).
 *
 * Os dois tetos usam janela fixa em `authEmailThrottle` (a poda diária
 * `internalPruneEmailVerificationCodes` apaga toda linha com janela de mais de 24 h).
 * As chaves nunca guardam IP nem e-mail crus: SHA-256 truncado (64 bits) com prefixo de
 * domínio próprio. O `formSubmissions.ipAddress` já guarda o IP do envio para o dono do
 * formulário; a chave só não deve ser um segundo lugar com o dado legível.
 */
import { normalizeEmail } from "./emailAddress";

/** Envios por IP por formulário por hora. Folgado para quiosque/evento com Wi-Fi único. */
export const FORM_IP_LIMIT_PER_HOUR = 60;
export const FORM_IP_WINDOW_MS = 60 * 60 * 1000;

/** E-mails de confirmação por destinatário por dia, somando todos os formulários. */
export const FORM_CONFIRMATION_LIMIT_PER_DAY = 3;
export const FORM_CONFIRMATION_WINDOW_MS = 24 * 60 * 60 * 1000;

export const FORM_RATE_LIMIT_MESSAGE = "Muitos envios em pouco tempo. Tente de novo mais tarde.";

const IP_PREFIX = "form ip:";
const CONFIRMATION_PREFIX = "form confirm:";

async function shortHash(material: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Chave do teto por IP: `form ip:<16 hex>` (hash de IP + formulário). Sem IP válido
 * (`clientIpKey` devolveu null) = `null` e o teto por IP não se aplica: um balde
 * compartilhado devolveria 429 a quem preenche de boa-fé quando a borda não manda o cabeçalho.
 */
export async function formIpThrottleKey(ipKey: string | null | undefined, formId: string): Promise<string | null> {
  const ip = (ipKey ?? "").trim();
  if (!ip) return null;
  return IP_PREFIX + (await shortHash(`hnbcrm-form-ip|${formId}|${ip}`));
}

/** Chave do teto de confirmação: `form confirm:<16 hex>` do e-mail normalizado. Vazio = null. */
export async function formConfirmationThrottleKey(email: string | null | undefined): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return CONFIRMATION_PREFIX + (await shortHash(`hnbcrm-form-confirm|${normalized}`));
}

/** Segundos para o cabeçalho `Retry-After` (mínimo 1). */
export function retryAfterSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}
