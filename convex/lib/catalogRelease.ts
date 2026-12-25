// Liberação do catálogo pela plataforma: a regra única (`canEnableCatalog`), o modo global e o estado por organização.
// O modo só é lido ao LIGAR o módulo, na tela de Configurações, com o módulo ligado ou desligado, no /admin e em ops. Nada que roda com
// o módulo já decidido (atendente, busca, telas do catálogo) lê `platformModuleReleases`: olha só a organização.
import type { Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { moduleReleaseModeValidator, moduleReleaseStateValidator } from "../schemaPlatform";
import { setCatalogReleased } from "./catalogSettingsStore";
import { modulesOf } from "./orgModules";

export type ModuleReleaseMode = Infer<typeof moduleReleaseModeValidator>;
export type ModuleReleaseState = Infer<typeof moduleReleaseStateValidator>;

/** Sem documento gravado: só organização liberada uma a uma liga. */
export const DEFAULT_RELEASE_MODE: ModuleReleaseMode = "selected";

type OrgLike = Pick<Doc<"organizations">, "settings">;

/** O bloqueio vence a liberação. */
export function catalogReleaseStateOf(org: OrgLike): ModuleReleaseState {
  const catalog = org.settings.catalog;
  if (catalog?.blocked === true) return "blocked";
  return catalog?.released === true ? "released" : "default";
}

/** Regra ÚNICA de "esta organização pode LIGAR o catálogo?". Nunca desliga ninguém: só vale na transição para ligado. */
export function canEnableCatalog(state: ModuleReleaseState, mode: ModuleReleaseMode): boolean {
  return state !== "blocked" && mode !== "closed" && (state === "released" || mode === "all");
}

// `.first()` e não `.unique()`: uma segunda linha (inserção ou importação à mão) não pode derrubar quem liga o módulo.
function catalogModeDoc(ctx: QueryCtx | MutationCtx) {
  return ctx.db
    .query("platformModuleReleases")
    .withIndex("by_module", (q) => q.eq("module", "catalog"))
    .first();
}

export async function readCatalogReleaseMode(
  ctx: QueryCtx | MutationCtx,
): Promise<{ mode: ModuleReleaseMode; updatedAt: number | null }> {
  const doc = await catalogModeDoc(ctx);
  return { mode: doc?.mode ?? DEFAULT_RELEASE_MODE, updatedAt: doc?.updatedAt ?? null };
}

export async function catalogReleaseOf(ctx: QueryCtx | MutationCtx, org: OrgLike) {
  const { mode } = await readCatalogReleaseMode(ctx);
  const state = catalogReleaseStateOf(org);
  return { state, mode, moduleEnabled: modulesOf(org).catalog, canEnable: canEnableCatalog(state, mode) };
}

/** Grava o modo global. Quem chama autoriza e audita. */
export async function setCatalogReleaseMode(ctx: MutationCtx, mode: ModuleReleaseMode) {
  const doc = await catalogModeDoc(ctx);
  const before = doc?.mode ?? DEFAULT_RELEASE_MODE;
  if (before === mode) return { before, after: mode, changed: false };
  const updatedAt = Date.now();
  if (doc) await ctx.db.patch(doc._id, { mode, updatedAt });
  else await ctx.db.insert("platformModuleReleases", { module: "catalog", mode, updatedAt });
  return { before, after: mode, changed: true };
}

const STATE_DESCRIPTION: Record<ModuleReleaseState, string> = {
  released: "A plataforma liberou o catálogo para a organização",
  blocked: "A plataforma bloqueou o catálogo para a organização",
  default: "A plataforma retirou a liberação do catálogo",
};

/**
 * Muda o estado da organização e registra na auditoria DELA; estado igual não grava nada. Não liga nem desliga o módulo
 * nem a Loja. `viaGlobalMode`: liberação aplicada ao ligar o módulo com o modo "todas".
 */
export async function setCatalogReleaseState(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  after: ModuleReleaseState,
  opts: { viaGlobalMode?: boolean } = {},
) {
  const before = catalogReleaseStateOf(org);
  const moduleEnabled = modulesOf(org).catalog;
  if (before === after) return { before, after, changed: false, moduleEnabled };
  await setCatalogReleased(ctx, org, after === "released", after === "blocked");
  await ctx.db.insert("auditLogs", {
    organizationId: org._id,
    entityType: "organization",
    entityId: org._id,
    action: "update",
    actorType: "system",
    changes: {
      before: { catalogReleased: before === "released", catalogBlocked: before === "blocked" },
      after: { catalogReleased: after === "released", catalogBlocked: after === "blocked" },
    },
    metadata: { catalogRelease: true, ...(opts.viaGlobalMode ? { viaGlobalMode: true } : {}) },
    description: opts.viaGlobalMode
      ? "Liberação do catálogo aplicada pelo modo global da plataforma"
      : before === "blocked" && after === "default"
        ? "A plataforma retirou o bloqueio do catálogo"
        : STATE_DESCRIPTION[after],
    severity: "high",
    createdAt: Date.now(),
  });
  return { before, after, changed: true, moduleEnabled };
}

/**
 * Gate da transição desligado → ligado. `null` = não pode ligar. No modo "todas", grava a liberação na organização, para
 * as leituras seguintes olharem só para ela; por isso devolve o documento ATUAL, que quem chama deve usar dali em diante.
 */
export async function prepareCatalogActivation(
  ctx: MutationCtx,
  org: Doc<"organizations">,
): Promise<Doc<"organizations"> | null> {
  const { state, canEnable } = await catalogReleaseOf(ctx, org);
  if (!canEnable) return null;
  if (state === "released") return org;
  await setCatalogReleaseState(ctx, org, "released", { viaGlobalMode: true });
  return await ctx.db.get(org._id);
}
