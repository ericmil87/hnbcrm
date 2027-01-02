import { useCallback } from "react";
import { useAction, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { TranscribeStatus } from "@/lib/copilotAttachments";

/**
 * The only place that calls the server for attachments (the stream body lives in `useCopilotStream`).
 * An extra "register the upload" step, if the server needs one, goes inside `upload`.
 */
export function useCopilotAttachments(organizationId: Id<"organizations">) {
  const generateUploadUrl = useMutation(api.copilotAttachments.generateUploadUrl);
  const transcribeVoice = useAction(api.copilotAttachments.transcribeVoice);

  const upload = useCallback(
    async (blob: Blob, mimeType: string): Promise<Id<"_storage">> => {
      const url = await generateUploadUrl({ organizationId });
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": mimeType }, body: blob });
      if (!response.ok) throw new Error("upload failed");
      const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
      return storageId;
    },
    [organizationId, generateUploadUrl]
  );

  const transcribe = useCallback(
    (storageId: Id<"_storage">): Promise<{ status: TranscribeStatus; text?: string }> =>
      transcribeVoice({ organizationId, storageId }),
    [organizationId, transcribeVoice]
  );

  return { upload, transcribe };
}
