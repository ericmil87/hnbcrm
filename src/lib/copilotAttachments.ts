/** Rules of the voice and image attachments of the Copilot panel. Pure; the server re-checks all of it. */

import { t } from "@lingui/core/macro";

export const COPILOT_VOICE_MAX_SECONDS = 300;
export const COPILOT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const COPILOT_IMAGE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

/** Where image reading is turned on. */
export const VISION_SETTINGS_PATH = "/app/configuracoes?secao=ai-features";

export type TranscribeStatus =
  | "done"
  | "empty"
  | "too_large"
  | "bad_type"
  | "not_found"
  | "unavailable"
  | "rate_limited"
  | "failed";

export interface AttachmentProblem {
  message: string;
  /** Trying the same file again can work. */
  retry: boolean;
  /** The next step is in Settings. */
  settings?: boolean;
}

export function validateImageFile(file: { type: string; size: number }): AttachmentProblem | null {
  if (!COPILOT_IMAGE_TYPES.includes(file.type.split(";")[0].trim().toLowerCase())) {
    return { message: t`Esse tipo de arquivo não é aceito. Escolha uma imagem JPG, PNG ou WebP.`, retry: false };
  }
  if (file.size > COPILOT_IMAGE_MAX_BYTES) {
    return { message: t`A imagem passa de 5 MB. Escolha uma menor ou recorte antes de anexar.`, retry: false };
  }
  return null;
}

/** Why a recording did not become text; `status` is any answer but `done`. */
export function transcriptionProblem(status: TranscribeStatus): AttachmentProblem {
  switch (status) {
    case "done":
    case "empty":
      return { message: t`Não ouvimos nenhuma fala. Grave de novo, mais perto do microfone, ou digite.`, retry: false };
    case "too_large":
      return { message: t`A gravação ficou grande demais. Grave um trecho mais curto.`, retry: false };
    case "bad_type":
      return { message: t`O formato deste áudio não é aceito. Tente por outro navegador ou digite.`, retry: false };
    case "unavailable":
      return { message: t`A transcrição está indisponível agora. Tente de novo em instantes ou digite.`, retry: true };
    case "rate_limited":
      return { message: t`Você chegou ao limite de uso por agora. Espere um pouco e tente de novo, ou digite.`, retry: true };
    case "not_found":
      return { message: t`O áudio expirou antes de ser transcrito. Grave de novo.`, retry: false };
    case "failed":
      return { message: t`Não foi possível transcrever o áudio. Tente de novo ou digite.`, retry: true };
  }
}

/** The upload route said no. `serverMessage` is already translated. */
export class AttachmentUploadError extends Error {
  constructor(
    readonly code: string | undefined,
    readonly serverMessage: string | undefined
  ) {
    super();
  }
}

/** The account does not allow the upload (403); `null` for any other code. Same for voice and image. */
function accountRefusal(code: string | undefined): AttachmentProblem | null {
  switch (code) {
    case "ai_disabled":
      return {
        message: t`A IA está desligada nesta conta. Ligue em Configurações → Recursos da IA.`,
        retry: false,
        settings: true,
      };
    case "copilot_disabled":
      return {
        message: t`O Copiloto está desligado nesta conta. Um administrador pode ligar em Configurações.`,
        retry: false,
      };
    case "spend_cap":
      return {
        message: t`O limite de gasto da IA desta conta foi atingido. Um administrador pode ver em Configurações → Uso e limites de gasto.`,
        retry: false,
      };
    default:
      return null;
  }
}

/** A recording that did not get to the server. */
export function voiceUploadProblem(error: unknown): AttachmentProblem {
  if (!(error instanceof AttachmentUploadError)) return transcriptionProblem("failed");
  switch (error.code) {
    case "attachment_too_large":
      return transcriptionProblem("too_large");
    case "attachment_bad_type":
      return transcriptionProblem("bad_type");
    case "attachment_rate_limited":
      return transcriptionProblem("rate_limited");
    case "attachment_failed":
      // The server writes it in Portuguese; ours is translated.
      return transcriptionProblem("failed");
    default:
      return (
        accountRefusal(error.code) ?? {
          message: error.serverMessage || transcriptionProblem("failed").message,
          retry: true,
        }
      );
  }
}

/** Stream and upload error codes that mean the attachment was not processed. */
const ATTACHMENT_ERROR_CODES = [
  "attachment_too_large",
  "attachment_bad_type",
  "attachment_not_found",
  "vision_disabled",
  "attachment_rate_limited",
  "attachment_failed",
] as const;

type AttachmentErrorCode = (typeof ATTACHMENT_ERROR_CODES)[number];

export function isAttachmentErrorCode(code: string | undefined): code is AttachmentErrorCode {
  return (ATTACHMENT_ERROR_CODES as readonly string[]).includes(code ?? "");
}

/** A send with an image that the server did not take. `serverMessage` is already translated. */
export function imageSendProblem(code: string | undefined, serverMessage?: string): AttachmentProblem {
  if (!isAttachmentErrorCode(code)) {
    return accountRefusal(code) ?? { message: serverMessage || t`Não foi possível enviar a imagem.`, retry: true };
  }
  switch (code) {
    case "attachment_too_large":
      return { message: t`A imagem passa de 5 MB. Escolha uma menor ou recorte antes de anexar.`, retry: false };
    case "attachment_bad_type":
      return { message: t`Esse tipo de arquivo não é aceito. Escolha uma imagem JPG, PNG ou WebP.`, retry: false };
    case "attachment_not_found":
      return { message: t`O envio da imagem se perdeu no caminho. Tente de novo.`, retry: true };
    case "vision_disabled":
      return {
        message: t`A leitura de imagens está desligada. Ligue em Configurações → IA, ou remova a imagem e envie só o texto.`,
        retry: false,
        settings: true,
      };
    case "attachment_rate_limited":
      return { message: t`Você chegou ao limite de anexos por agora. Espere um pouco ou envie só o texto.`, retry: false };
    case "attachment_failed":
      return { message: t`Não foi possível ler a imagem. Tente de novo ou descreva em texto.`, retry: true };
  }
}

/** The transcript is added to what is already typed, never replaces it. */
export function appendTranscript(current: string, transcript: string): string {
  const added = transcript.trim();
  if (!current.trim()) return added;
  return added ? `${current.trimEnd()} ${added}` : current;
}
