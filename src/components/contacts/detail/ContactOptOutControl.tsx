import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BellOff } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { usePermissions } from "@/hooks/usePermissions";
import { mutationErrorMessage } from "@/lib/errors";
import { formatDate } from "@/lib/format";

// Lista de supressão de campanhas: quem está aqui nunca recebe disparo em massa.
// Adicionar exige campaigns:manage OU contacts:edit (regra do backend);
// remover é campaigns:full e fica na página de Campanhas — aqui só marcamos.
export function ContactOptOutControl({
  contactId,
  organizationId,
}: {
  contactId: Id<"contacts">;
  organizationId: Id<"organizations">;
}) {
  const { can } = usePermissions(organizationId);
  const optOut = useQuery(api.optOuts.isContactOptedOut, { contactId });
  const addOptOut = useMutation(api.optOuts.addOptOut);
  const [busy, setBusy] = useState(false);
  if (optOut === undefined) return null;
  if (optOut) {
    const desde = formatDate(optOut.createdAt);
    return (
      <div className="flex items-center gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2 text-sm text-text-primary">
        <BellOff size={16} className="text-semantic-warning shrink-0" aria-hidden="true" />
        <span className="flex-1">
          <Trans>Em supressão: não recebe campanhas</Trans>
          <span className="text-text-muted"><Trans> (desde {desde})</Trans></span>
        </span>
      </div>
    );
  }
  if (!can("campaigns", "manage") && !can("contacts", "edit")) return null;
  return (
    <Button
      variant="secondary"
      size="md"
      className="w-full"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await addOptOut({ organizationId, contactId, reason: "manual" });
          toast.success(t`Contato adicionado à lista de supressão`);
        } catch (e) {
          toast.error(mutationErrorMessage(e, t`Não foi possível adicionar à lista de supressão.`));
        } finally {
          setBusy(false);
        }
      }}
    >
      <BellOff size={16} aria-hidden="true" />
      <Trans>Não contatar em campanhas</Trans>
    </Button>
  );
}
