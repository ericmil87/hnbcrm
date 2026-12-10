/**
 * ÚNICO arquivo que fala com o Asaas (a chave do Asaas não tem escopo: dá acesso total
 * à conta, então nada mais pode conhecê-la). Guard: `asaasApiPort.test.ts` falha se outro
 * arquivo citar o host do Asaas, ler `ASAAS_API_KEY`/`ASAAS_ENV` ou montar o header `access_token`.
 *
 * Envs do Convex (por deployment; DEV sempre sandbox):
 *  - `ASAAS_API_KEY`: sem ela a integração está DESLIGADA (tudo manual, nada quebra);
 *  - `ASAAS_ENV`: "production" | "sandbox" (padrão sandbox);
 *  - `ASAAS_WEBHOOK_TOKEN`: segredo do webhook (o Asaas o devolve no header `asaas-access-token`).
 *
 * Nunca loga chave, CPF/CNPJ, e-mail nem corpo de resposta: os erros carregam só o status HTTP
 * e o primeiro segmento do caminho. Timeout de 15 s por chamada.
 */

const USER_AGENT = "HNBCRM-Billing/1.0";
const TIMEOUT_MS = 15_000;
const BASE_URL = { production: "https://api.asaas.com/v3", sandbox: "https://api-sandbox.asaas.com/v3" } as const;

export type AsaasEnv = keyof typeof BASE_URL;
export type AsaasConfig = { apiKey: string; env: AsaasEnv; baseUrl: string };

export function asaasConfig(): AsaasConfig | null {
  const apiKey = process.env.ASAAS_API_KEY?.trim();
  if (!apiKey) return null;
  const env: AsaasEnv = process.env.ASAAS_ENV?.trim().toLowerCase() === "production" ? "production" : "sandbox";
  return { apiKey, env, baseUrl: BASE_URL[env] };
}

/** Integração ligada? (única forma de os outros arquivos saberem sem tocar na chave). */
export function isAsaasEnabled(): boolean {
  return asaasConfig() !== null;
}

/** Segredo do webhook (`ASAAS_WEBHOOK_TOKEN`); `null` se ausente. */
export function asaasWebhookToken(): string | null {
  return process.env.ASAAS_WEBHOOK_TOKEN?.trim() || null;
}

export class AsaasError extends Error {
  readonly status: number;
  /** `errors[].code` da resposta 4xx (só o código, nunca `description` nem corpo; saneado, até 5). */
  readonly codes: readonly string[];
  /**
   * Campos recusados no 4xx, extraídos da `description` SÓ por uma lista fixa de nomes
   * (`ASAAS_ERROR_FIELDS`): o texto da `description` nunca sai daqui (E2E 09/12: o código
   * `invalid_object` é genérico e o campo só aparece no texto).
   */
  readonly fields: readonly AsaasErrorField[];
  constructor(message: string, status: number, codes: readonly string[] = [], fields: readonly AsaasErrorField[] = []) {
    super(message);
    this.name = "AsaasError";
    this.status = status;
    this.codes = codes;
    this.fields = fields;
  }
}

/** Nomes de campo que podem ir a log (D-F do plano de 09/12). Nada fora desta lista sai da `description`. */
export const ASAAS_ERROR_FIELDS = [
  "phone", "address", "addressNumber", "postalCode", "province", "city", "cpfCnpj", "email", "name", "value", "nextDueDate", "items",
] as const;
export type AsaasErrorField = (typeof ASAAS_ERROR_FIELDS)[number];

/** Grafias em português que apontam um campo da lista (a `description` do Asaas mistura as duas). */
const FIELD_ALIASES: ReadonlyArray<[RegExp, AsaasErrorField]> = [
  [/(^|[^A-Za-z0-9])(CPF|CNPJ)([^A-Za-z0-9]|$)/i, "cpfCnpj"],
  [/(^|[^A-Za-z0-9])e-mail([^A-Za-z0-9]|$)/i, "email"],
];

/**
 * Só os NOMES de campo (lista fixa) citados nas `errors[].description` de um 4xx. Devolve nomes da lista,
 * nunca trecho do texto: valor, documento ou e-mail que o Asaas ecoe na descrição não sai daqui.
 */
export function asaasErrorFields(body: unknown): AsaasErrorField[] {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  const out = new Set<AsaasErrorField>();
  for (const e of errors.slice(0, 20)) {
    const d = (e as { description?: unknown } | null)?.description;
    if (typeof d !== "string") continue;
    const text = d.slice(0, 500);
    for (const f of ASAAS_ERROR_FIELDS) {
      if (new RegExp(`(^|[^A-Za-z0-9])${f}([^A-Za-z0-9]|$)`).test(text)) out.add(f);
    }
    for (const [re, f] of FIELD_ALIASES) if (re.test(text)) out.add(f);
  }
  return ASAAS_ERROR_FIELDS.filter((f) => out.has(f));
}

/** Só os `errors[].code` de um corpo de erro do Asaas: forma de identificador, sem dado do cliente. */
export function asaasErrorCodes(body: unknown): string[] {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  const out: string[] = [];
  for (const e of errors) {
    const code = (e as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(code) && !out.includes(code)) out.push(code);
    if (out.length >= 5) break;
  }
  return out;
}

async function call<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  opts: { body?: unknown; query?: Record<string, string | number> } = {}
): Promise<T> {
  const cfg = asaasConfig();
  if (!cfg) throw new AsaasError("Integração com o Asaas desligada (ASAAS_API_KEY ausente)", 0);
  const qs = opts.query
    ? `?${Object.entries(opts.query)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&")}`
    : "";
  const label = `${method} /${path.split("/").filter(Boolean)[0] ?? ""}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}${path}${qs}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        access_token: cfg.apiKey,
        "User-Agent": USER_AGENT,
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: controller.signal,
    });
  } catch {
    throw new AsaasError(`Asaas ${label}: falha de rede ou tempo esgotado`, 0);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let codes: string[] = [];
    let fields: AsaasErrorField[] = [];
    if (res.status >= 400 && res.status < 500) {
      try {
        const body = await res.json();
        codes = asaasErrorCodes(body);
        fields = asaasErrorFields(body);
      } catch {
        codes = [];
      }
    }
    throw new AsaasError(`Asaas ${label}: HTTP ${res.status}`, res.status, codes, fields);
  }
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw new AsaasError(`Asaas ${label}: resposta inválida`, res.status);
  }
}

type List<T> = { data?: T[]; hasMore?: boolean };

// ── Tipos mínimos (só o que o app lê) ───────────────────────────────────────

export type AsaasPayment = {
  id: string;
  customer?: string;
  subscription?: string | null;
  externalReference?: string | null;
  status?: string;
  value?: number;
  netValue?: number;
  billingType?: string;
  dueDate?: string;
  paymentDate?: string | null;
  confirmedDate?: string | null;
  dateCreated?: string;
  description?: string | null;
  invoiceUrl?: string | null;
  invoiceNumber?: string | null;
  transactionReceiptUrl?: string | null;
  deleted?: boolean;
  /** Cartão recorrente: id do checkout hospedado que gerou a cobrança (null quando criada por API). */
  checkoutSession?: string | null;
  creditCard?: { creditCardNumber?: string | null; creditCardBrand?: string | null } | null;
};

export type AsaasSubscription = {
  id: string;
  customer?: string;
  externalReference?: string | null;
  status?: string;
  value?: number;
  cycle?: string;
  nextDueDate?: string;
  deleted?: boolean;
  billingType?: string;
  dateCreated?: string;
  /** Texto que o Asaas mostra na assinatura e copia para as cobranças (v0.84.1: o checkout cria vazia). */
  description?: string | null;
  /** Cartão recorrente: id do checkout hospedado que criou a assinatura (o elo do vínculo). */
  checkoutSession?: string | null;
  /** Só final e bandeira são lidos (o token do cartão nunca sai deste arquivo). */
  creditCard?: { creditCardNumber?: string | null; creditCardBrand?: string | null } | null;
};

export type AsaasWebhookConfig = {
  id?: string;
  name?: string;
  url?: string;
  enabled?: boolean;
  /** Fila parada pelo Asaas depois de falhas seguidas (o Asaas para de mandar eventos até reativar). */
  interrupted?: boolean;
  events?: string[];
};

/**
 * Leitura ÚNICA do "webhook interrompido" (sentinela, `lib/platformSentinel.evaluateAsaasWebhook`). Se o
 * nome do campo na API for outro, a troca é só aqui.
 */
export function isWebhookInterrupted(w: AsaasWebhookConfig): boolean {
  return w.interrupted === true;
}

/** URL do webhook deste deployment (ops de configuração e sentinela usam a mesma). */
export function asaasWebhookUrl(siteUrl: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/webhooks/asaas`;
}

// ── Clientes ─────────────────────────────────────────────────────────────────

/** Cria ou atualiza o cliente da org (`externalReference` = id da org). */
export async function upsertCustomer(input: {
  name: string;
  cpfCnpj: string;
  email: string;
  externalReference: string;
}): Promise<{ id: string }> {
  const found = await call<List<{ id: string }>>("GET", "/customers", {
    query: { externalReference: input.externalReference, limit: 1 },
  });
  const existing = found.data?.[0];
  const body = { name: input.name, cpfCnpj: input.cpfCnpj, email: input.email, externalReference: input.externalReference };
  if (existing) {
    await call("PUT", `/customers/${existing.id}`, { body });
    return { id: existing.id };
  }
  const created = await call<{ id: string }>("POST", "/customers", { body });
  return { id: created.id };
}

/**
 * Notificações do Asaas ao cliente. Padrão: liga só o e-mail (SMS e ligação custam e
 * duplicam). Com `quiet` (org em silêncio) desliga TODAS no cliente (`notificationDisabled`).
 */
export async function configureCustomerNotifications(customerId: string, opts: { quiet: boolean }): Promise<void> {
  if (opts.quiet) {
    await call("PUT", `/customers/${customerId}`, { body: { notificationDisabled: true } });
    return;
  }
  await call("PUT", `/customers/${customerId}`, { body: { notificationDisabled: false } });
  const list = await call<List<{ id: string }>>("GET", `/customers/${customerId}/notifications`, { query: { limit: 20 } });
  for (const n of list.data ?? []) {
    await call("PUT", `/notifications/${n.id}`, {
      body: {
        enabled: true,
        emailEnabledForCustomer: true,
        smsEnabledForCustomer: false,
        phoneCallEnabledForCustomer: false,
        whatsappEnabledForCustomer: false,
      },
    });
  }
}

// ── Assinaturas e cobranças ──────────────────────────────────────────────────

/** Assinatura com `billingType: UNDEFINED`: o cliente escolhe Pix/boleto/cartão na fatura hospedada. */
export async function createSubscription(input: {
  customer: string;
  value: number;
  cycle: "MONTHLY" | "YEARLY";
  nextDueDate: string; // AAAA-MM-DD
  description: string;
  externalReference: string;
}): Promise<AsaasSubscription> {
  return await call<AsaasSubscription>("POST", "/subscriptions", {
    body: { ...input, billingType: "UNDEFINED" },
  });
}

/**
 * Reprecifica a assinatura para as PRÓXIMAS cobranças (`updatePendingPayments: false` não mexe
 * na cobrança já emitida).
 */
export async function updateSubscriptionValue(id: string, value: number): Promise<void> {
  await call("PUT", `/subscriptions/${encodeURIComponent(id)}`, { body: { value, updatePendingPayments: false } });
}

/**
 * Troca valor e/ou ciclo da assinatura para as PRÓXIMAS cobranças (downgrade agendado e o seu
 * desfazer). `updatePendingPayments: true` só reprecifica cobranças ainda não pagas (a do próximo
 * ciclo); quem chama garante que não há fatura aberta do ciclo atual.
 */
export async function updateSubscription(
  id: string,
  input: {
    value?: number;
    cycle?: "MONTHLY" | "YEARLY";
    nextDueDate?: string;
    /** Descrição do plano (`subscriptionDescription`) no MESMO PUT de valor/ciclo (v0.84.1). */
    description?: string;
    updatePendingPayments: boolean;
  }
): Promise<void> {
  await call("PUT", `/subscriptions/${encodeURIComponent(id)}`, { body: input });
}

/**
 * Só a descrição da assinatura (v0.84.1), SEMPRE com `updatePendingPayments: false`. Medido no sandbox
 * (09/12): o PUT com `updatePendingPayments: true` REAPLICA o valor ATUAL da assinatura nas cobranças PENDING,
 * mesmo sem `value` no corpo (assinatura subida 497 -> 547 com `false` deixou a PENDING em 497; o PUT só de
 * descrição com `true` mudou a PENDING para 547), em cartão e em fatura (UNDEFINED). Isso desfaria o
 * `internalRepriceExpiredLock` (cobrança emitida fica no valor antigo de propósito) e reprecificaria cobrança em
 * aberto. Consequência aceita: a cobrança já gerada fica sem a descrição; as próximas saem com ela. Corpo só
 * isso: nunca `value` nem `nextDueDate` (regra: nunca PUT `nextDueDate` em assinatura de cartão).
 */
export async function setSubscriptionDescription(id: string, description: string): Promise<void> {
  await call("PUT", `/subscriptions/${encodeURIComponent(id)}`, { body: { description, updatePendingPayments: false } });
}

/** Estorno TOTAL da cobrança (reembolso automático dentro dos 7 dias). */
export async function refundPayment(id: string): Promise<AsaasPayment> {
  return await call<AsaasPayment>("POST", `/payments/${encodeURIComponent(id)}/refund`, { body: {} });
}

export async function getSubscription(id: string): Promise<AsaasSubscription> {
  return pickSubscription(await call<AsaasSubscription>("GET", `/subscriptions/${encodeURIComponent(id)}`));
}

/** Só os campos que o app lê (o token do cartão e o resto do corpo ficam aqui). */
function pickSubscription(s: AsaasSubscription): AsaasSubscription {
  return {
    id: s.id,
    customer: s.customer,
    externalReference: s.externalReference,
    status: s.status,
    value: s.value,
    cycle: s.cycle,
    nextDueDate: s.nextDueDate,
    deleted: s.deleted,
    billingType: s.billingType,
    dateCreated: s.dateCreated,
    description: s.description ?? null,
    checkoutSession: s.checkoutSession ?? null,
    creditCard: s.creditCard
      ? { creditCardNumber: s.creditCard.creditCardNumber ?? null, creditCardBrand: s.creditCard.creditCardBrand ?? null }
      : null,
  };
}

/**
 * Lista assinaturas (cartão recorrente: achar a criada por um checkout, que não tem consulta própria).
 * Filtros do Asaas: `externalReference`, `billingType`, `customer`; no máximo 100 por página.
 */
export async function listSubscriptions(filter: {
  externalReference?: string;
  billingType?: "CREDIT_CARD";
  customer?: string;
  limit?: number;
  /** `desc` (padrão do Asaas, confirmado no E2E): a mais nova primeiro. */
  order?: "asc" | "desc";
}): Promise<AsaasSubscription[]> {
  const query: Record<string, string | number> = { limit: Math.min(Math.max(Math.floor(filter.limit ?? 20), 1), 100) };
  if (filter.order) query.order = filter.order;
  if (filter.externalReference) query.externalReference = filter.externalReference;
  if (filter.billingType) query.billingType = filter.billingType;
  if (filter.customer) query.customer = filter.customer;
  const res = await call<List<AsaasSubscription>>("GET", "/subscriptions", { query });
  return (res.data ?? []).map(pickSubscription);
}

// ── Checkout hospedado recorrente (cartão) ──────────────────────────────────

/** Hosts aceitos para o link da página de pagamento (o link vem do Asaas; nunca é montado aqui nem fora). */
const CHECKOUT_HOSTS: Record<AsaasEnv, ReadonlySet<string>> = {
  production: new Set(["asaas.com", "www.asaas.com"]),
  sandbox: new Set(["sandbox.asaas.com"]),
};

/** O link devolvido é `https://` de um host do Asaas do ambiente certo? (guard contra link trocado). */
export function isAsaasCheckoutUrl(link: unknown, env: AsaasEnv): link is string {
  if (typeof link !== "string" || link.length > 500) return false;
  try {
    const u = new URL(link);
    return u.protocol === "https:" && u.username === "" && u.password === "" && CHECKOUT_HOSTS[env].has(u.hostname);
  } catch {
    return false;
  }
}

/** Linha da página de pagamento (`items[]`). Limites medidos na sonda de 09/12: nome ≤ 30, descrição ≤ 150. */
export type AsaasCheckoutItem = { name: string; description: string; quantity: number; value: number };
export const CHECKOUT_ITEM_NAME_MAX = 30;
export const CHECKOUT_ITEM_DESCRIPTION_MAX = 150;

/**
 * `POST /checkouts` recorrente só com cartão. Quem paga é identificado de UM jeito (sonda de 09/12):
 *  - `customerData` (rota A): bloco COMPLETO (nome, CPF/CNPJ, e-mail, celular, rua, número, CEP, bairro;
 *    cidade opcional), ver `completeCheckoutCustomerData`;
 *  - `customer` (rota B): cliente que a org já tem no Asaas (a página vem com os dados dele);
 *  - nenhum: a página pede tudo (decisão do spike de 07/12).
 * Nunca os dois juntos (recusa antes da chamada). Itens validados pelos limites medidos. `nextDueDate` = 1ª
 * cobrança. Devolve o `link` que o Asaas mandou (validado pelo host); o link não é gravado nem logado.
 */
export async function createRecurringCheckout(input: {
  cycle: "MONTHLY" | "YEARLY";
  nextDueDate: string; // AAAA-MM-DD
  /** Soma = valor de cada cobrança da assinatura (o Asaas soma os itens; sonda S7). */
  items: readonly AsaasCheckoutItem[];
  externalReference: string;
  successUrl: string;
  cancelUrl: string;
  expiredUrl: string;
  minutesToExpire: number;
  customerData?: AsaasCustomerData;
  customer?: string;
}): Promise<{ id: string; link: string }> {
  if (input.customerData && input.customer) throw new Error("checkout com customer e customerData juntos");
  if (
    input.items.length === 0 ||
    input.items.some(
      (i) => !i.name || i.name.length > CHECKOUT_ITEM_NAME_MAX || i.description.length > CHECKOUT_ITEM_DESCRIPTION_MAX || !(i.value > 0) || !(i.quantity > 0)
    )
  ) {
    throw new Error("itens do checkout fora dos limites");
  }
  const cfg = asaasConfig();
  const res = await call<{ id?: unknown; link?: unknown }>("POST", "/checkouts", {
    body: {
      billingTypes: ["CREDIT_CARD"],
      chargeTypes: ["RECURRENT"],
      minutesToExpire: input.minutesToExpire,
      externalReference: input.externalReference,
      callback: { successUrl: input.successUrl, cancelUrl: input.cancelUrl, expiredUrl: input.expiredUrl },
      items: input.items.map((i) => ({ name: i.name, description: i.description, quantity: i.quantity, value: i.value })),
      subscription: { cycle: input.cycle, nextDueDate: input.nextDueDate },
      ...(input.customerData && Object.keys(input.customerData).length > 0 ? { customerData: input.customerData } : {}),
      ...(input.customer ? { customer: input.customer } : {}),
    },
  });
  if (typeof res.id !== "string" || res.id.length === 0 || res.id.length > 100) throw new AsaasError("Asaas POST /checkouts: resposta sem id", 0);
  if (!cfg || !isAsaasCheckoutUrl(res.link, cfg.env)) throw new AsaasError("Asaas POST /checkouts: link inválido", 0);
  return { id: res.id, link: res.link };
}

/**
 * Cancela um checkout ainda aberto (`POST /checkouts/{id}/cancel`, 200 `CANCELED`). Repetir dá 400
 * `invalid_action` ("não está ativo"): tratado como já cancelado/expirado/pago (idempotente). Quem chama
 * trata o resto como melhor esforço.
 */
export async function cancelCheckout(id: string): Promise<void> {
  try {
    await call("POST", `/checkouts/${encodeURIComponent(id)}/cancel`, { body: {} });
  } catch (e) {
    if (e instanceof AsaasError && e.status === 400) return;
    throw e;
  }
}

export async function cancelSubscription(id: string): Promise<void> {
  await call("DELETE", `/subscriptions/${encodeURIComponent(id)}`);
}

export async function getPayment(id: string): Promise<AsaasPayment> {
  return await call<AsaasPayment>("GET", `/payments/${encodeURIComponent(id)}`);
}

/** Cobranças já geradas pela assinatura (a 1ª nasce na criação). */
export async function listSubscriptionPayments(subscriptionId: string): Promise<AsaasPayment[]> {
  const res = await call<List<AsaasPayment>>("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}/payments`, {
    query: { limit: 10 },
  });
  return res.data ?? [];
}

/**
 * Cobrança de assinatura no mínimo que a sentinela e a auditoria leem (sem link, token nem dado do pagador).
 * `value` (R$ da cobrança, valor de plano: não é PII) só a auditoria local × Asaas usa.
 */
export type AsaasPaymentStatusRow = {
  id: string;
  status?: string;
  value?: number;
  dueDate?: string;
  paymentDate?: string | null;
  confirmedDate?: string | null;
  deleted?: boolean;
};

/**
 * Uma página das cobranças da assinatura (sentinela de renovação e auditoria, só leitura). `offset` em múltiplos de
 * `limit`; `hasMore` diz se há próxima página. Ordem observada no sandbox em 10/12/2026: DECRESCENTE por
 * vencimento (a mais nova primeiro), então as 2 páginas de 20 que a sentinela lê (teto por assinatura)
 * cobrem as cobranças recentes. Não mandamos `order`: o parâmetro não está confirmado neste endpoint
 * (em `/subscriptions` está) e um 400 calaria a vigia.
 */
export async function listSubscriptionPaymentsPage(
  subscriptionId: string,
  opts: { offset: number; limit: number }
): Promise<{ payments: AsaasPaymentStatusRow[]; hasMore: boolean }> {
  const res = await call<List<AsaasPayment>>("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}/payments`, {
    query: { offset: opts.offset, limit: opts.limit },
  });
  return {
    payments: (res.data ?? []).map((p) => ({
      id: p.id,
      status: p.status,
      value: p.value,
      dueDate: p.dueDate,
      paymentDate: p.paymentDate ?? null,
      confirmedDate: p.confirmedDate ?? null,
      deleted: p.deleted,
    })),
    hasMore: res.hasMore === true,
  };
}

// ── Upgrade justo (cobrança avulsa do pró-rata) ─────────────────────────────

/** Só os campos de pagamento que o app lê (o token e o resto do corpo ficam aqui). */
function pickPayment(p: AsaasPayment): AsaasPayment {
  return {
    id: p.id,
    customer: p.customer,
    subscription: p.subscription ?? null,
    externalReference: p.externalReference ?? null,
    status: p.status,
    value: p.value,
    billingType: p.billingType,
    dueDate: p.dueDate,
    paymentDate: p.paymentDate ?? null,
    confirmedDate: p.confirmedDate ?? null,
    description: p.description ?? null,
    invoiceUrl: p.invoiceUrl ?? null,
    deleted: p.deleted,
  };
}

/**
 * Cobrança avulsa no cartão SALVO da assinatura (upgrade justo, U1). O token do cartão é lido aqui da
 * assinatura e nunca sai deste arquivo. Ele só vale para o MESMO `customer` (spike 08/12): a assinatura
 * relida precisa ser desse cliente, senão nada é cobrado (`AsaasError` status 0, "sem token"). Recusa do
 * cartão = HTTP 400 e o Asaas não grava a cobrança (quem chama não muda nada).
 */
export async function createCardPaymentWithToken(input: {
  subscriptionId: string;
  customer: string;
  value: number;
  dueDate: string; // AAAA-MM-DD
  description: string;
  externalReference: string;
}): Promise<AsaasPayment> {
  const raw = await call<{ customer?: string; creditCard?: { creditCardToken?: string | null } | null }>(
    "GET",
    `/subscriptions/${encodeURIComponent(input.subscriptionId)}`
  );
  const token = raw.creditCard?.creditCardToken;
  if (!token || raw.customer !== input.customer) throw new AsaasError("Asaas POST /payments: cartão salvo indisponível (sem token)", 0);
  const res = await call<AsaasPayment>("POST", "/payments", {
    body: {
      customer: input.customer,
      billingType: "CREDIT_CARD",
      value: input.value,
      dueDate: input.dueDate,
      description: input.description,
      externalReference: input.externalReference,
      creditCardToken: token,
    },
  });
  return pickPayment(res);
}

/**
 * Reativação no cartão (B1, E2E 09/12): assinatura NOVA no MESMO cliente com o cartão SALVO, 1ª cobrança no
 * fim do ciclo pago (nada é cobrado hoje). O token é lido aqui (nunca sai deste arquivo): primeiro da
 * assinatura anterior (`GET /subscriptions/{id}`, também apagada), senão de uma cobrança paga dela
 * (`GET /payments/{id}`). Só vale token do MESMO `customer` (spike 08/12); sem token = `AsaasError` status 0
 * "sem token" ANTES de qualquer POST (quem chama cai no checkout). Recusa = 4xx e nada é criado.
 */
export async function createCardSubscriptionWithToken(input: {
  customer: string;
  /** Onde procurar o token, em ordem: assinaturas e depois cobranças (ids do Asaas da org). */
  tokenFrom: { subscriptionIds: readonly string[]; paymentIds: readonly string[] };
  value: number;
  cycle: "MONTHLY" | "YEARLY";
  nextDueDate: string; // AAAA-MM-DD
  description: string;
  externalReference: string;
}): Promise<AsaasSubscription> {
  type WithCard = { customer?: string; creditCard?: { creditCardToken?: string | null } | null };
  let token: string | null = null;
  const sources = [
    ...input.tokenFrom.subscriptionIds.map((id) => `/subscriptions/${encodeURIComponent(id)}`),
    ...input.tokenFrom.paymentIds.map((id) => `/payments/${encodeURIComponent(id)}`),
  ];
  for (const path of sources) {
    try {
      const raw = await call<WithCard>("GET", path);
      const t = raw.creditCard?.creditCardToken;
      if (t && raw.customer === input.customer) {
        token = t;
        break;
      }
    } catch {
      // segue para a próxima fonte
    }
  }
  if (!token) throw new AsaasError("Asaas POST /subscriptions: cartão salvo indisponível (sem token)", 0);
  return await call<AsaasSubscription>("POST", "/subscriptions", {
    body: {
      customer: input.customer,
      billingType: "CREDIT_CARD",
      value: input.value,
      cycle: input.cycle,
      nextDueDate: input.nextDueDate,
      description: input.description,
      externalReference: input.externalReference,
      creditCardToken: token,
    },
  });
}

/** Cobrança avulsa por fatura (Pix, boleto ou cartão avulso na página do Asaas), upgrade justo U2. */
export async function createInvoicePayment(input: {
  customer: string;
  value: number;
  dueDate: string; // AAAA-MM-DD
  description: string;
  externalReference: string;
}): Promise<AsaasPayment> {
  return pickPayment(await call<AsaasPayment>("POST", "/payments", { body: { ...input, billingType: "UNDEFINED" } }));
}

/** Cobranças com o `externalReference` (conciliação da cobrança avulsa: a chamada pode ter caído depois de cobrar). */
export async function listPaymentsByExternalReference(externalReference: string): Promise<AsaasPayment[]> {
  const res = await call<List<AsaasPayment>>("GET", "/payments", { query: { externalReference, limit: 10 } });
  return (res.data ?? []).map(pickPayment);
}

/** Remove uma cobrança avulsa ainda não paga (fatura do ajuste que expirou). 404 = já não existe. */
export async function deletePayment(id: string): Promise<void> {
  try {
    await call("DELETE", `/payments/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof AsaasError && e.status === 404) return;
    throw e;
  }
}

/** Endereço e telefone do cliente no Asaas (checkout pré-preenchido, P1). Só os campos do `customerData`. */
export type AsaasCustomerData = {
  name?: string;
  cpfCnpj?: string;
  email?: string;
  phone?: string;
  address?: string;
  /** Inteiro na API do checkout (`CheckoutSessionCustomerDataDTO`). */
  addressNumber?: number;
  complement?: string;
  postalCode?: string;
  province?: string;
  /** Código da cidade (inteiro) na API do checkout, não o nome. */
  city?: number;
};

export async function getCustomer(id: string): Promise<AsaasCustomerData> {
  const c = await call<Record<string, unknown>>("GET", `/customers/${encodeURIComponent(id)}`);
  const str = (k: string): string | undefined => (typeof c[k] === "string" && (c[k] as string).trim() ? (c[k] as string).trim() : undefined);
  const out: AsaasCustomerData = {};
  for (const k of ["name", "cpfCnpj", "email", "address", "complement", "postalCode", "province"] as const) {
    const v = str(k);
    if (v) out[k] = v;
  }
  const phone = str("mobilePhone") ?? str("phone");
  if (phone) out.phone = phone;
  // O checkout quer inteiros: número do endereço ("S/N" fica de fora) e o CÓDIGO da cidade (`city`), não `cityName`.
  const int = (k: string): number | undefined => {
    const raw = c[k];
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,9}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  };
  const addressNumber = int("addressNumber");
  if (addressNumber !== undefined) out.addressNumber = addressNumber;
  const city = int("city");
  if (city !== undefined) out.city = city;
  return out;
}

// ── Webhook e conta ──────────────────────────────────────────────────────────

export const ASAAS_WEBHOOK_EVENTS = [
  "PAYMENT_CREATED",
  "PAYMENT_UPDATED",
  "PAYMENT_CONFIRMED",
  "PAYMENT_RECEIVED",
  "PAYMENT_OVERDUE",
  "PAYMENT_REFUNDED",
  "PAYMENT_DELETED",
  "SUBSCRIPTION_DELETED",
  "SUBSCRIPTION_INACTIVATED",
  // Cartão recorrente (PR 2, D15). O webhook já criado em PROD não recebe estes sozinho:
  // `opsBilling.internalAsaasUpdateWebhookEvents`.
  "CHECKOUT_PAID",
  "CHECKOUT_EXPIRED",
  "SUBSCRIPTION_CREATED",
  "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED",
  // NÃO incluir "PAYMENT_RECEIVED_IN_CASH": o Asaas recusa como evento de webhook (400 "evento inválido",
  // 09/12/2026); a baixa manual chega como PAYMENT_RECEIVED. O handler aceita o nome por segurança.
] as const;

/** Eventos que dizem "pago" (relidos na API antes de qualquer mudança): mesmo caminho do PAYMENT_RECEIVED. */
export function isPaymentReceivedEvent(event: string): boolean {
  return event === "PAYMENT_CONFIRMED" || event === "PAYMENT_RECEIVED" || event === "PAYMENT_RECEIVED_IN_CASH";
}

export async function listWebhooks(): Promise<AsaasWebhookConfig[]> {
  const res = await call<List<AsaasWebhookConfig>>("GET", "/webhooks", { query: { limit: 100 } });
  return res.data ?? [];
}

export async function createWebhook(input: { name: string; url: string; email: string; authToken: string }): Promise<{ id: string }> {
  return await call<{ id: string }>("POST", "/webhooks", {
    body: {
      name: input.name,
      url: input.url,
      email: input.email,
      enabled: true,
      interrupted: false,
      apiVersion: 3,
      authToken: input.authToken,
      sendType: "SEQUENTIALLY",
      events: [...ASAAS_WEBHOOK_EVENTS],
    },
  });
}

/** Troca a lista de eventos de um webhook existente (op de update; o resto da configuração fica). */
export async function updateWebhook(id: string, input: { events: readonly string[]; email?: string }): Promise<void> {
  await call("PUT", `/webhooks/${encodeURIComponent(id)}`, {
    body: { events: [...input.events], ...(input.email ? { email: input.email } : {}) },
  });
}

/** Nome da conta (para o ping de ops; quem chama mascara). */
export async function getAccountName(): Promise<string | null> {
  const res = await call<{ name?: string; companyName?: string; tradingName?: string }>("GET", "/myAccount/commercialInfo");
  return res.companyName ?? res.tradingName ?? res.name ?? null;
}
