/// <reference types="vite/client" />
/**
 * Ajustes de porta feitos para Contatos fora do CRM (1c) em `lib/leadCascade.ts`:
 * - `deleteConversationCascade` apaga `conversationTransfers` da conversa;
 * - a sonda de `deferredGroupMedia` por mensagem só roda em sala de grupo (ou conversa já apagada);
 * - `hardDeleteLead({redactPersonalData:true})` não grava snapshot/título e o `lead.deleted` sai fixo.
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import {
  deleteConversationCascade,
  hardDeleteLead,
  newBudget,
  REDACTED_DELETE_REASON,
  REDACTED_LEAD_TITLE,
} from "./lib/leadCascade";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    } as never);
    const boardId = await ctx.db.insert("boards", { organizationId, name: "F", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Jurema", lastName: "Fagundes", phone: "5511987654321", tags: [], createdAt: now, updatedAt: now,
    } as never);
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Jurema Fagundes", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
      temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    } as never);
    return { organizationId, contactId, leadId };
  });
}

async function convWithMessages(s: Awaited<ReturnType<typeof seed>>, kind: "direct" | "group", n: number) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, channel: "whatsapp", status: "active", messageCount: n, createdAt: now, updatedAt: now,
      ...(kind === "group" ? { kind: "group" as const } : { leadId: s.leadId }),
    });
    for (let i = 0; i < n; i++) {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId, direction: "inbound", senderType: "contact", content: `m${i}`,
        contentType: "text", isInternal: false, createdAt: now + i,
      } as never);
    }
    return conversationId;
  });
}

/** Registra as tabelas consultadas por `ctx.db.query` durante `fn`. */
async function withQueryLog<T>(fn: (ctx: MutationCtx, tables: string[]) => Promise<T>) {
  return await t.run(async (ctx) => {
    const tables: string[] = [];
    const db = new Proxy(ctx.db, {
      get(target, prop, recv) {
        if (prop === "query") {
          return (table: string) => {
            tables.push(table);
            return target.query(table as never);
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const proxied = new Proxy(ctx, { get: (target, prop) => (prop === "db" ? db : Reflect.get(target, prop)) }) as MutationCtx;
    return await fn(proxied, tables);
  });
}

test("deleteConversationCascade apaga o histórico de transferências da conversa", async () => {
  const s = await seed();
  const conversationId = await convWithMessages(s, "direct", 2);
  await t.run(async (ctx) => {
    for (let i = 0; i < 3; i++) {
      await ctx.db.insert("conversationTransfers", {
        organizationId: s.organizationId, conversationId, byType: "human", note: `nota ${i}`, createdAt: Date.now(),
      });
    }
  });
  const done = await t.run(async (ctx) => deleteConversationCascade(ctx, conversationId, newBudget()));
  expect(done).toBe(true);
  await t.run(async (ctx) => {
    expect(await ctx.db.get(conversationId)).toBeNull();
    expect(await ctx.db.query("conversationTransfers").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).first()).toBeNull();
  });
});

test("sonda de mídia adiada: pulada em conversa 1:1, mantida em sala de grupo", async () => {
  const s = await seed();
  const direct = await convWithMessages(s, "direct", 3);
  const group = await convWithMessages(s, "group", 3);
  const directTables = await withQueryLog(async (ctx, tables) => {
    expect(await deleteConversationCascade(ctx, direct, newBudget())).toBe(true);
    return tables;
  });
  expect(directTables).not.toContain("deferredGroupMedia");
  expect(directTables).toContain("messages");
  const groupTables = await withQueryLog(async (ctx, tables) => {
    expect(await deleteConversationCascade(ctx, group, newBudget(), "group_deleted")).toBe(true);
    return tables;
  });
  expect(groupTables.filter((x) => x === "deferredGroupMedia")).toHaveLength(3);
});

test("hardDeleteLead redigido: sem snapshot/título/nome no audit e lead.deleted com título fixo", async () => {
  const s = await seed();
  await t.run(async (ctx) =>
    ctx.db.insert("webhooks", {
      organizationId: s.organizationId, name: "w", url: "https://example.test/h", events: ["lead.deleted"], secret: "x", isActive: true, createdAt: Date.now(),
    }),
  );
  const out = await t.run(async (ctx) => {
    const lead = (await ctx.db.get(s.leadId))!;
    return await hardDeleteLead(ctx, { lead, actorType: "system", deleteContact: true, redactPersonalData: true });
  });
  expect(out.deletedContactId).toBe(s.contactId);
  const audits = await t.run(async (ctx) =>
    ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect(),
  );
  expect(audits.map((a) => a.entityType).sort()).toEqual(["contact", "lead"]);
  for (const a of audits) {
    expect(a.changes).toBeUndefined();
    expect((a.metadata as { reason?: string }).reason).toBe(REDACTED_DELETE_REASON);
  }
  const text = JSON.stringify(audits);
  for (const needle of ["Jurema", "Fagundes", "987654321"]) expect(text).not.toContain(needle);
  const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const hook = jobs.find((j) => JSON.stringify(j.args).includes("lead.deleted"));
  expect(hook).toBeDefined();
  expect(JSON.stringify(hook!.args)).toContain(REDACTED_LEAD_TITLE);
  expect(JSON.stringify(jobs.map((j) => j.args))).not.toContain("Jurema");
});
