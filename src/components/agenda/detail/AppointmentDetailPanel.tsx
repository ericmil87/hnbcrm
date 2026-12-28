import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { CalendarX } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { UNDO_TARGETS, type SchedStatus } from "../../../../convex/lib/schedStatus";
import { SlideOver } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { EmptyState } from "@/components/ui/EmptyState";
import { Spinner } from "@/components/ui/Spinner";
import { BookingSheet } from "@/components/agenda/booking/BookingSheet";
import { RuleWarningsDialog } from "@/components/agenda/booking/RuleWarningsDialog";
import { useRoundedNow } from "@/components/agenda/booking/useRoundedNow";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { useAgendaAccess } from "@/hooks/useAgendaAccess";
import { usePermissions } from "@/hooks/usePermissions";
import { mutationErrorMessage } from "@/lib/errors";
import { openConversationAction } from "@/lib/agendaInbox";
import { BOOKING_COPY, DETAIL_COPY } from "@/lib/bookingCopy";
import { VOCAB } from "@/lib/vocab";
import { zonedToday } from "@/lib/agendaZone";
import { HUMAN_UNDO_COPY, humanConfirmUndoKind } from "@/lib/agendaHumanConfirm";
import { STATUS_TARGET, STATUS_TOAST, detailPanelTitle, appointmentSummary, rescheduleLinkOf, type DetailAction } from "@/lib/appointmentActions";
import { clientLabel, isProposalFailure, parseSchedRulesError, type ViolationView } from "@/lib/bookingFlow";
import { AppointmentDetailView } from "./AppointmentDetailView";
import { ReminderHistory } from "./ReminderHistory";
import { AppointmentExtras } from "./AppointmentExtras";
import { CustomerNoticeHistory,CustomerNoticeLine, type CustomerNoticePlanView } from "./CustomerNoticeLine";
import { approveWarning } from "@/lib/agendaDeposit";
import { undoToastOptions } from "@/lib/agendaUndoToast";
import { noticeBlocksConfirm, notifyArgs, undoNoticeEvents } from "@/lib/customerNoticeUi";
import { useNoticeGate, useNoticePlan, useUndoNoticeGate, type NotifyArg } from "./useCustomerNotice";

const t = DETAIL_COPY;

export interface AppointmentDetailPanelProps {
  organizationId: Id<"organizations">;
  /** Agendamento aberto; `null` fecha o painel. */
  appointmentId: Id<"schedAppointments"> | null;
  onClose: () => void;
  /** "Abrir conversa" (quando o agendamento tem conversa). Ausente = sem o atalho. */
  onOpenConversation?: (conversationId: Id<"conversations">) => void;
  /** "Resolver" (agendamento sem lugar): abre o resolvedor do conflito. Ausente = sem o botão. */
  onResolveConflict?: (appointmentId: Id<"schedAppointments">) => void;
  /** Abrir OUTRO agendamento (o novo depois de remarcar; "Remarcado para/de"). Ausente = sem o atalho. */
  onOpenAppointment?: (appointmentId: Id<"schedAppointments">) => void;
}

/**
 * Painel de um agendamento (chip da conversa, bloco do lead, grade). Contêiner: dados, mutations, toasts e
 * diálogos; a tela é `AppointmentDetailView` (por props). Remarcar reabre o `BookingSheet` em modo remarcar;
 * cancelar pede motivo opcional; mudança de status, cancelar e recusar têm "Desfazer".
 */
export function AppointmentDetailPanel({ organizationId, appointmentId, onClose, onOpenConversation, onResolveConflict, onOpenAppointment }: AppointmentDetailPanelProps) {
  // Mesma assinatura do corpo (o Convex não busca duas vezes): aqui só para o título seguir a situação.
  const data = useQuery(api.scheduling.getAppointment, appointmentId ? { appointmentId } : "skip");
  const now = useRoundedNow("minute");
  return (
    <SlideOver open={appointmentId !== null} onClose={onClose} title={detailPanelTitle(data?.appointment, now)}>
      {appointmentId && (
        <DetailBody
          key={`detail:${appointmentId}`}
          organizationId={organizationId}
          appointmentId={appointmentId}
          onOpenConversation={onOpenConversation}
          onResolveConflict={onResolveConflict}
          onOpenAppointment={onOpenAppointment}
        />
      )}
    </SlideOver>
  );
}

function DetailBody({
  organizationId,
  appointmentId,
  onOpenConversation,
  onResolveConflict,
  onOpenAppointment,
}: {
  organizationId: Id<"organizations">;
  appointmentId: Id<"schedAppointments">;
  onOpenConversation?: (conversationId: Id<"conversations">) => void;
  onResolveConflict?: (appointmentId: Id<"schedAppointments">) => void;
  onOpenAppointment?: (appointmentId: Id<"schedAppointments">) => void;
}) {
  const tz = useOrgTimezone(organizationId);
  const now = useRoundedNow("minute");
  const access = useAgendaAccess(organizationId);
  const canOpenInbox = usePermissions(organizationId).can("inbox", "view_own");
  const data = useQuery(api.scheduling.getAppointment, { appointmentId });
  const config = useQuery(api.schedulingConfig.getConfig, { organizationId, closuresFrom: zonedToday(now, tz) });
  const setStatus = useMutation(api.schedulingMutations.setAppointmentStatus);
  const cancel = useMutation(api.schedulingMutations.cancelAppointment);
  const undo = useMutation(api.schedulingMutations.undoAppointmentStatus);
  const reassign = useMutation(api.schedulingMutations.reassignResources);
  const undoHuman = useMutation(api.schedulingInterpret.undoHumanConfirmBooking);
  // Item 8: linha "o cliente será avisado" da folha de cancelar/recusar e o histórico de avisos do agendamento.
  const noticeRows = useQuery(api.schedulingCustomerNotices.listForAppointment, { organizationId, appointmentId });
  const reminderRows = useQuery(api.schedulingReminders.listForAppointment, { organizationId, appointmentId });

  // Remarcação: o outro lado do par (`rescheduledToId` no antigo, `rescheduledFromId` no novo), só para o rótulo do link.
  const toId = data?.appointment.rescheduledToId;
  const fromId = data?.appointment.rescheduledFromId;
  const linkedTo = useQuery(api.scheduling.getAppointment, toId ? { appointmentId: toId } : "skip");
  const linkedFrom = useQuery(api.scheduling.getAppointment, fromId ? { appointmentId: fromId } : "skip");

  const [busy, setBusy] = useState(false);
  const [proposalBroken, setProposalBroken] = useState(false);
  const [undoUnavailable, setUndoUnavailable] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [rebooking, setRebooking] = useState(false);
  const noticePlan = useNoticePlan(organizationId, cancelOpen ? appointmentId : null, "cancel");
  // Aprovar/recusar são de 1 toque: só ganham confirmação quando o cliente SERIA avisado. "Desfazer" avisa se o aviso já saiu.
  const noticeGate = useNoticeGate(organizationId);
  const undoGate = useUndoNoticeGate(organizationId, onOpenConversation && canOpenInbox ? (id) => onOpenConversation(id as Id<"conversations">) : undefined);

  if (data === undefined) {
    return (
      <div className="flex justify-center py-10" role="status">
        <Spinner size="md" />
        <span className="sr-only">{t.loading}</span>
      </div>
    );
  }
  if (data === null) {
    return <EmptyState icon={CalendarX} size="sm" title={t.notFound.title} description={t.notFound.hint} />;
  }

  const appt = data.appointment;
  const canEdit = access.canEdit && data.canEdit;
  const who = appt.contactName ?? appt.guestName ?? "";

  const runUndo = async () => {
    try {
      await undo({ organizationId, appointmentId });
      setUndoUnavailable(false);
      toast.success(t.toast.undone);
    } catch (e) {
      // O servidor respondeu que não há o que desfazer (mudou de novo, já voltou): esconde a ação e explica.
      if (e instanceof ConvexError) setUndoUnavailable(true);
      toast.error(mutationErrorMessage(e, BOOKING_COPY.toast.undoFailed));
    }
  };
  const doUndo = () =>
    undoGate.request({ appointmentId, events: undoNoticeEvents(appt.status), perform: runUndo });
  const undoToast = () => undoToastOptions(VOCAB.scheduling.undo, () => void doUndo());
  // C1: "Desfazer" do que o sistema marcou/aprovou por uma confirmação no WhatsApp (via própria, 24 h).
  const humanUndo = humanConfirmUndoKind({ ...appt, statusActors: data.statusActors }, now);
  const doUndoHuman = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await undoHuman({ organizationId, appointmentId });
      toast.success(HUMAN_UNDO_COPY.toastDone);
    } catch (e) {
      toast.error(mutationErrorMessage(e, HUMAN_UNDO_COPY.toastFailed));
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: DetailAction, extra: NotifyArg = {}) => {
    if (busy) return;
    setBusy(true);
    try {
      if (action === "decline") {
        await cancel({ organizationId, appointmentId, ...extra });
        // O servidor deixa voltar para "aguardando aprovação".
        toast.success(t.toast.declined, undoToast());
      } else {
        const to = STATUS_TARGET[action];
        if (!to) return;
        await setStatus({ organizationId, appointmentId, to, ...extra });
        toast.success(STATUS_TOAST[action] ?? t.toast.undone, (UNDO_TARGETS[to as SchedStatus] ?? []).length > 0 ? undoToast() : undefined);
      }
      setProposalBroken(false);
      setUndoUnavailable(false);
    } catch (e) {
      if (action === "approve" && isProposalFailure(e)) setProposalBroken(true);
      toast.error(mutationErrorMessage(e, t.toast.failed));
    } finally {
      setBusy(false);
    }
  };

  const confirmCancel = async (reason: string, notifyCustomer?: false) => {
    setBusy(true);
    try {
      await cancel({ organizationId, appointmentId, ...(reason.trim() ? { reason: reason.trim() } : {}), ...(notifyCustomer === false ? { notifyCustomer } : {}) });
      toast.success(VOCAB.scheduling.toast.cancelled, undoToast());
      setCancelOpen(false);
      setUndoUnavailable(false);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t.toast.failed));
    } finally {
      setBusy(false);
    }
  };

  const onAction = (action: DetailAction) => {
    if (action === "reschedule") setRescheduling(true);
    else if (action === "rebook") setRebooking(true);
    else if (action === "cancel") setCancelOpen(true);
    else if (action === "swap") setSwapOpen(true);
    else if (action === "undo") void doUndo();
    else if (action === "approve" || action === "decline") {
      void noticeGate.request({
        appointmentId,
        action,
        title: action === "approve" ? t.approve.title : t.decline.title,
        description: appointmentSummary(appt, tz),
        confirmLabel: action === "approve" ? t.approve.confirm : t.decline.confirm,
        danger: action === "decline",
        warning: action === "approve" ? approveWarning(appt.status, data.depositInfo, appt.depositPaid) : undefined,
        perform: (extra) => run(action, extra),
      });
    } else void run(action);
  };

  return (
    <>
      <AppointmentDetailView
        appointment={{ ...appt, createdByName: data.createdByName, statusActors: data.statusActors }}
        openConflicts={data.openConflicts.length}
        tz={tz}
        now={now}
        canEdit={canEdit}
        busy={busy || noticeGate.checking}
        proposalBroken={proposalBroken}
        undoUnavailable={undoUnavailable}
        contactPhone={data.contactPhone}
        partyNeedsResolve={data.partyNeedsResolve}
        party={data.party}
        deposit={data.depositInfo}
        extras={<AppointmentExtras organizationId={organizationId} appointment={appt} canEdit={canEdit} quickOn={config?.settings.quickBooking === true} hasDeposit={data.depositInfo !== undefined} companion={data.companion === true} />}
        onOpenSibling={onOpenAppointment as ((id: string) => void) | undefined}
        rescheduleLinks={[
          rescheduleLinkOf("from", fromId, linkedFrom?.appointment, tz, onOpenAppointment as ((id: string) => void) | undefined),
          rescheduleLinkOf("to", toId, linkedTo?.appointment, tz, onOpenAppointment as ((id: string) => void) | undefined),
        ].filter((l): l is NonNullable<typeof l> => l !== undefined)}
        onAction={onAction}
        onResolve={onResolveConflict && data.openConflicts.length > 0 ? () => onResolveConflict(appointmentId) : undefined}
        onOpenConversation={openConversationAction(appt.conversationId, canOpenInbox, onOpenConversation)}
        humanUndo={humanUndo}
        onUndoHumanConfirm={() => void doUndoHuman()}
      />
      {rescheduling && (
        <BookingSheet
          organizationId={organizationId}
          open
          onClose={() => setRescheduling(false)}
          onOpenConversation={onOpenConversation && canOpenInbox ? onOpenConversation : undefined}
          onOpenAppointment={onOpenAppointment}
          who={{ contactId: appt.contactId, leadId: appt.leadId, conversationId: appt.conversationId, name: clientLabel(who) }}
          reschedule={{ appointmentId, serviceId: appt.serviceId, variantKey: appt.variantKey, startTime: appt.startTime, resourceIds: appt.resources.map((r) => r.resourceId), inParty: Boolean(appt.partyKey), party: data.party }}
          onDone={(info) => {
            // O agendamento antigo fica "Remarcado": abre o NOVO (a pessoa quer ver o horário que acabou de marcar).
            if (info.newAppointmentId && onOpenAppointment) onOpenAppointment(info.newAppointmentId as Id<"schedAppointments">);
          }}
        />
      )}
      {rebooking && (
        <BookingSheet
          organizationId={organizationId}
          open
          onClose={() => setRebooking(false)}
          onDone={() => setRebooking(false)}
          fromAppointmentId={appointmentId}
          who={{ contactId: appt.contactId, leadId: appt.leadId, conversationId: appt.conversationId, guestName: appt.guestName, name: clientLabel(who) }}
          initialService={{ serviceId: appt.serviceId, variantKey: appt.variantKey }}
        />
      )}
      <div className="space-y-3 px-4 pb-4">
        <CustomerNoticeHistory rows={noticeRows} tz={tz} onOpenConversation={openConversationAction(appt.conversationId, canOpenInbox, onOpenConversation)} />
        <ReminderHistory rows={reminderRows} tz={tz} onOpenConversation={openConversationAction(appt.conversationId, canOpenInbox, onOpenConversation)} />
      </div>
      <CancelDialog open={cancelOpen} busy={busy} summary={appointmentSummary(appt, tz)} notice={noticePlan} onClose={() => setCancelOpen(false)} onConfirm={(reason, notify) => void confirmCancel(reason, notify)} />
      {noticeGate.dialog}
      {undoGate.dialog}
      {swapOpen && (
        <SwapDialog
          tz={tz}
          current={appt.resources.map((r) => ({ resourceId: r.resourceId, role: r.role, name: r.name }))}
          resources={(config?.resources ?? []).filter((r) => r.active).map((r) => ({ _id: r._id, name: r.name, kind: r.kind }))}
          onClose={() => setSwapOpen(false)}
          onApply={async (resourceIds, force) => {
            await reassign({ organizationId, appointmentId, resourceIds, ...(force ? { force } : {}) });
            toast.success(t.toast.swapped);
          }}
        />
      )}
    </>
  );
}

export function CancelDialog({
  open,
  busy,
  onClose,
  onConfirm,
  notice,
  summary,
}: {
  open: boolean;
  busy: boolean;
  /** "Cliente · serviço · dia hora" (`appointmentSummary`): a pessoa vê QUAL horário cancela. Ausente = sem a linha. */
  summary?: string;
  onClose: () => void;
  /** `notifyCustomer` só vai `false` quando a pessoa marca "Não avisar desta vez". */
  onConfirm: (reason: string, notifyCustomer?: false) => void;
  /** Item 8: "o cliente seria avisado?" (`getCustomerNoticePlan`). `undefined` = carregando (confirmar desabilitado); `null` = sem linha. */
  notice: CustomerNoticePlanView | null | undefined;
}) {
  const [reason, setReason] = useState("");
  const [skipNotice, setSkipNotice] = useState(false);
  // "Não avisar desta vez" vale só para esta abertura da folha.
  useEffect(() => {
    if (!open) setSkipNotice(false);
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} title={t.cancel.title}>
      <div className="space-y-4">
        {summary && <p className="text-sm font-medium text-text-primary">{summary}</p>}
        <p className="text-sm text-text-secondary">{t.cancel.hint}</p>
        <Textarea label={t.cancel.reason} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        <CustomerNoticeLine notice={notice} skip={skipNotice} onSkipChange={setSkipNotice} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="secondary" className="sm:flex-1" onClick={onClose}>
            {t.cancel.keep}
          </Button>
          <Button
            type="button"
            variant="danger"
            className="sm:flex-1"
            loading={busy}
            disabled={noticeBlocksConfirm(notice)}
            onClick={() => (notifyArgs(notice, skipNotice).notifyCustomer === false ? onConfirm(reason, false) : onConfirm(reason))}
          >
            {t.cancel.confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

interface SwapDialogProps {
  tz: string;
  current: Array<{ resourceId: Id<"schedResources">; role: string; name: string }>;
  resources: Array<{ _id: Id<"schedResources">; name: string; kind: string }>;
  onClose: () => void;
  onApply: (resourceIds: Id<"schedResources">[], force?: string[]) => Promise<void>;
}

/** Troca cada recurso alocado por outro do MESMO tipo; avisos do servidor passam pelo `RuleWarningsDialog`. */
function SwapDialog({ tz, current, resources, onClose, onApply }: SwapDialogProps) {
  const kindOf = useMemo(() => new Map(resources.map((r) => [r._id as string, r.kind])), [resources]);
  const [picked, setPicked] = useState<string[]>(() => current.map((c) => c.resourceId));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ViolationView[] | null>(null);
  const names = useMemo(() => new Map(resources.map((r) => [r._id as string, r.name])), [resources]);

  const apply = async (force?: string[]) => {
    setBusy(true);
    try {
      await onApply(picked as Id<"schedResources">[], force);
      setFailure(null);
      onClose();
    } catch (e) {
      const rules = parseSchedRulesError(e);
      if (rules) setFailure(rules.violations);
      else toast.error(mutationErrorMessage(e, t.toast.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal open onClose={onClose} title={t.swap.title}>
        <div className="space-y-4">
          {current.map((c, i) => {
            const kind = kindOf.get(c.resourceId);
            const options = resources.filter((r) => r.kind === kind);
            return (
              <Select
                key={`${c.resourceId}:${i}`}
                label={c.role || VOCAB.scheduling.resource.any.title}
                value={picked[i]}
                onValueChange={(v) => setPicked((p) => p.map((x, j) => (j === i ? v : x)))}
                options={options.length > 0 ? options.map((r) => ({ value: r._id, label: r.name })) : [{ value: c.resourceId, label: c.name }]}
              />
            );
          })}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="secondary" className="sm:flex-1" onClick={onClose}>
              {t.swap.keep}
            </Button>
            <Button type="button" className="sm:flex-1" loading={busy} onClick={() => void apply()}>
              {t.swap.confirm}
            </Button>
          </div>
        </div>
      </Modal>
      <RuleWarningsDialog
        open={failure !== null}
        violations={failure ?? []}
        alternatives={[]}
        resourceNames={names}
        tz={tz}
        busy={busy}
        onForce={(codes) => void apply(codes)}
        onPickAlternative={() => setFailure(null)}
        onClose={() => setFailure(null)}
      />
    </>
  );
}
