/// <reference types="vite/client" />
import { beforeEach, describe, expect, test } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 29, 17);

let t: TestConvex<typeof schema>;
beforeEach(() => {
  t = convexTest(schema, modules);
});
const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seed() {
  return await t.run(async (ctx) => {
    const base = { createdAt: NOW, updatedAt: NOW };
    const org = async (name: string, slug: string) =>
      await ctx.db.insert("organizations", { name, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...base });
    const human = async (organizationId: Id<"organizations">, name: string) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.com` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "admin", type: "human", status: "active", ...base,
      });
      return { userId, memberId };
    };
    const aurora = await org("Estúdio Aurora", "estudio-aurora");
    const other = await org("Outra Empresa", "outra-empresa");
    const marta = await human(aurora, "Marta");
    const luz = await human(aurora, "Luz");
    const rui = await human(other, "Rui");
    // Marta também é membro da outra empresa: a org pedida tem de bater com a da proposta.
    await ctx.db.insert("teamMembers", {
      organizationId: other, userId: marta.userId, name: "Marta", role: "admin", type: "human", status: "active", ...base,
    });
    const propose = async (status: "pending" | "executed" | "canceled" | "expired") =>
      await ctx.db.insert("pendingActions", {
        organizationId: aurora, requestedBy: marta.memberId, tool: "deleteLead", args: {}, preview: "Excluir", status,
        expiresAt: NOW + 1, createdAt: NOW, ...(status === "executed" ? { executedAt: NOW } : {}),
      });
    const ids = [await propose("pending"), await propose("executed"), await propose("canceled"), await propose("expired")];
    return { aurora, other, marta, luz, rui, ids };
  });
}

describe("outcomes", () => {
  test("quem pediu vê o estado real de cada proposta", async () => {
    const s = await seed();
    const rows = await as(s.marta.userId).query(api.copilotProposalOutcomes.outcomes, { organizationId: s.aurora, ids: s.ids });
    expect(rows).toEqual([
      { _id: s.ids[0], status: "pending" },
      { _id: s.ids[1], status: "executed", executedAt: NOW },
      { _id: s.ids[2], status: "canceled" },
      { _id: s.ids[3], status: "expired" },
    ]);
  });

  test("colega da mesma empresa não vê", async () => {
    const s = await seed();
    expect(await as(s.luz.userId).query(api.copilotProposalOutcomes.outcomes, { organizationId: s.aurora, ids: s.ids })).toEqual([]);
  });

  test("outra empresa não vê, nem quem pediu ao perguntar por ela", async () => {
    const s = await seed();
    for (const who of [s.rui, s.marta]) {
      expect(await as(who.userId).query(api.copilotProposalOutcomes.outcomes, { organizationId: s.other, ids: s.ids })).toEqual([]);
    }
    await expect(as(s.rui.userId).query(api.copilotProposalOutcomes.outcomes, { organizationId: s.aurora, ids: s.ids })).rejects.toThrow();
  });

  test("ids apagados ou repetidos são ignorados", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.delete(s.ids[0]));
    const rows = await as(s.marta.userId).query(api.copilotProposalOutcomes.outcomes, { organizationId: s.aurora, ids: [s.ids[0], s.ids[1], s.ids[1]] });
    expect(rows.map((r) => r._id)).toEqual([s.ids[1]]);
  });
});

describe("openCount", () => {
  test("conta só as abertas de quem pede", async () => {
    const s = await seed();
    expect(await as(s.marta.userId).query(api.copilotProposalOutcomes.openCount, { organizationId: s.aurora })).toBe(1);
    expect(await as(s.luz.userId).query(api.copilotProposalOutcomes.openCount, { organizationId: s.aurora })).toBe(0);
    await expect(as(s.rui.userId).query(api.copilotProposalOutcomes.openCount, { organizationId: s.aurora })).rejects.toThrow();
  });
});
