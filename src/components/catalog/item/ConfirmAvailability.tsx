import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { CheckCheck } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { mutationErrorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";

/** "Still the same": renews the date of the last check without changing anything. */
export function ConfirmAvailability({ itemId, checkedAt, now }: { itemId: Id<"catalogItems">; checkedAt?: number; now: number }) {
  const confirm = useMutation(api.catalogAvailability.confirmItemAvailability);
  const [busy, setBusy] = useState(false);
  const when = checkedAt === undefined ? null : formatRelative(checkedAt, now);

  const run = async () => {
    setBusy(true);
    try {
      await confirm({ itemId });
      toast.success(t`Disponibilidade confirmada`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível confirmar.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-text-muted">{when === null ? t`Ainda sem conferência` : t`Última conferência: ${when}`}</p>
      <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void run()}>
        <CheckCheck size={16} aria-hidden="true" />
        <Trans>Continua igual</Trans>
      </Button>
    </div>
  );
}
