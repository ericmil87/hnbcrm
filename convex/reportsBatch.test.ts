/// <reference types="vite/client" />
/**
 * `reports.getLeadSplits` (lote): o número de cada recorte é o de `reports.getLeadSplit` sobre a mesma massa, e a
 * recusa de um recorte é a que a consulta individual lançaria.
 */
import { convexTest, type TestConvex } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { watchReadBudgets, type ReadBudget } from "./lib/readBudget";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { CARD_METRICS, cardSplits } from "./lib/widgetCatalog";
import { REPORTS_DISABLED, SPLIT_BATCH_MAX, SPLIT_BATCH_TOO_BIG, leadSplitsReturns } from "./reports";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Terça, 15/12/2026, 12h em São Paulo. */
const NOW = Date.UTC(2026, 11, 15, 15, 0);
const CURRENT = { fromDay: "2026-12-09", toDay: "2026-12-15" };
const PREVIOUS = { fromDay: "2026-12-02", toDay: "2026-12-08" };
/** O mesmo ponto no período anterior: terça, 08/12, 12h em São Paulo. */
const AS_OF = NOW - 7 * DAY;

beforeEach(() => {
  vi.stubEnv("REPORTS_V2", "on");
  vi.stubEnv("METRICS_ROLLUP", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
  watchReadBudgets(null);
});

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/** Conta com um pouco de tudo o que muda um recorte: pessoas, número com dono, origens, campo, funis, moedas, contadores. */
async function seed(t: T, opts: { memberScope?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const stamp = { createdAt: 0, updatedAt: 0 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Conta Exemplo", slug: "exemplo",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { central: true, memberScope: opts.memberScope === true } },
      ...stamp,
    });
    const member = async (name: string, role: Doc<"teamMembers">["role"]): Promise<Member> => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name, role, type: "human", status: "active", ...stamp });
      return { userId, memberId };
    };
    const board = (name: string) => ctx.db.insert("boards", { organizationId, name, color: "#000", isDefault: false, order: 0, ...stamp });
    const boardId = await board("Vendas");
    const board2 = await board("Locação");
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, ...stamp });
    const source = (name: string) => ctx.db.insert("leadSources", { organizationId, name, type: "other", isActive: true, createdAt: 0 });
    await ctx.db.insert("fieldDefinitions", {
      organizationId, name: "tipo", key: "tipo", type: "select", entityType: "lead", isRequired: false, order: 0, createdAt: 0, options: ["Casa", "Apartamento"],
    });
    const ana = await member("Ana", "admin");
    const davi = await member("Davi", "agent");
    const eva = await member("Eva", "agent");
    const site = await source("Site");
    const portal = await source("Portal");
    const fornecedor = await ctx.db.insert("contacts", { organizationId, tags: [], relation: "supplier", ...stamp });
    const cliente = await ctx.db.insert("contacts", { organizationId, tags: [], ...stamp });

    // 14 dias de leads, um a cada 5 horas, variando tudo. O instante de cada um nunca cai na virada do dia.
    const people = [davi.memberId, eva.memberId, undefined];
    const sources = [site, portal, undefined];
    const tipos = ["Casa", "Apartamento", "Loft", undefined];
    for (let i = 0; i < 66; i++) {
      const createdAt = NOW - 14 * DAY + i * 5 * HOUR + 7 * 60_000;
      const closes = i % 3 !== 0;
      const closedAt = createdAt + ((i % 5) + 1) * 9 * HOUR;
      await ctx.db.insert("leads", {
        organizationId, title: `Lead ${i}`, boardId: i % 4 === 0 ? board2 : boardId, stageId, value: 1000 + i * 10, currency: i % 7 === 0 ? "USD" : "BRL",
        priority: "medium", temperature: "warm", tags: [], conversationStatus: "new", lastActivityAt: createdAt, updatedAt: createdAt, createdAt,
        customFields: tipos[i % 4] === undefined ? {} : { tipo: tipos[i % 4] },
        ...(people[i % 3] ? { assignedTo: people[i % 3] } : {}),
        ...(sources[i % 3] ? { sourceId: sources[(i + 1) % 3] ?? site } : {}),
        ...(closes && closedAt < NOW ? { closedAt, closedType: i % 2 === 0 ? ("won" as const) : ("lost" as const) } : {}),
        ...(i % 11 === 0 ? { importedAt: createdAt } : {}),
        ...(i % 13 === 0 ? { archivedAt: createdAt + HOUR } : {}),
        ...(i % 9 === 0 ? { contactId: fornecedor } : i % 2 === 0 ? { contactId: cliente } : {}),
      });
    }
    const row = (metric: string, dim: string, day: string, hour: number, n: number) =>
      ctx.db.insert("metricsDaily", { organizationId, metric, dim, day, hours: Array.from({ length: 24 }, (_, h) => (h === hour ? n : 0)), total: n, updatedAt: 0 });
    for (const day of ["2026-12-03", "2026-12-07", "2026-12-10", "2026-12-14"]) {
      await row("messages_in", "whatsapp", day, 14, 3);
      await row("reply_time", "human:lt5m", day, 15, 2);
      await row("reply_time", "ai:lt1m", day, 16, 1);
      await row("handoffs", "human", day, 17, 1);
    }
    return { organizationId, boardId, board2, site, portal, ana, davi, eva };
  });
}
type Org = Awaited<ReturnType<typeof seed>>;

type SplitArgs = FunctionArgs<typeof api.reports.getLeadSplit>;
type BatchArgs = FunctionArgs<typeof api.reports.getLeadSplits>;
type Request = BatchArgs["requests"][number];
type Filters = Pick<SplitArgs, "boardId" | "memberId" | "sourceId">;

/** Todo recorte do catálogo, nos três jeitos que a tela pede: o período, o anterior no mesmo ponto e o anterior inteiro. */
function everyRequest(): Request[] {
  const requests: Request[] = [];
  for (const metric of CARD_METRICS) {
    for (const splitBy of cardSplits(metric)) {
      const fieldKey = splitBy === "custom_field" ? { fieldKey: "tipo" } : {};
      requests.push({ ...CURRENT, metric, splitBy, ...fieldKey });
      requests.push({ ...PREVIOUS, metric, splitBy, ...fieldKey, asOf: AS_OF });
      requests.push({ ...PREVIOUS, metric, splitBy, ...fieldKey });
    }
  }
  return requests;
}

/** A consulta individual, no formato de um item do lote. */
async function one(t: T, who: Member, o: Org, filters: Filters, request: Request) {
  try {
    return { ok: true as const, data: await as(t, who).query(api.reports.getLeadSplit, { organizationId: o.organizationId, now: NOW, ...filters, ...request }) };
  } catch (error) {
    if (!(error instanceof ConvexError)) throw error;
    // O `convex-test` devolve o `data` da recusa já em JSON.
    return { ok: false as const, error: JSON.parse(String(error.data)) as string };
  }
}
const batch = (t: T, who: Member, o: Org, filters: Filters, requests: Request[]) =>
  as(t, who).query(api.reports.getLeadSplits, { organizationId: o.organizationId, now: NOW, ...filters, requests });

async function expectParity(t: T, who: Member, o: Org, filters: Filters) {
  const requests = everyRequest();
  let withNumbers = 0;
  for (let i = 0; i < requests.length; i += SPLIT_BATCH_MAX) {
    const chunk = requests.slice(i, i + SPLIT_BATCH_MAX);
    const together = await batch(t, who, o, filters, chunk);
    expect(returnsMismatch(leadSplitsReturns, together)).toBeNull();
    expect(together).toHaveLength(chunk.length);
    for (const [j, request] of chunk.entries()) {
      const alone = await one(t, who, o, filters, request);
      expect(together[j], JSON.stringify(request)).toEqual(alone);
      if (alone.ok && alone.data && alone.data.total.count > 0) withNumbers++;
    }
  }
  return withNumbers;
}

describe("getLeadSplits", () => {
  test("cada recorte do lote é igual à consulta individual, com e sem filtro", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    // Sem filtro: todas as medidas têm número (a massa não é vazia).
    expect(await expectParity(t, o.ana, o, {})).toBeGreaterThan(40);
    // Com filtro, os contadores diários recusam (um por um) e as medidas de lead filtram.
    for (const filters of [{ boardId: o.board2 }, { memberId: o.davi.memberId }, { sourceId: o.portal }, { boardId: o.boardId, memberId: o.eva.memberId, sourceId: o.site }]) {
      expect(await expectParity(t, o.ana, o, filters)).toBeGreaterThan(10);
    }
  });

  test("quem só vê a si mesmo: a divisão por pessoa é recusada no item, o resto responde", { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await expectParity(t, o.davi, o, {});
    const res = await batch(t, o.davi, o, {}, [
      { ...CURRENT, metric: "new_leads", splitBy: "member" },
      { ...CURRENT, metric: "new_leads", splitBy: "day" },
      { fromDay: "2026-12-15", toDay: "2026-12-09", metric: "sales", splitBy: "total" },
      { ...CURRENT, metric: "sales", splitBy: "day", fieldKey: "tipo" },
    ]);
    expect(res.map((r) => r.ok)).toEqual([false, true, false, false]);
    // A ficha de outra pessoa como filtro: todas as medidas recusam, cada uma no seu item.
    const other = await batch(t, o.davi, o, { memberId: o.eva.memberId }, [{ ...CURRENT, metric: "new_leads", splitBy: "day" }, { ...CURRENT, metric: "sales", splitBy: "total" }]);
    expect(other.map((r) => r.ok)).toEqual([false, false]);
  });

  test("membro restrito pela carteira recebe null em cada item, como na individual", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t, { memberScope: true });
    const requests: Request[] = [{ ...CURRENT, metric: "new_leads", splitBy: "day" }, { ...CURRENT, metric: "inbound_messages", splitBy: "day" }];
    expect(await batch(t, o.davi, o, {}, requests)).toEqual([{ ok: true, data: null }, { ok: true, data: null }]);
    for (const request of requests) expect(await one(t, o.davi, o, {}, request)).toEqual({ ok: true, data: null });
  });

  test("o lote lê os leads do período uma vez: menos bytes que as consultas uma a uma", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const budgets: ReadBudget[] = [];
    watchReadBudgets((b) => budgets.push(b));
    const requests = everyRequest().filter((r) => r.fromDay === CURRENT.fromDay && r.metric !== "response_time" && r.metric !== "inbound_messages" && r.metric !== "ai_help_requests");
    await batch(t, o.ana, o, {}, requests);
    const together = budgets.splice(0);
    for (const request of requests) await one(t, o.ana, o, {}, request);
    const apart = budgets.splice(0);
    const sum = (list: ReadBudget[], pick: (b: ReadBudget) => number) => list.reduce((n, b) => n + pick(b), 0);
    expect([together.length, apart.length]).toEqual([1, requests.length]);
    expect(requests.length).toBeGreaterThan(10);
    // Criados e fechados do período, uma vez cada, mais membros, origens e contatos: nunca mais que duas individuais.
    expect(sum(together, (b) => b.used)).toBeLessThan(sum(apart, (b) => b.used) / 5);
    expect(sum(together, (b) => b.docs)).toBeLessThan(sum(apart, (b) => b.docs) / 5);
  });

  test("recusa antes de ler: env desligada, sem login, lote grande demais", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const requests: Request[] = [{ ...CURRENT, metric: "new_leads", splitBy: "day" }];
    const budgets: ReadBudget[] = [];
    watchReadBudgets((b) => budgets.push(b));
    await expect(batch(t, o.ana, o, {}, Array.from({ length: SPLIT_BATCH_MAX + 1 }, () => requests[0]))).rejects.toThrow(SPLIT_BATCH_TOO_BIG);
    await expect(t.query(api.reports.getLeadSplits, { organizationId: o.organizationId, now: NOW, requests })).rejects.toThrow();
    vi.stubEnv("REPORTS_V2", "");
    await expect(batch(t, o.ana, o, {}, requests)).rejects.toThrow(REPORTS_DISABLED);
    expect(budgets).toEqual([]);
  });
});
