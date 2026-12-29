/// <reference types="vite/client" />
/**
 * Roteamento grudado (`lib/leadChannel.ts`): num contato com 2+ leads, o que está com uma pessoa vence o mais recente.
 * Vale para todos os atores (entrada, "Nova conversa", campanha). Contato com um lead: nenhuma leitura a mais.
 */
import { expect, test, describe } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { peekLeadForChannel, resolveLeadForChannel, type PortfolioChannel } from "./lib/leadChannel";
import { ensureLeadForContact } from "./lib/inboundRouting";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;
const NOW = Date.UTC(2026, 10, 20, 15, 0);

async function seed(t: T, opts: { moduleOn?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-sticky", createdAt: NOW, updatedAt: NOW,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.moduleOn ? { modules: { memberScope: true } } : {}) },
    } as any);
    const anaId = await ctx.db.insert("teamMembers", {
      organizationId, userId: await ctx.db.insert("users", {}), name: "Ana", role: "admin", type: "human",
      status: "active", createdAt: NOW, updatedAt: NOW,
    } as any);
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: NOW, updatedAt: NOW });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: NOW, updatedAt: NOW });
    const number = async (displayName: string) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [anaId], createdAt: NOW, updatedAt: NOW,
      } as any);
    const n1 = await number("N1");
    const n2 = await number("N2");
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Davi", lastName: "Moreira", tags: [], createdAt: NOW, updatedAt: NOW } as any);
    return { organizationId, anaId, boardId, stageId, n1, n2, contactId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Lead do contato (a ordem de criação é a ordem de recência). `held` = Ana assumiu. */
async function addLead(
  t: T,
  s: Seed,
  o: { held?: boolean; pending?: boolean; number?: Id<"channelConfigs">; stamp?: boolean } = {}
) {
  return await t.run(async (ctx) => {
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "L", contactId: s.contactId, boardId: s.boardId, stageId: s.stageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      ...(o.held ? { assignedTo: s.anaId } : {}),
      ...(o.number && o.stamp !== false ? { channelConfigId: o.number } : {}),
      ...(o.pending ? { handoffState: { status: "requested", fromMemberId: s.anaId, reason: "x", requestedAt: Date.now() } } : {}),
    } as any);
    if (o.held || o.number) {
      await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0,
        ...(o.number ? { channelConfigId: o.number } : {}),
        ...(o.held ? { aiPausedUntil: Number.MAX_SAFE_INTEGER } : {}),
        createdAt: NOW, updatedAt: NOW,
      });
    }
    return leadId;
  });
}

async function choose(t: T, s: Seed, channelId?: Id<"channelConfigs">) {
  return await t.run(async (ctx) => {
    const leads = await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", s.contactId)).order("desc").take(50);
    const config = channelId ? await ctx.db.get(channelId) : null;
    const channel: PortfolioChannel | undefined = config ? { _id: config._id, ownerMemberIds: config.ownerMemberIds } : undefined;
    const org = await ctx.db.get(s.organizationId);
    const moduleOn = (org?.settings as any).modules?.memberScope === true;
    // A prévia primeiro: a resolução pode carimbar.
    const peek = await peekLeadForChannel(ctx, leads, moduleOn ? channel : null, moduleOn);
    const resolved = await resolveLeadForChannel(ctx, { organizationId: s.organizationId, contactLeads: leads, channel });
    expect(peek?._id ?? null).toBe(resolved.leadId);
    return resolved.leadId;
  });
}

describe("roteamento grudado", () => {
  test("um lead só: nenhuma leitura e o mesmo resultado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const only = await addLead(t, s, { held: true });
    await t.run(async (ctx) => {
      const leads: Doc<"leads">[] = [(await ctx.db.get(only))!];
      const reads: string[] = [];
      const db = new Proxy(ctx.db, {
        get: (target, prop) => {
          reads.push(String(prop));
          return Reflect.get(target, prop);
        },
      });
      const resolved = await resolveLeadForChannel({ ...ctx, db }, { organizationId: s.organizationId, contactLeads: leads });
      expect(resolved).toEqual({ isolate: false, leadId: only });
      expect((await peekLeadForChannel({ db }, leads, null, false))?._id).toBe(only);
      expect(reads).toEqual([]);
    });
  });

  test("dois leads, nenhum com pessoa: o mais recente", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await addLead(t, s);
    const newest = await addLead(t, s);
    expect(await choose(t, s)).toBe(newest);
  });

  test("o mais antigo com pessoa vence (assumido ou repasse pendente)", async () => {
    for (const o of [{ held: true }, { pending: true }]) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const older = await addLead(t, s, o);
      await addLead(t, s);
      expect(await choose(t, s)).toBe(older);
      expect(await choose(t, s, s.n1)).toBe(older);
    }
  });

  test("carteira ligada: atendido de OUTRO número não puxa; do mesmo número vence", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { moduleOn: true });
    const heldOnN1 = await addLead(t, s, { held: true, number: s.n1 });
    const newerOnN2 = await addLead(t, s, { number: s.n2 });
    expect(await choose(t, s, s.n2)).toBe(newerOnN2);
    expect(await choose(t, s, s.n1)).toBe(heldOnN1);
    await addLead(t, s, { number: s.n1 });
    expect(await choose(t, s, s.n1)).toBe(heldOnN1);
  });

  test("carteira ligada: lead atendido sem carimbo só vale no número da conversa dele, e é carimbado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { moduleOn: true });
    const held = await addLead(t, s, { held: true, number: s.n1, stamp: false });
    const newerOnN2 = await addLead(t, s, { number: s.n2 });
    expect(await choose(t, s, s.n2)).toBe(newerOnN2);
    await addLead(t, s, { number: s.n1 });
    expect(await choose(t, s, s.n1)).toBe(held);
    expect((await t.run(async (ctx) => ctx.db.get(held)))?.channelConfigId).toBe(s.n1);
  });

  test("campanha (ensureLeadForContact com o número) usa o lead atendido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, { held: true, number: s.n1, stamp: false });
    await addLead(t, s);
    const chosen = await t.run(async (ctx) =>
      ensureLeadForContact(ctx, { organizationId: s.organizationId, contactId: s.contactId, portfolioChannel: { _id: s.n1 } })
    );
    expect(chosen).toBe(older);
  });

  test("assumido vence o repasse pendente num lead mais novo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const held = await addLead(t, s, { held: true });
    await addLead(t, s, { pending: true });
    expect(await choose(t, s)).toBe(held);
  });

  test("ganho, perdido ou arquivado não puxa", async () => {
    for (const patch of [{ closedAt: NOW }, { archivedAt: NOW }]) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const older = await addLead(t, s, { held: true });
      await t.run(async (ctx) => ctx.db.patch(older, patch));
      const newest = await addLead(t, s);
      expect(await choose(t, s)).toBe(newest);
    }
  });

  test("pausa feita por agente não conta como assumido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, { held: true });
    await t.run(async (ctx) => {
      const conversation = await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", older)).first();
      await ctx.db.patch(conversation!._id, { aiPausedByAgentId: s.anaId });
    });
    const newest = await addLead(t, s);
    expect(await choose(t, s)).toBe(newest);
  });

  test("25 leads novos, inclusive atribuídos sem conversa assumida, não deslocam o atendido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const held = await addLead(t, s, { held: true });
    for (let i = 0; i < 25; i++) {
      const id = await addLead(t, s);
      await t.run(async (ctx) => ctx.db.patch(id, { assignedTo: s.anaId }));
    }
    expect(await choose(t, s)).toBe(held);
    expect(await choose(t, s, s.n1)).toBe(held);
  });
});
