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
    let bytes = JSON.stringify(lead).length;
    for (const c of convs) {
      bytes += JSON.stringify(c).length;
      const msgs = await ctx.db.query("messages").withIndex("by_conversation", (q: any) => q.eq("conversationId", c._id)).collect();
      for (const m of msgs) bytes += JSON.stringify(m).length;
    }
    return bytes;
  }

  test("dry run sem countAll: orçamento estourado devolve budgetHit, o mesmo cursor e o tamanho sugerido; nada escrito", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [[]] }]);
    const heavy = await makeHeavy(a.leadIds[1], a.organizationId, 20_000);
    const res = await run({ organizationId: a.organizationId, pageSize: 2, bytesBudget: heavy - 1 });
    expect(res).toMatchObject({ budgetHit: true, scheduledNext: false, cursor: null, continueCursor: null, nextPageSize: 1 });
    expect((await leadOf(a.leadIds[0])).lastCustomerMessageAt).toBeUndefined();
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
