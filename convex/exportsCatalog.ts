"use node";
/**
 * Gera o arquivo da exportação do catálogo (Excel ou CSV). Roda em Node por causa da biblioteca de
 * planilha. Usa as mesmas peças da exportação de contatos: `internalStartJob` e `internalFinishJob`
 * (auditoria, webhook, validade de 7 dias). As páginas vêm de `catalogExport.internalCollectPage`, só
 * com os itens que o exportador vê.
 */
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  applyCatalogFilter,
  exportFileName,
  resolveColumns,
  sortForExport,
  type CatalogColumnKey,
  type ExportableDoc,
  type ExportFieldDef,
} from "./lib/catalogExport";
import { buildCatalogCsv, buildCatalogXlsx, CSV_MIME, XLSX_MIME } from "./lib/catalogExportFile";
import { foldForSearch } from "./lib/searchFold";

/** Teto defensivo: bem acima de qualquer catálogo real, abaixo do limite de memória da action. */
const MAX_PRODUCTS = 50_000;
const PAGE_SIZE = 500;

function toExportable(doc: any): ExportableDoc {
  return {
    _id: doc._id,
    code: doc.code,
    ...(doc.externalCode ? { externalCode: doc.externalCode } : {}),
    name: doc.name,
    sortName: doc.sortName ?? "",
    // Igual à linha da tela: a busca do filtro também acha pelo código externo.
    searchText: doc.externalCode ? `${doc.searchText ?? ""} ${foldForSearch(doc.externalCode)}` : doc.searchText ?? "",
    brand: doc.brand,
    category: doc.category,
    description: doc.description,
    ...(doc.itemType ? { itemType: doc.itemType } : {}),
    ...(doc.priceMode ? { priceMode: doc.priceMode } : {}),
    priceCents: doc.priceCents,
    compareAtPriceCents: doc.compareAtPriceCents,
    availability: doc.availability,
    visible: doc.visible,
    hasPhoto: (doc.imageUrls ?? []).length > 0,
    imageUrls: doc.imageUrls ?? [],
    aliases: doc.aliases ?? [],
    tags: doc.tags ?? [],
    attributes: doc.attributes ?? [],
    variants: doc.variants ?? [],
    ...(doc.quantity !== undefined ? { quantity: doc.quantity } : {}),
    ...(doc.visibility ? { visibility: doc.visibility } : {}),
    ...(doc.ownerName ? { ownerName: doc.ownerName } : {}),
    ...(doc.fields ? { fields: doc.fields } : {}),
  };
}

export const internalRunCatalogExport = internalAction({
  args: { jobId: v.id("exportJobs") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const started: boolean = await ctx.runMutation(internal.exports.internalStartJob, { jobId: args.jobId });
    if (!started) return null;
    const job: any = await ctx.runQuery(internal.exports.internalGetJob, { jobId: args.jobId });
    if (!job) return null;

    try {
      const keys = resolveColumns(job.columns ?? undefined) as CatalogColumnKey[];
      const products: ExportableDoc[] = [];
      let fieldDefs: ExportFieldDef[] = [];
      let managementView = false;
      let cursor: string | null = null;
      do {
        const page: { docs: any[]; nextCursor: string | null; managementView: boolean; fieldDefs?: any[] } = await ctx.runQuery(internal.catalogExport.internalCollectPage, {
          jobId: args.jobId,
          paginationOpts: { cursor, numItems: PAGE_SIZE },
        });
        managementView ||= page.managementView;
        if (page.fieldDefs) fieldDefs = page.fieldDefs;
        for (const doc of page.docs) products.push(toExportable(doc));
        if (products.length > MAX_PRODUCTS) throw new Error("Catálogo grande demais para um arquivo: filtre por categoria ou marca.");
        await ctx.runMutation(internal.exports.internalUpdateProgress, {
          jobId: args.jobId,
          processed: products.length,
          currentEntity: "products",
        });
        cursor = page.nextCursor;
      } while (cursor);

      const chosen = sortForExport(applyCatalogFilter(products, job.filters ?? {}));
      if (chosen.length === 0) throw new Error("Nenhum produto corresponde aos filtros escolhidos.");

      const now = Date.now();
      const format = job.format === "csv" ? "csv" : "xlsx";
      const blob =
        format === "csv"
          ? new Blob([buildCatalogCsv(chosen, keys, fieldDefs)], { type: CSV_MIME })
          : new Blob([buildCatalogXlsx(chosen, keys, fieldDefs) as BlobPart], { type: XLSX_MIME });
      const resultStorageId = await ctx.storage.store(blob);
      await ctx.runMutation(internal.exports.internalFinishJob, {
        jobId: args.jobId,
        status: "completed",
        resultStorageId,
        resultFileName: exportFileName(format, now),
        resultSize: blob.size,
        rowCount: chosen.length,
        managementView,
      });
    } catch (error) {
      await ctx.runMutation(internal.exports.internalFinishJob, {
        jobId: args.jobId,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return null;
  },
});
