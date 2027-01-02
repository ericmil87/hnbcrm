/**
 * `POST /api/copilot/attachment?organizationId=<id>&kind=audio|image`: the only
 * way bytes become a panel Copilot attachment. Body = raw file, `Content-Type`
 * = its mime, `Authorization: Bearer <Convex auth JWT>` (like the stream).
 * Gates and rate limit run before the body is read; size, header mime and file
 * signature before it is stored. The `copilotUploads` row is written before the
 * blob, so a death in between is still collected. Answers `{storageId}`; a 403
 * carries `code` `ai_disabled` or `copilot_disabled`.
 */
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import {
  ATTACHMENT_ERROR_MESSAGES,
  AttachmentErrorCode,
  MAX_VOICE_BYTES,
  acceptedMime,
} from "./lib/copilotAttachments";
import { MAX_IMAGE_BYTES } from "./vision";

export const copilotAttachmentUpload = httpAction(async (ctx, request) => {
  const respond = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN || "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  const fail = (status: number, code: AttachmentErrorCode) =>
    respond(status, { error: ATTACHMENT_ERROR_MESSAGES[code], code });

  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId") as Id<"organizations"> | null;
  const kind = params.get("kind");
  if (!organizationId || (kind !== "audio" && kind !== "image")) {
    return respond(400, { error: "organizationId e kind (audio ou image) são obrigatórios" });
  }

  let gate: { memberId: Id<"teamMembers">; refusal: { code: string; message: string } | null };
  try {
    gate = await ctx.runQuery(internal.copilotAttachments.internalGate, { organizationId });
  } catch {
    // A frase que a tela do stream mostra num 401.
    return respond(401, { error: "Sessão expirada — faça login novamente" });
  }
  if (gate.refusal) return respond(403, { error: gate.refusal.message, code: gate.refusal.code });

  try {
    const allowed: boolean = await ctx.runMutation(internal.copilotAttachments.internalTakeUploadSlot, {
      memberId: gate.memberId,
    });
    if (!allowed) return fail(429, "attachment_rate_limited");

    const maxBytes = kind === "audio" ? MAX_VOICE_BYTES : MAX_IMAGE_BYTES;
    if (Number(request.headers.get("Content-Length") ?? 0) > maxBytes) return fail(413, "attachment_too_large");
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > maxBytes) return fail(413, "attachment_too_large");
    const mimeType = acceptedMime(kind, request.headers.get("Content-Type"), bytes);
    if (!mimeType) return fail(415, "attachment_bad_type");

    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const uploadId: Id<"copilotUploads"> = await ctx.runMutation(internal.copilotAttachments.internalRecordUpload, {
      organizationId,
      memberId: gate.memberId,
      kind,
      mimeType,
      size: bytes.byteLength,
      sha256: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""),
    });
    let storageId: Id<"_storage"> | undefined;
    try {
      storageId = await ctx.storage.store(new Blob([bytes], { type: mimeType }));
      await ctx.runMutation(internal.copilotAttachments.internalAttachUpload, { uploadId, storageId });
    } catch (e) {
      await ctx.runMutation(internal.copilotAttachments.internalAbortUpload, { uploadId, storageId });
      throw e;
    }
    return respond(200, { storageId });
  } catch {
    console.warn("[copilot] anexo do painel: falha no upload");
    return fail(500, "attachment_failed");
  }
});
