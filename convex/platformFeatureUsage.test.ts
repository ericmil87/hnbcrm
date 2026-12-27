/// <reference types="vite/client" />
/**
 * "Uso por funcionalidade" (/admin): porta de admin, `computedAt: null` antes da 1ª rodada, demo fora
 * da frota, lotes por cursor (retoma e termina), regra de "em uso" por funcionalidade, contagem com
 * teto ("n+"), op com `dryRun` que não grava e paridade do catálogo.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Falha injetável no avaliador (por chamada) para provar que UMA org que lança não derruba a rodada.
const boom = vi.hoisted(() => ({ failOnCall: 0, calls: 0 }));
vi.mock("./lib/platformFeatureUsage", async (orig) => {
  const m = await orig<typeof import("./lib/platformFeatureUsage")>();
  return {
    ...m,
    evaluateOrgFeatures: (f: Parameters<typeof m.evaluateOrgFeatures>[0]) => {
      boom.calls++;
      if (boom.failOnCall > 0 && boom.calls === boom.failOnCall) throw new Error("boom");
      return m.evaluateOrgFeatures(f);
    },
  };
});
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { PLATFORM_ADMIN_DENIED } from "./lib/platformAdmin";
import { FEATURE_GROUPS, FEATURE_KEYS, FEATURES } from "./lib/platformFeatureCatalog";
import {
  addToFleetAcc,
  counted,
  emptyFleetAcc,
  evaluateOrgFeatures,
  LIGHT_CAP,
  type Exists,
  type OrgFeatureFacts,
} from "./lib/platformFeatureUsage";
import { catalogSignature, FEATURE_USAGE_BATCH } from "./platformFeatureUsage";
import { previousMonthKeyUtc } from "./platformFeatureUsageRead";
import { monthKeyUtc } from "./lib/aiSpend";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import * as platformAdmin from "./platformAdmin";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const ADMIN_EMAIL = "dono@exemplo.test";
let t: TestConvex<typeof schema>;

const NO: Exists = { exists: false };
const YES: Exists = { exists: true, lastAt: 7 };
beforeEach(() => {
  boom.failOnCall = 0;
  boom.calls = 0;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", ADMIN_EMAIL);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const admin = async () => as(await t.run(async (ctx) => ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Dono", emailVerificationTime: NOW - 1000 })));

async function insertOrg(opts: { demo?: boolean; settings?: Partial<Doc<"organizations">["settings"]> } = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.demo ? { demoMode: true } : {}), ...opts.settings },
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}
async function insertMember(orgId: Id<"organizations">, extra: Partial<Doc<"teamMembers">> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("teamMembers", {
      organizationId: orgId,
      name: "Pessoa",
      role: "agent",
      type: "human",
      status: "active",
      createdAt: NOW,
      updatedAt: NOW,
      ...extra,
    }),
  );
}
async function insertBridge(orgId: Id<"organizations">, state: "connected" | "disconnected" = "connected") {
  return await t.run(async (ctx) =>
    ctx.db.insert("channelConfigs", {
      organizationId: orgId,
      channel: "whatsapp",
      provider: "bridge",
      displayName: "Zap",
      bridgeInstanceId: `i-${Math.random().toString(36).slice(2, 8)}`,
      bridgeSessionState: state,
      status: state === "connected" ? "active" : "error",
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}
const runAll = async () => {
  await t.action(internal.platformFeatureUsage.internalRefreshFeatureUsage, {});
  await drain();
};
const orgDoc = (orgId: Id<"organizations">) =>
  t.run(async (ctx) => ctx.db.query("platformOrgFeatureUsage").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).first());
const fleetDocs = () => t.run(async (ctx) => ctx.db.query("platformFeatureUsageFleet").collect());
const feat = <T extends { key: string }>(rows: T[], key: string): T => rows.find((r) => r.key === key)!;

describe("catálogo", () => {
  test("chaves únicas snake_case, grupos válidos e avaliador cobre todas na ordem", () => {
    expect(new Set(FEATURE_KEYS).size).toBe(FEATURE_KEYS.length);
    for (const f of FEATURES) {
      expect(f.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(FEATURE_GROUPS).toContain(f.group);
      if (f.fleetVolume) expect(f.volumeUnit).not.toBeNull();
    }
    expect(evaluateOrgFeatures(baseFacts()).map((r) => r.key)).toEqual([...FEATURE_KEYS]);
  });
});

function baseFacts(over: Partial<OrgFeatureFacts> = {}): OrgFeatureFacts {
  const none = counted(0, LIGHT_CAP);
  return {
    aiActive: false, attendantActive: false, visionOn: false, voiceReplyOn: false, groupAgentOn: false,
    modules: { scheduling: false, translation: false, memberScope: false, units: false, departments: false, attribution: false, central: false, catalog: false },
    whatsappConnected: none, whatsappBridgeConnected: none, whatsappMetaConnected: none, instagramConnected: none, messengerConnected: none,
    attendants: { total: 0, autopilot: 0, suggest: 0, classify: 0 },
    humans: counted(1, LIGHT_CAP),
    lastAttendantRunAt: null, lastVisionRunAt: null, lastCopilotRunAt: null,
    aiAttendancesMonth: 0, aiAttendancesPrevMonth: 0, campaignSendsMonth: 0, campaignSendsPrevMonth: 0, latestCampaignAt: null,
    followUpsDone: none, followUpsPending: false,
    monitoredGroups: NO, activeGroupPosts: NO,
    appointments: NO, aiAppointmentAt: null, aiBookingMode: "propose",
    tasks: NO, projects: NO, formsPublished: NO,
    lastFormSubmissionAt: null, lastImportAt: null,
    apiKeysActive: none, apiLastUsedAt: null, webhooksActive: none, webhookLastAt: null,
    telegramLinked: none, pushDevices: none,
    ...over,
  };
}
const inUse = (f: OrgFeatureFacts) => new Set(evaluateOrgFeatures(f).filter((r) => r.inUse).map((r) => r.key));

describe("regras de 'em uso' (avaliador puro)", () => {
  test("org vazia não usa nada", () => {
    expect(inUse(baseFacts()).size).toBe(0);
  });
  test("canais: bridge x API oficial x Instagram x Messenger", () => {
    const one = counted(1, 20);
    expect(inUse(baseFacts({ whatsappConnected: one, whatsappBridgeConnected: one }))).toEqual(new Set(["whatsapp_connected", "whatsapp_bridge"]));
    expect(inUse(baseFacts({ whatsappConnected: one, whatsappMetaConnected: one }))).toEqual(new Set(["whatsapp_connected", "whatsapp_official_api"]));
    expect(inUse(baseFacts({ instagramConnected: one, messengerConnected: one }))).toEqual(new Set(["instagram_connected", "messenger_connected"]));
  });
  test("IA: atendente exige IA ativa + atendente configurado; modos; visão/voz/grupo só com IA ativa", () => {
    const att = { total: 2, autopilot: 1, suggest: 1, classify: 0 };
    expect(inUse(baseFacts({ attendants: att }))).toEqual(new Set()); // IA desligada
    expect(inUse(baseFacts({ attendantActive: true, aiActive: true }))).toEqual(new Set()); // sem membro IA
    expect(inUse(baseFacts({ attendantActive: true, aiActive: true, attendants: att, visionOn: true, voiceReplyOn: true, groupAgentOn: true }))).toEqual(
      new Set(["ai_attendant", "ai_mode_autopilot", "ai_mode_suggest", "ai_vision", "ai_voice_reply", "ai_group_agent"]),
    );
    // resposta em áudio exige atendente de verdade (IA aceita sem membro não basta)
    expect(inUse(baseFacts({ attendantActive: true, aiActive: true, voiceReplyOn: true })).has("ai_voice_reply")).toBe(false);
    expect(inUse(baseFacts({ visionOn: true }))).toEqual(new Set()); // flag sem IA ativa
  });
  test("IA: atendimentos do mês, follow-up e copiloto", () => {
    const r = evaluateOrgFeatures(baseFacts({ aiAttendancesMonth: 7, followUpsDone: counted(30, LIGHT_CAP, 5), lastCopilotRunAt: 99 }));
    expect(feat(r, "ai_attendances_month")).toMatchObject({ inUse: true, volume: 7 });
    expect(feat(r, "ai_followups")).toMatchObject({ inUse: true, volume: LIGHT_CAP, capped: true, lastUsedAt: 5 });
    expect(feat(r, "ai_copilot")).toMatchObject({ inUse: true, lastUsedAt: 99 });
    expect(inUse(baseFacts({ followUpsPending: true }))).toEqual(new Set(["ai_followups"]));
  });
  test("campanhas, grupos e publicações", () => {
    expect(inUse(baseFacts({ latestCampaignAt: 1 }))).toEqual(new Set(["campaigns"]));
    expect(inUse(baseFacts({ campaignSendsMonth: 3 }))).toEqual(new Set(["campaigns"]));
    expect(inUse(baseFacts({ campaignSendsPrevMonth: 3 }))).toEqual(new Set(["campaigns"])); // dia 1: mês anterior vale
    expect(inUse(baseFacts({ monitoredGroups: YES, activeGroupPosts: YES }))).toEqual(new Set(["whatsapp_groups", "group_posts"]));
  });
  test("agenda: módulo, agendamentos, IA marcando (config) e IA marcou (dado)", () => {
    const m = { scheduling: true, translation: false, memberScope: false, units: false, departments: false, attribution: false, central: false, catalog: false };
    expect(inUse(baseFacts({ modules: m }))).toEqual(new Set(["agenda_module"]));
    const att = { total: 1, autopilot: 0, suggest: 1, classify: 0 };
    expect(inUse(baseFacts({ modules: m, attendantActive: true }))).toEqual(new Set(["agenda_module"])); // IA aceita, mas sem atendente
    expect(inUse(baseFacts({ modules: m, attendantActive: true, attendants: att }))).toEqual(new Set(["agenda_module", "agenda_ai_booking_on", "ai_attendant", "ai_mode_suggest"]));
    expect(inUse(baseFacts({ modules: m, attendantActive: true, attendants: att, aiBookingMode: "off" })).has("agenda_ai_booking_on")).toBe(false);
    expect(inUse(baseFacts({ appointments: YES, aiAppointmentAt: 8 }))).toEqual(new Set(["agenda_appointments", "agenda_ai_booked"]));
  });
  test("trabalho: tarefas, projetos, formulários, importação", () => {
    expect(
      inUse(baseFacts({ tasks: YES, projects: YES, formsPublished: YES, lastFormSubmissionAt: 4, lastImportAt: 5 })),
    ).toEqual(new Set(["tasks", "task_projects", "forms_published", "forms_submissions", "import_used"]));
  });
  test("integrações: chaves, uso de API, webhooks, Telegram, push", () => {
    const one = counted(1, LIGHT_CAP);
    expect(inUse(baseFacts({ apiKeysActive: one, apiLastUsedAt: 9, webhooksActive: one, telegramLinked: one, pushDevices: one }))).toEqual(
      new Set(["api_keys", "api_used", "webhooks_outgoing", "telegram_linked", "push_subscribed"]),
    );
    expect(inUse(baseFacts({ apiKeysActive: one }))).toEqual(new Set(["api_keys"])); // chave nunca usada
  });
  test("módulos e equipe (mais de 1 pessoa)", () => {
    const m = { scheduling: false, translation: true, memberScope: true, units: true, departments: true, attribution: true, central: true, catalog: true };
    expect(inUse(baseFacts({ modules: m }))).toEqual(new Set(["translation", "member_scope", "units", "departments", "attribution", "central", "catalog_module"]));
    expect(inUse(baseFacts({ humans: counted(1, LIGHT_CAP) })).has("team_multi")).toBe(false);
    expect(inUse(baseFacts({ humans: counted(2, LIGHT_CAP) })).has("team_multi")).toBe(true);
  });
  test("acumulador da frota soma 'em uso' e só o volume das chaves exatas", () => {
    const r = evaluateOrgFeatures(baseFacts({ aiAttendancesMonth: 4, tasks: YES }));
    const acc = addToFleetAcc(addToFleetAcc(emptyFleetAcc(), r), r);
    const at = (k: string) => acc[FEATURE_KEYS.indexOf(k)];
    expect(at("ai_attendances_month")).toEqual({ orgs: 2, volume: 8 });
    expect(at("tasks")).toEqual({ orgs: 2, volume: 0 }); // sem volume na frota
  });
});

describe("consultas do painel", () => {
  test("não-admin é recusado nas duas queries; sem sessão também", async () => {
    const orgId = await insertOrg();
    const userId = await t.run(async (ctx) => ctx.db.insert("users", { email: "outro@exemplo.test", emailVerificationTime: NOW }));
    await expect(as(userId).query(api.platformAdmin.featureUsage, {})).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    await expect(as(userId).query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    await expect(t.query(api.platformAdmin.featureUsage, {})).rejects.toThrow();
  });

  test("antes da 1ª rodada: computedAt null (frota e org)", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    const fleet = await a.query(api.platformAdmin.featureUsage, {});
    expect(fleet.computedAt).toBeNull();
    expect(fleet.totalOrgs).toBe(0);
    expect(fleet.features.map((f) => f.key)).toEqual([...FEATURE_KEYS]);
    expect(fleet.failedOrgs).toBe(0);
    expect(fleet.features.every((f) => f.orgs === 0 && f.volume === null)).toBe(true);
    expect(await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).toEqual({ computedAt: null, features: [] });
  });

  test("retornos casam com os validators", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    await insertBridge(orgId);
    await runAll();
    assertMatchesReturns(await a.query(api.platformAdmin.featureUsage, {}), platformAdmin.featureUsage);
    assertMatchesReturns(await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId }), platformAdmin.orgFeatureUsage);
  });
});

describe("rodada (cron)", () => {
  test("fixture: uso por org, demo fora da frota mas com detalhe próprio", async () => {
    const a = await admin();
    const real = await insertOrg({ settings: { modules: { translation: true } } });
    await insertBridge(real, "connected");
    await insertBridge(real, "disconnected"); // não conectado: não conta
    await insertMember(real);
    await insertMember(real);
    await insertMember(real, { removedAt: NOW }); // removido: não conta
    const month = monthKeyUtc(NOW);
    await t.run(async (ctx) => {
      await ctx.db.insert("orgUsageMonthly", { organizationId: real, month, campaignSends: 40, aiAttendances: 6, updatedAt: NOW });
      await ctx.db.insert("aiUsageMonthly", { organizationId: real, month, costUsdMicros: 0, runs: 0, conversations: 2, byKind: {}, updatedAt: NOW });
    });
    const empty = await insertOrg();
    const demo = await insertOrg({ demo: true });
    await insertBridge(demo);

    await runAll();

    const doc = await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: real });
    expect(doc.computedAt).toBe(NOW);
    expect(feat(doc.features, "whatsapp_connected")).toMatchObject({ inUse: true, volume: 1, capped: false });
    expect(feat(doc.features, "whatsapp_bridge").inUse).toBe(true);
    expect(feat(doc.features, "whatsapp_official_api").inUse).toBe(false);
    expect(feat(doc.features, "translation").inUse).toBe(true);
    expect(feat(doc.features, "team_multi")).toMatchObject({ inUse: true, volume: 2 });
    expect(feat(doc.features, "ai_attendances_month")).toMatchObject({ inUse: true, volume: 8 });
    expect(feat(doc.features, "campaigns")).toMatchObject({ inUse: true, volume: 40 });
    expect(feat(doc.features, "ai_attendant").inUse).toBe(false);
    expect((await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: empty })).features.filter((f) => f.inUse)).toEqual([]);
    expect(feat((await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: demo })).features, "whatsapp_connected").inUse).toBe(true);
    expect((await orgDoc(demo))?.demo).toBe(true);

    const fleet = await a.query(api.platformAdmin.featureUsage, {});
    expect(fleet.computedAt).toBe(NOW);
    expect(fleet.totalOrgs).toBe(2); // demo fora
    expect(feat(fleet.features, "whatsapp_connected").orgs).toBe(1); // a org demo não conta
    expect(feat(fleet.features, "translation").orgs).toBe(1);
    expect(feat(fleet.features, "ai_attendances_month")).toMatchObject({ orgs: 1, volume: 8, volumeUnit: "attendances_month" });
    expect(feat(fleet.features, "campaigns")).toMatchObject({ orgs: 1, volume: 40, volumeUnit: "campaign_sends_month" });
    expect(feat(fleet.features, "team_multi")).toMatchObject({ orgs: 1, volume: null, volumeUnit: null });
    expect(fleet.failedOrgs).toBe(0);
  });

  test("atendente IA: ativo + modos pelo perfil; membro removido ou IA sem aceite não contam", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    const human = await insertMember(orgId, { role: "admin" });
    await t.run(async (ctx) => {
      await ctx.db.patch(orgId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.5, lgpdAck: { acceptedAt: NOW, acceptedBy: human }, visionEnabled: true } } });
    });
    await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "autopilot" } });
    await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "classify" } });
    await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "suggest" }, removedAt: NOW });
    await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "copilot", mode: "suggest" } });
    await runAll();
    const f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "ai_attendant")).toMatchObject({ inUse: true, volume: 2 });
    expect(feat(f, "ai_mode_autopilot").inUse).toBe(true);
    expect(feat(f, "ai_mode_classify").inUse).toBe(true);
    expect(feat(f, "ai_mode_suggest").inUse).toBe(false);
    expect(feat(f, "ai_vision").inUse).toBe(true);

    await t.run(async (ctx) => ctx.db.patch(orgId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.5 } } }));
    await runAll();
    const g = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(g, "ai_attendant").inUse).toBe(false); // sem aceite LGPD
    expect(feat(g, "ai_vision").inUse).toBe(false);
  });

  test("API, webhooks e teto: 26 chaves ativas = 25+ (capped)", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    const member = await insertMember(orgId, { role: "admin" });
    await t.run(async (ctx) => {
      for (let i = 0; i < LIGHT_CAP + 1; i++) {
        await ctx.db.insert("apiKeys", { organizationId: orgId, teamMemberId: member, name: `k${i}`, keyHash: `h${i}`, isActive: true, lastUsed: i === 3 ? NOW - 5 : undefined, createdAt: NOW });
      }
      await ctx.db.insert("webhooks", { organizationId: orgId, name: "w", url: "https://x.test", events: ["*"], secret: "s", isActive: false, createdAt: NOW });
    });
    await runAll();
    const f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "api_keys")).toMatchObject({ inUse: true, volume: LIGHT_CAP, capped: true });
    expect(feat(f, "api_used")).toMatchObject({ inUse: true, lastUsedAt: NOW - 5 });
    expect(feat(f, "webhooks_outgoing").inUse).toBe(false); // inativo
  });

  test("agenda: módulo + settings 'off' da IA; agendamento criado pela IA", async () => {
    const a = await admin();
    const orgId = await insertOrg({ settings: { modules: { scheduling: true } } });
    const human = await insertMember(orgId, { role: "admin" });
    await t.run(async (ctx) =>
      ctx.db.patch(orgId, {
        settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true }, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.5, lgpdAck: { acceptedAt: NOW, acceptedBy: human } } },
      }),
    );
    await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "suggest" } });
    await runAll();
    let f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "agenda_module").inUse).toBe(true);
    expect(feat(f, "agenda_ai_booking_on").inUse).toBe(true); // padrão "propose"
    await t.run(async (ctx) => ctx.db.insert("schedSettings", { organizationId: orgId, ai: { book: "off" }, updatedAt: NOW } as never));
    await runAll();
    f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "agenda_ai_booking_on").inUse).toBe(false);
  });

  test("lote por cursor: > 1 página retoma, termina e agrega todas as orgs", async () => {
    const a = await admin();
    const n = FEATURE_USAGE_BATCH * 2 + 3;
    for (let i = 0; i < n; i++) await insertOrg({ settings: { modules: { central: true } } });
    await insertOrg({ demo: true, settings: { modules: { central: true } } });
    const first = await t.action(internal.platformFeatureUsage.internalRefreshFeatureUsage, {});
    expect(first).toMatchObject({ processed: FEATURE_USAGE_BATCH, done: false, aborted: false });
    expect(await fleetDocs()).toHaveLength(0); // agregado só ao fim
    await drain();
    const docs = await t.run(async (ctx) => ctx.db.query("platformOrgFeatureUsage").collect());
    expect(docs).toHaveLength(n + 1);
    const fleet = await a.query(api.platformAdmin.featureUsage, {});
    expect(fleet.totalOrgs).toBe(n);
    expect(feat(fleet.features, "central").orgs).toBe(n);
    // nova rodada substitui (não duplica) docs e agregado
    await runAll();
    expect(await t.run(async (ctx) => ctx.db.query("platformOrgFeatureUsage").collect())).toHaveLength(n + 1);
    expect(await fleetDocs()).toHaveLength(1);
  });

  test("cron desligado (CRONS_DISABLED) não processa", async () => {
    vi.stubEnv("CRONS_DISABLED", "1");
    await insertOrg();
    const r = await t.action(internal.platformFeatureUsage.internalRefreshFeatureUsage, { fromCron: true });
    expect(r.processed).toBe(0);
    expect(await fleetDocs()).toHaveLength(0);
  });
});

describe("op internalRecomputeFeatureUsage", () => {
  test("dryRun (padrão) não grava nada e devolve a página + next", async () => {
    for (let i = 0; i < 4; i++) await insertOrg({ settings: { modules: { translation: true } } });
    const r = await t.action(internal.opsPlatformAdmin.internalRecomputeFeatureUsage, { pageSize: 3 });
    expect(r).toMatchObject({ dryRun: true, processed: 3, counted: 3, failed: 0, done: false, scheduled: false });
    expect(r.pageUse.find((p) => p.key === "translation")?.orgs).toBe(3);
    expect(r.next).not.toBeNull();
    await drain();
    expect(await t.run(async (ctx) => ctx.db.query("platformOrgFeatureUsage").collect())).toHaveLength(0);
    expect(await fleetDocs()).toHaveLength(0);
    // continuar à mão a partir do `next`
    const r2 = await t.action(internal.opsPlatformAdmin.internalRecomputeFeatureUsage, { pageSize: 3, ...r.next! });
    expect(r2).toMatchObject({ processed: 1, done: true, next: null });
  });

  test("dryRun:false agenda a rodada completa e grava docs + agregado", async () => {
    const a = await admin();
    for (let i = 0; i < 4; i++) await insertOrg({ settings: { modules: { units: true } } });
    const r = await t.action(internal.opsPlatformAdmin.internalRecomputeFeatureUsage, { dryRun: false });
    expect(r).toMatchObject({ scheduled: true });
    await drain();
    expect(await t.run(async (ctx) => ctx.db.query("platformOrgFeatureUsage").collect())).toHaveLength(4);
    const fleet = await a.query(api.platformAdmin.featureUsage, {});
    expect(fleet.totalOrgs).toBe(4);
    expect(feat(fleet.features, "units").orgs).toBe(4);
  });
});

describe("revisão: resiliência, equipe, catálogo e virada de mês", () => {
  test("uma org que lança é pulada: a rodada termina, grava a frota e informa failedOrgs", async () => {
    const a = await admin();
    const n = FEATURE_USAGE_BATCH + 5;
    const ids: Id<"organizations">[] = [];
    for (let i = 0; i < n; i++) ids.push(await insertOrg({ settings: { modules: { central: true } } }));
    boom.failOnCall = 3; // a 3ª org da rodada lança
    await runAll();
    const fleet = await a.query(api.platformAdmin.featureUsage, {});
    expect(fleet.computedAt).toBe(NOW);
    expect(fleet.failedOrgs).toBe(1);
    expect(fleet.totalOrgs).toBe(n - 1);
    expect(feat(fleet.features, "central").orgs).toBe(n - 1);
    expect(await t.run(async (ctx) => ctx.db.query("platformOrgFeatureUsage").collect())).toHaveLength(n - 1);
  });

  test("dryRun da op também isola a org que lança", async () => {
    for (let i = 0; i < 3; i++) await insertOrg();
    boom.failOnCall = 2;
    const r = await t.action(internal.opsPlatformAdmin.internalRecomputeFeatureUsage, {});
    expect(r).toMatchObject({ processed: 3, counted: 2, failed: 1, done: true });
  });

  test("equipe lida do mais novo: 11 membros IA removidos antigos não escondem o atendente ativo", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    const human = await insertMember(orgId, { role: "admin" });
    await t.run(async (ctx) => ctx.db.patch(orgId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.5, lgpdAck: { acceptedAt: NOW, acceptedBy: human } } } }));
    for (let i = 0; i < 11; i++) await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "suggest" }, removedAt: NOW });
    await insertMember(orgId, { type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "autopilot" } });
    await runAll();
    const f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "ai_attendant")).toMatchObject({ inUse: true, volume: 1 });
    expect(feat(f, "ai_mode_autopilot").inUse).toBe(true);
    expect(feat(f, "ai_mode_suggest").inUse).toBe(false);
  });

  test("team_multi: 26 humanos removidos antigos não escondem 2 ativos recentes", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    for (let i = 0; i < LIGHT_CAP + 1; i++) await insertMember(orgId, { removedAt: NOW });
    await insertMember(orgId);
    await insertMember(orgId);
    await runAll();
    const f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "team_multi")).toMatchObject({ inUse: true, volume: 2 });
  });

  test("agenda ligada + IA aceita SEM atendente: não mostra 'IA marcando' nem voz", async () => {
    const a = await admin();
    const orgId = await insertOrg();
    const human = await insertMember(orgId, { role: "admin" });
    await t.run(async (ctx) =>
      ctx.db.patch(orgId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true }, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.5, voiceReplyEnabled: true, lgpdAck: { acceptedAt: NOW, acceptedBy: human } } } }),
    );
    await runAll();
    const f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "agenda_module").inUse).toBe(true);
    expect(feat(f, "agenda_ai_booking_on").inUse).toBe(false);
    expect(feat(f, "ai_voice_reply").inUse).toBe(false);
  });

  test("catálogo mudou no meio da rodada: aborta sem gravar a frota", async () => {
    const a = await admin();
    for (let i = 0; i < 3; i++) await insertOrg();
    const r = await t.action(internal.platformFeatureUsage.internalRefreshFeatureUsage, { sig: "chaves,antigas", acc: emptyFleetAcc(), totalOrgs: 9 });
    expect(r).toMatchObject({ aborted: true, processed: 0, done: false });
    // acumulador com tamanho diferente do catálogo (chave nova/removida) também aborta
    const r2 = await t.action(internal.platformFeatureUsage.internalRefreshFeatureUsage, { sig: catalogSignature(), acc: emptyFleetAcc().slice(1) });
    expect(r2.aborted).toBe(true);
    await drain();
    expect(await fleetDocs()).toHaveLength(0);
    expect((await a.query(api.platformAdmin.featureUsage, {})).computedAt).toBeNull();
    // rodada normal depois funciona
    await runAll();
    expect(await fleetDocs()).toHaveLength(1);
  });

  test("dia 1: só o mês anterior tem medidor e a org ainda conta 'em uso' (volume = mês corrente)", async () => {
    const a = await admin();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 7, 10)); // 1º de dezembro, 07:10 UTC
    const now = Date.now();
    expect(previousMonthKeyUtc(now)).toBe("2026-11");
    expect(previousMonthKeyUtc(Date.UTC(2026, 0, 1))).toBe("2025-12");
    const orgId = await insertOrg();
    await t.run(async (ctx) => {
      await ctx.db.insert("orgUsageMonthly", { organizationId: orgId, month: "2026-11", campaignSends: 30, aiAttendances: 12, updatedAt: now });
    });
    await runAll();
    const f = (await a.query(api.platformAdmin.orgFeatureUsage, { organizationId: orgId })).features;
    expect(feat(f, "ai_attendances_month")).toMatchObject({ inUse: true, volume: 0 });
    expect(feat(f, "campaigns")).toMatchObject({ inUse: true, volume: 0 });
    const fleet = await a.query(api.platformAdmin.featureUsage, {});
    expect(feat(fleet.features, "ai_attendances_month")).toMatchObject({ orgs: 1, volume: 0 });
  });
});
