/// <reference types="vite/client" />
/**
 * Voz do membro ao Copiloto (`internalTranscribeMemberVoice`): mesmo roteamento
 * Groq × Whisper local do áudio de conversa, mesmos portões e orçamento; o
 * vocabulário do negócio nunca vai à Groq.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const LONG = 1_500_000; // ~10 min de ogg/opus (estimativa pelo tamanho)
const SHORT = 50_000; // ~20 s
const PROMPT = "HNBCRM, leads, Imobiliária Segredo, Marina";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("WHISPER_SERVICE_URL", "https://whisper.test.local");
  vi.stubEnv("GROQ_API_KEY", "gsk-test-fake-key");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function seed(t: TestConvex<typeof schema>, ai: "on" | "off" | "no_ack" = "on") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Voz",
      slug: "org-voz",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Marina", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    if (ai !== "off") {
      await ctx.db.patch(organizationId, {
        settings: {
          timezone: "America/Sao_Paulo",
          currency: "BRL",
          aiConfig: {
            enabled: true,
            autoAssign: false,
            handoffThreshold: 0.8,
            ...(ai === "on" ? { lgpdAck: { acceptedAt: now, acceptedBy: memberId } } : {}),
          },
        },
      });
    }
    const storageId = await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/ogg" }));
    return { organizationId, storageId };
  });
}

type Reply = () => Response;
const ok = (text: string): Reply => () => new Response(JSON.stringify({ text, language: "pt", duration: 20 }), { status: 200 });
const fail = (status: number): Reply => () => new Response(JSON.stringify({ error: "x" }), { status });

function stubEngines(local: Reply, groq: Reply) {
  const calls: { engine: "local" | "groq"; body: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const engine = String(input).includes("api.groq.com") ? "groq" : "local";
      const body =
        init?.body instanceof FormData
          ? JSON.stringify((() => {
              // `forEach` existe no tipo FormData de todos os ambientes; `entries` não.
              const pairs: [string, string][] = [];
              init.body.forEach((v, k) => pairs.push([k, typeof v === "string" ? v : "(blob)"]));
              return pairs;
            })())
          : String(init?.body);
      calls.push({ engine, body });
      return engine === "groq" ? groq() : local();
    }),
  );
  return calls;
}

const run = (
  t: TestConvex<typeof schema>,
  s: { organizationId: Id<"organizations">; storageId: Id<"_storage"> },
  size = SHORT,
) =>
  t.action(internal.transcription.internalTranscribeMemberVoice, {
    organizationId: s.organizationId,
    storageId: s.storageId,
    size,
    prompt: PROMPT,
  });

const providerRows = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query("transcriptionProviderState").collect());

describe("ordem dos motores", () => {
  test("áudio curto, local livre: local primeiro (com o vocabulário); a Groq nem é chamada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const calls = stubEngines(ok("quantos leads hoje"), ok("não"));
    expect(await run(t, s)).toEqual({ status: "done", text: "quantos leads hoje", engine: "faster-whisper" });
    expect(calls.map((c) => c.engine)).toEqual(["local"]);
    expect(JSON.parse(calls[0]!.body).prompt).toBe(PROMPT);
  });

  test("áudio longo: Groq primeiro, sem o vocabulário", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const calls = stubEngines(ok("não"), ok("reunião amanhã"));
    expect(await run(t, s, LONG)).toEqual({ status: "done", text: "reunião amanhã", engine: "groq:whisper-large-v3-turbo" });
    expect(calls.map((c) => c.engine)).toEqual(["groq"]);
    expect(calls[0]!.body).not.toMatch(/prompt|Segredo|Marina|HNBCRM/);
  });

  test("local falha: Groq de reserva, sem o vocabulário", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const calls = stubEngines(fail(500), ok("texto da reserva"));
    expect((await run(t, s)).text).toBe("texto da reserva");
    expect(calls.map((c) => c.engine)).toEqual(["local", "groq"]);
    expect(calls[1]!.body).not.toMatch(/prompt|Segredo|Marina|HNBCRM/);
  });

  test("Groq falha no áudio longo: reserva devolvida e o local responde com o vocabulário", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const calls = stubEngines(ok("pelo local"), fail(500));
    expect(await run(t, s, LONG)).toEqual({ status: "done", text: "pelo local", engine: "faster-whisper" });
    expect(calls.map((c) => c.engine)).toEqual(["groq", "groq", "local"]);
    expect(JSON.parse(calls[2]!.body).prompt).toBe(PROMPT);
    const groqRows = (await providerRows(t)).filter((r) => r.key.startsWith("groq:"));
    expect(groqRows.length).toBeGreaterThan(0);
    for (const r of groqRows) expect(r.dayAudioSec ?? 0).toBe(0);
  });

  test("orçamento da Groq esgotado: só o local, mesmo no áudio longo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      for (const model of ["whisper-large-v3-turbo", "whisper-large-v3"]) {
        await ctx.db.insert("transcriptionProviderState", {
          key: `groq:${model}`, cooldownUntil: Date.now() + 3_600_000, updatedAt: Date.now(),
        });
      }
    });
    const calls = stubEngines(ok("pelo local"), ok("não"));
    expect((await run(t, s, LONG)).engine).toBe("faster-whisper");
    expect(calls.map((c) => c.engine)).toEqual(["local"]);
  });
});

describe("portões da Groq", () => {
  test.each([
    ["IA desligada", "off" as const, "gsk-test-fake-key"],
    ["sem aceite LGPD", "no_ack" as const, "gsk-test-fake-key"],
    ["sem chave", "on" as const, ""],
  ])("%s: só o local, mesmo no áudio longo", async (_label, ai, key) => {
    vi.stubEnv("GROQ_API_KEY", key);
    const t = convexTest(schema, modules);
    const s = await seed(t, ai);
    const calls = stubEngines(ok("pelo local"), ok("não"));
    expect((await run(t, s, LONG)).engine).toBe("faster-whisper");
    expect(calls.map((c) => c.engine)).toEqual(["local"]);
  });

  test("sem local e sem permissão para a Groq: unavailable, nada é chamado", async () => {
    vi.stubEnv("WHISPER_SERVICE_URL", "");
    const t = convexTest(schema, modules);
    const s = await seed(t, "no_ack");
    const calls = stubEngines(ok("não"), ok("não"));
    expect(await run(t, s)).toEqual({ status: "unavailable" });
    expect(calls).toHaveLength(0);
  });
});

describe("falhas e limites", () => {
  test("os dois motores falham: status failed, sem lançar e sem texto nem URL no log", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const logs: string[] = [];
    for (const level of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, level).mockImplementation((...a) => void logs.push(a.join(" ")));
    }
    stubEngines(fail(500), fail(500));
    expect(await run(t, s)).toEqual({ status: "failed" });
    expect(logs.join("\n")).not.toMatch(/https?:|Segredo|Marina/);
  });

  test("texto vazio: empty; acima de 25 MB: too_large sem chamada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "off");
    const calls = stubEngines(ok("  "), ok("não"));
    expect(await run(t, s)).toEqual({ status: "empty", engine: "faster-whisper" });
    expect(await run(t, s, 26 * 1024 * 1024)).toEqual({ status: "too_large" });
    expect(calls).toHaveLength(1);
  });

  test("blob com linha em files de OUTRA organização: not_found, nada sai", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const other = await ctx.db.insert("organizations", {
        name: "Outra", slug: "outra", settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.insert("files", {
        organizationId: other, storageId: s.storageId, name: "a.ogg", mimeType: "audio/ogg", size: 3,
        fileType: "other", createdAt: Date.now(),
      });
    });
    const calls = stubEngines(ok("não"), ok("não"));
    expect(await run(t, s)).toEqual({ status: "not_found" });
    expect(calls).toHaveLength(0);
  });
});

const MEDIUM = 400_000;

describe("janela da Groq e transcrição suspeita", () => {
  test("local travado não gasta a vez da Groq", async () => {
    vi.stubEnv("GROQ_LONG_AUDIO_SECONDS", "200"); // ~160 s de áudio: local primeiro, com teto próprio acima de 165 s
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    const hang: Reply = () => {
      // O local consome o teto inteiro que recebeu e só então é abortado.
      vi.setSystemTime(Date.now() + timeouts.mock.calls.at(-1)![0]);
      throw new DOMException("timeout", "TimeoutError");
    };
    const calls = stubEngines(hang, ok("pela reserva"));
    expect((await run(t, s, MEDIUM)).text).toBe("pela reserva");
    expect(calls.map((c) => c.engine)).toEqual(["local", "groq"]);
    expect(timeouts.mock.calls[0]![0]).toBeLessThanOrEqual(160_000);
  });

  test("sem Groq permitida, o local mantém o teto inteiro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "off");
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    stubEngines(ok("texto"), ok("não"));
    await run(t, s, MEDIUM);
    expect(timeouts.mock.calls[0]![0]).toBeGreaterThan(160_000);
  });

  test("alucinação de silêncio vira empty, não texto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "off");
    stubEngines(ok("Legendas pela comunidade Amara.org"), ok("não"));
    expect(await run(t, s)).toEqual({ status: "empty", engine: "faster-whisper" });
  });
});
