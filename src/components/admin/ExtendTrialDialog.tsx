import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { formatDate } from "@/lib/format";
import { ExtendTrialModal, type ExtendTarget } from "./ExtendTrialModal";
import { ADMIN_TIME_ZONE } from "./adminUi";

/**
 * Snapshot of the dialog data, taken when it opens. The live data (reactive queries) only feeds the divergence warning:
 * the dialog never closes because the row left a list, and `expectedCount` stays the one the admin saw.
 */
export function useExtendSession(lookup: (organizationId: string) => ExtendTarget | null) {
  const [snapshot, setSnapshot] = useState<ExtendTarget | null>(null);
  const live = snapshot ? lookup(snapshot.organizationId) : null;
  return {
    snapshot,
    live,
    open: (t: ExtendTarget) => setSnapshot(t),
    /** The admin acknowledged the live numbers: they become the new snapshot. */
    refresh: () => {
      if (live) setSnapshot(live);
    },
    close: () => setSnapshot(null),
  };
}

/** Container of the "Estender teste" dialog: wires `platformAdmin.extendTrial` and the success toast. */
export function ExtendTrialDialog({
  target,
  live,
  onRefresh,
  now,
  onClose,
  onExtended,
}: {
  target: ExtendTarget | null;
  live: ExtendTarget | null;
  onRefresh: () => void;
  now: number;
  onClose: () => void;
  /** After a successful extension (the opener may be gone: the page moves the focus somewhere sensible). */
  onExtended?: () => void;
}) {
  const extendTrial = useMutation(api.platformAdmin.extendTrial);
  return (
    <ExtendTrialModal
      target={target}
      live={live}
      onRefresh={onRefresh}
      now={now}
      onClose={onClose}
      onConfirm={async ({ days, reason, expectedCount }) => {
        if (!target) throw new Error("Empresa não selecionada.");
        // `expectedCount` guards against two admins extending at once (the server refuses a stale count).
        const r = await extendTrial({ organizationId: target.organizationId, days, reason, expectedCount });
        return { newEnd: r.newEnd, reopened: r.reopened };
      }}
      onDone={(o) => {
        onExtended?.();
        toast.success(`Teste estendido até ${formatDate(o.newEnd, { timeZone: ADMIN_TIME_ZONE })}`, {
          description: o.reopened ? "A conta foi reaberta e a franquia de IA do teste recomeçou. As campanhas pausadas continuam pausadas." : undefined,
        });
      }}
    />
  );
}
