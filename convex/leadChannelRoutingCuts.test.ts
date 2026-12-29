/// <reference types="vite/client" />
/**
 * Cortes do roteamento grudado (`lib/leadChannel.ts`): conversa arquivada e repasse pendente antigo não puxam a
 * entrada do cliente; assumido não tem prazo; responsável repetido é lido uma vez só.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { resolveLeadForChannel, peekLeadForChannel, STICKY_HANDOFF_MAX_AGE_MS, type InboundChannel } from "./lib/leadChannel";
import { ensureLeadForContact } from "./lib/inboundRouting";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;
const NOW = Date.UTC(2026, 10, 20, 15, 0);
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-cuts", createdAt: NOW, updatedAt: NOW,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
    } as any);
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId: await ctx.db.insert("users", {}), name: "Ana", role: "admin", type: "human",
      status: "active", createdAt: NOW, updatedAt: NOW,
    } as any);
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: NOW, updatedAt: NOW });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: NOW, updatedAt: NOW });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Davi", lastName: "Moreira", tags: [], createdAt: NOW, updatedAt: NOW } as any);
    return { organizationId, memberId, boardId, stageId, contactId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

type Conv = { channel?: InboundChannel; archived?: boolean; paused?: boolean };

/** Lead do contato (a ordem de criação é a de recência). `pendingSince` = repasse pedido nesse instante. */
async function addLead(t: T, s: Seed, o: { assigned?: boolean; pendingSince?: number; conversations?: Conv[] } = {}) {
  return await t.run(async (ctx) => {
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "L", contactId: s.contactId, boardId: s.boardId, stageId: s.stageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      ...(o.assigned ? { assignedTo: s.memberId } : {}),
      ...(o.pendingSince !== undefined
        ? { handoffState: { status: "requested", fromMemberId: s.memberId, reason: "x", requestedAt: o.pendingSince } }
        : {}),
    } as any);
    for (const c of o.conversations ?? []) {
      await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId, channel: c.channel ?? "whatsapp", status: "active", messageCount: 0,
        ...(c.archived ? { archivedAt: NOW } : {}),
        ...(c.paused ? { aiPausedUntil: Number.MAX_SAFE_INTEGER } : {}),
        createdAt: NOW, updatedAt: NOW,
      });
    }
    return leadId;
  });
}

/** O que a entrada do cliente neste canal escolhe (prévia e resolução têm de concordar). */
/** `previewLead`: o que a prévia (query, sem relógio) mostra quando difere da escolha; padrão = igual à escolha. */
async function inbound(t: T, s: Seed, channel: InboundChannel = "whatsapp", previewLead?: unknown) {
  return await t.run(async (ctx) => {
    const leads = await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", s.contactId)).order("desc").take(50);
    const peek = await peekLeadForChannel(ctx, leads, null, false, channel);
    const chosen = await ensureLeadForContact(ctx, { organizationId: s.organizationId, contactId: s.contactId, inboundChannel: channel });
    expect(peek?._id).toBe(previewLead ?? chosen);
    return chosen;
  });
}

describe("conversa arquivada não recebe a entrada", () => {
  test("repasse pendente com a conversa arquivada: vai para o lead com a conversa ativa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await addLead(t, s, { pendingSince: NOW, conversations: [{ archived: true }] });
    const newest = await addLead(t, s, { conversations: [{}] });
    expect(await inbound(t, s)).toBe(newest);
  });

  test("repasse pendente com todas as conversas arquivadas não puxa nem um canal onde o lead não tem conversa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await addLead(t, s, { pendingSince: NOW, conversations: [{ channel: "instagram", archived: true }] });
    const newest = await addLead(t, s, { conversations: [{}] });
    expect(await inbound(t, s)).toBe(newest);
  });

  test("assumido pelo Instagram com o WhatsApp arquivado: o WhatsApp não puxa, o Instagram puxa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, {
      assigned: true,
      conversations: [{ channel: "instagram", paused: true }, { archived: true }],
    });
    const newest = await addLead(t, s, { conversations: [{}] });
    expect(await inbound(t, s, "instagram")).toBe(older);
    expect(await inbound(t, s, "whatsapp")).toBe(newest);
  });

  test("repasse pendente com o canal da entrada arquivado e outro canal ativo não puxa esse canal", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, { pendingSince: NOW, conversations: [{ channel: "instagram" }, { archived: true }] });
    const newest = await addLead(t, s, { conversations: [{}] });
    expect(await inbound(t, s, "whatsapp")).toBe(newest);
    expect(await inbound(t, s, "instagram")).toBe(older);
  });

  test("repasse pendente sem conversa nenhuma segue puxando", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, { pendingSince: NOW });
    await addLead(t, s);
    expect(await inbound(t, s)).toBe(older);
  });
});

describe("idade do repasse pendente", () => {
  test("até 7 dias puxa; depois não", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, { pendingSince: NOW - STICKY_HANDOFF_MAX_AGE_MS, conversations: [{}] });
    const newest = await addLead(t, s, { conversations: [{}] });
    expect(await inbound(t, s)).toBe(older);
    vi.setSystemTime(NOW + 1);
    // A prévia é query e não lê relógio: segue mostrando o lead do repasse; quem decide é a mutation.
    expect(await inbound(t, s, "whatsapp", older)).toBe(newest);
  });

  test("assumido não tem prazo, mesmo com um repasse antigo aberto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const older = await addLead(t, s, { assigned: true, pendingSince: NOW - 90 * DAY, conversations: [{ paused: true }] });
    await addLead(t, s, { conversations: [{}] });
    vi.setSystemTime(NOW + 365 * DAY);
    expect(await inbound(t, s)).toBe(older);
  });
});

test("vários leads do mesmo responsável: o membro é lido uma vez só", async () => {
  const t = convexTest(schema, modules);
  const s = await seed(t);
  for (let i = 0; i < 4; i++) await addLead(t, s, { assigned: true });
  await t.run(async (ctx) => {
    const leads: Doc<"leads">[] = await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", s.contactId)).order("desc").take(50);
    const gets: Array<Id<"teamMembers">> = [];
    const db = new Proxy(ctx.db, {
      get: (target, prop) =>
        prop === "get"
          ? (id: any) => {
              gets.push(id);
              return target.get(id);
            }
          : Reflect.get(target, prop),
    });
    await resolveLeadForChannel({ ...ctx, db }, { organizationId: s.organizationId, contactLeads: leads, inboundChannel: "whatsapp" });
    expect(gets.filter((id) => id === s.memberId)).toHaveLength(1);
  });
});
