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
            ...(m.metadata ? { metadata: m.metadata } : {}), createdAt: m.at,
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
];
const AUTOMATED_ONLY: Msg[] = [
  { direction: "outbound", senderType: "human", withSender: false, metadata: { schedNotice: { event: "reminder_day_before" } }, at: T0 + 7 * MIN },
];

const run = (args: Record<string, unknown>) => t.mutation(internal.opsLeadContact.internalBackfillLeadContact, args);
const leadOf = (id: Id<"leads">) => t.run(async (ctx) => (await ctx.db.get(id))!);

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
      wouldWrite: { lastCustomerMessageAt: 1, lastHumanMessageAt: 1, lastAiMessageAt: 1, lastTeamContactAt: 1, lastAutomatedMessageAt: 2 },
      classified: { customer: 1, human: 1, ai: 1, automated: 3 },
      skipped: { internal: 1, imported_inbound: 1, test_command: 0, demo: 0 },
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

  test("orçamento de bytes estourado: nada da página é escrito, mesmo cursor de volta, cadeia para", async () => {
    const a = await seedOrg("Org A", [{ conversations: [FULL] }, { conversations: [[]] }]);
    // Segundo lead com mensagens enormes (7 × ~0,95 MiB > 6 MiB estimados).
    await t.run(async (ctx) => {
      const conversation = (await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", a.leadIds[1])).first())!;
      for (let i = 0; i < 7; i++) {
        await ctx.db.insert("messages", {
          organizationId: a.organizationId, conversationId: conversation._id, leadId: a.leadIds[1], direction: "inbound", senderType: "contact",
          content: "x".repeat(1_000_000), contentType: "text", isInternal: false, createdAt: T0 + i,
        });
      }
    });
    const res = await run({ organizationId: a.organizationId, dryRun: false });
    expect(res.budgetHit).toBe(true);
    expect(res.scheduledNext).toBe(false);
    expect(res.continueCursor).toBeNull();
    expect(res.cursor).toBeNull();
    expect((await leadOf(a.leadIds[0])).lastCustomerMessageAt).toBeUndefined();
    expect((await leadOf(a.leadIds[1])).lastCustomerMessageAt).toBeUndefined();
  });

  test("sem organizationId percorre a tabela toda; pageSize acima do teto é limitado", async () => {
    await seedOrg("Org A", [{ conversations: [FULL] }]);
    await seedOrg("Org B", [{ conversations: [AUTOMATED_ONLY] }]);
    const res = await run({ pageSize: 10_000 });
    expect(res.page.scanned).toBe(2);
    expect(res.page.leadsWritten).toBe(2);
  });
});
