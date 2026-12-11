/// <reference types="vite/client" />
/**
 * Roteamento Groq × Whisper local (18/11/2026): áudio longo vai direto à Groq,
 * curto ao local; local ocupado ou com falha cai na Groq; Groq com falha cai no
 * local; orçamento a 85% dos limites oficiais; alerta por e-mail com dedupe.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { GROQ_MODELS, groqTimeoutMsFor } from "./lib/groqTranscription";
import { GROQ_MODEL_LITERALS } from "./transcriptionRouting";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const LONG = 1_500_000; // ~10 min de ogg/opus
const SHORT = 50_000; // ~20 s

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("WHISPER_SERVICE_URL", "https://whisper.test.local");
  vi.stubEnv("GROQ_API_KEY", "gsk-test-fake-key");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seed(t: TestConvex<typeof schema>, opts?: { aiActive?: boolean; attendantEnabled?: boolean }) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Groq",
      slug: "org-groq",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "admin@groq.test" });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId,
      userId,
      name: "Admin",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    if (opts?.aiActive !== false) {
      await ctx.db.patch(organizationId, {
        settings: {
          timezone: "America/Sao_Paulo",
          currency: "BRL",
          aiConfig: {
            enabled: true,
            autoAssign: false,
            handoffThreshold: 0.8,
            lgpdAck: { acceptedAt: now, acceptedBy: adminId },
            ...(opts?.attendantEnabled !== undefined ? { attendantEnabled: opts.attendantEnabled } : {}),
          },
        },
      });
    }
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId,
      channel: "whatsapp",
      provider: "meta",
      displayName: "Número",
      phoneNumberId: "555000999",
      status: "active",
      autoTranscribeAudio: true,
      createdAt: now,
      updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId,
      channel: "whatsapp",
      channelConfigId: configId,
      status: "active",
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, conversationId };
  });
}

// `team`: áudio do time mandado pelo celular (outbound humano, `via:"device"`).
// Padrão: áudio inbound do cliente.
async function audio(t: TestConvex<typeof schema>, s: Awaited<ReturnType<typeof seed>>, size: number, opts?: { team?: boolean }) {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["fake-opus"], { type: "audio/ogg; codecs=opus" }));
    const fileId = await ctx.db.insert("files", {
      organizationId: s.organizationId,
      storageId,
      name: "voz.ogg",
      mimeType: "audio/ogg; codecs=opus",
      size,
      fileType: "message_attachment",
      createdAt: Date.now(),
    });
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId,
      conversationId: s.conversationId,
      direction: opts?.team ? "outbound" : "inbound",
      senderType: opts?.team ? "human" : "contact",
      content: "[mensagem de voz]",
      contentType: "audio",
      attachments: [fileId],
      isInternal: false,
      ...(opts?.team ? { metadata: { via: "device" } } : {}),
      createdAt: Date.now(),
    });
  });
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
function mockFetch(groq: Reply[] | ((model: string) => Reply), whisper: Reply[]) {
  const calls: { target: "groq" | "whisper"; model?: string; fields?: string[] }[] = [];
  let g = 0;
  let w = 0;
  const respond = (r: Reply) => ({
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: new Headers(r.headers ?? {}),
    json: async () => r.body ?? {},
    text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("api.groq.com")) {
        const form = init?.body as FormData;
        const model = String(form.get("model"));
        calls.push({ target: "groq", model, fields: Array.from((form as unknown as { keys(): Iterable<string> }).keys()).sort() });
        const r = typeof groq === "function" ? groq(model) : groq[Math.min(g++, groq.length - 1)]!;
        return respond(r);
      }
      calls.push({ target: "whisper" });
      return respond(whisper[Math.min(w++, whisper.length - 1)]!);
    })
  );
  return calls;
}

const GROQ_OK: Reply = { status: 200, body: { text: "oi, transcrito pela groq", language: "portuguese", duration: 600 } };
const WHISPER_OK: Reply = { status: 200, body: { text: "oi, transcrito local", language: "pt", duration_sec: 20 } };

async function stored(t: TestConvex<typeof schema>, id: Id<"messages">) {
  return await t.run(async (ctx) => ctx.db.get(id));
}
async function providerState(t: TestConvex<typeof schema>, key: string) {
  return await t.run(async (ctx) =>
    ctx.db.query("transcriptionProviderState").withIndex("by_key", (q) => q.eq("key", key)).unique()
  );
}

describe("roteamento Groq × local", () => {
  test("paridade do validator de modelos com GROQ_MODELS", () => {
    expect([...GROQ_MODEL_LITERALS]).toEqual([...GROQ_MODELS]);
  });

  test("áudio longo vai direto à Groq (turbo, language=pt, só os campos necessários)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, LONG);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);

    const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(r.status).toBe("done");
    expect(calls).toEqual([
      { target: "groq", model: "whisper-large-v3-turbo", fields: ["file", "language", "model", "response_format", "temperature"] },
    ]);
    const m = await stored(t, id);
    expect(m?.transcriptText).toBe("oi, transcrito pela groq");
    expect(m?.metadata?.transcription).toMatchObject({ status: "done", engine: "groq:whisper-large-v3-turbo", language: "pt" });
    // Orçamento ajustado ao cobrado de fato (600 s).
    expect((await providerState(t, "groq:whisper-large-v3-turbo"))?.dayAudioSec).toBe(600);
  });

  test("sem GROQ_API_KEY: tudo no Whisper local, como antes", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, LONG);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("org sem IA ativa/aceite LGPD (só o toggle do canal): nunca vai à Groq", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { aiActive: false });
    const id = await audio(t, s, LONG);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("áudio curto vai ao local; falha local cai na Groq", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    // Áudio do time: o do cliente com atendente ativo vai à Groq primeiro (abaixo).
    const id = await audio(t, s, SHORT, { team: true });
    const calls = mockFetch([GROQ_OK], [{ status: 500, body: { detail: "erro" } }]);
    const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(r.status).toBe("done");
    expect(calls.map((c) => c.target)).toEqual(["whisper", "groq"]);
    expect((await providerState(t, "local"))?.localInFlight).toEqual([]);
  });

  test("Whisper local ocupado (fila estimada alta): áudio curto vai à Groq", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const busy = await audio(t, s, LONG);
    await t.mutation(internal.transcriptionRouting.internalLocalStart, { messageId: busy, estMs: 400_000 });
    const id = await audio(t, s, SHORT, { team: true });
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["groq"]);
  });

  test("429 no turbo (respeita retry-after) → tenta o v3; cooldown gravado no turbo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, LONG);
    const calls = mockFetch(
      (model) => (model === "whisper-large-v3-turbo" ? { status: 429, body: "rate limit", headers: { "retry-after": "120" } } : GROQ_OK),
      [WHISPER_OK]
    );
    const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(r.status).toBe("done");
    expect(calls.map((c) => c.model ?? c.target)).toEqual(["whisper-large-v3-turbo", "whisper-large-v3"]);
    const turbo = await providerState(t, "groq:whisper-large-v3-turbo");
    expect(turbo?.cooldownUntil).toBe(Date.now() + 120_000);
    expect(turbo?.dayAudioSec).toBe(0); // segundos devolvidos: não houve processamento
    expect((await stored(t, id))?.metadata?.transcription?.engine).toBe("groq:whisper-large-v3");
  });

  test("401 da Groq: cai no local, cooldown de 30 min e alerta por e-mail 1× a cada 6 h", async () => {
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "alertas@acme.com.br");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const id = await audio(t, s, LONG);
      const calls = mockFetch([{ status: 401, body: { error: { message: "Invalid API Key" } } }], [WHISPER_OK]);
      const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
      expect(r.status).toBe("done");
      // 401 vale para a conta toda: não tenta o v3, vai direto ao local.
      expect(calls.map((c) => c.model ?? c.target)).toEqual(["whisper-large-v3-turbo", "whisper"]);
      const global = await providerState(t, "groq");
      const alertRow = await t.run(async (ctx) => ctx.db.query("platformAlerts").withIndex("by_kind", (q) => q.eq("kind", "groq_auth")).unique());
      expect(alertRow?.lastSentAt).toBe(Date.now());
      expect(global?.consecutiveFailures).toBe(1);
      // A porta foi chamada (o Resend não existe no teste: o log de falha prova a tentativa).
      const attempts = () => errSpy.mock.calls.filter((c) => String(c[0]).includes("platform_alert:groq_auth")).length;
      expect(attempts()).toBe(1);

      // Outro 401 dentro de 6 h: sem novo e-mail.
      const res = await t.mutation(internal.transcriptionRouting.internalRecordGroqResult, {
        model: "whisper-large-v3-turbo",
        reservedSec: 10,
        ok: false,
        failure: { kind: "auth", status: 401, cooldownMs: 1_800_000, message: "HTTP 401" },
      });
      expect(res.alerted).toBeUndefined();
      expect(attempts()).toBe(1);
      // Passadas 6 h: novo e-mail.
      vi.setSystemTime(Date.now() + 6 * 3_600_000 + 1);
      const later = await t.mutation(internal.transcriptionRouting.internalRecordGroqResult, {
        model: "whisper-large-v3-turbo",
        reservedSec: 10,
        ok: false,
        failure: { kind: "auth", status: 401, cooldownMs: 1_800_000, message: "HTTP 401" },
      });
      expect(later.alerted).toBe("auth");
    } finally {
      errSpy.mockRestore();
    }
  });

  test("sem PLATFORM_ALERT_EMAIL: nenhum e-mail é tentado", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const t = convexTest(schema, modules);
      const res = await t.mutation(internal.transcriptionRouting.internalRecordGroqResult, {
        model: "whisper-large-v3-turbo",
        reservedSec: 10,
        ok: false,
        failure: { kind: "quota", status: 402, cooldownMs: 3_600_000, message: "HTTP 402" },
      });
      expect(res.alerted).toBeUndefined();
      expect(errSpy.mock.calls.some((c) => String(c[0]).includes("platform_alert:"))).toBe(false);
    } finally {
      errSpy.mockRestore();
    }
  });

  test("orçamento a 85% do limite de segundos/dia: para de mandar à Groq e usa o local", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const day = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    await t.run(async (ctx) => {
      for (const model of GROQ_MODELS) {
        await ctx.db.insert("transcriptionProviderState", {
          key: `groq:${model}`,
          dayStart: day,
          dayAudioSec: 28_800 * 0.85 - 100,
          dayRequests: 10,
          updatedAt: Date.now(),
        });
      }
    });
    const id = await audio(t, s, LONG);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("Groq e local falham (rede): failed com re-tentativa agendada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, LONG);
    mockFetch([{ status: 503, body: "unavailable" }], [{ status: 502, body: { detail: "Falha ao baixar áudio da URL" } }]);
    const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(r.status).toBe("failed");
    const m = await stored(t, id);
    expect(typeof m?.metadata?.transcription?.retryAt).toBe("number");
  });
});

describe("Groq primeiro para áudio de cliente (10/12/2026)", () => {
  const CUSTOMER_30S = 75_000; // ~30 s de ogg/opus

  test("cliente inbound curto com atendente ativo → Groq primeiro, local não chamado; só os campos necessários; tempos gravados", async () => {
    const logSpies = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k));
    try {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const id = await audio(t, s, CUSTOMER_30S);
      const eligible = await t.query(internal.transcription.internalGetAudioMessageIfEligible, { messageId: id });
      expect(eligible).toMatchObject({ customerWaiting: true, externalAllowed: true });
      const calls = mockFetch([GROQ_OK], [WHISPER_OK]);

      const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
      expect(r.status).toBe("done");
      expect(calls).toEqual([
        { target: "groq", model: "whisper-large-v3-turbo", fields: ["file", "language", "model", "response_format", "temperature"] },
      ]);
      const tr = (await stored(t, id))?.metadata?.transcription;
      expect(tr).toMatchObject({ status: "done", engine: "groq:whisper-large-v3-turbo" });
      expect(tr.startedAt).toBe(Date.now()); // relógio parado (fake timers)
      expect(tr.elapsedMs).toBeGreaterThanOrEqual(0);
      // Nada de chave nos logs.
      for (const spy of logSpies) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain("gsk-test-fake-key");
      }
    } finally {
      for (const spy of logSpies) spy.mockRestore();
    }
  });

  test("GROQ_CUSTOMER_AUDIO=off → local primeiro (tempos do local gravados)", async () => {
    vi.stubEnv("GROQ_CUSTOMER_AUDIO", " OFF ");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, CUSTOMER_30S);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
    const tr = (await stored(t, id))?.metadata?.transcription;
    expect(tr).toMatchObject({ status: "done", engine: "faster-whisper", startedAt: Date.now() });
    expect(tr.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  test("áudio do time (outbound humano, via device) curto → local primeiro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, CUSTOMER_30S, { team: true });
    expect(
      (await t.query(internal.transcription.internalGetAudioMessageIfEligible, { messageId: id }))?.customerWaiting
    ).toBe(false);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("atendente desligado (IA ativa) → áudio do cliente segue local primeiro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { attendantEnabled: false });
    const id = await audio(t, s, CUSTOMER_30S);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("org só com o toggle do canal (sem IA/LGPD): áudio curto do cliente nunca vai à Groq, nem com o local falhando", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { aiActive: false });
    const id = await audio(t, s, CUSTOMER_30S);
    expect(await t.query(internal.transcription.internalGetAudioMessageIfEligible, { messageId: id })).toMatchObject({
      externalAllowed: false,
      customerWaiting: false,
    });
    const calls = mockFetch([GROQ_OK], [{ status: 500, body: { detail: "erro" } }]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("contato fora do comercial (team/personal): nunca transcrito, nada sai", async () => {
    for (const relation of ["team", "personal"] as const) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      await t.run(async (ctx) => ctx.db.patch(s.conversationId, { contactRelation: relation }));
      const id = await audio(t, s, CUSTOMER_30S);
      const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
      const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
      expect(r.status).toBe("skipped");
      expect(calls).toEqual([]);
    }
  });

  test("Groq não responde no teto curto (groqTimeoutMsFor) → cai no local dentro do orçamento", async () => {
    const timeouts: number[] = [];
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      timeouts.push(ms);
      return new AbortController().signal;
    });
    try {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const id = await audio(t, s, CUSTOMER_30S);
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (String(url).includes("api.groq.com")) {
            calls.push("groq");
            throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
          }
          calls.push("whisper");
          return { ok: true, status: 200, headers: new Headers(), json: async () => WHISPER_OK.body };
        })
      );
      const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
      expect(r.status).toBe("done");
      // Timeout não melhora trocando de modelo: turbo → local.
      expect(calls).toEqual(["groq", "whisper"]);
      expect(groqTimeoutMsFor(30)).toBe(21_000);
      expect(timeouts[0]).toBe(groqTimeoutMsFor(30));
      expect(timeouts[1]).toBeGreaterThanOrEqual(120_000); // teto do local intacto
      expect((await stored(t, id))?.metadata?.transcription).toMatchObject({ status: "done", engine: "faster-whisper" });
      expect((await providerState(t, "groq"))?.consecutiveFailures).toBe(1);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  test("clique em Transcrever (manual) não muda: sem customerWaiting, curto vai ao local", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, CUSTOMER_30S);
    const admin = await t.run(async (ctx) =>
      ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first()
    );
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    const r = await t.withIdentity({ subject: `${admin!.userId}|s1` }).action(api.transcription.transcribe, {
      organizationId: s.organizationId,
      messageId: id,
    });
    expect(r.status).toBe("done");
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });
});

describe("revisão do PR-3: grupo, cooldown no timeout e clique manual fora do comercial", () => {
  const CUSTOMER_30S = 75_000;

  test("áudio inbound de grupo monitorado (atendente ativo) → local primeiro, sem customerWaiting", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { kind: "group" }));
    const id = await audio(t, s, CUSTOMER_30S);
    expect(
      (await t.query(internal.transcription.internalGetAudioMessageIfEligible, { messageId: id }))?.customerWaiting
    ).toBe(false);
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
  });

  test("timeout da Groq pausa todos os modelos ~60 s: o próximo áudio de cliente vai direto ao local; depois volta à Groq", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const calls: string[] = [];
      let groqTimesOut = true;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (String(url).includes("api.groq.com")) {
            calls.push("groq");
            if (groqTimesOut) throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
            return { ok: true, status: 200, headers: new Headers(), json: async () => GROQ_OK.body };
          }
          calls.push("whisper");
          return { ok: true, status: 200, headers: new Headers(), json: async () => WHISPER_OK.body };
        })
      );

      const first = await audio(t, s, CUSTOMER_30S);
      await t.action(internal.transcription.autoTranscribe, { messageId: first });
      expect(calls).toEqual(["groq", "whisper"]);
      for (const model of GROQ_MODELS) {
        expect((await providerState(t, `groq:${model}`))?.cooldownUntil).toBe(Date.now() + 60_000);
      }

      // Dentro da pausa: nem turbo nem v3 são chamados.
      calls.length = 0;
      vi.setSystemTime(Date.now() + 30_000);
      const second = await audio(t, s, CUSTOMER_30S);
      await t.action(internal.transcription.autoTranscribe, { messageId: second });
      expect(calls).toEqual(["whisper"]);

      // Passada a pausa: Groq de novo.
      calls.length = 0;
      groqTimesOut = false;
      vi.setSystemTime(Date.now() + 31_000);
      const third = await audio(t, s, CUSTOMER_30S);
      await t.action(internal.transcription.autoTranscribe, { messageId: third });
      expect(calls).toEqual(["groq"]);
      expect((await stored(t, third))?.metadata?.transcription?.engine).toBe("groq:whisper-large-v3-turbo");
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("clique manual em áudio de contato fora do comercial (org com IA): fica no local, mesmo áudio longo", async () => {
    for (const relation of ["team", "personal"] as const) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      await t.run(async (ctx) => ctx.db.patch(s.conversationId, { contactRelation: relation }));
      const id = await audio(t, s, LONG); // longo iria à Groq primeiro
      const admin = await t.run(async (ctx) =>
        ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first()
      );
      const asAdmin = t.withIdentity({ subject: `${admin!.userId}|s1` });
      expect(
        (await asAdmin.query(internal.transcription.internalGetAudioMessageForMember, {
          organizationId: s.organizationId,
          messageId: id,
        })).externalAllowed
      ).toBe(false);
      const calls = mockFetch([GROQ_OK], [{ status: 500, body: { detail: "erro" } }]);
      await asAdmin.action(api.transcription.transcribe, { organizationId: s.organizationId, messageId: id });
      expect(calls.map((c) => c.target)).toEqual(["whisper"]);
    }
  });

  test("clique manual de cliente comum (org com IA) segue podendo usar a Groq", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, LONG);
    const admin = await t.run(async (ctx) =>
      ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first()
    );
    const calls = mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.withIdentity({ subject: `${admin!.userId}|s1` }).action(api.transcription.transcribe, {
      organizationId: s.organizationId,
      messageId: id,
    });
    expect(calls.map((c) => c.target)).toEqual(["groq"]);
  });
});

describe("eco do prompt / alucinação do Whisper local (11/12/2026)", () => {
  const ECHO: Reply = { status: 200, body: { text: "Transcrição em português do Brasil.", language: "pt", duration_sec: 1 } };

  test("local devolve eco → Groq tentada e vence (texto dela espelhado)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, SHORT, { team: true }); // local primeiro
    const calls = mockFetch([GROQ_OK], [ECHO]);
    const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(r).toMatchObject({ status: "done", text: "oi, transcrito pela groq" });
    expect(calls.map((c) => c.target)).toEqual(["whisper", "groq"]);
    const m = await stored(t, id);
    expect(m?.transcriptText).toBe("oi, transcrito pela groq");
    expect(m?.metadata?.transcription).toMatchObject({ status: "done", engine: "groq:whisper-large-v3-turbo" });
    expect(m?.metadata?.transcription?.suspect).toBeUndefined();
  });

  test("sem Groq: done + suspect, texto só em metadata (sem transcriptText)", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, SHORT);
    const calls = mockFetch([GROQ_OK], [ECHO]);
    const r = await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(r.status).toBe("done");
    expect(calls.map((c) => c.target)).toEqual(["whisper"]);
    const m = await stored(t, id);
    expect(m?.transcriptText).toBeUndefined();
    expect(m?.metadata?.transcription).toMatchObject({
      status: "done",
      engine: "faster-whisper",
      suspect: true,
      text: "Transcrição em português do Brasil.",
    });
  });

  test("Groq já tentada antes (falhou) e local devolve eco: não tenta de novo, grava suspect", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, SHORT); // cliente: Groq primeiro
    const calls = mockFetch([{ status: 400, body: "invalid file" }], [ECHO]);
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(calls.map((c) => c.target)).toEqual(["groq", "whisper"]);
    const m = await stored(t, id);
    expect(m?.transcriptText).toBeUndefined();
    expect(m?.metadata?.transcription).toMatchObject({ status: "done", suspect: true });
  });

  test("resultado suspeito apaga um espelho antigo e não vira transcriptText", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const id = await audio(t, s, SHORT);
    await t.mutation(internal.transcription.internalSetTranscriptionResult, { messageId: id, status: "done", text: "antigo" });
    expect((await stored(t, id))?.transcriptText).toBe("antigo");
    await t.mutation(internal.transcription.internalSetTranscriptionResult, {
      messageId: id,
      status: "done",
      text: "Obrigado por assistir!",
      suspect: true,
    });
    const m = await stored(t, id);
    expect(m?.transcriptText).toBeUndefined();
    expect(m?.metadata?.transcription).toMatchObject({ text: "Obrigado por assistir!", suspect: true });
  });
});

describe("estimador da fila local: custo fixo medido (11/12/2026)", () => {
  test("POST local bem-sucedido atualiza a média; falha não mexe; o snapshot a devolve", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const ok = await audio(t, s, SHORT);
    mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: ok });
    // Relógio parado: elapsed 0 → amostra no piso de 5 s → 12 + 0,2 × (5 − 12) = 10,6 s.
    expect((await providerState(t, "local"))?.localOverheadEwmaMs).toBe(10_600);

    const bad = await audio(t, s, SHORT);
    mockFetch([GROQ_OK], [{ status: 500, body: { detail: "erro" } }]);
    await t.action(internal.transcription.autoTranscribe, { messageId: bad });
    expect((await providerState(t, "local"))?.localOverheadEwmaMs).toBe(10_600);

    const snap = await t.query(internal.transcriptionRouting.internalRoutingSnapshot, { now: Date.now() });
    expect(snap.localOverheadMs).toBe(10_600);
  });

  test("solo é decidido na entrada: só o 1º de uma rajada de 3 entra sem fila na frente", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const ids = [await audio(t, s, SHORT), await audio(t, s, SHORT), await audio(t, s, SHORT)];
    const starts = [];
    for (const messageId of ids) {
      starts.push(await t.mutation(internal.transcriptionRouting.internalLocalStart, { messageId, estMs: 20_000 }));
    }
    expect(starts.map((r) => r.solo)).toEqual([true, false, false]);
    // Finish sem `solo` (os dois de trás) não mexe na média, mesmo com tempos longos.
    for (const messageId of ids.slice(1)) {
      await t.mutation(internal.transcriptionRouting.internalLocalFinish, { messageId, elapsedMs: 90_000, estimatedSeconds: 20 });
    }
    expect((await providerState(t, "local"))?.localOverheadEwmaMs).toBeUndefined();
  });

  test("rajada: job que entra com outros 2 em voo não amostra; job sozinho amostra", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const busyA = await audio(t, s, SHORT);
    const busyB = await audio(t, s, SHORT);
    await t.mutation(internal.transcriptionRouting.internalLocalStart, { messageId: busyA, estMs: 20_000 });
    await t.mutation(internal.transcriptionRouting.internalLocalStart, { messageId: busyB, estMs: 20_000 });
    const third = await audio(t, s, SHORT);
    mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: third });
    expect((await stored(t, third))?.metadata?.transcription?.status).toBe("done");
    expect((await providerState(t, "local"))?.localOverheadEwmaMs).toBeUndefined();

    // Os dois saem (sem amostra); um job sozinho agora amostra.
    await t.mutation(internal.transcriptionRouting.internalLocalFinish, { messageId: busyA });
    await t.mutation(internal.transcriptionRouting.internalLocalFinish, { messageId: busyB });
    const lone = await audio(t, s, SHORT);
    mockFetch([GROQ_OK], [WHISPER_OK]);
    await t.action(internal.transcription.autoTranscribe, { messageId: lone });
    expect((await providerState(t, "local"))?.localOverheadEwmaMs).toBe(10_600);
  });

  test("a estimativa registrada na fila usa a média gravada", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("transcriptionProviderState", { key: "local", localOverheadEwmaMs: 30_000, updatedAt: Date.now() });
    });
    const id = await audio(t, s, SHORT); // 20 s estimados
    let seenEstMs: number | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // Durante o POST a entrada está na fila: lê a estimativa registrada.
        seenEstMs = (await providerState(t, "local"))?.localInFlight?.[0]?.estMs;
        return { ok: true, status: 200, headers: new Headers(), json: async () => WHISPER_OK.body };
      })
    );
    await t.action(internal.transcription.autoTranscribe, { messageId: id });
    expect(seenEstMs).toBe(20 * 0.8 * 1000 + 30_000);
  });
});
