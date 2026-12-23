/// <reference types="vite/client" />
/** Preço com vigência: gravação (quem pode, validação, auditoria), leitura e o envio pela conversa. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2027, 0, 12);
const DAY = 24 * 60 * 60 * 1000;
const PROMO = { priceCents: 8000, startsAt: NOW - DAY, endsAt: NOW + DAY, label: "Semana" };

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
});

async function seed(opts: { catalog?: boolean; slug?: string } = {}) {
  const slug = opts.slug ?? "um";
  const s = await t.run(async (ctx) => {
    const at = { createdAt: NOW - DAY, updatedAt: NOW - DAY };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: opts.catalog ?? true } },
      ...at,
    });
    const userId = await ctx.db.insert("users", { email: `dona@${slug}.test` });
    const agentUserId = await ctx.db.insert("users", { email: `vendas@${slug}.test` });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Ana", role: "admin", type: "human", status: "active", ...at,
    });
    await ctx.db.insert("teamMembers", {
      organizationId, userId: agentUserId, name: "Beto", role: "agent", type: "human", status: "active", ...at,
    });
    const itemId = await ctx.db.insert("catalogItems", {
      organizationId, ...normalizeProduct({ code: "A", name: "Curso Azul", priceCents: 10000 }), ...at,
    });
    return { organizationId, userId, agentUserId, memberId, itemId };
  });
  return {
    ...s,
    admin: t.withIdentity({ subject: `${s.userId}|s1` }),
    agent: t.withIdentity({ subject: `${s.agentUserId}|s1` }),
  };
}

const read = <T extends { itemId: any }>(s: T) => t.run((ctx) => ctx.db.get(s.itemId as never)) as Promise<any>;

describe("setScheduledPrices", () => {
  test("substitui a lista, ordena, sobe updatedAt, audita e a lista vazia remove o campo", async () => {
    const s = await seed();
    const later = { priceCents: 12000, startsAt: NOW + 2 * DAY };
    await s.admin.mutation(api.catalogPrices.setScheduledPrices, { itemId: s.itemId, scheduledPrices: [later, PROMO] });
    expect(await read(s)).toMatchObject({ scheduledPrices: [PROMO, later], priceCents: 10000, updatedAt: NOW });

    await s.admin.mutation(api.catalogPrices.setScheduledPrices, { itemId: s.itemId, scheduledPrices: [] });
    expect(await read(s)).not.toHaveProperty("scheduledPrices");

    const logs = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({
      entityType: "catalogItem", entityId: s.itemId, action: "update", actorId: s.memberId,
      changes: { before: { scheduledPrices: [PROMO, later] }, after: { scheduledPrices: [] } },
    });
  });

  test("faixa sobreposta não grava nada", async () => {
    const s = await seed();
    await expect(
      s.admin.mutation(api.catalogPrices.setScheduledPrices, {
        itemId: s.itemId,
        scheduledPrices: [PROMO, { priceCents: 1, startsAt: NOW }],
      }),
    ).rejects.toThrow(/sobrep/);
    expect(await read(s)).not.toHaveProperty("scheduledPrices");
    expect(await t.run((ctx) => ctx.db.query("auditLogs").collect())).toEqual([]);
  });

  test("negações: sem sessão, sem permissão de edição, outra organização, item escondido e módulo desligado", async () => {
    const s = await seed();
    const other = await seed({ slug: "dois" });
    const args = { itemId: s.itemId, scheduledPrices: [PROMO] };
    const set = api.catalogPrices.setScheduledPrices;
    await expect(t.mutation(set, args)).rejects.toThrow(/Not authenticated/);
    await expect(s.agent.mutation(set, args)).rejects.toThrow(/não tem permissão para alterar este item/);
    await expect(other.admin.mutation(set, args)).rejects.toThrow(/Produto não encontrado/);

    await t.run((ctx) => ctx.db.patch(s.itemId, { visibility: "admins", scopeKey: "admins" }));
    await expect(s.agent.mutation(set, args)).rejects.toThrow(/Produto não encontrado/);

    const off = await seed({ slug: "tres", catalog: false });
    await expect(off.admin.mutation(set, { ...args, itemId: off.itemId })).rejects.toThrow(/Módulo não habilitado/);
    expect(await read(s)).not.toHaveProperty("scheduledPrices");
  });
});

describe("linhas da tela do catálogo", () => {
  test("a linha leva o preço base e as faixas; sem faixa, nada a mais; item escondido não aparece", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.itemId, { visibility: "team", scopeKey: "team" }));
    const rows = async () =>
      (await s.agent.query(api.catalog.listProductRows, { organizationId: s.organizationId, paginationOpts: { numItems: 10, cursor: null } })).page;
    expect((await rows())[0]).not.toHaveProperty("scheduledPrices");
    await s.admin.mutation(api.catalogPrices.setScheduledPrices, { itemId: s.itemId, scheduledPrices: [PROMO] });
    expect((await rows())[0]).toMatchObject({ priceCents: 10000, scheduledPrices: [PROMO] });
    await t.run((ctx) => ctx.db.patch(s.itemId, { visibility: "admins", scopeKey: "admins" }));
    expect(await rows()).toEqual([]);
  });
});

describe("getItemPricing", () => {
  test("base, faixas com situação, vigente e próxima mudança", async () => {
    const s = await seed();
    const past = { priceCents: 7000, startsAt: NOW - 10 * DAY, endsAt: NOW - 5 * DAY };
    const later = { priceCents: 12000, startsAt: NOW + 2 * DAY };
    await s.admin.mutation(api.catalogPrices.setScheduledPrices, { itemId: s.itemId, scheduledPrices: [past, PROMO, later] });
    expect(await s.agent.query(api.catalogPrices.getItemPricing, { itemId: s.itemId, now: NOW })).toEqual({
      basePriceCents: 10000,
      scheduledPrices: [
        { ...past, status: "ended" },
        { ...PROMO, status: "active" },
        { ...later, status: "upcoming" },
      ],
      current: { priceCents: 8000, compareAtPriceCents: 10000, source: "scheduled", label: "Semana", endsAt: PROMO.endsAt },
      nextChangeAt: PROMO.endsAt,
      canEdit: false,
    });
  });

  test("outra organização, item escondido e módulo desligado devolvem null; data inválida é recusada", async () => {
    const s = await seed();
    const other = await seed({ slug: "dois" });
    const off = await seed({ slug: "tres", catalog: false });
    const get = api.catalogPrices.getItemPricing;
    expect(await other.admin.query(get, { itemId: s.itemId, now: NOW })).toBeNull();
    expect(await off.admin.query(get, { itemId: off.itemId, now: NOW })).toBeNull();
    await expect(s.admin.query(get, { itemId: s.itemId, now: NaN })).rejects.toThrow(/Data inválida/);
    await t.run((ctx) => ctx.db.patch(s.itemId, { visibility: "admins", scopeKey: "admins" }));
    expect(await s.agent.query(get, { itemId: s.itemId, now: NOW })).toBeNull();
    expect(await s.admin.query(get, { itemId: s.itemId, now: NOW })).toMatchObject({ canEdit: true });
  });
});

describe("envio pela conversa", () => {
  test.each([
    ["vigente", PROMO, "• Curso Azul por R$ 80,00 (de R$ 100,00)"],
    ["vencida", { ...PROMO, endsAt: NOW }, "• Curso Azul por R$ 100,00"],
  ])("faixa %s", async (_name, range, expected) => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.itemId, { scheduledPrices: [range] }));
    const conversationId = await t.run(async (ctx) => {
      const at = { createdAt: NOW, updatedAt: NOW };
      const organizationId = s.organizationId;
      const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...at });
      const stageId = await ctx.db.insert("stages", {
        organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, ...at,
      });
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], ...at });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: "Cliente", contactId, boardId, stageId, assignedTo: s.memberId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, ...at,
      });
      return await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "internal", status: "active", lastInboundAt: NOW, messageCount: 0, ...at,
      });
    });
    await s.admin.action(api.catalogSend.sendProducts, { conversationId, items: [{ productId: s.itemId }] });
    const sent = await t.run((ctx) => ctx.db.query("messages").collect());
    expect(sent.map((m) => m.content)).toEqual([expected]);
  });
});
