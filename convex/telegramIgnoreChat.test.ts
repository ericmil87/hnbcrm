/// <reference types="vite/client" />
/**
 * PR3-B: botão "🚫 Tirar do CRM" do cartão do Telegram, em dois passos (verbo `ig`), pela porta única
 * `setChatIgnoredCore` como o membro HUMANO vinculado.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { handleTelegramCallback, IGNORE_CONFIRM_EXPIRED_COPY, IGNORE_CONFIRM_TTL_MS } from "./lib/telegramActions";
import { buildNotificationCard } from "./lib/telegramNotifications";
import { loadCardContext } from "./lib/telegramContext";
import { NOT_ALLOWED_ERROR, MODULE_OFF_ERROR } from "./lib/ignoredChatsOps";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
const PHONE = "5585988884321";
const NAME = "Marina Quintanilha";

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

async function seed(opts: { privateOn?: boolean; whoCan?: "owner" | "managers" | "anyAgent"; portfolio?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Tg",
      slug: `o-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { telegram: true, privateContacts: opts.privateOn !== false, ...(opts.portfolio ? { memberScope: true } : {}) },
        ...(opts.whoCan ? { privateContacts: { whoCan: opts.whoCan } } : {}),
      },
      createdAt: now,
      updatedAt: now,
    } as never);
    const member = async (name: string, role: "admin" | "agent" | "ai", chatId: number) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("telegramLinks", {
        organizationId, teamMemberId: memberId, userId, chatId, telegramUserId: chatId, status: "active",
        prefs: { relayAssignedConversations: true, mediaInbound: true },
        assistant: { mode: "suggest", suggestOnEvents: true, autoSendDelaySeconds: 15, autoAllowed: { instructAi: true, createTask: true, moveStage: true, acceptHandoff: true, replyCustomer: false } },
        reports: { enabled: true, morningHour: 8, eveningHour: 18 },
        linkedAt: now, lastSeenAt: now,
      });
      await ctx.db.insert("telegramChats", { chatId, telegramUserId: chatId, activeOrganizationId: organizationId, activeTeamMemberId: memberId, updatedAt: now });
      return memberId;
    };
    const admin = await member("Admin", "admin", 9001);
    const agent = await member("Ana", "agent", 9002);
    const robot = await member("Robo", "ai", 9003);
    const channelId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Zap", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "F", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Proposta enviada", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Marina", lastName: "Quintanilha", phone: PHONE, whatsappNumber: PHONE, tags: [], createdAt: now, updatedAt: now } as never);
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: NAME, contactId, boardId, stageId, value: 100, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    } as never);
    const conversationId = await ctx.db.insert("conversations", { organizationId, leadId, channel: "whatsapp", channelConfigId: channelId, status: "active", messageCount: 7, createdAt: now, updatedAt: now } as never);
    return { organizationId, admin, agent, robot, channelId, contactId, leadId, conversationId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const tap = (chatId: number, data: string, at?: number) =>
  t.run(async (ctx) => handleTelegramCallback(ctx, { chatId, messageId: 10, data, now: at ?? Date.now(), appBaseUrl: "https://app.test" }));
const asked = async (s: Seed, chatId = 9001) => await tap(chatId, `ig:${s.conversationId}`);
const confirmData = (r: Awaited<ReturnType<typeof tap>>) =>
  (r.edits[0]!.keyboard![0]![0] as { callback_data: string }).callback_data;
const state = async (s: Seed) =>
  await t.run(async (ctx) => ({
    rows: (await ctx.db.query("ignoredChats").collect()).length,
    conversation: await ctx.db.get(s.conversationId),
  }));

describe("cartão", () => {
  async function keyboardOf(s: Seed) {
    return await t.run(async (ctx) => {
      const notificationId = await ctx.db.insert("notifications", {
        organizationId: s.organizationId, memberId: s.admin, type: "new_message", title: "Nova mensagem", conversationId: s.conversationId, createdAt: Date.now(),
      } as never);
      const notification = (await ctx.db.get(notificationId))!;
      const context = (await loadCardContext(ctx.db, { organizationId: s.organizationId, now: Date.now(), appBaseUrl: "https://app.test", notification }))!;
      return JSON.stringify(buildNotificationCard({ notification: { ...notification, _id: notification._id }, context }).keyboard);
    });
  }
  test("o botão só aparece com o módulo ligado", async () => {
    const on = await seed();
    expect(await keyboardOf(on)).toContain(`ig:${on.conversationId}`);
    t = convexTest(schema, modules);
    const off = await seed({ privateOn: false });
    expect(await keyboardOf(off)).not.toContain("ig:");
  });
});

describe("dois passos", () => {
  test("toque pede confirmação (sem gravar nada, sem nome nem telefone); confirmar tira do CRM e fecha o cartão", async () => {
    const s = await seed();
    const first = await asked(s);
    expect(first.edits).toHaveLength(1);
    const text = first.edits[0].text;
    expect(text).toContain("Cerca de 7 mensagens");
    expect(text).toContain("Proposta enviada");
    expect(text).toContain("Não dá para desfazer");
    for (const needle of [NAME, "Marina", PHONE, "4321"]) expect(text).not.toContain(needle);
    expect(JSON.stringify(first.edits[0].keyboard)).toContain("Cancelar");
    expect(await state(s)).toMatchObject({ rows: 0 });
    expect((await state(s)).conversation!.archivedAt).toBeUndefined();

    const done = await tap(9001, confirmData(first));
    expect(done.edits[0].text).toContain("Tirada do CRM");
    expect(done.edits[0].keyboard).toEqual([]);
    expect((await state(s)).rows).toBe(1);
    expect((await state(s)).conversation!.archivedAt).toBeDefined();
    // Nada com nome/telefone foi gravado por este fluxo (auditoria/atividade/aviso).
    const texts = await t.run(async (ctx) =>
      JSON.stringify({ a: await ctx.db.query("auditLogs").collect(), n: await ctx.db.query("notifications").collect(), j: (await ctx.db.system.query("_scheduled_functions").collect()).map((x) => x.args) }),
    );
    for (const needle of [NAME, PHONE]) expect(texts).not.toContain(needle);
  });

  test("cancelar devolve o cartão e não tira ninguém", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.insert("telegramDeliveries", {
        organizationId: s.organizationId, linkId: (await ctx.db.query("telegramLinks").first())!._id, chatId: 9001, messageId: 10, kind: "relay",
        conversationId: s.conversationId, sentAt: Date.now(),
      } as never);
    });
    const cancel = await tap(9001, `ig:${s.conversationId}:x`);
    expect(cancel.edits).toHaveLength(1);
    expect(JSON.stringify(cancel.edits[0].keyboard)).toContain(`ig:${s.conversationId}`);
    expect((await state(s)).rows).toBe(0);
  });

  test("confirmação expirada: nada é gravado", async () => {
    const s = await seed();
    const first = await asked(s);
    const late = await tap(9001, confirmData(first), Date.now() + IGNORE_CONFIRM_TTL_MS + 120_000);
    expect(late.replies[0].text).toBe(IGNORE_CONFIRM_EXPIRED_COPY);
    expect((await state(s)).rows).toBe(0);
  });

  test("toque duplicado depois de confirmar: não repete (cartão fechado, uma linha só)", async () => {
    const s = await seed();
    const first = await asked(s);
    await tap(9001, confirmData(first));
    const again = await tap(9001, confirmData(first));
    expect(again.edits[0].text).toContain("já foi tirado");
    expect((await state(s)).rows).toBe(1);
    // Depois da limpeza a conversa não existe mais: o toque antigo só diz que não achou.
    vi.setSystemTime(Date.now() + 200_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const gone = await tap(9001, confirmData(first));
    expect(gone.replies[0].text).toContain("Não encontrei");
    expect(gone.edits).toEqual([]);
  });

  test("conversa que o toque não encontra / id inválido", async () => {
    const s = await seed();
    expect((await tap(9001, "ig:xxxxx")).replies[0].text).toContain("Não encontrei");
    expect((await tap(9001, `ig:${s.conversationId}:zz!`)).edits).toEqual([]);
  });
});

describe("recusas", () => {
  test("política: atendente que não é responsável pelo número vê o motivo e nada acontece", async () => {
    const s = await seed();
    const r = await asked(s, 9002);
    expect(r.edits).toEqual([]);
    expect(r.replies[0].text).toContain(NOT_ALLOWED_ERROR);
    expect((await state(s)).rows).toBe(0);
  });

  test("política managers: atendente recusado também no passo de confirmar (reconfere tudo)", async () => {
    const s = await seed();
    const first = await asked(s);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, privateContacts: { whoCan: "managers" } } });
    });
    const r = await tap(9002, confirmData(first));
    expect(r.replies[0].text).toContain(NOT_ALLOWED_ERROR);
    expect((await state(s)).rows).toBe(0);
  });

  test("módulo desligado: recusa com o motivo", async () => {
    const s = await seed({ privateOn: false });
    const r = await asked(s);
    expect(r.replies[0].text).toContain(MODULE_OFF_ERROR);
    expect((await state(s)).rows).toBe(0);
  });

  test("conta vinculada a membro de IA nunca tira do CRM", async () => {
    const s = await seed();
    const r = await asked(s, 9003);
    expect(r.edits).toEqual([]);
    const c = await tap(9003, `ig:${s.conversationId}:c${Math.floor(Date.now() / 60000).toString(36)}`);
    expect(c.edits).toEqual([]);
    expect((await state(s)).rows).toBe(0);
  });

  test("grupo não oferece", async () => {
    const s = await seed();
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { kind: "group" } as never));
    const r = await asked(s);
    expect(r.replies[0].text).toContain("Não encontrei");
  });
});

describe("Carteira e token adulterado", () => {
  test("Carteira ligada: conversa de colega (fora da carteira do restrito) responde 'não encontrei', nos dois passos", async () => {
    const s = await seed({ whoCan: "anyAgent", portfolio: true });
    const ask = await asked(s, 9002);
    expect(ask.edits).toEqual([]);
    expect(ask.replies[0].text).toContain("Não encontrei");
    const confirm = await tap(9002, `ig:${s.conversationId}:c${Math.floor(Date.now() / 60000).toString(36)}`);
    expect(confirm.edits).toEqual([]);
    expect(confirm.replies[0].text).toContain("Não encontrei");
    expect((await state(s)).rows).toBe(0);
    // Quem vê tudo (admin) continua pedindo normalmente.
    expect((await asked(s, 9001)).edits).toHaveLength(1);
  });

  test("tokens adulterados não gravam nada", async () => {
    const s = await seed();
    // Formato inválido (maiúsculas, tamanho): ignorado sem resposta.
    expect((await tap(9001, `ig:${s.conversationId}:cZZ`)).edits).toEqual([]);
    expect((await tap(9001, `ig:${s.conversationId}:c`)).edits).toEqual([]);
    expect((await tap(9001, `ig:${s.conversationId}:c12345678901`)).edits).toEqual([]);
    expect((await tap(9001, `ig:${s.conversationId}:q`)).edits).toEqual([]);
    // Minuto no futuro ou no passado remoto: tratado como expirado.
    const future = await tap(9001, `ig:${s.conversationId}:c${(Math.floor(Date.now() / 60000) + 100000).toString(36)}`);
    expect(future.replies[0].text).toBe(IGNORE_CONFIRM_EXPIRED_COPY);
    const old = await tap(9001, `ig:${s.conversationId}:c1`);
    expect(old.replies[0].text).toBe(IGNORE_CONFIRM_EXPIRED_COPY);
    // Conversa de OUTRA org: não encontrada.
    const foreign = await t.run(async (ctx) => {
      const org2 = await ctx.db.insert("organizations", { name: "O2", slug: "o2", settings: { timezone: "UTC", currency: "BRL" }, createdAt: 1, updatedAt: 1 } as never);
      const board = await ctx.db.insert("boards", { organizationId: org2, name: "F", color: "#000", isDefault: true, order: 0, createdAt: 1, updatedAt: 1 });
      const stage = await ctx.db.insert("stages", { organizationId: org2, boardId: board, name: "N", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: 1, updatedAt: 1 });
      const lead = await ctx.db.insert("leads", { organizationId: org2, title: "L", boardId: board, stageId: stage, value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: 1, createdAt: 1, updatedAt: 1 } as never);
      return await ctx.db.insert("conversations", { organizationId: org2, leadId: lead, channel: "whatsapp", status: "active", messageCount: 0, createdAt: 1, updatedAt: 1 } as never);
    });
    const r = await tap(9001, `ig:${foreign}:c${Math.floor(Date.now() / 60000).toString(36)}`);
    expect(r.replies[0].text).toContain("Não encontrei");
    expect((await state(s)).rows).toBe(0);
  });
});
