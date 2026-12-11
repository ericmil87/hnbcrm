// "Uso por funcionalidade" (painel /admin): driver (action), escritas e agregado da frota. Só
// `platformOrgFeatureUsage` e `platformFeatureUsageFleet` são escritas aqui; a leitura das tabelas de
// tenant mora em `platformFeatureUsageRead.ts` (sem escrita), por `internal.platformFeatureUsageRead.*`.
//
// Arquitetura (resiliência): um `internalAction` pagina as orgs e, por org, chama uma
// `internalQuery` (leitura sem OCC; uma org que lança é pulada e contada em `failedOrgs`), grava o
// lote por uma `internalMutation` pequena e se reagenda. O agregado da frota só sai no fim da
// rodada, com `failedOrgs`; catálogo trocado no meio (deploy) aborta a rodada sem gravar a frota.
// Custo, definições e decisões: docs/architecture/platform-admin.md.
import { v } from "convex/values";
import { internalAction, internalMutation, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { cronsDisabled } from "./lib/cronGuard";
import { monthKeyUtc } from "./lib/aiSpend";
import { FEATURE_KEYS, FEATURES } from "./lib/platformFeatureCatalog";
import { addToFleetAcc, emptyFleetAcc, type FeatureResult, type FleetAccEntry } from "./lib/platformFeatureUsage";
import { featureUsageEntryValidator } from "./schemaPlatform";

/** Orgs por execução do action (cada uma é uma query própria). */
export const FEATURE_USAGE_BATCH = 15;

const fleetAccValidator = v.array(v.object({ orgs: v.number(), volume: v.number() }));
const resultsValidator = v.array(featureUsageEntryValidator);

/** Assinatura do catálogo (chaves em ordem): viaja com o acumulador; divergência = rodada abortada. */
export const catalogSignature = (): string => FEATURE_KEYS.join(",");

/** Grava o lote (um doc por org; só toca `platformOrgFeatureUsage`). */
export const internalStoreOrgResults = internalMutation({
  args: {
    now: v.number(),
    entries: v.array(v.object({ organizationId: v.id("organizations"), demo: v.boolean(), features: resultsValidator })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const month = monthKeyUtc(args.now);
    for (const e of args.entries) {
      const existing = await ctx.db.query("platformOrgFeatureUsage").withIndex("by_organization", (q) => q.eq("organizationId", e.organizationId)).first();
      const doc = { organizationId: e.organizationId, computedAt: args.now, month, demo: e.demo, features: e.features };
      if (existing) await ctx.db.patch(existing._id, doc);
      else await ctx.db.insert("platformOrgFeatureUsage", doc);
    }
    return null;
  },
});

/** Grava (ou troca) o agregado da frota no fim de uma rodada completa. */
export const internalWriteFleet = internalMutation({
  args: { now: v.number(), totalOrgs: v.number(), failedOrgs: v.number(), acc: fleetAccValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const features = FEATURES.map((s, i) => ({
      key: s.key,
      orgs: args.acc[i]?.orgs ?? 0,
      ...(s.fleetVolume ? { volume: args.acc[i]?.volume ?? 0 } : {}),
    }));
    const existing = await ctx.db.query("platformFeatureUsageFleet").withIndex("by_key", (q) => q.eq("key", "fleet")).first();
    const doc = { key: "fleet" as const, computedAt: args.now, totalOrgs: args.totalOrgs, failedOrgs: args.failedOrgs, features };
    if (existing) await ctx.db.replace(existing._id, doc);
    else await ctx.db.insert("platformFeatureUsageFleet", doc);
    return null;
  },
});

export interface FeatureBatchResult {
  processed: number;
  /** Orgs não demo somadas na frota neste lote. */
  counted: number;
  /** Orgs que lançaram (puladas; o doc antigo continua). */
  failed: number;
  done: boolean;
  continueCursor: string | null;
  acc: FleetAccEntry[];
  /** Orgs em uso por chave, só deste lote (saída da op em dry run). */
  pageUse: Array<{ key: string; orgs: number }>;
}

/**
 * Um lote (action): pagina, calcula cada org com try/catch, grava (salvo `dryRun`) e soma na frota
 * as não demo. Fonte única do cron e da op.
 */
export async function runFeatureUsageBatch(
  ctx: ActionCtx,
  args: { cursor: string | null; acc: FleetAccEntry[]; dryRun: boolean; now: number; pageSize?: number },
): Promise<FeatureBatchResult> {
  const page: { ids: Id<"organizations">[]; isDone: boolean; continueCursor: string | null } = await ctx.runQuery(
    internal.platformFeatureUsageRead.internalOrgPage,
    { cursor: args.cursor, numItems: args.pageSize ?? FEATURE_USAGE_BATCH },
  );
  const ok: Array<{ organizationId: Id<"organizations">; demo: boolean; features: FeatureResult[] }> = [];
  let failed = 0;
  for (const organizationId of page.ids) {
    try {
      const r: { demo: boolean; features: FeatureResult[] } | null = await ctx.runQuery(internal.platformFeatureUsageRead.internalComputeOrg, {
        organizationId,
        now: args.now,
      });
      if (r) ok.push({ organizationId, ...r });
    } catch (e) {
      failed++;
      console.error(`[featureUsage] org ${organizationId} falhou: ${e instanceof Error ? e.message.slice(0, 200) : "erro"}`);
    }
  }
  if (!args.dryRun && ok.length > 0) {
    try {
      await ctx.runMutation(internal.platformFeatureUsage.internalStoreOrgResults, { now: args.now, entries: ok });
    } catch (e) {
      // Lote não gravado: conta como falha e fica fora da frota (o doc antigo continua).
      failed += ok.length;
      ok.length = 0;
      console.error(`[featureUsage] gravação do lote falhou: ${e instanceof Error ? e.message.slice(0, 200) : "erro"}`);
    }
  }
  let acc = args.acc;
  let pageAcc = emptyFleetAcc();
  let counted_ = 0;
  for (const e of ok) {
    if (e.demo) continue;
    acc = addToFleetAcc(acc, e.features);
    pageAcc = addToFleetAcc(pageAcc, e.features);
    counted_++;
  }
  return {
    processed: page.ids.length,
    counted: counted_,
    failed,
    done: page.isDone,
    continueCursor: page.continueCursor,
    acc,
    pageUse: FEATURES.map((s, i) => ({ key: s.key, orgs: pageAcc[i].orgs })),
  };
}

/**
 * Cron diário + continuação da op: um lote por execução, reagendando com o cursor; no fim grava o
 * agregado (com `failedOrgs`). `sig` = catálogo da 1ª página; mudou no meio (deploy) ou o
 * acumulador não alinha = aborta SEM gravar a frota. Manual:
 * `npx convex run platformFeatureUsage:internalRefreshFeatureUsage '{}'`.
 */
export const internalRefreshFeatureUsage = internalAction({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    acc: v.optional(fleetAccValidator),
    totalOrgs: v.optional(v.number()),
    failedOrgs: v.optional(v.number()),
    sig: v.optional(v.string()),
    fromCron: v.optional(v.boolean()),
  },
  returns: v.object({ processed: v.number(), done: v.boolean(), totalOrgs: v.number(), failedOrgs: v.number(), aborted: v.boolean() }),
  handler: async (ctx, args) => {
    if (args.fromCron && cronsDisabled()) return { processed: 0, done: true, totalOrgs: 0, failedOrgs: 0, aborted: false };
    const sig = catalogSignature();
    const acc = args.acc ?? emptyFleetAcc();
    if ((args.sig !== undefined && args.sig !== sig) || acc.length !== FEATURES.length) {
      console.error("[featureUsage] catálogo mudou durante a rodada: abortada sem gravar a frota (o próximo cron refaz)");
      return { processed: 0, done: false, totalOrgs: args.totalOrgs ?? 0, failedOrgs: args.failedOrgs ?? 0, aborted: true };
    }
    const now = Date.now();
    const r = await runFeatureUsageBatch(ctx, { cursor: args.cursor ?? null, acc, dryRun: false, now });
    const totalOrgs = (args.totalOrgs ?? 0) + r.counted;
    const failedOrgs = (args.failedOrgs ?? 0) + r.failed;
    if (!r.done) {
      await ctx.scheduler.runAfter(0, internal.platformFeatureUsage.internalRefreshFeatureUsage, { cursor: r.continueCursor, acc: r.acc, totalOrgs, failedOrgs, sig });
    } else {
      await ctx.runMutation(internal.platformFeatureUsage.internalWriteFleet, { now, totalOrgs, failedOrgs, acc: r.acc });
    }
    return { processed: r.processed, done: r.done, totalOrgs, failedOrgs, aborted: false };
  },
});
