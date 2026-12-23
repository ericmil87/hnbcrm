// Fotos e anexos enviados pela tela do catálogo: registro do arquivo, ligação entre `imageUrls` do produto e as
// linhas de `files`, e apagamento do que deixou de ser usado.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { CATALOG_LIMITS } from "./catalog";
import type { CatalogMemberViewer } from "./catalogAccess";
import { checkUploadQuota } from "./fileQuotas";
import { deleteBlobIfUnreferenced, isStorageReferenced } from "./fileRefs";
import { ALLOWED_MIME_TYPES } from "./fileValidation";
import { deleteFileRow, insertFileRow } from "./storageUsage";

export const CATALOG_IMAGE_KIND = "catalog_image";
export const CATALOG_ATTACHMENT_KIND = "catalog_attachment";
type CatalogFileKind = typeof CATALOG_IMAGE_KIND | typeof CATALOG_ATTACHMENT_KIND;

const MB = 1024 * 1024;
const UPLOADS: Record<CatalogFileKind, { types: readonly string[]; max: number; missing: string; type: string; size: string; name: string }> = {
  catalog_image: {
    types: ["image/jpeg", "image/png", "image/webp"], max: 5 * MB, name: "foto.jpg",
    missing: "Foto não encontrada. Envie de novo.", type: "Envie uma foto JPG, PNG ou WebP", size: "A foto passa de 5 MB",
  },
  catalog_attachment: {
    // Nada que o navegador execute ao abrir (HTML, SVG).
    types: [...Object.keys(ALLOWED_MIME_TYPES.documents), ...Object.keys(ALLOWED_MIME_TYPES.images), "text/plain", "text/csv"],
    max: 10 * MB, name: "arquivo",
    missing: "Anexo não encontrado. Envie de novo.", type: "Envie um PDF, imagem, documento do Word, planilha ou texto", size: "O anexo passa de 10 MB",
  },
};

/**
 * Registra o arquivo que a pessoa acabou de enviar. Solto até um item ser salvo com ele (`metadata.productId`); quem
 * fecha o formulário sem salvar chama `discardProductImages`. Tamanho e tipo vêm do arquivo guardado; o declarado só
 * vale se o armazenamento não souber o tipo.
 */
export async function registerCatalogUpload(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  kind: CatalogFileKind,
  args: { storageId: Id<"_storage">; name: string; mimeType: string },
): Promise<{ fileId: Id<"files">; url: string; name: string; mimeType: string; size: number }> {
  const rules = UPLOADS[kind];
  const stored = await ctx.db.system.get(args.storageId);
  if (!stored || (await isStorageReferenced(ctx, args.storageId))) throw new ConvexError(rules.missing);
  const mimeType = (stored.contentType ?? args.mimeType).split(";")[0].trim().toLowerCase();
  if (!rules.types.includes(mimeType)) throw new ConvexError(rules.type);
  if (stored.size > rules.max) throw new ConvexError(rules.size);
  await checkUploadQuota(ctx, { organizationId: viewer.organizationId, fileSize: stored.size });
  const url = await ctx.storage.getUrl(args.storageId);
  if (!url) throw new ConvexError(rules.missing);
  const name = args.name.trim().slice(0, 200) || rules.name;
  const fileId = await insertFileRow(ctx, {
    organizationId: viewer.organizationId,
    storageId: args.storageId,
    name,
    mimeType,
    size: stored.size,
    fileType: "other",
    uploadedBy: viewer.member._id,
    metadata: { kind },
    createdAt: Date.now(),
  });
  return { fileId, url, name, mimeType, size: stored.size };
}

export type CatalogImageFile = { url: string; fileId: Id<"files"> };

/** Linha de `files` que é arquivo de catálogo (de um destes tipos) desta organização, ou `null`. */
export async function readCatalogFile(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  fileId: Id<"files">,
  kinds: readonly CatalogFileKind[],
): Promise<Doc<"files"> | null> {
  const file = await ctx.db.get(fileId);
  return file && file.organizationId === organizationId && kinds.some((kind) => file.metadata?.kind === kind) ? file : null;
}

const readCatalogImage = (ctx: MutationCtx, organizationId: Id<"organizations">, fileId: Id<"files">) =>
  readCatalogFile(ctx, organizationId, fileId, [CATALOG_IMAGE_KIND]);

async function deleteCatalogFile(ctx: MutationCtx, organizationId: Id<"organizations">, fileId: Id<"files">, kind: CatalogFileKind) {
  const file = await readCatalogFile(ctx, organizationId, fileId, [kind]);
  if (!file) return;
  await deleteFileAndBlob(ctx, file);
}

const deleteImage = (ctx: MutationCtx, organizationId: Id<"organizations">, fileId: Id<"files">) =>
  deleteCatalogFile(ctx, organizationId, fileId, CATALOG_IMAGE_KIND);

export async function deleteProductImages(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  images: CatalogImageFile[] | undefined,
): Promise<void> {
  for (const image of images ?? []) await deleteImage(ctx, organizationId, image.fileId);
}

export async function deleteAttachments(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  attachments: readonly { fileId: Id<"files"> }[] | undefined,
): Promise<void> {
  for (const { fileId } of attachments ?? []) await deleteCatalogFile(ctx, organizationId, fileId, CATALOG_ATTACHMENT_KIND);
}

/** Foto ou anexo do catálogo que nenhum item usa. */
export const isLooseUpload = (file: Doc<"files">): boolean =>
  (file.metadata?.kind === CATALOG_IMAGE_KIND || file.metadata?.kind === CATALOG_ATTACHMENT_KIND) && !file.metadata.productId;

/** Não confere nada: quem chama já sabe que o arquivo pode sair. */
export async function deleteFileAndBlob(ctx: MutationCtx, file: Doc<"files">): Promise<void> {
  await deleteBlobIfUnreferenced(ctx, file);
  await deleteFileRow(ctx, file);
}

/** Enviados pela própria pessoa e que nenhum item usa (foto ou anexo de um formulário fechado sem salvar). */
export async function discardLooseUploads(ctx: MutationCtx, viewer: CatalogMemberViewer, fileIds: Id<"files">[]): Promise<void> {
  for (const fileId of fileIds) {
    const file = await readCatalogFile(ctx, viewer.organizationId, fileId, [CATALOG_IMAGE_KIND, CATALOG_ATTACHMENT_KIND]);
    if (file && isLooseUpload(file) && file.uploadedBy === viewer.member._id) await deleteFileAndBlob(ctx, file);
  }
}

const STORAGE_URL = /\/api\/storage\//;

/**
 * Depois de salvar um produto: fica com as fotos cujo endereço continua na lista
 * e apaga as que saíram (as antigas e as recém-enviadas que não foram usadas).
 * Foto solta enviada por OUTRA pessoa conta como inexistente: não é ligada nem apagada. Foto enviada que já saiu do
 * armazenamento (a faxina das soltas a apagou) e que o item ainda usaria: recusa, em vez de gravar um endereço morto.
 */
export async function reconcileProductImages(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: {
    productId: Id<"catalogItems">;
    imageUrls: string[];
    current?: CatalogImageFile[];
    /** Endereços que o item já tinha, inclusive os que nenhum arquivo dele explica. */
    storedUrls?: string[];
    uploadedFileIds?: Id<"files">[];
  },
): Promise<CatalogImageFile[]> {
  const { organizationId } = viewer;
  const candidates = new Map<Id<"files">, CatalogImageFile>();
  let gone = false;
  for (const image of args.current ?? []) candidates.set(image.fileId, image);
  for (const fileId of (args.uploadedFileIds ?? []).slice(0, CATALOG_LIMITS.images * 3)) {
    if (candidates.has(fileId)) continue;
    const file = await readCatalogImage(ctx, organizationId, fileId);
    if (!file && !(await ctx.db.get(fileId))) gone = true;
    // Foto já ligada a outro produto não é reaproveitada nem apagada por aqui.
    const linkedTo = file?.metadata?.productId;
    if (!file || (linkedTo ? linkedTo !== args.productId : file.uploadedBy !== viewer.member._id)) continue;
    const url = await ctx.storage.getUrl(file.storageId);
    if (url) candidates.set(fileId, { url, fileId });
  }
  // O endereço da foto apagada não se sabe mais: é o do nosso armazenamento que nada aqui explica. A que a pessoa enviou e
  // tirou antes de salvar não está na lista e não atrapalha.
  const known = new Set([...(args.storedUrls ?? []), ...[...candidates.values()].map((image) => image.url)]);
  if (gone && args.imageUrls.some((url) => STORAGE_URL.test(url) && !known.has(url))) throw new ConvexError(UPLOADS.catalog_image.missing);
  const used = new Set(args.imageUrls);
  const kept: CatalogImageFile[] = [];
  for (const image of candidates.values()) {
    if (!used.has(image.url)) {
      await deleteImage(ctx, organizationId, image.fileId);
      continue;
    }
    const file = await readCatalogImage(ctx, organizationId, image.fileId);
    if (!file) continue;
    await ctx.db.patch(file._id, { metadata: { ...file.metadata, productId: args.productId } });
    kept.push(image);
  }
  return kept;
}

/** Reimportação nunca remove foto enviada pela tela: ela vem na frente das da planilha. */
export function keepUploadedImages(imageUrls: string[], uploaded: CatalogImageFile[] | undefined): string[] {
  const own = (uploaded ?? []).map((image) => image.url);
  return [...new Set([...own, ...imageUrls])].slice(0, CATALOG_LIMITS.images);
}
