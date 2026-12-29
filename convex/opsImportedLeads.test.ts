/// <reference types="vite/client" />
/** `leads.importedAt`: gravado na importação e, para o passado, pelo backfill. */
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { insertImportedLead } from "./lib/importJobOps";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;
const AT = Date.UTC(2026, 11, 1, 12, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Conta com `n` leads importados, um por lote, junto do contato de cada um, sem o campo novo. */
async function seed(t: T, n: number) {
  return await t.run(async (ctx) => {
    const stamp = { createdAt: 0, updatedAt: 0 };
    const organizationId = await ctx.db.insert("organizations", { name: "Conta", slug: "conta", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...stamp });
    const userId = await ctx.db.insert("users", {});
    const createdBy = await ctx.db.insert("teamMembers", { organizationId, userId, name: "Ana", role: "admin", type: "human", status: "active", ...stamp });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, ...stamp });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Ganho", color: "#111", order: 0, isClosedWon: true, isClosedLost: false, ...stamp });
    const [board, stage] = [(await ctx.db.get(boardId))!, (await ctx.db.get(stageId))!];
    const jobId = await ctx.db.insert("importJobs", {
      organizationId, requestedBy: createdBy, status: "completed", entity: "leads", fileName: "contatos.csv", duplicateStrategy: "skip",
      progress: { processed: n, total: n, created: n, updated: 0, skipped: 0, failed: 0 }, createdAt: AT,
    });
    const leads: Id<"leads">[] = [];
    for (let i = 0; i < n; i++) {
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Contato", tags: [], ...stamp });
      const leadId = await insertImportedLead(ctx, { organizationId, title: "Importado", contactId, board, stage, currency: "BRL", now: AT });
      leads.push(leadId);
      await ctx.db.insert("importJobBatches", { organizationId, jobId, batchIndex: i, createdIds: [contactId, leadId], updated: [], errors: [], createdAt: AT });
    }
    const { _id, _creationTime, importedAt, ...rest } = (await ctx.db.get(leads[0]))!;
    const manual = await ctx.db.insert("leads", rest);
    return { organizationId, jobId, leads, manual };
  });
}
const strip = (t: T, ids: Id<"leads">[]) =>
  t.run(async (ctx) => {
    for (const id of ids) await ctx.db.patch(id, { importedAt: undefined });
  });
const stamps = (t: T, ids: Id<"leads">[]) => t.run((ctx) => Promise.all(ids.map(async (id) => (await ctx.db.get(id))?.importedAt ?? null)));
const run = internal.opsImportedLeads.internalBackfillImportedLeads;

test("a importação grava importedAt igual à criação e ao fechamento de quem já nasce ganho", async () => {
  const t = convexTest(schema, modules);
  const o = await seed(t, 1);
  expect(await t.run((ctx) => ctx.db.get(o.leads[0]))).toMatchObject({ importedAt: AT, createdAt: AT, closedAt: AT, closedType: "won" });
});

test("backfill: dry run não escreve, a execução real encadeia as páginas e a segunda não acha nada", async () => {
  const t = convexTest(schema, modules);
  const o = await seed(t, 5);
  const other = await seed(t, 1);
  await strip(t, [...o.leads, ...other.leads]);
  // Importação desfeita: o id ficou no lote, o lead não existe. E um lote que aponta para lead de outra conta.
  await t.run(async (ctx) => {
    await ctx.db.delete(o.leads[4]);
    await ctx.db.insert("importJobBatches", { organizationId: o.organizationId, jobId: o.jobId, batchIndex: 9, createdIds: [other.leads[0]], updated: [], errors: [], createdAt: AT });
  });
  const base = { organizationId: o.organizationId, pageSize: 2 };
  const found = { marked: 0, missing: 0, otherOrg: 0, batches: 0 };
  for (let cursor: string | null = null, done = false; !done; ) {
    const page: { totals: typeof found; isDone: boolean; nextCursor: string | null; dryRun: boolean } = await t.mutation(run, { ...base, cursor });
    expect(page.dryRun).toBe(true);
    for (const key of ["marked", "missing", "otherOrg", "batches"] as const) found[key] += page.totals[key];
    [cursor, done] = [page.nextCursor, page.isDone];
  }
  expect(found).toEqual({ marked: 4, missing: 1, otherOrg: 1, batches: 6 });
  expect(await stamps(t, o.leads)).toEqual(Array(5).fill(null));

  const updatedAt = (await t.run((ctx) => ctx.db.get(o.leads[0])))!.updatedAt;
  await t.mutation(run, { ...base, dryRun: false });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await stamps(t, [...o.leads, o.manual, ...other.leads])).toEqual([AT, AT, AT, AT, null, null, null]);
  expect((await t.run((ctx) => ctx.db.get(o.leads[0])))!.updatedAt).toBe(updatedAt);
  expect((await t.mutation(run, { organizationId: o.organizationId })).totals).toEqual({ batches: 6, marked: 0, already: 4, missing: 1, otherOrg: 1 });

  // Sem conta: todas.
  await t.mutation(run, { dryRun: false });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await stamps(t, other.leads)).toEqual([AT]);
  await expect(t.mutation(run, { pageSize: 21 })).rejects.toThrow(/pageSize/);
});
