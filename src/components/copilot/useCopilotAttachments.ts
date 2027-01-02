import { t } from "@lingui/core/macro";
import { useCallback } from "react";
import { useAction } from "convex/react";
import { useAuthToken } from "@convex-dev/auth/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { AttachmentUploadError, type TranscribeStatus } from "@/lib/copilotAttachments";
import { CONVEX_SITE_URL } from "@/lib/convexSiteUrl";
import { tServer } from "@/i18n/serverText";

/**
 * The only place that calls the server for attachments (the stream body lives in `useCopilotStream`).
 * The server deletes an upload 15 minutes later: every send or transcription uploads again.
 */
export function useCopilotAttachments(organizationId: Id<"organizations">) {
  const token = useAuthToken();
  const transcribeVoice = useAction(api.copilotAttachments.transcribeVoice);

  /** Throws `AttachmentUploadError` when the server says why it refused the file. */
  const upload = useCallback(
    async (blob: Blob, mimeType: string, kind: "audio" | "image"): Promise<Id<"_storage">> => {
      const expired = () => t`Sessão expirada — faça login novamente`;
      if (!token) throw new AttachmentUploadError(undefined, expired());
      const query = new URLSearchParams({ organizationId, kind });
      const response = await fetch(`${CONVEX_SITE_URL}/api/copilot/attachment?${query}`, {
        method: "POST",
        // eslint-disable-next-line lingui/no-unlocalized-strings -- HTTP header, not copy
        headers: { "Content-Type": mimeType, Authorization: `Bearer ${token}` },
        body: blob,
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
        // The server's text on 401/403 is about the credential, not for the person.
        const serverMessage =
          response.status === 401
            ? expired()
            : response.status !== 403 && typeof data?.error === "string"
              ? tServer(data.error)
              : undefined;
        throw new AttachmentUploadError(typeof data?.code === "string" ? data.code : undefined, serverMessage);
      }
      const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
      return storageId;
    },
    [organizationId, token]
  );

  const transcribe = useCallback(
    (storageId: Id<"_storage">): Promise<{ status: TranscribeStatus; text?: string }> =>
      transcribeVoice({ organizationId, storageId }),
    [organizationId, transcribeVoice]
  );

  return { upload, transcribe };
}
