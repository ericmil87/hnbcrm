/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — avisos. `createNotification` é o filtro único:
 * aviso cujo assunto (conversa, repasse, tarefa, número, campanha, lead) está fora da carteira do
 * destinatário não é gravado nem sai para Telegram/push/e-mail, inclusive no agrupamento. O sino
 * (`list`, contadores), o plano de push e a entrega do Telegram re-checam na leitura (o número pode
 * ter trocado de responsável depois do aviso). Corretores A e B concorrem; C é agente sem nada.
 * Admin e gerente veem tudo. Módulo desligado = B recebe o mesmo que o admin.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildSearchText } from "./lib/searchText";
import { createNotification } from "./lib/notify";
import { resolveFollowUpOutcome } from "./lib/followUpOps";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const FAKE_TOKEN = "123456:FAKE-TOKEN-carteira-notify";
const CHAT_ADMIN = 9101;
const CHAT_A = 9102;
const CHAT_B = 9103;

type Call = { method: string; body: Record<string, any> };
let calls: Call[];
let nextMessageId: number;
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T15:00:00Z"));
  vi.stubEnv("TELEGRAM_BOT_TOKEN", FAKE_TOKEN);
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "fake-secret-carteira-notify");
  vi.stubEnv("TELEGRAM_BOT_USERNAME", "hnbcrm_test_bot");
  vi.stubEnv("APP_URL", "https://app.example.test");
  calls = [];
  nextMessageId = 500;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const method = u.split("/").pop() ?? "";
      const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
      if (!u.includes("api.telegram.org")) return new Response("{}", { status: 200 });
      calls.push({ method, body });
      const result = method === "sendMessage" ? { message_id: nextMessageId++ } : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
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
const telegramTo = (chatId: number) => calls.filter((c) => c.method === "sendMessage" && c.body.chat_id === chatId);

const PHONE_A = "5511987650001";
const PHONE_B = "5511987650002";
const A_SECRETS = ["SEGREDO-DO-A", "87650001", "LEAD-DO-A", "SEGREDO-HANDOFF-A", "SEGREDO-TAREFA-A", "SEGREDO-MSG-A"];

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Corretores",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn, telegram: true } },
      createdAt: now,
      updatedAt: now,
    } as any);
    const mk = async (name: string, role: "admin" | "manager" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
    const C = await mk("CorretorC", "agent");
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ana (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" }, createdAt: now, updatedAt: now,
    });

    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [owner], createdAt: now, updatedAt: now,
      });
    const chA = await channel("Número A", A.memberId);
    const chB = await channel("Número B", B.memberId);

    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contact = async (firstName: string, phone: string) =>
      await ctx.db.insert("contacts", {
        organizationId, firstName, phone, tags: [],
        searchText: buildSearchText({ firstName, phone }) || undefined, createdAt: now, updatedAt: now,
      });
    const lead = async (title: string, contactId: Id<"contacts">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("leads", {
        organizationId, title, contactId, channelConfigId, boardId, stageId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now,
      });
    const conversation = async (leadId: Id<"leads">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active",
        lastMessageAt: now, messageCount: 0, createdAt: now, updatedAt: now,
      });
    const cA = await contact("SEGREDO-DO-A", PHONE_A);
    const lA = await lead("LEAD-DO-A", cA, chA);
    const convA = await conversation(lA, chA);
    const cB = await contact("CLIENTE-DO-B", PHONE_B);
    const lB = await lead("LEAD-DO-B", cB, chB);
    const convB = await conversation(lB, chB);

    const handoff = async (leadId: Id<"leads">, conversationId: Id<"conversations">, toMemberId: Id<"teamMembers">, summary: string) =>
      await ctx.db.insert("handoffs", {
        organizationId, leadId, conversationId, fromMemberId: admin.memberId, toMemberId, reason: "ajuda", summary,
        suggestedActions: [], origin: "human", status: "pending", createdAt: now,
      });
    const hA = await handoff(lA, convA, A.memberId, "SEGREDO-HANDOFF-A");
    const hB = await handoff(lB, convB, B.memberId, "SEGREDO-HANDOFF-B");

    const task = async (title: string, assignee: Id<"teamMembers">, leadId: Id<"leads">) =>
      await ctx.db.insert("tasks", {
        organizationId, title, type: "task", status: "pending", priority: "medium", assignedTo: assignee,
        createdBy: admin.memberId, leadId, createdAt: now, updatedAt: now,
      });
    const tA = await task("SEGREDO-TAREFA-A", A.memberId, lA);
    const tB = await task("TAREFA-DO-B", B.memberId, lB);

    const campaign = async (name: string, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("campaigns", {
        organizationId, name, status: "running", channelConfigId, provider: "bridge",
        content: { kind: "text", variants: [{ text: "Oi" }] }, audience: { source: "manual" },
        schedule: { timezone: "UTC", windowStartHour: 0, windowEndHour: 24, days: [0, 1, 2, 3, 4, 5, 6] },
        pacing: { minDelaySec: 1, maxDelaySec: 2, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 1000 },
        safeMode: true, safety: { checkNumbersFirst: false },
        stats: { total: 0, pending: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
        tickToken: "tk", createdBy: admin.memberId, createdAt: now, updatedAt: now,
      } as never);
    const campA = await campaign("SEGREDO-CAMP-A", chA);
    const campB = await campaign("CAMP-DO-B", chB);

    return {
      organizationId, admin, manager, A, B, C, aiId, chA, chB, boardId, stageId,
      cA, lA, convA, cB, lB, convB, hA, hB, tA, tB, campA, campB,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type M = { userId: Id<"users">; memberId: Id<"teamMembers"> };
const as = (m: M) => t.withIdentity({ subject: `${m.userId}|s1` });

async function linkTelegram(s: Seed, m: M, chatId: number) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const linkId = await ctx.db.insert("telegramLinks", {
      organizationId: s.organizationId, teamMemberId: m.memberId, userId: m.userId, chatId, telegramUserId: chatId, status: "active",
      prefs: { relayAssignedConversations: true, mediaInbound: true },
      assistant: {
        mode: "suggest", suggestOnEvents: false, autoSendDelaySeconds: 15,
        autoAllowed: { instructAi: true, createTask: true, moveStage: true, acceptHandoff: true, replyCustomer: false },
      },
      reports: { enabled: false, morningHour: 8, eveningHour: 18 },
      linkedAt: now, lastSeenAt: now,
    });
    await ctx.db.insert("telegramChats", {
      chatId, telegramUserId: chatId, activeOrganizationId: s.organizationId, activeTeamMemberId: m.memberId, updatedAt: now,
    });
    return linkId;
  });
}
const linkAll = async (s: Seed) => {
  await linkTelegram(s, s.admin, CHAT_ADMIN);
  await linkTelegram(s, s.A, CHAT_A);
  await linkTelegram(s, s.B, CHAT_B);
};

const notificationsOf = (memberId: Id<"teamMembers">) =>
  t.run(async (ctx) =>
    await ctx.db.query("notifications").withIndex("by_member_and_read", (q) => q.eq("memberId", memberId)).collect(),
  );

/** Ids de aviso nos agendamentos pendentes (Telegram/push/e-mail levam `notificationId`). */
const scheduledNotificationIds = () =>
  t.run(async (ctx) => {
    const rows = await ctx.db.system.query("_scheduled_functions").collect();
    const ids: string[] = [];
    for (const r of rows) {
      if (r.state.kind !== "pending") continue;
      const a = (r.args?.[0] ?? {}) as Record<string, unknown>;
      if (typeof a.notificationId === "string") ids.push(a.notificationId);
    }
    return ids;
  });

const expectNoSecretsOfA = (value: unknown, s: Seed) => {
  const json = JSON.stringify(value);
  for (const secret of [...A_SECRETS, s.cA, s.lA, s.convA, s.hA, s.tA, s.campA]) expect(json).not.toContain(secret);
};

/** Aviso cru (como se tivesse sido gravado antes de o número trocar de responsável). */
const rawNotification = (s: Seed, memberId: Id<"teamMembers">, extra: Record<string, unknown>) =>
  t.run(async (ctx) =>
    await ctx.db.insert("notifications", {
      organizationId: s.organizationId, memberId, type: "new_message", title: "SEGREDO-DO-A mandou mensagem",
      createdAt: Date.now(), ...extra,
    } as any),
  );

describe("fan-outs reais", () => {
  test("inbound no número do A: aviso e Telegram só para o A; B nada", async () => {
    const s = await seed();
    await linkAll(s);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.lA, { assignedTo: s.A.memberId });
      await ctx.db.patch(s.convA, { assignedTo: s.A.memberId });
    });
    await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId: s.lA, channel: "whatsapp", channelConfigId: s.chA,
      content: "SEGREDO-MSG-A", externalId: "wamid-carteira-1",
    });
    const pendingIds = await scheduledNotificationIds();
    await drain();

    const ofA = await notificationsOf(s.A.memberId);
    expect(ofA.some((n) => n.type === "new_message" && n.conversationId === s.convA)).toBe(true);
    expect(await notificationsOf(s.B.memberId)).toEqual([]);
    expect(await notificationsOf(s.C.memberId)).toEqual([]);
    expect(telegramTo(CHAT_A).length).toBeGreaterThan(0);
    expect(telegramTo(CHAT_B)).toEqual([]);
    expectNoSecretsOfA(telegramTo(CHAT_B), s);
    // Nada agendado aponta para aviso do B (não existe nenhum).
    const bIds = new Set((await notificationsOf(s.B.memberId)).map((n) => n._id as string));
    expect(pendingIds.filter((id) => bIds.has(id))).toEqual([]);
  });

  test("repasse da IA sem destinatário (broadcast): admin, gerente e A; nunca B nem C", async () => {
    const s = await seed();
    await linkAll(s);
    const handoffId = await t.mutation(internal.handoffs.internalRequestHandoff, {
      leadId: s.lA, conversationId: s.convA, reason: "SEGREDO-HANDOFF-A pediu humano", suggestedActions: [],
      teamMemberId: s.aiId, origin: "ai_tool",
    });
    const scheduled = await scheduledNotificationIds();
    await drain();

    const recipients = (await t.run((ctx) => ctx.db.query("notifications").collect()))
      .filter((n) => n.handoffId === handoffId)
      .map((n) => n.memberId)
      .sort();
    expect(recipients).toEqual([s.admin.memberId, s.manager.memberId, s.A.memberId].sort());
    expect(await notificationsOf(s.B.memberId)).toEqual([]);
    expect(await notificationsOf(s.C.memberId)).toEqual([]);
    expect(telegramTo(CHAT_A).length).toBeGreaterThan(0);
    expect(telegramTo(CHAT_ADMIN).length).toBeGreaterThan(0);
    expect(telegramTo(CHAT_B)).toEqual([]);
    // Todo agendamento com aviso aponta para um aviso de admin/gerente/A.
    const allowed = new Set(
      (await t.run((ctx) => ctx.db.query("notifications").collect())).map((n) => n._id as string),
    );
    for (const id of scheduled) expect(allowed.has(id)).toBe(true);
  });

  test("repasse broadcast com o módulo desligado: B recebe como o admin", async () => {
    const s = await seed({ moduleOn: false });
    const handoffId = await t.mutation(internal.handoffs.internalRequestHandoff, {
      leadId: s.lA, conversationId: s.convA, reason: "pediu humano", suggestedActions: [], teamMemberId: s.aiId, origin: "ai_tool",
    });
    await drain();
    const recipients = (await t.run((ctx) => ctx.db.query("notifications").collect()))
      .filter((n) => n.handoffId === handoffId)
      .map((n) => n.memberId);
    expect(recipients).toEqual(expect.arrayContaining([s.admin.memberId, s.A.memberId, s.B.memberId, s.C.memberId]));
  });

  test("follow-up que precisou de gente (broadcast): admin, gerente e A; nunca B", async () => {
    const s = await seed();
    await linkAll(s);
    const followUpId = await t.run(async (ctx) => {
      const now = Date.now();
      const taskId = await ctx.db.insert("tasks", {
        organizationId: s.organizationId, title: "SEGREDO-TAREFA-A follow-up", type: "task", status: "pending",
        priority: "medium", assignedTo: s.aiId, createdBy: s.aiId, leadId: s.lA, createdAt: now, updatedAt: now,
      } as any);
      return await ctx.db.insert("aiFollowUps", {
        organizationId: s.organizationId, taskId, conversationId: s.convA, leadId: s.lA, agentMemberId: s.aiId,
        status: "scheduled", dueAt: now + 60_000, chainIndex: 0, deferrals: 0, createdAt: now, updatedAt: now,
      } as any);
    });
    await t.run(async (ctx) => {
      await resolveFollowUpOutcome(ctx, followUpId, { kind: "needs_human", reason: "max_attempts" });
    });
    await drain();
    const rows = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.type === "ai_followup_needs_human");
    expect(rows.map((n) => n.memberId).sort()).toEqual([s.admin.memberId, s.manager.memberId, s.A.memberId].sort());
    expect(await notificationsOf(s.B.memberId)).toEqual([]);
    expect(telegramTo(CHAT_B)).toEqual([]);
    expect(telegramTo(CHAT_A).length).toBeGreaterThan(0);
  });
});

describe("createNotification: filtro único", () => {
  test("cada assunto fora da carteira = null e nada gravado; o do próprio B passa", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, memberId: s.B.memberId, type: "new_message" as const, title: "x" };
    const hidden = await t.run(async (ctx) => [
      await createNotification(ctx, { ...base, conversationId: s.convA }),
      await createNotification(ctx, { ...base, type: "handoff_requested", handoffId: s.hA, conversationId: s.convA }),
      await createNotification(ctx, { ...base, type: "task_assigned", taskId: s.tA }),
      await createNotification(ctx, { ...base, type: "campaign_completed", campaignId: s.campA }),
      await createNotification(ctx, { ...base, type: "channel_session_lost", channelConfigId: s.chA }),
      await createNotification(ctx, { ...base, type: "lead_assigned", data: { leadId: s.lA } }),
    ]);
    expect(hidden).toEqual([null, null, null, null, null, null]);
    expect(await notificationsOf(s.B.memberId)).toEqual([]);

    const own = await t.run(async (ctx) => [
      await createNotification(ctx, { ...base, conversationId: s.convB }),
      await createNotification(ctx, { ...base, type: "handoff_requested", handoffId: s.hB, conversationId: s.convB }),
      await createNotification(ctx, { ...base, type: "task_assigned", taskId: s.tB }),
      await createNotification(ctx, { ...base, type: "campaign_completed", campaignId: s.campB }),
      await createNotification(ctx, { ...base, type: "channel_session_lost", channelConfigId: s.chB }),
      await createNotification(ctx, { ...base, type: "lead_assigned", data: { leadId: s.lB } }),
    ]);
    expect(own.every((id) => id !== null)).toBe(true);

    // Admin recebe o assunto do A; módulo desligado não filtra o B.
    const adminId = await t.run((ctx) => createNotification(ctx, { ...base, memberId: s.admin.memberId, conversationId: s.convA }));
    expect(adminId).not.toBeNull();
  });

  test("módulo desligado: B recebe aviso da conversa do A", async () => {
    const s = await seed({ moduleOn: false });
    const id = await t.run((ctx) =>
      createNotification(ctx, { organizationId: s.organizationId, memberId: s.B.memberId, type: "new_message", title: "x", conversationId: s.convA }),
    );
    expect(id).not.toBeNull();
  });

  test("agrupamento: aviso antigo do B numa conversa que saiu da carteira não é reaproveitado nem reenviado", async () => {
    const s = await seed();
    const old = await rawNotification(s, s.B.memberId, {
      conversationId: s.convA, coalesceKey: `new_message:${s.convA}`, data: { count: 1, coalescedSince: Date.now() },
    });
    const res = await t.run((ctx) =>
      createNotification(ctx, {
        organizationId: s.organizationId, memberId: s.B.memberId, type: "new_message", title: "SEGREDO-MSG-A",
        conversationId: s.convA, coalesce: { key: `new_message:${s.convA}`, increment: 1, telegramOnPatch: true },
      }),
    );
    expect(res).toBeNull();
    const row = await t.run((ctx) => ctx.db.get(old));
    expect(row?.data).toEqual({ count: 1, coalescedSince: expect.any(Number) });
    expect(JSON.stringify(row)).not.toContain("SEGREDO-MSG-A");
    expect(await scheduledNotificationIds()).toEqual([]);
  });
});

describe("sino, contadores, push e Telegram re-checam na leitura", () => {
  test("list/unreadCount/unreadSummary/unreadCountsByUser: B não vê nem conta o aviso que ficou fora da carteira", async () => {
    const s = await seed();
    await rawNotification(s, s.B.memberId, { conversationId: s.convA });
    await rawNotification(s, s.B.memberId, { type: "task_assigned", title: "SEGREDO-TAREFA-A", taskId: s.tA });
    const own = await rawNotification(s, s.B.memberId, { title: "CLIENTE-DO-B", conversationId: s.convB });

    const page = await as(s.B).query(api.notifications.list, {
      organizationId: s.organizationId, paginationOpts: { numItems: 20, cursor: null },
    });
    expect(page.page.map((n: { _id: string }) => n._id)).toEqual([own]);
    expectNoSecretsOfA(page, s);
    expect(JSON.stringify(page)).not.toContain("SEGREDO");
    expect(await as(s.B).query(api.notifications.unreadCount, { organizationId: s.organizationId })).toBe(1);
    const summary = await as(s.B).query(api.notifications.unreadSummary, { organizationId: s.organizationId });
    expect(JSON.stringify(summary)).not.toContain("SEGREDO");
    const byUser = await as(s.B).query(api.notifications.unreadCountsByUser, {});
    expect(byUser.find((r) => r.organizationId === s.organizationId)?.unread).toBe(1);
  });

  test("list com o módulo desligado: B vê os três", async () => {
    const s = await seed({ moduleOn: false });
    await rawNotification(s, s.B.memberId, { conversationId: s.convA });
    await rawNotification(s, s.B.memberId, { type: "task_assigned", taskId: s.tA });
    await rawNotification(s, s.B.memberId, { conversationId: s.convB });
    const page = await as(s.B).query(api.notifications.list, {
      organizationId: s.organizationId, paginationOpts: { numItems: 20, cursor: null },
    });
    expect(page.page).toHaveLength(3);
    expect(await as(s.B).query(api.notifications.unreadCount, { organizationId: s.organizationId })).toBe(3);
  });

  test("plano de push: aviso que ficou fora da carteira = gone; o visível sai", async () => {
    const s = await seed();
    const subId = await t.run((ctx) =>
      ctx.db.insert("pushSubscriptions", {
        userId: s.B.userId, endpoint: "https://push.example.test/b", p256dh: "p", auth: "a", platform: "android", createdAt: Date.now(),
      }),
    );
    const hidden = await rawNotification(s, s.B.memberId, { conversationId: s.convA });
    const visible = await rawNotification(s, s.B.memberId, { title: "CLIENTE-DO-B", conversationId: s.convB });
    const planHidden = await t.query(internal.push.internalGetPushSendPlan, { notificationId: hidden, subscriptionIds: [subId] });
    expect(planHidden).toEqual({ skip: "gone" });
    const planVisible = await t.query(internal.push.internalGetPushSendPlan, { notificationId: visible, subscriptionIds: [subId] });
    expect(planVisible.skip).toBeNull();
  });

  test("entrega no Telegram: aviso que ficou fora da carteira = null", async () => {
    const s = await seed();
    await linkTelegram(s, s.B, CHAT_B);
    const hidden = await rawNotification(s, s.B.memberId, { conversationId: s.convA });
    const visible = await rawNotification(s, s.B.memberId, { title: "CLIENTE-DO-B", conversationId: s.convB });
    const now = Date.now();
    expect(await t.query(internal.telegram.internalGetNotificationDelivery, { notificationId: hidden, now })).toBeNull();
    expect(await t.query(internal.telegram.internalGetNotificationDelivery, { notificationId: visible, now })).not.toBeNull();
  });
});
