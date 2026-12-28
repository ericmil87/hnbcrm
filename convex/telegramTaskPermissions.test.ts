/// <reference types="vite/client" />
/**
 * Botões de tarefa do Telegram (`ct`, `sz1`, `sz9`) × a regra "próprio × de outros" da tela
 * (`lib/recordAccess.ts`). Os cartões são os reais (notificação → entrega → toque) e cada recusa
 * confere antes que a mutation da tela também recusa o mesmo membro.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolveFollowUpOutcome } from "./lib/followUpOps";
import { createNotification } from "./lib/notify";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";
import { OTHERS_RECORD_DENIED, RECORD_EDIT_DENIED } from "./lib/recordAccess";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const SECRET = "fake-telegram-webhook-secret-tasks";
const CHAT = 9001;

let t: TestConvex<typeof schema>;
let tgCalls: { method: string; body: any; messageId?: number }[];
let nextMessageId: number;
let seq: number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 28, 15));
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:FAKE-TOKEN-tasks");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("TELEGRAM_BOT_USERNAME", "hnbcrm_test_bot");
  vi.stubEnv("APP_URL", "https://app.example.test");
  tgCalls = [];
  nextMessageId = 600;
  seq = 7000;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("api.telegram.org")) return new Response("{}", { status: 200 });
      const method = url.split("/").pop() ?? "";
      const messageId = method === "sendMessage" ? nextMessageId++ : undefined;
      tgCalls.push({ method, body: typeof init?.body === "string" ? JSON.parse(init.body) : null, messageId });
      return new Response(JSON.stringify({ ok: true, result: messageId ? { message_id: messageId } : true }), { status: 200 });
    }),
  );
  for (const level of ["log", "warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);

/** Marta (vínculo do Telegram) com o papel e as permissões do caso; a tarefa nasce da IA, como um follow-up. */
async function seed(role: "manager" | "agent", overrides: Partial<Permissions> = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const stamps = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Estúdio Aurora", slug: "estudio-aurora",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { telegram: true } },
      ...stamps,
    });
    const martaUserId = await ctx.db.insert("users", {});
    const martaId = await ctx.db.insert("teamMembers", {
      organizationId, userId: martaUserId, name: "Marta", role, type: "human", status: "active",
      permissions: { ...DEFAULT_PERMISSIONS[role], ...overrides }, ...stamps,
    });
    const luzId = await ctx.db.insert("teamMembers", {
      organizationId, userId: await ctx.db.insert("users", {}), name: "Luz", role: "agent", type: "human", status: "active", ...stamps,
    });
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ana (IA)", role: "ai", type: "ai", status: "active", ...stamps,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, ...stamps });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, ...stamps,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead do estúdio", boardId, stageId, assignedTo: aiId, value: 0, currency: "BRL", priority: "medium",
      temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, ...stamps,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, ...stamps,
    });
    const taskId = await ctx.db.insert("tasks", {
      organizationId, title: "Retomar contato", type: "task", status: "pending", priority: "medium", leadId,
      assignedTo: aiId, assigneeIds: [aiId], createdBy: aiId, ...stamps,
    });
    await ctx.db.insert("telegramLinks", {
      organizationId, teamMemberId: martaId, userId: martaUserId, chatId: CHAT, telegramUserId: CHAT, status: "active",
      prefs: { relayAssignedConversations: true, mediaInbound: true },
      assistant: {
        mode: "suggest", suggestOnEvents: false, autoSendDelaySeconds: 15,
        autoAllowed: { instructAi: true, createTask: true, moveStage: true, acceptHandoff: true, replyCustomer: false },
      },
      reports: { enabled: false, morningHour: 8, eveningHour: 18 },
      linkedAt: now, lastSeenAt: now,
    });
    await ctx.db.insert("telegramChats", {
      chatId: CHAT, telegramUserId: CHAT, activeOrganizationId: organizationId, activeTeamMemberId: martaId, updatedAt: now,
    });
    return { organizationId, martaUserId, martaId, luzId, aiId, leadId, conversationId, taskId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const assign = (s: Seed, memberId: Id<"teamMembers">) =>
  t.run((ctx) => ctx.db.patch(s.taskId, { assignedTo: memberId, assigneeIds: [memberId] }));

/** Cartão "Nova tarefa para você" (botões ct, sz1, sz9) entregue à Marta. */
async function taskCard(s: Seed) {
  await t.run((ctx) =>
    createNotification(ctx, {
      organizationId: s.organizationId, memberId: s.martaId, type: "task_assigned", title: "Nova tarefa", taskId: s.taskId,
    }),
  );
  await drain();
}

/** Toca o botão `verb` que o último cartão mostrou de verdade. */
async function tapCard(s: Seed, verb: string) {
  const card = tgCalls.filter((c) => c.method === "sendMessage").at(-1);
  const data = ((card?.body.reply_markup?.inline_keyboard ?? []) as any[][]).flat().map((b) => b.callback_data);
  expect(data).toContain(`${verb}:${s.taskId}`);
  tgCalls = [];
  const res = await t.fetch("/webhooks/telegram/platform", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": SECRET },
    body: JSON.stringify({
      update_id: seq++,
      callback_query: {
        id: `cb${seq}`, from: { id: CHAT }, data: `${verb}:${s.taskId}`,
        message: { message_id: card!.messageId, date: 1, chat: { id: CHAT, type: "private" } },
      },
    }),
  });
  expect(res.status).toBe(200);
  await drain();
}

/** A tela recusa a mesma operação, para a mesma pessoa, com o mesmo texto. */
async function expectScreenDenies(s: Seed, verb: string, message: string) {
  const marta = t.withIdentity({ subject: `${s.martaUserId}|s1` });
  await expect(
    verb === "ct"
      ? marta.mutation(api.tasks.completeTask, { taskId: s.taskId })
      : marta.mutation(api.tasks.snoozeTask, { taskId: s.taskId, snoozedUntil: Date.now() + 3600_000 }),
  ).rejects.toThrow(message);
}

async function expectTapDenied(s: Seed, verb: string, message: string) {
  const before = await t.run((ctx) => ctx.db.get(s.taskId));
  await tapCard(s, verb);
  expect(await t.run((ctx) => ctx.db.get(s.taskId))).toEqual(before);
  expect(tgCalls.filter((c) => c.method === "sendMessage").map((c) => c.body.text)).toEqual([`⚠️ ${message}`]);
  // O cartão não vira registro de "concluída"/"adiada".
  expect(tgCalls.filter((c) => c.method === "editMessageText")).toHaveLength(0);
}

const BUTTONS = ["ct", "sz1", "sz9"];

describe("botões de tarefa do Telegram: mesma regra da tela", () => {
  test("follow-up escalado sem responsável: gerente com `edit_own` não conclui", async () => {
    const s = await seed("manager", { tasks: "edit_own" });
    await t.run(async (ctx) => {
      const now = Date.now();
      const followUpId = await ctx.db.insert("aiFollowUps", {
        organizationId: s.organizationId, taskId: s.taskId, conversationId: s.conversationId, leadId: s.leadId,
        agentMemberId: s.aiId, status: "scheduled", dueAt: now, chainIndex: 0, deferrals: 0, createdAt: now, updatedAt: now,
      });
      await resolveFollowUpOutcome(ctx, followUpId, { kind: "needs_human", reason: "Não deu para enviar" });
    });
    await drain();
    expect((await t.run((ctx) => ctx.db.get(s.taskId)))!.assignedTo).toBeUndefined();

    await expectScreenDenies(s, "ct", OTHERS_RECORD_DENIED);
    await expectTapDenied(s, "ct", OTHERS_RECORD_DENIED);
  });

  test.each(BUTTONS)("tarefa reatribuída a colega depois do cartão: gerente com `edit_own` não usa %s", async (verb) => {
    const s = await seed("manager", { tasks: "edit_own" });
    await assign(s, s.martaId);
    await taskCard(s);
    await assign(s, s.luzId);

    await expectScreenDenies(s, verb, OTHERS_RECORD_DENIED);
    await expectTapDenied(s, verb, OTHERS_RECORD_DENIED);
  });

  test.each(BUTTONS)("`tasks: view_own`, qualquer papel e mesmo na própria tarefa, não usa %s", async (verb) => {
    const s = await seed("agent", { tasks: "view_own" });
    await assign(s, s.martaId);
    await taskCard(s);

    await expectScreenDenies(s, verb, RECORD_EDIT_DENIED);
    await expectTapDenied(s, verb, RECORD_EDIT_DENIED);
  });

  test.each([
    ["gerente com `edit_own` na própria tarefa", "manager", { tasks: "edit_own" }, true],
    ["gerente com `edit_all` na tarefa de colega", "manager", {}, false],
    ["atendente (padrão `edit_own`) na tarefa de colega", "agent", {}, false],
  ] as const)("continua liberado: %s", async (_name, role, overrides, own) => {
    const s = await seed(role, overrides);
    await assign(s, own ? s.martaId : s.luzId);
    await taskCard(s);
    await tapCard(s, "sz1");
    expect((await t.run((ctx) => ctx.db.get(s.taskId)))!.snoozedUntil).toBeGreaterThan(Date.now() - 60_000);

    await taskCard(s);
    await tapCard(s, "ct");
    expect((await t.run((ctx) => ctx.db.get(s.taskId)))!.status).toBe("completed");
  });
});
