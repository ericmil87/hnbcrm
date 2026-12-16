/// <reference types="vite/client" />
/**
 * `opsPlatformAdmin:internalBackfillFirstAiAttendance`: carimba `firstAiAttendanceAt` com o
 * atendimento mais antigo (mesma função do caminho ao vivo) e recontra `orgsFirstAiAttendance` por
 * dia de SP, inclusive dias mais velhos que ontem.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0); // 2026-12-10 12:00 em SP
const DAY = 86_400_000;
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

const run = (args: Record<string, unknown> = {}) => t.mutation(internal.opsPlatformAdmin.internalBackfillFirstAiAttendance, args);
const getOrg = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const dayDoc = (day: string) => t.run((ctx) => ctx.db.query("platformDailyStats").withIndex("by_day", (q) => q.eq("day", day)).first());

async function insertOrg(demo = false) {
  return await t.run((ctx) =>
    ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(demo ? { demoMode: true } : {}) },
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}
/** Atendimentos (um por `firstAt`) numa org; o mais antigo define o carimbo. */
async function attend(org: Id<"organizations">, ...times: number[]) {
  await t.run(async (ctx) => {
    const cfg = await ctx.db.insert("channelConfigs", {
      organizationId: org, channel: "whatsapp", provider: "meta", displayName: "N", phoneNumberId: "1", status: "active", createdAt: NOW, updatedAt: NOW,
    });
    const conv = await ctx.db.insert("conversations", {
      organizationId: org, channel: "whatsapp", channelConfigId: cfg, status: "active", lastInboundAt: NOW, messageCount: 0, createdAt: NOW, updatedAt: NOW,
    });
    let i = 0;
    for (const at of times) {
      await ctx.db.insert("aiAttendances", {
        organizationId: org, month: new Date(at).toISOString().slice(0, 7), contactKey: `c-${i++}`, conversationId: conv, firstAt: at, billing: "legacy",
      });
    }
  });
}

describe("internalBackfillFirstAiAttendance", () => {
  test("dry run devolve o plano e não grava nada", async () => {
    const a = await insertOrg();
    await attend(a, NOW - 30 * DAY, NOW - 5 * DAY);
    const r = await run({});
    expect(r.dryRun).toBe(true);
    expect(r.stamped).toBe(1);
    expect(r.days).toEqual([{ day: "2026-11-10", orgs: 1 }]);
    expect(r.sampleOrgs[0]).toMatch(/^…/);
    expect((await getOrg(a))?.firstAiAttendanceAt).toBeUndefined();
    expect(await dayDoc("2026-11-10")).toBeNull();
    expect(r.next).toEqual({ phase: "recount", cursor: null });
  });

  test("execução real carimba com o atendimento mais antigo e é idempotente", async () => {
    const a = await insertOrg();
    await attend(a, NOW - 5 * DAY, NOW - 30 * DAY);
    const semAtendimento = await insertOrg();
    await run({ dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getOrg(a))?.firstAiAttendanceAt).toBe(NOW - 30 * DAY);
    expect((await getOrg(semAtendimento))?.firstAiAttendanceAt).toBeUndefined();
    const again = await run({ dryRun: false });
    expect(again.stamped).toBe(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getOrg(a))?.firstAiAttendanceAt).toBe(NOW - 30 * DAY);
  });

  test("não sobrescreve carimbo existente", async () => {
    const a = await insertOrg();
    await attend(a, NOW - 30 * DAY);
    await t.run((ctx) => ctx.db.patch(a, { firstAiAttendanceAt: NOW - 2 * DAY }));
    const r = await run({ dryRun: false });
    expect(r.stamped).toBe(0);
    expect((await getOrg(a))?.firstAiAttendanceAt).toBe(NOW - 2 * DAY);
  });

  test("org de demonstração é pulada", async () => {
    const demo = await insertOrg(true);
    await attend(demo, NOW - 30 * DAY);
    const r = await run({ dryRun: false });
    expect(r.skippedDemo).toBe(1);
    expect(r.stamped).toBe(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getOrg(demo))?.firstAiAttendanceAt).toBeUndefined();
  });

  test("recontagem põe cada org no dia certo de SP, inclusive dia antigo; hoje/ontem ficam com o cron", async () => {
    const a = await insertOrg();
    const b = await insertOrg();
    const c = await insertOrg();
    const d = await insertOrg();
    // 02:30 UTC de 11/11 ainda é 10/11 em SP (UTC-3).
    const lateSp = Date.UTC(2026, 10, 11, 2, 30);
    await attend(a, lateSp);
    await attend(b, Date.UTC(2026, 10, 10, 12, 0));
    await attend(c, Date.UTC(2026, 10, 12, 12, 0));
    await attend(d, NOW - DAY); // ontem: não é recontado pelo backfill
    await run({ dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await dayDoc("2026-11-10"))?.orgsFirstAiAttendance).toBe(2);
    expect((await dayDoc("2026-11-12"))?.orgsFirstAiAttendance).toBe(1);
    expect(await dayDoc("2026-11-11")).toBeNull();
    expect(await dayDoc("2026-12-09")).toBeNull();
    // segunda rodada: mesmo resultado
    await run({ dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await dayDoc("2026-11-10"))?.orgsFirstAiAttendance).toBe(2);
  });

  test("dry run da recontagem lista o dia e quantos dias mudariam", async () => {
    const a = await insertOrg();
    await attend(a, Date.UTC(2026, 10, 10, 12, 0));
    await run({ dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("platformDailyStats").withIndex("by_day", (q) => q.eq("day", "2026-11-10")).first())!;
      await ctx.db.patch(doc._id, { orgsFirstAiAttendance: 9 });
    });
    const r = await run({ phase: "recount" });
    expect(r.days).toEqual([{ day: "2026-11-10", orgs: 1 }]);
    expect(r.daysWritten).toBe(1);
    expect((await dayDoc("2026-11-10"))?.orgsFirstAiAttendance).toBe(9);
  });

  test("continua por cursor entre páginas (stamp e recount) até o fim", async () => {
    const orgs: Id<"organizations">[] = [];
    for (let i = 0; i < 12; i++) {
      const o = await insertOrg();
      await attend(o, Date.UTC(2026, 9, 1 + i, 12, 0));
      orgs.push(o);
    }
    const first = await run({ dryRun: false, pageSize: 10 });
    expect(first.processed).toBe(10);
    expect(first.done).toBe(false);
    expect(first.next?.phase).toBe("stamp");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const o of orgs) expect((await getOrg(o))?.firstAiAttendanceAt).toBeDefined();
    for (let i = 0; i < 12; i++) {
      expect((await dayDoc(`2026-10-${String(1 + i).padStart(2, "0")}`))?.orgsFirstAiAttendance).toBe(1);
    }
  });
});
