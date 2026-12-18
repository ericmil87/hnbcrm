import { toast } from "sonner";
import { t } from "@lingui/core/macro";

export async function copyToClipboard(value: string, successMessage: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(successMessage);
  } catch {
    toast.error(t`Não foi possível copiar. Copie manualmente.`);
  }
}
