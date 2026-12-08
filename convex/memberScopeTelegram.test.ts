/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — Telegram. Comandos (/repasses, /tarefas,
 * /leads, /foco, paginação `pg:`), toques em cartões antigos (resposta igual à do registro que
 * sumiu), relatório (/hoje) e Reconectar só no número dele. Vínculos montados como nos demais
 * `telegram*.test.ts`; `fetch` sempre stubado, token falso. Módulo desligado = B igual ao admin.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildSearchText } from "./lib/searchText";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const FAKE_TOKEN = "123456:FAKE-TOKEN-carteira-tg";
const SECRET = "fake-telegram-webhook-secret-carteira";
const APP = "https://app.example.test";
const CHAT_ADMIN = 9201;
const CHAT_A = 9202;
const CHAT_B = 9203;

type Call = { method: string; body: Record<string, any> };
let calls: Call[];
let nextMessageId: number;
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T15:00:00Z"));
  vi.stubEnv("TELEGRAM_BOT_TOKEN", FAKE_TOKEN);
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("TELEGRAM_BOT_USERNAME", "hnbcrm_test_bot");
  vi.stubEnv("APP_URL", APP);
  calls = [];
  nextMessageId = 800;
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
const toChat = (chatId: number) => calls.filter((c) => c.body.chat_id === chatId);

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
    // Repasse da IA sem destinatário (broadcast) na conversa do A: no nível "own" do inbox, sem a
    // carteira, B o veria em /repasses.
    const hBcastA = await ctx.db.insert("handoffs", {
      organizationId, leadId: lA, conversationId: convA, fromMemberId: aiId, reason: "SEGREDO-HANDOFF-A broadcast",
      summary: "SEGREDO-HANDOFF-A resumo", suggestedActions: [], origin: "ai_tool", status: "pending", createdAt: now,
    });
    // Repasse que deixou de existir (para comparar a resposta com a do repasse escondido).
    const hGone = await ctx.db.insert("handoffs", {
      organizationId, leadId: lB, conversationId: convB, fromMemberId: aiId, reason: "x", suggestedActions: [],
      origin: "ai_tool", status: "pending", createdAt: now,
    });
    await ctx.db.delete(hGone);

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
    await ctx.db.insert("messages", {
      organizationId, conversationId: convA, leadId: lA, direction: "inbound", senderType: "contact",
      content: "SEGREDO-MSG-A", contentType: "text", isInternal: false, createdAt: now,
    });
    const campB = await campaign("CAMP-DO-B", chB);

    return {
      organizationId, admin, manager, A, B, C, aiId, chA, chB, boardId, stageId,
      cA, lA, convA, cB, lB, convB, hA, hB, hBcastA, hGone, tA, tB, campA, campB,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type M = { userId: Id<"users">; memberId: Id<"teamMembers"> };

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
      reports: { enabled: true, morningHour: 8, eveningHour: 18 },
      linkedAt: now, lastSeenAt: now,
    });
    await ctx.db.insert("telegramChats", {
      chatId, telegramUserId: chatId, activeOrganizationId: s.organizationId, activeTeamMemberId: m.memberId, updatedAt: now,
    });
    return linkId;
  });
}
const setPerms = (m: M, permissions: Record<string, string>) =>
  t.run((ctx) =>
    ctx.db.patch(m.memberId, {
      permissions: {
        leads: "edit_own", contacts: "edit", inbox: "reply", tasks: "edit_own", reports: "view", team: "none",
        settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view", agenda: "edit", ...permissions,
      },
    } as any),
  );

let updateSeq = 9000;
async function post(update: unknown): Promise<string> {
  const res = await t.fetch("/webhooks/telegram/platform", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": SECRET },
    body: JSON.stringify(update),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  await drain();
  return text;
}
const say = (chatId: number, text: string) =>
  post({
    update_id: updateSeq++,
    message: { message_id: updateSeq, date: 1, chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Eric" }, text },
  });
const tap = (chatId: number, messageId: number, data: string) =>
  post({
    update_id: updateSeq++,
    callback_query: {
      id: "cbq-fixed", from: { id: chatId, first_name: "Eric" },
      message: { message_id: messageId, date: 1, chat: { id: chatId, type: "private" } }, data,
    },
  });

/** O que o chat recebeu (mensagens, edições, acks) a partir de agora, e o corpo da resposta do webhook. */
async function observe(chatId: number, run: () => Promise<string>) {
  const from = calls.length;
  const response = await run();
  const out = calls.slice(from).filter((c) => c.body.chat_id === chatId || c.method === "answerCallbackQuery");
  return { response, out };
}
const stripIds = (v: unknown, ids: string[]) => {
  let json = JSON.stringify(v);
  for (const id of ids) json = json.split(id).join("<ID>");
  return json.replace(/"message_id":\d+/g, '"message_id":0');
};

const expectNoSecretsOfA = (value: unknown, s: Seed) => {
  const json = JSON.stringify(value);
  for (const secret of [...A_SECRETS, s.cA, s.lA, s.convA, s.hA, s.hBcastA, s.tA]) expect(json).not.toContain(secret);
};

describe("comandos como B", () => {
  test("/repasses, /tarefas, /leads (nível da org), /foco e pg: não mostram nada do A", async () => {
    const s = await seed();
    await setPerms(s.B, { leads: "edit_all" });
    await linkTelegram(s, s.B, CHAT_B);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.lB, { assignedTo: s.B.memberId });
      await ctx.db.patch(s.convB, { assignedTo: s.B.memberId });
    });
    for (const cmd of ["/repasses", "/tarefas", "/leads", "/foco", "/hoje"]) await say(CHAT_B, cmd);
    await tap(CHAT_B, 800, "pg:leads:10");
    await tap(CHAT_B, 800, "pg:repasses:1");
    await tap(CHAT_B, 800, "pg:tarefas:10");
    const out = toChat(CHAT_B);
    expect(out.length).toBeGreaterThan(0);
    expectNoSecretsOfA(out, s);
    const all = JSON.stringify(out);
    expect(all).toContain("LEAD-DO-B");
    expect(all).toContain("TAREFA-DO-B");
  });

  test("admin vê o repasse broadcast e o lead do A; módulo desligado = B também", async () => {
    const s = await seed();
    await linkTelegram(s, s.admin, CHAT_ADMIN);
    await say(CHAT_ADMIN, "/repasses");
    await say(CHAT_ADMIN, "/leads");
    const admin = JSON.stringify(toChat(CHAT_ADMIN));
    expect(admin).toContain("SEGREDO-HANDOFF-A");
    expect(admin).toContain("LEAD-DO-A");

    t = convexTest(schema, modules);
    calls = [];
    const off = await seed({ moduleOn: false });
    await setPerms(off.B, { leads: "edit_all" });
    await linkTelegram(off, off.B, CHAT_B);
    await say(CHAT_B, "/repasses");
    await say(CHAT_B, "/leads");
    const b = JSON.stringify(toChat(CHAT_B));
    expect(b).toContain("SEGREDO-HANDOFF-A");
    expect(b).toContain("LEAD-DO-A");
  });
});

describe("toques em cartões antigos", () => {
  test("aceitar repasse do A, focar a conversa do A, concluir tarefa do A: resposta igual à do registro que sumiu, nada muda", async () => {
    const s = await seed();
    await linkTelegram(s, s.B, CHAT_B);
    const hidden = await observe(CHAT_B, () => tap(CHAT_B, 801, `ah:${s.hBcastA}`));
    const gone = await observe(CHAT_B, () => tap(CHAT_B, 801, `ah:${s.hGone}`));
    expect(gone.out.length).toBeGreaterThan(0);
    expect(stripIds(hidden, [s.hBcastA])).toEqual(stripIds(gone, [s.hGone]));
    expectNoSecretsOfA(hidden, s);
    expect((await t.run((ctx) => ctx.db.get(s.hBcastA)))?.status).toBe("pending");

    const focusHidden = await observe(CHAT_B, () => tap(CHAT_B, 802, `fc:${s.convA}`));
    expectNoSecretsOfA(focusHidden, s);
    expect(JSON.stringify(focusHidden.out)).toContain("Não encontrei essa conversa");
    const chat = await t.run((ctx) => ctx.db.query("telegramChats").withIndex("by_chat_id", (q) => q.eq("chatId", CHAT_B)).first());
    expect(chat?.focus).toBeUndefined();

    // Instruir a IA numa conversa do A (cartão antigo): igual a uma conversa que não existe mais.
    const goneConv = await t.run(async (ctx) => {
      const id = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.lB, channel: "whatsapp", channelConfigId: s.chB, status: "active",
        messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.delete(id);
      return id;
    });
    const iaHidden = await observe(CHAT_B, () => tap(CHAT_B, 803, `ia:${s.convA}`));
    const iaGone = await observe(CHAT_B, () => tap(CHAT_B, 803, `ia:${goneConv}`));
    expect(iaGone.out.length).toBeGreaterThan(0);
    expect(stripIds(iaHidden, [s.convA])).toEqual(stripIds(iaGone, [goneConv]));
    expectNoSecretsOfA(iaHidden, s);
  });

  test("A aceita o repasse broadcast pelo cartão", async () => {
    const s = await seed();
    await linkTelegram(s, s.A, CHAT_A);
    await tap(CHAT_A, 801, `ah:${s.hBcastA}`);
    expect((await t.run((ctx) => ctx.db.get(s.hBcastA)))?.status).toBe("accepted");
  });

  test("Reconectar: número do A = mesma resposta de número inexistente; nada é gravado", async () => {
    const s = await seed();
    await setPerms(s.B, { settings: "manage" });
    await linkTelegram(s, s.B, CHAT_B);
    const goneCh = await t.run(async (ctx) => {
      const id = await ctx.db.insert("channelConfigs", {
        organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "x", status: "active",
        ownerMemberIds: [s.B.memberId], createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.delete(id);
      return id;
    });
    const hidden = await observe(CHAT_B, () => tap(CHAT_B, 804, `rc:${s.chA}`));
    const gone = await observe(CHAT_B, () => tap(CHAT_B, 804, `rc:${goneCh}`));
    expect(gone.out.length).toBeGreaterThan(0);
    expect(stripIds(hidden, [s.chA])).toEqual(stripIds(gone, [goneCh]));
    expect(await t.run((ctx) => ctx.db.query("telegramReconnects").collect())).toEqual([]);
  });
});
