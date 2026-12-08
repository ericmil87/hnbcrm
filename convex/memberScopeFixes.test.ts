/// <reference types="vite/client" />
/**
 * Carteira por responsável — bordas do PR 2 achadas na revisão própria:
 *  - o tipo do contato ("não é cliente") de um contato atendido por dois responsáveis não é
 *    mudado pelo membro restrito (arquivaria o lead do colega);
 *  - lead sem número atribuído a um HUMANO não é adotado pelo número de outro responsável;
 *  - a conversa não troca de número com o módulo ligado (última barreira do ingest).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { channelConfigPatchFor } from "./lib/conversationListFields";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed(moduleOn = true) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent" | "ai", type: "human" | "ai" = "human") => {
      const userId = type === "human" ? await ctx.db.insert("users", { email: `${name}@example.test` }) : undefined;
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type, status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("admin", "admin");
    const A = await mk("a", "agent");
    const B = await mk("b", "agent");
    const bot = await mk("bot", "ai", "ai");
    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [owner], createdAt: now, updatedAt: now,
      });
    const chA = await channel("A", A.memberId);
    const chB = await channel("B", B.memberId);
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
      createdAt: now, updatedAt: now,
    });
    return { organizationId, admin, A, B, bot, chA, chB };
  });
}

const as = (userId: Id<"users"> | undefined) => t.withIdentity({ subject: `${userId}|s1` });

describe("tipo do contato atendido por dois responsáveis", () => {
  test("o restrito não muda o tipo; o lead do colega continua ativo; admin muda", async () => {
    const s = await seed();
    const { contactId, leadA, leadB } = await t.run(async (ctx) => {
      const now = Date.now();
      const contactId = await ctx.db.insert("contacts", {
        organizationId: s.organizationId, firstName: "Compartilhado", phone: "5511987650003", tags: [], createdAt: now, updatedAt: now,
      });
      const base = await ctx.db.query("stages").first();
      const mkLead = async (title: string, channelConfigId: Id<"channelConfigs">) =>
        await ctx.db.insert("leads", {
          organizationId: s.organizationId, title, contactId, channelConfigId, boardId: base!.boardId, stageId: base!._id,
          value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
          conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
        });
      return { contactId, leadA: await mkLead("LA", s.chA), leadB: await mkLead("LB", s.chB) };
    });

    await expect(
      as(s.B.userId).mutation(api.contacts.setContactRelation, { contactId, relation: "personal" }),
    ).rejects.toThrow(/outro responsável/);
    const bulk = await as(s.B.userId).mutation(api.contacts.bulkSetContactRelation, {
      organizationId: s.organizationId, contactIds: [contactId], relation: "personal",
    });
    expect(bulk.notFound).toBe(1);
    await t.run(async (ctx) => {
      expect((await ctx.db.get(leadA))?.archivedAt).toBeUndefined();
      expect((await ctx.db.get(leadB))?.archivedAt).toBeUndefined();
      expect((await ctx.db.get(contactId))?.relation).toBeUndefined();
    });

    await as(s.admin.userId).mutation(api.contacts.setContactRelation, { contactId, relation: "personal" });
    await t.run(async (ctx) => {
      expect((await ctx.db.get(contactId))?.relation).toBe("personal");
    });
  });
});

describe("adoção de lead sem número", () => {
  async function leadWithAssignee(s: Awaited<ReturnType<typeof seed>>, assignedTo: Id<"teamMembers">) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const contactId = await ctx.db.insert("contacts", {
        organizationId: s.organizationId, firstName: "Cliente", phone: "5511987650009", tags: [], createdAt: now, updatedAt: now,
      });
      const base = await ctx.db.query("stages").first();
      const leadId = await ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Manual", contactId, assignedTo, boardId: base!.boardId, stageId: base!._id,
        value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
        conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      return { contactId, leadId };
    });
  }

  test("lead atribuído ao humano A não é adotado pelo número do B: nasce um lead novo", async () => {
    const s = await seed();
    const { contactId, leadId } = await leadWithAssignee(s, s.A.memberId);
    const got = await t.mutation(internal.leads.internalEnsureLeadForContact, {
      organizationId: s.organizationId, contactId, channelConfigId: s.chB,
    });
    expect(got).not.toBe(leadId);
    await t.run(async (ctx) => {
      expect((await ctx.db.get(leadId))?.channelConfigId).toBeUndefined();
      const fresh = await ctx.db.get(got);
      expect(fresh?.channelConfigId).toBe(s.chB);
      expect(fresh?.assignedTo).toBeUndefined();
    });
  });

  test("lead atribuído ao próprio responsável do número, ou à IA, é adotado", async () => {
    const s = await seed();
    const own = await leadWithAssignee(s, s.B.memberId);
    expect(
      await t.mutation(internal.leads.internalEnsureLeadForContact, {
        organizationId: s.organizationId, contactId: own.contactId, channelConfigId: s.chB,
      }),
    ).toBe(own.leadId);
    const ai = await leadWithAssignee(s, s.bot.memberId);
    expect(
      await t.mutation(internal.leads.internalEnsureLeadForContact, {
        organizationId: s.organizationId, contactId: ai.contactId, channelConfigId: s.chB,
      }),
    ).toBe(ai.leadId);
  });

  test("lead com WhatsApp no número A e Instagram em outro: a mensagem no A reusa o MESMO lead", async () => {
    const s = await seed();
    const { contactId, leadId } = await t.run(async (ctx) => {
      const now = Date.now();
      const chInsta = await ctx.db.insert("channelConfigs", {
        organizationId: s.organizationId, channel: "instagram", provider: "meta", displayName: "Insta", status: "active",
        createdAt: now, updatedAt: now,
      } as never);
      const contactId = await ctx.db.insert("contacts", {
        organizationId: s.organizationId, firstName: "Dois canais", phone: "5511987650010", tags: [], createdAt: now, updatedAt: now,
      });
      const base = await ctx.db.query("stages").first();
      const leadId = await ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Legado", contactId, boardId: base!.boardId, stageId: base!._id,
        value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
        conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      for (const [channel, channelConfigId] of [["whatsapp", s.chA], ["instagram", chInsta]] as const) {
        await ctx.db.insert("conversations", {
          organizationId: s.organizationId, leadId, channel, channelConfigId, status: "active", lastMessageAt: now,
          messageCount: 0, createdAt: now, updatedAt: now,
        });
      }
      return { contactId, leadId };
    });
    expect(
      await t.mutation(internal.leads.internalEnsureLeadForContact, {
        organizationId: s.organizationId, contactId, channelConfigId: s.chA,
      }),
    ).toBe(leadId);
    await t.run(async (ctx) => {
      expect((await ctx.db.get(leadId))?.channelConfigId).toBe(s.chA);
      expect((await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()).length).toBe(1);
    });
  });

  test("módulo desligado: o lead mais recente, sem carimbo", async () => {
    const s = await seed(false);
    const { contactId, leadId } = await leadWithAssignee(s, s.A.memberId);
    expect(
      await t.mutation(internal.leads.internalEnsureLeadForContact, {
        organizationId: s.organizationId, contactId, channelConfigId: s.chB,
      }),
    ).toBe(leadId);
    await t.run(async (ctx) => {
      expect((await ctx.db.get(leadId))?.channelConfigId).toBeUndefined();
    });
  });
});

describe("a conversa não troca de número", () => {
  test("módulo ligado: sem patch; desligado: troca como sempre; conversa nova: carimba", async () => {
    const on = await seed();
    await t.run(async (ctx) => {
      expect(await channelConfigPatchFor(ctx, { channelConfigId: on.chA, channelProvider: "bridge" }, on.chB)).toEqual({});
      expect((await channelConfigPatchFor(ctx, {}, on.chB)).channelConfigId).toBe(on.chB);
    });
    const off = await seed(false);
    await t.run(async (ctx) => {
      expect(
        (await channelConfigPatchFor(ctx, { channelConfigId: off.chA, channelProvider: "bridge" }, off.chB)).channelConfigId,
      ).toBe(off.chB);
    });
  });
});
