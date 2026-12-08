import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useConvex, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import {
  noticeNeedsConfirm,
  notifyArgs,
  undoNoticeText,
  undoNoticeWarning,
  type CustomerNoticePlanView,
  type CustomerNoticeRowView,
  type NoticeEvent,
  type UndoNoticeStateView,
} from "@/lib/customerNoticeUi";
import { CustomerNoticeLine } from "./CustomerNoticeLine";

export type NoticeAction = "reschedule" | "cancel" | "approve" | "decline";
export type NotifyArg = { notifyCustomer?: false };

/**
 * Plano do aviso ao cliente de UMA ação (`getCustomerNoticePlan`). `undefined` = carregando (o botão de confirmar
 * espera); `null` = sem plano (sem acesso/módulo desligado: nada aparece). O relógio é congelado enquanto a folha
 * está aberta: um `now` que muda a cada minuto refaria a busca e piscaria o botão.
 */
export function useNoticePlan(organizationId: Id<"organizations">, appointmentId: Id<"schedAppointments"> | null, action: NoticeAction): CustomerNoticePlanView | null | undefined {
  const now = useMemo(() => Date.now(), [appointmentId, action]); // eslint-disable-line react-hooks/exhaustive-deps
  return useQuery(api.schedulingCustomerNotices.getCustomerNoticePlan, appointmentId ? { organizationId, appointmentId, action, now } : "skip") as CustomerNoticePlanView | null | undefined;
}

export interface NoticeRequest {
  appointmentId: Id<"schedAppointments">;
  action: Extract<NoticeAction, "approve" | "decline" | "cancel" | "reschedule">;
  title: string;
  confirmLabel: string;
  danger?: boolean;
  /** Faz a ação (a mutation com o toast). Recebe `{ notifyCustomer: false }` só quando a pessoa marcou "Não avisar desta vez". */
  perform: (extra: NotifyArg) => Promise<unknown>;
}

/**
 * Ação de 1 toque que pode avisar o cliente (aprovar/recusar na fila e no painel, escolher horário num conflito).
 * `request` pergunta ao servidor se o cliente SERIA avisado: se sim, abre uma confirmação compacta com a linha e
 * "Não avisar desta vez"; se não (recurso desligado, motivo, sem acesso ao plano), executa direto, como sempre.
 */
export function useNoticeGate(organizationId: Id<"organizations">): { request: (r: NoticeRequest) => Promise<void>; dialog: ReactNode; checking: boolean } {
  const convex = useConvex();
  const [pending, setPending] = useState<{ req: NoticeRequest; plan: CustomerNoticePlanView } | null>(null);
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);

  const request = useCallback(
    async (req: NoticeRequest) => {
      if (checkingRef.current) return;
      checkingRef.current = true;
      setChecking(true);
      let plan: CustomerNoticePlanView | null = null;
      try {
        plan = (await convex.query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId, appointmentId: req.appointmentId, action: req.action, now: Date.now() })) as CustomerNoticePlanView | null;
      } catch {
        plan = null; // sem plano: o servidor continua decidindo; não trava a ação
      }
      try {
        if (noticeNeedsConfirm(plan)) setPending({ req, plan: plan as CustomerNoticePlanView });
        else await req.perform({});
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
    },
    [convex, organizationId]
  );

  const dialog = pending ? <NoticeConfirmDialog key={`${pending.req.appointmentId}:${pending.req.action}`} pending={pending} onClose={() => setPending(null)} /> : null;
  return { request, dialog, checking };
}

function NoticeConfirmDialog({ pending, onClose }: { pending: { req: NoticeRequest; plan: CustomerNoticePlanView }; onClose: () => void }) {
  const { req, plan } = pending;
  const [skip, setSkip] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await req.perform(notifyArgs(plan, skip));
    } finally {
      setBusy(false);
      onClose();
    }
  };
  return (
    <Modal open onClose={() => !busy && onClose()} title={req.title}>
      <div className="space-y-4">
        <CustomerNoticeLine notice={plan} skip={skip} onSkipChange={setSkip} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="secondary" className="sm:flex-1" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button type="button" variant={req.danger ? "danger" : "primary"} className="sm:flex-1" loading={busy} onClick={() => void confirm()}>
            {req.confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export interface UndoNoticeRequest {
  appointmentId: Id<"schedAppointments">;
  /** Avisos que este "Desfazer" desfaz (`undoNoticeEvents(status)` ou o evento da ação, ex.: remarcação). */
  events: readonly NoticeEvent[];
  perform: () => Promise<unknown> | void;
}

/**
 * "Desfazer" depois de uma ação que avisa o cliente: se o aviso daquele ato já saiu, diz que desfazer não avisa de
 * novo (com "Abrir conversa"); se ainda não saiu (os 10 s), diz que será cancelado. Sem aviso envolvido: desfaz direto.
 */
export function useUndoNoticeGate(
  organizationId: Id<"organizations">,
  onOpenConversation?: (conversationId: string) => void,
  /** "toast": para quem fecha a folha antes do "Desfazer" (o diálogo desmontaria junto): o aviso vira um toast com a confirmação. */
  mode: "dialog" | "toast" = "dialog"
): { request: (r: UndoNoticeRequest) => Promise<void>; dialog: ReactNode } {
  const convex = useConvex();
  const [pending, setPending] = useState<{ req: UndoNoticeRequest; text: string; conversationId?: string } | null>(null);

  const request = useCallback(
    async (req: UndoNoticeRequest) => {
      let state: UndoNoticeStateView | undefined;
      let rows: CustomerNoticeRowView[] | null = null;
      // Falha na leitura nunca trava o desfazer: segue sem o aviso.
      try {
        state = (await convex.query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId, appointmentId: req.appointmentId })) as UndoNoticeStateView;
      } catch {
        state = undefined;
      }
      if (!state?.customerAlreadyNotified && req.events.length > 0) {
        try {
          rows = (await convex.query(api.schedulingCustomerNotices.listForAppointment, { organizationId, appointmentId: req.appointmentId })) as CustomerNoticeRowView[];
        } catch {
          rows = null;
        }
      }
      const warning = undoNoticeWarning(state, rows, req.events);
      if (!warning) return void (await req.perform());
      const conversationId = warning.kind === "sent" ? warning.conversationId : undefined;
      if (mode === "toast") {
        toast.warning(undoNoticeText(warning), {
          duration: 15_000,
          action: { label: "Desfazer mesmo assim", onClick: () => void req.perform() },
          ...(conversationId && onOpenConversation ? { cancel: { label: "Abrir conversa", onClick: () => onOpenConversation(conversationId) } } : {}),
        });
        return;
      }
      setPending({ req, text: undoNoticeText(warning), conversationId });
    },
    [convex, organizationId, mode, onOpenConversation]
  );

  const dialog = pending ? (
    <UndoNoticeDialog
      text={pending.text}
      conversationId={pending.conversationId}
      onOpenConversation={onOpenConversation}
      onCancel={() => setPending(null)}
      onConfirm={async () => {
        const req = pending.req;
        setPending(null);
        await req.perform();
      }}
    />
  ) : null;
  return { request, dialog };
}

export function UndoNoticeDialog({
  text,
  conversationId,
  onOpenConversation,
  onCancel,
  onConfirm,
}: {
  text: string;
  conversationId?: string;
  onOpenConversation?: (conversationId: string) => void;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onCancel} title="Desfazer">
      <div className="space-y-4">
        <p className="text-sm text-text-secondary">{text}</p>
        {conversationId && onOpenConversation && (
          <Button type="button" variant="ghost" className="w-full sm:w-auto" onClick={() => {
              onOpenConversation(conversationId);
              onCancel();
            }}
          >
            Abrir conversa
          </Button>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="secondary" className="sm:flex-1" disabled={busy} onClick={onCancel}>
            Voltar
          </Button>
          <Button
            type="button"
            className="sm:flex-1"
            loading={busy}
            onClick={() => {
              setBusy(true);
              void Promise.resolve(onConfirm());
            }}
          >
            Desfazer
          </Button>
        </div>
      </div>
    </Modal>
  );
}
