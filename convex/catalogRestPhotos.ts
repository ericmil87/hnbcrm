"use node";
/**
 * Fotos de item por endereço (API): baixa pela porta `safeFetch` (rede interna, porta e redirecionamento conferidos),
 * confere pelo CONTEÚDO que é JPG, PNG ou WebP e guarda pelo mesmo caminho das fotos enviadas pela tela. A foto que falha
 * volta com o motivo e não derruba as outras. Quem chama já conferiu se a chave pode gravar o item.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { imageMimeOf } from "./catalogPhotos";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { sanitizeRestErrorMessage } from "./lib/restErrors";
import { safeFetch } from "./lib/safeFetchNode";
import { permissionsValidator } from "./schema";

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const NOT_AN_IMAGE = "O endereço não é uma foto JPG, PNG ou WebP";
const PHOTO_FAILED = "Não foi possível guardar a foto";

const actorArgs = v.object({
  organizationId: v.id("organizations"),
  actorMemberId: v.id("teamMembers"),
  actorPermissions: permissionsValidator,
  actorActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
});

const photoResult = v.union(
  v.object({ ok: v.literal(true), sourceUrl: v.string(), fileId: v.id("files"), url: v.string() }),
  v.object({ ok: v.literal(false), sourceUrl: v.string(), message: v.string() }),
);
type PhotoResult = Infer<typeof photoResult>;

async function importPhoto(ctx: ActionCtx, actor: Infer<typeof actorArgs>, sourceUrl: string): Promise<PhotoResult> {
  const failed = (message: string): PhotoResult => ({ ok: false, sourceUrl, message });
  const res = await safeFetch(sourceUrl, { contentTypes: ["image/jpeg", "image/png", "image/webp"], maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS });
  if (!res.ok) return failed(res.code === "CONTENT_TYPE" ? NOT_AN_IMAGE : res.message);
  const mimeType = await imageMimeOf(res.bytes);
  if (!mimeType) return failed(NOT_AN_IMAGE);
  let storageId: Id<"_storage"> | undefined;
  try {
    storageId = await ctx.storage.store(new Blob([new Uint8Array(res.bytes)], { type: mimeType }));
    const { fileId, url }: { fileId: Id<"files">; url: string } = await ctx.runMutation(internal.catalogRest.internalRegisterPhoto, {
      ...actor, storageId, name: "foto-api", mimeType,
    });
    return { ok: true, sourceUrl, fileId, url };
  } catch (e) {
    // Sem linha em `files`, o arquivo ficaria órfão.
    if (storageId) await ctx.storage.delete(storageId).catch(() => undefined);
    const raw = e instanceof ConvexError && typeof e.data === "string" ? e.data : sanitizeRestErrorMessage(e);
    // Só a recusa que a pessoa entende (tipo, tamanho, cota); falha interna não sai daqui.
    return failed(/^(Envie|A foto|Foto|Cota|Arquivo)/.test(raw) ? raw : PHOTO_FAILED);
  }
}

export const internalImportPhotos = internalAction({
  args: { actor: actorArgs, urls: v.array(v.string()) },
  returns: v.array(photoResult),
  handler: async (ctx, args): Promise<PhotoResult[]> => {
    return await Promise.all(args.urls.slice(0, 10).map((url) => importPhoto(ctx, args.actor, url)));
  },
});
