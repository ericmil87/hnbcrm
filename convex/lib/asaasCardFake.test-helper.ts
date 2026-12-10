/**
 * Asaas FALSO para os testes do cartão recorrente (PR 2). Reproduz o que o spike no sandbox mediu em
 * 07/12/2026 (payloads mascarados em `temp/asaas-cartao-recorrente/payloads/`, gitignored):
 *  - `POST /checkouts` devolve `id` (uuid) + `link` em `sandbox.asaas.com`; aceita sem `customer`;
 *  - `GET /checkouts/{id}` dá 404 (não existe consulta de checkout);
 *  - a assinatura de cartão tem `billingType: CREDIT_CARD`, `checkoutSession`, `creditCard` com final
 *    `****NNNN` e token (mascarado aqui); a 1ª cobrança nasce `PENDING` no `nextDueDate`;
 *  - o webhook pode mandar `PAYMENT_CREATED` ANTES de `SUBSCRIPTION_CREATED` (1 s).
 * Dados obviamente falsos (ids `cus_fake…`, `sub_fake…`, `pay_fake…`, nada de PII).
 */
import { vi } from "vitest";

export type FakeSub = {
  object: "subscription";
  id: string;
  dateCreated: string;
  customer: string;
  value: number;
  nextDueDate: string;
  cycle: "MONTHLY" | "YEARLY";
  description: string;
  billingType: string;
  deleted: boolean;
  status: string;
  externalReference: string | null;
  checkoutSession: string | null;
  creditCard: { creditCardNumber: string; creditCardBrand: string; creditCardToken: string } | null;
};
export type FakePayment = {
  object: "payment";
  id: string;
  dateCreated: string;
  customer: string;
  /** `null` = cobrança avulsa (upgrade justo). */
  subscription: string | null;
  checkoutSession: string | null;
  value: number;
  netValue: number;
  description: string;
  billingType: string;
  confirmedDate: string | null;
  status: string;
  dueDate: string;
  originalDueDate: string;
  paymentDate: string | null;
  invoiceUrl: string;
  externalReference: string | null;
  deleted: boolean;
  creditCard: { creditCardNumber: string; creditCardBrand: string; creditCardToken: string } | null;
};
export type Call = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | undefined };

export class FakeAsaas {
  calls: Call[] = [];
  checkouts: Array<{ id: string; body: Record<string, unknown> }> = [];
  canceledCheckouts: string[] = [];
  subs = new Map<string, FakeSub>();
  payments = new Map<string, FakePayment>();
  /** Assinaturas que a API ainda não mostra (o evento chegou antes): GET dá 404. */
  hidden = new Set<string>();
  webhooks: Array<{ id: string; url: string; events: string[] }> = [];
  /** Falha forçada por rota (`"POST /checkouts"` -> status). */
  fail = new Map<string, number>();
  /** `errors[].code` da falha forçada (mesma chave de `fail`); a `description` traz dado "sensível" falso para provar que não vaza. */
  failCodes = new Map<string, string[]>();
  /**
   * Falha condicional (ex.: só quando o corpo traz `customerData`). `descriptions` imita o texto real do
   * Asaas, com dado "sensível" falso, para provar que só o NOME do campo vai a log.
   */
  failIf: ((c: Call) => { status: number; codes?: string[]; descriptions?: string[] } | null) | null = null;
  /**
   * ViaCEP falso (T3): CEP de 8 dígitos -> corpo do provedor (forma real: `logradouro`, `bairro`, `localidade`,
   * `uf`, `ibge`) ou `{erro: "true"}`. CEP ausente do mapa = `{erro: "true"}`. `cepDown` = falha de rede.
   */
  cep = new Map<string, Record<string, unknown>>([
    ["01001000", { cep: "01001-000", logradouro: "Praça da Sé", complemento: "lado ímpar", bairro: "Sé", localidade: "São Paulo", uf: "SP", ibge: "3550308" }],
    ["13560970", { cep: "13560-970", logradouro: "", bairro: "", localidade: "São Carlos", uf: "SP", ibge: "3548906" }],
  ]);
  cepDown = false;
  cepCalls: string[] = [];
  /** Rotas que respondem 200 com corpo ilegível (o Asaas pode ter aplicado): resultado desconhecido. */
  badJson = new Set<string>();
  /** Rotas que dão falha de rede/tempo esgotado (`fetch` lança): resultado desconhecido. */
  networkFail = new Set<string>();
  /** Gancho antes da resposta (ex.: tirar a permissão no meio do fluxo). */
  onCall: ((c: Call) => Promise<void>) | null = null;
  private seq = 0;
  /** Host do link (o teste passa: o guard `asaasApiPort` só deixa o adaptador e os `.test.ts` citarem o host). */
  constructor(public checkoutLinkHost: string) {}

  install() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const u = new URL(url);
        if (u.hostname === "viacep.com.br") {
          const cep = u.pathname.split("/")[2] ?? "";
          this.cepCalls.push(cep);
          if (this.cepDown) throw new TypeError("fetch failed");
          return json(this.cep.get(cep) ?? { erro: "true" });
        }
        const path = decodeURIComponent(u.pathname.replace(/^\/v3/, ""));
        const method = String(init.method ?? "GET");
        const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
        const call = { method, path, query: u.searchParams, body };
        this.calls.push(call);
        await this.onCall?.(call);
        const key = `${method} ${path.replace(/\/[^/]+$/, "/:id")}`;
        if (this.networkFail.has(`${method} ${path}`) || this.networkFail.has(key)) throw new TypeError("fetch failed");
        if (this.badJson.has(`${method} ${path}`) || this.badJson.has(key)) return new Response("<html>ok</html>", { status: 200 });
        const cond = this.failIf?.(call);
        if (cond) {
          const descriptions = cond.descriptions ?? [];
          const codes = cond.codes ?? descriptions.map(() => "invalid_object");
          return json({ errors: codes.map((code, i) => ({ code, description: descriptions[i] ?? "detalhe-sensivel-falso@exemplo.invalid" })) }, cond.status);
        }
        const forced = this.fail.get(`${method} ${path}`) ?? this.fail.get(key);
        if (forced) {
          const codes = this.failCodes.get(`${method} ${path}`) ?? this.failCodes.get(key) ?? [];
          return json({ errors: codes.map((code) => ({ code, description: "detalhe-sensivel-falso@exemplo.invalid" })) }, forced);
        }
        return this.route(method, path, u.searchParams, body);
      })
    );
  }

  private route(method: string, path: string, q: URLSearchParams, body: Record<string, unknown> | undefined): Response {
    const parts = path.split("/").filter(Boolean);
    if (method === "POST" && path === "/checkouts") {
      const id = `3bd00821-a87f-4a05-8010-${String(++this.seq).padStart(12, "0")}`;
      this.checkouts.push({ id, body: body ?? {} });
      return json({
        id,
        link: `https://${this.checkoutLinkHost}/c/${id}`,
        status: "ACTIVE",
        minutesToExpire: body?.minutesToExpire ?? 60,
        externalReference: body?.externalReference ?? null,
        billingTypes: ["CREDIT_CARD"],
        chargeTypes: ["RECURRENT"],
        customer: null,
        customerData: null,
        isAddressRequired: true,
      });
    }
    if (parts[0] === "checkouts" && parts[2] === "cancel" && method === "POST") {
      // Repetir o cancel dá 400 invalid_action (E2E 08/12).
      if (this.canceledCheckouts.includes(parts[1])) return json({ errors: [{ code: "invalid_action", description: "O Checkout não está ativo para ser cancelado." }] }, 400);
      this.canceledCheckouts.push(parts[1]);
      return json({ id: parts[1], status: "CANCELED" });
    }
    if (parts[0] === "checkouts" && method === "GET") return new Response("", { status: 404 });
    if (parts[0] === "subscriptions" && parts.length === 1 && method === "GET") {
      let list = [...this.subs.values()].filter((s) => !this.hidden.has(s.id));
      const ref = q.get("externalReference");
      if (ref) list = list.filter((s) => s.externalReference === ref);
      const bt = q.get("billingType");
      if (bt) list = list.filter((s) => s.billingType === bt);
      const customer = q.get("customer");
      if (customer) list = list.filter((s) => s.customer === customer);
      return json({ object: "list", hasMore: false, totalCount: list.length, data: list });
    }
    if (parts[0] === "subscriptions" && parts[2] === "payments" && method === "GET") {
      // R1 (E2E 08/12): assinatura apagada = lista VAZIA (200, não 404); as cobranças seguem legíveis por id.
      const list = this.subs.get(parts[1])?.deleted ? [] : [...this.payments.values()].filter((p) => p.subscription === parts[1] && !p.deleted);
      return json({ object: "list", hasMore: false, data: list });
    }
    if (parts[0] === "subscriptions" && parts.length === 2) {
      const s = this.subs.get(parts[1]);
      if (method === "DELETE") {
        if (s) {
          s.deleted = true;
          s.status = "INACTIVE";
          for (const p of this.payments.values()) if (p.subscription === s.id && p.status === "PENDING") p.deleted = true;
        }
        return json({ deleted: true, id: parts[1] });
      }
      if (!s || this.hidden.has(s.id)) return json({ errors: [] }, 404);
      // Sandbox 09/12: o PUT grava value/cycle/description na assinatura; com `updatePendingPayments:true` o
      // Asaas copia o valor ATUAL e a descrição da assinatura para as cobranças PENDING (mesmo sem `value` no
      // corpo); com `false` não toca nelas.
      if (method === "PUT" && body) {
        if (typeof body.value === "number") s.value = body.value;
        if (body.cycle === "MONTHLY" || body.cycle === "YEARLY") s.cycle = body.cycle;
        if (typeof body.description === "string") s.description = body.description;
        if (body.updatePendingPayments === true) {
          for (const p of this.payments.values()) {
            if (p.subscription === s.id && p.status === "PENDING" && !p.deleted) {
              p.value = s.value;
              p.description = s.description;
            }
          }
        }
      }
      return json(s);
    }
    if (parts[0] === "payments" && parts.length === 2 && method === "GET") {
      const p = this.payments.get(parts[1]);
      return p ? json(p) : json({ errors: [] }, 404);
    }
    // Upgrade justo: cobrança avulsa. No cartão o token é obrigatório e confirma na hora (spike 08/12).
    if (method === "POST" && path === "/payments") {
      const card = body?.billingType === "CREDIT_CARD";
      if (card && typeof body?.creditCardToken !== "string") return json({ errors: [{ code: "invalid_creditCard" }] }, 400);
      const id = `pay_fake_adj${++this.seq}`;
      const p: FakePayment = {
        object: "payment",
        id,
        dateCreated: "2026-12-07",
        customer: String(body?.customer),
        subscription: null,
        checkoutSession: null,
        value: Number(body?.value),
        netValue: Number(body?.value),
        description: String(body?.description ?? ""),
        billingType: String(body?.billingType),
        confirmedDate: card ? String(body?.dueDate) : null,
        status: card ? "CONFIRMED" : "PENDING",
        dueDate: String(body?.dueDate),
        originalDueDate: String(body?.dueDate),
        paymentDate: card ? String(body?.dueDate) : null,
        invoiceUrl: `https://${this.checkoutLinkHost}/i/fake`,
        externalReference: (body?.externalReference as string | undefined) ?? null,
        deleted: false,
        creditCard: null,
      };
      this.payments.set(id, p);
      return json(p);
    }
    if (method === "GET" && path === "/payments") {
      const ref = q.get("externalReference");
      return json({ object: "list", hasMore: false, data: [...this.payments.values()].filter((p) => p.externalReference === ref) });
    }
    if (parts[0] === "payments" && parts.length === 2 && method === "DELETE") {
      const p = this.payments.get(parts[1]);
      if (!p) return json({ errors: [] }, 404);
      p.deleted = true;
      return json({ deleted: true, id: p.id });
    }
    // Cliente existente (P1: o endereço pré-preenche o checkout). Dados obviamente falsos.
    if (parts[0] === "customers" && parts.length === 2 && method === "GET") {
      return json({
        object: "customer", id: parts[1], name: "Acme Ltda", cpfCnpj: "11222333000181", email: "financeiro@acme.com.br",
        mobilePhone: "11900000000", address: "Rua Falsa", addressNumber: "100", postalCode: "01001000", province: "Centro",
        city: 15873, cityName: "São Paulo",
      });
    }
    // Fluxo da FATURA (hoje): cliente + assinatura UNDEFINED.
    if (method === "GET" && path === "/customers") return json({ data: [] });
    if (method === "POST" && path === "/customers") return json({ id: "cus_fake_invoice" });
    // Reativação no cartão salvo (B1): assinatura CREDIT_CARD com token no MESMO cliente, nada cobrado hoje.
    if (method === "POST" && path === "/subscriptions" && body?.billingType === "CREDIT_CARD") {
      if (typeof body.creditCardToken !== "string") return json({ errors: [{ code: "invalid_creditCard" }] }, 400);
      const s = this.addCardSubscription({ checkoutSession: null, value: Number(body.value), nextDueDate: String(body.nextDueDate), externalReference: String(body.externalReference), customer: String(body.customer), cycle: body.cycle as "MONTHLY" | "YEARLY" });
      this.addPayment(s);
      return json(s);
    }
    if (method === "POST" && path === "/subscriptions") {
      const s = this.addCardSubscription({ checkoutSession: null, value: Number(body?.value), nextDueDate: String(body?.nextDueDate), billingType: "UNDEFINED", externalReference: String(body?.externalReference), customer: "cus_fake_invoice" });
      s.creditCard = null;
      this.addPayment(s);
      return json(s);
    }
    if (parts[0] === "customers" && parts[2] === "notifications") return json({ data: [{ id: "not_fake_1" }] });
    if (parts[0] === "customers" || parts[0] === "notifications") return json({});
    if (path === "/webhooks" && method === "GET") return json({ data: this.webhooks });
    if (parts[0] === "webhooks" && parts.length === 2 && method === "PUT") {
      const w = this.webhooks.find((x) => x.id === parts[1]);
      if (w && Array.isArray(body?.events)) w.events = body!.events as string[];
      return json({});
    }
    return json({});
  }

  /** Assinatura como o checkout pago criaria (forma do `03x-subscription-api-cartao-d30.json`). */
  addCardSubscription(opts: {
    id?: string;
    checkoutSession: string | null;
    value: number;
    cycle?: "MONTHLY" | "YEARLY";
    nextDueDate: string;
    externalReference?: string | null;
    billingType?: string;
    hidden?: boolean;
    customer?: string;
  }): FakeSub {
    const id = opts.id ?? `sub_fake${++this.seq}`;
    const sub: FakeSub = {
      object: "subscription",
      id,
      dateCreated: "2026-12-07",
      customer: opts.customer ?? "cus_fake000001",
      value: opts.value,
      nextDueDate: opts.nextDueDate,
      cycle: opts.cycle ?? "MONTHLY",
      // O checkout do Asaas cria a assinatura SEM descrição (PROD 09/12); quem grava é o app (v0.84.1).
      description: "",
      billingType: opts.billingType ?? "CREDIT_CARD",
      deleted: false,
      status: "ACTIVE",
      externalReference: opts.externalReference ?? null,
      checkoutSession: opts.checkoutSession,
      creditCard: { creditCardNumber: "****2220", creditCardBrand: "VISA", creditCardToken: "<mascarado>" },
    };
    this.subs.set(id, sub);
    if (opts.hidden) this.hidden.add(id);
    return sub;
  }

  /** 1ª cobrança da assinatura (forma do `03x-evt-PAYMENT_CREATED.json`): PENDING no `dueDate`. */
  addPayment(sub: FakeSub, opts: { id?: string; status?: string; dueDate?: string } = {}): FakePayment {
    const id = opts.id ?? `pay_fake${++this.seq}`;
    const p: FakePayment = {
      object: "payment",
      id,
      dateCreated: "2026-12-07",
      customer: sub.customer,
      subscription: sub.id,
      checkoutSession: sub.checkoutSession,
      value: sub.value,
      netValue: Math.round(sub.value * 0.977 * 100) / 100,
      description: sub.description,
      billingType: "CREDIT_CARD",
      confirmedDate: null,
      status: opts.status ?? "PENDING",
      dueDate: opts.dueDate ?? sub.nextDueDate,
      originalDueDate: opts.dueDate ?? sub.nextDueDate,
      paymentDate: null,
      invoiceUrl: `https://${this.checkoutLinkHost}/i/fake`,
      externalReference: sub.externalReference,
      deleted: false,
      creditCard: sub.creditCard,
    };
    this.payments.set(id, p);
    return p;
  }

  posted(method: string, prefix: string): Call[] {
    return this.calls.filter((c) => c.method === method && c.path.startsWith(prefix));
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Corpo do webhook como o Asaas manda (envelope do spike). */
export function webhookBody(event: string, entity: { payment?: object; subscription?: object; checkout?: object }, id: string) {
  return { id, event, dateCreated: "2026-12-07 16:57:31", account: { id: "acc-fake", ownerId: null }, ...entity };
}
