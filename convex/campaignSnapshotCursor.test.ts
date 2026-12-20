/// <reference types="vite/client" />
/**
 * Snapshot do público de campanha por SEGMENTO com cursor (`.paginate()`),
 * orçamento de leitura por lote e da prévia, pausa `snapshot_failed`, retomada
 * que volta a montar a lista e a varredura de snapshot parado.
 *
 * convex-test 0.0.41 não aplica limites de transação: o orçamento é provado
 * por contagem (`lib/readCounter.test-helper.ts`).
 *
 * Diferença do harness: no convex-test o cursor do `paginate` é o `_id` do
 * último documento devolvido e a página seguinte varre do início; se ESSE
 * documento sair da faixa, a próxima página volta vazia com `isDone`. No
 * Convex real o cursor é a posição no índice e isso não acontece. Por isso os
 * testes nunca arquivam o lead que é o cursor atual.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import type * as AudienceModule from "./lib/campaignAudience";
import { countingCtx, newReadStats, CONVEX_LIMIT_INDEX_RANGES } from "./lib/readCounter.test-helper";
import { SNAPSHOT_BATCH_LEADS } from "./campaigns";
import { SNAPSHOT_FAILED_REASON, SNAPSHOT_STALL_MS } from "./lib/campaignHooks";
import { STALLED_SNAPSHOT_LAST_ERROR, STALLED_SNAPSHOT_PAGE } from "./campaignWorker";

// Simula a falha de um lote do snapshot (só quando ligado; senão delega).
const failSwitch = vi.hoisted(() => ({ onNonNullCursor: false }));
vi.mock("./lib/campaignAudience", async (importOriginal) => {
  const orig = await importOriginal<typeof AudienceModule>();
  const wrapped = (async (ctx: any, args: any) => {
    if (failSwitch.onNonNullCursor && args.page && args.page.cursor !== null) {
      throw new Error("Too many documents read in a single function execution (simulated by test)");
    }
    return await (orig.resolveSegmentAudience as any)(ctx, args);
  }) as typeof orig.resolveSegmentAudience;
  return { ...orig, resolveSegmentAudience: wrapped };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_KEY = btoa("A".repeat(32));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 8, 8, 18);
const BATCH = SNAPSHOT_BATCH_LEADS;
const BUDGET_DOCS = 16_000;
const BUDGET_RANGES = 2_048;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_KEY);
  failSwitch.onNonNullCursor = false;
});
afterEach(() => {
  failSwitch.onNonNullCursor = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const asUser = (t: TestConvex<typeof schema>, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seedOrg(t: TestConvex<typeof schema>, slug = "org-cursor") {
  const seeded = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org " + slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const adminUserId = await ctx.db.insert("users", { email: `admin@${slug}.test.hnbcrm.com` });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUserId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const sellerUserId = await ctx.db.insert("users", { email: `vendas@${slug}.test.hnbcrm.com` });
    const sellerId = await ctx.db.insert("teamMembers", {
      organizationId, userId: sellerUserId, name: "Vendedora", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const otherBoardId = await ctx.db.insert("boards", {
      organizationId, name: "Pós-venda", color: "#22c55e", isDefault: false, order: 1, createdAt: now, updatedAt: now,
    });
    const otherStageId = await ctx.db.insert("stages", {
      organizationId, boardId: otherBoardId, name: "Ativo", color: "#22c55e", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    return { organizationId, adminUserId, adminId, sellerId, boardId, stageId, otherBoardId, otherStageId };
  });
  const bridgeConfigId = await asUser(t, seeded.adminUserId).action(api.channelConfigs.createChannelConfig, {
    organizationId: seeded.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge",
    bridgeBaseUrl: "https://wuzapi.example.com", bridgeInstanceId: "inst_" + slug, bridgeToken: "fake-token-1234",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(bridgeConfigId, { bridgeConnectedAt: Date.now() - 10 * DAY, bridgeSessionState: "connected", status: "active" });
  });
  return { ...seeded, bridgeConfigId };
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

const phoneOf = (base: number, i: number) => String(5511900000000 + base + i);

/** Leads com contato + telefone (fictícios). Devolve os ids na ordem de criação. */
async function seedLeads(
  t: TestConvex<typeof schema>,
  seed: Seed,
  n: number,
  opts: {
    phoneBase?: number;
    board?: "main" | "other";
    assigned?: boolean;
    openConversation?: boolean;
    tags?: string[];
    phoneFor?: (i: number) => string;
  } = {}
): Promise<Id<"leads">[]> {
  const ids: Id<"leads">[] = [];
  const CHUNK = 1000;
  for (let start = 0; start < n; start += CHUNK) {
    const chunk = await t.run(async (ctx) => {
      const out: Id<"leads">[] = [];
      const now = Date.now();
      for (let i = start; i < Math.min(n, start + CHUNK); i++) {
        const phone = opts.phoneFor ? opts.phoneFor(i) : phoneOf(opts.phoneBase ?? 0, i);
        const contactId = await ctx.db.insert("contacts", {
          organizationId: seed.organizationId, firstName: "C" + i, phone, whatsappNumber: phone, tags: [], createdAt: now, updatedAt: now,
        });
        const other = opts.board === "other";
        const leadId = await ctx.db.insert("leads", {
          organizationId: seed.organizationId, title: "L" + i, contactId,
          boardId: other ? seed.otherBoardId : seed.boardId, stageId: other ? seed.otherStageId : seed.stageId,
          ...(opts.assigned ? { assignedTo: seed.sellerId } : {}),
          value: 0, currency: "BRL", priority: "high", temperature: "hot", tags: opts.tags ?? [], customFields: {},
          conversationStatus: "new", lastActivityAt: now - DAY, createdAt: now, updatedAt: now,
        });
        if (opts.openConversation) {
          await ctx.db.insert("conversations", {
            organizationId: seed.organizationId, leadId, channel: "whatsapp", status: "active",
            lastInboundAt: now - 60 * 60 * 1000, lastMessageAt: now - 60 * 60 * 1000, messageCount: 1, createdAt: now, updatedAt: now,
          });
        }
        out.push(leadId);
      }
      return out;
    });
    ids.push(...chunk);
  }
  return ids;
}

async function launchSegment(t: TestConvex<typeof schema>, seed: Seed, filters: Record<string, unknown>): Promise<Id<"campaigns">> {
  const campaignId = await asUser(t, seed.adminUserId).mutation(api.campaigns.createCampaign, {
    organizationId: seed.organizationId, name: "Segmento", channelConfigId: seed.bridgeConfigId,
    content: { kind: "text", variants: [{ text: "Oi {{nome}}, tudo bem?" }, { text: "Olá {{nome}}! Podemos falar?" }] },
    audience: { source: "segment", filters },
  });
  const res = await asUser(t, seed.adminUserId).mutation(api.campaigns.launchCampaign, { campaignId, consentAck: true, bridgeRiskAck: true });
  expect(res.status).toBe("scheduled");
  return campaignId;
}

/** Roda os lotes do snapshot um a um (sem drenar o agendador, que dispararia ticks de envio). */
async function driveSnapshot(t: TestConvex<typeof schema>, campaignId: Id<"campaigns">, maxBatches = 60): Promise<number> {
  let batches = 0;
  for (; batches < maxBatches; batches++) {
    const c = await t.run((ctx) => ctx.db.get(campaignId));
    if (c?.status !== "scheduled") break;
    await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
  }
  return batches;
}

async function recipientsOf(t: TestConvex<typeof schema>, campaignId: Id<"campaigns">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("campaignRecipients").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).collect()).map((r) => ({
      leadId: r.leadId,
      phone: r.phone,
    }))
  );
}

async function pendingJobNames(t: TestConvex<typeof schema>): Promise<string[]> {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.state.kind === "pending").map((j) => j.name)
  );
}

describe("snapshot por cursor: recortes de índice", () => {
  test(
    "estágio, responsável, funil e org inteira: cada lead uma vez, em ≥ 3 lotes, sem lead de outra org",
    async () => {
      const t = trackT(convexTest(schema, modules));
      const seed = await seedOrg(t);
      const N = 3 * BATCH + 13;
      const inSlice = await seedLeads(t, seed, N, { assigned: true });
      // Fora dos três recortes (outro funil, sem responsável), dentro do org-wide.
      const outside = await seedLeads(t, seed, 20, { board: "other", phoneBase: 100_000 });
      // Outra org com leads e telefones próprios: nunca entram.
      const other = await seedOrg(t, "org-vizinha");
      await seedLeads(t, other, 40, { phoneBase: 200_000, assigned: true });
      const otherPhones = new Set(Array.from({ length: 40 }, (_, i) => phoneOf(200_000, i)));

      const slices: Array<{ name: string; filters: Record<string, unknown>; expected: Id<"leads">[] }> = [
        { name: "estágio", filters: { stageIds: [seed.stageId] }, expected: inSlice },
        { name: "responsável", filters: { assignedTo: seed.sellerId }, expected: inSlice },
        { name: "funil", filters: { boardId: seed.boardId }, expected: inSlice },
        { name: "org inteira", filters: {}, expected: [...inSlice, ...outside] },
      ];
      for (const slice of slices) {
        const campaignId = await launchSegment(t, seed, slice.filters);
        const batches = await driveSnapshot(t, campaignId);
        expect(batches, slice.name).toBeGreaterThanOrEqual(3);
        const c = (await t.run((ctx) => ctx.db.get(campaignId)))!;
        expect(c.status, slice.name).toBe("running");
        expect(c.snapshotCursor, slice.name).toBeUndefined();
        expect(c.snapshotOffset, slice.name).toBeUndefined();
        const rows = await recipientsOf(t, campaignId);
        const leadIds = rows.map((r) => r.leadId);
        expect(new Set(leadIds).size, slice.name).toBe(leadIds.length);
        expect(new Set(leadIds), slice.name).toEqual(new Set(slice.expected));
        expect(c.stats.total, slice.name).toBe(slice.expected.length);
        expect(rows.some((r) => otherPhones.has(r.phone)), slice.name).toBe(false);
      }
    },
    180_000
  );
});

describe("snapshot por cursor: mudanças entre lotes", () => {
  test("lead arquivado ou criado entre lotes não faz pular nem duplicar os outros", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const N = 2 * BATCH + 100;
    const ids = await seedLeads(t, seed, N);
    const campaignId = await launchSegment(t, seed, {});
    await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
    const afterFirst = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(afterFirst.status).toBe("scheduled");
    expect(typeof afterFirst.snapshotCursor).toBe("string");
    expect(afterFirst.stats.total).toBe(BATCH);

    // O cursor é o lead BATCH-1 (não mexemos nele; ver cabeçalho).
    const archivedAhead = ids[BATCH + 30];
    const archivedBehind = ids[10];
    await t.run(async (ctx) => {
      await ctx.db.patch(archivedAhead, { archivedAt: Date.now() });
      await ctx.db.patch(archivedBehind, { archivedAt: Date.now() });
    });
    const [created] = await seedLeads(t, seed, 1, { phoneBase: 300_000 });

    await driveSnapshot(t, campaignId);
    const c = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(c.status).toBe("running");
    const leadIds = (await recipientsOf(t, campaignId)).map((r) => r.leadId);
    expect(new Set(leadIds).size).toBe(leadIds.length);
    const expected = new Set([...ids.filter((id) => id !== archivedAhead), created]);
    expect(new Set(leadIds)).toEqual(expected);
  });

  test("o mesmo telefone em lotes diferentes entra uma vez só", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const N = 2 * BATCH + 50;
    const shared = phoneOf(0, 5);
    // Lead 5 (lote 1) e lead BATCH+40 (lote 2) com o mesmo telefone.
    await seedLeads(t, seed, N, { phoneFor: (i) => (i === BATCH + 40 ? shared : phoneOf(0, i)) });
    const campaignId = await launchSegment(t, seed, {});
    const batches = await driveSnapshot(t, campaignId);
    expect(batches).toBeGreaterThanOrEqual(3);
    const rows = await recipientsOf(t, campaignId);
    expect(rows.filter((r) => r.phone === shared)).toHaveLength(1);
    expect(new Set(rows.map((r) => r.phone)).size).toBe(rows.length);
    expect(rows).toHaveLength(N - 1);
    const c = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(c.stats.total).toBe(N - 1);
  });

  test("campanha legada no meio do snapshot (snapshotOffset > 0, sem cursor) termina certa", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const N = 2 * BATCH + 60;
    const ids = await seedLeads(t, seed, N);
    const campaignId = await launchSegment(t, seed, {});
    // 1º lote gravado; depois o documento fica como o código antigo deixava.
    await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
    await t.run(async (ctx) => {
      await ctx.db.patch(campaignId, { snapshotCursor: undefined, snapshotOffset: BATCH });
    });
    await driveSnapshot(t, campaignId);
    const c = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(c.status).toBe("running");
    expect(c.snapshotOffset).toBeUndefined();
    const leadIds = (await recipientsOf(t, campaignId)).map((r) => r.leadId);
    expect(leadIds).toHaveLength(N);
    expect(new Set(leadIds)).toEqual(new Set(ids));
    expect(c.stats.total).toBe(N);
    expect(c.stats.pending).toBe(N);
  });
});

describe("snapshot por cursor: orçamento de leitura", () => {
  test(
    "pior caso de um lote cheio fica ≤ 16.000 docs e ≤ 2.048 faixas",
    async () => {
      const t = trackT(convexTest(schema, modules));
      const seed = await seedOrg(t);
      const N = BATCH + 5; // lote cheio + continuação
      const t0 = Date.now();
      await seedLeads(t, seed, N, { assigned: true, openConversation: true, tags: ["vip"] });
      const oldCampaignId = await asUser(t, seed.adminUserId).mutation(api.campaigns.createCampaign, {
        organizationId: seed.organizationId, name: "Antiga", channelConfigId: seed.bridgeConfigId,
        content: { kind: "text", variants: [{ text: "a {{nome}}" }, { text: "b {{nome}}" }] },
        audience: { source: "manual" },
      });
      // 50 envios antigos (60 dias, fora dos 30 do filtro, nenhum respondido) por telefone.
      for (let start = 0; start < N; start += 50) {
        await t.run(async (ctx) => {
          const old = t0 - 60 * DAY;
          for (let i = start; i < Math.min(N, start + 50); i++) {
            for (let k = 0; k < 50; k++) {
              await ctx.db.insert("campaignRecipients", {
                organizationId: seed.organizationId, campaignId: oldCampaignId, phone: phoneOf(0, i),
                status: "sent", attempts: 1, sentAt: old, createdAt: old,
              });
            }
          }
        });
      }

      const filters = {
        stageIds: [seed.stageId], boardId: seed.boardId, assignedTo: seed.sellerId, tags: ["vip"],
        temperature: "hot", priority: "high", lastActivityBefore: t0, lastActivityAfter: t0 - 7 * DAY,
        onlyOpenWindow: true, excludeCampaignedWithinDays: 30, excludeRepliedToCampaigns: true,
      };
      const campaignId = await launchSegment(t, seed, filters);
      const { internalSnapshotAudience } = await import("./campaigns");
      const m = await t.run(async (ctx) => {
        const stats = newReadStats();
        await (internalSnapshotAudience as any)._handler(countingCtx(ctx, stats), { campaignId });
        const c = (await ctx.db.get(campaignId))!;
        return { stats, total: c.stats.total, status: c.status };
      });
      // eslint-disable-next-line no-console
      console.log(`[snapshot] pior lote: docs=${m.stats.docs} faixas=${m.stats.calls} ${JSON.stringify(m.stats.docsByTable)}`);
      // Lote cheio, ninguém excluído: todos os leitores do pior lead rodaram.
      expect(m.total).toBe(BATCH);
      expect(m.status).toBe("scheduled");
      expect(m.stats.docsByTable.campaignRecipients).toBe(BATCH * 50);
      expect(m.stats.docs).toBeLessThanOrEqual(BUDGET_DOCS);
      expect(m.stats.calls).toBeLessThanOrEqual(BUDGET_RANGES);
    },
    180_000
  );

  test("prévia corta pelo orçamento: truncated e abaixo de 4.096 faixas", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    // 3 faixas por lead (contato, supressão, conversa): sem orçamento seriam 2 + 1.400×3 = 4.202.
    const N = 1_400;
    await seedLeads(t, seed, N, { openConversation: true });
    const filters = { onlyOpenWindow: true };

    const preview = await asUser(t, seed.adminUserId).query(api.campaigns.previewAudience, {
      organizationId: seed.organizationId, filters, now: Date.now(),
    });
    expect(preview.truncated).toBe(true);
    expect(preview.count).toBeGreaterThan(0);
    expect(preview.count).toBeLessThan(N);

    const { resolveSegmentAudience, PREVIEW_READ_BUDGET } = await vi.importActual<typeof AudienceModule>("./lib/campaignAudience");
    const m = await t.run(async (ctx) => {
      const stats = newReadStats();
      const r = await resolveSegmentAudience(countingCtx(ctx, stats), {
        organizationId: seed.organizationId, filters, now: Date.now(), scanLimit: 3000, readBudget: PREVIEW_READ_BUDGET,
      });
      return { stats, count: r.candidates.length, truncated: r.truncated };
    });
    // eslint-disable-next-line no-console
    console.log(`[preview] corte: ${m.count} candidatos, docs=${m.stats.docs} faixas=${m.stats.calls}`);
    expect(m.count).toBe(preview.count);
    expect(m.truncated).toBe(true);
    // Cortado pelo orçamento: `scanned` = leads processados, não os lidos do índice.
    expect(preview.scanned).toBe(m.count);
    expect(preview.scanned).toBeLessThan(N);
    expect(m.stats.calls).toBeLessThanOrEqual(PREVIEW_READ_BUDGET.ranges);
    expect(m.stats.calls).toBeLessThan(CONVEX_LIMIT_INDEX_RANGES);
    expect(m.stats.docs).toBeLessThanOrEqual(PREVIEW_READ_BUDGET.docs);
  });
});

describe("snapshot por cursor: falha nunca fica calada", () => {
  test("lote que lança pausa com snapshot_failed; Retomar volta a scheduled e termina com o público inteiro", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const N = 2 * BATCH + 30;
    const ids = await seedLeads(t, seed, N);
    const campaignId = await launchSegment(t, seed, {});

    await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
    failSwitch.onNonNullCursor = true;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
    } finally {
      errSpy.mockRestore();
    }
    failSwitch.onNonNullCursor = false;

    const paused = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(paused.status).toBe("paused");
    expect(paused.pauseCode).toBe("snapshot_failed");
    expect(paused.pausedReason).toBe(SNAPSHOT_FAILED_REASON);
    expect(paused.lastError).toMatch(/simulated by test/);
    expect(paused.audience.snapshotAt).toBeUndefined();
    expect(paused.stats.total).toBe(BATCH);
    expect((paused.timeline ?? []).map((e) => e.kind)).toContain("paused_auto");

    await asUser(t, seed.adminUserId).mutation(api.campaigns.resumeCampaign, { campaignId });
    const resumed = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(resumed.status).toBe("scheduled");
    expect(resumed.pauseCode).toBeUndefined();
    expect(resumed.pausedReason).toBeUndefined();
    expect(resumed.lastError).toBeUndefined();
    expect(typeof resumed.snapshotCursor).toBe("string");
    expect((resumed.timeline ?? []).map((e) => e.kind)).toContain("resumed");
    const jobs = await pendingJobNames(t);
    expect(jobs.some((n) => n.includes("internalSnapshotAudience"))).toBe(true);
    expect(jobs.some((n) => n.includes("campaignWorker") && n.includes("tick"))).toBe(false);

    await driveSnapshot(t, campaignId);
    const done = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(done.status).toBe("running");
    expect(done.audience.snapshotAt).toBeDefined();
    const leadIds = (await recipientsOf(t, campaignId)).map((r) => r.leadId);
    expect(leadIds).toHaveLength(N);
    expect(new Set(leadIds)).toEqual(new Set(ids));
    expect(done.stats.total).toBe(N);
    expect((await pendingJobNames(t)).some((n) => n.includes("tick"))).toBe(true);
  });

  test("pausa manual no meio do snapshot: Retomar também volta a montar a lista", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const N = BATCH + 30;
    await seedLeads(t, seed, N);
    const campaignId = await launchSegment(t, seed, {});
    await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
    await asUser(t, seed.adminUserId).mutation(api.campaigns.pauseCampaign, { campaignId });
    await asUser(t, seed.adminUserId).mutation(api.campaigns.resumeCampaign, { campaignId });
    expect((await t.run((ctx) => ctx.db.get(campaignId)))!.status).toBe("scheduled");
    await driveSnapshot(t, campaignId);
    const done = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(done.status).toBe("running");
    expect(done.stats.total).toBe(N);
  });
});

describe("varredura de snapshot parado", () => {
  async function makeScheduled(
    t: TestConvex<typeof schema>,
    seed: Seed,
    patch: { updatedAt: number; snapshotAt?: number }
  ): Promise<Id<"campaigns">> {
    const id = await asUser(t, seed.adminUserId).mutation(api.campaigns.createCampaign, {
      organizationId: seed.organizationId, name: "Agendada", channelConfigId: seed.bridgeConfigId,
      content: { kind: "text", variants: [{ text: "a {{nome}}" }, { text: "b {{nome}}" }] },
      audience: { source: "segment", filters: {} },
    });
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(id))!;
      await ctx.db.patch(id, {
        status: "scheduled",
        updatedAt: patch.updatedAt,
        audience: { ...c.audience, snapshotAt: patch.snapshotAt },
      });
    });
    return id;
  }

  test("pausa a parada; deixa a recente e a que já tem snapshotAt; respeita CRONS_DISABLED", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const now = Date.now();
    const stalled = await makeScheduled(t, seed, { updatedAt: now - SNAPSHOT_STALL_MS - 60_000 });
    const fresh = await makeScheduled(t, seed, { updatedAt: now - 5 * 60_000 });
    const withSnapshot = await makeScheduled(t, seed, { updatedAt: now - 2 * SNAPSHOT_STALL_MS, snapshotAt: now - 2 * SNAPSHOT_STALL_MS });

    vi.stubEnv("CRONS_DISABLED", "1");
    expect(await t.mutation(internal.campaignWorker.internalPauseStalledSnapshots, {})).toEqual({ scanned: 0, paused: 0, isDone: true });
    expect((await t.run((ctx) => ctx.db.get(stalled)))!.status).toBe("scheduled");
    vi.stubEnv("CRONS_DISABLED", "");

    const r = await t.mutation(internal.campaignWorker.internalPauseStalledSnapshots, {});
    expect(r.paused).toBe(1);
    const s = (await t.run((ctx) => ctx.db.get(stalled)))!;
    expect(s.status).toBe("paused");
    expect(s.pauseCode).toBe("snapshot_failed");
    expect(s.pausedReason).toBe(SNAPSHOT_FAILED_REASON);
    expect(s.lastError).toBe(STALLED_SNAPSHOT_LAST_ERROR);
    expect((s.timeline ?? []).map((e) => e.kind)).toContain("paused_auto");
    expect((await t.run((ctx) => ctx.db.get(fresh)))!.status).toBe("scheduled");
    expect((await t.run((ctx) => ctx.db.get(withSnapshot)))!.status).toBe("scheduled");
  });

  test("percorre além da 1ª página: parada depois de várias páginas de recentes é pausada pela continuação", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const now = Date.now();
    const template = await makeScheduled(t, seed, { updatedAt: now - 60_000 });
    // 120 recentes (cópias do mesmo documento), depois a parada: fica no fim do índice.
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...doc } = (await ctx.db.get(template))!;
      for (let i = 0; i < 120; i++) await ctx.db.insert("campaigns", { ...doc, name: `Recente ${i}` });
    });
    const stalled = await makeScheduled(t, seed, { updatedAt: now - SNAPSHOT_STALL_MS - 60_000 });

    const first = await t.mutation(internal.campaignWorker.internalPauseStalledSnapshots, {});
    expect(first).toEqual({ scanned: STALLED_SNAPSHOT_PAGE, paused: 0, isDone: false });
    expect((await t.run((ctx) => ctx.db.get(stalled)))!.status).toBe("scheduled");

    // Segue a continuação agendada (sem drenar o resto do agendador). Nenhuma das
    // recentes é pausada, então o cursor (no convex-test, o `_id` do último item)
    // nunca sai da faixa `scheduled`.
    let rounds = 0;
    for (; rounds < 10; rounds++) {
      const job = await t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).find(
          (j) => j.state.kind === "pending" && j.name.includes("internalPauseStalledSnapshots")
        )
      );
      if (!job) break;
      await t.run((ctx) => ctx.scheduler.cancel(job._id));
      const r = await t.mutation(internal.campaignWorker.internalPauseStalledSnapshots, job.args[0] as { cursor: string });
      if (r.isDone) {
        rounds++;
        break;
      }
    }
    expect(rounds).toBeGreaterThanOrEqual(1);
    const s = (await t.run((ctx) => ctx.db.get(stalled)))!;
    expect(s.status).toBe("paused");
    expect(s.pauseCode).toBe("snapshot_failed");
    expect((await t.run((ctx) => ctx.db.get(template)))!.status).toBe("scheduled");
  });
});
