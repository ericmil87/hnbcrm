/// <reference types="vite/client" />
/** Heartbeat de presença: trava de 45 s, allowlist de área, org só se membro ativo. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { trackT } from "./lib/pendingJobs.test-helper";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = trackT(convexTest(schema, modules));
});
afterEach(() => vi.useRealTimers());

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: "ana@cliente.test", name: "Ana" });
    const mk = async (name: string) =>
      ctx.db.insert("organizations", {
        name,
        slug: name.toLowerCase(),
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now,
        updatedAt: now,
      });
    const orgId = await mk("Minha");
    const otherOrgId = await mk("Outra");
    await ctx.db.insert("teamMembers", {
      organizationId: orgId,
      userId,
      name: "Ana",
      role: "agent",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    return { userId, orgId, otherOrgId };
  });
}

const rows = () => t.run(async (ctx) => ctx.db.query("userPresence").collect());

describe("platformPresence.heartbeat", () => {
  test("anônimo = no-op", async () => {
    await seed();
    expect(await t.mutation(api.platformPresence.heartbeat, { area: "entrada" })).toEqual({ written: false });
    expect(await rows()).toHaveLength(0);
  });

  test("grava o 1º, ignora dentro de 45 s, grava de novo depois ou ao trocar de área", async () => {
    const s = await seed();
    const me = t.withIdentity({ subject: `${s.userId}|s1` });
    expect(await me.mutation(api.platformPresence.heartbeat, { organizationId: s.orgId, area: "entrada" })).toEqual({ written: true });
    vi.setSystemTime(NOW + 30_000);
    expect(await me.mutation(api.platformPresence.heartbeat, { organizationId: s.orgId, area: "entrada" })).toEqual({ written: false });
    expect((await rows())[0].lastSeenAt).toBe(NOW);
    expect(await me.mutation(api.platformPresence.heartbeat, { organizationId: s.orgId, area: "pipeline" })).toEqual({ written: true });
    vi.setSystemTime(NOW + 80_000);
    expect(await me.mutation(api.platformPresence.heartbeat, { organizationId: s.orgId, area: "pipeline" })).toEqual({ written: true });
    const [row] = await rows();
    expect(row).toMatchObject({ area: "pipeline", lastSeenAt: NOW + 80_000, organizationId: s.orgId, seenDay: "2026-12-10", firstSeenToday: NOW });
    expect(await rows()).toHaveLength(1);
  });

  test("trocar de área depressa não grava a cada clique (piso de 10 s)", async () => {
    const s = await seed();
    const me = t.withIdentity({ subject: `${s.userId}|s1` });
    const areas = ["entrada", "pipeline"];
    const written: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(NOW + i * 3_000);
      const r = await me.mutation(api.platformPresence.heartbeat, { organizationId: s.orgId, area: areas[i % 2] });
      written.push(r.written);
    }
    // t=0 grava (entrada); voltar à mesma área segue a trava de 45 s; a outra área só grava
    // quando já passaram >= 10 s (t=15 s). Sem o piso seriam 10 escritas.
    expect(written.filter(Boolean)).toHaveLength(2);
    expect(written[0]).toBe(true);
    expect(written[1]).toBe(false);
    expect(written[5]).toBe(true);
    expect((await rows())[0]).toMatchObject({ lastSeenAt: NOW + 15_000, area: "pipeline" });
  });

  test("novo dia de SP renova firstSeenToday", async () => {
    const s = await seed();
    const me = t.withIdentity({ subject: `${s.userId}|s1` });
    await me.mutation(api.platformPresence.heartbeat, { area: "entrada" });
    const nextDay = Date.UTC(2026, 11, 11, 3, 0, 1);
    vi.setSystemTime(nextDay);
    await me.mutation(api.platformPresence.heartbeat, { area: "entrada" });
    expect((await rows())[0]).toMatchObject({ seenDay: "2026-12-11", firstSeenToday: nextDay });
  });

  test("área fora da allowlist recusa; org de que não é membro não é gravada", async () => {
    const s = await seed();
    const me = t.withIdentity({ subject: `${s.userId}|s1` });
    await expect(me.mutation(api.platformPresence.heartbeat, { area: "/app/entrada?lead=abc" })).rejects.toThrow(/Área inválida/);
    await expect(me.mutation(api.platformPresence.heartbeat, { area: "x".repeat(40) })).rejects.toThrow(/Área inválida/);
    expect(await me.mutation(api.platformPresence.heartbeat, { organizationId: s.otherOrgId, area: "entrada" })).toEqual({ written: true });
    expect((await rows())[0].organizationId).toBeUndefined();
  });
});
