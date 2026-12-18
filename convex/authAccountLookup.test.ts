/// <reference types="vite/client" />
/**
 * `authHelpers.queryAuthAccountForCurrentUser` (troca de senha logado, `nodeActions`): acha a
 * conta de SENHA do usuário da sessão pelo índice `userIdAndProvider`, nunca a de outro usuário
 * nem a de outro provedor.
 */
import { describe, expect, test } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

async function seed(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const ana = await ctx.db.insert("users", {});
    const bia = await ctx.db.insert("users", {});
    const semSenha = await ctx.db.insert("users", {});
    await ctx.db.insert("authAccounts", { userId: bia, provider: "password", providerAccountId: "bia@cliente.com.br", secret: "hash-bia" });
    await ctx.db.insert("authAccounts", { userId: ana, provider: "password", providerAccountId: "ana@cliente.com.br", secret: "hash-ana" });
    await ctx.db.insert("authAccounts", { userId: semSenha, provider: "google", providerAccountId: "g-123" });
    return { ana, bia, semSenha };
  });
}

describe("queryAuthAccountForCurrentUser", () => {
  test("devolve a conta de senha do usuário da sessão", async () => {
    const t = convexTest(schema, modules);
    const u = await seed(t);
    const r = await t.withIdentity({ subject: `${u.ana}|s1` }).query(internal.authHelpers.queryAuthAccountForCurrentUser, {});
    expect(r).toMatchObject({ userId: u.ana, provider: "password", providerAccountId: "ana@cliente.com.br" });
  });

  test("usuário só com outro provedor ou sem sessão = null", async () => {
    const t = convexTest(schema, modules);
    const u = await seed(t);
    expect(await t.withIdentity({ subject: `${u.semSenha}|s1` }).query(internal.authHelpers.queryAuthAccountForCurrentUser, {})).toBeNull();
    expect(await t.query(internal.authHelpers.queryAuthAccountForCurrentUser, {})).toBeNull();
  });
});
