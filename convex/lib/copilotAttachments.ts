/**
 * Pure pieces of the panel Copilot attachments (voice and image). The
 * registered functions live in `copilotAttachments.ts`.
 */
import { Doc } from "../_generated/dataModel";
import { orgAiActive } from "./agentSecurity";
import { wrapUntrusted } from "./promptEnvelope";

/** Convex caps an httpAction request body at 20 MB. */
export const MAX_VOICE_BYTES = 20 * 1024 * 1024;

export type AttachmentKind = "audio" | "image";
type Container = "jpeg" | "png" | "webp" | "gif" | "ogg" | "webm" | "mp4" | "wav" | "mp3" | "aac";

/** Mime the vision model gets for each image container. */
const IMAGE_MIME_OF: Partial<Record<Container, string>> = {
  jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
};

/** Accepted `Content-Type` per kind, with the containers its first bytes may show. */
const ACCEPTED: Record<AttachmentKind, Record<string, Container[]>> = {
  image: {
    "image/jpeg": ["jpeg"], "image/jpg": ["jpeg"], "image/png": ["png"], "image/webp": ["webp"], "image/gif": ["gif"],
  },
  audio: {
    "audio/ogg": ["ogg"], "application/ogg": ["ogg"], "audio/webm": ["webm"], "video/webm": ["webm"],
    "audio/mp4": ["mp4"], "video/mp4": ["mp4"], "audio/m4a": ["mp4"], "audio/x-m4a": ["mp4"],
    "audio/aac": ["aac", "mp4"], "audio/mpeg": ["mp3"], "audio/mp3": ["mp3"],
    "audio/wav": ["wav"], "audio/x-wav": ["wav"], "audio/wave": ["wav"],
  },
};

/** "audio/webm;codecs=opus" → "audio/webm". */
export function baseMime(mimeType: string | null | undefined): string {
  return (mimeType ?? "").split(";")[0]!.trim().toLowerCase();
}

/** Container from the file signature; null when unrecognized. */
function sniffContainer(b: Uint8Array): Container | null {
  const at = (offset: number, sig: string) =>
    b.length >= offset + sig.length && [...sig].every((c, i) => b[offset + i] === c.charCodeAt(0));
  if (at(0, "\xff\xd8\xff")) return "jpeg";
  if (at(0, "\x89PNG\r\n\x1a\n")) return "png";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
  if (at(0, "RIFF") && at(8, "WAVE")) return "wav";
  if (at(0, "OggS")) return "ogg";
  if (at(0, "\x1a\x45\xdf\xa3")) return "webm";
  if (["ftyp", "moof", "styp", "moov"].some((box) => at(4, box))) return "mp4";
  if (at(0, "ID3")) return "mp3";
  if (b.length >= 2 && b[0] === 0xff) {
    // ADTS (AAC) has layer bits 00; an MPEG audio frame does not.
    if ((b[1]! & 0xf6) === 0xf0) return "aac";
    if ((b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0) return "mp3";
  }
  return null;
}

/**
 * The mime to store when both the header and the bytes are accepted for `kind`;
 * otherwise null. An image may be mislabeled (a WebP named `foto.jpg`): any
 * accepted image header goes, and the mime comes from the bytes.
 */
export function acceptedMime(kind: AttachmentKind, contentType: string | null, bytes: Uint8Array): string | null {
  const mime = baseMime(contentType);
  const containers = Object.prototype.hasOwnProperty.call(ACCEPTED[kind], mime) ? ACCEPTED[kind][mime]! : [];
  const found = sniffContainer(bytes);
  if (kind === "image") return containers.length > 0 && found ? (IMAGE_MIME_OF[found] ?? null) : null;
  return found && containers.includes(found) ? mime : null;
}

/** The panel turn's org gate (master AI + Copilot toggle): the refusal, or null. */
export function copilotGateRefusal(
  org: Doc<"organizations">
): { code: "ai_disabled" | "copilot_disabled"; message: string } | null {
  if (!orgAiActive(org)) return { code: "ai_disabled", message: "IA não está ativada nesta organização" };
  // P3: toggle específico do copiloto sob o mestre (undefined = ligado).
  if (org.settings.aiConfig?.copilotEnabled === false) {
    return { code: "copilot_disabled", message: "O Copiloto está desativado nesta organização" };
  }
  return null;
}

export type AttachmentErrorCode =
  | "attachment_too_large"
  | "attachment_bad_type"
  | "attachment_not_found"
  | "vision_disabled"
  | "attachment_rate_limited"
  | "attachment_failed";

export const ATTACHMENT_ERROR_MESSAGES: Record<AttachmentErrorCode, string> = {
  attachment_too_large: "O arquivo é grande demais (imagem até 5 MB, áudio até 20 MB).",
  attachment_bad_type: "Formato não aceito. Envie uma imagem JPG, PNG, WEBP ou GIF, ou um áudio comum.",
  attachment_not_found: "Não encontrei o arquivo enviado. Envie de novo.",
  vision_disabled: "A leitura de imagens está desligada nesta conta (Configurações → IA).",
  attachment_rate_limited: "Muitos anexos em pouco tempo. Aguarde um pouco e tente de novo.",
  attachment_failed: "Não consegui processar o anexo. Tente de novo em instantes.",
};

const IMAGE_LABEL = "imagem enviada pelo usuário (descrição automática)";
const IMAGE_ENVELOPE_START = `<crm_data untrusted="true">\n<!-- ${IMAGE_LABEL} -->`;

/** Same shape as the Telegram turn: plain caption, then the vision text as untrusted data. */
export function composeImageTurnText(caption: string, description: string): string {
  return `${caption ? `${caption}\n` : ""}${wrapUntrusted(IMAGE_LABEL, `[imagem: ${description}]`)}`;
}

/** What the person typed: the stored content without the trailing description block. */
export function captionOfImageMessage(content: string): string {
  const at = content.lastIndexOf(IMAGE_ENVELOPE_START);
  return at < 0 ? content : content.slice(0, at).trimEnd();
}
