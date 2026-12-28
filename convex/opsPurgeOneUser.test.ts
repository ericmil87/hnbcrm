/// <reference types="vite/client" />
/**
 * Purga de UMA conta de usuário sem empresa (`opsPurge.internalPurgeOneUser`): travas
 * (deployment, e-mail, vínculo com empresa, super-admin), dry run sem escrita e execução
 * que apaga só o alvo.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DEPLOY = "test-deploy-123";

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.stubEnv("CONVEX_SITE_URL", `https://${DEPLOY}.convex.site`);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", "dona@plataforma.test");
  t = convexTest(schema, modules);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function mkUser(email: string): Promise<Id<"users">> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email });
    await ctx.db.insert("authAccounts", { userId, provider: "password", providerAccountId: email });
    const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1000 });
    await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: Date.now() + 1000 });
    return userId;
  });
}

async function counts() {
  return await t.run(async (ctx) => ({
    users: (await ctx.db.query("users").take(50)).length,
    accounts: (await ctx.db.query("authAccounts").take(50)).length,
    sessions: (await ctx.db.query("authSessions").take(50)).length,
    tokens: (await ctx.db.query("authRefreshTokens").take(50)).length,
  }));
}

describe("internalPurgeOneUser", () => {
  test("dry run é o padrão e não apaga nada", async () => {
    const userId = await mkUser("orfa@exemplo.test");
    const out = await t.mutation(internal.opsPurge.internalPurgeOneUser, {
      userId, confirmEmail: "Orfa@Exemplo.test", confirmDeployment: DEPLOY,
    });
    expect(out).toMatchObject({ dryRun: true, deleted: false, sessions: 1, accounts: 1, devices: 0 });
    expect(await counts()).toEqual({ users: 1, accounts: 1, sessions: 1, tokens: 1 });
  });

  test("execução real apaga só a conta alvo, com sessões e tokens", async () => {
    const userId = await mkUser("orfa@exemplo.test");
    await mkUser("outra@exemplo.test");
    const out = await t.mutation(internal.opsPurge.internalPurgeOneUser, {
      userId, confirmEmail: "orfa@exemplo.test", confirmDeployment: DEPLOY, dryRun: false,
    });
    expect(out.deleted).toBe(true);
    expect(await counts()).toEqual({ users: 1, accounts: 1, sessions: 1, tokens: 1 });
    expect(await t.run((ctx) => ctx.db.get(userId))).toBeNull();
  });

  test("recusa deployment errado e e-mail que não casa", async () => {
    const userId = await mkUser("orfa@exemplo.test");
    await expect(t.mutation(internal.opsPurge.internalPurgeOneUser, {
      userId, confirmEmail: "orfa@exemplo.test", confirmDeployment: "outro", dryRun: false,
    })).rejects.toThrow(/confirmDeployment/);
    await expect(t.mutation(internal.opsPurge.internalPurgeOneUser, {
      userId, confirmEmail: "errado@exemplo.test", confirmDeployment: DEPLOY, dryRun: false,
    })).rejects.toThrow(/confirmEmail/);
    expect((await counts()).users).toBe(1);
  });

  test("recusa conta que pertence a uma empresa, mesmo como membro removido", async () => {
    const userId = await mkUser("membro@exemplo.test");
    await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Org Fictícia", slug: "org-ficticia",
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name: "Membro", role: "agent", type: "human", status: "active",
        removedAt: now, createdAt: now, updatedAt: now,
      });
    });
    await expect(t.mutation(internal.opsPurge.internalPurgeOneUser, {
      userId, confirmEmail: "membro@exemplo.test", confirmDeployment: DEPLOY, dryRun: false,
    })).rejects.toThrow(/pertence a uma empresa/);
    expect((await counts()).users).toBe(1);
  });

  test("recusa conta da lista de super-admin", async () => {
    const userId = await mkUser("dona@plataforma.test");
    await expect(t.mutation(internal.opsPurge.internalPurgeOneUser, {
      userId, confirmEmail: "dona@plataforma.test", confirmDeployment: DEPLOY,
    })).rejects.toThrow(/super-admin/);
  });
});
