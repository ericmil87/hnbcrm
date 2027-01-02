/**
 * Pure pieces of the panel Copilot attachments (voice and image). The
 * registered functions live in `copilotAttachments.ts`.
 */
import { Doc } from "../_generated/dataModel";
import { orgAiActive } from "./agentSecurity";
import { wrapUntrusted } from "./promptEnvelope";

export const MAX_VOICE_BYTES = 25 * 1024 * 1024;
export const VOICE_MIME = [
  "audio/ogg", "application/ogg", "audio/webm", "video/webm", "audio/mp4", "video/mp4",
  "audio/m4a", "audio/x-m4a", "audio/aac", "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave",
];

/** "audio/webm;codecs=opus" → "audio/webm". */
export function baseMime(mimeType: string | undefined): string {
  return (mimeType ?? "").split(";")[0]!.trim().toLowerCase();
}

/** The panel turn's org gate (master AI + Copilot toggle): the refusal text, or null. */
export function copilotGateError(org: Doc<"organizations">): string | null {
  if (!orgAiActive(org)) return "IA não está ativada nesta organização";
  // P3: toggle específico do copiloto sob o mestre (undefined = ligado).
  if (org.settings.aiConfig?.copilotEnabled === false) return "O Copiloto está desativado nesta organização";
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
  attachment_too_large: "A imagem passa de 5 MB. Envie uma menor.",
  attachment_bad_type: "Formato não aceito. Envie uma imagem JPG, PNG, WEBP ou GIF.",
  attachment_not_found: "Não encontrei o arquivo enviado. Escolha a imagem de novo.",
  vision_disabled: "A leitura de imagens está desligada nesta conta (Configurações → IA).",
  attachment_rate_limited: "Muitos anexos em pouco tempo. Aguarde um pouco e tente de novo.",
  attachment_failed: "Não consegui ler a imagem. Tente de novo em instantes.",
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
