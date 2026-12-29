/// <reference types="vite/client" />
/**
 * Encontro da espera por resposta humana (`lib/humanHold.ts`) com o "cliente está com uma pessoa" (`lib/personHold.ts`):
 * a espera vale no lead respondido e não é "assumir". Ela não barra o agente em outro lead do contato, não gruda o
 * roteamento, e vencida não barra nada.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { noteHumanReply } from "./lib/humanHold";
import { personHoldOnLead } from "./lib/personHold";
import { trackT } from "./lib/pendingJobs.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const AI_KEY = "hnb_test_reply_hold_sibling_ai_1";
const NOW = Date.UTC(2026, 10, 20, 15, 0);
const MIN = 60_000;
const PHONE = "5585999990000";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type T = TestConvex<typeof schema>;
type Hold = number | "until_returned";

/** Cliente com dois leads: o antigo (responsável Davi, sem assumir) e um mais novo, cada um com sua conversa. */
async function seed(t: T, hold: Hold) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-reply-hold",
      settings: {
        timezone: "America/Sao_Paulo", currency: "BRL",
        aiConfig: { enabled: false, autoAssign: false, handoffThreshold: 0.8, humanHold: { replyHoldMinutes: hold } },
      },
      createdAt: now, updatedAt: now,
    });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId, userId: await ctx.db.insert("users", {}), name: "Davi Moreira", role: "admin", type: "human",
      status: "active", createdAt: now, updatedAt: now,
    });
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Agente SDR", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
      permissions: {
        leads: "full", contacts: "full", inbox: "full", tasks: "full", reports: "view", team: "none",
        settings: "none", auditLogs: "none", apiKeys: "none",
      },
    } as any);
    await ctx.db.insert("apiKeys", {
      organizationId, teamMemberId: aiId, name: "agente", keyHash: await sha256Hex(AI_KEY), isActive: true, createdAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
      createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active",
      createdAt: now, updatedAt: now,
    } as any);
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", lastName: "Exemplo", phone: PHONE, whatsappNumber: PHONE,
      tags: [], createdAt: now, updatedAt: now,
    } as any);
    const pair = async (title: string, assignedTo?: Id<"teamMembers">) => {
      const leadId = await ctx.db.insert("leads", {
        organizationId, title, contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
        temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
        createdAt: now, updatedAt: now, ...(assignedTo ? { assignedTo } : {}),
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", messageCount: 0,
        createdAt: now, updatedAt: now,
      });
      return { leadId, conversationId };
    };
    const a = await pair("Antigo", humanId);
    const b = await pair("Novo");
    return { organizationId, humanId, aiId, configId, contactId, a, b };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** A equipe responde pelo app na conversa dada, pela porta de verdade. */
async function teamReplies(t: T, s: Seed, conversationId: Id<"conversations">) {
  const result = await t.run(async (ctx) => {
    const conversation = (await ctx.db.get(conversationId))!;
    return await noteHumanReply(ctx, { conversation, via: "app", at: Date.now(), senderMemberId: s.humanId });
  });
  expect(result.held).toBe(true);
}

async function send(t: T, conversationId: Id<"conversations">) {
  const res = await t.fetch("/api/v1/conversations/send", {
    method: "POST",
    headers: { "X-API-Key": AI_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId, content: "Oi" }),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const routedLead = async (t: T, s: Seed) =>
  (
    await t.mutation(internal.whatsapp.internalRouteInbound, {
      channel: { _id: s.configId, organizationId: s.organizationId, status: "active", provider: "bridge" },
      waId: PHONE,
    })
  ).leadId;

const holdOn = (t: T, leadId: Id<"leads">) =>
  t.run(async (ctx) => await personHoldOnLead(ctx, (await ctx.db.get(leadId))!));

describe.each<[string, Hold]>([
  ["com prazo", 30],
  ["até alguém devolver", "until_returned"],
])("espera por resposta humana %s não é 'uma pessoa atende o cliente'", (_name, hold) => {
  test("barra o agente no próprio lead e não no outro lead do contato", async () => {
    const t = trackT(convexTest(schema, modules));
    const s = await seed(t, hold);
    await teamReplies(t, s, s.a.conversationId);

    const own = await send(t, s.a.conversationId);
    expect(own.status).toBe(409);
    expect(own.json).toMatchObject({ code: "human_owns_conversation", humanReplied: true });
    expect(own.json.heldVia).toBeUndefined();

    expect((await send(t, s.b.conversationId)).status).toBe(201);
    expect(await holdOn(t, s.a.leadId)).toBeNull();
  });

  test("não gruda o roteamento: a entrada segue no lead mais novo", async () => {
    const t = trackT(convexTest(schema, modules));
    const s = await seed(t, hold);
    await teamReplies(t, s, s.a.conversationId);
    expect(await routedLead(t, s)).toBe(s.b.leadId);
  });

  test("'Assumir' por cima da espera: vale para o cliente, no roteamento e no outro lead", async () => {
    const t = trackT(convexTest(schema, modules));
    const s = await seed(t, hold);
    await teamReplies(t, s, s.a.conversationId);
    // O "Assumir" grava a pausa indefinida e limpa a marca da resposta (`aiPauseFields`).
    await t.run(async (ctx) => {
      await ctx.db.patch(s.a.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER, aiPauseInfo: undefined });
    });
    const other = await send(t, s.b.conversationId);
    expect(other.status).toBe(409);
    expect(other.json).toMatchObject({ heldVia: "contact", ownerMemberId: s.humanId });
    expect(await routedLead(t, s)).toBe(s.a.leadId);
  });
});

describe("prazo e precedência", () => {
  test("espera vencida é ignorada no próprio lead, no outro e no roteamento", async () => {
    const t = trackT(convexTest(schema, modules));
    const s = await seed(t, 30);
    await teamReplies(t, s, s.a.conversationId);
    vi.setSystemTime(NOW + 31 * MIN);
    expect((await send(t, s.a.conversationId)).status).toBe(201);
    expect((await send(t, s.b.conversationId)).status).toBe(201);
    expect(await holdOn(t, s.a.leadId)).toBeNull();
    expect(await routedLead(t, s)).toBe(s.b.leadId);
  });

  test("outro lead assumido e espera nesta conversa: responde a recusa sem prazo (heldVia contact)", async () => {
    const t = trackT(convexTest(schema, modules));
    const s = await seed(t, 30);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.a.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
    });
    await teamReplies(t, s, s.b.conversationId);
    const r = await send(t, s.b.conversationId);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ heldVia: "contact" });
    expect(r.json.retryAfterSeconds).toBeUndefined();
  });
});
