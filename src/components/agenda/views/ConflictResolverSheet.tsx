import { useState } from "react";
import { toast } from "sonner";
import type { Id } from "../../../../convex/_generated/dataModel";
import { AgendaSheet } from "@/components/agenda/AgendaSheet";
import {
  cancelAction,
  manualAction,
  rulesErrorMessage,
  applyReplacements,
  missingGroups,
  suggestionAction,
  suggestionRows,
  type ConflictAction,
  type ResourceLite,
} from "@/lib/agendaConflict";
import { pendingRowInfo } from "@/lib/agendaPending";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";
import { mutationErrorMessage } from "@/lib/errors";
import { useNoticeGate, useNoticePlan, type NotifyArg } from "@/components/agenda/detail/useCustomerNotice";
import { ConflictResolverView } from "./ConflictResolverView";
import type { PendingConflict } from "./PendingQueueView";
import { useClosureApi } from "./useResourceClosure";

const t = VIEWS_COPY.conflict;

interface ConflictResolverSheetProps {
  organizationId: Id<"organizations">;
  conflict: PendingConflict & { appointment: NonNullable<PendingConflict["appointment"]> };
  resources: readonly ResourceLite[];
  tz: string;
  onClose: () => void;
  /** "Remarcar": abre a folha de marcar horário em modo remarcar. */
  onReschedule: (conflict: PendingConflict) => void;
}

/** Contêiner do resolvedor de conflito (`resolveConflict`). Erro de regra mostra o motivo; nada fecha com erro. */
export function ConflictResolverSheet({ organizationId, conflict, resources, tz, onClose, onReschedule }: ConflictResolverSheetProps) {
  const api = useClosureApi(organizationId);
  const [busy, setBusy] = useState(false);
  const appt = conflict.appointment;
  const info = pendingRowInfo(appt, tz);

  // Item 8: cancelar avisa o cliente (linha na subfolha); escolher outro horário é de 1 toque e só confirma se avisaria.
  const cancelPlan = useNoticePlan(organizationId, appt._id as Id<"schedAppointments">, "cancel");
  const noticeGate = useNoticeGate(organizationId);

  const run = async (action: ConflictAction, extra?: NotifyArg) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.resolve(conflict._id, action, extra);
      toast.success(t.toast.resolved);
      onClose();
    } catch (e) {
      toast.error(rulesErrorMessage(e) ?? mutationErrorMessage(e, t.toast.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <AgendaSheet open onClose={() => !busy && onClose()} title={t.title}>
      <ConflictResolverView
        who={info.who}
        when={info.when}
        service={info.service}
        origin={appt.origin}
        kind={conflict.kind}
        suggestions={suggestionRows(conflict.suggestions, resources, tz)}
        groups={missingGroups(resources, appt.resources, conflict)}
        busy={busy || noticeGate.checking}
        onApplyResources={(choices) => {
          const ids = Object.values(choices);
          void run({ type: "resource", resourceIds: ids.length === 1 ? ids : applyReplacements(appt.resources, choices) });
        }}
        onPickSuggestion={(s) => {
          const action = suggestionAction(s, appt.startTime);
          if (action.type !== "reschedule") return void run(action);
          void noticeGate.request({
            appointmentId: appt._id as Id<"schedAppointments">,
            action: "reschedule",
            title: t.rescheduleTitle,
            confirmLabel: t.rescheduleConfirm,
            perform: (extra) => run(action, extra),
          });
        }}
        onReschedule={() => onReschedule(conflict)}
        notice={cancelPlan}
        onCancel={(reason, notify) => void run(cancelAction(reason), notify === false ? { notifyCustomer: false } : undefined)}
        onManual={(note) => void run(manualAction(note))}
        onClose={onClose}
      />
    </AgendaSheet>
    {noticeGate.dialog}
    </>
  );
}
