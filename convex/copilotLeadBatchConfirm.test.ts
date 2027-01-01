/// <reference types="vite/client" />
/**
 * Confirmação do `moveLeadsBatch` (`lib/copilotLeadBatch.ts`): duas ao mesmo tempo e falha no meio do lote. Arquivo à
 * parte porque a falha é forçada com um mock da porta de mover etapa.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const failOn = vi.hoisted(() => ({ title: null as string | null, calls: [] as string[] }));
vi.mock("./lib/leadStageMove", async (importOriginal) => {
  const original = await importOriginal<typeof import("./lib/leadStageMove")>();
  return {
    ...original,
    moveLeadToStageCore: (...args: Parameters<typeof original.moveLeadToStageCore>) => {
      failOn.calls.push(args[1].lead.title);
      if (args[1].lead.title === failOn.title) throw new Error("falha forçada no meio do lote");
      return original.moveLeadToStageCore(...args);
    },
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 28, 15));
  failOn.title = null;
  failOn.calls = [];
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
});

async function seed() {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Estúdio Aurora", slug: "estudio-aurora", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...base,
    });
    const userId = await ctx.db.insert("users", { email: "marta@example.com" });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Marta", role: "admin", type: "human", status: "active", ...base,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...base });
    const stage = (name: string, order: number) =>
      ctx.db.insert("stages", { organizationId, boardId, name, color: "#6366f1", order, isClosedWon: false, isClosedLost: false, ...base });
    const from = await stage("Novo", 0);
    const to = await stage("Proposta", 1);
    const leads: Id<"leads">[] = [];
    for (let n = 1; n <= 3; n++) {
      leads.push(
        await ctx.db.insert("leads", {
          organizationId, title: `Cliente ${n}`, boardId, stageId: from, value: 100, currency: "BRL", priority: "medium",
          temperature: "cold", tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: now, ...base,
        })
      );
    }
    await ctx.db.insert("webhooks", {
      organizationId, name: "Integração", url: "https://example.com/hook", events: ["*"], secret: "fake-hmac-secret-1", isActive: true, ...base,
    });
    return { organizationId, userId, memberId, leads, from, to };
  });
  const proposal = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name: "moveLeadsBatch",
    argsJson: JSON.stringify({ leadIds: s.leads, stageName: "Proposta" }),
    organizationId: s.organizationId,
    memberId: s.memberId,
  });
  return { ...s, pendingActionId: proposal.pendingActionId as Id<"pendingActions"> };
}
type Seed = Awaited<ReturnType<typeof seed>>;

const confirm = (s: Seed) =>
  t.withIdentity({ subject: `${s.userId}|s1` }).mutation(api.copilot.confirmPendingAction, { pendingActionId: s.pendingActionId, acceptsExpired: true });

async function state(s: Seed) {
  return await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return {
      stages: await Promise.all(s.leads.map(async (id) => (await ctx.db.get(id))!.stageId)),
      activities: (await ctx.db.query("activities").collect()).filter((a) => a.type === "stage_change").map((a) => a.leadId),
      audits: (await ctx.db.query("auditLogs").collect()).filter((a) => a.action === "move").length,
      events: jobs.filter((j) => (j.args[0] as { event?: string } | undefined)?.event === "lead.stage_changed").length,
      status: (await ctx.db.get(s.pendingActionId))!.status,
    };
  });
}

describe("confirmação do lote", () => {
  test("duas confirmações ao mesmo tempo: uma executa, um movimento e um evento por lead", async () => {
    const s = await seed();
    const results = await Promise.allSettled([confirm(s), confirm(s)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const after = await state(s);
    expect(after.stages).toEqual([s.to, s.to, s.to]);
    expect(after.activities.sort()).toEqual([...s.leads].sort());
    expect(after).toMatchObject({ audits: 4, events: 3, status: "executed" });
  });

  test("erro no lead do meio: a transação inteira volta e a proposta continua aberta", async () => {
    const s = await seed();
    failOn.title = "Cliente 2";
    await expect(confirm(s)).rejects.toThrow();
    expect(failOn.calls).toEqual(["Cliente 1", "Cliente 2"]); // o primeiro chegou a ser movido antes do erro
    expect(await state(s)).toEqual({ stages: [s.from, s.from, s.from], activities: [], audits: 0, events: 0, status: "pending" });

    failOn.title = null;
    expect(await confirm(s)).toMatchObject({ ok: true, message: "3 leads movidos para «Proposta»" });
  });
});
