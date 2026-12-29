import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { SwitchRow } from "@/components/settings/agenda/SwitchRow";
import { useRoundedNow } from "@/components/agenda/booking/useRoundedNow";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { zonedToday } from "@/lib/agendaZone";
import { mutationErrorMessage } from "@/lib/errors";
import { formatDate } from "@/lib/format";

interface ContactHouseClientFieldProps {
  organizationId: Id<"organizations">;
  contactId: Id<"contacts">;
  houseClient?: { source: "ai" | "staff"; at: number };
  canEdit: boolean;
}

/** "Cliente da casa": não paga sinal na Agenda. Só aparece onde o prazo do sinal está ligado (ou se a marca já existe). */
export function ContactHouseClientField({ organizationId, contactId, houseClient, canEdit }: ContactHouseClientFieldProps) {
  const tz = useOrgTimezone(organizationId);
  const now = useRoundedNow("minute");
  const config = useQuery(api.schedulingConfig.getConfig, { organizationId, closuresFrom: zonedToday(now, tz) });
  const setHouse = useMutation(api.contacts.setHouseClient);
  const [busy, setBusy] = useState(false);
  if (!houseClient && !config?.settings.deposit) return null;
  const desde = houseClient ? formatDate(houseClient.at) : "";
  return (
    <section aria-label={t`Cliente da casa`} className="mb-4 rounded-card border border-border bg-surface-raised px-3 py-1">
      <SwitchRow
        title={t`Cliente da casa`}
        description={
          houseClient
            ? houseClient.source === "ai"
              ? t`Marcado pela IA em ${desde}: o cliente disse que já foi atendido. Não paga sinal.`
              : t`Marcado pela equipe em ${desde}. Não paga sinal.`
            : t`Já foi atendido antes e não paga sinal. Quem tem atendimento concluído na Agenda já conta, mesmo sem esta marca.`
        }
        checked={houseClient !== undefined}
        disabled={busy || !canEdit}
        onChange={(house) => {
          setBusy(true);
          void setHouse({ contactId, house })
            .then(() => toast.success(house ? t`Marcado como cliente da casa` : t`Marca de cliente da casa retirada`))
            .catch((e) => toast.error(mutationErrorMessage(e, t`Não foi possível salvar.`)))
            .finally(() => setBusy(false));
        }}
      />
    </section>
  );
}
