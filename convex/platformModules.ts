// Liberação de módulos pelo painel /admin: modo global por módulo e exceção por organização. Só existe `catalog`.
// Nenhuma função daqui liga ou desliga módulo. Regra e escrita: `lib/catalogRelease.ts`.
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { logPlatformAdminAction, requirePlatformAdmin } from "./lib/platformAdmin";
import {
  catalogReleaseStateOf,
  readCatalogReleaseMode,
  setCatalogReleaseMode,
  setCatalogReleaseState,
} from "./lib/catalogRelease";
import { modulesOf } from "./lib/orgModules";
import { moduleReleaseModeValidator, moduleReleaseStateValidator, releasableModuleValidator } from "./schemaPlatform";

/** Teto de organizações lidas para as contagens. */
const COUNT_CAP = 1000;

// Mesmos nomes da tela (`src/lib/adminModules.ts`): aparecem no histórico da empresa no /admin.
const MODE_TEXT = { closed: "Fechado", selected: "Empresas escolhidas", all: "Todas as empresas" } as const;
const STATE_TEXT = { released: "Liberada", blocked: "Bloqueada", default: "Segue o modo geral" } as const;

export const getModuleReleases = query({
  args: {},
  returns: v.object({
    modules: v.array(
      v.object({
        module: releasableModuleValidator,
        mode: moduleReleaseModeValidator,
        updatedAt: v.union(v.number(), v.null()),
        counts: v.object({
          organizations: v.number(),
          enabled: v.number(),
          released: v.number(),
          blocked: v.number(),
        }),
        /** Há mais organizações do que o teto lido: as contagens são parciais. */
        countsTruncated: v.boolean(),
      }),
    ),
  }),
  handler: async (ctx) => {
    await requirePlatformAdmin(ctx);
    const { mode, updatedAt } = await readCatalogReleaseMode(ctx);
    const rows = await ctx.db.query("organizations").take(COUNT_CAP + 1);
    const orgs = rows.slice(0, COUNT_CAP);
    const inState = (state: "released" | "blocked") => orgs.filter((o) => catalogReleaseStateOf(o) === state).length;
    return {
      modules: [
        {
          module: "catalog" as const,
          mode,
          updatedAt,
          counts: {
            organizations: orgs.length,
            enabled: orgs.filter((o) => modulesOf(o).catalog).length,
            released: inState("released"),
            blocked: inState("blocked"),
          },
          countsTruncated: rows.length > COUNT_CAP,
        },
      ],
    };
  },
});

export const setModuleReleaseMode = mutation({
  args: { module: releasableModuleValidator, mode: moduleReleaseModeValidator },
  returns: v.object({ before: moduleReleaseModeValidator, after: moduleReleaseModeValidator, changed: v.boolean() }),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const result = await setCatalogReleaseMode(ctx, args.mode);
    if (result.changed) {
      await logPlatformAdminAction(ctx, {
        actorUserId: admin._id,
        action: "module.release_mode",
        targetType: "platformModule",
        targetId: args.module,
        summary: `Catálogo, quem pode ligar: ${MODE_TEXT[result.before]} -> ${MODE_TEXT[result.after]}`,
      });
    }
    return result;
  },
});

export const setOrgModuleRelease = mutation({
  args: {
    organizationId: v.id("organizations"),
    module: releasableModuleValidator,
    state: moduleReleaseStateValidator,
  },
  returns: v.object({
    before: moduleReleaseStateValidator,
    after: moduleReleaseStateValidator,
    changed: v.boolean(),
    moduleEnabled: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const result = await setCatalogReleaseState(ctx, org, args.state);
    if (result.changed) {
      await logPlatformAdminAction(ctx, {
        actorUserId: admin._id,
        action: "module.org_release",
        targetType: "organization",
        targetId: org._id,
        summary: `Catálogo na organização: ${STATE_TEXT[result.before]} -> ${STATE_TEXT[result.after]}`,
      });
    }
    return result;
  },
});
