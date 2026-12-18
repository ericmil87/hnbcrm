/**
 * Entrega dos webhooks de saída: regras PURAS (sem `ctx`, sem rede).
 *
 * - URL: só `https://` em endereço público (porta 443 ou 1024–65535) — no
 *   cadastro e na troca de URL (`validateWebhookUrl`) e de novo a cada envio,
 *   depois do DNS (`safeFetch`). Webhook antigo salvo com `http://` ou destino
 *   interno NÃO é entregue (falha definitiva, sem nova tentativa); editar só o
 *   nome continua possível. POST nunca segue redirecionamento.
 * - Assinatura: cabeçalhos `X-HNBCRM-*` com `v1=` HMAC-SHA256 de
 *   `${timestamp}.${corpo}` + o cabeçalho legado `X-Webhook-Signature:
 *   sha256=<hex>` (HMAC do corpo), mantido byte a byte para quem já integra.
 * - Fila: tentativas com backoff agendado (`WEBHOOK_RETRY_DELAYS_MS`) e
 *   desativação automática (`shouldAutoDisable`). O que NÃO se repete (3xx,
 *   prazo estourado, URL/IP recusado) e o 302/303 entregue: `classifyDeliveryFailure`.
 *
 * Contrato público documentado em `src/pages/DevelopersPage.tsx`,
 * `convex/llmsTxt.ts` e `docs/architecture/api.md`.
 */
import { checkUrl, SafeFetchErrorCode } from "./safeFetch";
import { OUTBOUND_URL_PORTS } from "./outboundUrl";

/**
 * Tempo limite de cada tentativa (DNS + conexão + resposta). 30 s: receptores
 * lentos (n8n, Make) que respondem 200 em 10–20 s não podem virar repetição.
 * Com `WEBHOOK_BATCH_SIZE` POSTs em paralelo, um lote leva no máximo ~30 s.
 */
export const WEBHOOK_TIMEOUT_MS = 30_000;
/**
 * Um ciclo do worker drena lotes em laço até este orçamento e então se reagenda.
 * Limite de uma action Convex: 10 min. Pior caso = orçamento + 1 lote (30 s,
 * pois os 10 POSTs do lote correm em paralelo e o tempo limite cobre todos os
 * saltos) + gravações ≈ 5 min, com folga.
 */
export const WEBHOOK_DRAIN_BUDGET_MS = 4 * 60_000;
/** Teto de bytes LIDOS da resposta do receptor (o resto é descartado). */
export const WEBHOOK_MAX_RESPONSE_BYTES = 16 * 1024;
/**
 * Espera antes de cada nova tentativa, depois de uma falha. 1ª tentativa
 * imediata + 5 novas = 6 tentativas em ~8h36 (30 s, 5 min, 30 min, 2 h, 6 h).
 */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [
  30_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  6 * 60 * 60_000,
];
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_MS.length + 1;
/** Entregas de um webhook enviadas em paralelo por execução do worker. */
export const WEBHOOK_BATCH_SIZE = 10;
/** Uma entrega "em voo" volta para a fila se o worker morrer sem registrar o resultado. */
export const WEBHOOK_LEASE_MS = 2 * 60_000;
/** Worker sem sinal de vida há mais que isso é considerado morto (sweep / enqueue reagendam). */
export const WEBHOOK_WORKER_STALE_MS = 10 * 60_000;
/** Retenção do histórico de entregas e dos corpos guardados para nova tentativa/reenvio. */
export const WEBHOOK_DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60_000;
/** Desativação automática: tantas falhas seguidas… */
export const WEBHOOK_AUTO_DISABLE_MIN_FAILURES = 10;
/** …e falhando sem nenhum sucesso há pelo menos isso. */
export const WEBHOOK_AUTO_DISABLE_MIN_FAILING_MS = 24 * 60 * 60_000;
/** Segredo anterior continua assinando (segunda assinatura `v1=`) por este período após a rotação. */
export const WEBHOOK_SECRET_GRACE_MS = 24 * 60 * 60_000;
/** Erro curto guardado no histórico (nunca o corpo da resposta). */
export const WEBHOOK_ERROR_MAX_CHARS = 160;
export const WEBHOOK_USER_AGENT = "HNBCRM-Webhooks/1.0";
/** Tamanho mínimo de segredo aceito do cliente (só o `createWebhook` legado). */
export const WEBHOOK_MIN_CLIENT_SECRET_CHARS = 32;

/** Delay da PRÓXIMA tentativa depois que `attemptsMade` tentativas falharam; `null` = desistir. */
export function nextRetryDelayMs(attemptsMade: number): number | null {
  if (attemptsMade < 1 || attemptsMade >= WEBHOOK_MAX_ATTEMPTS) return null;
  return WEBHOOK_RETRY_DELAYS_MS[attemptsMade - 1] ?? null;
}

// ---------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------

// Prefixo "URL do webhook:" como na regra da main (`assertOutboundUrl`); a mensagem nunca repete a URL.
const URL_MESSAGES: Partial<Record<SafeFetchErrorCode, string>> = {
  INVALID_URL: "URL do webhook: endereço inválido.",
  SCHEME: "URL do webhook: o endereço precisa começar com https://.",
  CREDENTIALS: "URL do webhook: não coloque usuário e senha no endereço.",
  PORT: "URL do webhook: Porta não permitida, use 443 ou uma porta acima de 1023.",
  HOST_BLOCKED: "URL do webhook: esse endereço não é público. O webhook precisa apontar para um servidor na internet.",
  IP_FORMAT: "URL do webhook: endereço numérico em formato não aceito.",
  IP_BLOCKED: "URL do webhook: esse endereço aponta para uma rede interna e não é aceito.",
};

export type WebhookUrlCheck = { ok: true; url: string } | { ok: false; message: string };

/**
 * Valida a URL no cadastro/edição (sem rede): só `https://` em endereço público,
 * porta 443 ou 1024–65535 (`OUTBOUND_URL_PORTS`, a mesma regra de `lib/outboundUrl.ts`).
 * A mensagem nunca repete a URL. `updateWebhook` só chama quando a URL muda.
 */
export function validateWebhookUrl(raw: string): WebhookUrlCheck {
  const trimmed = (raw ?? "").trim();
  const check = checkUrl(trimmed, OUTBOUND_URL_PORTS);
  if (!check.ok) return { ok: false, message: URL_MESSAGES[check.code] ?? "URL do webhook: endereço inválido." };
  return { ok: true, url: trimmed };
}

/** URL salva com `http://` (anterior à regra): não é entregue; a tela mostra o aviso. */
export function isInsecureWebhookUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim());
}

// ---------------------------------------------------------------------------
// Segredo
// ---------------------------------------------------------------------------

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `whsec_` + 32 bytes aleatórios em base64url (43 caracteres). Recebe os bytes (CSPRNG do chamador). */
export function formatWebhookSecret(randomBytes: Uint8Array): string {
  if (randomBytes.length < 32) throw new Error("segredo exige 32 bytes");
  return `whsec_${base64Url(randomBytes)}`;
}

export function generateWebhookSecret(): string {
  return formatWebhookSecret(crypto.getRandomValues(new Uint8Array(32)));
}

/** `evt_` + 24 hex aleatórios: id do evento, estável entre tentativas e reenvios. */
export function generateWebhookEventId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `evt_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// ---------------------------------------------------------------------------
// Corpo e assinatura
// ---------------------------------------------------------------------------

/** Corpo enviado: `{id, event, timestamp, data}` (`id` é aditivo; os outros 3 campos são os de sempre). */
export function buildWebhookBody(args: { eventId: string; event: string; timestamp: number; data: unknown }): string {
  return JSON.stringify({ id: args.eventId, event: args.event, timestamp: args.timestamp, data: args.data ?? null });
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Assinatura legada (`X-Webhook-Signature`), idêntica à de antes: `sha256=` + HMAC-SHA256(corpo). */
export async function legacySignature(body: string, secret: string): Promise<string> {
  return `sha256=${await hmacHex(secret, body)}`;
}

/** `v1=` + HMAC-SHA256 de `${timestamp}.${corpo}` (timestamp em segundos, o mesmo do cabeçalho). */
export async function v1Signature(body: string, secret: string, timestampSec: number): Promise<string> {
  return `v1=${await hmacHex(secret, `${timestampSec}.${body}`)}`;
}

export type WebhookHeaderArgs = {
  body: string;
  event: string;
  eventId: string;
  deliveryId: string;
  /** Segundos Unix da TENTATIVA (muda a cada tentativa; a janela de tolerância é sobre ele). */
  timestampSec: number;
  /** Segredo atual. */
  secret: string;
  /** Segredo anterior ainda no período de graça da rotação (assina em paralelo no `v1`). */
  previousSecret?: string | null;
};

/**
 * Cabeçalhos de uma tentativa. `X-HNBCRM-Signature` pode trazer duas
 * assinaturas separadas por vírgula (`v1=<novo>,v1=<anterior>`) durante as 24 h
 * seguintes a uma rotação; o receptor aceita se QUALQUER uma casar.
 */
export async function buildWebhookHeaders(args: WebhookHeaderArgs): Promise<Record<string, string>> {
  const sigs = [await v1Signature(args.body, args.secret, args.timestampSec)];
  if (args.previousSecret && args.previousSecret !== args.secret) {
    sigs.push(await v1Signature(args.body, args.previousSecret, args.timestampSec));
  }
  return {
    "Content-Type": "application/json",
    // Legado (inalterado): quem já integra continua verificando como antes.
    "X-Webhook-Event": args.event,
    "X-Webhook-Signature": await legacySignature(args.body, args.secret),
    // v1
    "X-HNBCRM-Event": args.event,
    "X-HNBCRM-Event-Id": args.eventId,
    "X-HNBCRM-Delivery-Id": args.deliveryId,
    "X-HNBCRM-Timestamp": String(args.timestampSec),
    "X-HNBCRM-Signature": sigs.join(","),
  };
}

// ---------------------------------------------------------------------------
// Resultado e desativação automática
// ---------------------------------------------------------------------------

const ERROR_TEXT: Partial<Record<SafeFetchErrorCode, string>> = {
  TOO_MANY_REDIRECTS: "Redirecionamento não é seguido: atualize a URL para o destino final.",
  TIMEOUT: "Sem resposta em 30 s.",
  DNS_FAILED: "Não encontrei o endereço (DNS).",
  IP_BLOCKED: "O endereço aponta para uma rede interna: entrega bloqueada.",
  HOST_BLOCKED: "O endereço não é público: entrega bloqueada.",
  NETWORK: "Falha de conexão.",
  SCHEME: "O endereço precisa começar com https://: entrega bloqueada.",
  PORT: "Porta não permitida.",
};

/** Erro curto para o histórico. Nunca leva corpo de resposta, URL ou segredo. */
export function describeDeliveryFailure(code: SafeFetchErrorCode, status?: number, reason?: string): string {
  if (reason === "post-redirect" || (code === "HTTP_STATUS" && status !== undefined && status >= 300 && status < 400)) {
    return `Redirecionamento ${status ?? "30x"}: atualize a URL para o destino final.`;
  }
  if (code === "HTTP_STATUS") return status ? `HTTP ${status}` : "Resposta inválida.";
  return (ERROR_TEXT[code] ?? "Falha na entrega.").slice(0, WEBHOOK_ERROR_MAX_CHARS);
}

/**
 * Recusas da regra de destino (URL ou IP não público): repetir não muda nada.
 * Também não se repete o que pode já ter chegado ao receptor: prazo estourado
 * (ele pode estar processando) e saltos demais (cada salto já recebeu o POST).
 */
const NO_RETRY_CODES = new Set<SafeFetchErrorCode>([
  "INVALID_URL",
  "SCHEME",
  "CREDENTIALS",
  "PORT",
  "HOST_BLOCKED",
  "IP_FORMAT",
  "IP_BLOCKED",
  "TIMEOUT",
  "TOO_MANY_REDIRECTS",
]);

/**
 * Veredito de uma tentativa que o `safeFetch` não deu como 2xx (regras da
 * entrega pelo `safeFetch`, 12/2026):
 * - 3xx não seguido (POST): 302/303 = "recebido, veja outro endereço" (ex.:
 *   Google Apps Script roda o `doPost` e responde 302) e CONTA COMO ENTREGUE;
 *   301 (e 307/308 sem destino) = não entregue. Nenhum 3xx é repetido, senão o
 *   receptor processaria o evento de novo a cada tentativa.
 * - `TIMEOUT`, saltos demais e recusas da regra de URL/IP: não entregue, sem nova tentativa.
 * - Demais (rede, DNS, 4xx/5xx): nova tentativa pelo backoff da fila (410 é tratado à parte).
 */
export function classifyDeliveryFailure(
  code: SafeFetchErrorCode,
  status?: number
): { delivered: boolean; retry: boolean } {
  if (code === "HTTP_STATUS" && status !== undefined && status >= 300 && status < 400) {
    return { delivered: status === 302 || status === 303, retry: false };
  }
  if (NO_RETRY_CODES.has(code)) return { delivered: false, retry: false };
  return { delivered: false, retry: true };
}

/** HTTP 410 (Gone): o receptor disse que o endereço acabou. Falha definitiva, sem novas tentativas. */
export function isPermanentFailure(httpStatus?: number): boolean {
  return httpStatus === 410;
}

export type WebhookRiskReason = "http" | "private_ip" | "internal_host" | "ip_format" | "invalid_url" | "no_secret";

/**
 * Motivos pelos quais um webhook JÁ cadastrado não é entregue ou está fraco (sem rede, sem
 * DNS): `http://` (não é entregue), IP literal privado/loopback/link-local, nome interno (`localhost`,
 * `.local`, `.internal`…) ou forma numérica não canônica (a entrega recusa sempre), URL inválida e segredo ausente.
 * Lista vazia = nada a avisar. Base da op `opsWebhookSecrets:internalListWebhooksAtRisk`.
 */
export function webhookRiskReasons(w: { url: string; secret?: string; secretEncrypted?: string }): WebhookRiskReason[] {
  const reasons: WebhookRiskReason[] = [];
  const trimmed = (w.url ?? "").trim();
  const insecure = isInsecureWebhookUrl(trimmed);
  if (insecure) reasons.push("http");
  // O resto do destino é julgado como se fosse https (o motivo `http` já foi dado acima).
  const check = checkUrl(insecure ? `https://${trimmed.slice("http://".length)}` : trimmed, OUTBOUND_URL_PORTS);
  if (!check.ok) {
    if (check.code === "IP_BLOCKED") reasons.push("private_ip");
    else if (check.code === "HOST_BLOCKED") reasons.push("internal_host");
    else if (check.code === "IP_FORMAT") reasons.push("ip_format");
    else reasons.push("invalid_url");
  }
  if (!w.secretEncrypted && !(typeof w.secret === "string" && w.secret.length > 0)) reasons.push("no_secret");
  return reasons;
}

/** `origin` da URL (sem caminho, que pode carregar segredo); vazio se inválida. */
export function urlOrigin(url: string): string {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return "";
  }
}

export function shouldAutoDisable(state: { consecutiveFailures: number; failingSince?: number }, now: number): boolean {
  return (
    state.consecutiveFailures >= WEBHOOK_AUTO_DISABLE_MIN_FAILURES &&
    typeof state.failingSince === "number" &&
    now - state.failingSince >= WEBHOOK_AUTO_DISABLE_MIN_FAILING_MS
  );
}

export function autoDisableReason(state: { consecutiveFailures: number; lastError?: string }): string {
  const last = state.lastError ? ` Último erro: ${state.lastError}` : "";
  return `${state.consecutiveFailures} falhas seguidas em mais de 24 h.${last}`.slice(0, 240);
}

/** Payload fictício do "Enviar teste" (evento `webhook.test`). */
export function webhookTestData(webhookName: string): Record<string, unknown> {
  return {
    test: true,
    webhookName,
    message: "Teste de entrega do HNBCRM. Nenhum dado real.",
  };
}

/** Id de entrega do teste (cabeçalho `X-HNBCRM-Delivery-Id`), conhecido antes de gravar a linha. */
export function testDeliveryId(eventId: string): string {
  return `test_${eventId.replace(/^evt_/, "")}`;
}
