/**
 * Cartão recorrente (PR 2): regras PURAS do vínculo checkout hospedado do Asaas -> assinatura.
 *
 * Achados do spike no sandbox (07/12/2026) que moldam este arquivo:
 *  - o checkout é criado SEM `customer` (o Asaas exige telefone + endereço completos do cliente
 *    pré-existente); quem paga preenche tudo na página e o Asaas cria o cliente dele;
 *  - `GET /checkouts/{id}` não existe (404): o elo é o `checkoutSession` da assinatura RELIDA na API
 *    (ou o `externalReference` com o nosso nonce, se o Asaas o copiar para a assinatura);
 *  - o webhook não garante ordem (`PAYMENT_CREATED` pode chegar antes de `SUBSCRIPTION_CREATED`).
 *
 * Uma estratégia só (D14): `pendingCheckout` gravado ANTES de devolver o link + `matchSubscription`
 * sobre a assinatura relida. Sem relógio aqui: quem chama passa `now`.
 */
import type { PlanKey } from "./plans";
import { brazilDay } from "./checkoutPricing";

/** Carência do teste depois do vínculo do cartão (D2): o Asaas tenta o cartão no dia D e mais 1–2 dias. */
export const CARD_GRACE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Validade do checkout no Asaas (10 a 1440 min). */
export const CHECKOUT_MINUTES_TO_EXPIRE = 60;
/**
 * Conciliação (D13): tentativas contadas a partir da criação do checkout. A varredura diária do cron
 * cobre o resto. Depois de `expiresAt + CHECKOUT_ABANDON_AFTER_MS` sem assinatura, o pendente é limpo.
 */
export const RECONCILE_DELAYS_MS = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 24 * 60 * 60_000] as const;
export const CHECKOUT_ABANDON_AFTER_MS = 60 * 60_000;
/** Prefixo do erro de evento de assinatura de checkout sem dono (`internalBillingReport.cardOrphans`). */
export const CHECKOUT_ORPHAN = "checkout_orphan";
/** Retorno `?checkout=ok`: no máximo uma conciliação a cada 15 s por org. */
export const CONFIRM_THROTTLE_MS = 15_000;

export type CheckoutCycleKey = "monthly" | "yearly";

export type PendingCheckout = {
  checkoutId: string;
  kind: "new";
  plan: PlanKey;
  cycle: CheckoutCycleKey;
  groupsAddon: boolean;
  monthlyCents: number;
  valueCents: number;
  nextDueDate: string;
  nonce: string;
  createdAt: number;
  expiresAt: number;
  lastConfirmAt?: number;
};

/** Assinatura relida na API (só o que o vínculo confere). */
export type SubscriptionCandidate = {
  id: string;
  customer?: string | null;
  value?: number;
  cycle?: string;
  billingType?: string;
  checkoutSession?: string | null;
  externalReference?: string | null;
  status?: string;
  deleted?: boolean;
  /** "AAAA-MM-DD" (o Asaas só dá o dia). */
  dateCreated?: string;
};

export type MatchFailure =
  | "no_link_key"
  | "checkout_session"
  | "external_reference"
  | "billing_type"
  | "cycle"
  | "value"
  | "inactive"
  | "too_old"
  | "owned_elsewhere";

export type MatchResult = { ok: true } | { ok: false; reason: MatchFailure };

// ── externalReference do checkout: "<orgId>:<nonce>" ────────────────────────

const REF_RE = /^([a-z0-9]{10,64}):([a-f0-9]{16,64})$/;

export function checkoutExternalReference(organizationId: string, nonce: string): string {
  return `${organizationId}:${nonce}`;
}

/** `null` se não é o formato do nosso checkout (ex.: o `externalReference` = id da org da fatura). */
export function parseCheckoutExternalReference(ref: string | null | undefined): { organizationId: string; nonce: string } | null {
  const m = REF_RE.exec(ref ?? "");
  return m ? { organizationId: m[1], nonce: m[2] } : null;
}

/** Nonce aleatório (hex) do checkout: entra no `externalReference` e serve de token anti-zumbi. */
export function newCheckoutNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ── Flag (D7) ───────────────────────────────────────────────────────────────

/**
 * `BILLING_CARD_CHECKOUT`: ausente/`off`/qualquer valor desconhecido = desligado (como hoje);
 * `on` = todas as orgs; `orgs:<id>,<id>` = só essas.
 */
export function parseCardCheckoutFlag(raw: string | undefined, organizationId: string): boolean {
  const value = (raw ?? "").trim();
  if (value.toLowerCase() === "on") return true;
  if (!value.toLowerCase().startsWith("orgs:")) return false;
  return value
    .slice(5)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(organizationId);
}

// ── Vínculo ─────────────────────────────────────────────────────────────────

const ASAAS_CYCLE: Record<CheckoutCycleKey, string> = { monthly: "MONTHLY", yearly: "YEARLY" };
const CREATED_SLACK_MS = 5 * 60_000;

/**
 * A assinatura aponta para ESTE checkout? Só pelo `checkoutSession` relido: o E2E no sandbox (08/12) mostrou
 * que o Asaas NÃO copia o `externalReference` do checkout para a assinatura nem para a cobrança (vem `null`).
 */
export function pointsToCheckout(pending: Pick<PendingCheckout, "checkoutId">, c: SubscriptionCandidate): boolean {
  return !!c.checkoutSession && c.checkoutSession === pending.checkoutId;
}

/**
 * Decide se a assinatura RELIDA na API é a do checkout pendente. Exige: `checkoutSession` igual (o único
 * elo: o Asaas não copia o `externalReference`), cartão, ciclo e valor em centavos iguais ao gravado,
 * assinatura viva, criada a partir do dia de `createdAt − 5 min` e sem dono em outra org (`ownerOrgId`).
 * Um `externalReference` presente e de OUTRA org/checkout (assinatura criada por API) ainda recusa.
 */
export function matchSubscription(
  pending: PendingCheckout,
  c: SubscriptionCandidate,
  opts: { organizationId: string; ownerOrgId: string | null }
): MatchResult {
  if (c.checkoutSession && c.checkoutSession !== pending.checkoutId) return { ok: false, reason: "checkout_session" };
  const ownRef = checkoutExternalReference(opts.organizationId, pending.nonce);
  // `externalReference` presente e diferente do nosso: só aceita o id puro da org (formato da fatura).
  if (c.externalReference && c.externalReference !== ownRef && c.externalReference !== opts.organizationId) {
    return { ok: false, reason: "external_reference" };
  }
  if (!pointsToCheckout(pending, c)) return { ok: false, reason: "no_link_key" };
  if (c.billingType !== "CREDIT_CARD") return { ok: false, reason: "billing_type" };
  if (c.cycle !== ASAAS_CYCLE[pending.cycle]) return { ok: false, reason: "cycle" };
  if (typeof c.value !== "number" || Math.round(c.value * 100) !== pending.valueCents) return { ok: false, reason: "value" };
  if (c.deleted === true || (c.status !== undefined && c.status !== "ACTIVE")) return { ok: false, reason: "inactive" };
  // §3.3: criada no máximo 5 min antes do checkout. O Asaas só dá o DIA (fuso de Brasília): compara dias.
  if (c.dateCreated && /^\d{4}-\d{2}-\d{2}/.test(c.dateCreated) && c.dateCreated.slice(0, 10) < brazilDay(pending.createdAt - CREATED_SLACK_MS)) {
    return { ok: false, reason: "too_old" };
  }
  if (opts.ownerOrgId !== null && opts.ownerOrgId !== opts.organizationId) return { ok: false, reason: "owned_elsewhere" };
  return { ok: true };
}

/** Carência gravada no vínculo: só se o teste ainda vale (`trialEndsAt` + 3 dias). */
export function cardGraceFor(billing: { status?: string; trialEndsAt?: number } | null | undefined, now: number): number | undefined {
  if (!billing || billing.status !== "trial" || billing.trialEndsAt === undefined || billing.trialEndsAt <= now) return undefined;
  return billing.trialEndsAt + CARD_GRACE_DAYS * DAY_MS;
}

/** Próxima tentativa da cadeia de conciliação (ms a partir de agora), ou null quando acabou. */
export function nextReconcileDelay(createdAt: number, step: number, now: number): number | null {
  const at = RECONCILE_DELAYS_MS[step];
  if (at === undefined) return null;
  return Math.max(0, createdAt + at - now);
}

/** Checkout vencido há tempo bastante para ninguém mais pagá-lo (limpa o pendente). */
export function checkoutAbandoned(pending: Pick<PendingCheckout, "expiresAt">, now: number): boolean {
  return now > pending.expiresAt + CHECKOUT_ABANDON_AFTER_MS;
}

/** "****2220" -> "2220"; qualquer outra coisa -> undefined (nunca guarda mais que o final). */
export function last4Of(masked: string | null | undefined): string | undefined {
  const m = /(\d{4})$/.exec(masked ?? "");
  return m ? m[1] : undefined;
}
