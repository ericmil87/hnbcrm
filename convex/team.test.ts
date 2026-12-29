/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { SELECT_FIELDS_CAP } from "./lib/fieldSplit";
import { SNAPSHOT_BUCKETS, type SnapshotBucket } from "./lib/teamSnapshot";
import { CONTACTS_BY_ID_CAP, MEMBERS_CAP, MEMBER_LEADS_CAP, MEMBER_NUMBER_LEADS_CAP, OFF_BUSINESS_CAP, TASKS_PER_STATUS_CAP, TEAM_LEADS_CAP } from "./lib/teamSnapshotDb";
import { MEMBER_LEADS_PAGE, MEMBER_TASKS_PAGE, memberFieldsReturns, memberLeadsReturns, memberSnapshotReturns, memberTasksReturns, teamSnapshotReturns } from "./team";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 15, 15, 0);

beforeEach(() => {
  vi.stubEnv("REPORTS_V2", "on");
  vi.stubEnv("METRICS_ROLLUP", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/** Conta com funil de 3 etapas abertas e 2 finais. `at2` tem prazo de etapa de 2 dias. */
async function seedOrg(t: T, opts: { memberScope?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Exemplo",
      slug: "exemplo",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: opts.memberScope === true } },
      createdAt: 0,
      updatedAt: 0,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, createdAt: 0, updatedAt: 0,
    });
    const stage = (name: string, order: number, extra: Partial<Doc<"stages">> = {}) =>
      ctx.db.insert("stages", {
        organizationId, boardId, name, color: "#111", order, isClosedWon: false, isClosedLost: false, createdAt: 0, updatedAt: 0, ...extra,
      });
    return {
      organizationId,
      boardId,
      novo: await stage("Novo", 0),
      curto: await stage("Proposta", 1, { attentionAfterDays: 2 }),
      visita: await stage("Visita", 2),
      ganho: await stage("Ganho", 3, { isClosedWon: true }),
      perdido: await stage("Perdido", 4, { isClosedLost: true }),
    };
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
async function addNumber(t: T, org: Org, owners: Member[]) {
  return await t.run((ctx) =>
    ctx.db.insert("channelConfigs", {
      organizationId: org.organizationId, channel: "whatsapp", displayName: "Número", status: "active",
      ownerMemberIds: owners.map((o) => o.memberId), createdAt: 0, updatedAt: 0,
    }),
  );
}
/** Lead recém-chegado, sem nada pendente; `extra` põe o que o caso precisa. */
function leadDoc(org: Org, extra: Partial<Doc<"leads">> = {}) {
  return {
    organizationId: org.organizationId, title: "Lead", boardId: org.boardId, stageId: org.novo, value: 0, currency: "BRL",
    priority: "medium" as const, temperature: "warm" as const, tags: [], customFields: {}, conversationStatus: "new" as const,
    stageEnteredAt: NOW - HOUR, lastActivityAt: NOW - HOUR, createdAt: NOW - HOUR, updatedAt: NOW - HOUR, ...extra,
  };
}
const addLead = (t: T, org: Org, extra: Partial<Doc<"leads">> = {}) => t.run((ctx) => ctx.db.insert("leads", leadDoc(org, extra)));
const addWait = (t: T, org: Org, leadId: Id<"leads">, agoMs: number, extra: Partial<Doc<"conversations">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("conversations", {
      organizationId: org.organizationId, leadId, channel: "whatsapp", status: "active", awaitingReplySince: NOW - agoMs,
      messageCount: 1, createdAt: 0, updatedAt: 0, ...extra,
    }),
  );
const addTask = (t: T, org: Org, by: Member, assignedTo: Id<"teamMembers"> | undefined, extra: Partial<Doc<"tasks">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("tasks", {
      organizationId: org.organizationId, title: "Tarefa", type: "task", status: "pending", priority: "medium",
      dueDate: NOW - DAY, assignedTo, createdBy: by.memberId, createdAt: 0, updatedAt: 0, ...extra,
    }),
  );

/** Conta cheia: pessoa por atribuição e por número, compartilhado, sem responsável, removido e IA. */
async function seedFull(t: T, opts: { memberScope?: boolean } = {}) {
  const org = await seedOrg(t, opts);
  const ana = await addMember(t, org, "Ana", "admin");
  const bia = await addMember(t, org, "Bia", "admin");
  const caio = await addMember(t, org, "Caio", "manager");
  const davi = await addMember(t, org, "Davi", "agent");
  const eva = await addMember(t, org, "Eva", "agent");
  const fabio = await addMember(t, org, "Fabio", "agent", { removedAt: 1 });
  const robo = await addMember(t, org, "Robo", "ai");
  const daviNumber = await addNumber(t, org, [ana, bia, davi]);
  const sharedNumber = await addNumber(t, org, [ana, bia]);

  // Davi: 2 atribuídos + 2 pelo número (um deles com a IA).
  const d1 = await addLead(t, org, { assignedTo: davi.memberId, value: 100, stageEnteredAt: NOW - 8 * DAY, lastTeamContactAt: NOW - 8 * DAY });
  await addLead(t, org, { assignedTo: davi.memberId, value: 50, currency: "USD", stageId: org.visita });
  const d3 = await addLead(t, org, { channelConfigId: daviNumber, value: 10.5, stageId: org.curto, stageEnteredAt: NOW - 3 * DAY, lastCustomerMessageAt: NOW - 3 * DAY });
  await addLead(t, org, { channelConfigId: daviNumber, assignedTo: robo.memberId });
  // Atribuído a Eva, mesmo sendo do número do Davi.
  const e1 = await addLead(t, org, { assignedTo: eva.memberId, channelConfigId: daviNumber, stageEnteredAt: NOW - 3 * DAY });
  const s1 = await addLead(t, org, { channelConfigId: sharedNumber });
  const n1 = await addLead(t, org, { lastTeamContactAt: NOW - 9 * DAY });
  await addLead(t, org);
  await addLead(t, org, { assignedTo: robo.memberId, stageEnteredAt: NOW - 20 * DAY });
  const f1 = await addLead(t, org, { assignedTo: fabio.memberId, value: 7 });
  const won = await addLead(t, org, { assignedTo: eva.memberId, stageId: org.ganho, closedAt: NOW - DAY, closedType: "won" });

  await addWait(t, org, d1, 2 * MIN);
  await addWait(t, org, d1, 3 * HOUR, { channel: "instagram" });
  await addWait(t, org, d3, 10 * MIN);
  await addWait(t, org, d3, 3 * DAY);
  await addWait(t, org, e1, 45 * MIN);
  await addWait(t, org, won, 2 * HOUR);
  await addWait(t, org, s1, 5 * MIN);
  await addWait(t, org, n1, 47 * HOUR);
  await addWait(t, org, f1, 30 * MIN);

  await addTask(t, org, ana, davi.memberId);
  await addTask(t, org, ana, davi.memberId, { status: "in_progress" });
  await addTask(t, org, ana, davi.memberId, { status: "completed" });
  await addTask(t, org, ana, davi.memberId, { dueDate: NOW + DAY });
  await addTask(t, org, ana, davi.memberId, { dueDate: undefined });
  await addTask(t, org, ana, eva.memberId);
  await addTask(t, org, ana, robo.memberId);
  await addTask(t, org, ana, undefined);
  return { ...org, ana, bia, caio, davi, eva, fabio, robo, daviNumber, sharedNumber };
}

const team = (t: T, who: Member, org: Org, now = NOW) =>
  as(t, who).query(api.team.getTeamSnapshot, { organizationId: org.organizationId, now });
const ficha = (t: T, who: Member, org: Org, target: Member, now = NOW) =>
  as(t, who).query(api.team.getMemberSnapshot, { organizationId: org.organizationId, memberId: target.memberId, now });
const fichaComMediana = (t: T, who: Member, org: Org, target: Member) =>
  as(t, who).query(api.team.getMemberSnapshot, { organizationId: org.organizationId, memberId: target.memberId, now: NOW, withMedian: true });
const list = (t: T, who: Member, org: Org, memberKey: string, bucket: SnapshotBucket, stageId?: Id<"stages">, cursor: string | null = null) =>
  as(t, who).query(api.team.getMemberLeads, { organizationId: org.organizationId, memberKey, bucket, stageId, cursor, now: NOW });
const tasks = (t: T, who: Member, org: Org, memberKey: string, cursor: string | null = null) =>
  as(t, who).query(api.team.getMemberTasks, { organizationId: org.organizationId, memberKey, cursor, now: NOW });
const addContact = (t: T, org: Org, relation?: Doc<"contacts">["relation"]) =>
  t.run((ctx) => ctx.db.insert("contacts", { organizationId: org.organizationId, firstName: "Contato", tags: [], relation, createdAt: 0, updatedAt: 0 }));
const NOT_CUT = { leads: false, contacts: false, people: false, waiting: false, waitingOld: false, tasks: false };
type Team = FunctionReturnType<typeof api.team.getTeamSnapshot>;
type Row = Team["rows"][number];
type Counts = Team["totals"];
const rowOf = (snap: Team, key: string): Row => {
  const row = snap.rows.find((r) => r.key === key);
  if (!row) throw new Error(`sem linha ${key}`);
  return row;
};

const CARD: Record<Exclude<SnapshotBucket, "stage" | "field">, (r: Counts) => number> = {
  open: (r) => r.open,
  stalled: (r) => r.stalled,
  no_contact: (r) => r.noContact,
  no_first_reply: (r) => r.noFirstReply,
  waiting: (r) => r.waiting.count,
  waiting_over_2h: (r) => r.waiting.over2h,
  waiting_old: (r) => r.waiting.olderThanWindow,
};
async function listSize(t: T, who: Member, org: Org, key: string, bucket: SnapshotBucket, stageId?: Id<"stages">) {
  const page = await list(t, who, org, key, bucket, stageId);
  expect(page.nextCursor).toBeNull();
  expect(page.total).toBe(page.items.length);
  return page.items.length;
}
async function expectListsMatch(t: T, who: Member, org: Org, key: string, counts: Counts) {
  for (const bucket of SNAPSHOT_BUCKETS) {
    if (bucket === "stage" || bucket === "field") continue;
    expect(await listSize(t, who, org, key, bucket), `${key}/${bucket}`).toBe(CARD[bucket](counts));
  }
  for (const s of counts.byStage) {
    expect(await listSize(t, who, org, key, "stage", s.stageId), `${key}/etapa`).toBe(s.count);
  }
  const late = await tasks(t, who, org, key);
  expect([late.total, late.items.length, late.nextCursor], `${key}/tarefas`).toEqual([counts.overdueTasks, counts.overdueTasks, null]);
}

describe("contas", () => {
  test("números de cada linha", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const snap = await team(t, o.ana, o);
    expect(snap).toMatchObject({ access: "team", now: NOW, activePeople: 5 });
    expect(snap.truncated).toEqual(NOT_CUT);

    const davi = rowOf(snap, o.davi.memberId);
    expect(davi).toMatchObject({
      kind: "person", name: "Davi", role: "agent", open: 4, withAi: 1, viaNumber: 2, stalled: 1, noContact: 2, noFirstReply: 0, overdueTasks: 2,
      openValue: [{ currency: "BRL", total: 110.5 }, { currency: "USD", total: 50 }],
      waiting: { count: 3, under5min: 1, under30min: 1, under2h: 0, over2h: 1, longestSince: NOW - 3 * HOUR, olderThanWindow: 1 },
    });
    expect(davi.waiting.since).toEqual([NOW - 3 * HOUR, NOW - 10 * MIN, NOW - 2 * MIN]);
    // Davi, "Proposta" há 3 dias com prazo de 2: sem contato, mas não parado. Eva: a espera do lead já ganho conta; o lead, não.
    expect(rowOf(snap, o.eva.memberId)).toMatchObject({ open: 1, viaNumber: 0, stalled: 0, overdueTasks: 1, waiting: { count: 2, under2h: 1, over2h: 1 } });
    expect(rowOf(snap, o.fabio.memberId)).toMatchObject({ kind: "removed", name: "Fabio", open: 1, waiting: { count: 1, under2h: 1 } });
    expect(rowOf(snap, "shared")).toMatchObject({ kind: "shared", memberId: null, name: null, open: 1, waiting: { under30min: 1 } });
    expect(rowOf(snap, "none")).toMatchObject({ open: 2, noContact: 1, stalled: 0, overdueTasks: 1, waiting: { over2h: 1 } });
    expect(rowOf(snap, "ai")).toMatchObject({ open: 1, withAi: 1, stalled: 1, overdueTasks: 1 });

    expect(snap.needsYou).toEqual({ unassigned: 2, waitingOver2h: 3, noFirstReply: 0, stalled: 2, overdueTasks: 5 });
    // O valor das etapas soma o da conta, moeda por moeda.
    for (const { currency, total } of snap.totals.openValue) {
      const byStage = snap.stages.reduce((n, s) => n + (s.openValue?.find((v) => v.currency === currency)?.total ?? 0), 0);
      expect(byStage, currency).toBeCloseTo(total, 2);
    }
    expect(snap.stages.map((s) => [s.name, s.boardName])).toEqual([["Novo", "Vendas"], ["Proposta", "Vendas"], ["Visita", "Vendas"]]);
  });

  test("ordem: pessoas pela espera mais longa, depois removidos e chaves especiais", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const { rows } = await team(t, o.ana, o);
    // Ana e Bia têm número; Caio (gerente) não tem número nem lead e não aparece.
    expect(rows.map((r) => r.name ?? r.key)).toEqual(["Davi", "Eva", "Ana", "Bia", "Fabio", "none", "shared", "ai"]);
  });

  test("linha = ficha = tamanho da lista, para cada balde e pessoa", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const snap = await team(t, o.ana, o);
    for (const row of snap.rows) {
      if (row.memberId) {
        const f = await ficha(t, o.ana, o, { memberId: row.memberId, userId: o.ana.userId });
        expect(f.member, row.key).toEqual(row);
        expect(f.stages.map((s) => s.stageId).sort()).toEqual(row.byStage.map((s) => s.stageId).sort());
        // Na ficha, o valor da etapa é só o da pessoa.
        for (const { currency, total } of row.openValue) {
          const byStage = f.stages.reduce((n, s) => n + (s.openValue?.find((v) => v.currency === currency)?.total ?? 0), 0);
          expect(byStage, `${row.key}/${currency}`).toBeCloseTo(total, 2);
        }
      }
      await expectListsMatch(t, o.ana, o, row.key, row);
    }
    await expectListsMatch(t, o.ana, o, "all", snap.totals);
  });

  test("soma das linhas = total da conta", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const { rows, totals } = await team(t, o.ana, o);
    const sum = (pick: (r: Counts) => number) => rows.reduce((n, r) => n + pick(r), 0);
    for (const pick of [...Object.values(CARD), (r: Counts) => r.overdueTasks, (r: Counts) => r.withAi, (r: Counts) => r.waiting.under5min]) {
      expect(sum(pick)).toBe(pick(totals));
    }
    expect(totals.open).toBe(10);
    expect(totals.waiting.count).toBe(8);
    for (const { stageId, count } of totals.byStage) {
      expect(sum((r) => r.byStage.find((s) => s.stageId === stageId)?.count ?? 0)).toBe(count);
    }
    for (const { currency, total } of totals.openValue) {
      expect(sum((r) => r.openValue.find((x) => x.currency === currency)?.total ?? 0)).toBeCloseTo(total, 2);
    }
  });

  test("mediana só com 3 ou mais pessoas, sem removidos nem chaves especiais", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    expect((await team(t, o.ana, o)).median).toMatchObject({ people: 4, open: 0.5, waiting: 1, overdueTasks: 0.5 });

    const small = await seedOrg(t);
    const chefe = await addMember(t, small, "Chefe", "admin");
    await addMember(t, small, "Um", "agent");
    await addMember(t, small, "Dois", "agent");
    const snap = await team(t, chefe, small);
    expect(snap.median).toBeNull();
    expect(snap.rows.map((r) => r.name)).toEqual(["Dois", "Um"]);
    expect(snap.activePeople).toBe(3);
  });

  test("mediana na ficha: a da equipe para a gestão; para a própria pessoa, com 5 pessoas, inteira e sem quantas são", async () => {
    for (const memberScope of [false, true]) {
      const t = convexTest(schema, modules);
      const o = await seedFull(t, { memberScope });
      // 4 pessoas (Ana, Bia, Davi, Eva): o gestor vê, a própria pessoa não.
      expect((await fichaComMediana(t, o.ana, o, o.davi)).median).toMatchObject({ people: 4 });
      expect(await fichaComMediana(t, o.davi, o, o.davi)).toMatchObject({ median: null, medianTruncated: false });
      const gil = await addMember(t, o, "Gil", "agent");
      for (let i = 0; i < 2; i++) await addLead(t, o, { assignedTo: gil.memberId });
      const { median } = await team(t, o.ana, o);
      expect(median).toMatchObject({ people: 5, open: 1, waiting: 0, overdueTasks: 0 });
      for (const target of [o.davi, o.eva, o.fabio]) {
        expect(await fichaComMediana(t, o.ana, o, target)).toMatchObject({ median, medianTruncated: false });
      }
      const own = await fichaComMediana(t, o.davi, o, o.davi);
      expect(own.median).toEqual({ open: 1, stalled: 0, noContact: 0, noFirstReply: 0, waiting: 0, overdueTasks: 0 });
      expect(own.medianTruncated).toBe(false);
    }
    const t = convexTest(schema, modules);
    const small = await seedOrg(t);
    const um = await addMember(t, small, "Um", "agent");
    await addMember(t, small, "Dois", "agent");
    const chefe = await addMember(t, small, "Chefe", "manager");
    expect(await fichaComMediana(t, chefe, small, um)).toMatchObject({ median: null, medianTruncated: false });
    await addMember(t, small, "Três", "agent");
    expect((await fichaComMediana(t, chefe, small, um)).median).toMatchObject({ people: 3 });
    expect(await fichaComMediana(t, um, small, um)).toMatchObject({ median: null, medianTruncated: false });
    // 5 pessoas ativas, mas só 4 aparecem na equipe (o gestor não atende): ainda não.
    await addMember(t, small, "Quatro", "agent");
    expect(await fichaComMediana(t, um, small, um)).toMatchObject({ median: null, medianTruncated: false });
  });

  test("mediana na ficha: conta que não cabe na leitura devolve null com aviso", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < TEAM_LEADS_CAP; i++) await ctx.db.insert("leads", leadDoc(o));
    });
    const seen = await fichaComMediana(t, o.ana, o, o.davi);
    expect([seen.median, seen.medianTruncated, seen.truncated]).toEqual([null, true, NOT_CUT]);
  });

  test("sem primeira mensagem: medido só com o registro de atribuição ligado para a conta", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const measured = async () =>
      (await Promise.all([team(t, o.ana, o), ficha(t, o.davi, o, o.davi), list(t, o.davi, o, o.davi.memberId, "no_first_reply")])).map((x) => x.noFirstReplyMeasured);
    vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", "");
    expect(await measured()).toEqual([false, false, false]);
    vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", `orgs:${o.organizationId}`);
    expect(await measured()).toEqual([true, true, true]);
  });

  test("número de 5 admins é compartilhado; admin com lead aparece", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const admins = [];
    for (const n of ["A", "B", "C", "D", "E"]) admins.push(await addMember(t, org, n, "admin"));
    const solo = await addMember(t, org, "Solo", "admin");
    await addLead(t, org, { channelConfigId: await addNumber(t, org, admins) });
    await addLead(t, org, { assignedTo: solo.memberId });
    const snap = await team(t, admins[0], org);
    expect(rowOf(snap, "shared").open).toBe(1);
    expect(rowOf(snap, solo.memberId).open).toBe(1);
  });

  test("ficam de fora: arquivado, fechado, etapa final sem carimbo, fora do comercial, grupo e conversa arquivada", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const mine = { assignedTo: davi.memberId };
    const ok = await addLead(t, org, { ...mine, contactId: await addContact(t, org, "customer") });
    await addLead(t, org, { ...mine, contactId: await addContact(t, org) });
    const archived = await addLead(t, org, { ...mine, archivedAt: NOW - DAY });
    await addLead(t, org, { ...mine, closedAt: NOW - DAY, stageId: org.perdido });
    await addLead(t, org, { ...mine, stageId: org.ganho });
    for (const relation of ["personal", "team", "supplier", "partner", "automated"] as const) {
      await addLead(t, org, { ...mine, contactId: await addContact(t, org, relation) });
    }
    await addWait(t, org, archived, HOUR);
    await addWait(t, org, ok, HOUR, { archivedAt: NOW });
    await addWait(t, org, ok, HOUR, { contactRelation: "supplier" });
    await addWait(t, org, ok, HOUR, { kind: "group", leadId: undefined });
    const snap = await team(t, chefe, org);
    const row = rowOf(snap, davi.memberId);
    expect(row).toMatchObject({ open: 2, waiting: { count: 0, olderThanWindow: 0 } });
    expect((await ficha(t, chefe, org, davi)).member).toEqual(row);
    await expectListsMatch(t, chefe, org, davi.memberId, row);
  });

  test("sem contato: a IA conta como contato e lead sem mensagem não entra; parado são 7 dias fixos", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    await addLead(t, org, { lastHumanMessageAt: NOW - 30 * DAY, lastAiMessageAt: NOW - DAY, lastTeamContactAt: NOW - DAY });
    await addLead(t, org, { lastActivityAt: NOW - 30 * DAY, stageEnteredAt: undefined });
    await addLead(t, org, { stageEnteredAt: NOW - 7 * DAY });
    await addLead(t, org, { stageId: org.curto, stageEnteredAt: NOW - 3 * DAY });
    expect((await team(t, chefe, org)).totals).toMatchObject({ noContact: 0, stalled: 1 });
    // O prazo da etapa vale só para "sem contato".
    await addLead(t, org, { stageId: org.curto, lastTeamContactAt: NOW - 3 * DAY });
    await addLead(t, org, { stageId: org.novo, lastTeamContactAt: NOW - 3 * DAY });
    expect((await team(t, chefe, org)).totals).toMatchObject({ noContact: 1, stalled: 1 });
  });

  test.each(["archivedAt", "deletionStartedAt"] as const)("lead de funil com %s não conta; a conversa esperando conta", async (field) => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    await t.run((ctx) => ctx.db.patch(o.boardId, { [field]: NOW - DAY }));
    const snap = await team(t, o.ana, o);
    expect(snap.totals).toMatchObject({ open: 0, stalled: 0, noContact: 0, byStage: [], openValue: [], waiting: { count: 8 } });
    const row = rowOf(snap, o.davi.memberId);
    expect((await ficha(t, o.ana, o, o.davi)).member).toEqual(row);
    await expectListsMatch(t, o.ana, o, o.davi.memberId, row);
  });

  test("waitingMeasured acompanha METRICS_ROLLUP da conta", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const measured = async () =>
      (await Promise.all([team(t, o.ana, o), ficha(t, o.ana, o, o.davi), list(t, o.ana, o, "all", "waiting")])).map((x) => x.waitingMeasured);
    expect(await measured()).toEqual([true, true, true]);
    vi.stubEnv("METRICS_ROLLUP", `except:${o.organizationId}`);
    expect(await measured()).toEqual([false, false, false]);
  });

  test("faixas da régua: 5 min, 30 min, 2 h e 48 h exatos, e espera depois do minuto de referência", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const lead = await addLead(t, org);
    for (const ago of [-30_000, 5 * MIN, 30 * MIN, 2 * HOUR, 48 * HOUR, 48 * HOUR + 1]) await addWait(t, org, lead, ago);
    const { waiting } = (await team(t, chefe, org)).totals;
    expect(waiting).toMatchObject({ count: 5, under5min: 1, under30min: 1, under2h: 1, over2h: 2, olderThanWindow: 1 });
  });

  test("sem primeira mensagem: lead atribuído com o registro ligado conta na linha, na ficha e na lista até a pessoa responder", async () => {
    vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", "on");
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW - HOUR);
      const t = trackT(convexTest(schema, modules));
      const org = await seedOrg(t);
      const chefe = await addMember(t, org, "Chefe", "admin");
      const davi = await addMember(t, org, "Davi", "agent");
      const leadId = await addLead(t, org, { contactId: await addContact(t, org) });
      const conversationId = await t.run((ctx) =>
        ctx.db.insert("conversations", { organizationId: org.organizationId, leadId, channel: "webchat", status: "active", messageCount: 0, createdAt: 0, updatedAt: 0 }),
      );
      const everywhere = async () => {
        const snap = await team(t, chefe, org);
        const page = await list(t, davi, org, davi.memberId, "no_first_reply");
        expect(page.items.length).toBe(page.total);
        return [rowOf(snap, davi.memberId).noFirstReply, (await ficha(t, davi, org, davi)).member.noFirstReply, page.total, snap.needsYou.noFirstReply];
      };
      expect(await everywhere()).toEqual([0, 0, 0, 0]);
      await as(t, chefe).mutation(api.leads.assignLead, { leadId, assignedTo: davi.memberId });
      expect(await everywhere()).toEqual([1, 1, 1, 1]);
      await as(t, davi).mutation(api.conversations.sendMessage, { conversationId, content: "Bom dia" });
      expect(await everywhere()).toEqual([0, 0, 0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("outra conta não entra em número nenhum", async () => {
    const t = convexTest(schema, modules);
    const a = await seedFull(t);
    const before = await team(t, a.ana, a);
    await seedFull(t);
    expect(await team(t, a.ana, a)).toEqual(before);
  });
});

describe("tetos", () => {
  test("2.501 leads abertos: truncated", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    await t.run(async (ctx) => {
      for (let i = 0; i < TEAM_LEADS_CAP; i++) await ctx.db.insert("leads", leadDoc(org));
    });
    let snap = await team(t, chefe, org);
    expect([snap.totals.open, snap.truncated.leads]).toEqual([2500, false]);
    await addLead(t, org);
    snap = await team(t, chefe, org);
    expect([snap.totals.open, snap.truncated.leads]).toEqual([2500, true]);
    expect((await list(t, chefe, org, "none", "open")).truncated).toBe(true);
  });

  test("mais de 1.000 fechados no histórico não escondem os abertos antigos da ficha", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const number = await addNumber(t, org, [davi]);
    for (const extra of [{ assignedTo: davi.memberId }, { channelConfigId: number }]) {
      for (let i = 0; i < 2; i++) await addLead(t, org, { ...extra, stageEnteredAt: NOW - 90 * DAY, lastActivityAt: NOW - 90 * DAY });
    }
    await t.run(async (ctx) => {
      for (let i = 0; i <= MEMBER_LEADS_CAP; i++) {
        const gone = i % 2 === 0 ? { closedAt: NOW - DAY } : { archivedAt: NOW - DAY };
        await ctx.db.insert("leads", leadDoc(org, { assignedTo: davi.memberId, ...gone }));
        await ctx.db.insert("leads", leadDoc(org, { channelConfigId: number, closedAt: NOW - DAY }));
      }
    });
    const snap = await team(t, chefe, org);
    const row = rowOf(snap, davi.memberId);
    expect(row).toMatchObject({ open: 4, viaNumber: 2, stalled: 4 });
    const f = await ficha(t, chefe, org, davi);
    expect(f.member).toEqual(row);
    expect([snap.truncated, f.truncated]).toEqual([NOT_CUT, NOT_CUT]);
    expect((await list(t, chefe, org, davi.memberId, "open")).truncated).toBe(false);
    await expectListsMatch(t, chefe, org, davi.memberId, row);
  });

  test("leads atribuídos e do próprio número não gastam o teto duas vezes", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const robo = await addMember(t, org, "Robo", "ai");
    const channelConfigId = await addNumber(t, org, [davi]);
    const withAi = 100;
    await t.run(async (ctx) => {
      // Os da IA primeiro: são os mais antigos, os que o teto cortaria.
      for (let i = 0; i < withAi; i++) await ctx.db.insert("leads", leadDoc(org, { channelConfigId, assignedTo: robo.memberId }));
      for (let i = withAi; i < MEMBER_NUMBER_LEADS_CAP; i++) {
        await ctx.db.insert("leads", leadDoc(org, { channelConfigId, assignedTo: davi.memberId }));
      }
    });
    const snap = await team(t, chefe, org);
    const row = rowOf(snap, davi.memberId);
    expect(row).toMatchObject({ open: MEMBER_NUMBER_LEADS_CAP, withAi, viaNumber: withAi });
    const f = await ficha(t, chefe, org, davi);
    expect(f.member).toEqual(row);
    expect(f.truncated).toEqual(NOT_CUT);
    expect(await list(t, chefe, org, davi.memberId, "open")).toMatchObject({ total: row.open, truncated: false });

    // Um a mais no número passa do teto dele: a ficha avisa.
    await addLead(t, org, { channelConfigId, assignedTo: davi.memberId });
    expect((await ficha(t, chefe, org, davi)).truncated).toEqual({ ...NOT_CUT, leads: true });
  });

  test("lead de hóspede ou fornecedor não é aberto, mas a conversa dele esperando conta", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    await addLead(t, org, { assignedTo: davi.memberId, contactKind: "lead" });
    await addLead(t, org, { assignedTo: davi.memberId, contactKind: "supplier" });
    const guest = await addLead(t, org, { assignedTo: davi.memberId, contactKind: "guest" });
    await t.run((ctx) =>
      ctx.db.insert("conversations", {
        organizationId: org.organizationId, leadId: guest, channel: "whatsapp", status: "active", messageCount: 1, contactKind: "guest",
        awaitingReplySince: NOW - 60_000, createdAt: NOW, updatedAt: NOW,
      }),
    );
    const row = rowOf(await team(t, chefe, org), davi.memberId);
    expect(row).toMatchObject({ open: 1, waiting: { count: 1 } });
    expect((await ficha(t, chefe, org, davi)).member).toEqual(row);
    expect((await list(t, chefe, org, davi.memberId, "open")).total).toBe(1);
  });

  test("ficha com mais de 1.000 contatos confere o tipo pelo índice, como a equipe", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    const channelConfigId = await addNumber(t, org, [davi]);
    const half = CONTACTS_BY_ID_CAP / 2 + 1;
    await t.run(async (ctx) => {
      for (const mine of [{ assignedTo: davi.memberId }, { channelConfigId }]) {
        for (let i = 0; i < half; i++) {
          const contactId = await ctx.db.insert("contacts", {
            organizationId: org.organizationId, tags: [], ...(i === 0 ? { relation: "supplier" as const } : {}), createdAt: 0, updatedAt: 0,
          });
          await ctx.db.insert("leads", leadDoc(org, { ...mine, contactId }));
        }
      }
    });
    const row = rowOf(await team(t, chefe, org), davi.memberId);
    expect(row.open).toBe(2 * half - 2);
    const f = await ficha(t, chefe, org, davi);
    expect(f.member).toEqual(row);
    expect(f.truncated).toEqual(NOT_CUT);

    // Mais de 300 fora do comercial: nenhuma das duas consegue conferir tudo, e as duas avisam com o mesmo número.
    await t.run(async (ctx) => {
      for (let i = 0; i < OFF_BUSINESS_CAP; i++) {
        await ctx.db.insert("contacts", { organizationId: org.organizationId, tags: [], relation: "supplier", createdAt: 0, updatedAt: 0 });
      }
    });
    const cutTeam = await team(t, chefe, org);
    const cutFicha = await ficha(t, chefe, org, davi);
    expect(cutTeam.truncated.contacts && cutFicha.truncated.contacts).toBe(true);
    expect(cutFicha.member).toEqual(rowOf(cutTeam, davi.memberId));
  });

  test("muitos contatos fora do comercial: confere por id; acima do teto, truncated.contacts", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    // O mais antigo: fica além do que o índice por tipo devolve.
    await addLead(t, org, { assignedTo: davi.memberId, contactId: await addContact(t, org, "personal") });
    await addLead(t, org, { assignedTo: davi.memberId, contactId: await addContact(t, org) });
    await t.run(async (ctx) => {
      for (let i = 0; i < OFF_BUSINESS_CAP; i++) {
        await ctx.db.insert("contacts", { organizationId: org.organizationId, tags: [], relation: "personal", createdAt: 0, updatedAt: 0 });
      }
    });
    let snap = await team(t, chefe, org);
    expect(rowOf(snap, davi.memberId).open).toBe(1);
    expect(snap.truncated).toEqual(NOT_CUT);
    expect((await ficha(t, chefe, org, davi)).member).toEqual(rowOf(snap, davi.memberId));

    await t.run(async (ctx) => {
      for (let i = 0; i < CONTACTS_BY_ID_CAP; i++) {
        const contactId = await ctx.db.insert("contacts", { organizationId: org.organizationId, tags: [], createdAt: 0, updatedAt: 0 });
        await ctx.db.insert("leads", leadDoc(org, { contactId }));
      }
    });
    snap = await team(t, chefe, org);
    expect(snap.truncated).toEqual({ ...NOT_CUT, contacts: true });
    expect((await list(t, chefe, org, "none", "open")).truncated).toBe(true);
    expect((await list(t, chefe, org, "none", "waiting")).truncated).toBe(false);
  });

  test("mais de 200 membros: truncated.people, não leads", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    for (let i = 0; i < MEMBERS_CAP; i++) await addMember(t, org, `P${i}`, "agent");
    expect((await team(t, chefe, org)).truncated).toMatchObject({ leads: false, people: true });
    expect((await ficha(t, chefe, org, chefe)).truncated).toMatchObject({ leads: false, people: true });
  });

  test("tarefas acima do teto por status: a linha e a ficha avisam", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    const davi = await addMember(t, org, "Davi", "agent");
    for (let i = 0; i <= TASKS_PER_STATUS_CAP; i++) await addTask(t, org, chefe, davi.memberId);
    const snap = await team(t, chefe, org);
    const row = rowOf(snap, davi.memberId);
    expect(row).toMatchObject({ overdueTasks: TASKS_PER_STATUS_CAP, overdueTasksTruncated: true });
    expect(snap.truncated.tasks).toBe(true);
    expect(snap.totals.overdueTasksTruncated).toBe(true);
    const f = await ficha(t, chefe, org, davi);
    expect(f.member).toEqual(row);
    expect(f.truncated.tasks).toBe(true);
    for (const key of [davi.memberId, "all"]) {
      const first = await tasks(t, chefe, org, key);
      expect(first).toMatchObject({ total: TASKS_PER_STATUS_CAP, truncated: true, nextCursor: null });
    }
    // Segundo status: passa de uma página.
    for (let i = 0; i < 3; i++) await addTask(t, org, chefe, davi.memberId, { status: "in_progress", dueDate: NOW - i - 1 });
    const first = await tasks(t, davi, org, davi.memberId);
    expect(first.items.length).toBe(MEMBER_TASKS_PAGE);
    const second = await tasks(t, davi, org, davi.memberId, first.nextCursor);
    expect(second.items.map((i) => i.dueDate)).toEqual([NOW - 3, NOW - 2, NOW - 1]);
    expect(second.nextCursor).toBeNull();
  });

  test("lista paginada percorre tudo uma vez, inclusive com empates", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const davi = await addMember(t, org, "Davi", "agent");
    const size = MEMBER_LEADS_PAGE * 2 + 1;
    await t.run(async (ctx) => {
      for (let i = 0; i < size; i++) await ctx.db.insert("leads", leadDoc(org, { assignedTo: davi.memberId }));
    });
    const seen = new Set<string>();
    const pages: number[] = [];
    let cursor: string | null = null;
    do {
      const page: FunctionReturnType<typeof api.team.getMemberLeads> = await list(t, davi, org, davi.memberId, "open", undefined, cursor);
      expect(page.total).toBe(size);
      pages.push(page.items.length);
      page.items.forEach((i) => seen.add(i.leadId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages).toEqual([200, 200, 1]);
    expect(seen.size).toBe(size);
    await expect(list(t, davi, org, davi.memberId, "open", undefined, "lixo")).rejects.toThrow(/Página inválida/);
  });
});

describe("acesso", () => {
  const OWN = /própria ficha/;
  const TEAM_ONLY = /Só a gestão/;

  test("admin e gerente: equipe, qualquer ficha e qualquer lista", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    for (const who of [o.ana, o.caio]) {
      expect((await team(t, who, o)).access).toBe("team");
      expect(await ficha(t, who, o, o.davi)).toMatchObject({ access: "team", isSelf: false });
      expect((await list(t, who, o, o.davi.memberId, "open")).total).toBe(4);
      expect((await list(t, who, o, "none", "open")).total).toBe(2);
    }
    // Quem saiu da equipe continua com ficha; a IA não tem.
    await expect(tasks(t, o.ana, o, o.robo.memberId)).rejects.toThrow(/só para pessoas/);
    expect((await ficha(t, o.ana, o, o.fabio)).member.kind).toBe("removed");
    await expect(ficha(t, o.ana, o, o.robo)).rejects.toThrow(/só para pessoas/);
    await expect(list(t, o.ana, o, o.robo.memberId, "open")).rejects.toThrow(/só para pessoas/);
  });

  test.each([false, true])("atendente vê só a própria ficha (carteira ligada: %s)", async (memberScope) => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t, { memberScope });
    const row = rowOf(await team(t, o.ana, o), o.davi.memberId);
    const own = await ficha(t, o.davi, o, o.davi);
    expect(own).toMatchObject({ access: "self", isSelf: true });
    expect(own.member).toEqual(row);
    await expectListsMatch(t, o.davi, o, o.davi.memberId, row);

    await expect(team(t, o.davi, o)).rejects.toThrow(TEAM_ONLY);
    await expect(ficha(t, o.davi, o, o.eva)).rejects.toThrow(OWN);
    await expect(ficha(t, o.davi, o, o.ana)).rejects.toThrow(OWN);
    for (const key of [o.eva.memberId, "all", "none", "shared", "ai"]) {
      await expect(list(t, o.davi, o, key, "open"), key).rejects.toThrow(OWN);
      await expect(tasks(t, o.davi, o, key), key).rejects.toThrow(OWN);
    }
  });

  test("tarefa delegada: com a carteira ligada, lead e contato de colega saem null", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t, { memberScope: true });
    const contactId = await addContact(t, o);
    const leadOf = (m: Member) => addLead(t, o, { title: "Apartamento", assignedTo: m.memberId, contactId });
    const theirs = await leadOf(o.eva);
    const taskId = await addTask(t, o, o.ana, o.davi.memberId, { leadId: theirs, contactId });
    const find = async (who: Member) => (await tasks(t, who, o, o.davi.memberId)).items.find((i) => i.taskId === taskId);
    expect(await find(o.ana)).toMatchObject({ leadId: theirs, leadTitle: "Apartamento", contactId, contactName: "Contato", assigneeName: "Davi" });
    expect(await find(o.davi)).toMatchObject({ title: "Tarefa", leadId: null, leadTitle: null, contactId: null, contactName: null });
  });

  test("gerente sem reports cai para a própria ficha", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const gil = await addMember(t, o, "Gil", "manager", { permissions: { ...DEFAULT_PERMISSIONS.manager, reports: "none" } });
    await expect(team(t, gil, o)).rejects.toThrow(TEAM_ONLY);
    expect((await ficha(t, gil, o, gil)).access).toBe("self");
    await expect(list(t, gil, o, "all", "open")).rejects.toThrow(OWN);
  });

  test("IA, removido e membro de outra conta: todas recusam", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const other = await seedFull(t);
    for (const [who, error] of [[o.robo, TEAM_ONLY], [o.fabio, /Not authorized/], [other.ana, /Not authorized/]] as const) {
      await expect(team(t, who, o)).rejects.toThrow(error);
      await expect(ficha(t, who, o, who)).rejects.toThrow(error);
      await expect(ficha(t, who, o, o.davi)).rejects.toThrow(error);
      await expect(list(t, who, o, o.davi.memberId, "open")).rejects.toThrow(error);
      await expect(list(t, who, o, "all", "open")).rejects.toThrow(error);
      await expect(tasks(t, who, o, o.davi.memberId)).rejects.toThrow(error);
      await expect(tasks(t, who, o, "all")).rejects.toThrow(error);
    }
  });

  test("gestor pedindo pessoa de outra conta: erro", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const other = await seedFull(t);
    await expect(ficha(t, o.ana, o, other.davi)).rejects.toThrow(/Pessoa não encontrada/);
    await expect(list(t, o.ana, o, other.davi.memberId, "open")).rejects.toThrow(/Pessoa não encontrada/);
    await expect(tasks(t, o.ana, o, other.davi.memberId)).rejects.toThrow(/Pessoa não encontrada/);
    await expect(list(t, o.ana, o, "qualquer", "open")).rejects.toThrow(/Pessoa não encontrada/);
  });

  test("env desligada recusa antes da autenticação; orgs:<id> liga só a conta listada", async () => {
    const t = convexTest(schema, modules);
    const a = await seedFull(t);
    const b = await seedFull(t);
    const calls = (client: Pick<T, "query">, o: typeof a) => [
      client.query(api.team.getTeamSnapshot, { organizationId: o.organizationId, now: NOW }),
      client.query(api.team.getMemberSnapshot, { organizationId: o.organizationId, memberId: o.davi.memberId, now: NOW }),
      client.query(api.team.getMemberLeads, { organizationId: o.organizationId, memberKey: "all", bucket: "open", now: NOW }),
      client.query(api.team.getMemberTasks, { organizationId: o.organizationId, memberKey: "all", now: NOW }),
    ];
    vi.stubEnv("REPORTS_V2", "");
    // Sem identidade: se algo fosse lido antes da env, o erro seria "Not authenticated".
    for (const call of [...calls(t, a), ...calls(as(t, a.ana), a)]) await expect(call).rejects.toThrow(/não estão ligados/);

    vi.stubEnv("REPORTS_V2", `orgs:${a.organizationId}`);
    for (const call of calls(as(t, a.ana), a)) await expect(call).resolves.toMatchObject({ access: "team" });
    for (const call of calls(as(t, b.ana), b)) await expect(call).rejects.toThrow(/não estão ligados/);
  });

  test("now implausível e etapa ausente são recusados", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    for (const now of [0, NOW + 1, NOW + 0.5, NaN, Infinity, Date.UTC(2200, 0, 1)]) {
      await expect(team(t, o.ana, o, now), String(now)).rejects.toThrow(/Horário de referência/);
    }
    await expect(list(t, o.ana, o, "all", "stage")).rejects.toThrow(/Informe a etapa/);
  });
});

// ── Pelos seus campos ───────────────────────────────────────────────────────

describe("campos da ficha", () => {
  const campos = (t: T, who: Member, org: Org, target: Member) =>
    as(t, who).query(api.team.getMemberFields, { organizationId: org.organizationId, memberId: target.memberId, now: NOW });
  const byField = (t: T, who: Member, org: Org, memberKey: string, fieldKey?: string, fieldGroup?: string) =>
    as(t, who).query(api.team.getMemberLeads, { organizationId: org.organizationId, memberKey, bucket: "field", fieldKey, fieldGroup, now: NOW });
  const addField = (t: T, org: Org, key: string, extra: Partial<Doc<"fieldDefinitions">> = {}) =>
    t.run((ctx) =>
      ctx.db.insert("fieldDefinitions", {
        organizationId: org.organizationId, name: key, key, type: "select", entityType: "lead", isRequired: false, order: 0, createdAt: 0, ...extra,
      }),
    );
  type Fields = FunctionReturnType<typeof api.team.getMemberFields>;
  const counts = (r: Fields, key: string) => Object.fromEntries(r.fields.find((f) => f.key === key)!.groups.map((g) => [g.key, g.count]));

  /** A conta cheia com "imovel" (3 opções) e os leads do Davi: 2 casas, 1 valor antigo e 1 vazio. */
  async function seedFields(t: T, opts: { memberScope?: boolean } = {}) {
    const o = await seedFull(t, opts);
    await addField(t, o, "imovel", { name: "Tipo de imóvel", options: ["Casa", "Terreno", "Apartamento"], order: 1 });
    await t.run(async (ctx) => {
      const values = ["Casa", " Casa ", "Chácara", ""];
      for (const lead of await ctx.db.query("leads").collect()) {
        const mine = lead.assignedTo === o.davi.memberId || (lead.channelConfigId === o.daviNumber && lead.assignedTo !== o.eva.memberId);
        await ctx.db.patch(lead._id, { customFields: { imovel: mine ? values.pop() : "Terreno" } });
      }
    });
    return o;
  }

  test("divide os abertos da pessoa, a soma é o total e cada grupo abre a lista do mesmo tamanho", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFields(t);
    const res = await campos(t, o.ana, o, o.davi);
    expect(returnsMismatch(memberFieldsReturns, res)).toBeNull();
    expect(res).toMatchObject({ access: "team", now: NOW, total: 4, moreFields: false, truncated: false });
    // Opção sem ninguém ("Terreno", "Apartamento") não vem.
    expect(res.fields).toEqual([
      {
        key: "imovel",
        name: "Tipo de imóvel",
        groups: [
          { key: "opt:Casa", kind: "option", label: "Casa", count: 2 },
          { key: "other", kind: "other", label: null, count: 1 },
          { key: "empty", kind: "empty", label: null, count: 1 },
        ],
      },
    ]);
    expect(res.total).toBe((await ficha(t, o.ana, o, o.davi)).member.open);
    for (const g of res.fields[0].groups) {
      const page = await byField(t, o.ana, o, o.davi.memberId, "imovel", g.key);
      expect(returnsMismatch(memberLeadsReturns, page)).toBeNull();
      expect([page.total, page.items.length, page.fieldName], g.key).toEqual([g.count, g.count, "Tipo de imóvel"]);
    }
    expect((await byField(t, o.ana, o, o.davi.memberId, "imovel", "opt:Terreno")).total).toBe(0);
    expect((await list(t, o.ana, o, o.davi.memberId, "open")).fieldName).toBeUndefined();
  });

  test("só seleção simples de lead, na ordem do cadastro; chave repetida vale a primeira", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const other = await seedFull(t);
    expect(await campos(t, o.ana, o, o.davi)).toMatchObject({ total: null, fields: [], truncated: false });
    for (const type of ["text", "number", "boolean", "date", "multiselect"] as const) await addField(t, o, type, { type });
    await addField(t, o, "contato", { entityType: "contact" });
    await addField(t, other, "alheio");
    expect(await campos(t, o.ana, o, o.davi)).toMatchObject({ total: null, fields: [] });
    await addField(t, o, "b", { order: 2, entityType: undefined });
    await addField(t, o, "a", { order: 1 });
    await addField(t, o, "a", { order: 0, name: "repetida", entityType: undefined });
    await addField(t, o, "text", { order: 0 });
    const res = await campos(t, o.ana, o, o.davi);
    expect(res.fields.map((f) => f.name)).toEqual(["a", "b"]);
    expect(counts(res, "a")).toEqual({ empty: 4 });
    for (const key of ["a", "b"]) expect((await byField(t, o.ana, o, o.davi.memberId, key, "empty")).total).toBe(4);
    for (const key of ["text", "contato", "alheio", "nenhum"]) {
      await expect(byField(t, o.ana, o, o.davi.memberId, key, "empty"), key).rejects.toThrow(/campo de seleção|não encontrado/);
    }
    for (let i = 0; i < SELECT_FIELDS_CAP; i++) await addField(t, o, `f${i}`, { order: 10 + i });
    const many = await campos(t, o.ana, o, o.davi);
    expect([many.fields.length, many.moreFields]).toEqual([SELECT_FIELDS_CAP, true]);
  });

  test.each([false, true])("a própria pessoa vê o mesmo que a gestão; ficha de colega é erro (carteira ligada: %s)", async (memberScope) => {
    const t = convexTest(schema, modules);
    const o = await seedFields(t, { memberScope });
    const seen = await campos(t, o.ana, o, o.davi);
    // O lead da Eva que chegou pelo número do Davi não entra em nenhuma das duas leituras.
    expect(await campos(t, o.davi, o, o.davi)).toEqual({ ...seen, access: "self" });
    expect((await byField(t, o.davi, o, o.davi.memberId, "imovel", "opt:Casa")).total).toBe(2);
    expect((await byField(t, o.davi, o, o.davi.memberId, "imovel", "opt:Terreno")).items).toEqual([]);
    await expect(campos(t, o.davi, o, o.eva)).rejects.toThrow(/própria ficha/);
    await expect(byField(t, o.davi, o, o.eva.memberId, "imovel", "opt:Terreno")).rejects.toThrow(/própria ficha/);
    await expect(byField(t, o.davi, o, "all", "imovel", "opt:Terreno")).rejects.toThrow(/própria ficha/);
  });

  test("IA, removido, outra conta e alvo de outra conta são recusados; quem saiu tem ficha", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFields(t);
    const other = await seedFull(t);
    await expect(campos(t, o.robo, o, o.davi)).rejects.toThrow(/Só a gestão/);
    await expect(campos(t, o.fabio, o, o.fabio)).rejects.toThrow(/Not authorized/);
    await expect(campos(t, other.ana, o, o.davi)).rejects.toThrow(/Not authorized/);
    await expect(campos(t, o.ana, o, other.davi)).rejects.toThrow(/Pessoa não encontrada/);
    await expect(campos(t, o.ana, o, o.robo)).rejects.toThrow(/só para pessoas/);
    expect(counts(await campos(t, o.ana, o, o.fabio), "imovel")).toEqual({ "opt:Terreno": 1 });
  });

  test("env desligada recusa antes de qualquer leitura; sem campo ou opção, a lista recusa", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFields(t);
    await expect(byField(t, o.ana, o, o.davi.memberId)).rejects.toThrow(/Informe o campo/);
    await expect(byField(t, o.ana, o, o.davi.memberId, "imovel")).rejects.toThrow(/Informe o campo/);
    vi.stubEnv("REPORTS_V2", "");
    // Sem identidade: se algo fosse lido antes da env, o erro seria "Not authenticated".
    const args = { organizationId: o.organizationId, memberId: o.davi.memberId, now: NOW };
    await expect(t.query(api.team.getMemberFields, args)).rejects.toThrow(/não estão ligados/);
    await expect(campos(t, o.ana, o, o.davi)).rejects.toThrow(/não estão ligados/);
  });

  test("leitura cortada: avisa, e o número continua igual ao da lista", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seedFields(t);
    await t.run(async (ctx) => {
      for (let i = 0; i <= MEMBER_LEADS_CAP; i++) {
        await ctx.db.insert("leads", leadDoc(o, { assignedTo: o.caio.memberId, customFields: { imovel: i % 2 ? "Casa" : "" } }));
      }
    });
    const res = await campos(t, o.ana, o, o.caio);
    expect([res.total, res.truncated]).toEqual([MEMBER_LEADS_CAP, true]);
    for (const g of res.fields[0].groups) {
      expect(await byField(t, o.ana, o, o.caio.memberId, "imovel", g.key)).toMatchObject({ total: g.count, truncated: true });
    }
  });
});

// ── Paridade com `returns` (o convex-test não valida) ───────────────────────

test("o retorno das consultas cabe no validador, sem campo a mais", async () => {
  const t = convexTest(schema, modules);
  const o = await seedFull(t);
  const check = (validator: unknown, value: unknown) => expect(returnsMismatch(validator, value)).toBeNull();
  const snap = await team(t, o.ana, o);
  expect(snap.median).not.toBeNull();
  check(teamSnapshotReturns, snap);
  check(memberSnapshotReturns, await ficha(t, o.davi, o, o.davi));
  check(memberSnapshotReturns, await ficha(t, o.ana, o, o.davi));
  check(memberLeadsReturns, await list(t, o.ana, o, "all", "open"));
  check(memberLeadsReturns, await list(t, o.ana, o, "all", "waiting"));
  check(memberTasksReturns, await tasks(t, o.ana, o, "all"));
  expect(returnsMismatch(teamSnapshotReturns, { ...snap, extra: 1 })).toMatch(/campo a mais/);
});

test("opsTeam:internalMeasureLeadSize mede os abertos (ou o escopo pedido) da conta e não devolve dado do lead", async () => {
  const t = convexTest(schema, modules);
  const org = await seedOrg(t);
  const other = await seedOrg(t);
  const measure = (args: { cursor?: string | null; sample?: number; scope?: "open" | "closed" | "all" } = {}) =>
    t.query(internal.opsTeam.internalMeasureLeadSize, { organizationId: org.organizationId, ...args });
  expect(await measure()).toEqual({ count: 0, avgBytes: 0, p95Bytes: 0, isDone: true, nextCursor: null });
  for (let i = 0; i < 3; i++) await addLead(t, org);
  await addLead(t, org, { title: "x".repeat(10_000) });
  await addLead(t, org, { closedAt: NOW });
  await addLead(t, other);
  const all = await measure();
  expect(Object.keys(all).sort()).toEqual(["avgBytes", "count", "isDone", "nextCursor", "p95Bytes"]);
  expect(all.count).toBe(4);
  expect(all.p95Bytes).toBeGreaterThan(10_000);
  expect(all.avgBytes).toBeLessThan(all.p95Bytes);
  const first = await measure({ sample: 3 });
  expect([first.count, first.isDone]).toEqual([3, false]);
  expect((await measure({ sample: 3, cursor: first.nextCursor })).count).toBe(1);
  await addLead(t, org, { archivedAt: NOW });
  const counts = [];
  for (const scope of ["open", "closed", "all"] as const) counts.push((await measure({ scope })).count);
  expect(counts).toEqual([4, 1, 6]);
  await expect(measure({ sample: 501 })).rejects.toThrow(/sample/);
});
