// @vitest-environment node
/**
 * Cliente HTTP do MCP (`mcp-server/src/client.ts`). O CI instala só a raiz, e o cliente não tem dependência além de
 * `fetch`, então é testado daqui com `fetch` simulado e relógio/sono injetados: tempo limite, nova tentativa em 429/503
 * (só GET ou escrita com chave de idempotência, respeitando `Retry-After`), limite local de escritas, modo só leitura e
 * mensagens sem a chave de API.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  HnbCrmApiError,
  HnbCrmClient,
  HnbCrmClientError,
  clientOptionsFromEnv,
  formatWait,
  parseRetryAfter,
} from "../mcp-server/src/client";

const KEY = "hnb_secret_key_do_not_leak";
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

function make(responses: Array<Response | (() => Promise<Response>)>, opts: Record<string, unknown> = {}) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return typeof next === "function" ? next() : next;
  });
  const sleep = vi.fn(async (_ms: number) => {});
  let clock = 1_000_000;
  const client = new HnbCrmClient("https://api.example.com/", KEY, {
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep,
    now: () => clock,
    random: () => 0.5,
    ...opts,
  });
  return { client, fetchImpl, sleep, advance: (ms: number) => (clock += ms) };
}

async function caught(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected rejection");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("cliente do MCP: chamadas normais", () => {
  test("GET monta a URL com params e manda a chave só no cabeçalho", async () => {
    const { client, fetchImpl } = make([json(200, { ok: 1 })]);
    expect(await client.get("/api/v1/leads", { q: "ana", empty: "" })).toEqual({ ok: 1 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.example.com/api/v1/leads?q=ana");
    expect((init.headers as Record<string, string>)["X-API-Key"]).toBe(KEY);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  test("erro comum vira HnbCrmApiError com status e corpo, sem nova tentativa", async () => {
    const { client, fetchImpl } = make([json(409, { error: "conflito", code: 409, optOut: true })]);
    const err = await caught(client.post("/api/v1/x", { a: 1 }));
    expect(err).toBeInstanceOf(HnbCrmApiError);
    expect(err.status).toBe(409);
    expect(err.body.optOut).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("idempotencyKey vai no cabeçalho Idempotency-Key", async () => {
    const { client, fetchImpl } = make([json(200, {})]);
    await client.post("/api/v1/x", {}, { idempotencyKey: "k-1" });
    expect((fetchImpl.mock.calls[0][1].headers as Record<string, string>)["Idempotency-Key"]).toBe("k-1");
  });
});

describe("nova tentativa em 429/503", () => {
  test("GET: 503 → 429 → 200 com backoff exponencial e jitter", async () => {
    const { client, fetchImpl, sleep } = make([json(503, {}), json(429, { error: "Rate limit exceeded" }), json(200, { ok: true })]);
    expect(await client.get("/api/v1/leads")).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    // base 1 s: tentativa 1 → 0,5..1 s; tentativa 2 → 1..2 s (random 0.5 → 750 / 1500)
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([750, 1500]);
  });

  test("respeita Retry-After curto", async () => {
    const { client, sleep } = make([json(429, {}, { "Retry-After": "3" }), json(200, {})]);
    await client.get("/api/v1/leads");
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  test("Retry-After longo não é esperado: falha na hora dizendo quanto esperar", async () => {
    const { client, fetchImpl, sleep } = make([json(429, { error: "Rate limit exceeded — try again in a minute" }, { "Retry-After": "60" })]);
    const err = await caught(client.get("/api/v1/leads"));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(HnbCrmApiError);
    expect(err.status).toBe(429);
    expect(err.message).toMatch(/rate limit hit \(HTTP 429\)/);
    expect(err.message).toMatch(/Wait about 60 s/);
    expect(err.body.retryAfterSeconds).toBe(60);
  });

  test("teto de envio do agente (send_cap): nomeado como teto de mensagens, espera legível, sem ponto duplo (E2E-3)", async () => {
    const body = {
      error: "Você atingiu o teto de mensagens sem resposta nesta conversa; espere o cliente responder antes de escrever de novo.",
      code: "send_cap", scope: "conversation", limit: 5, retryAfterSeconds: 86398,
    };
    const { client, fetchImpl } = make([json(429, body, { "Retry-After": "86398" })]);
    const err = await caught(client.post("/api/v1/conversations/send", { conversationId: "c" }, { idempotencyKey: "k" }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(err.status).toBe(429);
    expect(err.message).toMatch(/^AI agent message cap reached \(HTTP 429, send_cap\)/);
    expect(err.message).not.toMatch(/rate limit/i);
    expect(err.message).not.toContain("..");
    expect(err.message).toMatch(/Wait about 24 h \(Retry-After\) before sending again/);
    expect(err.body.retryAfterSeconds).toBe(86398);
    expect([formatWait(45), formatWait(600), formatWait(86398)]).toEqual(["45 s", "10 min", "24 h"]);
  });

  test("no máximo 3 tentativas; erro final diz que foi limite de ritmo", async () => {
    const { client, fetchImpl } = make([json(429, {}), json(429, {}), json(429, {}), json(200, {})]);
    const err = await caught(client.get("/api/v1/leads"));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(err.message).toMatch(/HTTP 429\) after 3 attempts/);
    expect(err.message).toMatch(/Wait about \d+ s/);
  });

  test("POST sem chave de idempotência NÃO é repetido", async () => {
    const { client, fetchImpl, sleep } = make([json(503, {}), json(200, {})]);
    const err = await caught(client.post("/api/v1/leads", { title: "x" }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(err.status).toBe(503);
    expect(err.message).toMatch(/temporarily unavailable/);
    expect(err.message).toMatch(/not retried automatically/);
  });

  test("POST com requestId no corpo ou idempotencyKey é repetido", async () => {
    const a = make([json(429, {}), json(200, { id: 1 })]);
    expect(await a.client.post("/api/v1/scheduling/appointments/book", { requestId: "r-1" })).toEqual({ id: 1 });
    expect(a.fetchImpl).toHaveBeenCalledTimes(2);
    const b = make([json(503, {}), json(200, { id: 2 })]);
    expect(await b.client.put("/api/v1/x", {}, { idempotencyKey: "k" })).toEqual({ id: 2 });
    expect(b.fetchImpl).toHaveBeenCalledTimes(2);
  });

  test("parseRetryAfter: segundos, data HTTP e lixo", () => {
    expect(parseRetryAfter("12", 0)).toBe(12);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 0)).toBe(10);
    expect(parseRetryAfter("amanhã", 0)).toBeUndefined();
    expect(parseRetryAfter(null, 0)).toBeUndefined();
  });
});

describe("tempo limite", () => {
  test("aborta a requisição pendurada e avisa que a escrita pode ter sido aplicada", async () => {
    vi.useFakeTimers();
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const client = new HnbCrmClient("https://api.example.com", KEY, {
      timeoutMs: 5_000,
      fetchImpl: hang as unknown as typeof fetch,
    });
    const pending = caught(client.post("/api/v1/leads", { title: "x" }));
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await pending;
    expect(err).toBeInstanceOf(HnbCrmClientError);
    expect(err.code).toBe("timeout");
    expect(err.message).toMatch(/within 5 s/);
    expect(err.message).toMatch(/may or may not have been applied/);
  });
});

describe("limite local de escritas", () => {
  test("estoura sem chamar o servidor, diz quanto esperar, e a janela desliza", async () => {
    const { client, fetchImpl, advance } = make(
      Array.from({ length: 4 }, () => json(200, {})),
      { maxWritesPerMinute: 2 }
    );
    await client.post("/api/v1/a", {});
    advance(20_000);
    await client.post("/api/v1/a", {});
    const err = await caught(client.post("/api/v1/a", {}));
    expect(err).toBeInstanceOf(HnbCrmClientError);
    expect(err.code).toBe("local_write_limit");
    expect(err.message).toMatch(/2 writes per minute/);
    expect(err.message).toMatch(/NOT sent/);
    expect(err.retryAfterSeconds).toBe(40);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    // leituras não contam
    await client.get("/api/v1/leads");
    advance(40_000); // a 1ª escrita sai da janela
    await client.post("/api/v1/a", {});
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  test("0 = sem limite", async () => {
    const { client, fetchImpl } = make(Array.from({ length: 5 }, () => json(200, {})), { maxWritesPerMinute: 0 });
    for (let i = 0; i < 5; i++) await client.post("/api/v1/a", {});
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });
});

describe("modo só leitura", () => {
  test("escrita falha localmente; leitura segue", async () => {
    const { client, fetchImpl } = make([json(200, { ok: 1 })], { readOnly: true });
    const err = await caught(client.put("/api/v1/leads/update", { leadId: "x" }));
    expect(err).toBeInstanceOf(HnbCrmClientError);
    expect(err.code).toBe("read_only");
    expect(err.message).toMatch(/read-only mode \(HNBCRM_READ_ONLY=true\)/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await client.get("/api/v1/leads")).toEqual({ ok: 1 });
  });
});

describe("mensagens nunca vazam a chave nem a query", () => {
  test("erro de rede com a chave no texto é censurado; GET não mostra a query", async () => {
    const { client } = make([
      async () => {
        throw new Error(`boom ${KEY}`);
      },
    ]);
    const err = await caught(client.get("/api/v1/contacts", { email: "ana@example.com" }));
    expect(err.code).toBe("network");
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain("ana@example.com");
    expect(err.message).toContain("[redacted]");
  });

  test("mensagem do servidor com a chave é censurada", async () => {
    const { client } = make([json(400, { error: `bad key ${KEY}` })]);
    const err = await caught(client.get("/api/v1/leads"));
    expect(err.message).not.toContain(KEY);
  });
});

describe("variáveis de ambiente", () => {
  test("padrões, valores válidos e inválidos", () => {
    expect(clientOptionsFromEnv({})).toEqual({ timeoutMs: 30_000, maxWritesPerMinute: 60, readOnly: false });
    expect(
      clientOptionsFromEnv({ HNBCRM_TIMEOUT_MS: "5000", HNBCRM_MAX_WRITES_PER_MINUTE: "0", HNBCRM_READ_ONLY: "TRUE" })
    ).toEqual({ timeoutMs: 5000, maxWritesPerMinute: 0, readOnly: true });
    expect(clientOptionsFromEnv({ HNBCRM_TIMEOUT_MS: "abc", HNBCRM_MAX_WRITES_PER_MINUTE: "-3", HNBCRM_READ_ONLY: "no" })).toEqual({
      timeoutMs: 30_000,
      maxWritesPerMinute: 60,
      readOnly: false,
    });
  });
});
