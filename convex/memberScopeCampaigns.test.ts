/// <reference types="vite/client" />
/**
 * Carteira por responsável — campanhas (lista, detalhe, escritas, público e arquivos).
 * Restrito = B2 (dono do número B, `campaigns: full`); colega = A (dono do número A).
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { insertFileRow } from "./lib/storageUsage";
import { seedMatrix, asMember, cancelPendingJobs, type Seed, type T } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: T;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const NF = "Campanha não encontrada";

async function refused(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { data?: unknown; message?: string };
    return typeof err.data === "string" ? err.data : (err.message ?? String(e));
  }
}

async function insertCampaign(
  s: Seed,
  channelConfigId: Id<"channelConfigs">,
  over: Record<string, unknown> = {}
): Promise<Id<"campaigns">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("campaigns", {
      organizationId: s.organizationId, name: "CAMP-SEGREDO", status: "draft", channelConfigId, provider: "bridge",
      content: { kind: "text", variants: [{ text: "TEXTO-SEGREDO" }] },
      audience: { source: "manual" },
      schedule: { timezone: "America/Sao_Paulo", windowStartHour: 9, windowEndHour: 20, days: [1, 2, 3, 4, 5] },
      pacing: { minDelaySec: 1, maxDelaySec: 3, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 200 },
      safeMode: true, safety: { checkNumbersFirst: false },
      stats: { total: 1, pending: 1, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
      createdBy: s.admin.memberId, createdAt: now, updatedAt: now,
      ...over,
    } as never);
  });
}

async function insertRecipient(s: Seed, campaignId: Id<"campaigns">, phone = "5511911110000") {
  return await t.run(async (ctx) =>
    await ctx.db.insert("campaignRecipients", {
      organizationId: s.organizationId, campaignId, phone, status: "pending", attempts: 0, createdAt: Date.now(),
    } as never)
  );
}

async function insertFile(s: Seed, uploadedBy: Id<"teamMembers">, fileType: string = "other") {
  return await t.run(async (ctx) => {
    const storage = await ctx.storage.store(new Blob(["x"], { type: "text/csv" }));
    return await insertFileRow(ctx, {
      organizationId: s.organizationId, storageId: storage, name: "f.csv", mimeType: "text/csv", size: 1,
      fileType, uploadedBy, createdAt: Date.now(),
    } as never);
  });
}

async function setup(opts: { moduleOn?: boolean } = {}) {
  const s = await seedMatrix(t, opts);
  await t.run(async (ctx) => {
    const m = await ctx.db.get(s.B2.memberId);
    await ctx.db.patch(s.B2.memberId, { permissions: { ...(m!.permissions as object), campaigns: "full" } } as never);
  });
  const campA = await insertCampaign(s, s.chA);
  const campB = await insertCampaign(s, s.chB, { name: "CAMP-DO-B" });
  return { s, campA, campB, B2: asMember(t, s.B2) };
}

const draftArgs = (s: Seed, channelConfigId: Id<"channelConfigs">, over: Record<string, unknown> = {}) => ({
  organizationId: s.organizationId, name: "nova", channelConfigId,
  content: { kind: "text", variants: [{ text: "oi" }] }, audience: { source: "manual" }, ...over,
});

test("restrito: lista e detalhe (app e REST) escondem a campanha do colega", async () => {
  const { s, campA, campB, B2 } = await setup();
  const list = (await B2.query(api.campaigns.listCampaigns, { organizationId: s.organizationId })) as Array<{ _id: string }>;
  expect(list.map((c) => c._id)).toEqual([campB]);
  expect(await B2.query(api.campaigns.getCampaign, { campaignId: campA })).toBeNull();
  expect(await B2.query(api.campaigns.getCampaign, { campaignId: campB })).not.toBeNull();
  const rest = (await t.query(internal.campaignsInternal.internalListCampaigns, { organizationId: s.organizationId, actorMemberId: s.B2.memberId })) as unknown[];
  expect(rest).toHaveLength(1);
  expect(await t.query(internal.campaignsInternal.internalGetCampaign, { campaignId: campA, actorMemberId: s.B2.memberId })).toBeNull();
  expect(await t.query(internal.campaignsInternal.internalGetCampaign, { campaignId: campB, actorMemberId: s.B2.memberId })).not.toBeNull();
  const defaults = await refused(B2.query(api.campaigns.getSafeDefaults, { channelConfigId: s.chA, now: Date.now() }));
  expect(defaults).toContain("Canal não encontrado");
});

test("restrito: cada escrita recusa campanha do colega com 'Campanha não encontrada'", async () => {
  const { s, campA, B2 } = await setup();
  await t.run((ctx) => ctx.db.patch(campA, { status: "running" } as never));
  const rid = await insertRecipient(s, campA);
  const draftA = await insertCampaign(s, s.chA);
  const ridDraft = await insertRecipient(s, draftA);
  const errs = {
    update: await refused(B2.mutation(api.campaigns.updateCampaign, { campaignId: draftA, patch: { name: "x" } })),
    duplicate: await refused(B2.mutation(api.campaigns.duplicateCampaign, { campaignId: campA })),
    delete: await refused(B2.mutation(api.campaigns.deleteCampaign, { campaignId: draftA })),
    launch: await refused(B2.mutation(api.campaigns.launchCampaign, { campaignId: draftA, consentAck: true, bridgeRiskAck: true } as never)),
    pause: await refused(B2.mutation(api.campaigns.pauseCampaign, { campaignId: campA })),
    resume: await refused(B2.mutation(api.campaigns.resumeCampaign, { campaignId: campA })),
    cancel: await refused(B2.mutation(api.campaigns.cancelCampaign, { campaignId: campA })),
    retry: await refused(B2.mutation(api.campaigns.retryFailed, { campaignId: campA })),
    addManual: await refused(B2.mutation(api.campaigns.addManualRecipients, { campaignId: draftA, entries: [{ phone: "11988887777" }] })),
    remove: await refused(B2.mutation(api.campaigns.removeRecipient, { recipientId: ridDraft })),
    clear: await refused(B2.mutation(api.campaigns.clearRecipients, { campaignId: draftA })),
    csv: await refused(B2.action(api.campaigns.importRecipientsCsv, { campaignId: draftA, csvText: "telefone\n11988887777", dryRun: true })),
    restPause: await refused(t.mutation(internal.campaignsInternal.internalPauseCampaign, { campaignId: campA, actorMemberId: s.B2.memberId })),
    restDelete: await refused(t.mutation(internal.campaignsInternal.internalDeleteCampaign, { campaignId: draftA, actorMemberId: s.B2.memberId })),
  };
  for (const [k, msg] of Object.entries(errs)) expect(msg, k).toContain(NF);
  const after = await t.run(async (ctx) => ({ a: await ctx.db.get(campA), d: await ctx.db.get(draftA), r: await ctx.db.get(rid), rd: await ctx.db.get(ridDraft) }));
  expect(after.a?.status).toBe("running");
  expect(after.d?.name).toBe("CAMP-SEGREDO");
  expect(after.r && after.rd).toBeTruthy();
  await cancelPendingJobs(t);
});

test("restrito: criar/trocar para número do colega e público por segmento/importação são recusados", async () => {
  const { s, campB, B2 } = await setup();
  expect(await refused(B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chA) as never))).toContain("Canal WhatsApp não encontrado");
  expect(await refused(B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chB, { audience: { source: "segment" } }) as never))).toContain("segmento");
  expect(await refused(B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chB, { audience: { source: "import" } }) as never))).toContain("segmento");
  expect(await refused(B2.mutation(api.campaigns.updateCampaign, { campaignId: campB, patch: { channelConfigId: s.chA } } as never))).toContain("Canal WhatsApp não encontrado");
  expect(await refused(B2.mutation(api.campaigns.updateCampaign, { campaignId: campB, patch: { audience: { source: "segment" } } } as never))).toContain("segmento");
  expect((await t.run((c) => c.db.get(campB)))?.channelConfigId).toBe(s.chB);
  await cancelPendingJobs(t);
});

test("restrito: arquivo de colega recusado em campanha e no CSV; o próprio passa", async () => {
  const { s, campB, B2 } = await setup();
  const foreign = await insertFile(s, s.A.memberId);
  const own = await insertFile(s, s.B2.memberId);
  const withFile = (id: Id<"files">) => ({ kind: "text", variants: [{ text: "oi", attachmentFileIds: [id] }] });
  expect(await refused(B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chB, { content: withFile(foreign) }) as never))).toContain("Anexo inválido");
  expect(await refused(B2.mutation(api.campaigns.updateCampaign, { campaignId: campB, patch: { content: withFile(foreign) } } as never))).toContain("Anexo inválido");
  expect(await refused(B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chB, { content: withFile(own) }) as never))).toBeNull();
  const csvForeign = await insertFile(s, s.A.memberId, "import_file");
  expect(await refused(B2.action(api.campaigns.importRecipientsCsv, { campaignId: campB, fileId: csvForeign, dryRun: true }))).toContain("Anexo inválido");
  await cancelPendingJobs(t);
});

test("dono do número opera a própria campanha de ponta a ponta", async () => {
  const { s, campB, B2 } = await setup();
  const created = (await B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chB) as never)) as Id<"campaigns">;
  await B2.mutation(api.campaigns.updateCampaign, { campaignId: created, patch: { name: "renomeada" } } as never);
  const dup = await B2.mutation(api.campaigns.duplicateCampaign, { campaignId: created });
  const added = (await B2.mutation(api.campaigns.addManualRecipients, { campaignId: created, entries: [{ phone: "11988887777" }] })) as { added: number };
  expect(added.added).toBe(1);
  const csv = (await B2.action(api.campaigns.importRecipientsCsv, { campaignId: created, csvText: "telefone\n11977776666", dryRun: true })) as { valid?: number; headers: string[] };
  expect(csv.headers).toEqual(["telefone"]);
  const rid = (await t.run((c) => c.db.query("campaignRecipients").withIndex("by_campaign", (q) => q.eq("campaignId", created)).first()))!._id;
  await B2.mutation(api.campaigns.removeRecipient, { recipientId: rid });
  await B2.mutation(api.campaigns.clearRecipients, { campaignId: created });
  await t.run((c) => c.db.patch(campB, { status: "running" } as never));
  await B2.mutation(api.campaigns.pauseCampaign, { campaignId: campB });
  // Frente F (F3): reenviar falhas vale em pausada (e concluída), não em cancelada.
  await B2.mutation(api.campaigns.retryFailed, { campaignId: campB });
  await B2.mutation(api.campaigns.resumeCampaign, { campaignId: campB });
  await B2.mutation(api.campaigns.cancelCampaign, { campaignId: campB });
  await B2.mutation(api.campaigns.deleteCampaign, { campaignId: dup });
  expect((await t.run((c) => c.db.get(created)))?.name).toBe("renomeada");
  await cancelPendingJobs(t);
});

test("dono do número lança a própria campanha: sai de rascunho e os destinatários seguem na fila", async () => {
  const { s, B2 } = await setup();
  const created = (await B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chB) as never)) as Id<"campaigns">;
  const added = (await B2.mutation(api.campaigns.addManualRecipients, { campaignId: created, entries: [{ phone: "11988887777" }] })) as { added: number };
  expect(added.added).toBe(1);
  const res = await B2.mutation(api.campaigns.launchCampaign, {
    campaignId: created, consentAck: true, bridgeRiskAck: true, newNumberRiskAck: true,
  } as never);
  expect(res.status).toBe("running");
  const after = await t.run(async (ctx) => ({
    campaign: await ctx.db.get(created),
    recipients: await ctx.db.query("campaignRecipients").withIndex("by_campaign", (q) => q.eq("campaignId", created)).collect(),
  }));
  expect(after.campaign?.status).toBe("running");
  expect(after.campaign?.safety?.consentAck?.acceptedBy).toBe(s.B2.memberId);
  expect(after.recipients).toHaveLength(1);
  expect(after.recipients[0].status).toBe("pending");
  await cancelPendingJobs(t);
});

test("admin vê e opera tudo (sem mudança)", async () => {
  const { s, campA, campB } = await setup();
  const admin = asMember(t, s.admin);
  const list = (await admin.query(api.campaigns.listCampaigns, { organizationId: s.organizationId })) as unknown[];
  expect(list).toHaveLength(2);
  expect(await admin.query(api.campaigns.getCampaign, { campaignId: campA })).not.toBeNull();
  expect(await refused(admin.mutation(api.campaigns.updateCampaign, { campaignId: campB, patch: { name: "ok" } } as never))).toBeNull();
  expect(await refused(admin.mutation(api.campaigns.createCampaign, draftArgs(s, s.chA, { audience: { source: "segment" } }) as never))).toBeNull();
  await cancelPendingJobs(t);
});

test("módulo desligado: o agente opera a campanha do colega como sempre", async () => {
  const { s, campA, B2 } = await setup({ moduleOn: false });
  const list = (await B2.query(api.campaigns.listCampaigns, { organizationId: s.organizationId })) as unknown[];
  expect(list).toHaveLength(2);
  expect(await B2.query(api.campaigns.getCampaign, { campaignId: campA })).not.toBeNull();
  expect(await refused(B2.mutation(api.campaigns.updateCampaign, { campaignId: campA, patch: { name: "livre" } } as never))).toBeNull();
  expect(await refused(B2.mutation(api.campaigns.createCampaign, draftArgs(s, s.chA, { audience: { source: "segment" } }) as never))).toBeNull();
  await cancelPendingJobs(t);
});
