/// <reference types="vite/client" />
/**
 * Backfill dos carimbos de contato (`opsLeadContact.internalBackfillLeadContact`, PR-B):
 *  - dry run não escreve e devolve contagens (por campo, por tipo, puladas, desconhecidas, sem mensagem);
 *  - real escreve pela porta, encadeia as páginas pelo cursor e grava UM audit por org;
 *  - retomada pelo cursor (página a página) cobre todos os leads sem repetir;
 *  - segunda passada não escreve nada (idempotente) e carimbo ao vivo mais novo nunca regride;
 *  - `organizationId` restringe à org (leads de outra org intocados).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { GOOD_PAGES_BEFORE_PROBE, nextSizeAfterGoodPage } from "./opsLeadContact";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
vi.setConfig({ testTimeout: 30_000 });

const T0 = new Date("2026-12-01T12:00:00Z").getTime();
const MIN = 60_000;

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0 + 1_000 * MIN);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

type Msg = {
  direction: "inbound" | "outbound" | "internal";
  senderType: "contact" | "human" | "ai";
  withSender?: boolean;
  isInternal?: boolean;
  metadata?: Record<string, unknown>;
  failed?: boolean;
  at: number;
};

async function seedOrg(name: string, leads: Array<{ conversations: Msg[][] }>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name,
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", {});
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Davi Moreira", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const leadIds: Id<"leads">[] = [];
    for (const [i, spec] of leads.entries()) {
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `Lead ${i + 1}`, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      leadIds.push(leadId);
      for (const msgs of spec.conversations) {
        const conversationId = await ctx.db.insert("conversations", {
          organizationId, leadId, channel: "whatsapp", status: "active", messageCount: msgs.length,
          // Valor de propósito ABSURDO: o backfill nunca pode usar `lastMessageAt`.
          lastMessageAt: T0 + 99_999 * MIN,
          createdAt: now, updatedAt: now,
        });
        for (const m of msgs) {
          await ctx.db.insert("messages", {
            organizationId, conversationId, leadId, direction: m.direction, senderType: m.senderType,
            ...(m.withSender === false || m.senderType === "contact" ? {} : { senderId: memberId }),
            content: "texto", contentType: "text", isInternal: m.isInternal ?? m.direction === "internal",
            ...(m.metadata ? { metadata: m.metadata } : {}), ...(m.failed ? { deliveryStatus: "failed" as const } : {}), createdAt: m.at,
          });
        }
      }
    }
    return { organizationId, leadIds };
  });
}

/** Lead "completo": cliente, humano, IA, nota interna mais nova, campanha, inbound importado (data falsa), saudação do aparelho. */
const FULL: Msg[] = [
  { direction: "inbound", senderType: "contact", at: T0 + 1 * MIN },
  { direction: "outbound", senderType: "human", at: T0 + 2 * MIN },
  { direction: "outbound", senderType: "ai", metadata: { aiDraft: { approvedBy: "x" } }, at: T0 + 3 * MIN },
  { direction: "internal", senderType: "human", at: T0 + 50 * MIN },
  { direction: "outbound", senderType: "human", metadata: { campaign: { campaignId: "c" } }, at: T0 + 4 * MIN },
  { direction: "inbound", senderType: "contact", metadata: { importedFromHistory: true }, at: T0 + 60 * MIN },
  { direction: "outbound", senderType: "human", withSender: false, metadata: { via: "device", autoReply: true }, at: T0 + 5 * MIN },
  { direction: "outbound", senderType: "human", withSender: false, at: T0 + 70 * MIN }, // sem marca nem remetente: desconhecida
  { direction: "outbound", senderType: "human", failed: true, at: T0 + 80 * MIN }, // envio que falhou: não carimba
  { direction: "inbound", senderType: "contact", at: T0 + 5_000 * MIN }, // data no futuro (relógio do teste em T0 + 1.000 min)
];
const AUTOMATED_ONLY: Msg[] = [
  { direction: "outbound", senderType: "human", withSender: false, metadata: { schedNotice: { event: "reminder_day_before" } }, at: T0 + 7 * MIN },
];

const run = (args: Record<string, unknown>) => t.mutation(internal.opsLeadContact.internalBackfillLeadContact, args);
const leadOf = (id: Id<"leads">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const backfillAudits = (organizationId: Id<"organizations">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).filter(
      (l) => (l.metadata as { op?: string } | undefined)?.op === "opsLeadContact.internalBackfillLeadContact"
    )
  );

describe("internalBackfillLeadContact", () => {
  test("dry run não escreve e devolve contagens (sem nomes)", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [] }, { conversations: [AUTOMATED_ONLY] }]);
    const res = await run({ organizationId: a.organizationId });
    expect(res.dryRun).toBe(true);
    expect(res.isDone).toBe(true);
    expect(res.scheduledNext).toBe(false);
    expect(res.page).toMatchObject({
      scanned: 3,
      leadsWritten: 2,
      leadsWithoutMessages: 1,
      wouldWrite: { customer: 1, human: 1, ai: 1, team: 1, automated: 2 },
      classified: { customer: 1, human: 1, ai: 1, automated: 3 },
      skipped: { internal: 1, imported_inbound: 1, test_command: 0, demo: 0, failed_delivery: 1, future_date: 1 },
      unclassified: { human_without_sender: 1, inbound_not_contact: 0, outbound_contact_sender: 0, unknown_direction: 0 },
    });
    expect(JSON.stringify(res)).not.toMatch(/Davi|Lead 1|texto/);
    for (const id of a.leadIds) {
      const lead = await leadOf(id);
      expect(lead.lastTeamContactAt).toBeUndefined();
      expect(lead.lastCustomerMessageAt).toBeUndefined();
      expect(lead.lastAutomatedMessageAt).toBeUndefined();
    }
  });

  test("real: grava pela porta (Math.max por tipo, nunca lastMessageAt), encadeia páginas, idempotente, só a org pedida", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [] }, { conversations: [AUTOMATED_ONLY] }]);
    const b = await seedOrg("Org B", [{ conversations: [FULL] }]);
    const before = await leadOf(a.leadIds[0]);

    const first = await run({ organizationId: a.organizationId, dryRun: false, pageSize: 1, delayMs: 0 });
    expect(first.scheduledNext).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const full = await leadOf(a.leadIds[0]);
    expect(full).toMatchObject({
      lastCustomerMessageAt: T0 + 1 * MIN, // o importado (60 min, data da importação) foi pulado
      lastHumanMessageAt: T0 + 2 * MIN,
      lastAiMessageAt: T0 + 3 * MIN,
      lastTeamContactAt: T0 + 3 * MIN, // a nota interna (50 min) não conta
      lastAutomatedMessageAt: T0 + 5 * MIN,
    });
    expect(full.lastActivityAt).toBe(before.lastActivityAt);
    expect(full.updatedAt).toBe(before.updatedAt);
    const empty = await leadOf(a.leadIds[1]);
    expect(empty.lastTeamContactAt).toBeUndefined();
    expect(empty.lastAutomatedMessageAt).toBeUndefined();
    const automated = await leadOf(a.leadIds[2]);
    expect(automated.lastAutomatedMessageAt).toBe(T0 + 7 * MIN);
    expect(automated.lastTeamContactAt).toBeUndefined();

    // Outra org intocada.
    const other = await leadOf(b.leadIds[0]);
    expect(other.lastTeamContactAt).toBeUndefined();
    expect(other.lastCustomerMessageAt).toBeUndefined();

    // UM audit na org, no fim da cadeia.
    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId)).collect()).filter(
        (l) => (l.metadata as { op?: string } | undefined)?.op === "opsLeadContact.internalBackfillLeadContact"
      )
    );
    expect(audits).toHaveLength(1);
    // 3 páginas de 1 lead + a página final vazia que fecha o cursor.
    expect(audits[0].metadata).toMatchObject({ scanned: 3, leadsWritten: 2, pages: 4 });

    // Segunda passada: nada a escrever.
    const again = await run({ organizationId: a.organizationId, dryRun: true, countAll: false });
    expect(again.page.leadsWritten).toBe(0);
    expect(Object.values(again.page.wouldWrite).every((n) => n === 0)).toBe(true);
  });

  test("retomada pelo cursor: páginas de 1 cobrem todos os leads sem repetir", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [AUTOMATED_ONLY] }, { conversations: [FULL] }]);
    let cursor: string | null = null;
    let scanned = 0;
    let pages = 0;
    for (;;) {
      const res: { page: { scanned: number }; isDone: boolean; continueCursor: string | null } = await run({
        organizationId: a.organizationId, dryRun: false, cursor, pageSize: 1, delayMs: 0,
      });
      // a própria execução agenda a próxima página; aqui seguimos à mão e cancelamos a agendada.
      await t.run(async (ctx) => {
        for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
          if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
        }
      });
      scanned += res.page.scanned;
      pages++;
      if (res.isDone) break;
      cursor = res.continueCursor;
      expect(pages).toBeLessThan(10);
    }
    expect(scanned).toBe(3);
    for (const id of a.leadIds) expect((await leadOf(id)).lastAutomatedMessageAt).toBeDefined();
  });

  test("carimbo ao vivo mais novo nunca regride; mais antigo é completado", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }]);
    await t.run((ctx) => ctx.db.patch(a.leadIds[0], { lastHumanMessageAt: T0 + 500 * MIN, lastTeamContactAt: T0 + 500 * MIN }));
    await run({ organizationId: a.organizationId, dryRun: false });
    const lead = await leadOf(a.leadIds[0]);
    expect(lead.lastHumanMessageAt).toBe(T0 + 500 * MIN);
    expect(lead.lastTeamContactAt).toBe(T0 + 500 * MIN);
    expect(lead.lastAiMessageAt).toBe(T0 + 3 * MIN);
    expect(lead.lastCustomerMessageAt).toBe(T0 + 1 * MIN);
  });

  /** Põe UMA mensagem grande (só o tamanho importa) na conversa do lead e devolve os bytes estimados do lead inteiro. */
  async function makeHeavy(leadId: Id<"leads">, organizationId: Id<"organizations">, chars: number) {
    return await t.run(async (ctx) => {
      const conversation = (await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", leadId)).first())!;
      await ctx.db.insert("messages", {
        organizationId, conversationId: conversation._id, leadId, direction: "inbound", senderType: "contact",
        content: "x".repeat(chars), contentType: "text", isInternal: false, createdAt: T0 + 9 * MIN,
      });
      return await leadBytes(ctx, leadId);
    });
  }
  async function leadBytes(ctx: { db: { get: (id: Id<"leads">) => Promise<unknown>; query: (t: "conversations" | "messages") => any } }, leadId: Id<"leads">) {
    const lead = await ctx.db.get(leadId);
    const convs = await ctx.db.query("conversations").withIndex("by_lead", (q: any) => q.eq("leadId", leadId)).collect();
    const size = (d: unknown) => new TextEncoder().encode(JSON.stringify(d)).length;
    let bytes = size(lead);
    for (const c of convs) {
      bytes += size(c);
      const msgs = await ctx.db.query("messages").withIndex("by_conversation", (q: any) => q.eq("conversationId", c._id)).collect();
      for (const m of msgs) bytes += size(m);
    }
    return bytes;
  }

  test("dry run sem countAll: orçamento estourado devolve budgetHit, o cursor a refazer, o tamanho sugerido e a página SEGUINTE em continueCursor", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [[]] }, { conversations: [AUTOMATED_ONLY] }]);
    const heavy = await makeHeavy(a.leadIds[1], a.organizationId, 20_000);
    const res = await run({ organizationId: a.organizationId, pageSize: 2, bytesBudget: heavy - 1 });
    expect(res).toMatchObject({ budgetHit: true, scheduledNext: false, cursor: null, isDone: false, nextPageSize: 1 });
    // Antes devolvia null aqui: um script que segue `continueCursor` parava no começo da tabela.
    expect(res.continueCursor).toEqual(expect.any(String));
    expect(res.totals.scanned).toBe(0);
    expect((await leadOf(a.leadIds[0])).lastCustomerMessageAt).toBeUndefined();
    // Refazer a página cortada com o tamanho sugerido conta o primeiro lead.
    const redo = await run({ organizationId: a.organizationId, pageSize: res.nextPageSize, cursor: res.cursor, bytesBudget: heavy - 1 });
    expect(redo.page.scanned).toBe(1);
    expect(redo.budgetHit).toBe(false);
  });

  test("orçamento conferido a CADA mensagem: lead pesado é cortado no meio da conversa e não soma nada nas contagens", async () => {
    const a = await seedOrg("Org A", [{ conversations: [[]] }]);
    const leadId = a.leadIds[0];
    // 10 mensagens de ~10 kB na MESMA conversa; orçamento que cabe o lead, a conversa e ~2 mensagens.
    const small = await t.run((ctx) => leadBytes(ctx, leadId));
    let one = 0;
    await t.run(async (ctx) => {
      const conversation = (await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", leadId)).first())!;
      for (let i = 0; i < 10; i++) {
        const id = await ctx.db.insert("messages", {
          organizationId: a.organizationId, conversationId: conversation._id, leadId, direction: "inbound", senderType: "contact",
          content: "y".repeat(10_000), contentType: "text", isInternal: false, createdAt: T0 + i,
        });
        one = new TextEncoder().encode(JSON.stringify(await ctx.db.get(id))).length;
      }
    });
    const budget = small + Math.floor(2.5 * one);
    const res = await run({ organizationId: a.organizationId, pageSize: 1, bytesBudget: budget });
    expect(res.budgetHit).toBe(false);
    expect(res.page.leadsSkippedOverBudget).toBe(1);
    // Parou na 1ª mensagem acima do orçamento, não depois de ler a conversa inteira (≈ 10 × 10 kB).
    expect(res.bytesRead).toBeLessThanOrEqual(budget + one);
    // Lead pulado: só `scanned` e o contador entram; nada do que foi lido dele.
    expect(res.page).toMatchObject({ scanned: 1, messagesRead: 0, conversationsRead: 0, leadsWritten: 0, leadsWithoutMessages: 0, classified: { customer: 0 } });
    expect((await leadOf(leadId)).lastCustomerMessageAt).toBeUndefined();
  });

  test("trecho pesado e estável: a cadeia não oscila (cortes limitados) e carimba todos", async () => {
    const specs = Array.from({ length: 20 }, () => ({ conversations: [[]] as Msg[][] }));
    const a = await seedOrg("Org A", specs);
    let size = 0;
    for (const id of a.leadIds) size = Math.max(size, await makeHeavy(id, a.organizationId, 5_000));
    // Cabem 3 leads por execução; pedido 8.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await run({ organizationId: a.organizationId, dryRun: false, pageSize: 8, delayMs: 0, bytesBudget: Math.floor(3.5 * size) });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      log.mockRestore();
    }
    for (const id of a.leadIds) expect((await leadOf(id)).lastCustomerMessageAt).toBe(T0 + 9 * MIN);
    const [audit] = await backfillAudits(a.organizationId);
    expect(audit.metadata).toMatchObject({ scanned: 20, leadsWritten: 20, leadsSkippedOverBudget: 0 });
    // 8 → 4 → teto 3; um teste de teto maior a cada 8 páginas boas. Dobrar de volta dava ~10 cortes aqui.
    const halvings = (audit.metadata as { budgetHalvings?: number }).budgetHalvings;
    expect(halvings).toBeGreaterThanOrEqual(2);
    expect(halvings).toBeLessThanOrEqual(3);
  });

  test("cadeia real: página acima do orçamento é repetida com metade do tamanho, mesmos totais, e termina com tudo carimbado", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [[]] }, { conversations: [AUTOMATED_ONLY] }]);
    const heavy = await makeHeavy(a.leadIds[1], a.organizationId, 20_000);
    const first = await t.run((ctx) => leadBytes(ctx, a.leadIds[0]));
    expect(first).toBeGreaterThan(200);
    // Cada lead sozinho cabe; o primeiro + o pesado não.
    const res = await run({ organizationId: a.organizationId, dryRun: false, pageSize: 4, delayMs: 0, bytesBudget: heavy + 100 });
    expect(res).toMatchObject({ budgetHit: true, scheduledNext: true, nextPageSize: 2 });
    expect(res.totals.scanned).toBe(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect((await leadOf(a.leadIds[0])).lastCustomerMessageAt).toBe(T0 + 1 * MIN);
    expect((await leadOf(a.leadIds[1])).lastCustomerMessageAt).toBe(T0 + 9 * MIN);
    expect((await leadOf(a.leadIds[2])).lastAutomatedMessageAt).toBe(T0 + 7 * MIN);
    const [audit] = await backfillAudits(a.organizationId);
    // Página cortada não entra nos totais: cada lead contado UMA vez.
    expect(audit.metadata).toMatchObject({ scanned: 3, leadsWritten: 3, leadsSkippedOverBudget: 0 });
  });

  test("página de 1 lead ainda acima do orçamento: pula ESSE lead (contado) e a cadeia segue", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [[]] }, { conversations: [AUTOMATED_ONLY] }]);
    const heavy = await makeHeavy(a.leadIds[1], a.organizationId, 20_000);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await run({ organizationId: a.organizationId, dryRun: false, pageSize: 2, delayMs: 0, bytesBudget: heavy - 100 });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('"leadSkippedOverBudget":true') && l.includes('"cursor"'))).toBe(true);
      expect(lines.some((l) => l.includes('"budgetHit":true') && l.includes('"nextPageSize":1'))).toBe(true);
      expect(lines.join("\n")).not.toMatch(/Davi|Lead 2|xxxx/);
    } finally {
      log.mockRestore();
    }
    expect((await leadOf(a.leadIds[0])).lastCustomerMessageAt).toBe(T0 + 1 * MIN);
    expect((await leadOf(a.leadIds[1])).lastCustomerMessageAt).toBeUndefined();
    expect((await leadOf(a.leadIds[2])).lastAutomatedMessageAt).toBe(T0 + 7 * MIN);
    const [audit] = await backfillAudits(a.organizationId);
    expect(audit.metadata).toMatchObject({ scanned: 3, leadsWritten: 2, leadsSkippedOverBudget: 1 });
  });

  test("conversa velha e ATIVA é lida primeiro: o teto de 40 mensagens não a mata", async () => {
    const a = await seedOrg("Org A", [{ conversations: [] }]);
    const leadId = a.leadIds[0];
    await t.run(async (ctx) => {
      const mkConv = (channel: "whatsapp" | "instagram" | "webchat", lastMessageAt: number) =>
        ctx.db.insert("conversations", { organizationId: a.organizationId, leadId, channel, status: "active", messageCount: 20, lastMessageAt, createdAt: T0, updatedAt: T0 });
      // Criada PRIMEIRO (a mais velha), mas é a viva: o cliente escreveu por último aqui.
      const active = await mkConv("whatsapp", T0 + 900 * MIN);
      await ctx.db.insert("messages", {
        organizationId: a.organizationId, conversationId: active, leadId, direction: "inbound", senderType: "contact",
        content: "ainda tenho interesse", contentType: "text", isInternal: false, createdAt: T0 + 900 * MIN,
      });
      // Duas conversas mais novas e paradas, com 20 mensagens da equipe cada (enchem o teto de 40).
      for (const channel of ["instagram", "webchat"] as const) {
        const idle = await mkConv(channel, T0 + 10 * MIN);
        for (let i = 0; i < 20; i++) {
          await ctx.db.insert("messages", {
            organizationId: a.organizationId, conversationId: idle, leadId, direction: "outbound", senderType: "ai",
            content: "olá", contentType: "text", isInternal: false, createdAt: T0 + i,
          });
        }
      }
    });
    await run({ organizationId: a.organizationId, dryRun: false });
    const lead = await leadOf(leadId);
    expect(lead.lastCustomerMessageAt).toBe(T0 + 900 * MIN);
    expect(lead.lastAiMessageAt).toBeDefined();
  });

  test("sem organizationId percorre a tabela toda; pageSize acima do teto é limitado", async () => {
    await seedOrg("Org A", [{ conversations: [FULL] }]);
    await seedOrg("Org B", [{ conversations: [AUTOMATED_ONLY] }]);
    const res = await run({ pageSize: 10_000 });
    expect(res.page.scanned).toBe(2);
    expect(res.page.leadsWritten).toBe(2);
  });
});

describe("nextSizeAfterGoodPage (pura)", () => {
  test("sem corte: mantém o pedido", () => {
    expect(nextSizeAfterGoodPage({ pageSize: 150, basePageSize: 150, goodStreak: 0 })).toEqual({ pageSize: 150, goodStreak: 0 });
  });
  test("depois de um corte: cresce +25% só até o teto, sem voltar ao tamanho que estourou", () => {
    let st: { pageSize: number; ceiling?: number; goodStreak: number } = { pageSize: 75, ceiling: 149, goodStreak: 0 };
    const sizes: number[] = [];
    for (let i = 0; i < GOOD_PAGES_BEFORE_PROBE - 1; i++) {
      st = nextSizeAfterGoodPage({ ...st, basePageSize: 150 });
      sizes.push(st.pageSize);
    }
    expect(sizes[0]).toBe(94);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(149);
    // teto 3 (estourou em 4): fica em 3 até o teste periódico
    let s3: { pageSize: number; ceiling?: number; goodStreak: number } = { pageSize: 2, ceiling: 3, goodStreak: 0 };
    for (let i = 0; i < GOOD_PAGES_BEFORE_PROBE - 1; i++) {
      s3 = nextSizeAfterGoodPage({ ...s3, basePageSize: 8 });
      expect(s3.pageSize).toBeLessThanOrEqual(3);
    }
    s3 = nextSizeAfterGoodPage({ ...s3, basePageSize: 8 });
    expect(s3.ceiling).toBe(6);
    expect(s3.pageSize).toBe(4);
  });
  test("um lead gigante não prende a cadeia em páginas de 1: o teto volta a crescer até o pedido", () => {
    let st: { pageSize: number; ceiling?: number; goodStreak: number } = { pageSize: 1, ceiling: 1, goodStreak: 0 };
    let pages = 0;
    while (st.ceiling !== undefined && pages < 200) {
      st = nextSizeAfterGoodPage({ ...st, basePageSize: 150 });
      pages++;
    }
    expect(st.ceiling).toBeUndefined();
    expect(pages).toBeLessThanOrEqual(GOOD_PAGES_BEFORE_PROBE * 8);
  });
});
