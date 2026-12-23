import { t } from "@lingui/core/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { CatalogAvailability } from "../../../../convex/lib/catalog";
import { mutationErrorMessage } from "@/lib/errors";

/**
 * One-tap availability: `pending` is what the screen shows while the server answers; a refusal drops it (the previous
 * state comes back) and shows the server's message. Convex updates the queries before the mutation resolves.
 */
export function useQuickAvailability() {
  const setAvailability = useMutation(api.catalogAvailability.setItemAvailability);
  const [pending, setPending] = useState<Partial<Record<Id<"catalogItems">, CatalogAvailability>>>({});

  /** `true` = saved. */
  const change = async (itemId: Id<"catalogItems">, availability: CatalogAvailability) => {
    setPending((current) => ({ ...current, [itemId]: availability }));
    try {
      await setAvailability({ itemId, availability });
      return true;
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível mudar a disponibilidade.`));
      return false;
    } finally {
      setPending(({ [itemId]: _done, ...rest }) => rest);
    }
  };

  return { pending, change };
}
