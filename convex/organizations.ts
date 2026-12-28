import { v, ConvexError } from "convex/values";
import { query, mutation, internalQuery } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import { requireAuth, requirePermission, getActiveMembership, isMembershipRevoked, requireAccountWithEmail } from "./lib/auth";
import { buildAuditDescription } from "./lib/auditDescription";
import { aiConfigValidator, notifPresetValidator } from "./schema";
import { initialOrgBilling, initialTrialBilling } from "./lib/entitlementsOps";
import { TRIAL } from "./lib/plans";
import { pickFreeOrgSlug } from "./lib/orgSlug";
import { assertSignupTermsVersion, recordTermsAcceptance } from "./terms";
import { assertTimezoneChangeAllowed, resolveTimezoneWrite } from "./lib/schedConfigOps";
import { bumpPlatformStat } from "./lib/platformStats";
import { showsHospitalityInbox, showsHotelReports } from "./lib/hospitalityInbox";
import { reportsV2Enabled } from "./lib/reportsAccess";
import { cleanLabelText, LABEL_KEYS, LABEL_MAX_LENGTH, orgLabelsValidator, type OrgLabels } from "./lib/orgLabels";

// Get user's organizations
export const getUserOrganizations = query({
  args: {},
  returns: v.any(),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    const teamMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(50);

    // Removido da org = some do seletor (o vínculo acabou; o histórico fica).
    const memberships = teamMembers.filter((m) => !isMembershipRevoked(m));
    const seen = new Set<string>();
    const organizations = await Promise.all(
      memberships.map(async (member) => {
        if (seen.has(member.organizationId)) return null;
        seen.add(member.organizationId);
        const org = await ctx.db.get(member.organizationId);
        // `invited`: o vínculo nasceu de convite (quem criou a org não tem
        // `invitedBy`) — o front só anuncia "você foi adicionado" nesse caso.
        // `billing` fica de fora: o doc vai a qualquer membro (inclusive agente).
        // O plano sai só por query filtrada (B3).
        if (!org) return null;
        // Os carimbos da migração para Relatórios também ficam de fora: sai só o resultado da regra.
        const {
          billing: _billing,
          reportsEnabledByMigrationAt: _enabled,
          reportsModuleChangedByOrgAt: _changed,
          reportsCohortNoteFrom: _cohort,
          reportsDefaultsAppliedAt: _defaults,
          ...publicOrg
        } = org;
        void [_billing, _enabled, _changed, _cohort, _defaults];
        return {
          ...publicOrg,
          role: member.role,
          type: member.type,
          invited: member.invitedBy !== undefined,
          ...(org.settings.modules?.central === true
            ? {
                hospitalityInbox: showsHospitalityInbox(org, reportsV2Enabled(org._id)),
                hotelReports: showsHotelReports(org),
              }
            : {}),
        };
      })
    );

    return organizations.filter(Boolean);
  },
});

// Create organization
export const createOrganization = mutation({
  args: {
    name: v.string(),
    // Opcional: sem ele o servidor gera um livre a partir do nome (lib/orgSlug.ts). Explícito
    // e repetido continua recusando (API/MCP/testes).
    slug: v.optional(v.string()),
    // 7b: versão dos Termos que a pessoa aceitou no cadastro (caixa não pré-marcada).
    acceptedTermsVersion: v.optional(v.string()),
  },
  returns: v.id("organizations"),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    // Sessão anônima legada (login anônimo removido na v0.68.1) não cria org.
    const user = await requireAccountWithEmail(ctx, userId);

    // Versão errada recusa ANTES de criar qualquer coisa (front desatualizado).
    if (args.acceptedTermsVersion !== undefined) assertSignupTermsVersion(args.acceptedTermsVersion);

    const slugTaken = async (candidate: string) =>
      (await ctx.db.query("organizations").withIndex("by_slug", (q) => q.eq("slug", candidate)).first()) !== null;
    let slug: string;
    if (args.slug !== undefined) {
      slug = args.slug;
      // ConvexError: em produção um Error comum chega ao cliente como "Server
      // Error"; o front traduz por /slug/i, então a palavra fica.
      if (await slugTaken(slug)) throw new ConvexError("Este endereço (slug) já está em uso por outra organização");
    } else {
      slug = await pickFreeOrgSlug(args.name, slugTaken);
    }

    const now = Date.now();

    // B7a: cadastro em teste. 1 TESTE por usuário: a 2ª org da mesma pessoa herda o MESMO
    // `trialEndsAt` do 1º grant (não ganha 30 dias novos). Se esse teste já venceu, a org nasce
    // em modo leitura (o cron/resolve tratam como teste vencido); liberar por op (`internalSetOrgPlan`).
    let trialEndsAt: number | null = null;
    if (process.env.BILLING_TRIAL_ON_SIGNUP === "true") {
      const firstGrant = await ctx.db
        .query("trialGrants")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .first();
      trialEndsAt = firstGrant ? firstGrant.endsAt : now + TRIAL.days * 24 * 60 * 60 * 1000;
    }

    // Create organization
    const orgId = await ctx.db.insert("organizations", {
      name: args.name,
      slug,
      settings: {
        // Produto PT-BR: os defaults seguem o público (o assistente ajusta).
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        // IA é opt-in total: nasce DESLIGADA; o admin ativa na seção IA
        // (que também exige o aceite LGPD antes de qualquer inferência).
        aiConfig: {
          enabled: false,
          autoAssign: false,
          handoffThreshold: 0.8,
        },
      },
      // Legacy explícito (sem gate) por padrão. Com `BILLING_TRIAL_ON_SIGNUP="true"` a org
      // nasce em teste de 30 dias (1 teste por usuário: ver `trialEndsAt` acima).
      billing: trialEndsAt === null ? initialOrgBilling(now) : initialTrialBilling(now, trialEndsAt),
      createdAt: now,
      updatedAt: now,
    });

    // Painel /admin (rollup diário; a porta nunca lança).
    await bumpPlatformStat(ctx, "orgsCreated", 1, now);
    if (trialEndsAt !== null) {
      await ctx.db.insert("trialGrants", { userId, organizationId: orgId, startedAt: now, endsAt: trialEndsAt });
      await bumpPlatformStat(ctx, "trialsStarted", 1, now);
    }
    if (args.acceptedTermsVersion !== undefined) {
      await recordTermsAcceptance(ctx, { userId, version: args.acceptedTermsVersion, organizationId: orgId, now });
    }

    // Create admin team member
    const teamMemberId = await ctx.db.insert("teamMembers", {
      organizationId: orgId,
      userId,
      name: user.name || user.email || "Admin",
      email: user.email,
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(orgId, { createdByMemberId: teamMemberId });

    // E-mail de boas-vindas para o admin que acabou de se cadastrar.
    await ctx.scheduler.runAfter(0, internal.authEmails.sendWelcomeEmail, {
      organizationId: orgId,
      teamMemberId,
    });

    // Create default board and stages
    const boardId = await ctx.db.insert("boards", {
      organizationId: orgId,
      name: "Funil de Vendas",
      description: "Funil padrão",
      color: "#3B82F6",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });

    const stages = [
      { name: "Novo lead", color: "#EF4444", order: 0 },
      { name: "Qualificado", color: "#F59E0B", order: 1 },
      { name: "Proposta", color: "#8B5CF6", order: 2 },
      { name: "Negociação", color: "#06B6D4", order: 3 },
      { name: "Ganho", color: "#10B981", order: 4, isClosedWon: true },
      { name: "Perdido", color: "#6B7280", order: 5, isClosedLost: true },
    ];

    for (const stage of stages) {
      await ctx.db.insert("stages", {
        organizationId: orgId,
        boardId,
        name: stage.name,
        color: stage.color,
        order: stage.order,
        isClosedWon: stage.isClosedWon || false,
        isClosedLost: stage.isClosedLost || false,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Create default lead sources
    const sources = [
      { name: "Website", type: "website" as const },
      { name: "Redes Sociais", type: "social" as const },
      { name: "Campanha de E-mail", type: "email" as const },
      { name: "Telefone", type: "phone" as const },
      { name: "Indicação", type: "referral" as const },
      { name: "API", type: "api" as const },
    ];

    for (const source of sources) {
      await ctx.db.insert("leadSources", {
        organizationId: orgId,
        name: source.name,
        type: source.type,
        isActive: true,
        createdAt: now,
      });
    }

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: orgId,
      entityType: "organization",
      entityId: orgId,
      action: "create",
      actorId: teamMemberId,
      actorType: "human",
      metadata: { name: args.name, slug: slug },
      description: buildAuditDescription({ action: "create", entityType: "organization", metadata: { name: args.name, slug: slug } }),
      severity: "medium",
      createdAt: now,
    });

    // Lead do HNBCRM na org interna (só ids; sem env, a interna não faz nada).
    await ctx.scheduler.runAfter(0, internal.hnbcrmLeads.internalCaptureSignupLead, { organizationId: orgId });

    return orgId;
  },
});

// Get organization by slug
export const getOrganizationBySlug = query({
  args: { slug: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const org = await ctx.db
      .query("organizations")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();

    if (!org) return null;
    // Só membros resolvem o slug — senão qualquer usuário logado enumeraria
    // as orgs (id + nome) do deployment.
    if (!(await getActiveMembership(ctx, org._id, userId))) return null;
    return { _id: org._id, name: org.name, slug: org.slug };
  },
});

// Update organization (admin only)
export const updateOrganization = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.optional(v.string()),
    settings: v.optional(v.object({
      timezone: v.string(),
      currency: v.string(),
      // DDI padrão dos telefones (só dígitos, 1–3). Ver schema.
      defaultCountryCode: v.optional(v.string()),
      aiConfig: v.optional(aiConfigValidator),
    })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organization not found");
    if (args.settings?.defaultCountryCode !== undefined && !/^\d{1,3}$/.test(args.settings.defaultCountryCode)) {
      throw new Error("Código de país inválido — use só os dígitos do DDI (ex.: 55, 1, 61)");
    }

    const userMember = await requireAuth(ctx, args.organizationId);
    if (userMember.role !== "admin") throw new Error("Not authorized");
    // Fuso inválido gravado derruba toda leitura da agenda (conversões de `schedTime` lançam): recusa na escrita.
    const tzWrite = args.settings !== undefined ? resolveTimezoneWrite(org.settings?.timezone, args.settings.timezone) : undefined;

    const now = Date.now();
    const changes: Record<string, any> = {};
    const before: Record<string, any> = {};

    // Agenda v2: trocar o fuso com agendamento futuro mudaria o dia/hora marcado (docs/architecture/agenda.md).
    if (tzWrite?.needsCheck) {
      await assertTimezoneChangeAllowed(ctx, args.organizationId, now);
    }

    if (args.name !== undefined && args.name !== org.name) {
      changes.name = args.name;
      before.name = org.name;
    }
    if (args.settings !== undefined) {
      // MERGE, nunca substituir: o validador acima só conhece timezone/
      // currency/aiConfig, e o patch do objeto inteiro apagava
      // optOutKeywords, campaignDefaults e o que mais vive em settings.
      changes.settings = { ...(org.settings ?? {}), ...args.settings, timezone: tzWrite!.tz };
      if (args.settings.aiConfig === undefined && org.settings?.aiConfig !== undefined) {
        changes.settings.aiConfig = org.settings.aiConfig;
      }
      before.settings = org.settings;
    }

    if (Object.keys(changes).length === 0) return null;

    await ctx.db.patch(args.organizationId, {
      ...changes,
      updatedAt: now,
    });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: userMember._id,
      actorType: "human",
      changes: { before, after: changes },
      description: buildAuditDescription({ action: "update", entityType: "organization", changes: { before, after: changes } }),
      severity: "medium",
      createdAt: now,
    });

    return null;
  },
});

// C1 — padrões de aviso da org (preset de quem não escolheu + ocultar prévia na tela de
// bloqueio). Exige `settings:manage`; merge em `settings`, nunca substitui o resto.
export const setNotificationDefaults = mutation({
  args: {
    organizationId: v.id("organizations"),
    preset: notifPresetValidator,
    hidePreviewOnLockScreen: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const before = org.settings.notificationDefaults ?? null;
    const after = {
      preset: args.preset,
      hidePreviewOnLockScreen: args.hidePreviewOnLockScreen ?? before?.hidePreviewOnLockScreen ?? false,
    };
    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: { ...org.settings, notificationDefaults: after },
      updatedAt: now,
    });
    const changes = { before: { notificationDefaults: before }, after: { notificationDefaults: after } };
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: actor._id,
      actorType: "human",
      changes,
      description: buildAuditDescription({ action: "update", entityType: "organization", changes }),
      severity: "medium",
      createdAt: now,
    });
    return null;
  },
});

// Vocabulário da conta (`lib/orgLabels.ts`). Só as chaves enviadas mudam; singular e plural
// vazios removem o rótulo (volta ao padrão do ramo).
export const setOrgLabels = mutation({
  args: {
    organizationId: v.id("organizations"),
    labels: orgLabelsValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // As palavras só aparecem nas telas novas: com `REPORTS_V2` desligada, nada é lido nem gravado.
    if (!reportsV2Enabled(args.organizationId)) throw new ConvexError("Recurso ainda não disponível para esta conta");
    const actor = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");

    const before: OrgLabels = org.settings.labels ?? {};
    const after: OrgLabels = { ...before };
    for (const key of LABEL_KEYS) {
      const input = args.labels[key];
      if (input === undefined) continue;
      const one = cleanLabelText(input.one);
      const many = cleanLabelText(input.many);
      if (!one && !many) {
        delete after[key];
        continue;
      }
      if (!one || !many) throw new ConvexError("Preencha a palavra no singular e no plural");
      if (one.length > LABEL_MAX_LENGTH || many.length > LABEL_MAX_LENGTH) {
        throw new ConvexError(`Cada palavra pode ter até ${LABEL_MAX_LENGTH} caracteres`);
      }
      after[key] = { one, many, gender: input.gender };
    }

    const unchanged = LABEL_KEYS.every(
      (key) =>
        before[key]?.one === after[key]?.one &&
        before[key]?.many === after[key]?.many &&
        before[key]?.gender === after[key]?.gender
    );
    if (unchanged) return null;

    const { labels: _labels, ...settings } = org.settings;
    void _labels;
    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: Object.keys(after).length > 0 ? { ...settings, labels: after } : settings,
      updatedAt: now,
    });
    const changes = { before: { labels: before }, after: { labels: after } };
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: actor._id,
      actorType: "human",
      changes,
      description: buildAuditDescription({ action: "update", entityType: "organization", changes }),
      severity: "medium",
      createdAt: now,
    });
    return null;
  },
});

// Internal: Get organization by ID (used by router instead of getOrganizationBySlug)
export const internalGetOrganization = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db.get(args.organizationId);
  },
});

// Internal: Get organization by slug (used by HTTP API router)
export const internalGetOrganizationBySlug = internalQuery({
  args: { slug: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db
      .query("organizations")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();
  },
});

// Deep-link de entidade (`?task=`, `?conversation=`, `?lead=`, `?handoff=`):
// diz a org do item SÓ se o usuário tem vínculo ativo nela, para o front
// trocar de org antes de abrir. Para quem não é membro (ou id inválido,
// inexistente, deslogado) devolve null — não revela a org de ninguém.
export const resolveEntityOrg = query({
  args: {
    kind: v.union(v.literal("task"), v.literal("conversation"), v.literal("lead"), v.literal("handoff")),
    id: v.string(),
  },
  returns: v.union(v.null(), v.object({ organizationId: v.id("organizations") })),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    const table =
      args.kind === "task" ? "tasks"
      : args.kind === "conversation" ? "conversations"
      : args.kind === "lead" ? "leads"
      : "handoffs";
    const docId = ctx.db.normalizeId(table, args.id);
    if (!docId) return null;
    const doc = await ctx.db.get(docId);
    if (!doc) return null;

    if (!(await getActiveMembership(ctx, doc.organizationId, userId))) return null;
    return { organizationId: doc.organizationId };
  },
});
