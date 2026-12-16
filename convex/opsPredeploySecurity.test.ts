/// <reference types="vite/client" />
/**
 * Ops de LEITURA do pré-deploy da rodada de segurança: webhooks em risco (`opsWebhookSecrets:internalListWebhooksAtRisk`)
 * e chaves de API com permissões próprias (`opsApiKeys:internalListKeysWithStoredPermissions`) ou que perdem
 * escrita pelos níveis novos (`opsApiKeys:internalListKeysAffectedByWriteLevels`). Nunca devolvem URL
 * completa, segredo nem hash; paginam por `cursor`.
 */
import { describe, expect, test } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import { webhookRiskReasons } from "./lib/webhookDelivery";
import { writeLevelReasons } from "./lib/recordAccess";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

describe("webhookRiskReasons (sem rede)", () => {
  test("cada motivo", () => {
    const ok = { url: "https://hooks.example.com/x", secretEncrypted: "enc" };
    expect(webhookRiskReasons(ok)).toEqual([]);
    expect(webhookRiskReasons({ ...ok, url: "http://hooks.example.com/x" })).toEqual(["http"]);
    expect(webhookRiskReasons({ ...ok, url: "https://10.0.0.5/x" })).toEqual(["private_ip"]);
    expect(webhookRiskReasons({ ...ok, url: "http://127.0.0.1:8080/x" })).toEqual(["http", "private_ip"]);
    expect(webhookRiskReasons({ ...ok, url: "https://169.254.169.254/latest" })).toEqual(["private_ip"]);
    expect(webhookRiskReasons({ ...ok, url: "https://[::1]/x" })).toEqual(["private_ip"]);
    expect(webhookRiskReasons({ ...ok, url: "https://localhost/x" })).toEqual(["internal_host"]);
    expect(webhookRiskReasons({ ...ok, url: "https://n8n.local/x" })).toEqual(["internal_host"]);
    expect(webhookRiskReasons({ ...ok, url: "https://svc.internal/x" })).toEqual(["internal_host"]);
    expect(webhookRiskReasons({ ...ok, url: "https://0x7f.1/x" })).toEqual(["ip_format"]);
    expect(webhookRiskReasons({ url: "https://hooks.example.com/x" })).toEqual(["no_secret"]);
    expect(webhookRiskReasons({ url: "https://hooks.example.com/x", secret: "" })).toEqual(["no_secret"]);
    expect(webhookRiskReasons({ url: "https://hooks.example.com/x", secret: "legado" })).toEqual([]);
  });
});

describe("opsWebhookSecrets:internalListWebhooksAtRisk", () => {
  test("lista só ativos com motivo; sai origin (sem caminho/segredo); pagina", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Org", slug: "org-risk", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
      });
      const mk = (url: string, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("webhooks", {
          organizationId, name: "w", url, events: ["lead.created"], isActive: true, createdAt: now, secretEncrypted: "enc", ...extra,
        } as any);
      return {
        organizationId,
        fine: await mk("https://hooks.example.com/abc?token=segredo"),
        http: await mk("http://hooks.example.com/abc?token=segredo"),
        priv: await mk("https://192.168.0.10/abc"),
        noSecret: await mk("https://hooks.example.com/sem", { secretEncrypted: undefined }),
        inactive: await mk("https://10.0.0.1/x", { isActive: false }),
      };
    });
    const res = await t.query(internal.opsWebhookSecrets.internalListWebhooksAtRisk, {});
    expect(res.isDone).toBe(true);
    expect(res.scanned).toBe(5);
    const byId = new Map(res.atRisk.map((r) => [r.webhookId, r]));
    expect([...byId.keys()].sort()).toEqual([ids.http, ids.priv, ids.noSecret].sort());
    expect(byId.get(ids.http)).toEqual({ webhookId: ids.http, organizationId: ids.organizationId, origin: "http://hooks.example.com", reasons: ["http"] });
    expect(byId.get(ids.priv)?.reasons).toEqual(["private_ip"]);
    expect(byId.get(ids.noSecret)?.reasons).toEqual(["no_secret"]);
    expect(JSON.stringify(res)).not.toMatch(/segredo|token|abc|enc/);
  });
});

describe("opsApiKeys:internalListKeysWithStoredPermissions", () => {
  test("só chaves com permissions gravadas; sem hash nem permissões na saída", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Org", slug: "org-keys", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
      });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, name: "Ana", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
      } as any);
      const withPerms = await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: memberId, name: "Integração", keyHash: "hash-secreto-1", isActive: true, createdAt: now,
        actsAs: "agent",
        permissions: {
          leads: "view_own", contacts: "view", inbox: "view_own", tasks: "view_own", reports: "none",
          team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "none",
        },
      } as any);
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: memberId, name: "Antiga", keyHash: "hash-secreto-2", isActive: true, createdAt: now,
      });
      return { organizationId, memberId, withPerms };
    });
    const res = await t.query(internal.opsApiKeys.internalListKeysWithStoredPermissions, { dryRun: true });
    expect(res.scanned).toBe(2);
    expect(res.keys).toEqual([
      { apiKeyId: ids.withPerms, name: "Integração", organizationId: ids.organizationId, teamMemberId: ids.memberId, isActive: true, actsAs: "agent" },
    ]);
    expect(JSON.stringify(res)).not.toMatch(/hash-secreto|view_own/);
  });
});

describe("writeLevelReasons (sem banco)", () => {
  const viewOnly = { ...DEFAULT_PERMISSIONS.agent, leads: "view_all", inbox: "view_all", tasks: "view_all" };
  test("papéis padrão não perdem nada; gerente limitado e membro só de leitura aparecem", () => {
    for (const role of ["admin", "manager", "agent", "ai"]) expect(writeLevelReasons({ role }, undefined)).toEqual([]);
    expect(writeLevelReasons({ role: "agent", permissions: viewOnly }, undefined)).toEqual([
      "no_write:leads",
      "no_write:inbox",
      "no_write:tasks",
    ]);
    const limitedManager = { ...DEFAULT_PERMISSIONS.manager, leads: "edit_own", tasks: "edit_own" };
    expect(writeLevelReasons({ role: "manager", permissions: limitedManager }, undefined)).toEqual(["own_only:leads", "own_only:tasks"]);
    // Papel legado (agent/ai) com edit_own continua editando o de colega.
    expect(writeLevelReasons({ role: "agent" }, undefined)).toEqual([]);
    expect(writeLevelReasons(null, undefined)).toEqual(["member_removed"]);
  });

  test("chave com permissões próprias acima do membro: stored_narrowed (e o que perde de escrita)", () => {
    expect(writeLevelReasons({ role: "agent", permissions: viewOnly }, DEFAULT_PERMISSIONS.admin)).toEqual([
      "no_write:leads",
      "no_write:inbox",
      "no_write:tasks",
      "stored_narrowed",
    ]);
    // Chave de admin gravada com o perfil de atendente: só os próprios leads/tarefas (o admin não é papel legado).
    expect(writeLevelReasons({ role: "admin" }, DEFAULT_PERMISSIONS.agent)).toEqual(["own_only:leads", "own_only:tasks"]);
  });
});

describe("opsApiKeys:internalListKeysAffectedByWriteLevels", () => {
  test("só chaves ativas com motivo; sem hash nem permissões; pagina", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Org", slug: "org-levels", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
      });
      const mk = (role: string, permissions?: unknown) =>
        ctx.db.insert("teamMembers", {
          organizationId, name: "Membro", role, type: "human", status: "active", createdAt: now, updatedAt: now, ...(permissions ? { permissions } : {}),
        } as any);
      const admin = await mk("admin");
      const reader = await mk("agent", { ...DEFAULT_PERMISSIONS.agent, leads: "view_all", inbox: "view_all", tasks: "view_all" });
      const key = (teamMemberId: any, name: string, isActive = true) =>
        ctx.db.insert("apiKeys", { organizationId, teamMemberId, name, keyHash: `hash-secreto-${name}`, isActive, createdAt: now });
      await key(admin, "ok");
      const readerKey = await key(reader, "leitura");
      await key(reader, "inativa", false);
      return { organizationId, reader, readerKey };
    });
    const res = await t.query(internal.opsApiKeys.internalListKeysAffectedByWriteLevels, {});
    expect(res.scanned).toBe(3);
    expect(res.isDone).toBe(true);
    expect(res.keys).toEqual([
      {
        apiKeyId: ids.readerKey, name: "leitura", organizationId: ids.organizationId, teamMemberId: ids.reader, role: "agent", lastUsed: null,
        reasons: ["no_write:leads", "no_write:inbox", "no_write:tasks"],
      },
    ]);
    expect(JSON.stringify(res)).not.toMatch(/hash-secreto|view_all/);
  });
});
