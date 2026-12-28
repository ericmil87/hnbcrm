/// <reference types="vite/client" />
/**
 * `opsTeamBackfill`: o PASSADO do registro de atribuição e do rollup por pessoa.
 *
 *  1. Atribuições: auditoria `assign`, repasses aceitos e leads que nasceram atribuídos; corte, IA, membro removido.
 *  2. Rollup: `messages` e leads fechados por dia local; substituir, nunca somar; linha ao vivo intocada.
 *  3. Conferência, e ao vivo × backfill com a mesma sequência de mensagens.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import type { OutboundContact } from "./lib/leadContact";
import { withMessageSearch } from "./lib/messageSearch";
import { assignLeadCore, backfillLeadAssignments, leadClosurePatch } from "./lib/leadAssign";
import { countingCtx, newReadStats } from "./lib/readCounter.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const at = (iso: string) => Date.parse(iso);
/** Dia local (São Paulo) dos fatos semeados. */
const DAY = "2026-12-08";
const NEXT_DAY = "2026-12-09";
/** Instante em que as envs "foram ligadas". */
const CUT = at("2026-12-10T15:00:00Z");
const CUT_DAY = "2026-12-10";
const NOW = at("2026-12-12T15:00:00Z");

vi.setConfig({ testTimeout: 30_000 });

/** Faz a gravação de um dia falhar `times` vezes. */
const writeFailure = vi.hoisted(() => ({ day: "", times: 0 }));
vi.mock("./lib/memberMetrics", async (original) => {
  const real = await original<typeof import("./lib/memberMetrics")>();
  const replaceMemberDay: typeof real.replaceMemberDay = async (ctx, args) => {
    if (args.day === writeFailure.day && writeFailure.times-- > 0) throw new Error("disputa simulada");
    return await real.replaceMemberDay(ctx, args);
  };
  return { ...real, replaceMemberDay };
});

let t: TestConvex<typeof schema>;
beforeEach(() => {
  writeFailure.times = 0;
  vi.useFakeTimers();
  vi.setSystemTime(at("2026-12-01T12:00:00Z"));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  t = trackT(convexTest(schema, modules));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const goTo = (iso: string | number) => vi.setSystemTime(typeof iso === "string" ? at(iso) : iso);
const enableLedger = () => vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", "on");
const enableRollup = () => vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");

async function seed(slug = "conta") {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const stamp = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug: `${slug}-${Math.random().toString(36).slice(2)}`, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...stamp,
    });
    const member = async (name: string, role: "admin" | "agent" | "ai") => {
      const userId = role === "ai" ? undefined : await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, ...(userId ? { userId } : {}), name, role, type: role === "ai" ? "ai" : "human", status: "active", ...stamp,
      });
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin");
    const bia = await member("Bia", "agent");
    const caio = await member("Caio", "agent");
    const ai = await member("Atendente", "ai");
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Número", status: "active",
      ownerMemberIds: [bia.memberId], ...stamp,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, ...stamp });
    const openStageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, ...stamp,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Alice", tags: [], ...stamp });
    return { organizationId, admin, bia, caio, ai, configId, boardId, openStageId, contactId };
  });
  const as = (userId: Id<"users"> | undefined) => t.withIdentity({ subject: `${userId}|s1` });
  return { ...s, asBia: as(s.bia.userId) };
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function addLead(s: Seed, patch: Partial<Doc<"leads">> = {}) {
  return await t.run((ctx) => {
    const now = Date.now();
    return ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "Lead", contactId: s.contactId, boardId: s.boardId, stageId: s.openStageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
      conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now, ...patch,
    });
  });
}
const patchLead = (leadId: Id<"leads">, patch: Partial<Doc<"leads">>) => t.run((ctx) => ctx.db.patch(leadId, patch));

async function audit(
  s: Seed,
  leadId: Id<"leads">,
  action: "create" | "assign",
  when: string,
  change: { from?: Id<"teamMembers">; to?: Id<"teamMembers">; by?: Id<"teamMembers">; metadata?: Record<string, unknown> } = {}
) {
  await t.run((ctx) =>
    ctx.db.insert("auditLogs", {
      organizationId: s.organizationId, entityType: "lead", entityId: leadId, action,
      ...(change.by ? { actorId: change.by } : {}), actorType: change.by ? "human" : "system",
      ...(action === "assign"
        ? { changes: { before: change.from ? { assignedTo: change.from } : {}, after: change.to ? { assignedTo: change.to } : {} } }
        : {}),
      ...(change.metadata ? { metadata: change.metadata } : {}),
      severity: "medium", createdAt: at(when),
    })
  );
}
async function acceptedHandoff(s: Seed, leadId: Id<"leads">, by: Id<"teamMembers">, requested: string, accepted: string) {
  return await t.run((ctx) =>
    ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId, fromMemberId: s.ai.memberId, reason: "ajuda", suggestedActions: [],
      status: "accepted", acceptedBy: by, resolvedBy: by, createdAt: at(requested), resolvedAt: at(accepted),
    })
  );
}

const ledger = (s: Seed) =>
  t.run(async (ctx) =>
    (await ctx.db.query("leadAssignments").collect())
      .filter((r) => r.organizationId === s.organizationId)
      .sort((a, b) => a.assignedAt - b.assignedAt || a.leadId.localeCompare(b.leadId))
  );
const leadOf = async (id: Id<"leads">) => (await t.run((ctx) => ctx.db.get(id)))!;
const assignments = (s: Seed, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.opsTeamBackfill.internalBackfillAssignments, {
    organizationId: s.organizationId, beforeTime: CUT, ...extra,
  });

/** Histórico antigo com um de cada caso. */
async function oldHistory(s: Seed) {
  const { admin, bia, caio, ai } = s;
  goTo("2026-12-01T12:00:00Z");
  // A: nasceu sem ninguém; atribuído à Bia, depois ao Caio, depois à IA.
  const a = await addLead(s, { assignedTo: ai.memberId });
  await audit(s, a, "create", "2026-12-01T12:00:00Z");
  await audit(s, a, "assign", "2026-12-02T12:00:00Z", { to: bia.memberId, by: admin.memberId });
  await audit(s, a, "assign", "2026-12-03T12:00:00Z", { from: bia.memberId, to: caio.memberId, by: bia.memberId });
  await audit(s, a, "assign", "2026-12-04T12:00:00Z", { from: caio.memberId, to: ai.memberId, by: caio.memberId });
  // B: repasse aceito sem auditoria de lead (caminho antigo), fechado depois.
  const b = await addLead(s, { assignedTo: bia.memberId, closedType: "won", closedAt: at("2026-12-06T12:00:00Z") });
  const handoffId = await acceptedHandoff(s, b, bia.memberId, "2026-12-02T10:00:00Z", "2026-12-02T10:05:00Z");
  // C: nasceu atribuído ao Caio.
  const c = await addLead(s, { assignedTo: caio.memberId });
  await audit(s, c, "create", "2026-12-01T12:00:00Z", { by: admin.memberId });
  // D: importado (sem auditoria de criação): não é atendimento recebido.
  const d = await addLead(s, { assignedTo: caio.memberId });
  // E: atribuído antes do corte e trocado depois dele.
  const e = await addLead(s, { assignedTo: bia.memberId });
  await audit(s, e, "assign", "2026-12-05T12:00:00Z", { to: caio.memberId, by: admin.memberId });
  await audit(s, e, "assign", "2026-12-11T12:00:00Z", { from: caio.memberId, to: bia.memberId, by: admin.memberId });
  goTo(NOW);
  return { a, b, c, d, e, handoffId };
}

describe("internalBackfillAssignments", () => {
  test("dry run conta e não escreve; a execução grava linhas aproximadas sem primeira resposta", async () => {
    const s = await seed();
    const l = await oldHistory(s);
    const dry = await assignments(s);
    expect(dry).toMatchObject({
      dryRun: true, scanned: 5, wouldInsert: 5, inserted: 0, skippedExisting: 0, skippedAi: 1, skippedAfterCut: 1,
      isDone: true, nextCursor: null,
    });
    expect(await ledger(s)).toEqual([]);
    expect((await leadOf(l.c)).assignedAt).toBeUndefined();
    await expect(assignments(s, { dryRun: false })).rejects.toThrow("LEAD_ASSIGNMENT_LEDGER");

    enableLedger();
    expect(await assignments(s, { dryRun: false })).toMatchObject({ inserted: 5, stampedAssignedAt: 2 });
    const rows = await ledger(s);
    const of = (leadId: Id<"leads">) => rows.filter((r) => r.leadId === leadId);
    for (const row of rows) {
      expect(row).toMatchObject({ via: "backfill", approx: true });
      expect([row.firstReplyAt, row.firstReplyBy, row.firstReplyVia]).toEqual([undefined, undefined, undefined]);
      expect(row.assignedAt).toBeLessThan(CUT);
    }
    expect(of(l.a)).toMatchObject([
      { memberId: s.bia.memberId, assignedBy: s.admin.memberId, endedAt: at("2026-12-03T12:00:00Z"), endReason: "reassigned" },
      { memberId: s.caio.memberId, endedAt: at("2026-12-04T12:00:00Z"), endReason: "returned_to_ai" },
    ]);
    expect(of(l.b)).toMatchObject([
      {
        memberId: s.bia.memberId, assignedAt: at("2026-12-02T10:05:00Z"), requestedAt: at("2026-12-02T10:00:00Z"),
        handoffId: l.handoffId, endedAt: at("2026-12-06T12:00:00Z"), endReason: "lead_closed",
      },
    ]);
    expect(of(l.c)).toMatchObject([{ memberId: s.caio.memberId, assignedAt: at("2026-12-01T12:00:00Z"), assignedBy: s.admin.memberId }]);
    expect(of(l.c)[0].endedAt).toBeUndefined();
    expect(of(l.d)).toEqual([]);
    // A troca depois do corte encerra a linha do passado, mas não vira linha.
    expect(of(l.e)).toMatchObject([{ memberId: s.caio.memberId, endedAt: at("2026-12-11T12:00:00Z"), endReason: "reassigned" }]);

    expect((await leadOf(l.c)).assignedAt).toBe(at("2026-12-01T12:00:00Z"));
    expect((await leadOf(l.b)).assignedAt).toBe(at("2026-12-02T10:05:00Z"));
    for (const id of [l.a, l.d, l.e]) expect((await leadOf(id)).assignedAt).toBeUndefined();
    for (const id of Object.values(l).slice(0, 5)) expect((await leadOf(id as Id<"leads">)).pendingAssignmentId).toBeUndefined();

    expect(await assignments(s, { dryRun: false })).toMatchObject({ inserted: 0, skippedExisting: 5, stampedAssignedAt: 0 });
    expect(await ledger(s)).toEqual(rows);
  });

  test("páginas pequenas dão o mesmo que uma só, e a execução real segue pelo cursor", async () => {
    const s = await seed();
    await oldHistory(s);
    let cursor: string | null = null;
    let total = 0;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof assignments>> = await assignments(s, { pageSize: 2, cursor });
      total += page.wouldInsert;
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect([total, pages > 1]).toEqual([5, true]);

    enableLedger();
    await assignments(s, { pageSize: 1, dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await ledger(s)).toHaveLength(5);
  });

  test("auditoria e repasse do mesmo aceite viram uma linha; linha ao vivo não é tocada nem duplicada", async () => {
    const s = await seed();
    enableLedger();
    const leadId = await addLead(s, { assignedTo: s.bia.memberId });
    const handoffId = await acceptedHandoff(s, leadId, s.bia.memberId, "2026-12-02T10:00:00Z", "2026-12-02T10:05:00Z");
    await audit(s, leadId, "assign", "2026-12-02T10:05:00Z", { to: s.bia.memberId, by: s.bia.memberId, metadata: { handoffId } });
    const liveLead = await addLead(s, { assignedTo: s.caio.memberId });
    await audit(s, liveLead, "assign", "2026-12-03T10:00:00Z", { to: s.caio.memberId });
    const live = await t.run((ctx) =>
      ctx.db.insert("leadAssignments", {
        organizationId: s.organizationId, leadId: liveLead, memberId: s.caio.memberId, assignedAt: at("2026-12-03T10:00:00Z"), via: "app",
      })
    );
    const before = await t.run((ctx) => ctx.db.get(live));
    goTo(NOW);
    expect(await assignments(s, { dryRun: false })).toMatchObject({ inserted: 1, skippedExisting: 1 });
    expect(await t.run((ctx) => ctx.db.get(live))).toEqual(before);
    expect((await ledger(s)).filter((r) => r.leadId === leadId)).toMatchObject([{ handoffId, requestedAt: at("2026-12-02T10:00:00Z") }]);
  });

  test("membro removido tem linha; IA, membro apagado e lead excluído não quebram; outra conta fica de fora", async () => {
    const s = await seed();
    const other = await seed("outra");
    enableLedger();
    const gone = await addLead(s, { assignedTo: s.caio.memberId });
    await audit(s, gone, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    await audit(s, gone, "assign", "2026-12-03T12:00:00Z", { to: s.caio.memberId });
    const deleted = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, deleted, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    const toAi = await addLead(s, { assignedTo: s.ai.memberId });
    await audit(s, toAi, "create", "2026-12-01T12:00:00Z");
    const theirs = await addLead(other, { assignedTo: other.bia.memberId });
    await audit(other, theirs, "create", "2026-12-01T12:00:00Z");
    await t.run(async (ctx) => {
      await ctx.db.patch(s.caio.memberId, { status: "inactive", removedAt: Date.now() });
      await ctx.db.delete(s.bia.memberId);
      await ctx.db.delete(deleted);
    });
    goTo(NOW);
    expect(await assignments(s, { dryRun: false })).toMatchObject({ scanned: 2, inserted: 1, skippedNoMember: 1, skippedAi: 1 });
    expect(await ledger(s)).toMatchObject([{ memberId: s.caio.memberId }]);
    expect(await ledger(other)).toEqual([]);
    expect((await leadOf(theirs)).assignedAt).toBeUndefined();

    const empty = await seed("vazia");
    expect(await assignments(empty)).toMatchObject({ scanned: 0, wouldInsert: 0, isDone: true });
  });
});

const firstReplyNone = (row: Doc<"leadAssignments">) => [row.firstReplyAt, row.firstReplyBy, row.firstReplyVia];
const rowsOf = async (s: Seed, leadId: Id<"leads">) => (await ledger(s)).filter((r) => r.leadId === leadId);

describe("histórico incompleto ou ambíguo", () => {
  test("desfazer sobre linha do backfill reabre a linha sem abrir espera", async () => {
    const s = await seed();
    enableLedger();
    const leadId = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, leadId, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    goTo(NOW);
    await assignments(s, { dryRun: false });
    const change = (toMemberId: Id<"teamMembers">, via: "app" | "undo") =>
      t.run(async (ctx) => {
        await assignLeadCore(ctx, { lead: (await ctx.db.get(leadId))!, toMemberId, actor: null, via, notify: "none" });
      });
    await change(s.caio.memberId, "app");
    await change(s.bia.memberId, "undo");

    const lead = await leadOf(leadId);
    expect([lead.assignedTo, lead.assignedAt]).toEqual([s.bia.memberId, at("2026-12-02T12:00:00Z")]);
    expect(lead.pendingAssignmentId).toBeUndefined();
    const backfilled = (await rowsOf(s, leadId)).find((r) => r.via === "backfill")!;
    expect(backfilled.endedAt).toBeUndefined();
    expect(firstReplyNone(backfilled)).toEqual([undefined, undefined, undefined]);
  });

  test("troca sem auditoria: último trecho não fica aberto em quem já não é o responsável", async () => {
    const s = await seed();
    enableLedger();
    // Está com a IA, mas a auditoria só diz "Bia".
    const lost = await addLead(s, { assignedTo: s.ai.memberId });
    await audit(s, lost, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    // O ato seguinte denuncia que antes dele já era a IA, e depois volta para a Bia.
    const back = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, back, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    await audit(s, back, "assign", "2026-12-04T12:00:00Z", { from: s.ai.memberId, to: s.bia.memberId });
    goTo(NOW);
    expect(await assignments(s, { dryRun: false })).toMatchObject({ inserted: 2, skippedUnknownEnd: 1 });
    expect(await rowsOf(s, lost)).toEqual([]);
    expect((await leadOf(lost)).assignedAt).toBeUndefined();
    const rows = await rowsOf(s, back);
    expect(rows).toMatchObject([
      { memberId: s.bia.memberId, endedAt: at("2026-12-04T12:00:00Z"), endReason: "returned_to_ai", approx: true },
      { memberId: s.bia.memberId, assignedAt: at("2026-12-04T12:00:00Z") },
    ]);
    expect(rows[1].endedAt).toBeUndefined();
  });

  test("nascimento pelo `before` da primeira troca; repasse antigo antes dela deixa ambíguo", async () => {
    const s = await seed();
    enableLedger();
    const born = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, born, "create", "2026-12-01T12:00:00Z", { by: s.admin.memberId });
    await audit(s, born, "assign", "2026-12-11T12:00:00Z", { from: s.caio.memberId, to: s.bia.memberId });
    const ambiguous = await addLead(s, { assignedTo: s.caio.memberId });
    await audit(s, ambiguous, "create", "2026-12-01T12:00:00Z");
    await acceptedHandoff(s, ambiguous, s.bia.memberId, "2026-12-02T10:00:00Z", "2026-12-02T10:05:00Z");
    await audit(s, ambiguous, "assign", "2026-12-03T12:00:00Z", { from: s.bia.memberId, to: s.caio.memberId });
    goTo(NOW);
    await assignments(s, { dryRun: false });
    expect(await rowsOf(s, born)).toMatchObject([
      { memberId: s.caio.memberId, assignedAt: at("2026-12-01T12:00:00Z"), assignedBy: s.admin.memberId, endedAt: at("2026-12-11T12:00:00Z"), endReason: "reassigned" },
    ]);
    expect((await rowsOf(s, ambiguous)).map((r) => [r.memberId, r.assignedAt])).toEqual([
      [s.bia.memberId, at("2026-12-02T10:05:00Z")],
      [s.caio.memberId, at("2026-12-03T12:00:00Z")],
    ]);
  });

  test("op em massa de repasses não vira recebido, pela auditoria do lead ou só a do repasse", async () => {
    const s = await seed();
    enableLedger();
    const withAudit = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, withAudit, "assign", "2026-12-02T12:00:00Z", { to: s.caio.memberId });
    await audit(s, withAudit, "assign", "2026-12-05T12:00:00Z", { from: s.caio.memberId, to: s.bia.memberId, metadata: { op: "acceptAnsweredHandoffs" } });
    const onlyHandoff = await addLead(s, { assignedTo: s.bia.memberId });
    const handoffId = await acceptedHandoff(s, onlyHandoff, s.bia.memberId, "2026-12-02T10:00:00Z", "2026-12-05T12:00:00Z");
    await t.run((ctx) =>
      ctx.db.insert("auditLogs", {
        organizationId: s.organizationId, entityType: "handoff", entityId: handoffId, action: "update", actorType: "human",
        metadata: { op: "acceptAnsweredHandoffs" }, severity: "medium", createdAt: at("2026-12-05T12:00:00Z"),
      })
    );
    goTo(NOW);
    expect(await assignments(s, { dryRun: false })).toMatchObject({ inserted: 1, skippedOp: 2 });
    expect(await rowsOf(s, withAudit)).toMatchObject([
      { memberId: s.caio.memberId, endedAt: at("2026-12-05T12:00:00Z"), endReason: "reassigned" },
    ]);
    expect(await rowsOf(s, onlyHandoff)).toEqual([]);
  });

  test("fechado, nascido fechado, admin por falta de opção, destino purgado", async () => {
    const s = await seed();
    enableLedger();
    const late = await addLead(s, { assignedTo: s.caio.memberId, closedType: "won", closedAt: at("2026-12-03T12:00:00Z") });
    await audit(s, late, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    await audit(s, late, "assign", "2026-12-04T12:00:00Z", { from: s.bia.memberId, to: s.caio.memberId });
    const bornClosed = await addLead(s, { assignedTo: s.bia.memberId, closedType: "won", closedAt: Date.now() });
    await audit(s, bornClosed, "create", "2026-12-01T12:00:00Z");
    const fallback = await addLead(s, { assignedTo: s.admin.memberId });
    await audit(s, fallback, "assign", "2026-12-02T12:00:00Z", { to: s.admin.memberId, metadata: { creditFallback: "admin" } });
    const purged = await addLead(s);
    await audit(s, purged, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    const ghost = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Fantasma", role: "agent", type: "human", status: "active", createdAt: 0, updatedAt: 0,
      });
      await ctx.db.delete(id);
      return id;
    });
    await audit(s, purged, "assign", "2026-12-03T12:00:00Z", { from: s.bia.memberId, to: ghost });
    goTo(NOW);
    expect(await assignments(s, { dryRun: false })).toMatchObject({ skippedClosed: 1, skippedNoMember: 1 });
    expect(await rowsOf(s, late)).toMatchObject([{ memberId: s.bia.memberId, endReason: "lead_closed" }]);
    expect(await rowsOf(s, bornClosed)).toEqual([]);
    expect(await rowsOf(s, fallback)).toMatchObject([{ memberId: s.admin.memberId, creditFallback: "admin" }]);
    expect(await rowsOf(s, purged)).toMatchObject([{ memberId: s.bia.memberId, endReason: "reassigned" }]);
  });

  test("ato a partir do arquivamento não vira linha; o anterior segue como antes", async () => {
    const s = await seed();
    enableLedger();
    const archived = await addLead(s, { assignedTo: s.caio.memberId, archivedAt: at("2026-12-03T12:00:00Z") });
    await audit(s, archived, "assign", "2026-12-02T12:00:00Z", { to: s.bia.memberId });
    await audit(s, archived, "assign", "2026-12-04T12:00:00Z", { from: s.bia.memberId, to: s.caio.memberId });
    const bornArchived = await addLead(s, { assignedTo: s.bia.memberId, archivedAt: Date.now() });
    await audit(s, bornArchived, "create", "2026-12-01T12:00:00Z");
    goTo(NOW);
    expect(await assignments(s, { dryRun: false })).toMatchObject({ inserted: 1, skippedArchived: 2, stampedAssignedAt: 0 });
    expect(await rowsOf(s, archived)).toMatchObject([
      { memberId: s.bia.memberId, endedAt: at("2026-12-04T12:00:00Z"), endReason: "reassigned" },
    ]);
    expect(await rowsOf(s, bornArchived)).toEqual([]);
  });

  test("histórico ou registro grande demais pula o lead inteiro", async () => {
    const s = await seed();
    enableLedger();
    const manyHandoffs = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, manyHandoffs, "create", "2026-12-01T12:00:00Z");
    for (let i = 0; i <= 100; i++) await acceptedHandoff(s, manyHandoffs, s.bia.memberId, "2026-12-02T10:00:00Z", "2026-12-02T10:05:00Z");
    const manyRows = await addLead(s, { assignedTo: s.bia.memberId });
    await audit(s, manyRows, "create", "2026-12-01T12:00:00Z");
    await t.run(async (ctx) => {
      for (let i = 0; i <= 500; i++) {
        await ctx.db.insert("leadAssignments", {
          organizationId: s.organizationId, leadId: manyRows, memberId: s.caio.memberId, assignedAt: i, endedAt: i + 1, via: "app",
        });
      }
    });
    goTo(NOW);
    const out = await assignments(s, { dryRun: false });
    expect(out).toMatchObject({ skippedTooBig: 2, inserted: 0 });
    expect([...out.tooBigLeadIds].sort()).toEqual([manyHandoffs, manyRows].sort());
  });

  test("beforeTime no futuro é recusado; a porta não escreve com a env desligada", async () => {
    const s = await seed();
    goTo(NOW);
    await expect(assignments(s, { beforeTime: NOW + 1 })).rejects.toThrow("futuro");
    const leadId = await addLead(s, { assignedTo: s.bia.memberId });
    await t.run(async (ctx) => {
      const lead = (await ctx.db.get(leadId))!;
      await backfillLeadAssignments(ctx, { lead, rows: [{ memberId: s.bia.memberId, assignedAt: 1 }], currentAssignedAt: 1, dryRun: false });
    });
    expect(await ledger(s)).toEqual([]);
    expect((await leadOf(leadId)).assignedAt).toBeUndefined();
  });
});

describe("verba de leitura das atribuições", () => {
  test("a execução para antes do fim da página e a seguinte continua, sem pular nem repetir lead", async () => {
    const s = await seed();
    enableLedger();
    const filler = "x".repeat(1024 * 1024);
    const leads: Id<"leads">[] = [];
    // Mesmo `createdAt` em todos, como numa importação: o cursor desempata.
    for (let i = 0; i < 5; i++) {
      const leadId = await addLead(s, { assignedTo: s.bia.memberId });
      leads.push(leadId);
      for (let k = 0; k < 4; k++) await audit(s, leadId, "assign", `2026-12-02T1${k}:00:00Z`, { to: s.bia.memberId, metadata: { filler } });
    }
    goTo(NOW);
    const first = await assignments(s, { dryRun: true });
    expect(first).toMatchObject({ scanned: 2, isDone: false });
    const seen = [first.scanned];
    for (let cursor = first.nextCursor; cursor; ) {
      const page: typeof first = await assignments(s, { dryRun: true, cursor });
      seen.push(page.scanned);
      expect(page.isDone).toBe(page.nextCursor === null);
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([2, 2, 1]);

    await assignments(s, { dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await ledger(s);
    expect(rows).toHaveLength(5 * 4);
    expect([...new Set(rows.map((r) => r.leadId))].sort()).toEqual([...leads].sort());
    await expect(assignments(s, { cursor: "lixo" })).rejects.toThrow("cursor");
  });
});

describe("fechamento com admin por falta de opção", () => {
  test("sem mensagem humana depois da atribuição, nenhuma conversa nem mensagem é lida", async () => {
    const s = await seed();
    enableLedger();
    goTo(NOW);
    const close = async (lastHumanMessageAt: number | undefined) => {
      const { leadId, conversationId } = await conversation(s);
      await patchLead(leadId, { assignedTo: s.admin.memberId, assignedAt: NOW, ...(lastHumanMessageAt ? { lastHumanMessageAt } : {}) });
      await message(s, conversationId, "2026-12-12T16:00:00Z", s.admin.memberId);
      await t.run((ctx) =>
        ctx.db.insert("leadAssignments", {
          organizationId: s.organizationId, leadId, memberId: s.admin.memberId, assignedAt: NOW, via: "handoff_reply", creditFallback: "admin",
        })
      );
      const stats = newReadStats();
      const patch = await t.run(async (ctx) =>
        leadClosurePatch(countingCtx(ctx, stats), {
          lead: (await ctx.db.get(leadId))!, closedType: "won", closureEvent: "won", closedBy: undefined, now: Date.now(),
        })
      );
      return { owner: patch.fields.closedOwnerId, read: [stats.docsByTable.conversations, stats.docsByTable.messages] };
    };
    expect(await close(undefined)).toEqual({ owner: "shared", read: [undefined, undefined] });
    expect(await close(NOW - 1)).toEqual({ owner: "shared", read: [undefined, undefined] });
    expect(await close(NOW + 3_600_000)).toEqual({ owner: s.admin.memberId, read: [1, 1] });
  });
});

// ── Rollup por pessoa ───────────────────────────────────────────────────────

let ext = 0;
async function conversation(s: Seed, extra: Partial<Doc<"conversations">> = {}) {
  const leadId = await addLead(s);
  const conversationId = await t.run((ctx) =>
    ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.configId, status: "active",
      messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    })
  );
  return { leadId, conversationId };
}
/** Mensagem no formato antigo, gravada na hora em que aconteceu. */
async function message(
  s: Seed,
  conversationId: Id<"conversations">,
  when: string,
  from: "customer" | "ai" | "device" | Id<"teamMembers">,
  extra: Partial<Doc<"messages">> = {}
) {
  goTo(when);
  await t.run((ctx) =>
    ctx.db.insert("messages", withMessageSearch({
      organizationId: s.organizationId, conversationId,
      direction: from === "customer" ? ("inbound" as const) : ("outbound" as const),
      senderType: from === "customer" ? ("contact" as const) : from === "ai" ? ("ai" as const) : ("human" as const),
      ...(from !== "customer" && from !== "ai" && from !== "device" ? { senderId: from } : {}),
      ...(from === "ai" ? { senderId: s.ai.memberId } : {}),
      content: "x", contentType: "text" as const, isInternal: false, externalId: `E${++ext}`,
      ...(from === "device" ? { metadata: { via: "device" } } : {}),
      createdAt: Date.now(), ...extra,
    }))
  );
}

async function oldDay(s: Seed) {
  const bia = s.bia.memberId;
  const caio = s.caio.memberId;
  goTo("2026-12-07T12:00:00Z");
  const one = await conversation(s);
  const group = await conversation(s, { kind: "group" });
  const personal = await conversation(s, { contactRelation: "personal" });
  // Espera herdada da véspera: 60 min antes da resposta.
  await message(s, one.conversationId, "2026-12-08T11:30:00Z", "customer");
  await message(s, one.conversationId, "2026-12-08T11:32:00Z", bia); // 2 min
  await message(s, one.conversationId, "2026-12-08T11:33:00Z", bia);
  await message(s, one.conversationId, "2026-12-08T11:34:00Z", bia, { isInternal: true, direction: "internal" });
  await message(s, one.conversationId, "2026-12-08T11:35:00Z", bia, { metadata: { campaign: { id: "c" } } });
  await message(s, one.conversationId, "2026-12-08T11:36:00Z", "device", { metadata: { via: "device", autoReply: true } });
  await message(s, one.conversationId, "2026-12-08T11:37:00Z", caio, { metadata: { via: "copilot" } });
  await message(s, one.conversationId, "2026-12-08T11:38:00Z", "ai");
  for (let index = 0; index < 3; index++) {
    await message(s, one.conversationId, `2026-12-08T11:4${index}:00Z`, caio, { metadata: { productSend: { index, count: 3 } } });
  }
  await message(s, one.conversationId, "2026-12-08T12:00:00Z", "customer");
  await message(s, one.conversationId, "2026-12-08T12:10:00Z", "device"); // 10 min, dono do número = Bia
  await message(s, group.conversationId, "2026-12-08T13:00:00Z", bia);
  await message(s, personal.conversationId, "2026-12-08T13:00:00Z", bia);
  // 23h local do dia 8 é dia 9 em UTC: conta no dia 8.
  await message(s, one.conversationId, "2026-12-09T02:00:00Z", caio);
  await message(s, one.conversationId, "2026-12-09T15:00:00Z", caio);
  goTo("2026-12-08T20:00:00Z");
  await addLead(s, { assignedTo: bia, value: 100, closedType: "won", closedAt: Date.now() });
  await addLead(s, { assignedTo: bia, value: 50, currency: "USD", closedType: "won", closedAt: Date.now(), closedOwnerId: caio });
  await addLead(s, { closedType: "lost", closedAt: Date.now() });
  await addLead(s, { assignedTo: bia, value: 999, closedType: "won", closedAt: Date.now(), archivedAt: Date.now() });
  goTo(NOW);
}

const memberDaily = (s: Seed, extra: Record<string, unknown> = {}) =>
  t.action(internal.opsTeamBackfill.internalBackfillMemberDaily, {
    organizationId: s.organizationId, fromDay: DAY, beforeDay: CUT_DAY, ...extra,
  });
const verify = (s: Seed, day = DAY) => t.query(internal.opsTeamBackfill.internalVerifyMemberDaily, { organizationId: s.organizationId, day });
const rollup = (s: Seed) =>
  t.run(async (ctx) =>
    (await ctx.db
      .query("metricsMemberDaily")
      .withIndex("by_organization_and_day_and_member", (q) => q.eq("organizationId", s.organizationId))
      .collect())
  );
const rowOf = async (s: Seed, memberKey: string, day = DAY) => (await rollup(s)).find((r) => r.memberKey === memberKey && r.day === day);

describe("internalBackfillMemberDaily", () => {
  test("dry run não escreve; a execução recompõe o dia; repetir dá o mesmo", async () => {
    const s = await seed();
    await oldDay(s);
    const dry = await memberDaily(s);
    expect(dry).toMatchObject({ dryRun: true, isDone: true, days: [{ day: DAY, status: "planned", rows: 3 }, { day: NEXT_DAY, rows: 1 }] });
    expect(await rollup(s)).toEqual([]);
    await expect(memberDaily(s, { dryRun: false })).rejects.toThrow("METRICS_MEMBER_ROLLUP");

    enableRollup();
    await memberDaily(s, { dryRun: false });
    // Bia: 2 pelo app + 1 pelo celular. A primeira responde 2 min; a do celular, 10 min.
    expect(await rowOf(s, s.bia.memberId)).toMatchObject({
      approx: true, msgsApp: 2, msgsDevice: 1, replyCount: 2, replySumMs: 12 * 60_000, won: 1, lost: 0, wonValue: { BRL: 100 },
    });
    // Caio: o catálogo conta uma vez, mais a das 23h; o texto do Copiloto não conta.
    expect(await rowOf(s, s.caio.memberId)).toMatchObject({ msgsApp: 2, msgsDevice: 0, won: 1, wonValue: { USD: 50 } });
    expect(await rowOf(s, "none")).toMatchObject({ lost: 1, msgsApp: 0 });
    expect(await rowOf(s, s.caio.memberId, NEXT_DAY)).toMatchObject({ msgsApp: 1 });
    expect((await rollup(s)).every((r) => r.day < CUT_DAY)).toBe(true);

    const first = await rollup(s);
    const again = await memberDaily(s, { dryRun: false });
    expect(again.days.map((d) => [d.written, d.deleted])).toEqual([[0, 0], [0, 0]]);
    expect(await rollup(s)).toEqual(first);
    expect(await verify(s)).toMatchObject({ ok: true, divergences: [], compared: 3 });
  });

  test("importado já fechado não é ganho do dia; arquivado depois de fechar conta, como nas telas", async () => {
    const s = await seed();
    const bia = s.bia.memberId;
    const closedAt = at("2026-12-08T20:00:00Z");
    goTo("2026-12-08T20:00:00Z");
    const won = { assignedTo: bia, closedType: "won" as const, closedAt };
    await addLead(s, { ...won, value: 10, archivedAt: closedAt + 3_600_000 });
    await addLead(s, { ...won, value: 20, archivedAt: closedAt - 1 });
    await addLead(s, { ...won, value: 40, importedAt: closedAt });
    goTo(NOW);
    enableRollup();
    await memberDaily(s, { dryRun: false });
    expect(await rowOf(s, bia)).toMatchObject({ won: 1, wonValue: { BRL: 10 } });
    expect(await verify(s)).toMatchObject({ ok: true });
  });

  test("dia com mensagens pesadas é pulado pelos bytes e a execução segue nos outros dias", async () => {
    const s = await seed();
    goTo("2026-12-07T12:00:00Z");
    const { conversationId } = await conversation(s);
    for (let i = 0; i < 11; i++) {
      await message(s, conversationId, `2026-12-08T12:${10 + i}:00Z`, s.bia.memberId, { metadata: { filler: "x".repeat(1024 * 1024) } });
    }
    const light = await conversation(s);
    await message(s, light.conversationId, "2026-12-09T15:00:00Z", s.bia.memberId);
    goTo(NOW);
    enableRollup();
    const out = await memberDaily(s, { dryRun: false });
    expect(out.days).toMatchObject([{ day: DAY, status: "skipped_too_big" }]);
    expect(out.days[0].sourceDocs).toBeLessThan(11);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await rowOf(s, s.bia.memberId)).toBeUndefined();
    expect(await rowOf(s, s.bia.memberId, NEXT_DAY)).toMatchObject({ msgsApp: 1 });
  });

  test("falha num dia sai em skippedDays e não para os outros", async () => {
    const s = await seed();
    await oldDay(s);
    enableRollup();
    // Uma falha passageira é repetida e passa.
    writeFailure.day = DAY;
    writeFailure.times = 2;
    expect((await memberDaily(s, { dryRun: false })).days.map((d) => d.status)).toEqual(["replaced", "replaced"]);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("metricsMemberDaily").collect()) await ctx.db.delete(row._id);
    });
    writeFailure.times = Infinity;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await memberDaily(s, { dryRun: false });
    expect(out.days.map((d) => [d.day, d.status])).toEqual([[DAY, "skipped_error"], [NEXT_DAY, "replaced"]]);
    expect(out).toMatchObject({ isDone: true, skippedDays: [{ day: DAY }] });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    expect(await rowOf(s, s.caio.memberId, NEXT_DAY)).toMatchObject({ msgsApp: 1 });
  });

  test("a conferência acusa linha alterada, e o backfill corrige e apaga o que sobra", async () => {
    const s = await seed();
    await oldDay(s);
    enableRollup();
    await memberDaily(s, { dryRun: false });
    const bia = (await rowOf(s, s.bia.memberId))!;
    await t.run(async (ctx) => {
      await ctx.db.patch(bia._id, { msgsApp: 7 });
      const { _id, _creationTime, ...rest } = bia;
      await ctx.db.insert("metricsMemberDaily", { ...rest, memberKey: "shared" });
    });
    const report = await verify(s);
    expect(report.ok).toBe(false);
    expect(report.divergences).toContainEqual({ memberKey: s.bia.memberId, field: "msgsApp", rollup: 7, source: 2 });
    expect(report.divergences.some((d) => d.memberKey === "shared")).toBe(true);
    await memberDaily(s, { dryRun: false });
    expect(await verify(s)).toMatchObject({ ok: true });
    expect(await rowOf(s, "shared")).toBeUndefined();
  });

  test("linha ao vivo não é tocada", async () => {
    const s = await seed();
    await oldDay(s);
    enableRollup();
    const liveId = await t.run((ctx) =>
      ctx.db.insert("metricsMemberDaily", {
        organizationId: s.organizationId, day: DAY, memberKey: s.bia.memberId, msgsApp: 40, msgsDevice: 0, replyCount: 0,
        replySumMs: 0, replyBuckets: [0, 0, 0, 0, 0, 0, 0], won: 0, lost: 0, updatedAt: 1,
      })
    );
    const before = await t.run((ctx) => ctx.db.get(liveId));
    const out = await memberDaily(s, { dryRun: false });
    expect(out.days[0]).toMatchObject({ liveRows: 1 });
    expect((await memberDaily(s)).days.map((d) => d.liveRows)).toEqual([1, 0]);
    expect(await t.run((ctx) => ctx.db.get(liveId))).toEqual(before);
    expect((await rollup(s)).filter((r) => r.day === DAY && r.memberKey === s.bia.memberId)).toHaveLength(1);
  });

  test("dia acima do teto é pulado inteiro; um dia por execução dá o mesmo", async () => {
    const s = await seed();
    await oldDay(s);
    enableRollup();
    const small = await memberDaily(s, { pageSize: 5 });
    expect(small.days).toMatchObject([{ day: DAY, status: "skipped_too_big", rows: 0 }]);
    expect(small.skippedDays).toMatchObject([{ day: DAY }]);
    expect(small.nextCursor).toBe(NEXT_DAY);
    await memberDaily(s, { pageSize: 5, dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await rollup(s)).filter((r) => r.day === DAY)).toEqual([]);
    expect((await verify(s)).ok).toBe(false);

    await memberDaily(s, { dryRun: false });
    const whole = (await rollup(s)).map(({ _id, _creationTime, updatedAt, ...r }) => r);
    const size = (await memberDaily(s)).days[0].sourceDocs;
    const paged = await memberDaily(s, { pageSize: size });
    expect(paged).toMatchObject({ days: [{ day: DAY, status: "planned" }], nextCursor: NEXT_DAY, isDone: false });
    await memberDaily(s, { pageSize: size, dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await rollup(s)).map(({ _id, _creationTime, updatedAt, ...r }) => r)).toEqual(whole);
  });

  test("dia que acabou há menos de 6 h fica para depois", async () => {
    const s = await seed();
    await oldDay(s);
    enableRollup();
    goTo("2026-12-10T05:00:00Z"); // 02h locais do dia 10
    const early = await memberDaily(s, { dryRun: false });
    expect(early.days.map((d) => [d.day, d.status])).toEqual([[DAY, "replaced"], [NEXT_DAY, "skipped_incomplete"]]);
    expect(early.skippedDays).toMatchObject([{ day: NEXT_DAY }]);
    expect(await rowOf(s, s.caio.memberId, NEXT_DAY)).toBeUndefined();
    goTo("2026-12-10T10:00:00Z"); // 07h
    await memberDaily(s, { dryRun: false });
    expect(await rowOf(s, s.caio.memberId, NEXT_DAY)).toMatchObject({ msgsApp: 1 });
  });

  test("corte, conta sem nada e isolamento", async () => {
    const s = await seed();
    const other = await seed("outra");
    await oldDay(other);
    enableRollup();
    await expect(memberDaily(s, { beforeDay: "2026-12-30" })).rejects.toThrow("beforeDay");
    await expect(memberDaily(s, { fromDay: CUT_DAY })).rejects.toThrow("anterior");
    const out = await memberDaily(s, { dryRun: false });
    expect(out.days.map((d) => [d.day, d.rows])).toEqual([[DAY, 0], [NEXT_DAY, 0]]);
    expect(await rollup(s)).toEqual([]);
    expect(await rollup(other)).toEqual([]);
  });
});

describe("ao vivo × backfill", () => {
  test("a mesma sequência dá as mesmas mensagens, respostas e faixas", async () => {
    goTo("2026-12-08T13:00:00Z");
    const s = await seed();
    vi.stubEnv("METRICS_ROLLUP", "on");
    enableRollup();
    const leadId = await addLead(s);
    let minute = 0;
    const step = async (act: () => Promise<unknown>, minutes = 1) => {
      minute += minutes;
      goTo(at("2026-12-08T13:00:00Z") + minute * 60_000);
      await act();
    };
    const receive = () =>
      t.mutation(internal.conversations.internalReceiveMessage, {
        organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.configId, content: "oi", externalId: `L${++ext}`,
      });
    const device = (metadata?: Record<string, unknown>) =>
      t.mutation(internal.conversations.internalReceiveDeviceMessage, {
        organizationId: s.organizationId, leadId, channelConfigId: s.configId, content: "Pode falar", externalId: `L${++ext}`,
        ...(metadata ? { metadata } : {}),
      });
    await step(receive);
    const conversationId = (await t.run((ctx) =>
      ctx.db.query("conversations").withIndex("by_lead_and_channel", (q) => q.eq("leadId", leadId)).first()
    ))!._id;
    const send = (extra: Record<string, unknown> = {}) =>
      s.asBia.mutation(api.conversations.sendMessage, { conversationId, content: "Olá!", ...extra });
    const viaPort = (memberId: Id<"teamMembers">, contact: OutboundContact, metadata?: Record<string, unknown>, creditMember?: boolean) =>
      t.run(async (ctx) => {
        const conv = (await ctx.db.get(conversationId))!;
        const member = (await ctx.db.get(memberId))!;
        const now = Date.now();
        const messageId = await ctx.db.insert("messages", withMessageSearch({
          organizationId: s.organizationId, conversationId, direction: "outbound" as const, senderId: memberId,
          senderType: member.type, content: "x", contentType: "text" as const, isInternal: false, createdAt: now,
          ...(metadata ? { metadata } : {}),
        }));
        await applyOutboundMessageSideEffects(ctx, {
          conversation: conv, member, messageId, now, contact, ...(creditMember !== undefined ? { creditMember } : {}),
        });
      });
    await step(() => send(), 3);
    await step(() => send());
    await step(() => send({ isInternal: true }));
    await step(receive);
    await step(() => device(), 20);
    await step(receive);
    await step(() => device({ autoReply: true }));
    await step(() => viaPort(s.ai.memberId, "ai"), 2);
    await step(receive);
    for (let index = 0; index < 3; index++) {
      await step(() => viaPort(s.caio.memberId, "human", { productSend: { index, count: 3 } }, index === 0), 7);
    }
    const wonStageId = await t.run((ctx) =>
      ctx.db.insert("stages", {
        organizationId: s.organizationId, boardId: s.boardId, name: "Ganho", color: "#000", order: 1, isClosedWon: true,
        isClosedLost: false, createdAt: Date.now(), updatedAt: Date.now(),
      })
    );
    await patchLead(leadId, { assignedTo: s.bia.memberId });
    await step(() => s.asBia.mutation(api.leads.moveLeadToStage, { leadId, stageId: wonStageId, finalValue: 250 }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const comparable = (list: Doc<"metricsMemberDaily">[]) =>
      list
        .filter((r) => r.day === DAY)
        .map((r) => ({
          key: r.memberKey, app: r.msgsApp, device: r.msgsDevice, replies: r.replyCount, sum: r.replySumMs, buckets: r.replyBuckets,
          won: r.won, lost: r.lost, wonValue: r.wonValue ?? {},
        }))
        .sort((a, b) => a.key.localeCompare(b.key));
    const live = comparable(await rollup(s));
    expect(live).toContainEqual(expect.objectContaining({ key: s.bia.memberId, app: 2, device: 1, replies: 2, won: 1, wonValue: { BRL: 250 } }));
    expect(live).toContainEqual(expect.objectContaining({ key: s.caio.memberId, app: 1, replies: 1 }));

    goTo(NOW);
    expect(await verify(s)).toMatchObject({ ok: true, divergences: [] });
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("metricsMemberDaily").collect()) await ctx.db.delete(r._id);
    });
    await memberDaily(s, { dryRun: false });
    expect(comparable(await rollup(s))).toEqual(live);
  });
});
