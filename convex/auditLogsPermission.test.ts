/// <reference types="vite/client" />
/**
 * `auditLogs.getAuditLogs` / `getAuditLogFilters` respeitam a permissão `auditLogs: view`: quem não a
 * tem recebe a resposta vazia (mesma forma, sem erro: PWAs antigos chamam no painel inicial para todo
 * papel). Restrito pela Carteira por responsável continua vazio mesmo com a permissão.
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import { resolvePermissions } from "./lib/permissions";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const EMPTY = { logs: [], nextCursor: null, hasMore: false };

async function seed(moduleOn: boolean) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Auditoria", slug: `org-aud-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn } },
      createdAt: now, updatedAt: now,
    } as never);
    const mk = async (name: string, role: "admin" | "manager" | "agent", orgId = organizationId) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: orgId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const agent = await mk("Agente", "agent");
    const agentView = await mk("AgenteComAuditoria", "agent");
    await ctx.db.patch(agentView.memberId, {
      permissions: { ...DEFAULT_PERMISSIONS.agent, auditLogs: "view" } as never,
    });
    const otherOrg = await ctx.db.insert("organizations", {
      name: "Outra", slug: `org-x-${Math.random().toString(36).slice(2)}`, settings: { timezone: "UTC", currency: "BRL" }, createdAt: now, updatedAt: now,
    } as never);
    const outsider = await mk("Forasteiro", "admin", otherOrg);
    await ctx.db.insert("auditLogs", {
      organizationId, entityType: "lead", entityId: "x", action: "delete", actorId: admin.memberId, actorType: "human",
      changes: { before: { title: "SEGREDO-AUDITORIA" } }, severity: "high", createdAt: now,
    } as never);
    return { organizationId, admin, manager, agent, agentView, outsider };
  });
}
const as = (m: { userId: string }) => t.withIdentity({ subject: `${m.userId}|s1` });

test("defaults: só admin e gerente têm auditLogs:view", () => {
  expect(resolvePermissions("admin").auditLogs).toBe("view");
  expect(resolvePermissions("manager").auditLogs).toBe("view");
  expect(resolvePermissions("agent").auditLogs).toBe("none");
});

test("agente sem a permissão recebe a página vazia (sem erro) e nenhum ator", async () => {
  const s = await seed(false);
  const res = await as(s.agent).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId });
  expect(res).toEqual(EMPTY);
  const filters = (await as(s.agent).query(api.auditLogs.getAuditLogFilters, { organizationId: s.organizationId })) as { actors: unknown[]; entityTypes: unknown[] };
  expect(filters.actors).toEqual([]);
  expect(filters.entityTypes.length).toBeGreaterThan(0);
});

test("agente com auditLogs:view explícito (módulo desligado), admin e gerente veem os logs", async () => {
  const s = await seed(false);
  for (const m of [s.agentView, s.admin, s.manager]) {
    const res = (await as(m).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })) as { logs: unknown[] };
    expect(JSON.stringify(res.logs)).toContain("SEGREDO-AUDITORIA");
    const filters = (await as(m).query(api.auditLogs.getAuditLogFilters, { organizationId: s.organizationId })) as { actors: unknown[] };
    expect(filters.actors.length).toBeGreaterThan(0);
  }
});

test("restrito (módulo ligado) com a permissão continua vazio; admin e gerente não mudam", async () => {
  const s = await seed(true);
  expect(await as(s.agentView).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })).toEqual(EMPTY);
  const filters = (await as(s.agentView).query(api.auditLogs.getAuditLogFilters, { organizationId: s.organizationId })) as { actors: unknown[] };
  expect(filters.actors).toEqual([]);
  const res = (await as(s.admin).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })) as { logs: unknown[] };
  expect(res.logs).toHaveLength(1);
});

test("não-membro continua recebendo erro de autorização", async () => {
  const s = await seed(false);
  await expect(as(s.outsider).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })).rejects.toThrow("Not authorized");
});
