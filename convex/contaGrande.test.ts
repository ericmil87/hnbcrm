/// <reference types="vite/client" />
/**
 * Conta grande de leads GORDOS (3.800 leads de ~8 KiB: campos personalizados e notas longas). Com os tetos só por
 * quantidade, estas consultas passavam dos 16 MiB do Convex e caíam com erro. Agora cada uma para pelo orçamento de
 * bytes (`lib/readBudget.ts`) e devolve o que coube, com `truncated`.
 *
 * O `convex-test` não impõe os 16 MiB: o que se confere aqui é o NOSSO contador (tamanho estimado de tudo o que a
 * execução leu pelos carregadores), que tem de ficar no alvo da consulta (8 MiB; 9 na foto e no período da equipe). Fora
 * dele: login, vínculo e o documento da conta.
 *
 * A terceira conta (`normal`) tem documentos do tamanho SUPOSTO nos cabeçalhos (lead de 2 KiB, tarefa de 1 KiB) e mais
 * deles que os tetos de quantidade: nela o corte por bytes não pode morder, cada consulta lê o teto de sempre.
 */
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { READ_TARGET_BYTES, estimateBytes, mib, newReadBudget, watchReadBudgets, type ReadBudget } from "./lib/readBudget";
import { PERIOD_ASSIGNMENTS_CAP, PERIOD_TARGET_BYTES } from "./lib/teamPeriodDb";
import { MEMBER_LEADS_CAP, MEMBER_PARTS_BYTES, SNAPSHOT_TARGET_BYTES, TEAM_LEADS_CAP, TEAM_PARTS_BYTES, loadTaskInput, loadTeamInput } from "./lib/teamSnapshotDb";
import { OUTCOME_LEADS_CAP, SPLIT_LEADS_CAP } from "./reports";
import { DUE_TASKS_CAP, OWN_TASKS_CAP, PERIOD_TASKS_CAP } from "./taskReports";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Terça, 15/12/2026, 12h em São Paulo. */
const NOW = Date.UTC(2026, 11, 15, 15, 0);
const LAST7 = { fromDay: "2026-12-09", toDay: "2026-12-15", now: NOW };
const OPEN = 2600;
const CLOSED = 1200;
const WAITING = 300;
/** Tarefas: abertas e vencidas do Davi, e concluídas no período. */
const TASKS_DUE = 1300;
const TASKS_DONE = 800;
/** Conta normal: abertos de 2 KiB, mais que todos os tetos de leads. */
const NORMAL_OPEN = 3100;
const PHOTO = SNAPSHOT_TARGET_BYTES;
const PERIOD = PERIOD_TARGET_BYTES;
/** O que uma leitura passa do alvo ao parar: o documento que estoura ou, por id, um bloco de 25 leads. */
const OVERSHOOT = mib(0.25);
const CONVEX_LIMIT = mib(16);

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/**
 * `fat`: leads e tarefas de ~8 KiB. `quiet`: os mesmos leads, todos abertos, sem responsável e nenhuma conversa esperando
 * (para a mediana da ficha ser lida). `normal`: leads de ~2 KiB e tarefas de ~1 KiB, todos abertos e do Davi.
 */
async function seed(t: T, kind: "fat" | "quiet" | "normal") {
  const quiet = kind !== "fat";
  const normal = kind === "normal";
  const leads = normal ? NORMAL_OPEN : OPEN + CLOSED;
  const text = normal ? 795 : 3800;
  return await t.run(async (ctx) => {
    const stamp = { createdAt: 0, updatedAt: 0 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Exemplo", slug: "exemplo", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { central: true } }, ...stamp,
    });
    const member = async (name: string, role: Doc<"teamMembers">["role"]): Promise<Member> => {
      const userId = await ctx.db.insert("users", {});
      return { userId, memberId: await ctx.db.insert("teamMembers", { organizationId, userId, name, role, type: "human", status: "active", ...stamp }) };
    };
    const ana = await member("Ana", "admin");
    const davi = await member("Davi", "agent");
    for (const name of ["Eva", "Gil", "Hugo", "Iara"]) await member(name, "agent");
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, ...stamp });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, ...stamp });
    const sourceId = await ctx.db.insert("leadSources", { organizationId, name: "Portal", type: "other", isActive: true, createdAt: 0 });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", tags: [], ...stamp });

    let leadBytes = 0;
    await ctx.db.insert("fieldDefinitions", {
      organizationId, name: "Tipo de imóvel", key: "tipo", type: "select", entityType: "lead", options: ["Casa", "Terreno"], isRequired: false, order: 1, createdAt: 0,
    });
    for (let i = 0; i < leads; i++) {
      // Espalhados pelos últimos 6 dias; os fechados, fechados duas horas depois de criados.
      const createdAt = NOW - 6 * DAY + Math.floor((i * 6 * DAY) / (leads + 100));
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `Lead ${i}`, boardId, stageId, contactId, sourceId, value: 1000, currency: "BRL",
        ...(kind === "quiet" ? {} : { assignedTo: davi.memberId }),
        priority: "medium", temperature: "warm", tags: [], conversationStatus: "new", stageEnteredAt: createdAt, lastActivityAt: createdAt, updatedAt: createdAt, createdAt,
        customFields: { tipo: "Casa", observacoes: "o".repeat(text), historico: "h".repeat(text) },
        ...(i < CLOSED && !quiet ? { closedAt: createdAt + 2 * HOUR, closedType: i % 2 ? ("won" as const) : ("lost" as const) } : {}),
      });
      await ctx.db.insert("leadAssignments", { organizationId, leadId, memberId: davi.memberId, assignedAt: createdAt, via: "app" });
      // Conversas esperando de leads já fechados: a ficha e a equipe têm de buscar o lead por id.
      if (i < WAITING && !quiet) {
        await ctx.db.insert("conversations", {
          organizationId, leadId, channel: "whatsapp", status: "active", awaitingReplySince: NOW - HOUR - i * 1000, messageCount: 1, ...stamp,
        });
      }
      if (i === 0) leadBytes = estimateBytes(await ctx.db.get(leadId));
    }
    // Tarefas criadas "agora" (o relógio do teste, dentro do período): vencidas do Davi e concluídas.
    let taskBytes = 0;
    if (kind !== "quiet") {
      const description = "d".repeat(normal ? 750 : 7700);
      for (let i = 0; i < TASKS_DUE + TASKS_DONE; i++) {
        const done = i >= TASKS_DUE;
        const taskId = await ctx.db.insert("tasks", {
          organizationId, title: `Tarefa ${i}`, description, type: "task", priority: "medium", assignedTo: davi.memberId, createdBy: ana.memberId,
          dueDate: NOW - 2 * DAY - i * 1000, createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY,
          ...(done ? { status: "completed" as const, completedAt: NOW - DAY - i * 1000 } : { status: "pending" as const }),
        });
        if (i === 0) taskBytes = estimateBytes(await ctx.db.get(taskId));
      }
    }
    return { organizationId, ana, davi, leadBytes, taskBytes };
  });
}
type Org = Awaited<ReturnType<typeof seed>>;

/**
 * Conta gorda e MISTURADA, para a foto bater em todas as partes de uma vez: leads sem responsável, de pessoa e de IA,
 * cada um com o SEU contato de ~8 KiB (mais de 300 "não é cliente": a foto confere os contatos por id e a parte deles
 * acaba), conversas esperando de leads fechados (lidos por id) e tarefas vencidas de ~8 KiB com e sem responsável.
 */
async function seedMixed(t: T) {
  return await t.run(async (ctx) => {
    const stamp = { createdAt: 0, updatedAt: 0 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Construtora Exemplo", slug: "construtora-exemplo", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { central: true } }, ...stamp,
    });
    const member = async (name: string, role: Doc<"teamMembers">["role"]): Promise<Member> => {
      const userId = await ctx.db.insert("users", {});
      return { userId, memberId: await ctx.db.insert("teamMembers", { organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", ...stamp }) };
    };
    const ana = await member("Ana", "admin");
    const davi = await member("Davi", "agent");
    const robo = await member("Assistente", "ai");
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, ...stamp });
    const stages = await Promise.all(
      ["Novo", "Visita"].map((name, order) => ctx.db.insert("stages", { organizationId, boardId, name, color: "#111", order, isClosedWon: false, isClosedLost: false, ...stamp })),
    );
    const fat = "n".repeat(7600);
    const owners = [undefined, davi.memberId, robo.memberId];
    for (let i = 0; i < 1400; i++) {
      const createdAt = NOW - 20 * DAY + i * 60_000;
      // Um em cada três contatos "não é cliente": 400 e poucos, acima do que o índice por tipo lê.
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: `Cliente ${i}`, bio: fat, tags: [], ...(i % 3 === 0 ? { relation: "supplier" as const } : {}), ...stamp });
      const closed = i < 400;
      const assignedTo = owners[i % 3];
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `Lead ${i}`, boardId, stageId: stages[i % 2], contactId, value: 1000, currency: "BRL", ...(assignedTo ? { assignedTo } : {}),
        priority: "medium", temperature: "warm", tags: [], conversationStatus: "new", stageEnteredAt: createdAt, lastActivityAt: createdAt, updatedAt: createdAt, createdAt,
        customFields: { observacoes: fat },
        ...(closed ? { closedAt: createdAt + HOUR, closedType: "lost" as const } : {}),
      });
      // Esperando: 300 de leads fechados (a foto busca o lead por id) e 300 de abertos; metade há mais de 48 h.
      if (i < 300 || i >= 1100) {
        await ctx.db.insert("conversations", {
          organizationId, leadId, channel: "whatsapp", status: "active", awaitingReplySince: NOW - (i % 2 ? 3 * DAY : HOUR) - i * 1000, messageCount: 1, ...stamp,
        });
      }
      if (i < 700) {
        await ctx.db.insert("tasks", {
          organizationId, title: `Tarefa ${i}`, description: fat, type: "task", status: "pending", priority: "medium", createdBy: ana.memberId,
          ...(assignedTo ? { assignedTo } : {}), dueDate: NOW - DAY - i * 1000, ...stamp,
        });
      }
    }
    return { organizationId, ana, davi, stages };
  });
}

let t: T;
let o: Org;
/** Outra conta no mesmo banco: só abertos sem responsável, ninguém esperando. */
let quiet: Org;
/** E outra: documentos do tamanho suposto, mais que os tetos. */
let normal: Org;
let mixed: Awaited<ReturnType<typeof seedMixed>>;
const report: Record<string, { leu: string; documentos: number; antes: string }> = {};

beforeAll(async () => {
  t = convexTest(schema, modules);
  // As tarefas do período são lidas por `_creationTime`: a massa nasce dentro dos últimos 7 dias.
  vi.useFakeTimers({ now: NOW - DAY, toFake: ["Date"] });
  o = await seed(t, "fat");
  quiet = await seed(t, "quiet");
  normal = await seed(t, "normal");
  mixed = await seedMixed(t);
  vi.useRealTimers();
}, 600_000);
beforeEach(() => {
  vi.stubEnv("REPORTS_V2", "on");
  vi.stubEnv("METRICS_ROLLUP", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
  watchReadBudgets(null);
});

const inMib = (bytes: number) => `${(bytes / mib(1)).toFixed(1)} MiB`;

/**
 * Roda UMA consulta e confere o contador de bytes da execução. `leadsBefore` = quantos leads os tetos só por
 * quantidade deixavam esta consulta ler nesta conta: é a conta de "antes" (só os leads). `fellBefore` = ela passava
 * do limite do Convex e a consulta caía; sem isso, a de antes ficava abaixo do limite, sem folga.
 */
async function measured<R>(
  name: string,
  leadsBefore: number,
  run: () => Promise<R>,
  { fellBefore = true, target = READ_TARGET_BYTES, overshoot = OVERSHOOT }: { fellBefore?: boolean; target?: number; overshoot?: number } = {},
): Promise<R> {
  const budgets: ReadBudget[] = [];
  watchReadBudgets((b) => budgets.push(b));
  const result = await run();
  watchReadBudgets(null);
  expect(budgets, name).toHaveLength(1);
  const [budget] = budgets;
  expect(budget.limit, name).toBe(target);
  expect(budget.used, name).toBeLessThanOrEqual(target + overshoot);
  expect(budget.used, name).toBeLessThan(CONVEX_LIMIT * 0.6);
  expect(budget.ranges, name).toBeLessThan(2048);
  const before = leadsBefore * (name.startsWith("normal") ? normal : o).leadBytes;
  if (fellBefore) expect(before, `${name}: a conta de antes`).toBeGreaterThan(CONVEX_LIMIT);
  report[name] = { leu: inMib(budget.used), documentos: budget.docs, antes: `${inMib(before)}${fellBefore ? " (caía)" : ""}` };
  return result;
}

describe("conta grande de leads gordos: corta por bytes, nunca cai", () => {
  test("a massa: cada lead pesa cerca de 8 KiB", () => {
    expect(o.leadBytes).toBeGreaterThan(7.5 * 1024);
    expect(o.leadBytes).toBeLessThan(8.5 * 1024);
    expect(o.taskBytes).toBeGreaterThan(7.5 * 1024);
    expect(o.taskBytes).toBeLessThan(8.5 * 1024);
  });

  test("Painel do gestor: getTeamSnapshot", async () => {
    // Antes: 2.501 abertos + 200 leads das esperas.
    const snap = await measured(
      "team.getTeamSnapshot",
      2501 + 200,
      () => as(t, o.ana).query(api.team.getTeamSnapshot, { organizationId: o.organizationId, now: NOW }),
      { target: PHOTO },
    );
    expect(snap.truncated).toMatchObject({ leads: true, waiting: true });
    expect(snap.totals.open).toBeGreaterThan(400);
    expect(snap.totals.open).toBeLessThan(OPEN);
    // O funil com valor (`funnel_now`, no Painel e em Relatórios) sai dos MESMOS leads lidos: o valor da etapa é o dos
    // leads contados nela, sem leitura a mais.
    expect(snap.stages).toHaveLength(1);
    expect(snap.stages[0].openValue).toEqual([{ currency: "BRL", total: snap.totals.open * 1000 }]);
    expect(snap.totals.openValue).toEqual(snap.stages[0].openValue);
  });

  test("Painel do atendente: a ficha traz os primeiros das filas e não relê a conta sem pedir a mediana", async () => {
    const args = { organizationId: o.organizationId, memberId: o.davi.memberId, now: NOW };
    // Antes: 1.001 atribuídos + 300 leads das esperas (10,5 MiB), três vezes por abertura do Painel (a ficha e as duas listas).
    const ficha = await measured("team.getMemberSnapshot", 3 * (1001 + WAITING), () => as(t, o.davi).query(api.team.getMemberSnapshot, args), { target: PHOTO });
    expect(ficha.stages[0].openValue).toEqual([{ currency: "BRL", total: ficha.member.open * 1000 }]);
    expect(ficha.truncated).toMatchObject({ leads: true, waiting: true });
    expect("median" in ficha || "medianTruncated" in ficha).toBe(false);
    expect(ficha.member.waiting.count).toBeGreaterThan(5);
    expect(ficha.waitingItems).toHaveLength(5);

    // Os itens são os primeiros da lista do mesmo número.
    const list = await measured(
      "team.getMemberLeads (waiting)",
      1001 + WAITING,
      () => as(t, o.davi).query(api.team.getMemberLeads, { organizationId: o.organizationId, memberKey: o.davi.memberId, bucket: "waiting", now: NOW }),
      { fellBefore: false, target: PHOTO },
    );
    expect(list.truncated).toBe(true);
    expect(list.total).toBe(ficha.member.waiting.count);
    expect(ficha.waitingItems).toEqual(list.items.slice(0, 5));

    // Com a espera cortada a mediana nem é lida (sairia errada): a mesma leitura da ficha.
    const withMedian = await measured(
      "team.getMemberSnapshot (withMedian, esperas cortadas)",
      1001 + WAITING,
      () => as(t, o.ana).query(api.team.getMemberSnapshot, { ...args, withMedian: true }),
      { fellBefore: false, target: PHOTO },
    );
    expect([withMedian.median, withMedian.medianTruncated]).toEqual([null, true]);
    expect(withMedian.member).toEqual(ficha.member);
  });

  test("mediana da ficha: relê a conta só com o que a ficha deixou; não coube, sai null com aviso", async () => {
    const args = { organizationId: quiet.organizationId, memberId: quiet.davi.memberId, now: NOW };
    const light = await measured("team.getMemberSnapshot (ficha vazia)", 0, () => as(t, quiet.davi).query(api.team.getMemberSnapshot, args), { fellBefore: false, target: PHOTO });
    expect(light.truncated.leads).toBe(false);
    // Antes: a ficha leve deixava a mediana ler até 2.500 abertos da conta.
    const withMedian = await measured(
      "team.getMemberSnapshot (withMedian)",
      2500,
      () => as(t, quiet.davi).query(api.team.getMemberSnapshot, { ...args, withMedian: true }),
      { target: PHOTO },
    );
    expect([withMedian.median, withMedian.medianTruncated, withMedian.truncated.leads]).toEqual([null, true, false]);
  });

  test("listas da foto e a leitura da REST", async () => {
    const all = await measured(
      "team.getMemberLeads (all, open)",
      2501,
      () => as(t, o.ana).query(api.team.getMemberLeads, { organizationId: o.organizationId, memberKey: "all", bucket: "open", now: NOW }),
      { target: PHOTO },
    );
    expect([all.truncated, all.items.length]).toEqual([true, 200]);
    const rest = await measured(
      "team.internalGetTeamReport (ficha)",
      1001 + WAITING,
      () =>
        t.query(internal.team.internalGetTeamReport, {
          organizationId: o.organizationId, actorMemberId: o.ana.memberId, keyReportsFull: true, keyReadsLeads: true, view: "now", now: NOW, memberId: o.davi.memberId,
        }),
      { fellBefore: false, target: PHOTO },
    );
    expect(rest).toMatchObject({ median: null, medianTruncated: true, truncated: { leads: true } });
    expect("waitingItems" in rest).toBe(false);
  });

  test("ficha: Pelos seus campos (getMemberFields) e a lista do grupo", async () => {
    const args = { organizationId: o.organizationId, memberId: o.davi.memberId, now: NOW };
    // Antes: 1.001 atribuídos (7,7 MiB) mais os contatos: abaixo do limite, e caía a partir de ~16 KiB por lead.
    const fields = await measured("team.getMemberFields", 1001, () => as(t, o.ana).query(api.team.getMemberFields, args), { fellBefore: false, target: PHOTO });
    expect(fields.truncated).toBe(true);
    const casa = fields.fields.find((f) => f.key === "tipo")?.groups.find((g) => g.label === "Casa");
    expect(casa?.count).toBeGreaterThan(200);
    expect(casa?.count).toBe(fields.total);
    // O número é o tamanho da lista, também com o corte por bytes: a mesma carga, com a mesma parte do orçamento.
    const list = await measured(
      "team.getMemberLeads (field)",
      1001,
      () => as(t, o.ana).query(api.team.getMemberLeads, { organizationId: o.organizationId, memberKey: o.davi.memberId, bucket: "field", fieldKey: "tipo", fieldGroup: casa?.key, now: NOW }),
      { fellBefore: false, target: PHOTO },
    );
    expect([list.total, list.truncated]).toEqual([casa?.count, true]);
  });

  test("tarefas gordas: Minhas tarefas, Tarefas da equipe e Tarefas no período", async () => {
    const org = { organizationId: o.organizationId };
    // Antes: 501 vencidas + 301 da pessoa (6,2 MiB); caía com as três faixas de prazo cheias.
    const mine = await measured("taskReports.getMine", 501 + 301, () => as(t, o.davi).query(api.taskReports.getMine, { ...org, now: NOW }), { fellBefore: false });
    expect(mine.truncated).toBe(true);
    expect(mine.counts.overdue).toBeGreaterThan(50);
    const team = await measured("taskReports.getTeam", 501, () => as(t, o.ana).query(api.taskReports.getTeam, { ...org, now: NOW }), { fellBefore: false });
    expect(team.truncated.due).toBe(true);
    expect(team.totals.overdue).toBeGreaterThan(50);
    expect(team.totals.overdue).toBeLessThan(DUE_TASKS_CAP);
    // Antes: 2.001 criadas + 801 concluídas (21,6 MiB).
    const period = await measured("taskReports.getPeriod", 2001 + 801, () =>
      as(t, o.ana).query(api.taskReports.getPeriod, { ...org, fromDay: LAST7.fromDay, toDay: LAST7.toDay }),
    );
    expect(period.truncated).toEqual({ created: true, completed: true });
    expect(period.created).toBeGreaterThan(100);
    expect(period.completed).toBeGreaterThan(100);
  });

  test("Relatórios: divisão, lote e desfecho", async () => {
    const base = { organizationId: o.organizationId, ...LAST7 };
    // Antes: 3.001 criados numa execução.
    const created = await measured("reports.getLeadSplit (new_leads)", 3001, () => as(t, o.ana).query(api.reports.getLeadSplit, { ...base, metric: "new_leads", splitBy: "day" }));
    expect(created?.truncated).toBe(true);
    expect(created?.total.count).toBeGreaterThan(500);

    const requests = [
      { metric: "new_leads", splitBy: "day" },
      { metric: "new_leads", splitBy: "member" },
      { metric: "new_leads", splitBy: "source" },
      { metric: "sales_conversion", splitBy: "total" },
      { metric: "sales", splitBy: "day" },
      { metric: "sales_value", splitBy: "day" },
      { metric: "sales_value", splitBy: "member" },
      { metric: "lost_leads", splitBy: "total" },
    ] as const;
    // Antes: 8 execuções, cada uma relendo os criados (3.001) ou os fechados (1.200) do período.
    const batch = await measured("reports.getLeadSplits (8 recortes)", 4 * 3001 + 4 * CLOSED, () =>
      as(t, o.ana).query(api.reports.getLeadSplits, { organizationId: o.organizationId, now: NOW, requests: requests.map((r) => ({ fromDay: LAST7.fromDay, toDay: LAST7.toDay, ...r })) }),
    );
    expect(batch).toHaveLength(requests.length);
    for (const [i, item] of batch.entries()) {
      if (!item.ok || !item.data) throw new Error(`recorte ${i} sem resposta`);
      expect(item.data.truncated).toBe(true);
      // Os criados mais recentes ainda estão abertos: a conversão tem base e nenhum ganho. O corte está avisado.
      expect(requests[i].metric === "sales_conversion" ? item.data.total.base : item.data.total.count).toBeGreaterThan(0);
    }

    // Antes: 2.001 criados (15,8 MiB, mais os contatos): no limite.
    const outcome = await measured("reports.getLeadOutcome", 2001, () => as(t, o.ana).query(api.reports.getLeadOutcome, { ...base, compare: true }), { fellBefore: false });
    expect(outcome?.current.truncated).toBe(true);
    expect(outcome?.current.total).toBeGreaterThan(500);
  });

  test("Equipe no período: getTeamPeriod com o anterior, ficha e lista", async () => {
    const base = { organizationId: o.organizationId, ...LAST7 };
    // Antes: 1.500 leads (11,8 MiB) mais até 4 × 3.001 linhas de atribuição e rollup: sem folga, e caía com lead de 10 KiB.
    const period = { fellBefore: false, target: PERIOD };
    const team = await measured("team.getTeamPeriod (compare)", 1500, () => as(t, o.ana).query(api.team.getTeamPeriod, { ...base, compare: true }), period);
    expect(team.current.truncated).toMatchObject({ closures: true, cohort: true });
    const ficha = await measured(
      "team.getMemberPeriod (compare)",
      1500,
      () => as(t, o.ana).query(api.team.getMemberPeriod, { ...base, memberId: o.davi.memberId, compare: true }),
      period,
    );
    expect(ficha.current.truncated).toMatchObject({ closures: true });

    // A lista do número lê os mesmos leads que a linha, também com corte.
    const row = team.current.rows.find((r) => r.key === o.davi.memberId);
    const won = await measured(
      "team.getPeriodLeads (won)",
      1300 + 200,
      () => as(t, o.ana).query(api.team.getPeriodLeads, { ...base, memberKey: o.davi.memberId, bucket: "won", from: "team" }),
      period,
    );
    expect(won.truncated).toBe(true);
    expect(won.total).toBe(row?.wonListed);
    expect(won.total).toBeGreaterThan(50);
  });

  test("conta NORMAL (lead de 2 KiB, tarefa de 1 KiB, mais que os tetos): cada consulta lê o teto de quantidade de sempre", async () => {
    expect(normal.leadBytes).toBeGreaterThan(1.9 * 1024);
    expect(normal.leadBytes).toBeLessThanOrEqual(2 * 1024);
    expect(normal.taskBytes).toBeGreaterThan(0.9 * 1024);
    expect(normal.taskBytes).toBeLessThanOrEqual(1024);
    const org = { organizationId: normal.organizationId };
    const base = { ...org, ...LAST7 };
    const ana = as(t, normal.ana);
    // Sem folga de estouro: no tamanho suposto, nenhuma leitura chega na parte dela.
    const exact = (target = READ_TARGET_BYTES) => ({ fellBefore: false, target, overshoot: 0 });

    const snap = await measured("normal: team.getTeamSnapshot", 2501, () => ana.query(api.team.getTeamSnapshot, { ...org, now: NOW }), exact(PHOTO));
    expect([snap.totals.open, snap.truncated.leads]).toEqual([TEAM_LEADS_CAP, true]);
    expect(snap.stages[0].openValue).toEqual([{ currency: "BRL", total: TEAM_LEADS_CAP * 1000 }]);

    const member = { ...org, memberId: normal.davi.memberId, now: NOW };
    const ficha = await measured("normal: team.getMemberSnapshot", 1001, () => ana.query(api.team.getMemberSnapshot, member), exact(PHOTO));
    expect([ficha.member.open, ficha.truncated.leads]).toEqual([MEMBER_LEADS_CAP, true]);
    const fields = await measured("normal: team.getMemberFields", 1001, () => ana.query(api.team.getMemberFields, member), exact(PHOTO));
    expect([fields.total, fields.truncated]).toEqual([MEMBER_LEADS_CAP, true]);

    const split = await measured("normal: reports.getLeadSplit (new_leads)", 3001, () => ana.query(api.reports.getLeadSplit, { ...base, metric: "new_leads", splitBy: "member" }), exact());
    expect([split?.total.count, split?.truncated]).toEqual([SPLIT_LEADS_CAP, true]);
    // O lote que a tela manda (uma leitura de leads por lote) lê o mesmo que a consulta individual.
    const batch = await measured(
      "normal: reports.getLeadSplits (3 recortes dos criados)",
      3 * 3001,
      () =>
        ana.query(api.reports.getLeadSplits, {
          ...org,
          now: NOW,
          requests: (["day", "member", "source"] as const).map((splitBy) => ({ fromDay: LAST7.fromDay, toDay: LAST7.toDay, metric: "new_leads" as const, splitBy })),
        }),
      exact(),
    );
    for (const item of batch) expect(item.ok && item.data?.total.count).toBe(SPLIT_LEADS_CAP);
    const outcome = await measured("normal: reports.getLeadOutcome", 2001, () => ana.query(api.reports.getLeadOutcome, base), exact());
    expect([outcome?.current.total, outcome?.current.truncated]).toEqual([OUTCOME_LEADS_CAP, true]);

    const period = await measured("normal: team.getTeamPeriod (compare)", 0, () => ana.query(api.team.getTeamPeriod, { ...base, compare: true }), exact(PERIOD));
    expect(period.current.truncated.assignments).toBe(true);
    expect(period.current.rows.find((r) => r.key === normal.davi.memberId)?.received).toBe(PERIOD_ASSIGNMENTS_CAP);

    const mine = await measured("normal: taskReports.getMine", 0, () => as(t, normal.davi).query(api.taskReports.getMine, { ...org, now: NOW }), exact());
    // As 500 vencidas mais recentes da conta e as 300 mais antigas dela: duas leituras, tarefas diferentes.
    expect([mine.counts.overdue, mine.truncated]).toEqual([DUE_TASKS_CAP + OWN_TASKS_CAP, true]);
    const team = await measured("normal: taskReports.getTeam", 0, () => ana.query(api.taskReports.getTeam, { ...org, now: NOW }), exact());
    expect([team.totals.overdue, team.truncated.due]).toEqual([DUE_TASKS_CAP, true]);
    const tasks = await measured("normal: taskReports.getPeriod", 0, () => ana.query(api.taskReports.getPeriod, { ...org, fromDay: LAST7.fromDay, toDay: LAST7.toDay }), exact());
    expect([tasks.created, tasks.truncated.created, tasks.completed, tasks.truncated.completed]).toEqual([PERIOD_TASKS_CAP, true, TASKS_DONE, false]);
  });

  test("as partes da foto são fixas e a soma delas cabe no alvo", () => {
    expect(TEAM_PARTS_BYTES).toBeLessThanOrEqual(SNAPSHOT_TARGET_BYTES);
    expect(MEMBER_PARTS_BYTES).toBeLessThanOrEqual(SNAPSHOT_TARGET_BYTES);
    expect(TEAM_PARTS_BYTES).toBeGreaterThan(mib(8.5));
  });

  test("todo número da foto abre uma lista do mesmo tamanho, com todas as partes cortadas por bytes", { timeout: 120_000 }, async () => {
    const org = { organizationId: mixed.organizationId };
    const ana = as(t, mixed.ana);
    const snap = await measured("mista: team.getTeamSnapshot", 2501 + 200, () => ana.query(api.team.getTeamSnapshot, { ...org, now: NOW }), { target: PHOTO });
    // A massa morde em tudo: leads, contatos por id, esperas (recentes e antigas) e tarefas.
    expect(snap.truncated).toMatchObject({ leads: true, contacts: true, waiting: true, waitingOld: true, tasks: true });

    const keys = [{ key: "all", counts: snap.totals }, ...snap.rows.filter((r) => r.memberId === null).map((r) => ({ key: r.key, counts: r }))];
    expect(keys.map((k) => k.key)).toEqual(expect.arrayContaining(["all", "none"]));
    const compared: string[] = [];
    let nonZero = 0;
    for (const { key, counts } of keys) {
      const list = async (bucket: "open" | "stalled" | "no_contact" | "no_first_reply" | "waiting" | "waiting_over_2h" | "waiting_old" | "stage", stageId?: Id<"stages">) =>
        (await ana.query(api.team.getMemberLeads, { ...org, memberKey: key, bucket, ...(stageId ? { stageId } : {}), now: NOW })).total;
      const pairs: [string, number, number][] = [
        ["open", counts.open, await list("open")],
        ["stalled", counts.stalled, await list("stalled")],
        ["no_contact", counts.noContact, await list("no_contact")],
        ["no_first_reply", counts.noFirstReply, await list("no_first_reply")],
        ["waiting", counts.waiting.count, await list("waiting")],
        ["waiting_over_2h", counts.waiting.over2h, await list("waiting_over_2h")],
        ["waiting_old", counts.waiting.olderThanWindow, await list("waiting_old")],
        ["tasks", counts.overdueTasks, (await ana.query(api.team.getMemberTasks, { ...org, memberKey: key, now: NOW })).total],
      ];
      for (const stage of counts.byStage) pairs.push([`stage ${stage.stageId}`, stage.count, await list("stage", stage.stageId)]);
      for (const [bucket, shown, listed] of pairs) {
        expect(listed, `${key} / ${bucket}: a foto mostra ${shown}`).toBe(shown);
        compared.push(`${key}/${bucket}`);
        if (shown > 0) nonZero++;
      }
    }
    expect(compared.length).toBeGreaterThanOrEqual(2 * 9);
    // Não é 0 = 0: a conta inteira e os sem responsável têm leads, esperas e tarefas na foto cortada.
    expect(snap.totals.open).toBeGreaterThan(100);
    expect(snap.totals.open).toBeLessThan(1000);
    expect(snap.totals.waiting.count).toBeGreaterThan(10);
    expect(snap.totals.overdueTasks).toBeGreaterThan(10);
    expect(nonZero).toBeGreaterThanOrEqual(10);

    // As listas leem menos partes que a foto e ficam no mesmo alvo.
    await measured("mista: team.getMemberLeads (all, open)", 2501, () => ana.query(api.team.getMemberLeads, { ...org, memberKey: "all", bucket: "open", now: NOW }), { target: PHOTO });
    await measured("mista: team.getMemberLeads (none, waiting)", 2501 + 200, () => ana.query(api.team.getMemberLeads, { ...org, memberKey: "none", bucket: "waiting", now: NOW }), { target: PHOTO });
    await measured("mista: team.getMemberTasks (all)", 0, () => ana.query(api.team.getMemberTasks, { ...org, memberKey: "all", now: NOW }), { fellBefore: false, target: PHOTO });
  });

  test("o corte de cada parte não depende do que mais a execução leu: foto e lista leem o mesmo, até com o total estourado", async () => {
    // Um total de 6 MiB, menor que a soma das partes: se alguma parte olhasse o total, a foto (que lê tudo) cortaria
    // contatos, esperas e tarefas antes da lista (que lê só o que o balde pede).
    const read = await t.run(async (ctx) => {
      const args = { organizationId: mixed.organizationId, now: NOW };
      const photo = await loadTeamInput(ctx, args, { tasks: true, waiting: true }, newReadBudget(mib(6)));
      const leadList = await loadTeamInput(ctx, args, { tasks: false, waiting: false }, newReadBudget(mib(6)));
      const waitList = await loadTeamInput(ctx, args, { tasks: false, waiting: true }, newReadBudget(mib(6)));
      const taskList = await loadTaskInput(ctx, { ...args, member: null }, newReadBudget(mib(6)));
      const ids = (rows: readonly { _id: string }[]) => rows.map((r) => r._id).sort();
      const shape = (l: typeof photo) => ({
        leads: ids(l.input.leads),
        offBusiness: [...l.input.offBusinessContactIds].sort(),
        contactsCut: l.truncated.contacts,
        leadsCut: l.truncated.leads,
      });
      const waits = (l: typeof photo) => ({ conversations: ids(l.input.conversations), leads: [...l.input.waitingLeads.keys()].sort(), cut: [l.truncated.waiting, l.truncated.waitingOld] });
      return {
        photo: shape(photo), leadList: shape(leadList), waitList: shape(waitList),
        photoWaits: waits(photo), listWaits: waits(waitList),
        photoTasks: ids(photo.input.tasks), listTasks: ids(taskList.input.tasks),
        tasksCut: [photo.truncated.tasks, taskList.truncated],
      };
    });
    expect(read.photo.leads.length).toBeGreaterThan(100);
    expect(read.photo.offBusiness.length).toBeGreaterThan(10);
    expect([read.photo.leadsCut, read.photo.contactsCut]).toEqual([true, true]);
    expect(read.leadList).toEqual(read.photo);
    expect(read.waitList).toEqual(read.photo);
    expect(read.photoWaits.conversations.length).toBeGreaterThan(50);
    expect(read.listWaits).toEqual(read.photoWaits);
    expect(read.photoTasks.length).toBeGreaterThan(20);
    expect(read.listTasks).toEqual(read.photoTasks);
    expect(read.tasksCut).toEqual([true, true]);
  });

  test("com a env desligada, todas recusam antes de ler", async () => {
    vi.stubEnv("REPORTS_V2", "");
    const budgets: ReadBudget[] = [];
    watchReadBudgets((b) => budgets.push(b));
    const org = { organizationId: o.organizationId };
    const ana = as(t, o.ana);
    await expect(ana.query(api.team.getTeamSnapshot, { ...org, now: NOW })).rejects.toThrow();
    await expect(ana.query(api.team.getMemberSnapshot, { ...org, memberId: o.davi.memberId, now: NOW, withMedian: true })).rejects.toThrow();
    await expect(ana.query(api.team.getTeamPeriod, { ...org, ...LAST7, compare: true })).rejects.toThrow();
    await expect(ana.query(api.reports.getLeadSplit, { ...org, ...LAST7, metric: "new_leads", splitBy: "day" })).rejects.toThrow();
    await expect(ana.query(api.reports.getLeadSplits, { ...org, now: NOW, requests: [{ fromDay: LAST7.fromDay, toDay: LAST7.toDay, metric: "new_leads", splitBy: "day" }] })).rejects.toThrow();
    await expect(ana.query(api.reports.getLeadOutcome, { ...org, ...LAST7, compare: true })).rejects.toThrow();
    await expect(ana.query(api.team.getMemberFields, { ...org, memberId: o.davi.memberId, now: NOW })).rejects.toThrow();
    await expect(ana.query(api.taskReports.getMine, { ...org, now: NOW })).rejects.toThrow();
    await expect(ana.query(api.taskReports.getTeam, { ...org, now: NOW })).rejects.toThrow();
    await expect(ana.query(api.taskReports.getPeriod, { ...org, fromDay: LAST7.fromDay, toDay: LAST7.toDay })).rejects.toThrow();
    expect(budgets).toEqual([]);
  });

  test("a conta de bytes de cada consulta (para o relatório)", () => {
    expect(Object.keys(report).filter((k) => k.startsWith("normal")).length).toBeGreaterThanOrEqual(10);
    // eslint-disable-next-line no-console -- é a tabela do relatório
    console.table(report);
    expect(Object.keys(report).length).toBeGreaterThanOrEqual(28);
  });
});
