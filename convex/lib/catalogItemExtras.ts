// Quantidade, observação, link e anexos no cadastro completo (`createProduct`, `updateProduct`). Quem chama já autorizou a
// edição do item; arquivo de anexo segue `catalogImageOps.ts`.
import { ConvexError, v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ITEM_NOT_FOUND, type CatalogMemberViewer } from "./catalogAccess";
import { checkQuantity, normalizeNote } from "./catalogAvailabilityOps";
import { CATALOG_ATTACHMENT_KIND, deleteAttachments, readCatalogFile } from "./catalogImageOps";
import { CATALOG_TEXT_LIMITS, MAX_ATTACHMENTS, type CatalogAttachment } from "./catalogTypes";

export const LINK_INVALID = "Link: use um endereço que comece com https://";
export const LINK_TOO_LONG = `O link pode ter no máximo ${CATALOG_TEXT_LIMITS.link} caracteres`;
export const ATTACHMENTS_LIMIT = `Cada item aceita no máximo ${MAX_ATTACHMENTS} anexos`;
export const ATTACHMENT_REPEATED = "O mesmo anexo aparece duas vezes";
export const ATTACHMENT_NOT_FOUND = "Anexo não encontrado. Envie de novo.";

/** Todos opcionais: ausente = como está (ou sem valor, no item novo). */
export const itemExtraArgs = {
  /** Inteiro de 0 a 999.999; `null` tira o controle. Com 0, "disponível" vira "indisponível". */
  quantity: v.optional(v.union(v.number(), v.null())),
  /** Observação da disponibilidade; "" remove. */
  availabilityNote: v.optional(v.string()),
  /** Só https; "" remove. */
  link: v.optional(v.string()),
  /** A lista INTEIRA que fica no item, na ordem; o que não vier é apagado. Arquivo novo: `saveItemAttachment`. */
  attachments: v.optional(v.array(v.object({ fileId: v.id("files"), name: v.optional(v.string()) }))),
};
export type ItemExtraArgs = ObjectType<typeof itemExtraArgs>;

export function normalizeLink(raw: string): string | undefined {
  const link = raw.trim();
  if (!link) return undefined;
  if (link.length > CATALOG_TEXT_LIMITS.link) throw new ConvexError(LINK_TOO_LONG);
  let url: URL | null = null;
  try {
    if (/^https:\/\/[^\s\\<>"]+$/i.test(link)) url = new URL(link);
  } catch {
    // Endereço que o navegador não entende: a mesma recusa.
  }
  // "https://banco.com@golpe.test" mostra um endereço e abre outro.
  if (!url?.hostname || url.username || url.password) throw new ConvexError(LINK_INVALID);
  return link;
}

const attachmentName = (raw: string | undefined, fallback: string) =>
  (raw ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || fallback;

/**
 * A lista a gravar: do que veio, o anexo que o item já tem ou o arquivo que a PRÓPRIA pessoa acabou de enviar e nenhum
 * item usa. Qualquer outro (de outra pessoa, organização ou item) recebe a mesma recusa.
 */
async function resolveAttachments(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  wanted: NonNullable<ItemExtraArgs["attachments"]>,
  current: CatalogAttachment[] = [],
): Promise<CatalogAttachment[]> {
  if (wanted.length > MAX_ATTACHMENTS) throw new ConvexError(ATTACHMENTS_LIMIT);
  if (new Set(wanted.map((a) => a.fileId)).size !== wanted.length) throw new ConvexError(ATTACHMENT_REPEATED);
  const kept: CatalogAttachment[] = [];
  for (const { fileId, name } of wanted) {
    const existing = current.find((a) => a.fileId === fileId);
    if (existing) {
      // Arquivo apagado por fora: o anexo quebrado sai, sem travar o salvamento.
      if (await ctx.db.get(fileId)) kept.push({ ...existing, name: attachmentName(name, existing.name) });
      continue;
    }
    const file = await readCatalogFile(ctx, viewer.organizationId, fileId, [CATALOG_ATTACHMENT_KIND]);
    if (!file || file.metadata?.productId || file.uploadedBy !== viewer.member._id) throw new ConvexError(ATTACHMENT_NOT_FOUND);
    kept.push({ fileId, name: attachmentName(name, file.name), mimeType: file.mimeType, size: file.size });
  }
  return kept;
}

type Extras = Pick<Doc<"catalogItems">, "quantity" | "availabilityNote" | "link" | "attachments">;

/** Como os quatro campos ficam no item (chave sempre presente; `undefined` = sem valor). Valida e não grava nada. */
export async function resolveItemExtras(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: ItemExtraArgs,
  current: Doc<"catalogItems"> | null,
): Promise<Extras> {
  if (current && current.organizationId !== viewer.organizationId) throw new ConvexError(ITEM_NOT_FOUND);
  const attachments = args.attachments ? await resolveAttachments(ctx, viewer, args.attachments, current?.attachments) : current?.attachments;
  return {
    quantity: args.quantity === undefined ? current?.quantity : args.quantity === null ? undefined : checkQuantity(args.quantity),
    availabilityNote: args.availabilityNote === undefined ? current?.availabilityNote : normalizeNote(args.availabilityNote),
    link: args.link === undefined ? current?.link : normalizeLink(args.link),
    attachments: attachments?.length ? attachments : undefined,
  };
}

/** Só as chaves com valor: `db.insert` e o retorno não carregam `undefined`. */
export const presentExtras = (extras: Extras): Extras =>
  Object.fromEntries(Object.entries(extras).filter(([, value]) => value !== undefined)) as Extras;

/** Depois de gravar o item: prende os arquivos novos a ele e apaga os que saíram da lista. */
export async function settleAttachments(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  itemId: Id<"catalogItems">,
  next: CatalogAttachment[] = [],
  before: CatalogAttachment[] = [],
): Promise<void> {
  const known = new Set(before.map((a) => a.fileId));
  for (const { fileId } of next) {
    if (known.has(fileId)) continue;
    const file = await readCatalogFile(ctx, organizationId, fileId, [CATALOG_ATTACHMENT_KIND]);
    if (file) await ctx.db.patch(file._id, { metadata: { ...file.metadata, productId: itemId } });
  }
  const kept = new Set(next.map((a) => a.fileId));
  await deleteAttachments(ctx, organizationId, before.filter((a) => !kept.has(a.fileId)));
}

/** Link e anexos no histórico, só quando mudam (nome do arquivo, nunca o endereço dele). */
export function extrasDelta(before: Partial<Extras>, after: Extras) {
  const names = (extras: Partial<Extras>) => (extras.attachments ?? []).map((a) => a.name);
  const delta = { before: {} as Record<string, unknown>, after: {} as Record<string, unknown> };
  if (before.link !== after.link) {
    delta.before.link = before.link ?? null;
    delta.after.link = after.link ?? null;
  }
  if (JSON.stringify(before.attachments ?? []) !== JSON.stringify(after.attachments ?? [])) {
    delta.before.attachments = names(before);
    delta.after.attachments = names(after);
  }
  return delta;
}
