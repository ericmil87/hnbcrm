/// <reference types="vite/client" />
/** Relatórios por período: `reports.getLeadSplit` e `reports.getLeadOutcome`. */
import { convexTest, type TestConvex } from "convex-test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { CARD_METRICS, CARD_SPLITS, cardSplits } from "./lib/widgetCatalog";
import { OFF_BUSINESS_CONTACTS_CAP, OUTCOME_COMPARE_LEADS_CAP, OUTCOME_LEADS_CAP, SOURCES_CAP, SPLIT_LEADS_CAP, leadOutcomeReturns, leadSplitReturns } from "./reports";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Terça, 15/12/2026, 12h em São Paulo. */
const NOW = Date.UTC(2026, 11, 15, 15, 0);
const LAST7 = { fromDay: "2026-12-09", toDay: "2026-12-15", now: NOW };

beforeEach(() => {
  vi.stubEnv("REPORTS_V2", "on");
  vi.stubEnv("METRICS_ROLLUP", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

async function seed(t: T, opts: { central?: boolean; memberScope?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const stamp = { createdAt: 0, updatedAt: 0 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Conta Exemplo", slug: "exemplo",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { central: opts.central !== false, memberScope: opts.memberScope === true } },
      ...stamp,
    });
    const member = async (name: string, role: Doc<"teamMembers">["role"], extra: Partial<Doc<"teamMembers">> = {}): Promise<Member> => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", ...stamp, ...extra,
      });
      return { userId, memberId };
    };
    const board = (name: string) => ctx.db.insert("boards", { organizationId, name, color: "#000", isDefault: false, order: 0, ...stamp });
    const boardId = await board("Vendas");
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, ...stamp });
    const source = (name: string) => ctx.db.insert("leadSources", { organizationId, name, type: "other", isActive: true, createdAt: 0 });
    const field = (key: string, type: Doc<"fieldDefinitions">["type"], extra: Partial<Doc<"fieldDefinitions">> = {}) =>
      ctx.db.insert("fieldDefinitions", { organizationId, name: key, key, type, entityType: "lead", isRequired: false, order: 0, createdAt: 0, ...extra });
    // A mesma chave em contato, de outro tipo, não atrapalha a de lead.
    await field("tipo", "text", { entityType: "contact" });
    await field("tipo", "select", { options: ["Casa", "Apartamento", "Terreno"] });
    await field("obs", "text");
    await field("extras", "multiselect", { options: ["Piscina"] });
    await field("so_contato", "select", { entityType: "contact", options: ["X"] });
    return {
      organizationId, boardId, stageId,
      board2: await board("Locação"),
      site: await source("Site"),
      portal: await source("Portal"),
      ana: await member("Ana", "admin"),
      caio: await member("Caio", "manager"),
      davi: await member("Davi", "agent"),
      eva: await member("Eva", "agent"),
      semRelatorios: await member("Sem", "agent", { permissions: { ...DEFAULT_PERMISSIONS.agent, reports: "none" } }),
      fabio: await member("Fabio", "agent", { removedAt: 1 }),
      robo: await member("Robo", "ai"),
    };
  });
}
type Org = Awaited<ReturnType<typeof seed>>;
const leadDoc = (o: Org, extra: Partial<Doc<"leads">> = {}) => ({
  organizationId: o.organizationId, title: "Lead", boardId: o.boardId, stageId: o.stageId, value: 0, currency: "BRL",
  priority: "medium" as const, temperature: "warm" as const, tags: [], customFields: {}, conversationStatus: "new" as const,
  lastActivityAt: NOW, updatedAt: NOW, createdAt: NOW - DAY, ...extra,
});
const addLead = (t: T, o: Org, extra: Partial<Doc<"leads">> = {}) => t.run((ctx) => ctx.db.insert("leads", leadDoc(o, extra)));
const closed = (type: "won" | "lost", ago = HOUR, extra: Partial<Doc<"leads">> = {}): Partial<Doc<"leads">> => ({ closedType: type, closedAt: NOW - ago, ...extra });

type SplitArgs = FunctionArgs<typeof api.reports.getLeadSplit>;
type Split = NonNullable<FunctionReturnType<typeof api.reports.getLeadSplit>>;
const splitRaw = (t: T, who: Member, o: Org, args: Partial<SplitArgs> & Pick<SplitArgs, "metric" | "splitBy">) =>
  as(t, who).query(api.reports.getLeadSplit, { organizationId: o.organizationId, ...LAST7, ...args });
async function split(...args: Parameters<typeof splitRaw>): Promise<Split> {
  const res = await splitRaw(...args);
  if (!res) throw new Error("null");
  return res;
}
const outcome = (t: T, who: Member, o: Org, extra: { compare?: boolean; boardId?: Id<"boards">; fromDay?: string; toDay?: string } = {}) =>
  as(t, who).query(api.reports.getLeadOutcome, { organizationId: o.organizationId, ...LAST7, ...extra });
const counts = (s: Split) => Object.fromEntries(s.groups.map((g) => [g.label ?? g.kind, g.count]));
const sum = (s: Split) => s.groups.reduce((n, g) => n + g.count, 0);

describe("getLeadSplit", () => {
  test("campo de seleção: opções, outros valores e não preenchido somam o total", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    for (const tipo of ["Casa", "Casa", " Casa ", "Apartamento", "Loft", 7, { x: 1 }, "", null, undefined]) {
      await addLead(t, o, { customFields: tipo === undefined ? {} : { tipo } });
    }
    const res = await split(t, o.ana, o, { metric: "new_leads", splitBy: "custom_field", fieldKey: "tipo" });
    expect(counts(res)).toEqual({ Casa: 3, Apartamento: 1, Terreno: 0, other: 3, empty: 3 });
    expect(res.groups.map((g) => g.label ?? g.kind)).toEqual(["Casa", "Apartamento", "Terreno", "other", "empty"]);
    expect([sum(res), res.total.count, res.truncated]).toEqual([10, 10, false]);
  });

  test("toda divisão de medida de lead soma o total", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await addLead(t, o, { sourceId: o.site, assignedTo: o.davi.memberId, customFields: { tipo: "Casa" } });
    await addLead(t, o, { sourceId: o.portal, assignedTo: o.fabio.memberId, ...closed("won", HOUR, { value: 10 }) });
    await addLead(t, o, { createdAt: NOW - 60 * DAY, assignedTo: o.eva.memberId, ...closed("won", 2 * DAY, { closedOwnerId: o.davi.memberId, value: 5, currency: "USD" }) });
    await addLead(t, o, { ...closed("lost", HOUR, { closedOwnerId: "shared" }) });
    for (const metric of ["new_leads", "sales", "sales_value", "sales_conversion", "lost_leads"] as const) {
      const total = (await split(t, o.ana, o, { metric, splitBy: "total" })).total;
      for (const splitBy of cardSplits(metric)) {
        if (splitBy === "total") continue;
        const res = await split(t, o.ana, o, { metric, splitBy, ...(splitBy === "custom_field" ? { fieldKey: "tipo" } : {}) });
        expect(res.total, `${metric}/${splitBy}`).toEqual(total);
        expect(sum(res), `${metric}/${splitBy}`).toBe(total.count);
        if (total.base !== null) expect(res.groups.reduce((n, g) => n + g.base!, 0)).toBe(total.base);
      }
    }
    const byPerson = await split(t, o.ana, o, { metric: "sales_value", splitBy: "member" });
    expect(byPerson.groups).toMatchObject([
      { kind: "person", label: "Davi", count: 1, values: [{ currency: "USD", total: 5 }] },
      { kind: "removed", label: "Fabio", count: 1, values: [{ currency: "BRL", total: 10 }] },
    ]);
    expect(byPerson.total.values).toEqual([{ currency: "BRL", total: 10 }, { currency: "USD", total: 5 }]);
    expect(counts(await split(t, o.ana, o, { metric: "new_leads", splitBy: "source" }))).toEqual({ Portal: 1, Site: 1, empty: 1 });
  });

  test("conversão é coorte: 3 de 10, sem os ganhos de quem entrou antes", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    for (let i = 0; i < 10; i++) await addLead(t, o, i < 3 ? closed("won") : {});
    for (let i = 0; i < 20; i++) await addLead(t, o, { createdAt: NOW - 60 * DAY, ...closed("won") });
    expect((await split(t, o.ana, o, { metric: "sales_conversion", splitBy: "total" })).total).toMatchObject({ count: 3, base: 10 });
    expect((await split(t, o.ana, o, { metric: "sales", splitBy: "total" })).total).toMatchObject({ count: 23, base: null });
  });

  test("importados e arquivados sem fechamento ficam fora", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const at = NOW - DAY;
    await addLead(t, o);
    await addLead(t, o, { importedAt: at });
    // Importado direto em ganho/perdido: nem venda nem perda. Importado aberto e ganho depois: venda, não contato novo.
    await addLead(t, o, closed("won", DAY, { importedAt: at, value: 900 }));
    await addLead(t, o, closed("lost", DAY, { importedAt: at }));
    await addLead(t, o, closed("won", HOUR, { importedAt: at, value: 50 }));
    // Arquivado aberto, nascido arquivado (contato que não é cliente) e ganho arquivado depois.
    await addLead(t, o, { archivedAt: NOW - HOUR });
    await addLead(t, o, { archivedAt: at });
    await addLead(t, o, closed("won", HOUR, { archivedAt: NOW, value: 7 }));
    const total = async (metric: SplitArgs["metric"]) => (await split(t, o.ana, o, { metric, splitBy: "total" })).total;
    expect((await total("new_leads")).count).toBe(2);
    expect(await total("sales_conversion")).toMatchObject({ count: 1, base: 2 });
    expect((await total("sales")).count).toBe(2);
    expect((await total("sales_value")).values).toEqual([{ currency: "BRL", total: 57 }]);
    expect((await total("lost_leads")).count).toBe(0);
    expect((await outcome(t, o.ana, o))!.current).toMatchObject({ total: 2, won: 1, lost: 0, open: 1 });
  });

  test("só contato comercial conta, como na Central: hóspede, fornecedor e agência não", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const contact = (relation?: Doc<"contacts">["relation"]) =>
      t.run((ctx) => ctx.db.insert("contacts", { organizationId: o.organizationId, tags: [], ...(relation ? { relation } : {}), createdAt: 0, updatedAt: 0 }));
    const partner = await contact("partner");
    const states = [{}, closed("won", HOUR, { value: 10 }), closed("lost")];
    for (const extra of states) {
      await addLead(t, o, extra);
      await addLead(t, o, { ...extra, contactKind: "lead", contactId: await contact("customer") });
      for (const contactKind of ["guest", "supplier", "agency", "other"] as const) await addLead(t, o, { ...extra, contactKind });
      await addLead(t, o, { ...extra, contactId: partner });
    }
    const total = async (metric: SplitArgs["metric"]) => (await split(t, o.ana, o, { metric, splitBy: "total" })).total;
    const outcomeNow = (await outcome(t, o.ana, o))!.current;
    expect(outcomeNow).toMatchObject({ total: 6, won: 2, lost: 2, open: 2, truncated: false });
    expect(await total("new_leads")).toMatchObject({ count: 6 });
    expect(await total("sales_conversion")).toMatchObject({ count: 2, base: 6 });
    expect(await total("sales_value")).toMatchObject({ count: 2, values: [{ currency: "BRL", total: 20 }] });
    expect(await total("lost_leads")).toMatchObject({ count: 2 });
    const central = await as(t, o.ana).query(api.centralAnalytics.getCentralDashboard, {
      organizationId: o.organizationId, fromDate: LAST7.fromDay, toDate: LAST7.toDay,
    });
    expect(central!.totals).toMatchObject({ leads: 6, converted: 2, lost: 2, revenue: 20 });
  });

  test("contatos fora do comercial acima do teto: avisa", { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const add = (n: number) =>
      t.run(async (ctx) => {
        let last: Id<"contacts"> | null = null;
        for (let i = 0; i < n; i++) last = await ctx.db.insert("contacts", { organizationId: o.organizationId, tags: [], relation: "supplier", createdAt: 0, updatedAt: 0 });
        return last!;
      });
    const cuts = async () => [(await split(t, o.ana, o, { metric: "sales", splitBy: "total" })).truncated, (await outcome(t, o.ana, o))!.current.truncated];
    const sale = async (contactId: Id<"contacts">) => await addLead(t, o, closed("won", HOUR, { contactId }));
    const oldest = await add(1);
    // Exatamente o teto, com outros tipos ainda por ler: não há corte.
    await sale(await add(OFF_BUSINESS_CONTACTS_CAP - 1));
    await sale(oldest);
    expect(await cuts()).toEqual([false, false]);
    expect((await split(t, o.ana, o, { metric: "sales", splitBy: "total" })).total.count).toBe(0);
    // Um a mais: avisa, e quem fica de fora da conferência é o mais antigo.
    await sale(await add(1));
    expect(await cuts()).toEqual([true, true]);
    expect((await split(t, o.ana, o, { metric: "sales", splitBy: "total" })).total.count).toBe(1);
  });

  test("asOf: só o que entrou e fechou até ali, e o mesmo resultado do desfecho anterior", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const asOf = NOW - 7 * DAY;
    const before = { createdAt: NOW - 10 * DAY };
    await addLead(t, o, { ...before, ...closed("won", 7 * DAY, { value: 10 }) });
    await addLead(t, o, { ...before, ...closed("won", 7 * DAY - 1, { value: 90 }) });
    await addLead(t, o, { ...before, ...closed("lost", 8 * DAY) });
    await addLead(t, o, { createdAt: asOf });
    await addLead(t, o, { createdAt: asOf + 1 });
    await addLead(t, o, { ...before, archivedAt: asOf + 1 });
    await addLead(t, o, { ...before, archivedAt: asOf });
    const period = { fromDay: "2026-12-02", toDay: "2026-12-08" };
    const at = async (metric: SplitArgs["metric"], extra: Partial<SplitArgs> = { asOf }) => {
      const res = await split(t, o.ana, o, { metric, splitBy: "total", ...period, ...extra });
      expect(returnsMismatch(leadSplitReturns, res)).toBeNull();
      // Medida de lead é cortada no instante e não depende de coleta.
      expect("wholeDays" in res || "measuredSince" in res).toBe(false);
      return res.total;
    };
    expect(await at("new_leads")).toMatchObject({ count: 5 });
    expect(await at("sales_conversion")).toMatchObject({ count: 1, base: 5 });
    expect(await at("sales")).toMatchObject({ count: 1 });
    expect(await at("sales_value")).toMatchObject({ values: [{ currency: "BRL", total: 10 }] });
    expect(await at("lost_leads")).toMatchObject({ count: 1 });
    expect((await outcome(t, o.ana, o, { compare: true }))!.previous).toMatchObject({ total: 5, won: 1, lost: 1, open: 3, asOf });

    expect(await at("new_leads", {})).toMatchObject({ count: 5 }); // entra o de asOf + 1, sai o arquivado depois
    expect(await at("sales", {})).toMatchObject({ count: 2 });
    expect(await at("new_leads", { asOf: 0 })).toMatchObject({ count: 0 });
    const days = await split(t, o.ana, o, { metric: "sales", splitBy: "day", ...period, asOf: NOW - 12 * DAY });
    expect(days.groups.map((g) => g.count)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    await expect(at("sales", { asOf: Infinity })).rejects.toThrow(/Instante de comparação/);
  });

  test("medidas de coleta: desde quando a conta mede, e dias inteiros com asOf", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const read = async (metric: SplitArgs["metric"], extra: Partial<SplitArgs> = {}) => {
      const res = await split(t, o.ana, o, { metric, splitBy: "total", ...extra });
      expect(returnsMismatch(leadSplitReturns, res)).toBeNull();
      return res;
    };
    const row = (metric: string, dim: string, day: string, hour: number, organizationId = o.organizationId) =>
      t.run((ctx) => ctx.db.insert("metricsDaily", { organizationId, metric, dim, day, hours: Array.from({ length: 24 }, (_, h) => (h === hour ? 1 : 0)), total: 1, updatedAt: 0 }));
    await row("messages_in", "whatsapp", "2026-11-01", 12, (await seed(t)).organizationId);
    expect(await read("inbound_messages")).toMatchObject({ measured: true, measuredSince: null });

    // 10/12, 2h em UTC = 09/12, 23h em São Paulo.
    await row("messages_in", "whatsapp", "2026-12-10", 2);
    await row("messages_in", "whatsapp", "2026-12-12", 12);
    // Mesma origem, sem linha própria antes: medida desde o mesmo dia. Pedido de ajuda é outra origem.
    await row("reply_time", "ai:lt1m", "2026-12-11", 12);
    expect((await read("inbound_messages")).measuredSince).toBe("2026-12-09");
    expect((await read("response_time")).measuredSince).toBe("2026-12-09");
    expect((await read("ai_help_requests")).measuredSince).toBeNull();
    // Métrica só ao vivo prova que a coleta já corria para todas, com zero.
    await row("stage_moves", "a>b", "2026-12-08", 12);
    for (const metric of ["ai_help_requests", "inbound_messages"] as const) expect((await read(metric)).measuredSince).toBe("2026-12-08");

    const end = Date.UTC(2026, 11, 16, 3); // fim de 15/12 em São Paulo
    expect(await read("inbound_messages", { asOf: NOW })).toMatchObject({ wholeDays: true, total: { count: 2 } });
    expect((await read("inbound_messages", { asOf: end - 1 })).wholeDays).toBe(false);
    expect("wholeDays" in (await read("inbound_messages"))).toBe(false);
    vi.stubEnv("METRICS_ROLLUP", "");
    expect(await read("inbound_messages")).toMatchObject({ measured: false, measuredSince: null });
  });

  test("mais origens que o teto: avisa", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const more = (n: number) =>
      t.run(async (ctx) => {
        for (let i = 0; i < n; i++) await ctx.db.insert("leadSources", { organizationId: o.organizationId, name: `Origem ${i}`, type: "other", isActive: true, createdAt: 0 });
      });
    await more(SOURCES_CAP - 2);
    expect((await split(t, o.ana, o, { metric: "new_leads", splitBy: "source" })).truncated).toBe(false);
    await more(1);
    expect((await split(t, o.ana, o, { metric: "new_leads", splitBy: "source" })).truncated).toBe(true);
    expect((await split(t, o.ana, o, { metric: "new_leads", splitBy: "total" })).truncated).toBe(false);
  });

  test("por dia: dias locais, com os zerados", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await addLead(t, o, { createdAt: Date.UTC(2026, 11, 10, 2, 59) }); // 09/12, 23h59
    await addLead(t, o, { createdAt: Date.UTC(2026, 11, 10, 3, 0) }); // 10/12, 0h
    await addLead(t, o, { createdAt: Date.UTC(2026, 11, 9, 2, 59) }); // 08/12: fora
    const res = await split(t, o.ana, o, { metric: "new_leads", splitBy: "day" });
    expect(res.groups.map((g) => [g.key, g.count])).toEqual([
      ["2026-12-09", 1], ["2026-12-10", 1], ["2026-12-11", 0], ["2026-12-12", 0], ["2026-12-13", 0], ["2026-12-14", 0], ["2026-12-15", 0],
    ]);
  });

  test("filtros por funil, origem e pessoa", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await addLead(t, o, { boardId: o.board2, sourceId: o.site });
    await addLead(t, o, { assignedTo: o.davi.memberId, sourceId: o.site });
    await addLead(t, o);
    const total = async (who: Member, extra: Partial<SplitArgs>) => (await split(t, who, o, { metric: "new_leads", splitBy: "total", ...extra })).total.count;
    expect(await total(o.ana, { boardId: o.board2 })).toBe(1);
    expect(await total(o.ana, { sourceId: o.site })).toBe(2);
    expect(await total(o.ana, { memberId: o.davi.memberId })).toBe(1);
    expect(await total(o.davi, { memberId: o.davi.memberId })).toBe(1);
    await expect(total(o.davi, { memberId: o.eva.memberId })).rejects.toThrow(/própria ficha/);
    const other = await seed(t);
    await expect(total(o.ana, { boardId: other.boardId })).rejects.toThrow(/Funil não encontrado/);
    await expect(total(o.ana, { sourceId: other.site })).rejects.toThrow(/Origem não encontrada/);
    await expect(total(o.ana, { memberId: other.davi.memberId })).rejects.toThrow(/Pessoa não encontrada/);
    await expect(outcome(t, o.ana, o, { boardId: other.boardId })).rejects.toThrow(/Funil não encontrado/);
  });

  test("tempo de resposta, mensagens e pedidos da IA saem do rollup, nos dias locais", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const row = (metric: string, dim: string, day: string, hour: number, n: number, organizationId = o.organizationId) =>
      t.run((ctx) => ctx.db.insert("metricsDaily", { organizationId, metric, dim, day, hours: Array.from({ length: 24 }, (_, h) => (h === hour ? n : 0)), total: n, updatedAt: 0 }));
    await row("messages_in", "whatsapp", "2026-12-10", 2, 4); // 09/12, 23h
    await row("messages_in", "instagram", "2026-12-10", 12, 1);
    await row("messages_in", "whatsapp", "2026-12-09", 1, 50); // 08/12: fora
    await row("messages_in", "whatsapp", "2026-12-16", 1, 2); // 15/12, 22h
    await row("messages_in", "whatsapp", "2026-12-10", 12, 99, (await seed(t)).organizationId);
    await row("reply_time", "ai:lt1m", "2026-12-10", 12, 2);
    await row("reply_time", "human:lt1m", "2026-12-10", 12, 1);
    await row("reply_time", "human:lt1h", "2026-12-10", 12, 4);
    for (const [dim, n] of [["ai_tool", 2], ["bot_suspect", 1], ["human", 30], ["unknown", 30]] as const) await row("handoffs", dim, "2026-12-10", 12, n);

    const messages = await split(t, o.ana, o, { metric: "inbound_messages", splitBy: "day" });
    expect(messages.groups.map((g) => g.count)).toEqual([4, 1, 0, 0, 0, 0, 2]);
    expect(messages.total.count).toBe(7);
    const time = await split(t, o.ana, o, { metric: "response_time", splitBy: "total" });
    expect([time.total.count, time.medianBucket, time.groups.map((g) => g.count)]).toEqual([7, "lt1h", [3, 0, 0, 4, 0, 0, 0]]);
    expect((await split(t, o.ana, o, { metric: "ai_help_requests", splitBy: "total" })).total.count).toBe(3);
    await expect(split(t, o.ana, o, { metric: "inbound_messages", splitBy: "total", boardId: o.boardId })).rejects.toThrow(/ainda não disponível/);
    vi.stubEnv("METRICS_ROLLUP", "");
    expect((await split(t, o.ana, o, { metric: "inbound_messages", splitBy: "total" })).measured).toBe(false);
  });

  test("combinação fora do registro e campo inexistente ou de tipo não permitido: erro", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    for (const metric of CARD_METRICS) {
      for (const splitBy of CARD_SPLITS) {
        const call = splitRaw(t, o.ana, o, { metric, splitBy, ...(splitBy === "custom_field" ? { fieldKey: "tipo" } : {}) });
        if (cardSplits(metric).includes(splitBy)) expect(returnsMismatch(leadSplitReturns, await call), `${metric}/${splitBy}`).toBeNull();
        else await expect(call, `${metric}/${splitBy}`).rejects.toThrow(/Combinação/);
      }
    }
    const field = (fieldKey: string | undefined) => splitRaw(t, o.ana, o, { metric: "new_leads", splitBy: "custom_field", fieldKey });
    await expect(field(undefined)).rejects.toThrow(/Combinação/);
    await expect(field("x".repeat(65))).rejects.toThrow(/Combinação/);
    await expect(field("nao_existe")).rejects.toThrow(/não encontrado/);
    await expect(field("so_contato")).rejects.toThrow(/não encontrado/);
    await expect(field("obs")).rejects.toThrow(/campo de seleção/);
    await expect(field("extras")).rejects.toThrow(/campo de seleção/);
    await expect(splitRaw(t, o.ana, o, { metric: "new_leads", splitBy: "total", fieldKey: "tipo" })).rejects.toThrow(/Combinação/);
    const other = await seed(t);
    await t.run((ctx) => ctx.db.insert("fieldDefinitions", { organizationId: other.organizationId, name: "x", key: "alheio", type: "select", options: ["A"], isRequired: false, order: 0, createdAt: 0 }));
    await expect(field("alheio")).rejects.toThrow(/não encontrado/);
  });
});

describe("getLeadOutcome", () => {
  test("as três partes somam quem entrou; o anterior vale no mesmo ponto", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await addLead(t, o, closed("won"));
    await addLead(t, o, closed("lost"));
    await addLead(t, o, { boardId: o.board2 });
    await addLead(t, o, { createdAt: NOW - 60 * DAY, ...closed("won") });
    // 02/12 a 08/12; mesmo ponto = NOW menos 7 dias.
    const before = { createdAt: NOW - 10 * DAY };
    await addLead(t, o, { ...before, ...closed("won", 7 * DAY) });
    await addLead(t, o, { ...before, ...closed("won", 7 * DAY - 1) });
    await addLead(t, o, { ...before, ...closed("lost", DAY) });
    // Criado em 08/12, um instante depois do mesmo ponto: fora.
    await addLead(t, o, { createdAt: NOW - 7 * DAY + 1 });
    // Arquivado depois do mesmo ponto ainda conta lá; antes, não.
    await addLead(t, o, { ...before, archivedAt: NOW - 7 * DAY + 1 });
    await addLead(t, o, { ...before, archivedAt: NOW - 7 * DAY });
    const res = await outcome(t, o.ana, o, { compare: true });
    expect(res).toEqual({
      current: { fromDay: "2026-12-09", toDay: "2026-12-15", total: 3, won: 1, lost: 1, open: 1, truncated: false },
      previous: { fromDay: "2026-12-02", toDay: "2026-12-08", total: 4, won: 1, lost: 0, open: 3, truncated: false, asOf: NOW - 7 * DAY },
    });
    expect(returnsMismatch(leadOutcomeReturns, res)).toBeNull();
    expect(await outcome(t, o.ana, o, { boardId: o.board2 })).toMatchObject({ current: { total: 1, open: 1 }, previous: null });
  });
});

describe("tetos e acesso", () => {
  test("acima do teto de leads: truncated", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < SPLIT_LEADS_CAP; i++) await ctx.db.insert("leads", leadDoc(o));
    });
    const total = () => split(t, o.ana, o, { metric: "new_leads", splitBy: "total" });
    expect(await total()).toMatchObject({ total: { count: SPLIT_LEADS_CAP }, truncated: false });
    await addLead(t, o);
    expect(await total()).toMatchObject({ total: { count: SPLIT_LEADS_CAP }, truncated: true });
    expect(await outcome(t, o.ana, o)).toMatchObject({ current: { total: OUTCOME_LEADS_CAP, truncated: true } });
    expect(await outcome(t, o.ana, o, { compare: true })).toMatchObject({ current: { total: OUTCOME_COMPARE_LEADS_CAP, truncated: true } });
  });

  test("importação grande não gasta o teto dos leads criados", { timeout: 120_000 }, async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    await addLead(t, o, { createdAt: NOW - 2 * DAY });
    await t.run(async (ctx) => {
      for (let i = 0; i <= SPLIT_LEADS_CAP; i++) await ctx.db.insert("leads", leadDoc(o, { importedAt: NOW - DAY }));
    });
    expect(await split(t, o.ana, o, { metric: "new_leads", splitBy: "total" })).toMatchObject({ total: { count: 1 }, truncated: false });
    expect(await outcome(t, o.ana, o)).toMatchObject({ current: { total: 1, truncated: false } });
  });

  test("período de 93 dias: erro", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const period = { fromDay: "2026-09-14", toDay: "2026-12-15" };
    await expect(splitRaw(t, o.ana, o, { metric: "new_leads", splitBy: "total", ...period })).rejects.toThrow(/máximo de 92/);
    await expect(outcome(t, o.ana, o, period)).rejects.toThrow(/máximo de 92/);
  });

  test("matriz: gestão e atendente veem a conta; carteira recebe null; por pessoa só a gestão", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t);
    const scoped = await seed(t, { memberScope: true });
    for (const x of [o, scoped]) await addLead(t, x);
    const one = { metric: "new_leads", splitBy: "total" } as const;
    const byPerson = { metric: "new_leads", splitBy: "member" } as const;
    for (const [x, who] of [[o, o.ana], [o, o.caio], [scoped, scoped.ana], [scoped, scoped.caio]] as const) {
      expect((await split(t, who, x, one)).total.count).toBe(1);
      expect((await split(t, who, x, byPerson)).total.count).toBe(1);
      expect((await outcome(t, who, x))!.current.total).toBe(1);
    }
    expect((await split(t, o.davi, o, one)).total.count).toBe(1);
    expect((await outcome(t, o.davi, o))!.current.total).toBe(1);
    expect(await splitRaw(t, scoped.davi, scoped, one)).toBeNull();
    expect(await outcome(t, scoped.davi, scoped)).toBeNull();
    for (const x of [o, scoped]) await expect(splitRaw(t, x.davi, x, byPerson)).rejects.toThrow(/própria ficha/);
    for (const [who, error] of [
      [o.robo, /não tem acesso/], [o.semRelatorios, /Permissão/], [o.fabio, /Not authorized/], [scoped.ana, /Not authorized/],
    ] as const) {
      await expect(splitRaw(t, who, o, one)).rejects.toThrow(error);
      await expect(outcome(t, who, o)).rejects.toThrow(error);
    }
  });

  test("sem o módulo: erro; env desligada: recusa antes da autenticação", async () => {
    const t = convexTest(schema, modules);
    const o = await seed(t, { central: false });
    await expect(splitRaw(t, o.ana, o, { metric: "new_leads", splitBy: "total" })).rejects.toThrow(/Módulo não habilitado: Relatórios/);
    await expect(outcome(t, o.ana, o)).rejects.toThrow(/Módulo não habilitado: Relatórios/);
    vi.stubEnv("REPORTS_V2", "");
    const base = { organizationId: o.organizationId, ...LAST7 };
    for (const client of [t, as(t, o.ana)]) {
      await expect(client.query(api.reports.getLeadSplit, { ...base, metric: "new_leads", splitBy: "total" })).rejects.toThrow(/não estão ligados/);
      await expect(client.query(api.reports.getLeadOutcome, base)).rejects.toThrow(/não estão ligados/);
    }
  });
});
