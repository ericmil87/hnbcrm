/// <reference types="vite/client" />
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import { matchUiLocale, memberUiLocale } from "./lib/uiLocale";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function seed(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const org = async (slug: string) =>
      await ctx.db.insert("organizations", {
        name: slug, slug,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now, updatedAt: now,
      });
    const orgA = await org("a");
    const orgB = await org("b");
    const orgC = await org("c");
    const orgD = await org("d");
    const user = await ctx.db.insert("users", {});
    const other = await ctx.db.insert("users", {});
    const mk = async (organizationId: any, userId: any, extra: object = {}) =>
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name: "M", role: "admin", type: "human",
        status: "active", createdAt: now, updatedAt: now, ...extra,
      });
    const mA = await mk(orgA, user);
    const mB = await mk(orgB, user);
    const mRemoved = await mk(orgC, user, { removedAt: now });
    const mOther = await mk(orgA, other);
    const mAi = await ctx.db.insert("teamMembers", {
      organizationId: orgA, name: "IA", role: "ai", type: "ai",
      status: "active", createdAt: now, updatedAt: now,
    });
    return { orgA, orgB, orgC, orgD, user, other, mA, mB, mRemoved, mOther, mAi };
  });
}

describe("setMyUiLocale", () => {
  test("grava e getCurrentTeamMember devolve; replica nas duas orgs", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const as = t.withIdentity({ subject: `${s.user}|s1` });
    await as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "es" });
    expect((await as.query(api.teamMembers.getCurrentTeamMember, { organizationId: s.orgA }))?.uiLocale).toBe("es");
    expect((await as.query(api.teamMembers.getCurrentTeamMember, { organizationId: s.orgB }))?.uiLocale).toBe("es");
  });

  test("não altera removida, IA nem outra pessoa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const as = t.withIdentity({ subject: `${s.user}|s1` });
    await as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "en" });
    await t.run(async (ctx) => {
      expect((await ctx.db.get(s.mRemoved))?.uiLocale).toBeUndefined();
      expect((await ctx.db.get(s.mAi))?.uiLocale).toBeUndefined();
      expect((await ctx.db.get(s.mOther))?.uiLocale).toBeUndefined();
      expect((await ctx.db.get(s.mA))?.uiLocale).toBe("en");
    });
  });

  test("isolamento: cada pessoa mantém o próprio idioma", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const as = t.withIdentity({ subject: `${s.user}|s1` });
    const asOther = t.withIdentity({ subject: `${s.other}|s2` });
    await as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "es" });
    await asOther.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "en" });
    await t.run(async (ctx) => {
      expect((await ctx.db.get(s.mA))?.uiLocale).toBe("es");
      expect((await ctx.db.get(s.mB))?.uiLocale).toBe("es");
      expect((await ctx.db.get(s.mOther))?.uiLocale).toBe("en");
    });
  });

  test("sem autenticação lança", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(
      t.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "es" }),
    ).rejects.toThrow();
    await t.run(async (ctx) => {
      expect((await ctx.db.get(s.mA))?.uiLocale).toBeUndefined();
    });
  });

  test("org da qual não é membro lança", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const as = t.withIdentity({ subject: `${s.user}|s1` });
    await expect(
      as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgD, locale: "es" }),
    ).rejects.toThrow();
  });

  test("valor fora da lista é rejeitado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const as = t.withIdentity({ subject: `${s.user}|s1` });
    await expect(
      as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "fr" as any }),
    ).rejects.toThrow();
  });

  test("gravar o mesmo idioma não altera updatedAt", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const as = t.withIdentity({ subject: `${s.user}|s1` });
    await as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "es" });
    const before = await t.run(async (ctx) => (await ctx.db.get(s.mA))?.updatedAt);
    vi.advanceTimersByTime(60_000);
    await as.mutation(api.teamMembers.setMyUiLocale, { organizationId: s.orgA, locale: "es" });
    const after = await t.run(async (ctx) => (await ctx.db.get(s.mA))?.updatedAt);
    expect(after).toBe(before);
  });
});

describe("matchUiLocale", () => {
  test("mapeia pelo subtag primário", () => {
    expect(matchUiLocale("es-MX")).toBe("es");
    expect(matchUiLocale("en-AU")).toBe("en");
    expect(matchUiLocale("pt-PT")).toBe("pt-BR");
    expect(matchUiLocale("fr")).toBeUndefined();
    expect(matchUiLocale(undefined)).toBeUndefined();
  });
});

describe("memberUiLocale", () => {
  test("devolve o valor válido ou pt-BR", () => {
    expect(memberUiLocale({ uiLocale: "es" })).toBe("es");
    expect(memberUiLocale({ uiLocale: "en" })).toBe("en");
    expect(memberUiLocale({ uiLocale: "fr" })).toBe("pt-BR");
    expect(memberUiLocale({})).toBe("pt-BR");
    expect(memberUiLocale(null)).toBe("pt-BR");
    expect(memberUiLocale(undefined)).toBe("pt-BR");
  });
});
