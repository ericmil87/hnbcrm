/// <reference types="vite/client" />
/** Equipe no período: `team.getTeamPeriod`, `getMemberPeriod`, `getMyComparison` e `getPeriodLeads`. */
import { convexTest, type TestConvex } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { PERIOD_BUCKETS, medianBucket, previousPeriod, receivedByWeek, resolvePeriod, type PeriodBucket } from "./lib/teamPeriod";
import { CLOSED_LEADS_CAP, PERIOD_ASSIGNMENTS_CAP } from "./lib/teamPeriodDb";
import { memberPeriodReturns, myComparisonReturns, periodLeadsReturns, teamPeriodReturns } from "./lib/teamPeriodReturns";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Terça, 15/12/2026, 12h em São Paulo. */
const NOW = Date.UTC(2026, 11, 15, 15, 0);
const TZ = "America/Sao_Paulo";
/** 30 dias terminando hoje: 16/11 a 15/12. */
const LAST30 = { fromDay: "2026-11-16", toDay: "2026-12-15", now: NOW };
const LAST7 = { fromDay: "2026-12-09", toDay: "2026-12-15", now: NOW };
const FREE_RANGE = { fromDay: "2026-11-20", toDay: "2026-12-10", now: NOW };

beforeEach(() => {
  vi.stubEnv("REPORTS_V2", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

async function seedOrg(t: T, opts: { memberScope?: boolean; central?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Exemplo", slug: "exemplo",
      settings: { timezone: TZ, currency: "BRL", modules: { memberScope: opts.memberScope === true, central: opts.central === true } },
      createdAt: 0, updatedAt: 0,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, createdAt: 0, updatedAt: 0 });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: 0, updatedAt: 0,
    });
    return { organizationId, boardId, stageId };
  });
}
type Org = Awaited<ReturnType<typeof seedOrg>>;

async function addMember(t: T, org: Org, name: string, role: Doc<"teamMembers">["role"], extra: Partial<Doc<"teamMembers">> = {}): Promise<Member> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId: org.organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", createdAt: 0, updatedAt: 0, ...extra,
    });
    return { userId, memberId };
  });
}
const leadDoc = (org: Org, extra: Partial<Doc<"leads">> = {}) => ({
  organizationId: org.organizationId, title: "Lead", boardId: org.boardId, stageId: org.stageId, value: 0, currency: "BRL",
  priority: "medium" as const, temperature: "warm" as const, tags: [], customFields: {}, conversationStatus: "new" as const,
  lastActivityAt: NOW - DAY, createdAt: NOW - DAY, updatedAt: NOW - DAY, ...extra,
});
const addLead = (t: T, org: Org, extra: Partial<Doc<"leads">> = {}) => t.run((ctx) => ctx.db.insert("leads", leadDoc(org, extra)));

type RowExtra = Partial<Omit<Doc<"leadAssignments">, "_id" | "_creationTime">> & { lead?: Partial<Doc<"leads">>; waiting?: boolean };
/** Um recebido (há 2 dias, pela tela) com o lead dele; `waiting` aponta o lead para a linha. */
async function receive(t: T, org: Org, to: Member, { lead, waiting, ...row }: RowExtra = {}) {
  return await t.run(async (ctx) => {
    const leadId = row.leadId ?? (await ctx.db.insert("leads", leadDoc(org, { assignedTo: to.memberId, ...lead })));
    const id = await ctx.db.insert("leadAssignments", {
      organizationId: org.organizationId, memberId: to.memberId, assignedAt: NOW - 2 * DAY, via: "app", ...row, leadId,
    });
    if (waiting) await ctx.db.patch(leadId, { pendingAssignmentId: id });
    return { id, leadId };
  });
}
const repliedBy = (m: Member, afterMs: number, at = NOW - 2 * DAY) => ({ firstReplyAt: at + afterMs, firstReplyBy: m.memberId, firstReplyVia: "app" as const });
const daily = (t: T, org: Org, memberKey: string, extra: Partial<Doc<"metricsMemberDaily">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("metricsMemberDaily", {
      organizationId: org.organizationId, day: "2026-12-14", memberKey, msgsApp: 0, msgsDevice: 0, replyCount: 0, replySumMs: 0,
      replyBuckets: [0, 0, 0, 0, 0, 0, 0], won: 0, lost: 0, updatedAt: 0, ...extra,
    }),
  );

type Period = { fromDay: string; toDay: string; now: number };
const team = (t: T, who: Member, org: Org, period: Period = LAST30, compare = false) =>
  as(t, who).query(api.team.getTeamPeriod, { organizationId: org.organizationId, ...period, compare });
const ficha = (t: T, who: Member, org: Org, target: { memberId: Id<"teamMembers"> }, period: Period = LAST30, compare = false) =>
  as(t, who).query(api.team.getMemberPeriod, { organizationId: org.organizationId, memberId: target.memberId, ...period, compare });
const mine = (t: T, who: Member, org: Org, period: Period = LAST30) =>
  as(t, who).query(api.team.getMyComparison, { organizationId: org.organizationId, ...period });
const list = (t: T, who: Member, org: Org, memberKey: string, bucket: PeriodBucket, period: Period = LAST30, cursor: string | null = null) =>
  as(t, who).query(api.team.getPeriodLeads, { organizationId: org.organizationId, memberKey, bucket, ...period, cursor });

type Team = FunctionReturnType<typeof api.team.getTeamPeriod>;
type Row = Team["current"]["rows"][number];
const rowOf = (period: Team["current"], key: string): Row => {
  const row = period.rows.find((r) => r.key === key);
  if (!row) throw new Error(`sem linha ${key}`);
  return row;
};
const CARD: Record<PeriodBucket, (r: Team["current"]["totals"]) => number | null> = {
  received: (r) => r.received,
  no_reply_left: (r) => r.noReplyLeft,
  still_waiting: (r) => r.stillWaiting,
  won: (r) => r.wonListed,
  lost: (r) => r.lostListed,
  cohort_won: (r) => r.cohort.won,
  cohort_lost: (r) => r.cohort.lost,
  cohort_open: (r) => r.cohort.open,
};
const NOT_CUT = { assignments: false, metrics: false, closures: false, cohort: false, waiting: false, people: false };
const closed = (type: "won" | "lost", ago = DAY, extra: Partial<Doc<"leads">> = {}): Partial<Doc<"leads">> => ({ closedType: type, closedAt: NOW - ago, ...extra });

/** Um caso de cada linha da tabela "Como ler", com Davi como dono. */
async function seedFull(t: T, opts: { memberScope?: boolean; central?: boolean } = {}) {
  const org = await seedOrg(t, opts);
  const ana = await addMember(t, org, "Ana", "admin");
  const caio = await addMember(t, org, "Caio", "manager");
  const davi = await addMember(t, org, "Davi", "agent");
  const eva = await addMember(t, org, "Eva", "agent");
  const fabio = await addMember(t, org, "Fabio", "agent", { removedAt: 1 });
  const robo = await addMember(t, org, "Robo", "ai");
  // Relógio A: 2, 10 e 30 min.
  await receive(t, org, davi, { ...repliedBy(davi, 2 * MIN), lead: closed("won", DAY, { closedOwnerId: davi.memberId, value: 100 }) });
  await receive(t, org, davi, { ...repliedBy(davi, 10 * MIN), lead: closed("lost", DAY, { closedOwnerId: davi.memberId, lossReasonKey: "preco" }) });
  await receive(t, org, davi, { ...repliedBy(davi, 30 * MIN), via: "handoff", assignedBy: davi.memberId, requestedAt: NOW - 2 * DAY - 5 * MIN });
  await receive(t, org, davi, { ...repliedBy(davi, 0), via: "handoff_reply", assignedBy: davi.memberId, requestedAt: NOW - 2 * DAY - 15 * MIN });
  await receive(t, org, davi, { ...repliedBy(davi, MIN), via: "assume", assignedBy: davi.memberId });
  await receive(t, org, davi, { ...repliedBy(davi, MIN), via: "start", assignedBy: davi.memberId });
  await receive(t, org, davi, { ...repliedBy(davi, MIN), via: "app", assignedBy: davi.memberId });
  await receive(t, org, davi, repliedBy(eva, 5 * MIN));
  await receive(t, org, davi, { firstReplyAt: NOW - 2 * DAY + MIN, firstReplyVia: "device" });
  await receive(t, org, davi, { waiting: true });
  // Aberta e sem resposta que o lead não aponta: sobra de env desligada, não é espera.
  await receive(t, org, davi);
  const passed = await receive(t, org, davi, { endedAt: NOW - DAY, endReason: "reassigned", lead: { assignedTo: eva.memberId } });
  await receive(t, org, eva, { leadId: passed.leadId, assignedAt: NOW - DAY, ...repliedBy(eva, 3 * MIN, NOW - DAY) });
  // Fora de recebidos.
  await receive(t, org, davi, { endedAt: NOW - DAY, endReason: "undone" });
  await receive(t, org, ana, { creditFallback: "admin", ...repliedBy(ana, 0), via: "handoff_reply" });
  await receive(t, org, davi, { via: "handoff_reply", approx: true, ...repliedBy(davi, 0) });
  // De antes do período; ganho dentro dele.
  await receive(t, org, davi, { assignedAt: NOW - 60 * DAY, lead: closed("won", DAY, { closedOwnerId: davi.memberId }) });
  await receive(t, org, fabio, { endedAt: NOW - DAY, endReason: "reassigned" });
  // Fechado antes do registro (sem dono gravado), compartilhado e sem responsável.
  await addLead(t, org, closed("won", 3 * DAY, { assignedTo: eva.memberId }));
  await addLead(t, org, closed("lost", 3 * DAY, { closedOwnerId: "shared" }));
  await addLead(t, org, closed("lost", 3 * DAY));

  await daily(t, org, davi.memberId, {
    msgsApp: 10, msgsDevice: 4, replyCount: 5, replySumMs: 100 * MIN, replyBuckets: [1, 1, 2, 0, 1, 0, 0], won: 2, lost: 1, wonValue: { BRL: 100, USD: 7 },
  });
  await daily(t, org, davi.memberId, { day: "2026-12-10", msgsApp: 1, won: 1, wonValue: { BRL: 0.5 }, approx: true });
  await daily(t, org, eva.memberId, { msgsApp: 3, won: 1 });
  await daily(t, org, "device", { msgsDevice: 6 });
  await daily(t, org, "shared", { lost: 1 });
  await daily(t, org, "none", { lost: 1 });
  return { ...org, ana, caio, davi, eva, fabio, robo, passedLeadId: passed.leadId };
}

describe("contas do período", () => {
  test("cada linha da tabela \"Como ler\"", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const { access, current, previous, measuredSince } = await team(t, o.ana, o);
    expect([access, previous, current.truncated]).toEqual(["team", null, NOT_CUT]);
    // Primeiro dia com dado na conta, não no período: 60 dias atrás.
    expect(measuredSince).toEqual({ assignments: "2026-10-16", metrics: "2026-12-10" });
    expect(current.approx).toEqual({ assignments: false, metrics: true });

    expect(rowOf(current, o.davi.memberId)).toEqual({
      key: o.davi.memberId, kind: "person", memberId: o.davi.memberId, name: "Davi", role: "agent",
      messages: { app: 11, device: 4 },
      reply: { count: 5, meanMs: 20 * MIN, buckets: [1, 1, 2, 0, 1, 0, 0], medianBucket: "lt15m" },
      received: 12,
      // 2, 10 e 30 min: sem quem assumiu, iniciou, se atribuiu ou aceitou respondendo.
      firstReply: { count: 3, medianMs: 10 * MIN, meanMs: 14 * MIN, buckets: [0, 1, 1, 1, 0, 0, 0] },
      answeredByOther: 1,
      answeredByDevice: 1,
      noReplyLeft: 1,
      stillWaiting: 1,
      selfStarted: 3,
      requestToReply: { count: 2, medianMs: 25 * MIN, meanMs: 25 * MIN, buckets: [0, 0, 0, 2, 0, 0, 0] },
      requestToAccept: { count: 2, medianMs: 10 * MIN, meanMs: 10 * MIN, buckets: [0, 0, 1, 1, 0, 0, 0] },
      won: 3,
      lost: 1,
      wonValue: [{ currency: "BRL", total: 100.5 }, { currency: "USD", total: 7 }],
      // 3 eventos de ganho no rollup, 2 leads seguem ganhos: a tela explica.
      wonListed: 2,
      lostListed: 1,
      cohort: { total: 12, won: 1, lost: 1, open: 10 },
    });
    // Fechado sem dono gravado vale pelo responsável de agora; sem nenhum, "none".
    expect(rowOf(current, o.eva.memberId)).toMatchObject({ received: 1, won: 1, wonListed: 1, cohort: { total: 1, open: 1 } });
    expect(rowOf(current, "shared")).toMatchObject({ kind: "shared", name: null, lost: 1, lostListed: 1, received: 0 });
    expect(rowOf(current, "none")).toMatchObject({ kind: "none", lost: 1, lostListed: 1 });
    expect(rowOf(current, "device")).toMatchObject({ kind: "device", messages: { app: 0, device: 6 } });
    expect(rowOf(current, o.fabio.memberId)).toMatchObject({ kind: "removed", name: "Fabio", received: 1, noReplyLeft: 1 });
    // Ana só tem a linha sem crédito: não aparece.
    expect(current.rows.map((r) => r.name ?? r.key)).toEqual(["Davi", "Eva", "Fabio", "none", "shared", "device"]);
    // O lead que passou de Davi para Eva é um só na conta.
    expect(current.totals).toMatchObject({ received: 14, wonListed: 3, lostListed: 3, cohort: { total: 13 } });
  });

  test("10 recebidos e 3 ganhos: 3 de 10, sem os ganhos de quem entrou antes", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const ana = await addMember(t, org, "Ana", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    for (let i = 0; i < 10; i++) await receive(t, org, davi, { lead: i < 3 ? closed("won") : {} });
    for (let i = 0; i < 9; i++) await receive(t, org, davi, { assignedAt: NOW - 50 * DAY, lead: closed("won") });
    expect(rowOf((await team(t, ana, org)).current, davi.memberId)).toMatchObject({ received: 10, wonListed: 12, cohort: { total: 10, won: 3, lost: 0, open: 7 } });
  });

  test("o mesmo lead recebido duas vezes: 2 recebidos, 1 lead na coorte", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const ana = await addMember(t, org, "Ana", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const { leadId } = await receive(t, org, davi, { lead: closed("won", HOUR) });
    await receive(t, org, davi, { leadId, assignedAt: NOW - DAY });
    expect(rowOf((await team(t, ana, org)).current, davi.memberId)).toMatchObject({ received: 2, cohort: { total: 1, won: 1 } });
    expect((await list(t, ana, org, davi.memberId, "received")).total).toBe(2);
    expect((await list(t, ana, org, davi.memberId, "cohort_won")).total).toBe(1);
  });

  test.each([false, true])("número = lista na equipe, na ficha e no total (carteira: %s)", async (memberScope) => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t, { memberScope });
    const { current } = await team(t, o.ana, o);
    for (const row of current.rows) {
      if (row.memberId) expect((await ficha(t, o.ana, o, { memberId: row.memberId })).current.member, row.key).toEqual(row);
      for (const bucket of PERIOD_BUCKETS) {
        const page = await list(t, o.ana, o, row.key, bucket);
        expect([page.total, page.items.length, page.nextCursor], `${row.key}/${bucket}`).toEqual([CARD[bucket](row), page.total, null]);
      }
    }
    for (const bucket of PERIOD_BUCKETS) expect((await list(t, o.ana, o, "all", bucket)).total, bucket).toBe(CARD[bucket](current.totals));
    // A própria pessoa vê os mesmos números e o mesmo tamanho de lista.
    const own = await ficha(t, o.davi, o, o.davi);
    expect(own).toMatchObject({ access: "self", isSelf: true });
    expect(own.current.member).toEqual(rowOf(current, o.davi.memberId));
    for (const bucket of PERIOD_BUCKETS) expect((await list(t, o.davi, o, o.davi.memberId, bucket)).total, bucket).toBe(CARD[bucket](own.current.member));
  });

  test("com a carteira, o lead que passou para um colega conta na lista sem mostrar os dados", async () => {
    for (const memberScope of [true, false]) {
      const t = convexTest(schema, modules);
      const o = await seedFull(t, { memberScope });
      const { items } = await list(t, o.davi, o, o.davi.memberId, "no_reply_left");
      expect(items).toHaveLength(1);
      expect(items[0].lead?.leadId ?? null).toBe(memberScope ? null : o.passedLeadId);
      expect(items[0].since).toBe(NOW - 2 * DAY);
      const [seen] = (await list(t, o.ana, o, o.davi.memberId, "no_reply_left")).items;
      expect(seen.lead).toMatchObject({ leadId: o.passedLeadId, assigneeName: "Eva", closedType: null });
    }
  });

  test("ficha: recebidos por semana e motivos de perda, com os 6 maiores e o resto", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const davi = await addMember(t, org, "Davi", "agent");
    await receive(t, org, davi, { assignedAt: Date.UTC(2026, 11, 14, 2, 30) }); // domingo 13/12, 23h30 local
    await receive(t, org, davi, { assignedAt: Date.UTC(2026, 11, 14, 3, 0) }); // segunda 14/12, 0h local
    const lost = (extra: Partial<Doc<"leads">>) => addLead(t, org, closed("lost", DAY, { closedOwnerId: davi.memberId, ...extra }));
    for (let i = 0; i < 3; i++) await lost({ lossReasonKey: "preco", closedReason: "texto ignorado" });
    await lost({ closedReason: "Sumiu" });
    // Mesmo motivo com outra grafia: vale a do fechamento mais recente.
    await lost({ closedReason: "  sumiu ", closedAt: NOW - 2 * DAY });
    for (const closedReason of ["a", "b", "c", "d", "e", "f"]) await lost({ closedReason });
    await lost({});
    await lost({ closedReason: "  " });
    const { current } = await ficha(t, davi, org, davi, LAST7);
    expect(current.weeks).toEqual([
      { fromDay: "2026-12-09", toDay: "2026-12-13", received: 1 },
      { fromDay: "2026-12-14", toDay: "2026-12-15", received: 1 },
    ]);
    expect(current.loss.reasons.slice(0, 2)).toEqual([{ key: "preco", text: null, count: 3 }, { key: null, text: "Sumiu", count: 2 }]);
    expect([current.loss.reasons.length, current.loss.others, current.loss.noReason]).toEqual([6, 2, 2]);
    expect(current.member.lostListed).toBe(13);
  });

  test("período anterior: mesmo tamanho, coorte no mesmo ponto e sem espera", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const ana = await addMember(t, org, "Ana", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const before = { assignedAt: NOW - 9 * DAY };
    // O anterior é 02/12 a 08/12; "no mesmo ponto" é NOW menos 7 dias.
    await receive(t, org, davi, { ...before, lead: closed("won", 7 * DAY) });
    await receive(t, org, davi, { ...before, lead: closed("won", 7 * DAY - 1) });
    await receive(t, org, davi, { ...before, lead: closed("lost", 8 * DAY) });
    await receive(t, org, davi, { ...before, waiting: true });
    await receive(t, org, davi, { lead: closed("won", 0) });
    await daily(t, org, davi.memberId, { day: "2026-12-08", won: 4 });
    const res = await team(t, ana, org, LAST7, true);
    expect(res.previous).toMatchObject({ fromDay: "2026-12-02", toDay: "2026-12-08" });
    expect(rowOf(res.previous!, davi.memberId)).toMatchObject({ received: 4, stillWaiting: null, won: 4, cohort: { total: 4, won: 1, lost: 1, open: 2 } });
    expect(rowOf(res.current, davi.memberId)).toMatchObject({ received: 1, won: 0, cohort: { total: 1, won: 1 } });
    // Pedindo aquele período como atual, vale o estado de hoje.
    const past = await team(t, ana, org, { fromDay: "2026-12-02", toDay: "2026-12-08", now: NOW });
    expect(rowOf(past.current, davi.memberId)).toMatchObject({ stillWaiting: 1, cohort: { won: 2, lost: 1, open: 1 } });
    expect((await ficha(t, davi, org, davi, LAST7, true)).previous!.member).toEqual(rowOf(res.previous!, davi.memberId));
  });

  test("vínculo purgado: linha \"Pessoa removida\" sem nome, e nada quebra", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const ana = await addMember(t, org, "Ana", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const gone = await addMember(t, org, "Purgado", "agent");
    await receive(t, org, davi, { assignedBy: gone.memberId, ...repliedBy(davi, MIN) });
    await receive(t, org, gone);
    await addLead(t, org, closed("won", DAY, { closedOwnerId: gone.memberId }));
    await daily(t, org, gone.memberId, { won: 1 });
    await t.run((ctx) => ctx.db.delete(gone.memberId));
    const { current } = await team(t, ana, org);
    expect(rowOf(current, gone.memberId)).toMatchObject({ kind: "removed", name: null, role: null, received: 1, won: 1, wonListed: 1 });
    expect(rowOf(current, davi.memberId).firstReply.count).toBe(1);
    await expect(ficha(t, ana, org, gone)).rejects.toThrow(/Pessoa não encontrada/);
  });

  test("duas contas não se enxergam", async () => {
    const t = convexTest(schema, modules);
    const a = await seedFull(t);
    const before = [await team(t, a.ana, a, LAST30, true), await mine(t, a.davi, a)];
    await seedFull(t);
    expect([await team(t, a.ana, a, LAST30, true), await mine(t, a.davi, a)]).toEqual(before);
  });
});

describe("mediana da equipe", () => {
  /** Cada pessoa com `n` recebidos respondidos em `n` minutos e 5 mensagens respondidas. */
  async function people(t: T, org: Org, sizes: number[]) {
    const out = [];
    for (const [i, n] of sizes.entries()) {
      const m = await addMember(t, org, `Pessoa${i}`, "agent");
      for (let k = 0; k < n; k++) await receive(t, org, m, repliedBy(m, n * MIN));
      await daily(t, org, m.memberId, { msgsApp: n * 10, replyCount: 5, replySumMs: 0, replyBuckets: [0, 5, 0, 0, 0, 0, 0], won: n });
      out.push(m);
    }
    return out;
  }

  test("com 2 pessoas some; com 3 aparece, sem nomes nem quantidade", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const [um] = await people(t, org, [5, 7]);
    // Quem não tem dado, saiu, ou não é uma pessoa não completa o mínimo.
    await addMember(t, org, "Parada", "agent");
    const gone = await addMember(t, org, "Saiu", "agent", { removedAt: 1 });
    await receive(t, org, gone);
    await daily(t, org, "device", { msgsDevice: 9 });
    expect(await mine(t, um, org)).toEqual({ enough: false, median: null, truncated: false });
    const chefe = await addMember(t, org, "Chefe", "admin");
    expect((await team(t, chefe, org)).current.median).toBeNull();

    await people(t, org, [9]);
    const median = { received: 7, messages: 70, won: 7, firstReplyMs: 7 * MIN, replyBucket: "lt5m" };
    expect(await mine(t, um, org)).toEqual({ enough: true, median, truncated: false });
    expect((await team(t, chefe, org)).current.median).toEqual(median);
  });

  test("tempo só entra com 5 casos por pessoa e 3 pessoas que o tenham", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const [um] = await people(t, org, [5, 6, 4]);
    expect((await mine(t, um, org)).median).toMatchObject({ received: 5, firstReplyMs: null, replyBucket: "lt5m" });
  });

  test("não lê lead nenhum: a conta com carteira devolve o mesmo", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t, { memberScope: true });
    const [um] = await people(t, org, [5, 6, 7]);
    expect(await mine(t, um, org)).toMatchObject({ enough: true, median: { received: 6 } });
  });
});

describe("tetos", () => {
  test("3.001 atribuições: truncated, com a contagem no teto", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const ana = await addMember(t, org, "Ana", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const { leadId } = await receive(t, org, davi);
    await t.run(async (ctx) => {
      for (let i = 1; i < PERIOD_ASSIGNMENTS_CAP; i++) {
        await ctx.db.insert("leadAssignments", { organizationId: org.organizationId, leadId, memberId: davi.memberId, assignedAt: NOW - DAY, via: "app" });
      }
    });
    let { current } = await team(t, ana, org);
    expect([current.totals.received, current.truncated]).toEqual([3000, NOT_CUT]);
    await receive(t, org, davi, { leadId });
    ({ current } = await team(t, ana, org));
    expect([current.totals.received, current.truncated]).toEqual([3000, { ...NOT_CUT, assignments: true, cohort: true, waiting: true }]);
    expect((await ficha(t, davi, org, davi)).current.truncated.assignments).toBe(true);
    const page = await list(t, davi, org, davi.memberId, "received");
    expect([page.total, page.items.length, page.truncated]).toEqual([3000, 200, true]);
  });

  test("fechados acima do teto: avisa em closures e na coorte", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const ana = await addMember(t, org, "Ana", "admin");
    await t.run(async (ctx) => {
      for (let i = 0; i <= CLOSED_LEADS_CAP; i++) await ctx.db.insert("leads", leadDoc(org, closed("won")));
    });
    const { current } = await team(t, ana, org);
    expect(current.truncated).toEqual({ ...NOT_CUT, closures: true, cohort: true });
    expect((await list(t, ana, org, "none", "won")).truncated).toBe(true);
  });

  test("lista paginada percorre tudo uma vez", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const davi = await addMember(t, org, "Davi", "agent");
    for (let i = 0; i < 201; i++) await receive(t, org, davi);
    const first = await list(t, davi, org, davi.memberId, "received");
    const second = await list(t, davi, org, davi.memberId, "received", LAST30, first.nextCursor);
    expect([first.items.length, second.items.length, second.nextCursor]).toEqual([200, 1, null]);
    expect(new Set([...first.items, ...second.items].map((i) => i.lead!.leadId)).size).toBe(201);
    await expect(list(t, davi, org, davi.memberId, "received", LAST30, "lixo")).rejects.toThrow(/Página inválida/);
  });

  test("período: 92 dias passa, 93 não; data inexistente, invertida e now implausível são recusadas", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t, { central: true });
    const ana = await addMember(t, org, "Ana", "admin");
    const all = (p: Period) => [team(t, ana, org, p), ficha(t, ana, org, ana, p), mine(t, ana, org, p), list(t, ana, org, "all", "received", p)];
    await Promise.all(all({ fromDay: "2026-09-15", toDay: "2026-12-15", now: NOW }));
    for (const [period, error] of [
      [{ fromDay: "2026-09-14", toDay: "2026-12-15", now: NOW }, /máximo de 92/],
      [{ fromDay: "2026-02-30", toDay: "2026-03-01", now: NOW }, /Período inválido/],
      [{ fromDay: "2026-12-15", toDay: "2026-12-14", now: NOW }, /depois do fim/],
      [{ ...LAST30, now: NOW + 1 }, /Horário de referência/],
    ] as const) {
      for (const call of all(period)) await expect(call).rejects.toThrow(error);
    }
  });
});

describe("acesso", () => {
  const OWN = /própria ficha/;
  const TEAM_ONLY = /Só a gestão/;

  test.each([false, true])("matriz por papel (carteira: %s)", async (memberScope) => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t, { memberScope });
    const other = await seedFull(t);
    for (const who of [o.ana, o.caio]) {
      expect((await team(t, who, o)).access).toBe("team");
      expect(await ficha(t, who, o, o.davi)).toMatchObject({ access: "team", isSelf: false });
      expect((await ficha(t, who, o, o.fabio)).current.member.kind).toBe("removed");
      expect((await mine(t, who, o)).enough).toBe(false);
      expect((await list(t, who, o, "shared", "lost")).total).toBe(1);
      await expect(ficha(t, who, o, o.robo)).rejects.toThrow(/só para pessoas/);
      await expect(ficha(t, who, o, other.davi)).rejects.toThrow(/Pessoa não encontrada/);
      await expect(list(t, who, o, other.davi.memberId, "received")).rejects.toThrow(/Pessoa não encontrada/);
      await expect(list(t, who, o, "ai", "received")).rejects.toThrow(/Pessoa não encontrada/);
    }
    await expect(team(t, o.davi, o)).rejects.toThrow(TEAM_ONLY);
    expect((await ficha(t, o.davi, o, o.davi)).access).toBe("self");
    expect((await mine(t, o.davi, o)).enough).toBe(false);
    await expect(ficha(t, o.davi, o, o.eva)).rejects.toThrow(OWN);
    await expect(ficha(t, o.davi, o, other.davi)).rejects.toThrow(OWN);
    for (const key of [o.eva.memberId, "all", "none", "shared", "device"]) await expect(list(t, o.davi, o, key, "won"), key).rejects.toThrow(OWN);

    for (const [who, error] of [[o.robo, TEAM_ONLY], [o.fabio, /Not authorized/], [other.ana, /Not authorized/]] as const) {
      await expect(team(t, who, o)).rejects.toThrow(error);
      await expect(ficha(t, who, o, who)).rejects.toThrow(error);
      await expect(ficha(t, who, o, o.davi)).rejects.toThrow(error);
      await expect(mine(t, who, o)).rejects.toThrow(error);
      await expect(list(t, who, o, who.memberId, "received")).rejects.toThrow(error);
      await expect(list(t, who, o, "all", "received")).rejects.toThrow(error);
    }
  });

  test("a comparação é só para gente: IA com reports:full vê a equipe, não ela", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const auditora = await addMember(t, o, "Auditora", "ai", { permissions: { ...DEFAULT_PERMISSIONS.ai, reports: "full" } });
    expect((await team(t, auditora, o)).access).toBe("team");
    await expect(mine(t, auditora, o)).rejects.toThrow(TEAM_ONLY);
  });

  test("ficha: 7 e 30 dias até hoje são livres; outro período pede o módulo", async () => {
    const t = convexTest(schema, modules);
    const off = await seedFull(t);
    const on = await seedFull(t, { central: true });
    for (const period of [LAST7, LAST30]) await expect(ficha(t, off.davi, off, off.davi, period)).resolves.toBeTruthy();
    const yesterday = { fromDay: "2026-12-08", toDay: "2026-12-14", now: NOW };
    const today = { fromDay: "2026-12-15", toDay: "2026-12-15", now: NOW };
    for (const period of [FREE_RANGE, yesterday, today]) {
      for (const who of [off.ana, off.davi]) await expect(ficha(t, who, off, off.davi, period)).rejects.toThrow(/Módulo não habilitado: Relatórios/);
      await expect(ficha(t, on.davi, on, on.davi, period)).resolves.toBeTruthy();
    }
    // A equipe e as listas são livres em qualquer período.
    await expect(team(t, off.ana, off, FREE_RANGE)).resolves.toBeTruthy();
    await expect(list(t, off.davi, off, off.davi.memberId, "received", FREE_RANGE)).resolves.toBeTruthy();
    // "Hoje" é o da conta: às 23h de São Paulo já é dia 16 em UTC.
    const lateNight = Date.UTC(2026, 11, 16, 2, 0);
    await expect(ficha(t, off.davi, off, off.davi, { ...LAST7, now: lateNight })).resolves.toBeTruthy();
  });

  test("env desligada recusa antes da autenticação", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    vi.stubEnv("REPORTS_V2", "");
    const base = { organizationId: o.organizationId, ...LAST30 };
    // Sem identidade: se algo fosse lido antes da env, o erro seria "Not authenticated".
    for (const client of [t, as(t, o.ana)]) {
      await expect(client.query(api.team.getTeamPeriod, base)).rejects.toThrow(/não estão ligados/);
      await expect(client.query(api.team.getMemberPeriod, { ...base, memberId: o.davi.memberId })).rejects.toThrow(/não estão ligados/);
      await expect(client.query(api.team.getMyComparison, base)).rejects.toThrow(/não estão ligados/);
      await expect(client.query(api.team.getPeriodLeads, { ...base, memberKey: "all", bucket: "won" })).rejects.toThrow(/não estão ligados/);
    }
  });
});

test("o retorno cabe no validador, sem campo a mais", async () => {
  const t = convexTest(schema, modules);
  const o = await seedFull(t);
  const ok = (validator: unknown, value: unknown) => expect(returnsMismatch(validator, value)).toBeNull();
  ok(teamPeriodReturns, await team(t, o.ana, o, LAST30, true));
  ok(memberPeriodReturns, await ficha(t, o.davi, o, o.davi, LAST30, true));
  ok(myComparisonReturns, await mine(t, o.davi, o));
  for (const bucket of PERIOD_BUCKETS) ok(periodLeadsReturns, await list(t, o.ana, o, "all", bucket));
});

describe("regras puras", () => {
  test("faixa da mediana", () => {
    expect(medianBucket([0, 0, 0, 0, 0, 0, 0])).toBeNull();
    expect(medianBucket([0, 0, 1, 0, 0, 0, 0])).toBe("lt15m");
    expect(medianBucket([1, 0, 0, 1, 0, 0, 0])).toBe("lt1m");
    expect(medianBucket([1, 0, 0, 2, 0, 0, 0])).toBe("lt1h");
  });

  test("dias locais, com horário de verão no período", () => {
    const range = resolvePeriod("2026-03-08", "2026-03-08", "America/New_York");
    expect((range.end - range.start) / HOUR).toBe(23);
    const previous = previousPeriod(resolvePeriod("2026-12-09", "2026-12-15", TZ), NOW, TZ);
    expect([previous.range.fromDay, previous.range.toDay, previous.asOf]).toEqual(["2026-12-02", "2026-12-08", NOW - 7 * DAY]);
  });

  test("semanas cobrem o período inteiro sem sobrepor", () => {
    const range = resolvePeriod("2026-11-16", "2026-12-15", TZ);
    const input = { range, assignments: [], metrics: [], closures: [], closedLeads: new Map(), pending: null, asOf: null, members: [], channelOwners: new Map() };
    const weeks = receivedByWeek({ input, all: { received: [], closures: [], metrics: [] }, byKey: new Map() }, "none", TZ);
    expect(weeks.map((w) => `${w.fromDay}/${w.toDay}`)).toEqual([
      "2026-11-16/2026-11-22", "2026-11-23/2026-11-29", "2026-11-30/2026-12-06", "2026-12-07/2026-12-13", "2026-12-14/2026-12-15",
    ]);
  });
});
