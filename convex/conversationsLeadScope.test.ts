/// <reference types="vite/client" />
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function seedOrg(t: TestConvex<typeof schema>, slug: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const userId = await ctx.db.insert("users", {});
    await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "B", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "S", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    } as any);
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Segredo-" + slug, tags: [], customFields: {}, createdAt: now, updatedAt: now,
    } as any);
    const leadId = await ctx.db.insert("leads", {
      organizationId, boardId, stageId, contactId,
      title: "Lead " + slug, value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
      conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now,
    } as any);
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 1,
      lastMessageAt: now, createdAt: now, updatedAt: now,
    } as any);
    return { organizationId, userId, leadId, conversationId };
  });
}

const list = async (t: TestConvex<typeof schema>, userId: Id<"users">, args: Record<string, unknown>) =>
  (await t.withIdentity({ subject: `${userId}|s1` }).query(api.conversations.getConversations, args as any)) as any[];

describe("getConversations com leadId: escopo da org do documento", () => {
  test("lead de outra org nao vaza conversas (sem channel)", async () => {
    const t = convexTest(schema, modules);
    const a = await seedOrg(t, "a");
    const b = await seedOrg(t, "b");
    const rows = await list(t, a.userId, { organizationId: a.organizationId, leadId: b.leadId });
    expect(rows).toEqual([]);
  });

  test("lead de outra org nao vaza conversas (com channel)", async () => {
    const t = convexTest(schema, modules);
    const a = await seedOrg(t, "a");
    const b = await seedOrg(t, "b");
    const rows = await list(t, a.userId, { organizationId: a.organizationId, leadId: b.leadId, channel: "whatsapp" });
    expect(rows).toEqual([]);
  });

  test("lead da propria org continua devolvendo as conversas", async () => {
    const t = convexTest(schema, modules);
    const a = await seedOrg(t, "a");
    await seedOrg(t, "b");
    for (const extra of [{}, { channel: "whatsapp" }]) {
      const rows = await list(t, a.userId, { organizationId: a.organizationId, leadId: a.leadId, ...extra });
      expect(rows.map((c) => c._id)).toEqual([a.conversationId]);
      expect(rows[0].contact.firstName).toBe("Segredo-a");
    }
  });

  test("lead inexistente devolve vazio", async () => {
    const t = convexTest(schema, modules);
    const a = await seedOrg(t, "a");
    const b = await seedOrg(t, "b");
    await t.run((ctx) => ctx.db.delete(b.leadId));
    const rows = await list(t, a.userId, { organizationId: a.organizationId, leadId: b.leadId });
    expect(rows).toEqual([]);
  });

  test("REST (internalGetConversations): lead de outra org devolve vazio; o da propria org continua", async () => {
    const t = convexTest(schema, modules);
    const a = await seedOrg(t, "a");
    const b = await seedOrg(t, "b");
    for (const extra of [{}, { channel: "whatsapp" as const }]) {
      const leaked = await t.query(internal.conversations.internalGetConversations, {
        organizationId: a.organizationId, leadId: b.leadId, ...extra,
      });
      expect(leaked.conversations).toEqual([]);
      const own = await t.query(internal.conversations.internalGetConversations, {
        organizationId: a.organizationId, leadId: a.leadId, ...extra,
      });
      expect(own.conversations.map((c: any) => c._id)).toEqual([a.conversationId]);
    }
  });
});
