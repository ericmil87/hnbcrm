/// <reference types="vite/client" />
/**
 * `now` opcional do turno do Copiloto (prova com modelo real, `scripts/copilot-prova/`): simula "hoje" no bloco de
 * data do prompt e nos executores que calculam data a partir de agora. Nenhuma porta pública aceita o parâmetro.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolveCopilotRoutes, runCopilotTurn } from "./lib/copilotTurn";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
/** Sábado, 15/02/2031, 10:00 em São Paulo: longe de qualquer data em que o teste rode. */
const SIMULADO = Date.UTC(2031, 1, 15, 13, 0);
const HORA = 60 * 60 * 1000;
const TTL = 15 * 60 * 1000;

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-FAKE-test-key");
  vi.stubEnv("LLM_PLATFORM_ORDER", "openrouter-only");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type T = TestConvex<typeof schema>;

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const base = { createdAt: 1, updatedAt: 1 };
    const userId = await ctx.db.insert("users", { email: "marta@example.com" });
    const settings = { timezone: "America/Sao_Paulo", currency: "BRL" };
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug: "estudio-aurora", settings, ...base });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Marta", role: "admin", type: "human", status: "active", ...base,
    });
    await ctx.db.patch(organizationId, {
      settings: { ...settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: 1, acceptedBy: memberId } } },
    });
    await ctx.db.insert("teamMembers", {
      organizationId, name: "Luz", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "autopilot", language: "pt-BR" }, ...base,
    });
    return { organizationId, memberId, userId };
  });
}

type Frame = Record<string, unknown> | "[DONE]";
const sse = (frames: Frame[]) => frames.map((f) => `data: ${f === "[DONE]" ? f : JSON.stringify(f)}\n\n`).join("");
const texto = (content: string): Frame[] => [
  { choices: [{ delta: { content }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } },
  "[DONE]",
];
const ferramenta = (name: string, args: Record<string, unknown>): Frame[] => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 2 } },
  "[DONE]",
];

function stubLlm(respostas: Frame[][]) {
  const corpos: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    corpos.push(JSON.parse(String(init?.body)));
    const next = respostas.shift();
    return next
      ? new Response(sse(next), { status: 200, headers: { "Content-Type": "text/event-stream" } })
      : new Response("sem mais respostas", { status: 400 });
  }));
  return corpos;
}

async function turno(t: T, s: { organizationId: Id<"organizations">; memberId: Id<"teamMembers"> }, now?: number) {
  const ctx = { runQuery: t.query, runMutation: t.mutation, runAction: t.action } as unknown as ActionCtx;
  const session = await t.query(internal.copilot.internalResolveSessionForMember, {
    organizationId: s.organizationId, memberId: s.memberId,
  });
  const rotas = await resolveCopilotRoutes(ctx, s.organizationId, session.providerConfig, "copilot");
  const r = await runCopilotTurn(ctx, {
    organizationId: s.organizationId, session, ...rotas, text: "oi", ...(now !== undefined ? { now } : {}),
  });
  expect(r.status, r.error).toBe("done");
  return r;
}

describe("now simulado no turno do Copiloto", { timeout: 30_000 }, () => {
  test("o bloco de data enviado ao modelo traz a data simulada", async () => {
    const t = convexTest(schema, modules);
    const corpos = stubLlm([texto("ok")]);
    await turno(t, await seed(t), SIMULADO);
    expect(corpos[0].messages[0].content).toContain("DATA E HORA ATUAIS: sábado, 15/02/2031, 10:00 (fuso America/Sao_Paulo).");
  });

  test("os executores de escrita calculam a partir da data simulada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    stubLlm([
      ferramenta("createTask", { title: "Ligar para a Lia", dueInHours: 24 }),
      ferramenta("createQuickReply", { shortcut: "fechado", content: "Fechado em 16/02/2031." }),
      ferramenta("updateAttendantKnowledge", { text: "Em 16/02/2031 não há atendimento.", mode: "append" }),
      texto("Confira o texto no cartão."),
    ]);
    await turno(t, s, SIMULADO);
    const db = await t.run(async (ctx) => ({
      tarefas: await ctx.db.query("tasks").collect(),
      respostas: await ctx.db.query("quickReplies").collect(),
      propostas: await ctx.db.query("pendingActions").collect(),
    }));
    expect(db.tarefas.map((x) => x.dueDate)).toEqual([SIMULADO + 24 * HORA]);
    expect(db.respostas.map((x) => x.createdAt)).toEqual([SIMULADO]);
    expect(db.propostas.map((x) => [x.tool, x.createdAt, x.expiresAt])).toEqual([["updateAttendantKnowledge", SIMULADO, SIMULADO + TTL]]);
  });

  test("sem now, vale o relógio real no prompt e na validade da proposta", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const corpos = stubLlm([ferramenta("updateAttendantKnowledge", { text: "Aceitamos Pix.", mode: "append" }), texto("ok")]);
    const antes = Date.now();
    await turno(t, s);
    const depois = Date.now();
    const [p] = await t.run((ctx) => ctx.db.query("pendingActions").collect());
    expect(p.createdAt).toBeGreaterThanOrEqual(antes);
    expect(p.createdAt).toBeLessThanOrEqual(depois);
    expect(p.expiresAt - p.createdAt).toBe(TTL);
    expect(corpos[0].messages[0].content).not.toContain("/2031");
  });

  test("o endpoint do painel ignora `now` no corpo do pedido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const corpos = stubLlm([texto("ok")]);
    const res = await t.withIdentity({ subject: `${s.userId}|s1` }).fetch("/api/copilot/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: s.organizationId, message: "oi", now: SIMULADO }),
    });
    expect(await res.text()).toContain('"type":"done"');
    expect(corpos[0].messages[0].content).not.toContain("/2031");
  });
});
