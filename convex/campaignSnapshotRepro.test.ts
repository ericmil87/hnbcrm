/// <reference types="vite/client" />
/**
 * Snapshot de campanha por SEGMENTO em orgs grandes: custo de leitura por lote.
 *
 * Antes: `internalSnapshotAudience` montava o público em lotes com
 * `scanOffset` (`.take(scanOffset + scanLimit + 1)` e descarte do prefixo), e
 * o lote k lia ~k×400 leads só para jogar fora. Agora o lote é uma página do
 * `.paginate()` no mesmo índice, com o cursor salvo em
 * `campaigns.snapshotCursor`: o custo de cada lote não depende da posição.
 *
 * convex-test 0.0.41 NÃO aplica limite de leitura, então a prova é por
 * CONTAGEM (`lib/readCounter.test-helper.ts`). Tetos reais por transação:
 * 32.000 documentos varridos, 16 MiB, 4.096 faixas de índice. Os demais
 * casos (todos os recortes, falha, varredura, orçamento) estão em
 * `campaignSnapshotCursor.test.ts`.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolveSegmentAudience } from "./lib/campaignAudience";
import {
  countingCtx,
  newReadStats,
  CONVEX_LIMIT_DOCS_SCANNED,
  CONVEX_LIMIT_INDEX_RANGES,
} from "./lib/readCounter.test-helper";
import { SNAPSHOT_BATCH_LEADS } from "./campaigns";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_KEY = btoa("A".repeat(32));
const DAY = 24 * 60 * 60 * 1000;
// Terça 2026-09-08 15:00 BRT (janela 09–20 aberta) — mesmo relógio de campaigns.test.ts
const NOW = Date.UTC(2026, 8, 8, 18);
const BATCH = SNAPSHOT_BATCH_LEADS;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// ── Seed (padrão de campaigns.test.ts, só o canal bridge) ───────────────────

function setup() {
  return trackT(convexTest(schema, modules));
}
const asUser = (t: TestConvex<typeof schema>, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seedOrg(t: TestConvex<typeof schema>) {
  const seeded = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Repro", slug: "org-repro",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now, updatedAt: now,
    });
    const adminUserId = await ctx.db.insert("users", { email: "admin@test.hnbcrm.com" });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUserId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    return { organizationId, adminUserId, adminId, boardId, stageId };
  });
  const bridgeConfigId = await asUser(t, seeded.adminUserId).action(api.channelConfigs.createChannelConfig, {
    organizationId: seeded.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge",
    bridgeBaseUrl: "https://wuzapi.example.com", bridgeInstanceId: "inst_repro", bridgeToken: "fake-token-1234",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(bridgeConfigId, { bridgeConnectedAt: Date.now() - 10 * DAY, bridgeSessionState: "connected", status: "active" });
  });
  return { ...seeded, bridgeConfigId };
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

const phoneOf = (i: number) => String(5511900000000 + i);

/** N leads org-wide (mesma faixa do índice `by_organization_and_archived`), cada um com contato + telefone. */
async function seedLeads(
  t: TestConvex<typeof schema>,
  seed: Seed,
  n: number,
  opts: { openConversation?: boolean } = {}
): Promise<void> {
  const CHUNK = 2000;
  for (let start = 0; start < n; start += CHUNK) {
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = start; i < Math.min(n, start + CHUNK); i++) {
        const phone = phoneOf(i);
        const contactId = await ctx.db.insert("contacts", {
          organizationId: seed.organizationId, firstName: "C" + i, phone, whatsappNumber: phone, tags: [], createdAt: now, updatedAt: now,
        });
        const leadId = await ctx.db.insert("leads", {
          organizationId: seed.organizationId, title: "L" + i, contactId, boardId: seed.boardId, stageId: seed.stageId,
          value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
          conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now,
        });
        if (opts.openConversation) {
          await ctx.db.insert("conversations", {
            organizationId: seed.organizationId, leadId, channel: "whatsapp", status: "active",
            lastInboundAt: now - 60 * 60 * 1000, lastMessageAt: now - 60 * 60 * 1000, messageCount: 1, createdAt: now, updatedAt: now,
          });
        }
      }
    });
  }
}

// ── Custo do lote não depende da posição ───────────────────────────────────

describe("snapshot de segmento: leituras por lote", () => {
  test(
    "cada lote do cursor lê só os seus leads: docs e faixas constantes do 1º ao último lote",
    async () => {
      const t = setup();
      const seed = await seedOrg(t);
      const N = 12 * BATCH + 17; // 13 lotes; o último incompleto
      const t0 = Date.now();
      vi.useRealTimers();
      await seedLeads(t, seed, N);
      vi.useFakeTimers();
      vi.setSystemTime(t0);

      const rows: Array<{ batch: number; docs: number; calls: number; leads: number; scanned: number }> = [];
      let cursor: string | null = null;
      let total = 0;
      for (let batch = 0; batch < 20; batch++) {
        const m: { docs: number; calls: number; leads: number; scanned: number; cands: number; isDone: boolean; continueCursor: string } =
          await t.run(async (ctx) => {
            const stats = newReadStats();
            const r = await resolveSegmentAudience(countingCtx(ctx, stats), {
              organizationId: seed.organizationId,
              filters: {},
              now: Date.now(),
              page: { cursor, numItems: BATCH },
            });
            return {
              docs: stats.docs, calls: stats.calls, leads: stats.docsByTable.leads ?? 0, scanned: r.scanned,
              cands: r.candidates.length, isDone: r.isDone, continueCursor: r.continueCursor,
            };
          });
        rows.push({ batch, docs: m.docs, calls: m.calls, leads: m.leads, scanned: m.scanned });
        total += m.cands;
        cursor = m.continueCursor;
        if (m.isDone) break;
      }
      // eslint-disable-next-line no-console
      console.log(`[snapshot] ${N} leads em ${rows.length} lotes; leituras por lote:`, JSON.stringify(rows.map((r) => [r.docs, r.calls])));

      expect(total).toBe(N);
      const full = rows.filter((r) => r.scanned === BATCH);
      expect(full.length).toBe(12);
      for (const r of full) {
        // Antes: leads lidos = offset + 401. Agora: só a página.
        expect(r.leads).toBe(BATCH);
        expect(r.docs).toBe(full[0].docs);
        expect(r.calls).toBe(full[0].calls);
        expect(r.docs).toBeLessThan(CONVEX_LIMIT_DOCS_SCANNED / 2);
        expect(r.calls).toBeLessThan(CONVEX_LIMIT_INDEX_RANGES / 2);
      }
    },
    180_000
  );
});
