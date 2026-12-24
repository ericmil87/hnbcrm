"use node";
/**
 * Foto de produto do catálogo para envio pelo atendente: baixa o endereço do
 * cadastro e converte para JPEG (o aplicativo do WhatsApp no celular não mostra
 * webp). A mesma foto já convertida é reaproveitada.
 */
import { v } from "convex/values";
import sharp from "sharp";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { safeFetch } from "./lib/safeFetchNode";

const SOURCE_MAX_BYTES = 5 * 1024 * 1024;
const SOURCE_TIMEOUT_MS = 10_000;
const MAX_SIDE = 1280;
const MAX_PIXELS = 40_000_000;

const IMAGE_MIME: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** Tipo pelo CONTEÚDO; `undefined` = não é JPG, PNG nem WebP (ou passa do teto de pixels). */
export async function imageMimeOf(bytes: Uint8Array): Promise<string | undefined> {
  try {
    return IMAGE_MIME[(await sharp(Buffer.from(bytes), { limitInputPixels: MAX_PIXELS }).metadata()).format ?? ""];
  } catch {
    return undefined;
  }
}

/**
 * Foto enviada pela tela: a mutation que a registra não lê o conteúdo, só o tipo declarado. Esta confere logo depois e
 * apaga a que não é imagem; salvar o item com ela pede para enviar de novo.
 */
export const internalCheckUpload = internalAction({
  args: { fileId: v.id("files"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const blob = await ctx.storage.get(args.storageId);
    if (blob && !(await imageMimeOf(new Uint8Array(await blob.arrayBuffer())))) {
      await ctx.runMutation(internal.catalogCleanup.internalDiscardUnreadableUpload, { fileId: args.fileId });
    }
    return null;
  },
});

export const internalPreparePhoto = internalAction({
  args: { organizationId: v.id("organizations"), agentMemberId: v.id("teamMembers"), url: v.string() },
  returns: v.union(v.id("files"), v.null()),
  handler: async (ctx, args): Promise<Id<"files"> | null> => {
    const reused: Id<"files"> | null = await ctx.runMutation(internal.attendantAgenda.internalReuseAgendaImageFile, args);
    if (reused) return reused;
    try {
      const res = await safeFetch(args.url, {
        contentTypes: ["image/*"],
        maxBytes: SOURCE_MAX_BYTES,
        timeoutMs: SOURCE_TIMEOUT_MS,
      });
      if (!res.ok) {
        console.warn(JSON.stringify({ event: "catalogPhotoFailed", step: "download", code: res.code }));
        return null;
      }
      const jpeg = await sharp(Buffer.from(res.bytes), { limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 82 })
        .toBuffer();
      const storageId = await ctx.storage.store(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }));
      return await ctx.runMutation(internal.attendantAgenda.internalInsertAgendaImageFile, {
        organizationId: args.organizationId,
        agentMemberId: args.agentMemberId,
        url: args.url,
        storageId,
        name: "produto.jpg",
        mimeType: "image/jpeg",
        size: jpeg.byteLength,
      });
    } catch (e) {
      console.warn(JSON.stringify({ event: "catalogPhotoFailed", step: "convert", error: e instanceof Error ? e.name : "erro" }));
      return null;
    }
  },
});
