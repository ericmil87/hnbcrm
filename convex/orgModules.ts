/**
 * Módulos opcionais por org (Central + Instagram/Messenger + Telegram da equipe). Leitura para o hook do front
 * (`useOrgModules`) e liga/desliga em Configurações.
 *
 * `demoMode` é só LIDO aqui: quem liga é o simulador interno (`demoSim`), nunca
 * a UI — uma org real com demoMode ligado deixaria de enviar WhatsApp.
 */
import { v, ConvexError } from "convex/values";
import { query, mutation, internalQuery, internalMutation } from "./_generated/server";
import { isMembershipRevoked, requireAuth, requirePermission } from "./lib/auth";
import { assertAgentCan } from "./lib/agentSecurity";
import { catalogReleaseOf } from "./lib/catalogRelease";
import { getModules, isDemoOrg, modulesOf } from "./lib/orgModules";
import { setOrgModulesCore } from "./lib/orgModulesOps";

export const modulesReturn = v.object({
  units: v.boolean(),
  departments: v.boolean(),
  attribution: v.boolean(),
  central: v.boolean(),
  metaMessaging: v.boolean(),
  telegram: v.boolean(),
  translation: v.boolean(),
  scheduling: v.boolean(),
  memberScope: v.boolean(),
  catalog: v.boolean(),
  privateContacts: v.boolean(),
  demoMode: v.boolean(),
});

export const getOrgModules = query({
  args: { organizationId: v.id("organizations") },
  returns: modulesReturn,
  handler: async (ctx, args) => {
    await requireAuth(ctx, args.organizationId);
    return await getModules(ctx, args.organizationId);
  },
});

/**
 * Módulos que dependem de liberação da plataforma: a tela só oferece ligar o que está liberado (o gate de verdade é o
 * `setOrgModulesCore`).
 */
export const getModuleReleases = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ catalog: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    return { catalog: org !== null && (await catalogReleaseOf(ctx, org)).canEnable };
  },
});

export const setOrgModules = mutation({
  args: {
    organizationId: v.id("organizations"),
    // Parcial: só as chaves informadas mudam.
    // `memberScope` (Carteira por responsável): gate de plano, conta com e-mail e auditoria `high`
    // ficam no core; aqui só a mesma exigência de ator humano do `internalSetMemberScope`.
    modules: v.object({
      units: v.optional(v.boolean()),
      departments: v.optional(v.boolean()),
      attribution: v.optional(v.boolean()),
      central: v.optional(v.boolean()),
      metaMessaging: v.optional(v.boolean()),
      telegram: v.optional(v.boolean()),
      translation: v.optional(v.boolean()),
      scheduling: v.optional(v.boolean()),
      memberScope: v.optional(v.boolean()),
      catalog: v.optional(v.boolean()),
      privateContacts: v.optional(v.boolean()),
    }),
  },
  returns: modulesReturn,
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    if ((args.modules.memberScope !== undefined || args.modules.privateContacts !== undefined) && (isMembershipRevoked(member) || member.type !== "human")) {
      throw new ConvexError("Membro não encontrado nesta organização");
    }
    return await setOrgModulesCore(ctx, { org, member, modules: args.modules });
  },
});

/**
 * Liga/desliga a Carteira por responsável (`memberScope`) por ops (a tela usa `setOrgModules`).
 * `actorMemberId` = membro humano ativo da org com `settings:manage` (assina a auditoria);
 * ligar passa pelo gate de plano (igual a Setores) e exige conta com e-mail do ator, no core.
 * `dryRun` (padrão true) só devolve o antes/depois, sem escrever.
 */
export const internalSetMemberScope = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    enabled: v.boolean(),
    actorMemberId: v.id("teamMembers"),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    before: v.boolean(),
    after: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const member = await assertAgentCan(ctx, args.actorMemberId, "settings", "manage");
    if (member.organizationId !== org._id || isMembershipRevoked(member) || member.type !== "human") {
      throw new ConvexError("Membro não encontrado nesta organização");
    }
    const before = modulesOf(org).memberScope;
    if (dryRun || before === args.enabled) {
      return { dryRun, applied: false, before, after: dryRun ? args.enabled : before };
    }
    const after = await setOrgModulesCore(ctx, { org, member, modules: { memberScope: args.enabled } });
    return { dryRun, applied: true, before, after: after.memberScope };
  },
});

/** Para actions (dispatch, probes de canal): a org é de demonstração? */
export const internalIsDemoOrg = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    return await isDemoOrg(ctx, args.organizationId);
  },
});
