/**
 * Fotos e anexos do catálogo enviados e nunca salvos num item (a pessoa fechou a aba). Fechar o formulário já descarta os
 * dela (`discardLooseUploads`); esta faxina diária pega o que sobrou depois de 24 h.
 *
 * O cron só lê o documento de cada organização; arquivo só é lido em quem está com o módulo ligado, por índice e só na
 * janela dos últimos dias (o que é mais velho já passou por uma faxina). Blob só pela porta `lib/fileRefs.ts`.
 *
 * Ops, uma organização e sem limite de dias (prévia; com `"dryRun":false` apaga e segue sozinha até o fim):
 *   npx convex run catalogCleanup:internalSweepOrgUploads '{"organizationId":"…","since":0}'
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { deleteFileAndBlob, isLooseUpload } from "./lib/catalogImageOps";
import { cronsDisabled } from "./lib/cronGuard";
import { modulesOf } from "./lib/orgModules";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Tempo para terminar um cadastro aberto. */
export const LOOSE_UPLOAD_MS = DAY_MS;
/** Uma execução perdida ainda é alcançada pelas seguintes. */
const WINDOW_MS = 8 * DAY_MS;
const ORGS_PER_PAGE = 100;
const FILES_PER_PAGE = 100;

export const internalSweepLooseUploads = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ organizations: v.number(), scheduled: v.number(), isDone: v.boolean() }),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return { organizations: 0, scheduled: 0, isDone: true };
    const page = await ctx.db.query("organizations").paginate({ cursor: args.cursor ?? null, numItems: ORGS_PER_PAGE });
    const now = Date.now();
    let scheduled = 0;
    for (const org of page.page) {
      if (!modulesOf(org).catalog) continue;
      await ctx.scheduler.runAfter(0, internal.catalogCleanup.internalSweepOrgUploads, {
        organizationId: org._id, since: now - WINDOW_MS, dryRun: false,
      });
      scheduled++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.catalogCleanup.internalSweepLooseUploads, { cursor: page.continueCursor });
    return { organizations: page.page.length, scheduled, isDone: page.isDone };
  },
});

export const internalSweepOrgUploads = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    /** Só arquivos enviados a partir daqui (ms). */
    since: v.number(),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ dryRun: v.boolean(), examined: v.number(), loose: v.number(), isDone: v.boolean(), continueCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const before = Date.now() - LOOSE_UPLOAD_MS;
    // As linhas de foto e anexo nascem com o tipo "other" (`registerCatalogUpload`).
    const page = await ctx.db
      .query("files")
      .withIndex("by_organization_and_type", (q) =>
        q.eq("organizationId", args.organizationId).eq("fileType", "other").gte("_creationTime", args.since),
      )
      .paginate({ cursor: args.cursor ?? null, numItems: FILES_PER_PAGE });
    let loose = 0;
    // O corte de 24 h fica fora do intervalo do índice: ele anda entre as páginas, e o cursor exige o mesmo intervalo.
    for (const file of page.page) {
      if (file._creationTime >= before || !isLooseUpload(file)) continue;
      loose++;
      if (!dryRun) await deleteFileAndBlob(ctx, file);
    }
    if (!dryRun && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.catalogCleanup.internalSweepOrgUploads, {
        organizationId: args.organizationId, since: args.since, dryRun, cursor: page.continueCursor,
      });
    }
    return { dryRun, examined: page.page.length, loose, isDone: page.isDone, continueCursor: page.isDone ? null : page.continueCursor };
  },
});

/**
 * Foto enviada que `catalogPhotos.internalCheckUpload` não reconheceu como imagem. Só a solta sai: salvar o item sem ela
 * é recusado ("Envie de novo"). Já ligada a um item (salvo antes da conferência) fica: quem grava o item também pode
 * pôr qualquer endereço nele.
 */
export const internalDiscardUnreadableUpload = internalMutation({
  args: { fileId: v.id("files") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    if (file && isLooseUpload(file)) await deleteFileAndBlob(ctx, file);
    return null;
  },
});
