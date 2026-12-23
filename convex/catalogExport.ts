/**
 * Exportação do catálogo para planilha (módulo `catalog`): superfície pública.
 *
 * Quem pode: `canExportCatalog` (`catalog: edit_all`), nas três funções. O arquivo leva só o que o
 * exportador vê, então só ele e a gestão (que vê tudo o que há) o listam e baixam. É gerado por
 * `exportsCatalog.internalRunCatalogExport` pela mesma tarefa de exportação (`exportJobs`) dos
 * contatos e leads: link por 7 dias, histórico em Configurações → Dados, auditoria e webhook.
 * Regras de filtro, colunas e linhas em `lib/catalogExport.ts`.
 */
import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { query, mutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isMembershipRevoked, requireAuth } from "./lib/auth";
import { assertCanExportCatalog, canReadItemExport, listVisibleItems, loadCatalogViewer, type CatalogMemberViewer } from "./lib/catalogAccess";
import { assertModule, getModules } from "./lib/orgModules";
import { catalogExportFilterError, resolveColumns, type CatalogExportFilter } from "./lib/catalogExport";
import { loadFieldDefs } from "./lib/catalogFieldOps";
import { itemAccessReader } from "./lib/catalogItemView";
import { resolveItemFilters } from "./lib/catalogListFilter";
import { createExportJobCore } from "./exports";
import { catalogExportFilterValidator } from "./schema";

const RECENT_JOBS = 50;
const SHOWN_JOBS = 10;

async function requireExporter(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">) {
  const viewer = await loadCatalogViewer(ctx, await requireAuth(ctx, organizationId));
  assertCanExportCatalog(viewer);
  return viewer;
}

/** O arquivo de um gerente leva itens de gestão: fora da gestão, só os que a própria pessoa pediu, e gerados sem essa visão. */
const seesJob = (viewer: CatalogMemberViewer, job: Doc<"exportJobs">) =>
  job.entity === "products" && (viewer.seesManagement || (job.requestedBy === viewer.member._id && canReadItemExport(viewer.member, job)));

export const createExport = mutation({
  args: {
    organizationId: v.id("organizations"),
    format: v.union(v.literal("xlsx"), v.literal("csv")),
    filter: v.optional(catalogExportFilterValidator),
    columns: v.optional(v.array(v.string())),
  },
  returns: v.id("exportJobs"),
  handler: async (ctx, args) => {
    const { member } = await requireExporter(ctx, args.organizationId);
    await assertModule(ctx, args.organizationId, "catalog");
    const filter: CatalogExportFilter = args.filter ?? {};
    const problem = catalogExportFilterError(filter);
    if (problem) throw new ConvexError(problem);
    // Campo que não existe ou não filtra: recusa já no pedido, não no meio do arquivo.
    await resolveItemFilters(ctx, args.organizationId, { fieldFilters: filter.fieldFilters });
    let columns: string[];
    try {
      columns = resolveColumns(args.columns);
    } catch (e) {
      throw new ConvexError(e instanceof Error ? e.message : "Colunas inválidas");
    }
    return await createExportJobCore(ctx, {
      organizationId: args.organizationId,
      requestedBy: member._id,
      format: args.format,
      scope: "entity",
      entity: "products",
      columns,
      ...(args.filter ? { filters: args.filter } : {}),
    });
  },
});

/** Últimas exportações de produtos (a gestão vê as da organização; os demais, as próprias). */
export const listExports = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(v.any()),
  handler: async (ctx, args) => {
    const viewer = await requireExporter(ctx, args.organizationId);
    if (!(await getModules(ctx, args.organizationId)).catalog) return [];
    const jobs = await ctx.db
      .query("exportJobs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(RECENT_JOBS);
    return jobs.filter((job) => seesJob(viewer, job)).slice(0, SHOWN_JOBS);
  },
});

export const downloadUrl = query({
  args: { organizationId: v.id("organizations"), jobId: v.id("exportJobs") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const viewer = await requireExporter(ctx, args.organizationId);
    const job = await ctx.db.get(args.jobId);
    if (!job || job.organizationId !== args.organizationId || !seesJob(viewer, job)) return null;
    if (job.status !== "completed" || !job.resultStorageId) return null;
    return await ctx.storage.getUrl(job.resultStorageId);
  },
});

/** Uma página do arquivo, com os olhos de quem pediu. Permissão retirada no meio do caminho encerra a tarefa. */
export const internalCollectPage = internalQuery({
  args: { jobId: v.id("exportJobs"), paginationOpts: paginationOptsValidator },
  returns: v.object({
    docs: v.array(v.any()),
    nextCursor: v.union(v.string(), v.null()),
    /** A página saiu com a visão da gestão: vai para o carimbo do arquivo. */
    managementView: v.boolean(),
    /** Campos do ramo da organização: só na primeira página. */
    fieldDefs: v.optional(v.array(v.any())),
  }),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    const member = job ? await ctx.db.get(job.requestedBy) : null;
    if (!job || job.entity !== "products" || !member || member.organizationId !== job.organizationId || isMembershipRevoked(member)) {
      throw new ConvexError("Exportação não encontrada");
    }
    const viewer = await loadCatalogViewer(ctx, member);
    assertCanExportCatalog(viewer);
    const { view, fieldFilters } = job.filters ?? {};
    const select = fieldFilters?.length ? await resolveItemFilters(ctx, job.organizationId, { fieldFilters }) : undefined;
    const result = await listVisibleItems(ctx, viewer, { view, select, paginationOpts: args.paginationOpts });
    const accessOf = itemAccessReader(ctx, viewer);
    return {
      docs: await Promise.all(result.page.map(async (item) => ({ ...item, ownerName: (await accessOf(item)).ownerName }))),
      nextCursor: result.isDone ? null : result.continueCursor,
      managementView: viewer.seesManagement,
      ...(args.paginationOpts.cursor === null ? { fieldDefs: await loadFieldDefs(ctx, job.organizationId) } : {}),
    };
  },
});
