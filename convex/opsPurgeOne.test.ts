/// <reference types="vite/client" />
/**
 * Purga de UMA org nomeada (`opsPurge.internalPurgeOneOrganization`): travas
 * (deployment, slug, cliente/legacy/quiet/assinatura viva), dry run sem escrita
 * e execução em lotes que apaga só a org alvo, preserva a outra org e nunca
 * toca em usuários/auth.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DEPLOY = "test-deploy-123";

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("CONVEX_SITE_URL", `https://${DEPLOY}.convex.site`);
  vi.stubEnv("OPS_PURGE_PROTECTED_SLUGS", "org-protegida, outra-protegida");
  t = convexTest(schema, modules);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Billing = Omit<NonNullable<Doc<"organizations">["billing"]>, "updatedAt">;

async function mkOrg(slug: string, billing: Billing | null = { status: "read_only", plan: "essencial" }) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("organizations", {
      name: `Org ${slug}`,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(billing ? { billing: { ...billing, updatedAt: now } } : {}),
      createdAt: now,
      updatedAt: now,
    });
  });
}

/** Membro humano com conta (users + authAccounts + sessão), contato, conversa e `messages` mensagens. */
async function fillOrg(organizationId: Id<"organizations">, messages: number, userId?: Id<"users">) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const uid = userId ?? (await ctx.db.insert("users", { name: "Pessoa" }));
    if (!userId) {
      await ctx.db.insert("authAccounts", { userId: uid, provider: "password", providerAccountId: `acc-${uid}` });
      await ctx.db.insert("authSessions", { userId: uid, expirationTime: now + 86400000 });
    }
    await ctx.db.insert("teamMembers", {
      organizationId, userId: uid, name: "Pessoa", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cli", tags: [], createdAt: now, updatedAt: now });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, channel: "whatsapp", status: "active", messageCount: messages, lastMessageAt: now + messages, createdAt: now, updatedAt: now,
    } as never);
    for (let i = 0; i < messages; i++) {
      await ctx.db.insert("messages", {
        organizationId, conversationId, direction: "inbound", senderType: "contact", content: `m${i}`, contentType: "text", isInternal: false, createdAt: now + i,
      } as never);
    }
    return { userId: uid, contactId, conversationId };
  });
}

async function countFor(organizationId: Id<"organizations">) {
  return await t.run(async (ctx) => ({
    org: (await ctx.db.get(organizationId)) !== null,
    members: (await ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).length,
    contacts: (await ctx.db.query("contacts").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).length,
    conversations: (await ctx.db.query("conversations").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).length,
    messages: (await ctx.db.query("messages").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).length,
  }));
}

const purge = (organizationId: Id<"organizations">, confirmSlug: string, extra: { dryRun?: boolean; confirmDeployment?: string } = {}) =>
  t.mutation(internal.opsPurge.internalPurgeOneOrganization, { organizationId, confirmSlug, confirmDeployment: DEPLOY, ...extra });

describe("internalPurgeOneOrganization", () => {
  test("sem OPS_PURGE_PROTECTED_SLUGS recusa execução real, mas o dry run roda", async () => {
    vi.stubEnv("OPS_PURGE_PROTECTED_SLUGS", "");
    const org = await mkOrg("alvo");
    await expect(purge(org, "alvo", { dryRun: false })).rejects.toThrow(/OPS_PURGE_PROTECTED_SLUGS/);
    expect((await purge(org, "alvo")).dryRun).toBe(true);
  });

  test("recusa slug errado e deployment errado sem apagar nada", async () => {
    const org = await mkOrg("alvo");
    await fillOrg(org, 2);
    await expect(purge(org, "outra", { dryRun: false })).rejects.toThrow(/confirmSlug/);
    await expect(purge(org, "", { dryRun: false })).rejects.toThrow(/confirmSlug/);
    await expect(purge(org, "alvo", { dryRun: false, confirmDeployment: "careful-anaconda-127" })).rejects.toThrow(/confirmDeployment/);
    expect(await countFor(org)).toEqual({ org: true, members: 1, contacts: 1, conversations: 1, messages: 2 });
  });

  test("recusa legacy, quiet, sem billing, pagante, teste e assinatura viva", async () => {
    const cases: [string, Billing | null, RegExp][] = [
      ["vip-legacy", { status: "legacy", quiet: true } as Billing, /billing.quiet|legacy/],
      ["so-legacy", { status: "legacy" }, /legacy/],
      ["sem-billing", null, /sem billing/],
      ["pagante", { status: "active", plan: "essencial" }, /active/],
      ["devendo", { status: "past_due", plan: "essencial" }, /past_due/],
      ["em-teste", { status: "trial", plan: "profissional" }, /trial/],
    ];
    for (const [slug, billing, re] of cases) {
      const org = await mkOrg(slug, billing);
      await fillOrg(org, 1);
      await expect(purge(org, slug)).rejects.toThrow(re);
      await expect(purge(org, slug, { dryRun: false })).rejects.toThrow(re);
      expect((await countFor(org)).org).toBe(true);
    }
    // read_only mas com assinatura viva no Asaas (ou checkout pendente) também fica.
    const subOrg = await mkOrg("com-assinatura");
    const pendOrg = await mkOrg("com-checkout");
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("orgSubscriptions", { organizationId: subOrg, providerSubscriptionId: "sub_fake_1", createdAt: now, updatedAt: now } as never);
      await ctx.db.insert("orgSubscriptions", { organizationId: pendOrg, pendingCheckoutId: "chk_fake_1", createdAt: now, updatedAt: now } as never);
    });
    await expect(purge(subOrg, "com-assinatura", { dryRun: false })).rejects.toThrow(/assinatura ativa/);
    await expect(purge(pendOrg, "com-checkout", { dryRun: false })).rejects.toThrow(/pendente/);
    // slug protegido, mesmo cancelado.
    const prot = await mkOrg("org-protegida", { status: "canceled", plan: "essencial" });
    await expect(purge(prot, "org-protegida", { dryRun: false })).rejects.toThrow(/protegido/);
  });

  test("dry run devolve contagens e última atividade sem apagar", async () => {
    const org = await mkOrg("alvo", { status: "canceled", plan: "essencial" });
    await fillOrg(org, 3);
    const res = await purge(org, "alvo");
    expect(res.dryRun).toBe(true);
    expect(res.billingStatus).toBe("canceled");
    const counts = Object.fromEntries((res.counts ?? []).map((c) => [c.table, c.count]));
    expect(counts).toMatchObject({ messages: 3, conversations: 1, contacts: 1, teamMembers: 1 });
    expect(res.lastMessageAt).toBeTypeOf("number");
    expect(res.lastConversationAt).toBeTypeOf("number");
    expect(res.orgRemoved).toBe(false);
    expect(res.rescheduled).toBe(false);
    expect(await countFor(org)).toEqual({ org: true, members: 1, contacts: 1, conversations: 1, messages: 3 });
  });

  test("execução real apaga só a alvo em lotes, preserva a outra org e os usuários", async () => {
    const target = await mkOrg("alvo");
    const other = await mkOrg("vizinha");
    // > 1 lote (180) para exercitar o reagendamento; membro compartilhado com a vizinha.
    const { userId } = await fillOrg(target, 400);
    await fillOrg(other, 5, userId);
    const first = await purge(target, "alvo", { dryRun: false });
    expect(first.rescheduled).toBe(true);
    expect(first.orgRemoved).toBe(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await countFor(target)).toEqual({ org: false, members: 0, contacts: 0, conversations: 0, messages: 0 });
    expect(await countFor(other)).toEqual({ org: true, members: 1, contacts: 1, conversations: 1, messages: 5 });
    await t.run(async (ctx) => {
      expect(await ctx.db.get(userId)).not.toBeNull();
      expect((await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", userId)).collect()).length).toBe(1);
      expect((await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()).length).toBe(1);
      const audits = await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", target)).collect();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ entityType: "organization", action: "delete", severity: "high", actorType: "system" });
      expect(audits[0].metadata?.deletedDocs).toBeGreaterThanOrEqual(403);
    });
    // Rodar de novo: a org não existe mais.
    await expect(purge(target, "alvo", { dryRun: false })).rejects.toThrow(/não existe/);
  });
});
