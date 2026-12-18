import { t } from "@lingui/core/macro";
import { useCallback } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { mutationErrorMessage } from "@/lib/errors";
import { postToStorage } from "@/lib/supportUpload";
import { useSupportUploads, type UploadFn } from "./useSupportUploads";

/** Support-side attachments: `generateUploadUrl` -> POST to storage -> `saveAttachment` (registered on the ticket's org). */
export function useAdminSupportUploads(ticketId: Id<"supportTickets">) {
  const generateUploadUrl = useMutation(api.supportAdmin.generateUploadUrl);
  const saveAttachment = useMutation(api.supportAdmin.saveAttachment);
  const upload: UploadFn = useCallback(
    async (file, onProgress) => {
      try {
        const url = await generateUploadUrl({});
        const storageId = await postToStorage(url, file, onProgress);
        return await saveAttachment({ ticketId, storageId, name: file.name, mimeType: file.type });
      } catch (e) {
        throw new Error(mutationErrorMessage(e, t`Não foi possível enviar o arquivo.`));
      }
    },
    [generateUploadUrl, saveAttachment, ticketId],
  );
  const onRejected = useCallback((message: string) => void toast.error(message), []);
  return useSupportUploads(upload, onRejected);
}
