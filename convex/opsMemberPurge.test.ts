/// <reference types="vite/client" />
/**
 * `opsMemberPurge.internalPurgeMistakenMember`: apaga o vínculo de quem foi convidado por engano e
 * removido, sem rastro operacional. Dry run padrão, recusas (ativo, outra org, IA, rastro), caminho feliz
 * (linhas efêmeras saem, conta e vínculo em outra org ficam, histórico fica), idempotência, reconvite
 * cria linha nova e o seletor de orgs aguenta usuário sem vínculo.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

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
    const mkOrg = (slug: string) =>
      ctx.db.insert("organizations", {
        name: `Org ${slug}`,
        slug,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now,
        updatedAt: now,
      });
    const orgA = await mkOrg("org-errada");
    const orgB = await mkOrg("org-certa");

    const adminUser = await ctx.db.insert("users", { name: "Admin Fictício", email: "admin@exemplo.test" });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId: orgA, userId: adminUser, name: "Admin Fictício", email: "admin@exemplo.test",
      role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });

    // Pessoa convidada por engano na org A; já tem vínculo de verdade na org B.
    const userId = await ctx.db.insert("users", { name: "Zuleica Teste", email: "zuleica@exemplo.test" });
    await ctx.db.insert("authAccounts", { userId, provider: "password", providerAccountId: "zuleica@exemplo.test" });
    await ctx.db.insert("authSessions", { userId, expirationTime: now + 86_400_000 });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId: orgA, userId, name: "Zuleica Teste", email: "zuleica@exemplo.test",
      role: "agent", type: "human", status: "active", invitedBy: adminId, createdAt: now, updatedAt: now,
    });
    const otherMembershipId = await ctx.db.insert("teamMembers", {
      organizationId: orgB, userId, name: "Zuleica Teste", email: "zuleica@exemplo.test",
      role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });

    // Linhas efêmeras do vínculo errado.
    await ctx.db.insert("notifications", {
      organizationId: orgA, memberId, type: "new_message", title: "Nova mensagem", createdAt: now,
    } as never);
    await ctx.db.insert("notificationSeen", { organizationId: orgA, memberId, seenAt: now });
    await ctx.db.insert("notificationPreferences", {
      organizationId: orgA, teamMemberId: memberId,
      invite: true, handoffRequested: true, handoffResolved: true, taskOverdue: true, taskAssigned: true,
      leadAssigned: true, newMessage: true, dailyDigest: true, createdAt: now, updatedAt: now,
    } as never);
    await ctx.db.insert("onboardingProgress", {
      organizationId: orgA, teamMemberId: memberId, wizardCompleted: false, wizardCurrentStep: 0,
      checklistDismissed: false, seenSpotlights: [], celebratedMilestones: [], createdAt: now, updatedAt: now,
    });
    // Linha da org B do mesmo usuário: nunca tocada.
    await ctx.db.insert("notificationPreferences", {
      organizationId: orgB, teamMemberId: otherMembershipId,
      invite: true, handoffRequested: true, handoffResolved: true, taskOverdue: true, taskAssigned: true,
      leadAssigned: true, newMessage: true, dailyDigest: true, createdAt: now, updatedAt: now,
    } as never);

    // Histórico: convite (sobre o membro) e uma ação dele.
    await ctx.db.insert("auditLogs", {
      organizationId: orgA, entityType: "teamMember", entityId: memberId, action: "create",
      actorId: adminId, actorType: "human", severity: "high", createdAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: orgA, entityType: "teamMember", entityId: memberId, action: "update",
      actorId: memberId, actorType: "human", severity: "low", createdAt: now,
    });

    return { orgA, orgB, adminUser, adminId, userId, memberId, otherMembershipId };
  });
}

type Seed = Awaited<ReturnType<typeof seed>>;

async function removeViaUi(s: Seed) {
  await t.withIdentity({ subject: `${s.adminUser}|s1` }).mutation(api.teamMembers.removeTeamMember, { teamMemberId: s.memberId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

const purge = (s: Seed, extra: { dryRun?: boolean; organizationId?: Id<"organizations">; teamMemberId?: Id<"teamMembers"> } = {}) =>
  t.mutation(internal.opsMemberPurge.internalPurgeMistakenMember, {
    organizationId: extra.organizationId ?? s.orgA,
    teamMemberId: extra.teamMemberId ?? s.memberId,
    ...(extra.dryRun !== undefined ? { dryRun: extra.dryRun } : {}),
  });

async function seedLead(s: Seed, assignedTo?: Id<"teamMembers">) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const boardId = await ctx.db.insert("boards", {
      organizationId: s.orgA, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId: s.orgA, boardId, name: "Novo", color: "#6366f1", order: 0,
      isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId: s.orgA, firstName: "Cliente", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.orgA, title: "Lead fictício", contactId, boardId, stageId,
      ...(assignedTo ? { assignedTo } : {}),
      value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    return { leadId, contactId };
  });
}

describe("internalPurgeMistakenMember", () => {
  test("dry run é o padrão e não muda nada", async () => {
    const s = await seed();
    await removeViaUi(s);
    const r = await purge(s);
    expect(r).toMatchObject({ ok: true, dryRun: true, deleted: false, blocking: [], unverified: [] });
    expect(r.member).toMatchObject({ nameMasked: "Z***", role: "agent", legacyInactive: false, hasOtherOrgMemberships: true });
    expect(JSON.stringify(r)).not.toContain("zuleica@");
    expect(JSON.stringify(r)).not.toContain("Zuleica");
    const tables = Object.fromEntries(r.ephemeral.map((e) => [e.table, e.count]));
    expect(tables).toMatchObject({ notifications: 1, notificationSeen: 1, notificationPreferences: 1, onboardingProgress: 1 });
    expect(r.history.auditLogsAsActor).toBe(1);
    expect(await t.run(async (ctx) => (await ctx.db.get(s.memberId)) !== null)).toBe(true);
    expect(
      await t.run(async (ctx) => (await ctx.db.query("notifications").withIndex("by_member_and_created", (q) => q.eq("memberId", s.memberId)).collect()).length),
    ).toBe(1);
  });

  test("recusa membro ativo", async () => {
    const s = await seed();
    const r = await purge(s, { dryRun: false });
    expect(r).toMatchObject({ ok: false, reason: "not_removed", deleted: false });
    expect(await t.run(async (ctx) => (await ctx.db.get(s.memberId)) !== null)).toBe(true);
  });

  test("recusa id de outra org (mesma resposta de id inexistente)", async () => {
    const s = await seed();
    await removeViaUi(s);
    const r = await purge(s, { dryRun: false, organizationId: s.orgB });
    expect(r).toMatchObject({ ok: false, reason: "not_found", deleted: false });
    expect(r.member).toBeUndefined();
    expect(await t.run(async (ctx) => (await ctx.db.get(s.memberId)) !== null)).toBe(true);
  });

  test("recusa membro IA", async () => {
    const s = await seed();
    const aiId = await t.run(async (ctx) =>
      ctx.db.insert("teamMembers", {
        organizationId: s.orgA, name: "Robô", role: "ai", type: "ai", status: "inactive", removedAt: Date.now(),
        createdAt: Date.now(), updatedAt: Date.now(),
      }),
    );
    expect(await purge(s, { dryRun: false, teamMemberId: aiId })).toMatchObject({ ok: false, reason: "not_human" });
  });

  test("recusa quem tem lead atribuído", async () => {
    const s = await seed();
    await seedLead(s, s.memberId);
    await removeViaUi(s);
    const r = await purge(s, { dryRun: false });
    expect(r).toMatchObject({ ok: false, reason: "has_footprint", deleted: false });
    expect(r.blocking).toContainEqual({ table: "leads", count: 1 });
    expect(await t.run(async (ctx) => (await ctx.db.get(s.memberId)) !== null)).toBe(true);
  });

  test("recusa quem já recebeu um lead, mesmo sem ser mais o responsável (registro de atribuição)", async () => {
    const s = await seed();
    const { leadId } = await seedLead(s);
    await t.run((ctx) =>
      ctx.db.insert("leadAssignments", {
        organizationId: s.orgA, leadId, memberId: s.memberId, assignedAt: Date.now(), via: "app", endedAt: Date.now(), endReason: "reassigned",
      })
    );
    await removeViaUi(s);
    expect(await purge(s, { dryRun: false })).toMatchObject({ ok: false, reason: "has_footprint", blocking: [{ table: "leadAssignments", count: 1 }] });
  });

  test("recusa quem mandou mensagem e quem está em assigneeIds de tarefa (campos sem índice)", async () => {
    const s = await seed();
    const { leadId } = await seedLead(s);
    await removeViaUi(s);
    await t.run(async (ctx) => {
      const now = Date.now();
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: s.orgA, leadId, channel: "whatsapp", status: "active", messageCount: 1, createdAt: now, updatedAt: now,
      } as never);
      // leadContact: none (fixture de teste)
      await ctx.db.insert("messages", {
        organizationId: s.orgA, conversationId, direction: "outbound", senderType: "human", senderId: s.memberId,
        content: "oi", contentType: "text", isInternal: false, createdAt: now,
      } as never);
      await ctx.db.insert("tasks", {
        organizationId: s.orgA, title: "Ligar", type: "task", status: "pending", priority: "medium",
        createdBy: s.adminId, assigneeIds: [s.adminId, s.memberId], createdAt: now, updatedAt: now,
      } as never);
    });
    const r = await purge(s, { dryRun: false });
    expect(r).toMatchObject({ ok: false, reason: "has_footprint", deleted: false });
    const tables = r.blocking.map((b) => b.table);
    expect(tables).toContain("messages");
    expect(tables).toContain("tasks");
  });

  test("caminho feliz: apaga o vínculo e o efêmero; conta, outra org e histórico ficam; idempotente", async () => {
    const s = await seed();
    await removeViaUi(s);
    const r = await purge(s, { dryRun: false });
    expect(r).toMatchObject({ ok: true, dryRun: false, deleted: true, blocking: [], unverified: [] });

    const after = await t.run(async (ctx) => {
      const auditAbout = await ctx.db
        .query("auditLogs")
        .withIndex("by_entity", (q) => q.eq("entityType", "teamMember").eq("entityId", s.memberId))
        .collect();
      return {
        member: await ctx.db.get(s.memberId),
        other: await ctx.db.get(s.otherMembershipId),
        user: await ctx.db.get(s.userId),
        accounts: (await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", s.userId)).collect()).length,
        sessions: (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", s.userId)).collect()).length,
        notifications: (await ctx.db.query("notifications").withIndex("by_member_and_created", (q) => q.eq("memberId", s.memberId)).collect()).length,
        seen: (await ctx.db.query("notificationSeen").withIndex("by_member", (q) => q.eq("memberId", s.memberId)).collect()).length,
        prefsA: (await ctx.db.query("notificationPreferences").withIndex("by_member", (q) => q.eq("teamMemberId", s.memberId)).collect()).length,
        prefsB: (await ctx.db.query("notificationPreferences").withIndex("by_member", (q) => q.eq("teamMemberId", s.otherMembershipId)).collect()).length,
        progress: (await ctx.db.query("onboardingProgress").withIndex("by_organization_and_member", (q) => q.eq("organizationId", s.orgA).eq("teamMemberId", s.memberId)).collect()).length,
        auditAbout,
        auditAsActor: (await ctx.db.query("auditLogs").withIndex("by_organization_and_actor", (q) => q.eq("organizationId", s.orgA).eq("actorId", s.memberId)).collect()).length,
      };
    });
    expect(after.member).toBeNull();
    expect(after.other).not.toBeNull();
    expect(after.other?.removedAt).toBeUndefined();
    expect(after.user).not.toBeNull();
    expect(after.accounts).toBe(1);
    expect(after.sessions).toBe(1);
    expect(after).toMatchObject({ notifications: 0, seen: 0, prefsA: 0, prefsB: 1, progress: 0, auditAsActor: 1 });
    // convite + ação dele + remoção pela tela + purga
    expect(after.auditAbout).toHaveLength(4);
    const purgeAudit = after.auditAbout.find((a) => a.metadata?.purge === true);
    expect(purgeAudit).toMatchObject({ action: "delete", actorType: "system", organizationId: s.orgA });
    expect(purgeAudit?.metadata).toMatchObject({ purge: true, reason: "mistaken_invite" });
    expect(JSON.stringify(purgeAudit)).not.toContain("zuleica@");

    // Histórico com o membro ausente resolve como "Desconhecido" sem quebrar.
    const logs = await t.withIdentity({ subject: `${s.adminUser}|s1` }).query(api.auditLogs.getAuditLogs, { organizationId: s.orgA } as never);
    const rows = (Array.isArray(logs) ? logs : (logs as { logs: unknown[] }).logs) as Array<{ actorId?: string; actorName: string }>;
    expect(rows.find((l) => l.actorId === s.memberId)?.actorName).toBe("Desconhecido");

    // Idempotente: segunda chamada reconhece a purga e não escreve.
    const again = await purge(s, { dryRun: false });
    expect(again).toMatchObject({ ok: true, alreadyPurged: true, deleted: false });
    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "teamMember").eq("entityId", s.memberId)).collect()).length,
    );
    expect(audits).toBe(4);
  });

  test("seletor de orgs sem vínculo devolve lista vazia e reconvite cria linha nova", async () => {
    const s = await seed();
    // Só o vínculo errado: tira a org B.
    await t.run(async (ctx) => ctx.db.delete(s.otherMembershipId));
    await removeViaUi(s);
    expect((await purge(s, { dryRun: false })).deleted).toBe(true);

    const orgs = await t.withIdentity({ subject: `${s.userId}|s1` }).query(api.organizations.getUserOrganizations, {});
    expect(orgs).toEqual([]);

    const res = await t.mutation(internal.teamMembers.internalUpsertInvitedMember, {
      organizationId: s.orgA, userId: s.userId, name: "Zuleica Teste", email: "zuleica@exemplo.test",
      role: "agent", invitedBy: s.adminId, mustChangePassword: false,
    });
    expect(res.outcome).toBe("created");
    expect(res.teamMemberId).not.toBe(s.memberId);
    const orgs2 = await t.withIdentity({ subject: `${s.userId}|s1` }).query(api.organizations.getUserOrganizations, {});
    expect((orgs2 as Array<{ _id: string }>).map((o) => o._id)).toEqual([s.orgA]);
  });
});
