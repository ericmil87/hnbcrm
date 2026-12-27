// "Uso por funcionalidade" (/admin): LEITURA das tabelas de tenant, por org. Só `query`s (sem OCC,
// nenhuma escrita de propósito: o guard da porta da agenda proíbe escrever e ler as tabelas da
// agenda no mesmo arquivo). O driver e
// as escritas em `platformOrgFeatureUsage`/frota ficam em `platformFeatureUsage.ts`, sem nome de
// tabela de tenant. Custo e decisões: docs/architecture/platform-admin.md.
import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isChannelConnectedNow } from "./lib/platformActivation";
import { isMembershipRevoked } from "./lib/auth";
import { orgAiActive } from "./lib/agentSecurity";
import { attendantActive } from "./lib/mediaEnrichment";
import { monthKeyUtc } from "./lib/aiSpend";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import {
  counted,
  evaluateOrgFeatures,
  LIGHT_CAP,
  type Counted,
  type Exists,
  type FeatureResult,
  type OrgFeatureFacts,
} from "./lib/platformFeatureUsage";
import { featureUsageEntryValidator } from "./schemaPlatform";

const CHANNELS_CAP = 20;
const AI_MEMBERS_CAP = 10;

const resultsValidator = v.array(featureUsageEntryValidator);

/** UTC: mês anterior ao de `now` ("AAAA-MM"). */
export function previousMonthKeyUtc(now: number): string {
  const d = new Date(now);
  return monthKeyUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 1);
}

const exists = (row: { _creationTime: number } | null): Exists => ({ exists: row !== null, lastAt: row?._creationTime ?? null });

/**
 * Lê os fatos de UMA org. Só índices por organização; tabelas de documentos grandes (grupos,
 * formulários, tarefas, agendamentos, projetos, publicações) só com `.first()`; contagens só em
 * tabelas de documentos pequenos (`take(cap + 1)`); equipe lida do mais novo para o mais antigo
 * (removidos antigos não escondem ativos recentes).
 */
export async function gatherOrgFacts(ctx: QueryCtx, org: Doc<"organizations">, now: number): Promise<OrgFeatureFacts> {
  const orgId = org._id;
  const month = monthKeyUtc(now);
  const prevMonth = previousMonthKeyUtc(now);
  const mods = org.settings.modules ?? {};
  const ai = org.settings.aiConfig;

  const [channels, aiMembers, humanMembers, usage, usagePrev, aiMonth, aiMonthPrev, attendantRun, visionRun, copilotRun] = await Promise.all([
    ctx.db.query("channelConfigs").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).take(CHANNELS_CAP + 1),
    ctx.db.query("teamMembers").withIndex("by_organization_and_type", (q) => q.eq("organizationId", orgId).eq("type", "ai")).order("desc").take(AI_MEMBERS_CAP),
    ctx.db.query("teamMembers").withIndex("by_organization_and_type", (q) => q.eq("organizationId", orgId).eq("type", "human")).order("desc").take(LIGHT_CAP + 1),
    ctx.db.query("orgUsageMonthly").withIndex("by_organization_and_month", (q) => q.eq("organizationId", orgId).eq("month", month)).first(),
    ctx.db.query("orgUsageMonthly").withIndex("by_organization_and_month", (q) => q.eq("organizationId", orgId).eq("month", prevMonth)).first(),
    ctx.db.query("aiUsageMonthly").withIndex("by_organization_and_month", (q) => q.eq("organizationId", orgId).eq("month", month)).first(),
    ctx.db.query("aiUsageMonthly").withIndex("by_organization_and_month", (q) => q.eq("organizationId", orgId).eq("month", prevMonth)).first(),
    lastRunAt(ctx, orgId, "attendant"),
    lastRunAt(ctx, orgId, "vision"),
    lastRunAt(ctx, orgId, "copilot"),
  ]);

  const connected = channels.slice(0, CHANNELS_CAP).filter(isChannelConnectedNow);
  const channelsCapped = channels.length > CHANNELS_CAP;
  const ofChannel = (pred: (c: Doc<"channelConfigs">) => boolean): Counted => ({
    n: connected.filter(pred).length,
    capped: channelsCapped,
  });
  const isWhats = (c: Doc<"channelConfigs">) => c.channel === "whatsapp";
  const isBridge = (c: Doc<"channelConfigs">) => isWhats(c) && (c.provider ?? "meta") === "bridge";

  const attendants = aiMembers.filter((m) => !isMembershipRevoked(m) && m.agentProfile?.kind === "attendant");
  const modeCount = (mode: "autopilot" | "suggest" | "classify") => attendants.filter((m) => m.agentProfile?.mode === mode).length;
  const humans = humanMembers.slice(0, LIGHT_CAP).filter((m) => !isMembershipRevoked(m));

  const [
    latestCampaign,
    followDone,
    followScheduled,
    followDrafted,
    group,
    groupPost,
    appt,
    aiAppt,
    schedSettings,
    task,
    project,
    formPublished,
    lastSubmission,
    importDone,
    importWithErrors,
    apiKeys,
    webhooks,
    telegram,
    push,
  ] = await Promise.all([
    ctx.db.query("campaigns").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).order("desc").first(),
    ctx.db.query("aiFollowUps").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "done")).order("desc").take(LIGHT_CAP + 1),
    ctx.db.query("aiFollowUps").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "scheduled")).first(),
    ctx.db.query("aiFollowUps").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "drafted")).first(),
    ctx.db.query("groupChats").withIndex("by_organization_and_monitored", (q) => q.eq("organizationId", orgId).eq("monitored", true)).first(),
    ctx.db.query("groupPosts").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "active")).first(),
    ctx.db.query("schedAppointments").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).order("desc").first(),
    ctx.db.query("schedAppointments").withIndex("by_organization_and_origin_and_createdAt", (q) => q.eq("organizationId", orgId).eq("origin", "ai")).order("desc").first(),
    mods.scheduling === true
      ? ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).first()
      : Promise.resolve(null),
    ctx.db.query("tasks").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).order("desc").first(),
    ctx.db.query("taskProjects").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).first(),
    ctx.db.query("forms").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "published")).first(),
    ctx.db.query("formSubmissions").withIndex("by_organization_and_created", (q) => q.eq("organizationId", orgId)).order("desc").first(),
    ctx.db.query("importJobs").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "completed")).order("desc").first(),
    ctx.db.query("importJobs").withIndex("by_organization_and_status", (q) => q.eq("organizationId", orgId).eq("status", "completed_with_errors")).order("desc").first(),
    ctx.db.query("apiKeys").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).take(LIGHT_CAP + 1),
    ctx.db.query("webhooks").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).take(LIGHT_CAP + 1),
    ctx.db.query("telegramLinks").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).take(LIGHT_CAP + 1),
    ctx.db.query("pushSubscriptionMembers").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).take(LIGHT_CAP + 1),
  ]);

  const activeKeys = apiKeys.slice(0, LIGHT_CAP).filter((k) => k.isActive);
  const activeHooks = webhooks.slice(0, LIGHT_CAP).filter((w) => w.isActive);
  const activeTelegram = telegram.slice(0, LIGHT_CAP).filter((l) => l.status === "active");
  const maxOf = (xs: Array<number | undefined>): number | null => {
    let m: number | null = null;
    for (const x of xs) if (x !== undefined && (m === null || x > m)) m = x;
    return m;
  };
  const aiTotal = (u: Doc<"orgUsageMonthly"> | null, a: Doc<"aiUsageMonthly"> | null) => (u?.aiAttendances ?? 0) + (a?.conversations ?? 0);

  return {
    aiActive: orgAiActive(org),
    attendantActive: attendantActive(org),
    visionOn: ai?.visionEnabled === true,
    voiceReplyOn: ai?.voiceReplyEnabled === true,
    groupAgentOn: ai?.groupAgentEnabled === true,
    modules: {
      scheduling: mods.scheduling === true,
      translation: mods.translation === true,
      memberScope: mods.memberScope === true,
      units: mods.units === true,
      departments: mods.departments === true,
      attribution: mods.attribution === true,
      central: mods.central === true,
      catalog: mods.catalog === true,
    },
    whatsappConnected: ofChannel(isWhats),
    whatsappBridgeConnected: ofChannel(isBridge),
    whatsappMetaConnected: ofChannel((c) => isWhats(c) && !isBridge(c)),
    instagramConnected: ofChannel((c) => c.channel === "instagram"),
    messengerConnected: ofChannel((c) => c.channel === "messenger"),
    attendants: { total: attendants.length, autopilot: modeCount("autopilot"), suggest: modeCount("suggest"), classify: modeCount("classify") },
    humans: { n: humans.length, capped: humanMembers.length > LIGHT_CAP },
    lastAttendantRunAt: attendantRun,
    lastVisionRunAt: visionRun,
    lastCopilotRunAt: copilotRun,
    aiAttendancesMonth: aiTotal(usage, aiMonth),
    aiAttendancesPrevMonth: aiTotal(usagePrev, aiMonthPrev),
    campaignSendsMonth: usage?.campaignSends ?? 0,
    campaignSendsPrevMonth: usagePrev?.campaignSends ?? 0,
    latestCampaignAt: latestCampaign?._creationTime ?? null,
    followUpsDone: counted(followDone.length, LIGHT_CAP, followDone[0]?._creationTime ?? null),
    followUpsPending: followScheduled !== null || followDrafted !== null,
    monitoredGroups: exists(group),
    activeGroupPosts: exists(groupPost),
    appointments: exists(appt),
    aiAppointmentAt: aiAppt?._creationTime ?? null,
    aiBookingMode: resolveSchedSettings(schedSettings).ai.book,
    tasks: exists(task),
    projects: exists(project),
    formsPublished: exists(formPublished),
    lastFormSubmissionAt: lastSubmission?._creationTime ?? null,
    lastImportAt: maxOf([importDone?._creationTime, importWithErrors?._creationTime]),
    apiKeysActive: { n: activeKeys.length, capped: apiKeys.length > LIGHT_CAP },
    apiLastUsedAt: maxOf(apiKeys.map((k) => k.lastUsed)),
    webhooksActive: { n: activeHooks.length, capped: webhooks.length > LIGHT_CAP },
    webhookLastAt: maxOf(activeHooks.map((w) => w.lastTriggered)),
    telegramLinked: { n: activeTelegram.length, capped: telegram.length > LIGHT_CAP },
    pushDevices: counted(push.length, LIGHT_CAP),
  };
}

async function lastRunAt(ctx: QueryCtx, orgId: Id<"organizations">, kind: "attendant" | "vision" | "copilot"): Promise<number | null> {
  const run = await ctx.db
    .query("agentRuns")
    .withIndex("by_organization_and_kind_and_started", (q) => q.eq("organizationId", orgId).eq("kind", kind))
    .order("desc")
    .first();
  return run?.startedAt ?? null;
}


// ── Peças internas (queries sem OCC + mutations pequenas) ─────────────────────────

/** Uma página de ids de orgs (só `_id`s saem; o cursor é do Convex). */
export const internalOrgPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), numItems: v.number() },
  returns: v.object({ ids: v.array(v.id("organizations")), isDone: v.boolean(), continueCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const numItems = Math.min(50, Math.max(1, Math.floor(args.numItems)));
    const page = await ctx.db.query("organizations").paginate({ cursor: args.cursor, numItems });
    return { ids: page.page.map((o) => o._id), isDone: page.isDone, continueCursor: page.isDone ? null : page.continueCursor };
  },
});

/** Funcionalidades de UMA org (`null` = org apagada). `now` vem do chamador (query não lê relógio). */
export const internalComputeOrg = internalQuery({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.union(v.null(), v.object({ demo: v.boolean(), features: resultsValidator })),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    const features: FeatureResult[] = evaluateOrgFeatures(await gatherOrgFacts(ctx, org, args.now));
    return { demo: org.settings.demoMode === true, features };
  },
});

