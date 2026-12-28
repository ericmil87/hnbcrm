/// <reference types="vite/client" />
/**
 * Conta grande de leads GORDOS (3.800 leads de ~8 KiB: campos personalizados e notas longas). Com os tetos só por
 * quantidade, estas consultas passavam dos 16 MiB do Convex e caíam com erro. Agora cada uma para pelo orçamento de
 * bytes (`lib/readBudget.ts`) e devolve o que coube, com `truncated`.
 *
 * O `convex-test` não impõe os 16 MiB: o que se confere aqui é o NOSSO contador (tamanho estimado de tudo o que a
 * execução leu pelos carregadores), que tem de ficar no alvo de 8 MiB. Fora dele: login, vínculo e o documento da conta.
 */
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { READ_TARGET_BYTES, estimateBytes, mib, watchReadBudgets, type ReadBudget } from "./lib/readBudget";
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
/** O que uma leitura passa do alvo ao parar: o documento que estoura ou, por id, um bloco de 25 leads. */
const OVERSHOOT = mib(0.25);
const CONVEX_LIMIT = mib(16);

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/** `quiet`: só leads abertos sem responsável e nenhuma conversa esperando (para a mediana da ficha ser lida). */
async function seed(t: T, { quiet = false }: { quiet?: boolean } = {}) {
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
    for (let i = 0; i < OPEN + CLOSED; i++) {
      // Espalhados pelos últimos 6 dias; os fechados, fechados duas horas depois de criados.
      const createdAt = NOW - 6 * DAY + Math.floor((i * 6 * DAY) / (OPEN + CLOSED + 100));
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `Lead ${i}`, boardId, stageId, contactId, sourceId, value: 1000, currency: "BRL",
        ...(quiet ? {} : { assignedTo: davi.memberId }),
        priority: "medium", temperature: "warm", tags: [], conversationStatus: "new", stageEnteredAt: createdAt, lastActivityAt: createdAt, updatedAt: createdAt, createdAt,
        customFields: { tipo: "Casa", observacoes: "o".repeat(3800), historico: "h".repeat(3800) },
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
    return { organizationId, ana, davi, leadBytes };
  });
}
type Org = Awaited<ReturnType<typeof seed>>;

let t: T;
let o: Org;
/** Outra conta no mesmo banco: só abertos sem responsável, ninguém esperando. */
let quiet: Org;
const report: Record<string, { leu: string; documentos: number; antes: string }> = {};

beforeAll(async () => {
  t = convexTest(schema, modules);
  o = await seed(t);
  quiet = await seed(t, { quiet: true });
}, 300_000);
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
async function measured<R>(name: string, leadsBefore: number, run: () => Promise<R>, { fellBefore = true } = {}): Promise<R> {
  const budgets: ReadBudget[] = [];
  watchReadBudgets((b) => budgets.push(b));
  const result = await run();
  watchReadBudgets(null);
  expect(budgets, name).toHaveLength(1);
  const [budget] = budgets;
  expect(budget.used, name).toBeLessThanOrEqual(READ_TARGET_BYTES + OVERSHOOT);
  expect(budget.used, name).toBeLessThan(CONVEX_LIMIT / 1.8);
  expect(budget.ranges, name).toBeLessThan(2048);
  const before = leadsBefore * o.leadBytes;
  if (fellBefore) expect(before, `${name}: a conta de antes`).toBeGreaterThan(CONVEX_LIMIT);
  report[name] = { leu: inMib(budget.used), documentos: budget.docs, antes: `${inMib(before)}${fellBefore ? " (caía)" : ""}` };
  return result;
}

describe("conta grande de leads gordos: corta por bytes, nunca cai", () => {
  test("a massa: cada lead pesa cerca de 8 KiB", () => {
    expect(o.leadBytes).toBeGreaterThan(7.5 * 1024);
    expect(o.leadBytes).toBeLessThan(8.5 * 1024);
  });

  test("Painel do gestor: getTeamSnapshot", async () => {
    // Antes: 2.501 abertos + 200 leads das esperas.
    const snap = await measured("team.getTeamSnapshot", 2501 + 200, () => as(t, o.ana).query(api.team.getTeamSnapshot, { organizationId: o.organizationId, now: NOW }));
    expect(snap.truncated).toMatchObject({ leads: true, waiting: true });
    expect(snap.totals.open).toBeGreaterThan(400);
    expect(snap.totals.open).toBeLessThan(OPEN);
  });

  test("Painel do atendente: a ficha traz os primeiros das filas e não relê a conta sem pedir a mediana", async () => {
    const args = { organizationId: o.organizationId, memberId: o.davi.memberId, now: NOW };
    // Antes: 1.001 atribuídos + 300 leads das esperas (10,5 MiB), três vezes por abertura do Painel (a ficha e as duas listas).
    const ficha = await measured("team.getMemberSnapshot", 3 * (1001 + WAITING), () => as(t, o.davi).query(api.team.getMemberSnapshot, args));
    expect(ficha.truncated).toMatchObject({ leads: true, waiting: true });
    expect("median" in ficha || "medianTruncated" in ficha).toBe(false);
    expect(ficha.member.waiting.count).toBeGreaterThan(5);
    expect(ficha.waitingItems).toHaveLength(5);

    // Os itens são os primeiros da lista do mesmo número.
    const list = await measured(
      "team.getMemberLeads (waiting)",
      1001 + WAITING,
      () => as(t, o.davi).query(api.team.getMemberLeads, { organizationId: o.organizationId, memberKey: o.davi.memberId, bucket: "waiting", now: NOW }),
      { fellBefore: false },
    );
    expect(list.truncated).toBe(true);
    expect(list.total).toBe(ficha.member.waiting.count);
    expect(ficha.waitingItems).toEqual(list.items.slice(0, 5));

    // Com a espera cortada a mediana nem é lida (sairia errada): a mesma leitura da ficha.
    const withMedian = await measured(
      "team.getMemberSnapshot (withMedian, esperas cortadas)",
      1001 + WAITING,
      () => as(t, o.ana).query(api.team.getMemberSnapshot, { ...args, withMedian: true }),
      { fellBefore: false },
    );
    expect([withMedian.median, withMedian.medianTruncated]).toEqual([null, true]);
    expect(withMedian.member).toEqual(ficha.member);
  });

  test("mediana da ficha: relê a conta só com o que a ficha deixou; não coube, sai null com aviso", async () => {
    const args = { organizationId: quiet.organizationId, memberId: quiet.davi.memberId, now: NOW };
    const light = await measured("team.getMemberSnapshot (ficha vazia)", 0, () => as(t, quiet.davi).query(api.team.getMemberSnapshot, args), { fellBefore: false });
    expect(light.truncated.leads).toBe(false);
    // Antes: a ficha leve deixava a mediana ler até 2.500 abertos da conta.
    const withMedian = await measured("team.getMemberSnapshot (withMedian)", 2500, () =>
      as(t, quiet.davi).query(api.team.getMemberSnapshot, { ...args, withMedian: true }),
    );
    expect([withMedian.median, withMedian.medianTruncated, withMedian.truncated.leads]).toEqual([null, true, false]);
  });

  test("listas da foto e a leitura da REST", async () => {
    const all = await measured("team.getMemberLeads (all, open)", 2501, () =>
      as(t, o.ana).query(api.team.getMemberLeads, { organizationId: o.organizationId, memberKey: "all", bucket: "open", now: NOW }),
    );
    expect([all.truncated, all.items.length]).toEqual([true, 200]);
    const rest = await measured(
      "team.internalGetTeamReport (ficha)",
      1001 + WAITING,
      () =>
        t.query(internal.team.internalGetTeamReport, {
          organizationId: o.organizationId, actorMemberId: o.ana.memberId, keyReportsFull: true, keyReadsLeads: true, view: "now", now: NOW, memberId: o.davi.memberId,
        }),
      { fellBefore: false },
    );
    expect(rest).toMatchObject({ median: null, medianTruncated: true, truncated: { leads: true } });
    expect("waitingItems" in rest).toBe(false);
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
    const period = { fellBefore: false };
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
    expect(budgets).toEqual([]);
  });

  test("a conta de bytes de cada consulta (para o relatório)", () => {
    // eslint-disable-next-line no-console -- é a tabela do relatório
    console.table(report);
    expect(Object.keys(report).length).toBeGreaterThanOrEqual(14);
  });
});
