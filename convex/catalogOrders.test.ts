/// <reference types="vite/client" />
/**
 * Pedidos para a equipe: lista, detalhe, resumo de vendas, histórico por lead e
 * contato, separação e conclusão que marca o lead como ganho.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { ORDER_IDLE_MS } from "./lib/catalogOrderStore";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-02T15:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type Item = { code: string; variant?: string; quantity: number; name?: string; unitPriceCents?: number };

async function seed(t: TestConvex<typeof schema>, opts: { catalog?: boolean; wonStage?: boolean; webhook?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Perfumaria",
      slug: "perfumaria",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: opts.catalog ?? true } },
      createdAt: now,
      updatedAt: now,
    });
    const member = async (name: string, role: "admin" | "agent", permissions?: Record<string, string>) => {
      const userId = await ctx.db.insert("users", { email: `${name}@loja.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        ...(permissions ? { permissions: permissions as never } : {}),
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await member("Ana", "admin");
    const seller = await member("Bia", "agent");
    const limited = await member("Caio", "agent", { ...DEFAULT_PERMISSIONS.agent, inbox: "view_own", reports: "none" });
    await ctx.db.insert("catalogItems", {
      organizationId, scopeKey: "team", code: "P1", name: "Perfume Noite", aliases: [], tags: [], priceCents: 15000, availability: "available",
      visible: true, imageUrls: ["https://img.test/p1.jpg"], attributes: [], variants: [], sortName: "perfume noite",
      searchText: "p1 perfume noite", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    if (opts.wonStage ?? true) {
      await ctx.db.insert("stages", {
        organizationId, boardId, name: "Ganho", color: "#22c55e", order: 1, isClosedWon: true, isClosedLost: false, createdAt: now, updatedAt: now,
      });
    }
    if (opts.webhook) {
      await ctx.db.insert("webhooks", {
        organizationId, name: "Teste", url: "https://example.test/hook", events: ["*"], secret: "segredo-de-teste", isActive: true, createdAt: now,
      });
    }
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Maria", lastName: "Silva", phone: "5511900000000", tags: [], createdAt: now, updatedAt: now,
    });
    const newLead = async (title: string) =>
      await ctx.db.insert("leads", {
        organizationId, title, contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
    const leadId = await newLead("Maria");
    const otherLeadId = await newLead("Maria (2)");
    const newConversation = async (lead: Id<"leads">) =>
      await ctx.db.insert("conversations", {
        organizationId, leadId: lead, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
      });
    return {
      organizationId, admin, seller, limited, leadId, otherLeadId, contactId,
      conversationId: await newConversation(leadId),
      otherConversationId: await newConversation(otherLeadId),
    };
  });
}

type Seed = Awaited<ReturnType<typeof seed>>;

async function order(
  t: TestConvex<typeof schema>,
  s: Seed,
  status: "open" | "sent" | "closed" | "discarded",
  opts: { items?: Item[]; totalCents?: number; updatedAt?: number; conversationId?: Id<"conversations">; leadId?: Id<"leads"> } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("catalogOrders", {
      organizationId: s.organizationId,
      conversationId: opts.conversationId ?? s.conversationId,
      leadId: opts.leadId ?? s.leadId,
      items: opts.items ?? [{ code: "P1", quantity: 2, name: "Perfume Noite", unitPriceCents: 15000 }],
      delivery: true,
      summaryText: "Seu pedido:\n2x Perfume Noite: R$ 300,00",
      totalCents: opts.totalCents ?? 30000,
      status,
      createdAt: now,
      updatedAt: opts.updatedAt ?? now,
    });
  });
}

const as = (t: TestConvex<typeof schema>, who: { userId: Id<"users"> }) => t.withIdentity({ subject: `${who.userId}|s1` });
const period = () => ({ from: Date.now() - 7 * DAY, to: Date.now() + 60_000, now: Date.now() });
const page = { numItems: 20, cursor: null };

describe("lista e detalhe", () => {
  test("filtra por situação e período; abandonado é o aberto parado há 24 h", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await order(t, s, "closed");
    await order(t, s, "sent");
    await order(t, s, "open");
    await order(t, s, "open", { updatedAt: Date.now() - ORDER_IDLE_MS - 1 });
    await order(t, s, "discarded");
    const list = (filter: "all" | "sold" | "with_team" | "building" | "abandoned" | "discarded") =>
      as(t, s.seller).query(api.catalogOrders.listOrders, { organizationId: s.organizationId, filter, ...period(), paginationOpts: page });
    expect((await list("all")).page).toHaveLength(5);
    expect((await list("sold")).page.map((r) => r.displayStatus)).toEqual(["sold"]);
    expect((await list("with_team")).page.map((r) => r.displayStatus)).toEqual(["with_team"]);
    expect((await list("building")).page.map((r) => r.displayStatus)).toEqual(["building"]);
    expect((await list("abandoned")).page.map((r) => r.displayStatus)).toEqual(["abandoned"]);
    const sold = (await list("sold")).page[0];
    expect(sold).toMatchObject({ customer: "Maria Silva", leadTitle: "Maria", units: 2, totalCents: 30000 });
  });

  test("detalhe traz itens com foto, preço do momento e quem pode agir", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const orderId = await order(t, s, "sent", {
      items: [
        { code: "P1", quantity: 2, name: "Perfume Noite", unitPriceCents: 15000 },
        { code: "P1", variant: "Antigo", quantity: 1 }, // pedido antigo: sem a foto do preço
      ],
    });
    const detail = (await as(t, s.seller).query(api.catalogOrders.getOrderDetail, { orderId, now: Date.now() }))!;
    expect(detail.displayStatus).toBe("with_team");
    expect(detail.customer).toBe("Maria Silva");
    expect(detail.items).toEqual([
      { key: "P1|", code: "P1", name: "Perfume Noite", quantity: 2, unitPriceCents: 15000, imageUrl: "https://img.test/p1.jpg" },
      { key: "P1|Antigo", code: "P1", name: "Perfume Noite", variant: "Antigo", quantity: 1, imageUrl: "https://img.test/p1.jpg" },
    ]);
    expect(detail).toMatchObject({ canFinish: true, canPick: true, pickedCount: 0, leadWon: false, currency: "BRL" });
  });

  test("sem permissão, de outra organização ou com o módulo desligado: nada aparece", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const orderId = await order(t, s, "closed");
    const other = await seed(t);
    const args = { organizationId: s.organizationId, filter: "all" as const, ...period(), paginationOpts: page };
    expect((await as(t, s.limited).query(api.catalogOrders.listOrders, args)).page).toEqual([]);
    expect(await as(t, s.limited).query(api.catalogOrders.getOrderDetail, { orderId, now: Date.now() })).toBeNull();
    expect(await as(t, other.admin).query(api.catalogOrders.getOrderDetail, { orderId, now: Date.now() })).toBeNull();
    expect((await as(t, other.admin).query(api.catalogOrders.listOrders, args)).page).toEqual([]);
    expect(await as(t, s.limited).query(api.catalogOrders.getSalesSummary, { organizationId: s.organizationId, ...period() })).toBeNull();

    const off = convexTest(schema, modules);
    const sOff = await seed(off, { catalog: false });
    const offOrder = await order(off, sOff, "closed");
    expect(await as(off, sOff.admin).query(api.catalogOrders.getOrderDetail, { orderId: offOrder, now: Date.now() })).toBeNull();
    expect(await as(off, sOff.admin).query(api.catalogOrders.getSalesSummary, { organizationId: sOff.organizationId, ...period() })).toBeNull();
  });
});

describe("resumo de vendas", () => {
  test("vendido no período, ticket médio, mais vendidos e conversão dos montados", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await order(t, s, "closed", { totalCents: 30000 });
    await order(t, s, "closed", { totalCents: 15000, items: [{ code: "P1", quantity: 1, name: "Perfume Noite", unitPriceCents: 15000 }] });
    await order(t, s, "discarded");
    await order(t, s, "open");
    const summary = (await as(t, s.admin).query(api.catalogOrders.getSalesSummary, { organizationId: s.organizationId, ...period() }))!;
    expect(summary).toMatchObject({
      soldCents: 45000, soldCount: 2, averageCents: 22500, created: 4, createdSold: 2, discarded: 1, building: 1, partial: false,
    });
    expect(summary.topProducts).toEqual([{ code: "P1", name: "Perfume Noite", quantity: 3, cents: 45000 }]);
  });
});

describe("ficha do lead e do contato", () => {
  test("lead vê os seus; contato junta os de todos os leads dele; pedido vazio não aparece", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await order(t, s, "closed");
    await order(t, s, "open", { items: [], totalCents: 0 });
    await order(t, s, "sent", { leadId: s.otherLeadId, conversationId: s.otherConversationId });
    const now = Date.now();
    expect(await as(t, s.seller).query(api.catalogOrders.listForLead, { leadId: s.leadId, now })).toHaveLength(1);
    expect(await as(t, s.seller).query(api.catalogOrders.listForContact, { contactId: s.contactId, now })).toHaveLength(2);
    expect(await as(t, s.limited).query(api.catalogOrders.listForContact, { contactId: s.contactId, now })).toEqual([]);
  });
});

describe("conclusão", () => {
  test("concluir marcando ganho leva o lead à etapa de ganho com o total do pedido e avisa o webhook", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { webhook: true });
    const orderId = await order(t, s, "sent", { totalCents: 30000 });
    const result = await as(t, s.seller).mutation(api.catalogOrders.finishOrder, { orderId, status: "closed", markLeadWon: true });
    expect(result).toEqual({ leadWon: true });
    const { lead, stored, scheduled } = await t.run(async (ctx) => ({
      lead: (await ctx.db.get(s.leadId))!,
      stored: (await ctx.db.get(orderId))!,
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));
    expect(lead.closedType).toBe("won");
    expect(lead.value).toBe(300);
    expect(stored.status).toBe("closed");
    const events = scheduled.map((job) => (job.args[0] as { event?: string }).event);
    expect(events).toContain("order.completed");
    expect(events).toContain("lead.won");
    await cancelPendingJobs(t);
  });

  test("sem marcar, lead já ganho ou funil sem etapa de ganho: o pedido conclui e o lead fica", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { wonStage: false });
    const first = await order(t, s, "sent");
    expect(await as(t, s.seller).mutation(api.catalogOrders.finishOrder, { orderId: first, status: "closed" })).toEqual({ leadWon: false });
    const second = await order(t, s, "sent");
    expect(
      await as(t, s.seller).mutation(api.catalogOrders.finishOrder, { orderId: second, status: "closed", markLeadWon: true }),
    ).toEqual({ leadWon: false, reason: "no_won_stage" });
    const lead = await t.run(async (ctx) => (await ctx.db.get(s.leadId))!);
    expect(lead.closedType).toBeUndefined();
    // Já concluído: não muda de novo.
    expect(await as(t, s.seller).mutation(api.catalogOrders.finishOrder, { orderId: second, status: "discarded" })).toBeNull();

    const won = convexTest(schema, modules);
    const sWon = await seed(won);
    await won.run(async (ctx) => ctx.db.patch(sWon.leadId, { closedType: "won" }));
    const third = await order(won, sWon, "sent");
    expect(
      await as(won, sWon.seller).mutation(api.catalogOrders.finishOrder, { orderId: third, status: "closed", markLeadWon: true }),
    ).toEqual({ leadWon: false, reason: "already_won" });
  });

  test("quem só vê a conversa não conclui", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const orderId = await order(t, s, "sent");
    await expect(as(t, s.limited).mutation(api.catalogOrders.finishOrder, { orderId, status: "closed" })).rejects.toThrow();
  });
});

describe("conclusão: permissão sobre o lead e módulo", () => {
  /** Membro que responde conversas, com o nível de leads pedido. */
  async function memberWithLeads(t: TestConvex<typeof schema>, s: Seed, leads: string, role: "manager" | "agent" = "agent") {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const userId = await ctx.db.insert("users", { email: `${role}-${leads}@loja.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId, name: "Duda", role, type: "human", status: "active",
        permissions: { ...DEFAULT_PERMISSIONS[role], inbox: "reply", leads } as never,
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    });
  }

  test.each([
    { name: "leads:view_own no lead de outra pessoa", leads: "view_own", role: "agent" as const, owner: "outro" },
    { name: "leads:view_own no próprio lead", leads: "view_own", role: "agent" as const, owner: "eu" },
    { name: "gerente rebaixado a edit_own no lead de outra pessoa", leads: "edit_own", role: "manager" as const, owner: "outro" },
  ])("$name: o pedido conclui, o lead não é movido", async ({ leads, role, owner }) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { webhook: true });
    const who = await memberWithLeads(t, s, leads, role);
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: owner === "eu" ? who.memberId : s.admin.memberId }));
    const before = await t.run(async (ctx) => (await ctx.db.get(s.leadId))!);
    const orderId = await order(t, s, "sent");
    const result = await as(t, who).mutation(api.catalogOrders.finishOrder, { orderId, status: "closed", markLeadWon: true });
    expect(result).toEqual({ leadWon: false, reason: "sem_permissao_lead" });
    const after = await t.run(async (ctx) => ({
      lead: (await ctx.db.get(s.leadId))!,
      stored: (await ctx.db.get(orderId))!,
      stageActivities: (await ctx.db.query("activities").collect()).filter((a) => a.type === "stage_change"),
      events: (await ctx.db.system.query("_scheduled_functions").collect()).map((job) => (job.args[0] as { event?: string }).event),
    }));
    expect(after.stored.status).toBe("closed");
    expect(after.lead).toEqual(before);
    expect(after.stageActivities).toEqual([]);
    expect(after.events).toContain("order.completed");
    expect(after.events).not.toContain("lead.won");
    expect(after.events).not.toContain("lead.stage_changed");
    await cancelPendingJobs(t);
  });

  test("leads:edit_own no próprio lead marca o ganho", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const who = await memberWithLeads(t, s, "edit_own", "manager");
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: who.memberId }));
    const orderId = await order(t, s, "sent");
    expect(await as(t, who).mutation(api.catalogOrders.finishOrder, { orderId, status: "closed", markLeadWon: true })).toEqual({ leadWon: true });
    await cancelPendingJobs(t);
  });

  test("módulo desligado: não conclui nem descarta", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { catalog: false });
    const orderId = await order(t, s, "sent");
    for (const status of ["closed", "discarded"] as const) {
      await expect(as(t, s.admin).mutation(api.catalogOrders.finishOrder, { orderId, status })).rejects.toThrow("O catálogo está desligado");
    }
    expect((await t.run(async (ctx) => (await ctx.db.get(orderId))!)).status).toBe("sent");
  });
});

describe("cartão do pedido na conversa", () => {
  test("não-membro e sem sessão recebem null, sem erro; módulo desligado também", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const other = await seed(t);
    await order(t, s, "sent");
    const args = { conversationId: s.conversationId };
    expect(await as(t, s.seller).query(api.catalogOrders.getForConversation, args)).not.toBeNull();
    expect(await as(t, other.admin).query(api.catalogOrders.getForConversation, args)).toBeNull();
    expect(await t.query(api.catalogOrders.getForConversation, args)).toBeNull();

    // Módulo antes do vínculo: com ele desligado, nem a checagem de membro roda.
    const off = convexTest(schema, modules);
    const sOff = await seed(off, { catalog: false });
    await order(off, sOff, "sent");
    const offArgs = { conversationId: sOff.conversationId };
    expect(await as(off, sOff.admin).query(api.catalogOrders.getForConversation, offArgs)).toBeNull();
    expect(await off.query(api.catalogOrders.getForConversation, offArgs)).toBeNull();
  });
});

describe("separação", () => {
  test("marca item a item; só a separação completa vai ao histórico", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const orderId = await order(t, s, "sent", {
      items: [
        { code: "P1", quantity: 2, name: "Perfume Noite", unitPriceCents: 15000 },
        { code: "P1", variant: "Refil", quantity: 1, name: "Perfume Noite", unitPriceCents: 9000 },
      ],
    });
    const seller = as(t, s.seller);
    const notes = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("activities").collect()).filter((a) => a.content?.includes("Separação")).map((a) => a.content),
      );
    await seller.mutation(api.catalogOrders.setItemPicked, { orderId, key: "P1|", picked: true });
    expect(await notes()).toEqual([]);
    await seller.mutation(api.catalogOrders.setItemPicked, { orderId, key: "P1|Refil", picked: true });
    expect(await notes()).toHaveLength(1);
    expect((await notes())[0]).toContain("por Bia");
    const detail = (await seller.query(api.catalogOrders.getOrderDetail, { orderId, now: Date.now() }))!;
    expect(detail.pickedCount).toBe(2);
    expect(detail.items[0].picked).toMatchObject({ byName: "Bia" });
    // Desmarcar e marcar de novo completa outra vez.
    await seller.mutation(api.catalogOrders.setItemPicked, { orderId, key: "P1|", picked: false });
    expect((await seller.query(api.catalogOrders.getOrderDetail, { orderId, now: Date.now() }))!.pickedCount).toBe(1);
  });

  test("recusa item fora do pedido, pedido em montagem, quem só vê e outra organização", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const other = await seed(t);
    const sent = await order(t, s, "sent");
    const open = await order(t, s, "open");
    await expect(as(t, s.seller).mutation(api.catalogOrders.setItemPicked, { orderId: sent, key: "X|", picked: true })).rejects.toThrow(
      "Item não está no pedido",
    );
    await expect(as(t, s.seller).mutation(api.catalogOrders.setItemPicked, { orderId: open, key: "P1|", picked: true })).rejects.toThrow(
      "Só dá para separar",
    );
    await expect(as(t, s.limited).mutation(api.catalogOrders.setItemPicked, { orderId: sent, key: "P1|", picked: true })).rejects.toThrow();
    await expect(as(t, other.admin).mutation(api.catalogOrders.setItemPicked, { orderId: sent, key: "P1|", picked: true })).rejects.toThrow();
  });
});

async function cancelPendingJobs(t: TestConvex<typeof schema>) {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}

describe("extensão Loja desligada", () => {
  const OFF = "A extensão Loja está desligada nesta organização.";

  test("leituras vazias, escritas recusadas e nada muda no pedido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const sent = await order(t, s, "sent");
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, catalog: { extensions: { shop: false } } } });
    });
    const admin = as(t, s.admin);
    const base = { organizationId: s.organizationId, ...period() };
    expect((await admin.query(api.catalogOrders.listOrders, { ...base, filter: "all", paginationOpts: page })).page).toEqual([]);
    expect(await admin.query(api.catalogOrders.getSalesSummary, base)).toBeNull();
    expect(await admin.query(api.catalogOrders.getOrderDetail, { orderId: sent, now: Date.now() })).toBeNull();
    expect(await admin.query(api.catalogOrders.getForConversation, { conversationId: s.conversationId })).toBeNull();
    expect(await admin.query(api.catalogOrders.listForLead, { leadId: s.leadId, now: Date.now() })).toEqual([]);
    expect(await admin.query(api.catalogOrders.listForContact, { contactId: s.contactId, now: Date.now() })).toEqual([]);
    await expect(admin.mutation(api.catalogOrders.finishOrder, { orderId: sent, status: "closed" })).rejects.toThrow(OFF);
    await expect(admin.mutation(api.catalogOrders.setItemPicked, { orderId: sent, key: "P1|", picked: true })).rejects.toThrow(OFF);
    expect((await t.run((ctx) => ctx.db.get(sent)))?.status).toBe("sent");
  });
});
