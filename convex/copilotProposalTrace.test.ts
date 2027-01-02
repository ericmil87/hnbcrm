/// <reference types="vite/client" />
/**
 * O rastro que fica na conversa: as propostas resolvidas (`threadProposals` e
 * `resolvedAt`), o `turnId` das respostas, o `tool_done` do SSE e a linha que
 * não pode ficar "streaming" quando o turno cai.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 3, 22, 14);
const MIN = 60_000;

type Frame = Record<string, unknown> | "[DONE]";
let t: TestConvex<typeof schema>;
let queue: Frame[][];

const textFrames = (content: string, finish = "stop"): Frame[] => [{ choices: [{ delta: { content }, finish_reason: finish }] }, "[DONE]"];
const toolFrames = (name: string, args: unknown, content?: string): Frame[] => [
  ...(content ? [{ choices: [{ delta: { content }, finish_reason: null }] }] : []),
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] },
  "[DONE]",
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-FAKE-test-key");
  vi.stubEnv("LLM_PLATFORM_ORDER", "openrouter-only");
  queue = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const body = (queue.shift() ?? []).map((f) => `data: ${f === "[DONE]" ? f : JSON.stringify(f)}\n\n`).join("");
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    })
  );
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seed(slug = "estudio-aurora") {
  return await t.run(async (ctx) => {
    const base = { createdAt: NOW, updatedAt: NOW };
    const settings = { timezone: "America/Sao_Paulo", currency: "BRL" };
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug, settings, ...base });
    const human = async (name: string) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@${slug}.example.com` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "admin", type: "human", status: "active", ...base,
      });
      return { userId, memberId };
    };
    const marta = await human("Marta");
    const luz = await human("Luz");
    await ctx.db.patch(organizationId, {
      settings: {
        ...settings,
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: NOW, acceptedBy: marta.memberId } },
      },
    });
    const thread = (memberId: Id<"teamMembers">) => ctx.db.insert("copilotThreads", { organizationId, memberId, ...base });
    return { organizationId, marta, luz, threadId: await thread(marta.memberId), otherThreadId: await thread(marta.memberId) };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (s: Seed, who: "marta" | "luz" = "marta") => t.withIdentity({ subject: `${s[who].userId}|s1` });

const proposal = (s: Seed, over: Record<string, unknown> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("pendingActions", {
      organizationId: s.organizationId, requestedBy: s.marta.memberId, threadId: s.threadId, tool: "deleteLead", args: {},
      preview: "  Vou excluir o lead 'X'\n\nsegunda linha", status: "pending", expiresAt: NOW + 15 * MIN, createdAt: NOW, ...over,
    })
  );

async function sse(s: Seed, message: string, frames: Frame[][]) {
  queue = frames;
  const res = await as(s).fetch("/api/copilot/stream", {
    method: "POST",
    body: JSON.stringify({ organizationId: s.organizationId, threadId: s.threadId, message }),
  });
  return (await res.text()).split("\n\n").filter(Boolean).map((l) => JSON.parse(l.slice("data: ".length)));
}
const messages = () => t.run((ctx) => ctx.db.query("copilotMessages").collect());

describe("threadProposals", { timeout: 30_000 }, () => {
  test("confirmada, cancelada e vencida (job e op) ficam com resolvedAt", async () => {
    const s = await seed();
    const leadId = await t.run(async (ctx) => {
      const base = { createdAt: NOW, updatedAt: NOW };
      const boardId = await ctx.db.insert("boards", { organizationId: s.organizationId, name: "Vendas", color: "#000000", isDefault: true, order: 0, ...base });
      const stageId = await ctx.db.insert("stages", {
        organizationId: s.organizationId, boardId, name: "Novo", color: "#000000", order: 0, isClosedWon: false, isClosedLost: false, ...base,
      });
      return ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Lead de teste", boardId, stageId, value: 0, currency: "BRL", priority: "medium",
        temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, ...base,
      });
    });
    const confirmed = await proposal(s, { args: { leadId } });
    const canceled = await proposal(s, { createdAt: NOW + 1 });
    const byJob = await proposal(s, { createdAt: NOW + 2 });
    const byOp = await proposal(s, { createdAt: NOW + 3, expiresAt: NOW + 20 * MIN });
    const open = await proposal(s, { createdAt: NOW + 4, expiresAt: NOW + 60 * MIN });

    vi.setSystemTime(NOW + MIN);
    await as(s).mutation(api.copilot.confirmPendingAction, { pendingActionId: confirmed });
    await as(s).mutation(api.copilot.cancelPendingAction, { pendingActionId: canceled });
    vi.setSystemTime(NOW + 30 * MIN);
    await t.mutation(internal.copilot.internalExpirePendingAction, { id: byJob });
    await t.mutation(internal.copilot.internalExpireStalePendingActions, { dryRun: false });

    const rows = (await as(s).query(api.copilotProposalOutcomes.threadProposals, { threadId: s.threadId }))!;
    expect(rows.map((r) => [r._id, r.status, r.resolvedAt])).toEqual([
      [confirmed, "executed", NOW + MIN],
      [canceled, "canceled", NOW + MIN],
      [byJob, "expired", NOW + 15 * MIN],
      [byOp, "expired", NOW + 20 * MIN],
      [open, "pending", undefined],
    ]);
    expect(rows[0]).toEqual({
      _id: confirmed, tool: "deleteLead", title: "Vou excluir o lead 'X'", status: "executed", createdAt: NOW,
      expiresAt: NOW + 15 * MIN, executedAt: NOW + MIN, resolvedAt: NOW + MIN, resultMessage: 'Lead "Lead de teste" excluído',
    });
  });

  test("confirmar vencida grava resolvedAt; pendente vencida não varrida volta como está; título é cortado", async () => {
    const s = await seed();
    const late = await proposal(s, { preview: "a".repeat(400) });
    vi.setSystemTime(NOW + 30 * MIN);
    const [before] = (await as(s).query(api.copilotProposalOutcomes.threadProposals, { threadId: s.threadId }))!;
    expect(before.status).toBe("pending");
    expect(before.title).toHaveLength(200);
    await as(s).mutation(api.copilot.confirmPendingAction, { pendingActionId: late, acceptsExpired: true });
    expect(await t.run((ctx) => ctx.db.get(late))).toMatchObject({ status: "expired", resolvedAt: NOW + 15 * MIN });
  });

  test("não devolve de outro membro, outra conversa ou outra org; conversa alheia é null", async () => {
    const s = await seed();
    const other = await seed("outro-estudio");
    const mine = await proposal(s);
    await proposal(s, { requestedBy: s.luz.memberId });
    await proposal(s, { threadId: s.otherThreadId });
    await proposal(s, { organizationId: other.organizationId, requestedBy: other.marta.memberId });
    const rows = (await as(s).query(api.copilotProposalOutcomes.threadProposals, { threadId: s.threadId }))!;
    expect(rows.map((r) => r._id)).toEqual([mine]);
    expect(await as(s, "luz").query(api.copilotProposalOutcomes.threadProposals, { threadId: s.threadId })).toBeNull();
    expect(await as(other).query(api.copilotProposalOutcomes.threadProposals, { threadId: s.threadId })).toBeNull();
    await t.run((ctx) => ctx.db.delete(s.threadId));
    expect(await as(s).query(api.copilotProposalOutcomes.threadProposals, { threadId: s.threadId })).toBeNull();
  });
});

describe("turno", { timeout: 30_000 }, () => {
  test("turnId igual nas respostas do mesmo turno e diferente no seguinte", async () => {
    const s = await seed();
    await sse(s, "um", [toolFrames("getDashboardStats", {}, "Vou ver. "), textFrames("Pronto.")]);
    await sse(s, "dois", [textFrames("Certo.")]);
    const rows = (await as(s).query(api.copilot.getThreadMessages, { threadId: s.threadId }))!;
    const assistant = rows.filter((m) => m.role === "assistant");
    expect(assistant).toHaveLength(3);
    expect(assistant[0].turnId).toBeDefined();
    expect(assistant[1].turnId).toBe(assistant[0].turnId);
    expect(assistant[2].turnId).not.toBe(assistant[0].turnId);
    expect(rows.filter((m) => m.role === "user").every((m) => m.turnId === undefined)).toBe(true);
  });

  test("tool_done sai depois de cada ferramenta, com ok: false no erro", async () => {
    const s = await seed();
    const events = await sse(s, "vai", [toolFrames("getDashboardStats", {}), toolFrames("ferramentaInexistente", {}), textFrames("Fim.")]);
    expect(events.filter((e) => e.type.startsWith("tool"))).toEqual([
      { type: "tool", name: "getDashboardStats" },
      { type: "tool_done", name: "getDashboardStats", ok: true },
      { type: "tool", name: "ferramentaInexistente" },
      { type: "tool_done", name: "ferramentaInexistente", ok: false },
    ]);
  });

  test("turno que cai no meio do texto não deixa a linha streaming", async () => {
    const s = await seed();
    const events = await sse(s, "oi", [[
      { choices: [{ delta: { content: "Primeira frase. " }, finish_reason: null }] },
      { choices: [{ delta: { content: "e um resto" }, finish_reason: null }] },
      ...textFrames("", "content_filter"),
    ]]);
    expect(events.at(-1).type).toBe("error");
    expect((await messages()).at(-1)).toMatchObject({ role: "assistant", status: "error", content: "Primeira frase. e um resto" });
  });

  test("falha depois de uma rodada fechada não rebaixa a resposta que terminou", async () => {
    const s = await seed();
    const events = await sse(s, "oi", [toolFrames("getDashboardStats", {}, "Vou ver. "), textFrames("x", "content_filter")]);
    expect(events.at(-1).type).toBe("error");
    expect((await messages()).filter((m) => m.role === "assistant").map((m) => m.status)).toEqual(["done"]);
  });
});
