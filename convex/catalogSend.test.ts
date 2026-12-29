// @vitest-environment node
/// <reference types="vite/client" />
/**
 * "Enviar produtos" pela equipe no chat: permissão, módulo, sequência gravada
 * (abertura, fotos com legenda do cadastro, lista dos sem foto), foto que falha,
 * modo leitura, número sem WhatsApp e a venda contada como "envio da equipe".
 * O download da foto é simulado.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import sharp from "sharp";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import { resolvePermissions } from "./lib/permissions";
import { TEAM_SEND_WINDOW_MS } from "./lib/catalogOrder";

const download = vi.hoisted(() => ({ failing: new Set<string>(), calls: [] as string[] }));
vi.mock("./lib/safeFetchNode", () => ({
  safeFetch: vi.fn(async (url: string) => {
    download.calls.push(url);
    if (download.failing.has(url)) return { ok: false, code: "HTTP_STATUS", status: 404 };
    // Uma cor por endereço: o `convex-test` deriva o endereço do arquivo do conteúdo.
    const shade = [...url].reduce((sum, ch) => (sum + ch.charCodeAt(0)) % 256, 0);
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: shade, g: 120, b: 40 } } }).webp().toBuffer();
    return { ok: true, bytes: new Uint8Array(bytes), mime: "image/webp" };
  }),
}));

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
  download.failing.clear();
  download.calls.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

const photo = (code: string) => `https://img.test/${code}.webp`;

async function seed(
  opts: { catalog?: boolean; billing?: Doc<"organizations">["billing"]; slug?: string; channel?: "email" | "whatsapp" } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const slug = opts.slug ?? "loja";
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: opts.catalog ?? true } },
      ...(opts.billing ? { billing: opts.billing } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const insert = async (code: string, name: string, priceCents: number, extra: Record<string, unknown> = {}) => {
      const p = normalizeProduct({ code, name, priceCents, ...extra });
      return await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...p, createdAt: now, updatedAt: now });
    };
    const gloss = await insert("G1", "Gloss Aurora", 3250, { compareAtPriceCents: 3590, imageUrls: [photo("G1")], externalCode: "2562" });
    const base = await insert("B1", "Base Stick", 1800, {
      imageUrls: [photo("B1")],
      variants: [{ name: "Clara", priceCents: 1900 }, { name: "Escura" }],
    });
    const lixa = await insert("L1", "Lixa Pequena", 30);
    const hidden = await insert("H1", "Kit Antigo", 5000, { visible: false });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente", boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
      tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: opts.channel ?? "email", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    });
    return {
      organizationId, leadId, conversationId, gloss, base, lixa, hidden,
      admin: await member("admin"), agent: await member("agent"),
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const as = (who: { userId: Id<"users"> }) => t.withIdentity({ subject: `${who.userId}|s1` });

const messages = (s: Seed) =>
  t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()).sort(
      (a, b) => a.createdAt - b.createdAt,
    ),
  );

describe("busca da janela", () => {
  test("acha por nome com erro de digitação e pelo código externo; ocultos só com a opção", async () => {
    const s = await seed();
    const search = (query: string, includeHidden = false) =>
      as(s.agent).query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query, includeHidden });
    expect((await search("glos")).products.map((p) => p.code)).toContain("G1");
    expect((await search("2562")).products[0]).toMatchObject({ code: "G1", externalCode: "2562", imageUrls: [photo("G1")] });
    expect((await search("")).products.map((p) => p.code)).not.toContain("H1");
    expect((await search("", true)).products.map((p) => p.code)).toContain("H1");
  });

  test("com `now` a linha traz o preço vigente; sem ele (tela antiga), o base; `now` inválido é erro", async () => {
    const s = await seed();
    const now = Date.UTC(2027, 0, 10);
    await t.run((ctx) => ctx.db.patch(s.gloss, { scheduledPrices: [{ priceCents: 1990, startsAt: now - 1000, endsAt: now + 1000 }] }));
    const row = async (query: string, at?: number) => {
      const found = await as(s.agent).query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query, now: at });
      return found.products.find((p) => p.code === "G1");
    };
    for (const query of ["", "glos", "2562"]) {
      expect(await row(query, now)).toMatchObject({ priceCents: 1990, compareAtPriceCents: 3590 });
      expect(await row(query, now + 1000)).toMatchObject({ priceCents: 3250 });
      expect(await row(query)).toMatchObject({ priceCents: 3250 });
    }
    await expect(row("", 5)).rejects.toThrow(/Data inválida/);
  });

  test("cada linha diz se quem busca pode mudar a disponibilidade, pela porta de acesso", async () => {
    const s = await seed();
    const flags = async (who: { userId: Id<"users"> }) =>
      new Set((await as(who).query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query: "" })).products.map((p) => p.canSetAvailability));
    expect(await flags(s.admin)).toEqual(new Set([true]));
    expect(await flags(s.agent)).toEqual(new Set([false]));
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, {
        settings: { ...org.settings, catalog: { memberItems: { teamUpdatesAvailability: true } } },
      });
    });
    expect(await flags(s.agent)).toEqual(new Set([true]));
  });

  test("módulo desligado devolve vazio", async () => {
    const s = await seed({ catalog: false });
    const r = await as(s.agent).query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query: "" });
    expect(r.products).toEqual([]);
  });
});

describe("enviar produtos", () => {
  test("grava abertura, uma foto por produto e os sem foto no fim, com a legenda do cadastro", async () => {
    const s = await seed();
    const result = await as(s.agent).action(api.catalogSend.sendProducts, {
      conversationId: s.conversationId,
      intro: "Separei estas opções:",
      items: [{ productId: s.lixa }, { productId: s.gloss }, { productId: s.base, variant: "Clara" }],
    });
    expect(result).toEqual({ messages: 4, products: 3 });
    const rows = await messages(s);
    expect(rows.map((m) => [m.content, m.contentType, m.senderType])).toEqual([
      ["Separei estas opções:", "text", "human"],
      ["Gloss Aurora\nR$ 32,50 (de R$ 35,90)", "image", "human"],
      ["Base Stick — Clara\nR$ 19,00", "image", "human"],
      ["• Lixa Pequena por R$ 0,30", "text", "human"],
    ]);
    // Foto convertida para JPEG e ligada à mensagem.
    const file = await t.run((ctx) => ctx.db.get(rows[1].attachments![0]));
    expect(file).toMatchObject({ mimeType: "image/jpeg", messageId: rows[1]._id, organizationId: s.organizationId });
    expect(rows.map((m) => (m.metadata as { productSend?: { index: number } }).productSend?.index)).toEqual([0, 1, 2, 3]);

    const conversation = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conversation?.messageCount).toBe(4);
    const sends = await t.run((ctx) => ctx.db.query("catalogProductSends").collect());
    expect(sends.map((r) => [r.code, r.variant ?? null, r.messageId === rows[1]._id])).toEqual([
      ["G1", null, true],
      ["B1", "Clara", false],
      ["L1", null, false],
    ]);
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    const sent = audits.filter((a) => a.description?.includes("produtos do catálogo"));
    expect(sent).toHaveLength(1);
    // Ids, e nenhum código (o automático contém o nome do item).
    expect(sent[0].metadata).toMatchObject({ productIds: [s.lixa, s.gloss, s.base] });
    expect(sent[0].metadata).not.toHaveProperty("productCodes");
  });

  test("crédito por pessoa: um envio com 4 mensagens agenda 1 e soma 1; metricsDaily segue por mensagem", async () => {
    vi.stubEnv("METRICS_ROLLUP", "on");
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    try {
      const s = await seed();
      const result = await as(s.agent).action(api.catalogSend.sendProducts, {
        conversationId: s.conversationId,
        intro: "Separei estas opções:",
        items: [{ productId: s.lixa }, { productId: s.gloss }, { productId: s.base }],
      });
      expect(result.messages).toBe(4);
      const jobs = (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((j) => j.name.includes("internalBumpMemberDaily"));
      expect(jobs).toHaveLength(1);
      await t.mutation(internal.memberMetrics.internalBumpMemberDaily, jobs[0].args[0]);
      const rows = await t.run((ctx) => ctx.db.query("metricsMemberDaily").collect());
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ memberKey: s.agent.memberId, msgsApp: 1 });
      const daily = await t.run((ctx) => ctx.db.query("metricsDaily").collect());
      expect(daily.find((r) => r.metric === "messages_out" && r.dim === "human")?.total).toBe(4);
      const activities = await t.run((ctx) => ctx.db.query("activities").collect());
      expect(activities.filter((a) => a.type === "message_sent")).toHaveLength(4);
    } finally {
      vi.unstubAllEnvs();
      await t.run(async (ctx) => {
        for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
          if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
        }
      });
      await t.finishInProgressScheduledFunctions();
    }
  });

  test("foto que falha no download vai para a lista em texto", async () => {
    const s = await seed();
    download.failing.add(photo("G1"));
    await as(s.agent).action(api.catalogSend.sendProducts, {
      conversationId: s.conversationId,
      items: [{ productId: s.gloss }, { productId: s.base }],
    });
    const rows = await messages(s);
    expect(rows.map((m) => m.contentType)).toEqual(["image", "text"]);
    expect(rows[1].content).toBe("• Gloss Aurora por R$ 32,50 (de R$ 35,90)");
  });

  test("sem permissão de responder, módulo desligado e produto de outra organização são recusados", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.agent.memberId, { permissions: { ...resolvePermissions("agent"), inbox: "view_own" } as never }));
    const send = (who: { userId: Id<"users"> }, items: { productId: Id<"catalogItems"> }[]) =>
      as(who).action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items });
    await expect(send(s.agent, [{ productId: s.gloss }])).rejects.toThrow();

    const other = await seed({ slug: "outra" });
    await expect(send(s.admin, [{ productId: other.gloss }])).rejects.toThrow(/Produto não encontrado/);

    await expect(send(s.admin, [])).rejects.toThrow(/ao menos um/);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { catalog: false } } });
    });
    await expect(send(s.admin, [{ productId: s.gloss }])).rejects.toThrow(/Módulo não habilitado/);
    expect(await messages(s)).toEqual([]);
  });

  test("modo leitura recusa e não deixa foto solta", async () => {
    const s = await seed({ billing: { plan: "profissional", status: "read_only", updatedAt: 1 }, channel: "whatsapp" });
    await expect(
      as(s.admin).action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: s.gloss }] }),
    ).rejects.toThrow();
    expect(await messages(s)).toEqual([]);
    const loose = await t.run(async (ctx) => (await ctx.db.query("files").collect()).filter((f) => !f.messageId));
    expect(loose).toEqual([]);
  });
});

describe("venda por envio da equipe", () => {
  async function orderWith(s: Seed, items: Doc<"catalogOrders">["items"]) {
    return await t.run((ctx) =>
      ctx.db.insert("catalogOrders", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, items, delivery: false,
        summaryText: "Pedido", totalCents: 5000, status: "sent", createdAt: Date.now(), updatedAt: Date.now(),
      }),
    );
  }

  test("pedido concluído marca o item enviado pela equipe; a origem da IA continua; o relatório soma à parte", async () => {
    const s = await seed();
    await as(s.agent).action(api.catalogSend.sendProducts, {
      conversationId: s.conversationId,
      items: [{ productId: s.gloss }, { productId: s.lixa }],
    });
    const orderId = await orderWith(s, [
      { code: "G1", quantity: 1, name: "Gloss Aurora", unitPriceCents: 3250 },
      { code: "L1", quantity: 2, name: "Lixa Pequena", unitPriceCents: 30, origin: "recommendation" },
      { code: "X9", quantity: 1, name: "Outro", unitPriceCents: 1000 },
    ]);
    await as(s.agent).mutation(api.catalogOrders.finishOrder, { orderId, status: "closed" });
    const order = await t.run((ctx) => ctx.db.get(orderId));
    expect(order?.items.map((i) => i.origin)).toEqual(["team", "recommendation", undefined]);

    const now = Date.now();
    const summary = await as(s.admin).query(api.catalogOrders.getSalesSummary, {
      organizationId: s.organizationId, from: now - TEAM_SEND_WINDOW_MS, to: now + 60_000, now,
    });
    expect(summary).toMatchObject({ teamCents: 3250, teamUnits: 1, recommendationCents: 60 });
  });

  test("envio antigo (mais de 7 dias) não conta", async () => {
    const s = await seed();
    await as(s.agent).action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: s.gloss }] });
    vi.setSystemTime(Date.now() + TEAM_SEND_WINDOW_MS + 60_000);
    const orderId = await orderWith(s, [{ code: "G1", quantity: 1, name: "Gloss Aurora", unitPriceCents: 3250 }]);
    await as(s.agent).mutation(api.catalogOrders.finishOrder, { orderId, status: "closed" });
    expect((await t.run((ctx) => ctx.db.get(orderId)))?.items[0].origin).toBeUndefined();
  });
});
