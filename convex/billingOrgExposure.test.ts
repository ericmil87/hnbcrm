/// <reference types="vite/client" />
/**
 * `billing` não vaza no doc da org devolvido a qualquer membro, e o cadastro
 * nasce em legacy explícito (sem gate, sem plano).
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import { resolveEntitlements } from "./lib/entitlements";
import * as billing from "./billing";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

test("createOrganization grava legacy sem plano e sem gate", async () => {
  const userId = await t.run(async (ctx) => ctx.db.insert("users", { email: "dona@acme.com.br", name: "Dona" }));
  const orgId = await t
    .withIdentity({ subject: `${userId}|s1` })
    .mutation(api.organizations.createOrganization, { name: "Nova", slug: "nova-billing" });
  const org = await t.run((ctx) => ctx.db.get(orgId));
  expect(org?.billing?.status).toBe("legacy");
  expect(org?.billing?.plan).toBeUndefined();
  expect(resolveEntitlements(org, Date.now()).gated).toBe(false);
});

test("cartão recorrente: a visão da assinatura nunca devolve checkoutId, nonce, link nem ids do provedor", async () => {
  const now = Date.UTC(2026, 11, 7, 15);
  vi.setSystemTime(now);
  const CHECKOUT = "3bd00821-a87f-4a05-8010-cae7fa62e32d";
  const NONCE = "a1b2c3d4e5f6a7b8c9d0e1f2";
  const { orgId, userId } = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", {
      name: "Org Card",
      slug: "org-card-exposure",
      settings: { timezone: "UTC", currency: "BRL" },
      billing: { plan: "profissional", status: "trial", trialEndsAt: now + 10 * 86_400_000, cardGraceUntil: now + 13 * 86_400_000, updatedAt: now },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "adm@acme.com.br", name: "adm" });
    await ctx.db.insert("teamMembers", { organizationId: orgId, userId, name: "adm", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    await ctx.db.insert("orgSubscriptions", {
      organizationId: orgId,
      billingProvider: "asaas",
      providerSubscriptionId: "sub_fake_exposure",
      providerCustomerId: "cus_fake_exposure",
      paymentMethod: "card",
      cardBrand: "VISA",
      cardLast4: "2220",
      cardIssue: { paymentId: "pay_fake_exposure", at: now },
      billingCycle: "monthly",
      pendingCheckout: { checkoutId: CHECKOUT, kind: "new", plan: "escala", cycle: "yearly", groupsAddon: false, monthlyCents: 1, valueCents: 10, nextDueDate: "2026-12-17", nonce: NONCE, createdAt: now, expiresAt: now + 3_600_000 },
      pendingCheckoutId: CHECKOUT,
      createdAt: now,
      updatedAt: now,
    });
    return { orgId, userId };
  });
  const as = t.withIdentity({ subject: `${userId}|s1` });
  const ent = await as.query(api.billing.getMyEntitlements, { organizationId: orgId });
  const usage = await as.query(api.billing.getUsageSummary, { organizationId: orgId, month: "2026-12" });
  assertMatchesReturns(ent, billing.getMyEntitlements);
  assertMatchesReturns(usage, billing.getUsageSummary);
  for (const view of [ent?.subscription, usage.subscription]) {
    expect(view).toMatchObject({
      paymentMethod: "card",
      pendingCheckout: { plan: "escala", cycle: "yearly", createdAt: now, expiresAt: now + 3_600_000 },
      cardIssueAt: now,
      card: { brand: "VISA", last4: "2220" },
      cardGraceUntil: now + 13 * 86_400_000,
    });
  }
  const dump = JSON.stringify([ent, usage]);
  for (const secret of [CHECKOUT, NONCE, "sub_fake_exposure", "cus_fake_exposure", "pay_fake_exposure", "asaas.com"]) expect(dump).not.toContain(secret);
});

test("getUserOrganizations omite billing para qualquer papel", async () => {
  const { userId, agentUserId } = await t.run(async (ctx) => {
    const now = Date.now();
    const orgId = await ctx.db.insert("organizations", {
      name: "Org X",
      slug: "org-x",
      settings: { timezone: "UTC", currency: "BRL" },
      billing: { plan: "essencial", status: "active", priceLock: { kind: "frozen", monthlyBrl: 100 }, updatedAt: now },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (email: string, role: "admin" | "agent") => {
      const u = await ctx.db.insert("users", { email, name: role });
      await ctx.db.insert("teamMembers", {
        organizationId: orgId,
        userId: u,
        name: role,
        role,
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return u;
    };
    return { userId: await mk("adm@acme.com.br", "admin"), agentUserId: await mk("ag@acme.com.br", "agent") };
  });
  for (const u of [userId, agentUserId]) {
    const orgs = (await t.withIdentity({ subject: `${u}|s1` }).query(api.organizations.getUserOrganizations, {})) as Array<Record<string, unknown>>;
    expect(orgs).toHaveLength(1);
    expect(orgs[0].name).toBe("Org X");
    expect(orgs[0]).not.toHaveProperty("billing");
    expect(JSON.stringify(orgs)).not.toContain("priceLock");
  }
});
