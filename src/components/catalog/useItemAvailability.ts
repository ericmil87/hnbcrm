import { t } from "@lingui/core/macro";
import { useCallback, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { CatalogAvailability } from "../../../convex/lib/catalogTypes";
import { AVAILABILITY_LABELS } from "@/lib/catalogForm";
import { optimisticAvailability, type ItemAvailabilityPatch, type ItemAvailabilityState } from "@/lib/catalogItemAvailability";
import { mutationErrorMessage } from "@/lib/errors";

export type AvailabilityItem = ItemAvailabilityState & { _id: Id<"catalogItems"> };

/**
 * Availability and quantity in one touch: shows the result right away and goes back to what the server has if it refuses.
 * The override lives only while a change is on its way, so a later update from someone else is never hidden.
 */
export function useItemAvailability() {
  const send = useMutation(api.catalogAvailability.setItemAvailability);
  const [pending, setPending] = useState<Readonly<Record<string, ItemAvailabilityState>>>(() => ({}));
  const turns = useRef<Record<string, number>>({});

  const change = useCallback(
    async (item: AvailabilityItem, patch: ItemAvailabilityPatch) => {
      const id = item._id;
      const turn = (turns.current[id] ?? 0) + 1;
      turns.current[id] = turn;
      setPending((current) => ({ ...current, [id]: optimisticAvailability(current[id] ?? item, patch) }));
      try {
        return await send({ itemId: id, ...patch });
      } catch (e) {
        toast.error(mutationErrorMessage(e, t`Não foi possível alterar a disponibilidade.`));
        return null;
      } finally {
        // Only the last change of this item gives the screen back to the server's value.
        if (turns.current[id] === turn) setPending(({ [id]: _done, ...rest }) => rest);
      }
    },
    [send],
  );

  const setAvailability = async (item: AvailabilityItem, availability: CatalogAvailability) => {
    const before = item.availability;
    if (!(await change(item, { availability }))) return;
    const marked = AVAILABILITY_LABELS[availability].toLowerCase();
    toast.success(t`Marcado como ${marked}`, {
      action: { label: t`Desfazer`, onClick: () => void change({ ...item, availability }, { availability: before }) },
    });
  };

  const setQuantity = async (item: AvailabilityItem, quantity: number) => {
    const result = await change(item, { quantity });
    // Going back to stock does not reopen the item by itself: the person decides.
    if (!result?.needsReopenConfirm) return;
    const marked = AVAILABILITY_LABELS[result.availability].toLowerCase();
    toast(t`Quantidade salva. Situação: ${marked}.`, {
      duration: 10_000,
      action: { label: t`Marcar como disponível`, onClick: () => void change({ ...item, ...result }, { reopen: true }) },
    });
  };

  /** The item with the change that is still on its way. */
  const shown = <T extends AvailabilityItem>(item: T): T => {
    const override = pending[item._id];
    return override ? { ...item, quantity: undefined, availabilityNote: undefined, ...override } : item;
  };

  return { shown, change, setAvailability, setQuantity };
}
