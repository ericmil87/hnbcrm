import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { SlideOver } from "@/components/ui/SlideOver";
import { mutationErrorMessage } from "@/lib/errors";
import { approveWarning } from "@/lib/agendaDeposit";
import { undoToastOptions } from "@/lib/agendaUndoToast";
import { appointmentSummary } from "@/lib/appointmentActions";
import { OUTCOME_TARGETS } from "@/lib/agendaPending";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";
import { RuleWarningsDialog } from "@/components/agenda/booking/RuleWarningsDialog";
import { parseSchedRulesError, type ViolationView } from "@/lib/bookingFlow";
import { SUGGESTION_COPY } from "@/lib/agendaHumanConfirm";
import { useNoticeGate, useUndoNoticeGate } from "@/components/agenda/detail/useCustomerNotice";
import { undoNoticeEvents, type NoticeEvent } from "@/lib/customerNoticeUi";
import { UnlinkedSection } from "./UnlinkedSection";
import { PendingQueueView, type PendingAppointment, type PendingData } from "./PendingQueueView";

const t = VIEWS_COPY.pendingQueue;

interface PendingQueuePanelProps {
  organizationId: Id<"organizations">;
  open: boolean;
  onClose: () => void;
  data: PendingData | undefined;
  /** Marcação rápida ligada: mostra também os horários marcados só pelo nome. */
  showUnlinked?: boolean;
  tz: string;
  now: number;
  canEdit: boolean;
  onOpenAppointment: (appointmentId: string) => void;
  onRebook: (appointment: PendingAppointment) => void;
  onResolveConflict: (conflictId: string, appointmentId: string | null) => void;
  onOpenConversation: (conversationId: string) => void;
}

/**
 * Fila de pendências numa folha lateral (tela cheia no celular). Contêiner: as mutations são as de sempre do
 * agendamento (`setAppointmentStatus`, `cancelAppointment`, `undoAppointmentStatus`); cada ação de um toque
 * mostra "Desfazer" no aviso. A lista é reativa: a linha some sozinha quando o servidor muda o status.
 */
export function PendingQueuePanel({ organizationId, open, onClose, data, showUnlinked = false, tz, now, canEdit, onOpenAppointment, onRebook, onResolveConflict, onOpenConversation }: PendingQueuePanelProps) {
  const setStatus = useMutation(api.schedulingMutations.setAppointmentStatus);
  const cancel = useMutation(api.schedulingMutations.cancelAppointment);
  const undo = useMutation(api.schedulingMutations.undoAppointmentStatus);
  const answer = useMutation(api.schedulingInterpret.answerSuggestion);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Item 8: aprovar/recusar seguem de 1 toque; só pedem confirmação quando o cliente SERIA avisado.
  const noticeGate = useNoticeGate(organizationId);
  const undoGate = useUndoNoticeGate(organizationId, onOpenConversation);
  /** Sugestão que bateu numa regra: o diálogo de avisos existente deixa "marcar mesmo assim" (`force`). */
  const [ruleFailure, setRuleFailure] = useState<{ id: string; violations: ViolationView[] } | null>(null);

  const answerSuggestion = async (id: string, accept: boolean, force?: string[]) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await answer({ organizationId, interpretationId: id as Id<"schedInterpretations">, accept, ...(force ? { force } : {}) });
      setRuleFailure(null);
      toast.success(accept ? SUGGESTION_COPY.toast.accepted : SUGGESTION_COPY.toast.dismissed);
    } catch (e) {
      const rules = accept ? parseSchedRulesError(e) : null;
      if (rules) setRuleFailure({ id, violations: rules.violations });
      else toast.error(mutationErrorMessage(e, SUGGESTION_COPY.toast.failed));
    } finally {
      setBusyId(null);
    }
  };

  const runUndo = async (appointmentId: string) => {
    try {
      await undo({ organizationId, appointmentId: appointmentId as Id<"schedAppointments"> });
      toast.success(t.toast.undone);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t.toast.failed));
    }
  };
  /** "Desfazer" do toast: se o aviso ao cliente daquele ato já saiu (ou ainda vai sair), diz antes de desfazer. */
  const doUndo = (appointmentId: string, events: readonly NoticeEvent[] = []) =>
    undoGate.request({
      appointmentId: appointmentId as Id<"schedAppointments">,
      events,
      perform: () => runUndo(appointmentId),
    });

  const run = async (appointmentId: string, action: () => Promise<unknown>, message: string, withUndo: boolean, undoEvents: readonly NoticeEvent[] = []) => {
    if (busyId) return;
    setBusyId(appointmentId);
    try {
      await action();
      toast.success(message, withUndo ? undoToastOptions(t.undo, () => void doUndo(appointmentId, undoEvents)) : undefined);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t.toast.failed));
    } finally {
      setBusyId(null);
    }
  };

  const id = (s: string) => s as Id<"schedAppointments">;
  const describe = (appointmentId: string) => {
    const a = data?.approvals.find((x) => x._id === appointmentId);
    return a ? appointmentSummary(a, tz) : undefined;
  };
  const warningOf = (appointmentId: string) => {
    const a = data?.approvals.find((x) => x._id === appointmentId);
    return a ? approveWarning(a.status, a.deposit, a.depositPaid) : undefined;
  };
  return (
    <SlideOver open={open} onClose={onClose} title={t.title} bodyClassName="flex-1 overflow-y-auto p-4 md:p-6">
      <PendingQueueView
        data={data}
        tz={tz}
        now={now}
        canEdit={canEdit}
        busyId={busyId ?? noticeGate.checkingId}
        onOpen={onOpenAppointment}
        onRebook={onRebook}
        onResolve={onResolveConflict}
        onOpenConversation={onOpenConversation}
        onAcceptSuggestion={(sid) => void answerSuggestion(sid, true)}
        onDismissSuggestion={(sid) => void answerSuggestion(sid, false)}
        onApprove={(a) =>
          void noticeGate.request({
            appointmentId: id(a),
            action: "approve",
            title: t.approveTitle,
            description: describe(a),
            confirmLabel: t.approve,
            warning: warningOf(a),
            perform: (extra) => run(a, () => setStatus({ organizationId, appointmentId: id(a), to: "scheduled", ...extra }), t.toast.approved, false),
          })
        }
        onDecline={(a) =>
          void noticeGate.request({
            appointmentId: id(a),
            action: "decline",
            title: t.declineTitle,
            description: describe(a),
            confirmLabel: t.declineProposal,
            danger: true,
            perform: (extra) => run(a, () => cancel({ organizationId, appointmentId: id(a), ...extra }), t.toast.declined, true, undoNoticeEvents("cancelled")),
          })
        }
        onOutcome={(a, outcome) =>
          void run(
            a,
            () => setStatus({ organizationId, appointmentId: id(a), to: OUTCOME_TARGETS[outcome] as "completed" | "no_show" }),
            outcome === "attended" ? t.toast.attended : t.toast.noShow,
            true
          )
        }
      />
      {showUnlinked && canEdit && <UnlinkedSection organizationId={organizationId} tz={tz} onOpen={onOpenAppointment} />}
      {noticeGate.dialog}
      {undoGate.dialog}
      <RuleWarningsDialog
        open={ruleFailure !== null}
        violations={ruleFailure?.violations ?? []}
        alternatives={[]}
        tz={tz}
        busy={busyId !== null}
        onForce={(codes) => ruleFailure && void answerSuggestion(ruleFailure.id, true, codes)}
        onPickAlternative={() => setRuleFailure(null)}
        onClose={() => setRuleFailure(null)}
      />
    </SlideOver>
  );
}
