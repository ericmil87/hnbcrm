/// <reference types="vite/client" />
/**
 * Catálogo × Carteira por responsável (módulo `memberScope`): o pedido segue a conversa dele.
 *
 * Dois atendentes restritos, cada um com seu número: B nunca lê, conta nem altera o pedido do
 * cliente de A (lista, detalhe, cartão da conversa, ficha do lead e do contato, separação,
 * conclusão, envio de produtos). O resumo de vendas, que soma a org inteira, não vai ao restrito.
 * Admin vê tudo; com o módulo desligado, B vê o que o admin vê.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 24 * 60 * 60 * 1000;

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const FULL = {
  leads: "full", contacts: "edit", inbox: "reply", tasks: "edit_own", reports: "view",
  team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view",
} as const;

async function seed(opts: { scopeOn?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja",
      slug: `loja-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { catalog: true, memberScope: opts.scopeOn ?? true },
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        ...(role === "agent" ? { permissions: FULL } : {}),
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const A = await mk("AtendenteA", "agent");
    const B = await mk("AtendenteB", "agent");
    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [owner], createdAt: now, updatedAt: now,
      });
    const chA = await channel("Número A", A.memberId);
    const chB = await channel("Número B", B.memberId);
    const productId = await ctx.db.insert("catalogItems", {
      organizationId, scopeKey: "team", code: "P1", name: "Perfume Noite", aliases: [], tags: [], priceCents: 15000, availability: "available",
      visible: true, imageUrls: [], attributes: [], variants: [], sortName: "perfume noite",
      searchText: "p1 perfume noite", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const customer = async (firstName: string, phone: string, channelConfigId: Id<"channelConfigs">) => {
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName, phone, tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: firstName, contactId, boardId, stageId, channelConfigId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", messageCount: 0, createdAt: now, updatedAt: now,
      });
      const orderId = await ctx.db.insert("catalogOrders", {
        organizationId, conversationId, leadId,
        items: [{ code: "P1", quantity: 2, name: "Perfume Noite", unitPriceCents: 15000 }],
        delivery: true, summaryText: "Seu pedido:\n2x Perfume Noite: R$ 300,00", totalCents: 30000,
        status: "sent", createdAt: now, updatedAt: now,
      });
      return { contactId, leadId, conversationId, orderId };
    };
    const ofA = await customer("ClienteDoA", "5511999990001", chA);
    const ofB = await customer("ClienteDoB", "5511999990002", chB);
    return { organizationId, admin, A, B, ofA, ofB, productId };
  });
}

const as = (who: { userId: Id<"users"> }) => t.withIdentity({ subject: `${who.userId}|s1` });
const period = () => ({ from: Date.now() - 7 * DAY, to: Date.now() + 60_000, now: Date.now() });
const page = { numItems: 20, cursor: null };

describe("pedidos seguem a carteira", () => {
  test("lista, detalhe e cartão da conversa: B só vê o pedido do cliente dele", async () => {
    const s = await seed();
    const list = async (who: { userId: Id<"users"> }) =>
      (
        await as(who).query(api.catalogOrders.listOrders, {
          organizationId: s.organizationId, filter: "all", ...period(), paginationOpts: page,
        })
      ).page.map((row) => row.orderId);

    expect(await list(s.B)).toEqual([s.ofB.orderId]);
    expect(await list(s.A)).toEqual([s.ofA.orderId]);
    expect((await list(s.admin)).sort()).toEqual([s.ofA.orderId, s.ofB.orderId].sort());

    expect(await as(s.B).query(api.catalogOrders.getOrderDetail, { orderId: s.ofA.orderId, now: Date.now() })).toBeNull();
    expect(await as(s.A).query(api.catalogOrders.getOrderDetail, { orderId: s.ofA.orderId, now: Date.now() })).not.toBeNull();
    expect(await as(s.B).query(api.catalogOrders.getForConversation, { conversationId: s.ofA.conversationId })).toBeNull();
    expect(await as(s.A).query(api.catalogOrders.getForConversation, { conversationId: s.ofA.conversationId })).not.toBeNull();
  });

  test("ficha do lead e do contato: nada do cliente de outra carteira", async () => {
    const s = await seed();
    const now = Date.now();
    expect(await as(s.B).query(api.catalogOrders.listForLead, { leadId: s.ofA.leadId, now })).toEqual([]);
    expect(await as(s.B).query(api.catalogOrders.listForContact, { contactId: s.ofA.contactId, now })).toEqual([]);
    expect(await as(s.A).query(api.catalogOrders.listForLead, { leadId: s.ofA.leadId, now })).toHaveLength(1);
    expect(await as(s.A).query(api.catalogOrders.listForContact, { contactId: s.ofA.contactId, now })).toHaveLength(1);
  });

  test("resumo de vendas (números da org inteira) não vai ao restrito", async () => {
    const s = await seed();
    expect(await as(s.B).query(api.catalogOrders.getSalesSummary, { organizationId: s.organizationId, ...period() })).toBeNull();
    expect(await as(s.admin).query(api.catalogOrders.getSalesSummary, { organizationId: s.organizationId, ...period() })).not.toBeNull();
  });

  test("B não conclui, não descarta nem separa o pedido de A; nada é gravado", async () => {
    const s = await seed();
    await expect(
      as(s.B).mutation(api.catalogOrders.finishOrder, { orderId: s.ofA.orderId, status: "closed" }),
    ).rejects.toThrow("Pedido não encontrado");
    await expect(
      as(s.B).mutation(api.catalogOrders.finishOrder, { orderId: s.ofA.orderId, status: "discarded" }),
    ).rejects.toThrow("Pedido não encontrado");
    const detail = (await as(s.A).query(api.catalogOrders.getOrderDetail, { orderId: s.ofA.orderId, now: Date.now() }))!;
    await expect(
      as(s.B).mutation(api.catalogOrders.setItemPicked, { orderId: s.ofA.orderId, key: detail.items[0].key, picked: true }),
    ).rejects.toThrow("Pedido não encontrado");
    const after = await t.run(async (ctx) => ({
      order: await ctx.db.get(s.ofA.orderId),
      audits: await ctx.db.query("auditLogs").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.organizationId)).take(10),
    }));
    expect(after.order?.status).toBe("sent");
    expect(after.order?.picking ?? []).toEqual([]);
    expect(after.audits).toEqual([]);

    // O responsável segue podendo concluir.
    await as(s.A).mutation(api.catalogOrders.finishOrder, { orderId: s.ofA.orderId, status: "closed" });
    expect((await t.run((ctx) => ctx.db.get(s.ofA.orderId)))?.status).toBe("closed");
  });

  test("B não envia produtos pela conversa do cliente de A", async () => {
    const s = await seed();
    await expect(
      as(s.B).action(api.catalogSend.sendProducts, {
        conversationId: s.ofA.conversationId,
        items: [{ productId: s.productId }],
      }),
    ).rejects.toThrow("Conversa não encontrada");
    const messages = await t.run(async (ctx) =>
      ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", s.ofA.conversationId)).take(5),
    );
    expect(messages).toEqual([]);
  });

  test("módulo desligado: o restrito vê o que o admin vê", async () => {
    const s = await seed({ scopeOn: false });
    const rows = await as(s.B).query(api.catalogOrders.listOrders, {
      organizationId: s.organizationId, filter: "all", ...period(), paginationOpts: page,
    });
    expect(rows.page).toHaveLength(2);
    expect(await as(s.B).query(api.catalogOrders.getOrderDetail, { orderId: s.ofA.orderId, now: Date.now() })).not.toBeNull();
    expect(await as(s.B).query(api.catalogOrders.getSalesSummary, { organizationId: s.organizationId, ...period() })).not.toBeNull();
  });
});
