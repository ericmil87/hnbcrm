/**
 * Teste de BUILD do adaptador único do Asaas. A chave do Asaas não tem escopo (acesso total à
 * conta), então SÓ `lib/asaasApi.ts` pode: citar o host do Asaas ou ler `ASAAS_API_KEY` /
 * `ASAAS_ENV` (o header `access_token` só existe lá porque só lá a chave é lida; `access_token`
 * também é nome de campo da Meta, por isso não é padrão deste guard). Os demais usam `isAsaasEnabled()` e as
 * funções do adaptador. `ASAAS_WEBHOOK_TOKEN` (segredo do webhook, não da API) só pode ser
 * lido pelo adaptador, pelo handler HTTP e por quem o repassa ao Asaas (ops).
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários removidos antes).
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { ASAAS_WEBHOOK_EVENTS, cancelCheckout, createRecurringCheckout, isAsaasCheckoutUrl, listSubscriptions } from "./lib/asaasApi";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const ADAPTER = "lib/asaasApi.ts";
const WEBHOOK_TOKEN_READERS = new Set([ADAPTER, "billingHttp.ts"]);

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Linhas com o host do Asaas ou a chave/ambiente. */
export function findAsaasKeyAccess(src: string): number[] {
  const lines: number[] = [];
  stripComments(src)
    .split("\n")
    .forEach((line, i) => {
      if (/asaas\.com|ASAAS_API_KEY|ASAAS_ENV/.test(line)) lines.push(i + 1);
    });
  return lines;
}

export function findWebhookTokenAccess(src: string): number[] {
  const lines: number[] = [];
  stripComments(src)
    .split("\n")
    .forEach((line, i) => {
      if (/ASAAS_WEBHOOK_TOKEN/.test(line)) lines.push(i + 1);
    });
  return lines;
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts")) acc.push(p);
  }
  return acc;
}

const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");

describe("heurística (auto-teste)", () => {
  test("pega host, chave e ambiente", () => {
    expect(findAsaasKeyAccess(`fetch("https://api.asaas.com/v3/x")`)).toEqual([1]);
    expect(findAsaasKeyAccess(`const k = process.env.ASAAS_API_KEY;`)).toEqual([1]);
    expect(findAsaasKeyAccess(`process.env.ASAAS_ENV`)).toEqual([1]);
  });
  test("ignora comentários e o header do webhook", () => {
    expect(findAsaasKeyAccess(`// api.asaas.com\n/* ASAAS_API_KEY */\nconst h = "asaas-access-token";`)).toEqual([]);
    expect(findWebhookTokenAccess(`// ASAAS_WEBHOOK_TOKEN`)).toEqual([]);
    expect(findWebhookTokenAccess(`process.env.ASAAS_WEBHOOK_TOKEN`)).toEqual([1]);
  });
});

describe("adaptador único do Asaas", () => {
  const files = walk(CONVEX_DIR);

  test("só lib/asaasApi.ts cita o host, a chave ou o ambiente", () => {
    const violations: string[] = [];
    for (const abs of files) {
      const r = rel(abs);
      if (r === ADAPTER) continue;
      for (const line of findAsaasKeyAccess(readFileSync(abs, "utf8"))) violations.push(`${r}:${line}`);
    }
    expect(violations, "Fale com o Asaas só por convex/lib/asaasApi.ts").toEqual([]);
  });

  test("ASAAS_WEBHOOK_TOKEN só no adaptador e no handler HTTP", () => {
    const violations: string[] = [];
    for (const abs of files) {
      const r = rel(abs);
      if (WEBHOOK_TOKEN_READERS.has(r)) continue;
      for (const line of findWebhookTokenAccess(readFileSync(abs, "utf8"))) violations.push(`${r}:${line}`);
    }
    expect(violations).toEqual([]);
  });

  test("controle positivo: o adaptador é detectado", () => {
    expect(findAsaasKeyAccess(readFileSync(path.join(CONVEX_DIR, ADAPTER), "utf8")).length).toBeGreaterThanOrEqual(3);
  });

  test("o adaptador nunca loga (sem console.*)", () => {
    expect(stripComments(readFileSync(path.join(CONVEX_DIR, ADAPTER), "utf8"))).not.toMatch(/console\./);
  });
});

// ── Cartão recorrente (PR 2): checkout hospedado ────────────────────────────

describe("checkout recorrente (adaptador)", () => {
  type Seen = { url: string; method: string; body: Record<string, unknown> | undefined };
  let seen: Seen[] = [];
  const stub = (reply: Record<string, unknown>, status = 200) => {
    seen = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        seen.push({ url, method: String(init.method), body: init.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify(reply), { status, headers: { "Content-Type": "application/json" } });
      })
    );
  };
  const ITEM = { name: "HNBCRM Profissional", description: "Plano Profissional do HNBCRM, cobrança mensal", quantity: 1, value: 497 };
  const input = {
    cycle: "MONTHLY" as const,
    nextDueDate: "2027-01-06",
    items: [ITEM],
    externalReference: "k57abcdefghijklmnopqrstuv0123456:a1b2c3d4e5f6a7b8c9d0e1f2",
    successUrl: "https://hnbcrm.com/app/configuracoes?secao=billing&checkout=ok",
    cancelUrl: "https://hnbcrm.com/app/configuracoes?secao=billing&checkout=cancelado",
    expiredUrl: "https://hnbcrm.com/app/configuracoes?secao=billing&checkout=expirado",
    minutesToExpire: 60,
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("corpo do spike: só cartão, RECURRENT, SEM customer, externalReference, item sem imagem, subscription", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    stub({ id: "3bd00821-a87f-4a05-8010-cae7fa62e32d", link: "https://sandbox.asaas.com/c/3bd00821" });
    const out = await createRecurringCheckout(input);
    expect(out).toEqual({ id: "3bd00821-a87f-4a05-8010-cae7fa62e32d", link: "https://sandbox.asaas.com/c/3bd00821" });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe("POST");
    expect(new URL(seen[0].url).pathname).toBe("/v3/checkouts");
    const body = seen[0].body!;
    expect(body.billingTypes).toEqual(["CREDIT_CARD"]);
    expect(body.chargeTypes).toEqual(["RECURRENT"]);
    expect(body).not.toHaveProperty("customer");
    expect(body).not.toHaveProperty("customerData");
    expect(body.externalReference).toBe(input.externalReference);
    expect(body.subscription).toEqual({ cycle: "MONTHLY", nextDueDate: "2027-01-06" });
    expect(body.minutesToExpire).toBe(60);
    expect((body.callback as Record<string, string>).successUrl).toBe(input.successUrl);
    const items = body.items as Array<Record<string, unknown>>;
    expect(items).toEqual([ITEM]);
    expect(items[0]).not.toHaveProperty("imageBase64");
  });

  test("T4/T5: customer (rota B) vai sozinho; customer + customerData juntos e item fora do limite são recusados antes da rede", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    stub({ id: "c1", link: "https://sandbox.asaas.com/c/c1" });
    await createRecurringCheckout({ ...input, customer: "cus_fake_org" });
    expect(seen[0].body).toMatchObject({ customer: "cus_fake_org" });
    expect(seen[0].body).not.toHaveProperty("customerData");
    stub({ id: "c1", link: "https://sandbox.asaas.com/c/c1" });
    await expect(createRecurringCheckout({ ...input, customer: "cus_fake_org", customerData: { name: "Acme" } })).rejects.toThrow(/juntos/);
    await expect(createRecurringCheckout({ ...input, items: [{ ...ITEM, name: "x".repeat(31) }] })).rejects.toThrow(/limites/);
    await expect(createRecurringCheckout({ ...input, items: [{ ...ITEM, description: "x".repeat(151) }] })).rejects.toThrow(/limites/);
    await expect(createRecurringCheckout({ ...input, items: [] })).rejects.toThrow(/limites/);
    expect(seen).toHaveLength(0);
  });

  test("o link vem do Asaas e só vale https de host do Asaas do ambiente certo", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    stub({ id: "c1", link: "https://evil.example.com/c/c1" });
    await expect(createRecurringCheckout(input)).rejects.toThrow(/link inválido/);
    stub({ id: "c1", link: null });
    await expect(createRecurringCheckout(input)).rejects.toThrow(/link inválido/);
    stub({ link: "https://sandbox.asaas.com/x" });
    await expect(createRecurringCheckout(input)).rejects.toThrow(/sem id/);
    expect(isAsaasCheckoutUrl("https://www.asaas.com/c/x", "production")).toBe(true);
    expect(isAsaasCheckoutUrl("https://asaas.com/c?id=x", "production")).toBe(true);
    expect(isAsaasCheckoutUrl("https://sandbox.asaas.com/x", "production")).toBe(false);
    expect(isAsaasCheckoutUrl("https://asaas.com/x", "sandbox")).toBe(false);
    expect(isAsaasCheckoutUrl("http://sandbox.asaas.com/x", "sandbox")).toBe(false);
    expect(isAsaasCheckoutUrl("https://user:pw@sandbox.asaas.com/x", "sandbox")).toBe(false);
    expect(isAsaasCheckoutUrl("https://sandbox.asaas.com.evil.io/x", "sandbox")).toBe(false);
  });

  test("cancelar usa POST /checkouts/{id}/cancel; listar filtra e corta o token do cartão", async () => {
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    stub({});
    await cancelCheckout("abc/../x");
    expect(seen[0].method).toBe("POST");
    expect(seen[0].url).toContain("/v3/checkouts/abc%2F..%2Fx/cancel");
    // Repetir dá 400 invalid_action (E2E 08/12): já cancelado, não é erro.
    stub({ errors: [{ code: "invalid_action" }] }, 400);
    await expect(cancelCheckout("c1")).resolves.toBeUndefined();
    stub({}, 500);
    await expect(cancelCheckout("c1")).rejects.toThrow(/HTTP 500/);
    stub({ data: [{ id: "sub_1", billingType: "CREDIT_CARD", checkoutSession: "c1", creditCard: { creditCardNumber: "****2220", creditCardBrand: "VISA", creditCardToken: "tok-fake" } }] });
    const list = await listSubscriptions({ billingType: "CREDIT_CARD", limit: 500 });
    expect(new URL(seen[0].url).searchParams.get("limit")).toBe("100");
    expect(new URL(seen[0].url).searchParams.get("billingType")).toBe("CREDIT_CARD");
    expect(list[0].checkoutSession).toBe("c1");
    expect(JSON.stringify(list)).not.toContain("tok-fake");
  });

  test("eventos novos do webhook (D15)", () => {
    for (const e of ["CHECKOUT_PAID", "CHECKOUT_EXPIRED", "SUBSCRIPTION_CREATED", "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED"]) {
      expect(ASAAS_WEBHOOK_EVENTS as readonly string[]).toContain(e);
    }
  });

  test("ninguém monta a URL do checkout (nem o adaptador): usa o `link` devolvido", () => {
    const offenders: string[] = [];
    for (const abs of walk(CONVEX_DIR)) {
      if (/checkoutSession\/show/.test(stripComments(readFileSync(abs, "utf8")))) offenders.push(rel(abs));
    }
    expect(offenders).toEqual([]);
  });
});
