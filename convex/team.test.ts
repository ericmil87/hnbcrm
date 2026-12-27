/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { SNAPSHOT_BUCKETS, type SnapshotBucket } from "./lib/teamSnapshot";
import { TASKS_PER_STATUS_CAP, TEAM_LEADS_CAP } from "./lib/teamSnapshotDb";
import { MEMBER_LEADS_PAGE, memberLeadsReturns, memberSnapshotReturns, teamSnapshotReturns } from "./team";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 15, 15, 0);

beforeEach(() => {
  vi.stubEnv("REPORTS_V2", "on");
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
const list = (t: T, who: Member, org: Org, memberKey: string, bucket: SnapshotBucket, stageId?: Id<"stages">, cursor: string | null = null) =>
  as(t, who).query(api.team.getMemberLeads, { organizationId: org.organizationId, memberKey, bucket, stageId, cursor, now: NOW });
type Team = FunctionReturnType<typeof api.team.getTeamSnapshot>;
type Row = Team["rows"][number];
type Counts = Team["totals"];
const rowOf = (snap: Team, key: string): Row => {
  const row = snap.rows.find((r) => r.key === key);
  if (!row) throw new Error(`sem linha ${key}`);
  return row;
};

const CARD: Record<Exclude<SnapshotBucket, "stage">, (r: Counts) => number> = {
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
    if (bucket === "stage") continue;
    expect(await listSize(t, who, org, key, bucket), `${key}/${bucket}`).toBe(CARD[bucket](counts));
  }
  for (const s of counts.byStage) {
    expect(await listSize(t, who, org, key, "stage", s.stageId), `${key}/etapa`).toBe(s.count);
  }
}

describe("contas", () => {
  test("números de cada linha", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const snap = await team(t, o.ana, o);
    expect(snap).toMatchObject({ access: "team", now: NOW, activePeople: 5 });
    expect(snap.truncated).toEqual({ leads: false, waiting: false, waitingOld: false, tasks: false });

    const davi = rowOf(snap, o.davi.memberId);
    expect(davi).toMatchObject({
      kind: "person", name: "Davi", role: "agent", open: 4, withAi: 1, viaNumber: 2, stalled: 2, noContact: 2, noFirstReply: 0, overdueTasks: 2,
      openValue: [{ currency: "BRL", total: 110.5 }, { currency: "USD", total: 50 }],
      waiting: { count: 3, under5min: 1, under30min: 1, under2h: 0, over2h: 1, longestSince: NOW - 3 * HOUR, olderThanWindow: 1 },
    });
    expect(davi.waiting.since).toEqual([NOW - 3 * HOUR, NOW - 10 * MIN, NOW - 2 * MIN]);
    // Etapa sem prazo próprio usa 7 dias: 3 dias não é parado. A espera do lead já ganho conta; o lead, não.
    expect(rowOf(snap, o.eva.memberId)).toMatchObject({ open: 1, viaNumber: 0, stalled: 0, overdueTasks: 1, waiting: { count: 2, under2h: 1, over2h: 1 } });
    expect(rowOf(snap, o.fabio.memberId)).toMatchObject({ kind: "removed", name: "Fabio", open: 1, waiting: { count: 1, under2h: 1 } });
    expect(rowOf(snap, "shared")).toMatchObject({ kind: "shared", memberId: null, name: null, open: 1, waiting: { under30min: 1 } });
    expect(rowOf(snap, "none")).toMatchObject({ open: 2, noContact: 1, stalled: 0, overdueTasks: 1, waiting: { over2h: 1 } });
    expect(rowOf(snap, "ai")).toMatchObject({ open: 1, withAi: 1, stalled: 1, overdueTasks: 1 });

    expect(snap.needsYou).toEqual({ unassigned: 2, waitingOver2h: 3, noFirstReply: 0, stalled: 3, overdueTasks: 5 });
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
    const contact = (relation?: Doc<"contacts">["relation"]) =>
      t.run((ctx) => ctx.db.insert("contacts", { organizationId: org.organizationId, firstName: "Contato", tags: [], relation, createdAt: 0, updatedAt: 0 }));
    const ok = await addLead(t, org, { ...mine, contactId: await contact("customer") });
    await addLead(t, org, { ...mine, contactId: await contact() });
    const archived = await addLead(t, org, { ...mine, archivedAt: NOW - DAY });
    await addLead(t, org, { ...mine, closedAt: NOW - DAY, stageId: org.perdido });
    await addLead(t, org, { ...mine, stageId: org.ganho });
    for (const relation of ["personal", "team", "supplier", "partner", "automated"] as const) {
      await addLead(t, org, { ...mine, contactId: await contact(relation) });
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

  test("sem contato: a IA conta como contato e lead sem mensagem não entra; parado usa o prazo da etapa", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const chefe = await addMember(t, org, "Chefe", "admin");
    await addLead(t, org, { lastHumanMessageAt: NOW - 30 * DAY, lastAiMessageAt: NOW - DAY, lastTeamContactAt: NOW - DAY });
    await addLead(t, org, { lastActivityAt: NOW - 30 * DAY, stageEnteredAt: undefined });
    await addLead(t, org, { stageEnteredAt: NOW - 7 * DAY });
    await addLead(t, org, { stageId: org.curto, stageEnteredAt: NOW - 2 * DAY - 1 });
    expect((await team(t, chefe, org)).totals).toMatchObject({ noContact: 0, stalled: 2 });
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
  });

  test("lista paginada percorre tudo uma vez, inclusive com empates", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const davi = await addMember(t, org, "Davi", "agent");
    const size = MEMBER_LEADS_PAGE * 2 + 1;
    for (let i = 0; i < size; i++) await addLead(t, org, { assignedTo: davi.memberId });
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
    expect(pages).toEqual([50, 50, 1]);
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
    }
  });

  test("gerente sem reports cai para a própria ficha", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const gil = await addMember(t, o, "Gil", "manager", { permissions: { ...DEFAULT_PERMISSIONS.manager, reports: "none" } });
    await expect(team(t, gil, o)).rejects.toThrow(TEAM_ONLY);
    expect((await ficha(t, gil, o, gil)).access).toBe("self");
    await expect(list(t, gil, o, "all", "open")).rejects.toThrow(OWN);
  });

  test("IA, removido e membro de outra conta: as três recusam", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const other = await seedFull(t);
    for (const [who, error] of [[o.robo, TEAM_ONLY], [o.fabio, /Not authorized/], [other.ana, /Not authorized/]] as const) {
      await expect(team(t, who, o)).rejects.toThrow(error);
      await expect(ficha(t, who, o, who)).rejects.toThrow(error);
      await expect(ficha(t, who, o, o.davi)).rejects.toThrow(error);
      await expect(list(t, who, o, o.davi.memberId, "open")).rejects.toThrow(error);
      await expect(list(t, who, o, "all", "open")).rejects.toThrow(error);
    }
  });

  test("gestor pedindo pessoa de outra conta: erro", async () => {
    const t = convexTest(schema, modules);
    const o = await seedFull(t);
    const other = await seedFull(t);
    await expect(ficha(t, o.ana, o, other.davi)).rejects.toThrow(/Pessoa não encontrada/);
    await expect(list(t, o.ana, o, other.davi.memberId, "open")).rejects.toThrow(/Pessoa não encontrada/);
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

// ── Paridade com `returns` (o convex-test não valida) ───────────────────────

type AnyValidator = {
  kind: string; isOptional?: string; value?: unknown;
  fields?: Record<string, AnyValidator>; element?: AnyValidator; members?: AnyValidator[];
};
function mismatch(validator: AnyValidator, value: unknown, at = "$"): string | null {
  switch (validator.kind) {
    case "object": {
      if (typeof value !== "object" || value === null) return `${at}: não é objeto`;
      const fields = validator.fields!;
      const extra = Object.keys(value).find((k) => !(k in fields));
      if (extra) return `${at}.${extra}: campo a mais`;
      for (const [k, f] of Object.entries(fields)) {
        const child = (value as Record<string, unknown>)[k];
        if (child === undefined && f.isOptional === "optional") continue;
        const bad = mismatch(f, child, `${at}.${k}`);
        if (bad) return bad;
      }
      return null;
    }
    case "array":
      if (!Array.isArray(value)) return `${at}: não é lista`;
      return value.map((x, i) => mismatch(validator.element!, x, `${at}[${i}]`)).find((x) => x !== null) ?? null;
    case "union":
      return validator.members!.some((m) => mismatch(m, value, at) === null) ? null : `${at}: fora da união`;
    case "literal":
      return value === validator.value ? null : `${at}: literal`;
    case "null":
      return value === null ? null : `${at}: não é null`;
    case "id":
    case "string":
      return typeof value === "string" ? null : `${at}: não é texto`;
    case "float64":
      return typeof value === "number" ? null : `${at}: não é número`;
    case "boolean":
      return typeof value === "boolean" ? null : `${at}: não é booleano`;
    default:
      return `${at}: tipo ${validator.kind} não previsto`;
  }
}

test("o retorno das três consultas cabe no validador, sem campo a mais", async () => {
  const t = convexTest(schema, modules);
  const o = await seedFull(t);
  const check = (validator: unknown, value: unknown) => expect(mismatch(validator as AnyValidator, value)).toBeNull();
  const snap = await team(t, o.ana, o);
  expect(snap.median).not.toBeNull();
  check(teamSnapshotReturns, snap);
  check(memberSnapshotReturns, await ficha(t, o.davi, o, o.davi));
  check(memberLeadsReturns, await list(t, o.ana, o, "all", "open"));
  check(memberLeadsReturns, await list(t, o.ana, o, "all", "waiting"));
  expect(mismatch(teamSnapshotReturns as unknown as AnyValidator, { ...snap, extra: 1 })).toMatch(/campo a mais/);
});
