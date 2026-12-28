import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useRoundedNow } from "@/components/agenda/booking/useRoundedNow";
import { linkedToast } from "@/components/agenda/detail/AppointmentExtras";
import { Button } from "@/components/ui/Button";
import { zonedWhenPhrase } from "@/lib/agendaZone";
import { mutationErrorMessage } from "@/lib/errors";

export interface UnlinkedItem {
  _id: string;
  name: string;
  serviceName: string;
  startTime: number;
  suggestion?: { contactId: string; name: string };
}

export interface UnlinkedViewProps {
  items: readonly UnlinkedItem[];
  capped: boolean;
  tz: string;
  busyId: string | null;
  onOpen: (appointmentId: string) => void;
  onLink: (appointmentId: string, contactId: string) => void;
}

/** Horários marcados só pelo nome, daqui em diante. Some quando não há nenhum; não entra na conta das pendências. */
export function UnlinkedView({ items, capped, tz, busyId, onOpen, onLink }: UnlinkedViewProps) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="unlinked-title" className="mt-6 space-y-2 border-t border-border-subtle pt-4">
      <h3 id="unlinked-title" className="text-sm font-semibold text-text-primary"><Trans>Sem contato ligado</Trans></h3>
      <p className="text-caption text-text-secondary"><Trans>Marcados só pelo nome. Ligue ao contato para a IA não marcar a mesma pessoa duas vezes.</Trans></p>
      <ul className="space-y-2">
        {items.map((a) => {
          const contato = a.suggestion?.name ?? "";
          const nome = a.name;
          return (
            <li key={a._id} className="rounded-card border border-border-subtle bg-surface-raised p-3">
              <button type="button" onClick={() => onOpen(a._id)} aria-label={t`Abrir o horário de ${nome}`} className="flex min-h-11 w-full flex-col items-start gap-0.5 rounded-field text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <span className="w-full truncate text-sm font-semibold text-text-primary">{nome}</span>
                <span className="text-caption tabular-nums text-text-secondary">{`${zonedWhenPhrase(a.startTime, tz)} · ${a.serviceName}`}</span>
              </button>
              {a.suggestion && (
                <Button type="button" variant="secondary" className="mt-2 max-w-full" disabled={busyId !== null} loading={busyId === a._id} onClick={() => onLink(a._id, a.suggestion!.contactId)}>
                  <UserPlus size={16} className="shrink-0" aria-hidden="true" />
                  <span className="truncate"><Trans>Ligar a {contato}</Trans></span>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {capped && <p className="text-caption text-text-muted"><Trans>Mostrando os primeiros. Há mais horários sem contato.</Trans></p>}
    </section>
  );
}

export function UnlinkedSection({ organizationId, tz, onOpen }: { organizationId: Id<"organizations">; tz: string; onOpen: (appointmentId: string) => void }) {
  const now = useRoundedNow("hour");
  const data = useQuery(api.scheduling.listUnlinked, { organizationId, now });
  const link = useMutation(api.schedulingMutations.linkAppointmentContact);
  const [busyId, setBusyId] = useState<string | null>(null);
  const onLink = async (appointmentId: string, contactId: string) => {
    if (busyId) return;
    setBusyId(appointmentId);
    try {
      const out = await link({ organizationId, appointmentId: appointmentId as Id<"schedAppointments">, contactId: contactId as Id<"contacts"> });
      linkedToast(true, out.overlaps);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível ligar o contato.`));
    } finally {
      setBusyId(null);
    }
  };
  return <UnlinkedView items={data?.items ?? []} capped={data?.capped ?? false} tz={tz} busyId={busyId} onOpen={onOpen} onLink={(a, c) => void onLink(a, c)} />;
}
