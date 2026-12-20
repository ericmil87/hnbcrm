import { t } from "@lingui/core/macro";
import { useCallback } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { mutationErrorMessage } from "@/lib/errors";
import { postToStorage } from "@/lib/supportUpload";
import { useSupportUploads, type UploadFn } from "./useSupportUploads";

/** Anexos do cliente: `generateUploadUrl` → POST no storage → `saveAttachment`. */
export function useCustomerSupportUploads(organizationId: Id<"organizations">) {
  const generateUploadUrl = useMutation(api.support.generateUploadUrl);
  const saveAttachment = useMutation(api.support.saveAttachment);
  const upload: UploadFn = useCallback(
    async (file, onProgress) => {
      try {
        const url = await generateUploadUrl({ organizationId });
        const storageId = await postToStorage(url, file, onProgress);
        return await saveAttachment({ organizationId, storageId, name: file.name, mimeType: file.type });
      } catch (e) {
        throw new Error(mutationErrorMessage(e, t`Não foi possível enviar o arquivo.`));
      }
    },
    [generateUploadUrl, saveAttachment, organizationId],
  );
  const onRejected = useCallback((message: string) => void toast.error(message), []);
  return useSupportUploads(upload, onRejected);
}
