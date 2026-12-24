/**
 * Ops do catálogo (só `internal`, `dryRun` padrão true, por cursor).
 *
 * `internalBackfillCatalogSearchText`: recalcula `catalogItems.searchText` com
 * `catalogSearchText` (os VALORES dos atributos passaram a contar na busca). Só
 * regrava o que muda; idempotente. Uso:
 *   npx convex run opsCatalog:internalBackfillCatalogSearchText '{"countAll":true}'   # prévia
 *   npx convex run opsCatalog:internalBackfillCatalogSearchText '{"dryRun":false}'
 *
 * `internalBackfillCatalogScope`: grava `visibility` e `scopeKey` nos itens anteriores aos campos (sem eles o item não
 * aparece nas listas por escopo). Não sobe `updatedAt`: ninguém editou o item. Idempotente. Uma página por chamada na
 * prévia; com `dryRun:false` (ou `countAll:true`) segue sozinha até o fim. Uso:
 *   npx convex run opsCatalog:internalBackfillCatalogScope '{"countAll":true}'   # prévia
 *   npx convex run opsCatalog:internalBackfillCatalogScope '{"dryRun":false}'
 *
 * `internalBackfillCatalogWords`: conta no vocabulário da busca, no total da organização e nas opções de filtro
 * (`catalogFacets`) os itens anteriores a eles (`countedAs` ausente). Até rodar, a busca dessas organizações não corrige
 * erro de digitação, o teto de itens não enxerga os antigos e o filtro não oferece as categorias deles. Não sobe `updatedAt`; idempotente, e o item gravado no meio do caminho não conta duas vezes. Uso:
 *   npx convex run opsCatalog:internalBackfillCatalogWords '{"countAll":true}'   # prévia
 *   npx convex run opsCatalog:internalBackfillCatalogWords '{"dryRun":false}'
 *
 * `internalRecodeManagementAutoCodes`: item de gestão gravado com o código automático puro (`auto:<nome>`) ou com sufixo
 * numérico (`~2`) ganha o sufixo aleatório de hoje. Enquanto existir um deles, o item da equipe cadastrado com o mesmo nome
 * recebe sufixo, e isso diz que o nome já existe; depois desta operação a colisão com item invisível não existe mais, porque
 * `openItemWrites` não deixa nascer outro. Não sobe `updatedAt`, não emite webhook e não mostra códigos. Uso:
 *   npx convex run opsCatalog:internalRecodeManagementAutoCodes '{"countAll":true}'   # prévia
 *   npx convex run opsCatalog:internalRecodeManagementAutoCodes '{"dryRun":false}'
 */
import { ConvexError, v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { autoCodeBase, catalogSearchText, isGuessableAutoCode } from "./lib/catalog";
import { freeAutoCode } from "./lib/catalogAccess";
import { openItemWrites } from "./lib/catalogItemStore";
import { scopeFields, visibilityOf } from "./lib/catalogScope";
import {
  catalogReleaseStateOf,
  readCatalogReleaseMode,
  setCatalogReleaseMode,
  setCatalogReleaseState,
} from "./lib/catalogRelease";
import { modulesOf } from "./lib/orgModules";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { moduleReleaseModeValidator, moduleReleaseStateValidator } from "./schemaPlatform";

const totalsValidator = v.object({ scanned: v.number(), wouldWrite: v.number(), pages: v.number() });

const clampPageSize = (n: number | undefined, standard = 200) => Math.min(Math.max(Math.floor(n ?? standard), 1), 500);

/** Uma página de ops mistura organizações; o vocabulário é por organização. */
function itemWritesByOrg(ctx: MutationCtx) {
  const writers = new Map<Id<"organizations">, ReturnType<typeof openItemWrites>>();
  return {
    of(organizationId: Id<"organizations">) {
      const items = writers.get(organizationId) ?? openItemWrites(ctx, organizationId);
      writers.set(organizationId, items);
      return items;
    },
    async flush() {
      for (const items of writers.values()) await items.flush();
    },
  };
}

export const internalBackfillCatalogSearchText = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    organizationId: v.optional(v.id("organizations")),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    wouldWrite: v.number(),
    written: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = clampPageSize(args.pageSize);
    const paginationOpts = { cursor: args.cursor ?? null, numItems: pageSize };
    const page = args.organizationId
      ? await ctx.db
          .query("catalogItems")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId!))
          .paginate(paginationOpts)
      : await ctx.db.query("catalogItems").paginate(paginationOpts);

    const writes = itemWritesByOrg(ctx);
    let wouldWrite = 0;
    let written = 0;
    for (const product of page.page) {
      const next = catalogSearchText(product);
      if (next === product.searchText) continue;
      wouldWrite++;
      if (!dryRun) {
        await writes.of(product.organizationId).patch(product, { searchText: next });
        written++;
      }
    }
    await writes.flush();

    const prev = args.totals ?? { scanned: 0, wouldWrite: 0, pages: 0 };
    const totals = {
      scanned: prev.scanned + page.page.length,
      wouldWrite: prev.wouldWrite + wouldWrite,
      pages: prev.pages + 1,
    };
    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsCatalog.internalBackfillCatalogSearchText, {
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        ...(args.organizationId ? { organizationId: args.organizationId } : {}),
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll)) {
      console.log(JSON.stringify({ op: "backfillCatalogSearchText", dryRun, ...totals }));
    }
    return {
      dryRun,
      scanned: page.page.length,
      wouldWrite,
      written,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});

export const internalBackfillCatalogScope = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    organizationId: v.optional(v.id("organizations")),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    wouldWrite: v.number(),
    written: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = clampPageSize(args.pageSize, 150);
    const paginationOpts = { cursor: args.cursor ?? null, numItems: pageSize };
    const page = args.organizationId
      ? await ctx.db
          .query("catalogItems")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId!))
          .paginate(paginationOpts)
      : await ctx.db.query("catalogItems").paginate(paginationOpts);

    let wouldWrite = 0;
    let written = 0;
    for (const item of page.page) {
      const next = scopeFields(item);
      if (next.scopeKey === item.scopeKey && next.visibility === item.visibility) continue;
      wouldWrite++;
      if (!dryRun) {
        await ctx.db.patch(item._id, next);
        written++;
      }
    }

    const prev = args.totals ?? { scanned: 0, wouldWrite: 0, pages: 0 };
    const totals = {
      scanned: prev.scanned + page.page.length,
      wouldWrite: prev.wouldWrite + wouldWrite,
      pages: prev.pages + 1,
    };
    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsCatalog.internalBackfillCatalogScope, {
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        ...(args.organizationId ? { organizationId: args.organizationId } : {}),
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll)) {
      console.log(JSON.stringify({ op: "backfillCatalogScope", dryRun, ...totals }));
    }
    return {
      dryRun,
      scanned: page.page.length,
      wouldWrite,
      written,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});

export const internalBackfillCatalogWords = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    organizationId: v.optional(v.id("organizations")),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    wouldWrite: v.number(),
    written: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = clampPageSize(args.pageSize, 150);
    const paginationOpts = { cursor: args.cursor ?? null, numItems: pageSize };
    const page = args.organizationId
      ? await ctx.db
          .query("catalogItems")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId!))
          .paginate(paginationOpts)
      : await ctx.db.query("catalogItems").paginate(paginationOpts);

    const writes = itemWritesByOrg(ctx);
    let wouldWrite = 0;
    let written = 0;
    for (const item of page.page) {
      if (item.countedAs) continue;
      wouldWrite++;
      if (!dryRun) {
        await writes.of(item.organizationId).patch(item, {});
        written++;
      }
    }
    await writes.flush();

    const prev = args.totals ?? { scanned: 0, wouldWrite: 0, pages: 0 };
    const totals = {
      scanned: prev.scanned + page.page.length,
      wouldWrite: prev.wouldWrite + wouldWrite,
      pages: prev.pages + 1,
    };
    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsCatalog.internalBackfillCatalogWords, {
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        ...(args.organizationId ? { organizationId: args.organizationId } : {}),
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll)) {
      console.log(JSON.stringify({ op: "backfillCatalogWords", dryRun, ...totals }));
    }
    return {
      dryRun,
      scanned: page.page.length,
      wouldWrite,
      written,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});

export const internalRecodeManagementAutoCodes = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    organizationId: v.optional(v.id("organizations")),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    wouldWrite: v.number(),
    written: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = clampPageSize(args.pageSize, 150);
    const paginationOpts = { cursor: args.cursor ?? null, numItems: pageSize };
    const page = args.organizationId
      ? await ctx.db
          .query("catalogItems")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId!))
          .paginate(paginationOpts)
      : await ctx.db.query("catalogItems").paginate(paginationOpts);

    const writes = itemWritesByOrg(ctx);
    let wouldWrite = 0;
    let written = 0;
    for (const item of page.page) {
      if (visibilityOf(item) === "team" || !isGuessableAutoCode(item.code)) continue;
      wouldWrite++;
      if (!dryRun) {
        await writes.of(item.organizationId).patch(item, { code: await freeAutoCode(ctx, item.organizationId, autoCodeBase(item.code)) });
        written++;
      }
    }
    await writes.flush();

    const prev = args.totals ?? { scanned: 0, wouldWrite: 0, pages: 0 };
    const totals = {
      scanned: prev.scanned + page.page.length,
      wouldWrite: prev.wouldWrite + wouldWrite,
      pages: prev.pages + 1,
    };
    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsCatalog.internalRecodeManagementAutoCodes, {
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        ...(args.organizationId ? { organizationId: args.organizationId } : {}),
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll)) {
      console.log(JSON.stringify({ op: "recodeManagementAutoCodes", dryRun, ...totals }));
    }
    return {
      dryRun,
      scanned: page.page.length,
      wouldWrite,
      written,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});

// ── Liberação do catálogo por organização (D-I) ───────────────────────────
// Quem pode LIGAR o módulo: modo global + estado da organização (regra em `lib/catalogRelease.ts`). O caminho normal é o
// painel /admin (`platformModules.ts`); estas operações são a reserva pelo terminal. Nenhuma desliga quem já está ligado.
// Modo global: `closed` (ninguém), `selected` (padrão: só as liberadas), `all` (todas).
//   npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all"}'   # prévia
//   npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all","dryRun":false}'
// Estado da organização: `released`, `blocked` (vence o modo e a liberação) ou `default`.
//   npx convex run opsCatalog:internalSetCatalogReleaseState '{"organizationId":"…","state":"blocked"}'   # prévia
//   npx convex run opsCatalog:internalSetCatalogReleaseState '{"organizationId":"…","state":"blocked","dryRun":false}'
// Forma antiga, só liberar ou retirar a liberação (liberar tira o bloqueio; retirar não mexe em quem está bloqueada).
// `before`/`after` só dizem se consta como liberada; `stateBefore`/`stateAfter` dizem o estado real, bloqueio incluído:
//   npx convex run opsCatalog:internalSetCatalogReleased '{"organizationId":"…","released":true}'   # prévia
//   npx convex run opsCatalog:internalSetCatalogReleased '{"organizationId":"…","released":true,"dryRun":false}'
// Transição (quem já está com o módulo ligado passa a constar como liberado):
//   npx convex run opsCatalog:internalBackfillCatalogReleased '{"countAll":true}'   # prévia
//   npx convex run opsCatalog:internalBackfillCatalogReleased '{"dryRun":false}'

/** Retirar a liberação não desliga o módulo de quem já está ligado: só impede religar. */
export const internalSetCatalogReleased = internalMutation({
  args: { organizationId: v.id("organizations"), released: v.boolean(), dryRun: v.optional(v.boolean()) },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    before: v.boolean(),
    after: v.boolean(),
    stateBefore: moduleReleaseStateValidator,
    /** Estado depois de aplicar; na prévia, o que ficaria. */
    stateAfter: moduleReleaseStateValidator,
    moduleEnabled: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const stateBefore = catalogReleaseStateOf(org);
    const before = stateBefore === "released";
    const target = args.released ? "released" : "default";
    // Pedido igual ao que já consta não grava nada: retirar de quem está bloqueada deixa o bloqueio.
    const stateAfter = before === args.released ? stateBefore : target;
    const applied = !dryRun && before !== args.released;
    if (applied) await setCatalogReleaseState(ctx, org, target);
    return { dryRun, applied, before, after: args.released, stateBefore, stateAfter, moduleEnabled: modulesOf(org).catalog };
  },
});

export const internalSetCatalogReleaseState = internalMutation({
  args: { organizationId: v.id("organizations"), state: moduleReleaseStateValidator, dryRun: v.optional(v.boolean()) },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    before: moduleReleaseStateValidator,
    after: moduleReleaseStateValidator,
    moduleEnabled: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    if (dryRun) {
      const before = catalogReleaseStateOf(org);
      return { dryRun, applied: false, before, after: args.state, moduleEnabled: modulesOf(org).catalog };
    }
    const { changed, ...result } = await setCatalogReleaseState(ctx, org, args.state);
    return { dryRun, applied: changed, ...result };
  },
});

/** Sem usuário para assinar `platformAdminAudit`: a troca do modo pelo terminal fica só no log da função. */
export const internalSetCatalogReleaseMode = internalMutation({
  args: { mode: moduleReleaseModeValidator, dryRun: v.optional(v.boolean()) },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    before: moduleReleaseModeValidator,
    after: moduleReleaseModeValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (dryRun) return { dryRun, applied: false, before: (await readCatalogReleaseMode(ctx)).mode, after: args.mode };
    const { changed, before, after } = await setCatalogReleaseMode(ctx, args.mode);
    if (changed) console.log(JSON.stringify({ op: "setCatalogReleaseMode", before, after }));
    return { dryRun, applied: changed, before, after };
  },
});

export const internalBackfillCatalogReleased = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    wouldWrite: v.number(),
    written: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = clampPageSize(args.pageSize, 150);
    const page = await ctx.db.query("organizations").paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    let wouldWrite = 0;
    let written = 0;
    for (const org of page.page) {
      // Só quem usa o catálogo sem estar liberado. Sem escolha gravada, a extensão Loja estava ligada nele e assim fica
      // (`setCatalogReleased`): abas e ferramentas de pedido não somem. Org já liberada e sem escolha não é tocada:
      // rodar de novo mais tarde não liga a Loja em quem é novo. Bloqueada pela plataforma também fica como está.
      if (!modulesOf(org).catalog || catalogReleaseStateOf(org) !== "default") continue;
      wouldWrite++;
      if (!dryRun) {
        await setCatalogReleaseState(ctx, org, "released");
        written++;
      }
    }

    const prev = args.totals ?? { scanned: 0, wouldWrite: 0, pages: 0 };
    const totals = {
      scanned: prev.scanned + page.page.length,
      wouldWrite: prev.wouldWrite + wouldWrite,
      pages: prev.pages + 1,
    };
    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsCatalog.internalBackfillCatalogReleased, {
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll)) {
      console.log(JSON.stringify({ op: "backfillCatalogReleased", dryRun, ...totals }));
    }
    return {
      dryRun,
      scanned: page.page.length,
      wouldWrite,
      written,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});
