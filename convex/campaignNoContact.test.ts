/// <reference types="vite/client" />
/**
 * Filtro de público `noContactForDays`: último contato em QUALQUER direção (`lastContactAt`), corte fixo
 * (max(lançamento, início agendado) − N dias) igual em todos os lotes do snapshot, limites 1..365.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_KEY = btoa("A".repeat(32));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10, 15);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const asUser = (t: TestConvex<typeof schema>, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seedOrg(t: TestConvex<typeof schema>) {
  const seeded = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Contato", slug: "org-contato", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const adminUserId = await ctx.db.insert("users", { email: "admin@org-contato.test.hnbcrm.com" });
    await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUserId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    return { organizationId, adminUserId, boardId, stageId };
  });
  const bridgeConfigId = await asUser(t, seeded.adminUserId).action(api.channelConfigs.createChannelConfig, {
    organizationId: seeded.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge",
    bridgeBaseUrl: "https://wuzapi.example.com", bridgeInstanceId: "inst_contato", bridgeToken: "fake-token-1234",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(bridgeConfigId, { bridgeConnectedAt: Date.now() - 10 * DAY, bridgeSessionState: "connected", status: "active" });
  });
  return { ...seeded, bridgeConfigId };
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

type Stamps = {
  lastCustomerMessageAt?: number;
  lastTeamContactAt?: number;
  lastActivityAt?: number;
};
/** Lead com contato + telefone fictício. `nome` vira o título (para achar o lead no resultado). */
async function addLead(t: TestConvex<typeof schema>, seed: Seed, n: number, stamps: Stamps): Promise<Id<"leads">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const phone = String(5511988000000 + n);
    const contactId = await ctx.db.insert("contacts", {
      organizationId: seed.organizationId, firstName: "Pessoa" + n, phone, whatsappNumber: phone, tags: [], createdAt: now, updatedAt: now,
    });
    return await ctx.db.insert("leads", {
      organizationId: seed.organizationId, title: "Lead" + n, contactId, boardId: seed.boardId, stageId: seed.stageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
      conversationStatus: "new", createdAt: now - 400 * DAY, updatedAt: now - 400 * DAY, lastActivityAt: now - 400 * DAY, ...stamps,
    });
  });
}

/** Cinco perfis de contato, para as asserções. */
async function seedProfiles(t: TestConvex<typeof schema>, seed: Seed) {
  return {
    wroteYesterday: await addLead(t, seed, 1, { lastCustomerMessageAt: NOW - DAY, lastTeamContactAt: NOW - 30 * DAY, lastActivityAt: NOW - 30 * DAY }),
    teamTenDaysAgo: await addLead(t, seed, 2, { lastCustomerMessageAt: NOW - 40 * DAY, lastTeamContactAt: NOW - 10 * DAY, lastActivityAt: NOW - DAY }),
    // Sem carimbos: cai em lastActivityAt (3 dias atrás) mesmo com updatedAt antigo.
    noStampsRecentActivity: await addLead(t, seed, 3, { lastActivityAt: NOW - 3 * DAY }),
    noStampsOld: await addLead(t, seed, 4, { lastActivityAt: NOW - 60 * DAY }),
    // Sem carimbos e com atividade de 400 dias (lastActivityAt é obrigatório no lead).
    noStampsAtAll: await addLead(t, seed, 5, {}),
  };
}

function previewIds(raw: unknown) {
  const res = raw as { sample: { leadId: Id<"leads"> }[]; count: number };
  expect(res.sample.length).toBe(res.count); // poucos leads: a amostra cobre todos
  return new Set(res.sample.map((s) => s.leadId));
}

const schedule = (startAt?: number) => ({
  ...(startAt !== undefined ? { startAt } : {}),
  timezone: "America/Sao_Paulo", windowStartHour: 0, windowEndHour: 24, days: [0, 1, 2, 3, 4, 5, 6],
});

async function launch(t: TestConvex<typeof schema>, seed: Seed, filters: Record<string, unknown>, startAt?: number) {
  const campaignId = await asUser(t, seed.adminUserId).mutation(api.campaigns.createCampaign, {
    organizationId: seed.organizationId, name: "Sem contato", channelConfigId: seed.bridgeConfigId,
    content: { kind: "text", variants: [{ text: "Oi {{nome}}, tudo bem?" }, { text: "Olá {{nome}}! Podemos falar?" }] },
    audience: { source: "segment", filters },
    schedule: schedule(startAt),
  });
  const res = await asUser(t, seed.adminUserId).mutation(api.campaigns.launchCampaign, { campaignId, consentAck: true, bridgeRiskAck: true });
  expect(res.status).toBe("scheduled");
  return campaignId;
}

async function snapshotLeadIds(t: TestConvex<typeof schema>, campaignId: Id<"campaigns">) {
  for (let i = 0; i < 5; i++) {
    const c = await t.run((ctx) => ctx.db.get(campaignId));
    if (c?.status !== "scheduled") break;
    await t.mutation(internal.campaigns.internalSnapshotAudience, { campaignId });
  }
  const rows = await t.run((ctx) =>
    ctx.db.query("campaignRecipients").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).collect()
  );
  return new Set(rows.map((r) => r.leadId));
}

describe("noContactForDays: prévia", () => {
  test("em 7 dias: sai quem escreveu ontem e quem teve atividade há 3 dias; fica o contato da equipe de 10 dias atrás", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const p = await seedProfiles(t, seed);
    const res = await asUser(t, seed.adminUserId).query(api.campaigns.previewAudience, {
      organizationId: seed.organizationId, filters: { noContactForDays: 7 }, now: NOW,
    });
    expect(previewIds(res)).toEqual(new Set([p.teamTenDaysAgo, p.noStampsOld, p.noStampsAtAll]));
    const all = await asUser(t, seed.adminUserId).query(api.campaigns.previewAudience, {
      organizationId: seed.organizationId, filters: {}, now: NOW,
    });
    expect(all.count).toBe(5);
  });

  test("início agendado do rascunho entra na referência: max(agora, startAt) − N", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const p = await seedProfiles(t, seed);
    // startAt daqui a 5 dias, 7 dias: corte = NOW − 2d. Fica quem teve contato antes disso (3 dias atrás já fica).
    const res = await asUser(t, seed.adminUserId).query(api.campaigns.previewAudience, {
      organizationId: seed.organizationId, filters: { noContactForDays: 7 }, now: NOW, scheduleStartAt: NOW + 5 * DAY,
    });
    expect(previewIds(res)).toEqual(new Set([p.teamTenDaysAgo, p.noStampsRecentActivity, p.noStampsOld, p.noStampsAtAll]));
    // startAt no passado não recua a referência.
    const past = await asUser(t, seed.adminUserId).query(api.campaigns.previewAudience, {
      organizationId: seed.organizationId, filters: { noContactForDays: 7 }, now: NOW, scheduleStartAt: NOW - 20 * DAY,
    });
    expect(previewIds(past)).toEqual(new Set([p.teamTenDaysAgo, p.noStampsOld, p.noStampsAtAll]));
  });
});

describe("noContactForDays: snapshot do lançamento", () => {
  test("mesmo público da prévia, e o corte não anda com o relógio dos lotes", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const p = await seedProfiles(t, seed);
    const campaignId = await launch(t, seed, { noContactForDays: 7 });
    // O snapshot roda 20 dias depois do lançamento (cada lote tem o seu Date.now()): com corte relativo ao now do
    // lote, o lead de 3 dias entraria; com o corte do lançamento (startedAt) continua de fora.
    vi.setSystemTime(NOW + 20 * DAY);
    const ids = await snapshotLeadIds(t, campaignId);
    expect(ids).toEqual(new Set([p.teamTenDaysAgo, p.noStampsOld, p.noStampsAtAll]));
  });

  test("campanha agendada usa max(lançamento, startAt) − N", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const p = await seedProfiles(t, seed);
    const campaignId = await launch(t, seed, { noContactForDays: 7 }, NOW + 5 * DAY);
    const ids = await snapshotLeadIds(t, campaignId);
    expect(ids).toEqual(new Set([p.teamTenDaysAgo, p.noStampsRecentActivity, p.noStampsOld, p.noStampsAtAll]));
  });
});

describe("noContactForDays: limites 1..365", () => {
  test("1 e 365 passam; 0, 366 e 1.5 são recusados em criar, editar e prévia", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const me = asUser(t, seed.adminUserId);
    const create = (days: number) =>
      me.mutation(api.campaigns.createCampaign, {
        organizationId: seed.organizationId, name: "Limite " + days, channelConfigId: seed.bridgeConfigId,
        content: { kind: "text", variants: [{ text: "a" }] },
        audience: { source: "segment", filters: { noContactForDays: days } },
      });
    const preview = (days: number) =>
      me.query(api.campaigns.previewAudience, { organizationId: seed.organizationId, filters: { noContactForDays: days }, now: NOW });

    await expect(create(1)).resolves.toBeTruthy();
    const id365 = await create(365);
    await expect(preview(1)).resolves.toBeTruthy();
    await expect(preview(365)).resolves.toBeTruthy();
    for (const bad of [0, 366, 1.5, -3]) {
      await expect(create(bad), `create ${bad}`).rejects.toThrow(/1 a 365/);
      await expect(preview(bad), `preview ${bad}`).rejects.toThrow(/1 a 365/);
      await expect(
        me.mutation(api.campaigns.updateCampaign, {
          campaignId: id365,
          patch: { audience: { source: "segment", filters: { noContactForDays: bad } } },
        }),
        `update ${bad}`
      ).rejects.toThrow(/1 a 365/);
    }
    await expect(
      me.mutation(api.campaigns.updateCampaign, {
        campaignId: id365,
        patch: { audience: { source: "segment", filters: { noContactForDays: 30 } } },
      })
    ).resolves.toBeDefined();
  });
});

describe("noContactForDays: início agendado não muda com o snapshot em andamento", () => {
  test("pausada no meio do snapshot: mudar startAt é recusado; outras edições passam; sem o filtro passa", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    await seedProfiles(t, seed);
    const me = asUser(t, seed.adminUserId);
    const campaignId = await launch(t, seed, { noContactForDays: 7 }, NOW + 5 * DAY);
    await me.mutation(api.campaigns.pauseCampaign, { campaignId });
    const paused = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(paused.status).toBe("paused");
    expect(paused.audience.snapshotAt).toBeUndefined();

    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId, patch: { schedule: schedule(NOW + 9 * DAY) } })
    ).rejects.toThrow(/sem contato há 7 dias/);
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId, patch: { schedule: schedule(undefined) } })
    ).rejects.toThrow(/sem contato há 7 dias/);
    // Mesmo início (só a janela muda) e outras edições passam.
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId, patch: { schedule: { ...schedule(NOW + 5 * DAY), windowStartHour: 8 } } })
    ).resolves.toBeNull();
    await expect(me.mutation(api.campaigns.updateCampaign, { campaignId, patch: { safeMode: true } })).resolves.toBeNull();
    expect((await t.run((ctx) => ctx.db.get(campaignId)))!.schedule.startAt).toBe(NOW + 5 * DAY);

    // Sem o filtro, mudar o início continua permitido.
    const plain = await launch(t, seed, {}, NOW + 5 * DAY);
    await me.mutation(api.campaigns.pauseCampaign, { campaignId: plain });
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId: plain, patch: { schedule: schedule(NOW + 9 * DAY) } })
    ).resolves.toBeNull();

    // Rascunho com o filtro: ainda não lançou, pode mudar.
    const draft = await me.mutation(api.campaigns.createCampaign, {
      organizationId: seed.organizationId, name: "Rascunho", channelConfigId: seed.bridgeConfigId,
      content: { kind: "text", variants: [{ text: "a" }] },
      audience: { source: "segment", filters: { noContactForDays: 7 } }, schedule: schedule(NOW + DAY),
    });
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId: draft, patch: { schedule: schedule(NOW + 2 * DAY) } })
    ).resolves.toBeNull();
  });
});

describe("noContactForDays: guard do início agendado, casos limite", () => {
  test("campanha manual com filtro sobrando: lançada e pausada, mudar startAt é permitido", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    const me = asUser(t, seed.adminUserId);
    const campaignId = await me.mutation(api.campaigns.createCampaign, {
      organizationId: seed.organizationId, name: "Manual", channelConfigId: seed.bridgeConfigId,
      content: { kind: "text", variants: [{ text: "a {{nome}}" }, { text: "b {{nome}}" }] },
      audience: { source: "manual", filters: { noContactForDays: 7 } }, schedule: schedule(NOW + 5 * DAY),
    });
    await me.mutation(api.campaigns.addManualRecipients, {
      campaignId, entries: [{ phone: "5511988000099", name: "Pessoa Manual" }],
    });
    await me.mutation(api.campaigns.launchCampaign, { campaignId, consentAck: true, bridgeRiskAck: true });
    await me.mutation(api.campaigns.pauseCampaign, { campaignId });
    const c = (await t.run((ctx) => ctx.db.get(campaignId)))!;
    expect(c.status).toBe("paused");
    expect(c.startedAt).toBeDefined();
    expect(c.audience.snapshotAt).toBeUndefined();
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId, patch: { schedule: schedule(NOW + 9 * DAY) } })
    ).resolves.toBeNull();
  });

  test("segmento com snapshot concluído e pausada: mudar startAt passa; agendada no meio do snapshot, sem pausa: recusa", async () => {
    const t = trackT(convexTest(schema, modules));
    const seed = await seedOrg(t);
    await seedProfiles(t, seed);
    const me = asUser(t, seed.adminUserId);

    const midSnapshot = await launch(t, seed, { noContactForDays: 7 }, NOW + 5 * DAY);
    expect((await t.run((ctx) => ctx.db.get(midSnapshot)))!.status).toBe("scheduled");
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId: midSnapshot, patch: { schedule: schedule(NOW + 9 * DAY) } })
    ).rejects.toThrow(/retome a campanha/);

    const done = await launch(t, seed, { noContactForDays: 7 }, NOW + 5 * DAY);
    await snapshotLeadIds(t, done);
    const after = (await t.run((ctx) => ctx.db.get(done)))!;
    expect(after.audience.snapshotAt).toBeDefined();
    await me.mutation(api.campaigns.pauseCampaign, { campaignId: done });
    await expect(
      me.mutation(api.campaigns.updateCampaign, { campaignId: done, patch: { schedule: schedule(NOW + 9 * DAY) } })
    ).resolves.toBeNull();
  });
});
