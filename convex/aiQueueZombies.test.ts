/// <reference types="vite/client" />
/**
 * Zumbis da fila da IA (`lib/aiQueueZombies.ts`, `opsAiQueue.ts`).
 *
 * Caso real (PROD, 14/12/2026): um item `processing` deixado por uma run que
 * morreu fazia o enqueue descartar em silêncio todo inbound seguinte da
 * conversa. Prova que:
 *  - o enqueue fecha o `processing` morto e cria item novo (o vivo continua segurando);
 *  - "pedir sugestão" não é mais recusado por um zumbi;
 *  - o watchdog fecha `processing`/`pending` mortos por índice, encerra a run
 *    órfã e só reenfileira quando há inbound recente sem resposta;
 *  - a ops lista no dry run sem escrever e, no real, fecha sem reenfileirar.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { requestAiDraftCore } from "./attendant";
import { getAiTurnLock, upsertRuntime } from "./lib/conversationRuntime";
import {
  QUEUE_PENDING_LOST_MS,
  QUEUE_PROCESSING_DEAD_MS,
  QUEUE_ZOMBIE_REASON,
  isDeadQueueItem,
} from "./lib/aiQueueZombies";
import { AI_STATE_REASON_CODES } from "./lib/aiStateReasons";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const MIN = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-14T15:00:00Z"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;

async function seedOrg(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Zumbi 5511988887777",
      slug: "org-zumbi",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      createdAt: now,
      updatedAt: now,
    });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId,
      name: "Humano",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId,
      name: "Ana (IA)",
      role: "ai",
      type: "ai",
      status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" },
      createdAt: now,
      updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: {
        ...org.settings,
        aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: humanId } },
      },
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId,
      channel: "whatsapp",
      provider: "meta",
      displayName: "Número principal",
      phoneNumberId: "555000111",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Vendas",
      color: "#6366f1",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId,
      boardId,
      name: "Novo",
      color: "#6366f1",
      order: 0,
      isClosedWon: false,
      isClosedLost: false,
      createdAt: now,
      updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId,
      firstName: "Cliente",
      phone: "5511988887777",
      tags: [],
      createdAt: now,
      updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId,
      title: "Cliente WhatsApp",
      contactId,
      boardId,
      stageId,
      assignedTo: agentId,
      value: 0,
      currency: "BRL",
      priority: "medium",
      temperature: "warm",
      tags: [],
      customFields: {},
      conversationStatus: "active",
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId,
      leadId,
      channel: "whatsapp",
      channelConfigId: configId,
      status: "active",
      lastInboundAt: now,
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, humanId, agentId, leadId, conversationId };
  });
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

async function insertMessage(
  t: T,
  seed: Seed,
  opts?: { direction?: "inbound" | "outbound"; ageMs?: number; content?: string }
): Promise<Id<"messages">> {
  return await t.run(async (ctx) => {
    const at = Date.now() - (opts?.ageMs ?? 0);
    const inbound = (opts?.direction ?? "inbound") === "inbound";
    if (inbound) await ctx.db.patch(seed.conversationId, { lastInboundAt: at });
    return await ctx.db.insert("messages", {
      organizationId: seed.organizationId,
      conversationId: seed.conversationId,
      leadId: seed.leadId,
      direction: inbound ? "inbound" : "outbound",
      senderType: inbound ? "contact" : "human",
      ...(inbound ? {} : { senderId: seed.humanId }),
      content: opts?.content ?? (inbound ? "Oi, tem vaga?" : "Tem sim!"),
      contentType: "text",
      isInternal: false,
      createdAt: at,
    });
  });
}

/** Item deixado na fila como uma run morta o deixaria. */
async function insertStuckItem(
  t: T,
  seed: Seed,
  triggerMessageId: Id<"messages">,
  opts: { status: "processing" | "pending"; stuckForMs: number; origin?: "coach" }
): Promise<Id<"aiReplyQueue">> {
  return await t.run(async (ctx) => {
    const at = Date.now() - opts.stuckForMs;
    return await ctx.db.insert("aiReplyQueue", {
      organizationId: seed.organizationId,
      conversationId: seed.conversationId,
      triggerMessageId,
      agentMemberId: seed.agentId,
      status: opts.status,
      attempts: 0,
      nextAttemptAt: at,
      ...(opts.origin ? { origin: opts.origin } : {}),
      createdAt: at - 20_000,
      updatedAt: at,
    });
  });
}

const queueOf = (t: T) => t.run(async (ctx) => ctx.db.query("aiReplyQueue").collect());

async function scheduledNames(t: T): Promise<string[]> {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => j.name)
  );
}
const enqueueJobs = async (t: T) => (await scheduledNames(t)).filter((n) => n.includes("internalEnqueueFromInbound"));

describe("regra de item morto", () => {
  test("processing morre depois do limite da action; pending, depois de perder o agendamento", () => {
    const now = 1_000_000_000;
    const base = { updatedAt: now, nextAttemptAt: now };
    expect(isDeadQueueItem({ ...base, status: "processing", updatedAt: now - QUEUE_PROCESSING_DEAD_MS }, now)).toBe(false);
    expect(isDeadQueueItem({ ...base, status: "processing", updatedAt: now - QUEUE_PROCESSING_DEAD_MS - 1 }, now)).toBe(true);
    // `pending` mede pelo `nextAttemptAt` (item esperando o futuro nunca é zumbi).
    expect(isDeadQueueItem({ ...base, status: "pending", updatedAt: now - 10 * QUEUE_PENDING_LOST_MS, nextAttemptAt: now + MIN }, now)).toBe(false);
    expect(isDeadQueueItem({ ...base, status: "pending", nextAttemptAt: now - QUEUE_PENDING_LOST_MS - 1 }, now)).toBe(true);
    for (const status of ["done", "skipped", "failed"] as const) {
      expect(isDeadQueueItem({ status, updatedAt: 0, nextAttemptAt: 0 }, now)).toBe(false);
    }
    // A action do Convex vive no máximo 10 min: o limite precisa ficar acima disso.
    expect(QUEUE_PROCESSING_DEAD_MS).toBeGreaterThan(10 * MIN);
    expect(AI_STATE_REASON_CODES).toContain(QUEUE_ZOMBIE_REASON);
  });
});

describe("enqueue do inbound com item processing", () => {
  test("zumbi: é fechado e o inbound novo ganha item (antes: descartado em silêncio)", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const old = await insertMessage(t, seed, { ageMs: 81 * 24 * 60 * MIN });
    const zombieId = await insertStuckItem(t, seed, old, { status: "processing", stuckForMs: 81 * 24 * 60 * MIN });

    const messageId = await insertMessage(t, seed);
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });

    const items = await queueOf(t);
    expect(items).toHaveLength(2);
    expect(items.find((i) => i._id === zombieId)).toMatchObject({ status: "skipped", error: QUEUE_ZOMBIE_REASON });
    expect(items.find((i) => i._id !== zombieId)).toMatchObject({ status: "pending", triggerMessageId: messageId });
  });

  test("run viva (dentro do limite): continua segurando, nada é criado nem fechado", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const first = await insertMessage(t, seed, { ageMs: 2 * MIN });
    const liveId = await insertStuckItem(t, seed, first, { status: "processing", stuckForMs: 2 * MIN });

    const messageId = await insertMessage(t, seed);
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });

    const items = await queueOf(t);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ _id: liveId, status: "processing" });
  });
});

describe("pedir sugestão à IA com item preso", () => {
  async function requestDraft(t: T, seed: Seed) {
    await t.run(async (ctx) => {
      const conversation = (await ctx.db.get(seed.conversationId))!;
      const member = (await ctx.db.get(seed.humanId))!;
      await requestAiDraftCore(ctx, { conversation, member });
    });
  }

  test("zumbi não recusa mais o pedido; item vivo continua recusando", async () => {
    for (const status of ["processing", "pending"] as const) {
      const t = convexTest(schema, modules);
      const seed = await seedOrg(t);
      const trigger = await insertMessage(t, seed, { ageMs: 3 * 60 * MIN });
      const zombieId = await insertStuckItem(t, seed, trigger, { status, stuckForMs: 3 * 60 * MIN });

      await requestDraft(t, seed);

      const items = await queueOf(t);
      expect(items.find((i) => i._id === zombieId), status).toMatchObject({ status: "skipped", error: QUEUE_ZOMBIE_REASON });
      expect(items.find((i) => i._id !== zombieId), status).toMatchObject({ status: "pending", origin: "coach" });
    }

    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const trigger = await insertMessage(t, seed);
    await insertStuckItem(t, seed, trigger, { status: "processing", stuckForMs: MIN });
    await expect(requestDraft(t, seed)).rejects.toThrow(/já está preparando/);
  });
});

describe("watchdog (internalSweepZombies)", () => {
  test("fecha o processing morto, encerra a run órfã e reenfileira o inbound recente sem resposta; o lock fica intacto", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const messageId = await insertMessage(t, seed, { ageMs: 14 * MIN });
    const zombieId = await insertStuckItem(t, seed, messageId, { status: "processing", stuckForMs: 13 * MIN });
    await t.run(async (ctx) => {
      await upsertRuntime(
        ctx,
        { organizationId: seed.organizationId, conversationId: seed.conversationId },
        { aiTurnLock: { runId: "run-morta", leaseUntil: Date.now() - 10 * MIN } }
      );
      // A run que o claim abriu (mesmo instante do `updatedAt` do item) ficou `running`.
      await ctx.db.insert("agentRuns", {
        organizationId: seed.organizationId,
        memberId: seed.agentId,
        kind: "attendant",
        status: "running",
        conversationId: seed.conversationId,
        requestCount: 0,
        startedAt: (await ctx.db.get(zombieId))!.updatedAt,
      });
    });

    await t.mutation(internal.opsAiQueue.internalSweepZombies, {});

    const items = await queueOf(t);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ _id: zombieId, status: "skipped", error: QUEUE_ZOMBIE_REASON });
    // Lock vencido NÃO é apagado: pode ser de uma run viva de outro item que passou do lease
    // (o commit só compara o runId); o claim seguinte já ignora lock vencido.
    expect(await t.run(async (ctx) => getAiTurnLock(ctx, seed.conversationId))).toMatchObject({ runId: "run-morta" });
    expect(await enqueueJobs(t)).toHaveLength(1);
    const runs = await t.run(async (ctx) => ctx.db.query("agentRuns").collect());
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "error", error: QUEUE_ZOMBIE_REASON });
  });

  test("inbound antigo, conversa já respondida, pedido de humano ou item pedido pela equipe: fecha sem reenfileirar", async () => {
    // (a) cliente escreveu há 2 h: ninguém responde sozinho uma conversa velha.
    const a = convexTest(schema, modules);
    const seedA = await seedOrg(a);
    const oldMsg = await insertMessage(a, seedA, { ageMs: 120 * MIN });
    await insertStuckItem(a, seedA, oldMsg, { status: "processing", stuckForMs: 119 * MIN });
    await a.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(a))[0]).toMatchObject({ status: "skipped", error: QUEUE_ZOMBIE_REASON });
    expect(await enqueueJobs(a)).toHaveLength(0);

    // (b) a equipe já respondeu depois do inbound.
    const b = convexTest(schema, modules);
    const seedB = await seedOrg(b);
    const inbound = await insertMessage(b, seedB, { ageMs: 20 * MIN });
    await insertMessage(b, seedB, { direction: "outbound", ageMs: 5 * MIN });
    await insertStuckItem(b, seedB, inbound, { status: "processing", stuckForMs: 19 * MIN });
    await b.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(b))[0]).toMatchObject({ status: "skipped" });
    expect(await enqueueJobs(b)).toHaveLength(0);

    // (d) a última mensagem pede um humano: o repasse dela já foi aberto na chegada.
    const d = convexTest(schema, modules);
    const seedD = await seedOrg(d);
    const msgD = await insertMessage(d, seedD, { ageMs: 14 * MIN });
    await insertStuckItem(d, seedD, msgD, { status: "processing", stuckForMs: 13 * MIN });
    await insertMessage(d, seedD, { ageMs: 5 * MIN, content: "quero falar com um atendente" });
    await d.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(d))[0]).toMatchObject({ status: "skipped" });
    expect(await enqueueJobs(d)).toHaveLength(0);

    // (c) item de coaching: quem pediu vê o estado e pede de novo.
    const c = convexTest(schema, modules);
    const seedC = await seedOrg(c);
    const msgC = await insertMessage(c, seedC, { ageMs: 14 * MIN });
    await insertStuckItem(c, seedC, msgC, { status: "processing", stuckForMs: 13 * MIN, origin: "coach" });
    await c.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(c))[0]).toMatchObject({ status: "skipped" });
    expect(await enqueueJobs(c)).toHaveLength(0);
  });

  test("não toca item vivo nem lock vigente; pending só depois de perder o agendamento", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const messageId = await insertMessage(t, seed, { ageMs: 5 * MIN });
    const liveId = await insertStuckItem(t, seed, messageId, { status: "processing", stuckForMs: 5 * MIN });
    await t.run(async (ctx) => {
      await upsertRuntime(
        ctx,
        { organizationId: seed.organizationId, conversationId: seed.conversationId },
        { aiTurnLock: { runId: "run-viva", leaseUntil: Date.now() + MIN } }
      );
    });
    await t.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(t))[0]).toMatchObject({ _id: liveId, status: "processing" });
    expect(await t.run(async (ctx) => getAiTurnLock(ctx, seed.conversationId))).toMatchObject({ runId: "run-viva" });

    const p = convexTest(schema, modules);
    const seedP = await seedOrg(p);
    const msgP = await insertMessage(p, seedP, { ageMs: 40 * MIN });
    const waitingId = await insertStuckItem(p, seedP, msgP, { status: "pending", stuckForMs: 10 * MIN });
    await p.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(p))[0]).toMatchObject({ _id: waitingId, status: "pending" });

    vi.setSystemTime(Date.now() + 25 * MIN);
    await p.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(p))[0]).toMatchObject({ _id: waitingId, status: "skipped", error: QUEUE_ZOMBIE_REASON });
    expect(await enqueueJobs(p)).toHaveLength(0);
  });

  test("CRONS_DISABLED=1 não faz nada", async () => {
    vi.stubEnv("CRONS_DISABLED", "1");
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const messageId = await insertMessage(t, seed, { ageMs: 60 * MIN });
    await insertStuckItem(t, seed, messageId, { status: "processing", stuckForMs: 60 * MIN });
    await t.mutation(internal.opsAiQueue.internalSweepZombies, {});
    expect((await queueOf(t))[0]).toMatchObject({ status: "processing" });
  });
});

describe("ops internalCloseZombies", () => {
  test("dry run (padrão) lista sem escrever e sem telefone; o real fecha e NUNCA reenfileira", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const messageId = await insertMessage(t, seed, { ageMs: 20 * MIN });
    const zombieId = await insertStuckItem(t, seed, messageId, { status: "processing", stuckForMs: 13 * MIN });
    // O cliente escreveu de novo depois de o item travar.
    await insertMessage(t, seed, { ageMs: 2 * MIN });
    await t.run(async (ctx) => ctx.db.patch(seed.conversationId, { lastMessageDirection: "inbound" }));

    const plan = await t.mutation(internal.opsAiQueue.internalCloseZombies, {});
    expect(plan).toMatchObject({ dryRun: true, status: "processing", found: 1, closed: 0, nextCursor: null });
    expect(plan.items[0]).toMatchObject({
      queueItemId: zombieId,
      conversationId: seed.conversationId,
      origin: "inbound",
      customerWroteAfter: true,
      lastMessageIsInbound: true,
      followUp: false,
    });
    expect(JSON.stringify(plan)).not.toContain("5511988887777");
    expect((await queueOf(t))[0]).toMatchObject({ status: "processing" });

    // Outro status não enxerga este item.
    expect(await t.mutation(internal.opsAiQueue.internalCloseZombies, { status: "pending" })).toMatchObject({ found: 0 });

    const real = await t.mutation(internal.opsAiQueue.internalCloseZombies, { dryRun: false });
    expect(real).toMatchObject({ dryRun: false, found: 1, closed: 1 });
    expect((await queueOf(t))[0]).toMatchObject({ status: "skipped", error: QUEUE_ZOMBIE_REASON });
    expect(await enqueueJobs(t)).toHaveLength(0);
    // Idempotente: nada mais a fechar.
    expect(await t.mutation(internal.opsAiQueue.internalCloseZombies, { dryRun: false })).toMatchObject({ found: 0, closed: 0 });
  });

  test("dry run pagina pelo cursor", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t);
    const messageId = await insertMessage(t, seed, { ageMs: 5 * 60 * MIN });
    const ids = [];
    for (const hours of [4, 3, 2]) {
      ids.push(await insertStuckItem(t, seed, messageId, { status: "processing", stuckForMs: hours * 60 * MIN }));
    }
    const first = await t.mutation(internal.opsAiQueue.internalCloseZombies, { pageSize: 2 });
    expect(first.items.map((i) => i.queueItemId)).toEqual([ids[0], ids[1]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await t.mutation(internal.opsAiQueue.internalCloseZombies, { pageSize: 2, cursor: first.nextCursor! });
    expect(second.items.map((i) => i.queueItemId)).toEqual([ids[2]]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("run lenta que termina depois de o item ser fechado", () => {
  /** Zumbi + lock (vencido) e `agentRuns` da run que o claim abriu, como o claim os deixaria. */
  async function seedClosedZombie(t: T) {
    const seed = await seedOrg(t);
    const messageId = await insertMessage(t, seed, { ageMs: 14 * MIN });
    const itemId = await insertStuckItem(t, seed, messageId, { status: "processing", stuckForMs: 13 * MIN });
    const agentRunId = await t.run(async (ctx) => {
      await upsertRuntime(
        ctx,
        { organizationId: seed.organizationId, conversationId: seed.conversationId },
        { aiTurnLock: { runId: "run-lenta", leaseUntil: Date.now() - 10 * MIN } }
      );
      return await ctx.db.insert("agentRuns", {
        organizationId: seed.organizationId,
        memberId: seed.agentId,
        kind: "attendant",
        status: "running",
        conversationId: seed.conversationId,
        requestCount: 0,
        startedAt: (await ctx.db.get(itemId))!.updatedAt,
      });
    });
    await t.mutation(internal.opsAiQueue.internalSweepZombies, {});
    return { seed, itemId, agentRunId };
  }
  const base = (s: Awaited<ReturnType<typeof seedClosedZombie>>) => ({
    queueItemId: s.itemId,
    conversationId: s.seed.conversationId,
    agentMemberId: s.seed.agentId,
    runId: "run-lenta",
    agentRunId: s.agentRunId,
    text: "Resposta da run antiga",
    needsDisclosure: false,
    disclosure: "",
  });
  const messagesOf = (t: T) => t.run(async (ctx) => ctx.db.query("messages").collect());

  test("commit de envio e de rascunho são recusados: o lock ainda é dela, o item não (sem resposta em dobro)", async () => {
    const t = convexTest(schema, modules);
    const s = await seedClosedZombie(t);
    // O lock continua com o runId da run antiga: só o estado do item barra o commit.
    expect(await t.run(async (ctx) => getAiTurnLock(ctx, s.seed.conversationId))).toMatchObject({ runId: "run-lenta" });

    const reply = await t.mutation(internal.attendant.internalCommitAiReply, {
      ...base(s),
      runStartedAt: Date.now() - 13 * MIN,
      allowPendingHandoff: false,
    });
    expect(reply).toEqual({ committed: false, reason: QUEUE_ZOMBIE_REASON });

    const draft = await t.mutation(internal.attendant.internalCommitAiSuggestion, { ...base(s), proposedActions: [] });
    expect(draft).toEqual({ committed: false, reason: QUEUE_ZOMBIE_REASON });

    expect(await messagesOf(t)).toHaveLength(1); // só o inbound do cliente
    expect((await queueOf(t))[0]).toMatchObject({ _id: s.itemId, status: "skipped", error: QUEUE_ZOMBIE_REASON });
  });

  test("falha registrada depois do fechamento não ressuscita o item nem abre repasse", async () => {
    const t = convexTest(schema, modules);
    const s = await seedClosedZombie(t);
    await t.run(async (ctx) => ctx.db.patch(s.itemId, { attempts: 2 })); // seria a última tentativa

    const retry = await t.mutation(internal.attendant.internalRecordQueueFailure, {
      queueItemId: s.itemId,
      conversationId: s.seed.conversationId,
      runId: "run-lenta",
      error: "timeout",
    });

    expect(retry).toBeNull();
    expect((await queueOf(t))[0]).toMatchObject({ status: "skipped", error: QUEUE_ZOMBIE_REASON, attempts: 2 });
    expect(await t.run(async (ctx) => ctx.db.query("handoffs").collect())).toHaveLength(0);
  });

  test("agente de grupo: os dois commits recusam item que já foi fechado", async () => {
    const t = convexTest(schema, modules);
    const s = await seedClosedZombie(t);
    const groupChatId = await t.run(async (ctx) => {
      const conversation = (await ctx.db.get(s.seed.conversationId))!;
      return await ctx.db.insert("groupChats", {
        organizationId: s.seed.organizationId,
        channelConfigId: conversation.channelConfigId!,
        jid: "120363000000000000@g.us",
        subject: "Grupo de teste",
        monitored: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    const groupArgs = {
      queueItemId: s.itemId,
      conversationId: s.seed.conversationId,
      groupChatId,
      agentMemberId: s.seed.agentId,
      runId: "run-lenta",
      agentRunId: s.agentRunId,
      text: "Resposta da run antiga",
    };

    const reply = await t.mutation(internal.groupAgent.internalCommitGroupAiReply, {
      ...groupArgs,
      runStartedAt: Date.now() - 13 * MIN,
      allowPendingHandoff: false,
    });
    expect(reply).toEqual({ committed: false, reason: QUEUE_ZOMBIE_REASON });

    const draft = await t.mutation(internal.groupAgent.internalCommitGroupAiSuggestion, groupArgs);
    expect(draft).toEqual({ committed: false, reason: QUEUE_ZOMBIE_REASON });
    expect(await messagesOf(t)).toHaveLength(1);
  });
});
