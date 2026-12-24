/**
 * Foto e anexo de item do catálogo fora do catálogo: quem lê ou usa o arquivo pelo id (`files.ts`, anexo de mensagem,
 * campanha, publicação, documento de lead, foto de contato). O arquivo leva o que o item leva, então vale a porta do item:
 *
 * | Arquivo | Quem lê e usa |
 * |---|---|
 * | preso a um item (`metadata.productId`) | quem VÊ o item (`getVisibleItem`) |
 * | ainda solto | só quem enviou (`uploadedBy`) |
 * | de item que não existe mais, ou com o módulo desligado | ninguém |
 *
 * Quem não pode recebe a resposta de um arquivo que não existe. Ninguém apaga por fora: a foto e o anexo saem pela ficha do
 * item (`reconcileProductImages`, `settleAttachments`, `discardLooseUploads`).
 *
 * E ninguém o referencia por fora: quem usa o arquivo de um item fica com uma CÓPIA da linha sobre o mesmo blob
 * (`detachCatalogFile`), do tipo comum do destino. Apagar a mensagem, o lead ou o contato leva a cópia, e apagar o item
 * leva a linha dele; o blob só cai com a última (`deleteBlobIfUnreferenced`). A que `catalogSend` prepara para o cliente já
 * nasce anexo comum.
 *
 * O tipo sai da própria linha de `files`: arquivo que não é do catálogo não custa nenhuma leitura.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getVisibleItem, loadCatalogViewer } from "./catalogAccess";
import { CATALOG_ATTACHMENT_KIND, CATALOG_IMAGE_KIND } from "./catalogImageOps";
import { modulesOf } from "./orgModules";
import { insertFileRow } from "./storageUsage";

type ReadCtx = { db: QueryCtx["db"] };

export const CATALOG_FILE_NOT_DELETABLE = "Esta foto ou anexo é de um item do catálogo: remova pela ficha do item";

const CATALOG_FILE_DENIED = "Arquivo não encontrado";

export const isCatalogFile = (file: Pick<Doc<"files">, "metadata">): boolean =>
  file.metadata?.kind === CATALOG_IMAGE_KIND || file.metadata?.kind === CATALOG_ATTACHMENT_KIND;

/** `null` = não é arquivo do catálogo: valem as regras de quem chama. */
export async function catalogFileVerdict(
  ctx: ReadCtx,
  member: Pick<Doc<"teamMembers">, "_id" | "organizationId">,
  file: Doc<"files">,
): Promise<boolean | null> {
  if (!isCatalogFile(file)) return null;
  if (file.organizationId !== member.organizationId) return false;
  const [org, reader] = await Promise.all([ctx.db.get(member.organizationId), ctx.db.get(member._id)]);
  if (!reader || !modulesOf(org).catalog) return false;
  const productId: unknown = file.metadata?.productId;
  if (!productId) return file.uploadedBy === reader._id;
  const itemId = typeof productId === "string" ? ctx.db.normalizeId("catalogItems", productId) : null;
  return itemId !== null && (await getVisibleItem(ctx, await loadCatalogViewer(ctx, reader, { org }), itemId)) !== null;
}

/** Onde a cópia vai morar: o tipo comum do destino e, no documento de lead, o lead. */
export type FileDestination = Pick<Doc<"files">, "leadId"> & { fileType: Exclude<Doc<"files">["fileType"], "support_attachment" | "import_file"> };

/**
 * O id a gravar FORA do catálogo (mensagem, documento de lead, campanha, publicação, foto): o próprio, se o arquivo não é
 * do catálogo (nenhuma leitura), ou o de uma cópia da linha sobre o mesmo blob. Lança se a pessoa não vê o item.
 */
export async function detachCatalogFile(
  ctx: MutationCtx,
  member: Pick<Doc<"teamMembers">, "_id" | "organizationId">,
  file: Doc<"files">,
  destination: FileDestination,
): Promise<Id<"files">> {
  if (!isCatalogFile(file)) return file._id;
  if (!(await catalogFileVerdict(ctx, member, file))) throw new ConvexError(CATALOG_FILE_DENIED);
  const { organizationId, storageId, name, mimeType, size, width, height } = file;
  return await insertFileRow(ctx, {
    organizationId, storageId, name, mimeType, size,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...destination,
    uploadedBy: member._id,
    createdAt: Date.now(),
  });
}
