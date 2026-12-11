import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SectionCard } from "@/components/ui/SectionCard";
import { Switch } from "@/components/ui/Switch";
import { mutationErrorMessage } from "@/lib/errors";

type EventKey = "rescheduled" | "cancelled" | "approved" | "declined" | "expired";
type Events = Record<EventKey, boolean>;

const EVENTS: Array<{ key: EventKey; label: string; hint: string }> = [
  { key: "rescheduled", label: "Quando a equipe remarca", hint: "Diz o horário antigo e o novo." },
  { key: "cancelled", label: "Quando a equipe cancela", hint: "O motivo que você escreve nunca vai ao cliente." },
  { key: "approved", label: "Quando a equipe aprova um pedido", hint: "Pedido que aguardava aprovação." },
  { key: "declined", label: "Quando a equipe recusa um pedido", hint: "Recusar um pedido que aguardava aprovação." },
  { key: "expired", label: "Pedido que venceu sem resposta", hint: "Só quando o pedido vence pelo prazo de resposta." },
];
/** Só vale com o prazo do pedido ligado (`approval.holdHours`): sem prazo, nenhum pedido vence por tempo. */
const EXPIRED_NEEDS_DEADLINE = "Vale quando o prazo do pedido está ligado.";

interface CustomerNoticeCardProps {
  organizationId: Id<"organizations">;
  now: number;
  canManage: boolean;
  /** `settings.customerNotices` do `getConfig` (ausente = sem acesso à automação). */
  value: { enabled: boolean; ack?: { by: string; at: number } } & Omit<Events, "expired"> & { expired?: boolean };
  /** `settings.approval.holdHours` (ausente ou 0 = sem prazo para o pedido). */
  holdHours?: number;
}

/**
 * Item 8: "Avisar o cliente quando a equipe mudar o horário". Desligado em toda org até uma pessoa com `agenda: manage`
 * ligar AQUI (o primeiro "ligar" grava o aceite, auditado). Salva sozinho (fora da barra de salvar do painel).
 */
export function CustomerNoticeCard({ organizationId, now, canManage, value, holdHours }: CustomerNoticeCardProps) {
  const updateSettings = useMutation(api.schedulingConfig.updateSettings);
  const preview = useQuery(api.schedulingCustomerNotices.previewNoticeTexts, canManage ? { organizationId, now } : "skip");
  const [localEvents, setLocalEvents] = useState<Events | null>(null);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const events: Events = localEvents ?? { rescheduled: value.rescheduled, cancelled: value.cancelled, approved: value.approved, declined: value.declined, expired: value.expired ?? false };
  const disabled = saving || !canManage;

  const save = async (patch: Partial<Events> & { enabled?: boolean }, ok: string) => {
    setSaving(true);
    try {
      await updateSettings({ organizationId, patch: { customerNotices: patch } });
      setLocalEvents(null);
      toast.success(ok);
    } catch (e) {
      toast.error(mutationErrorMessage(e, "Não foi possível salvar."));
    } finally {
      setSaving(false);
    }
  };

  const toggleEvent = (key: EventKey, on: boolean) => {
    const next = { ...events, [key]: on };
    // Desligado: só guarda a escolha (vai junto quando ligar). Ligado: salva na hora.
    if (!value.enabled) setLocalEvents(next);
    else void save({ [key]: on }, "Alterações salvas");
  };

  const onSwitch = (on: boolean) => {
    if (!on) return void save({ enabled: false }, "Aviso ao cliente desligado");
    if (!value.ack) return setAsking(true);
    void save({ enabled: true, ...events }, "Aviso ao cliente ligado");
  };

  return (
    <SectionCard
      title="Avisar o cliente quando a equipe mudar o horário"
      description="Mensagem automática pelo WhatsApp, Instagram ou Messenger, na conversa que o cliente já tem com você. Mudanças feitas pelo próprio cliente ou pela IA normalmente não geram este aviso, porque o cliente já soube pela conversa. Se a IA remarcar ou cancelar e a resposta dela não chegar ao cliente, este aviso é enviado no lugar."
    >
      <div className="space-y-4">
        <Switch
          checked={value.enabled}
          onCheckedChange={onSwitch}
          disabled={disabled}
          label="Avisar o cliente automaticamente"
          description={value.enabled ? "Ligado: a cada mudança feita pela equipe (ou pela IA, quando a resposta dela não chega), o cliente recebe a mensagem." : "Desligado: nada é enviado ao cliente."}
        />
        {!canManage && <p className="text-caption text-text-muted">Só quem administra a agenda altera isto.</p>}

        <fieldset className="space-y-1" disabled={disabled}>
          <legend className="mb-1 text-sm font-medium text-text-primary">Em quais casos</legend>
          {!value.enabled && <p className="mb-1 text-caption text-text-muted">Valem depois de ligar o aviso.</p>}
          {EVENTS.map((ev) => {
            const needsDeadline = ev.key === "expired" && !(holdHours && holdHours > 0);
            return (
            <Checkbox
              key={ev.key}
              id={`customer-notice-${ev.key}`}
              label={ev.label}
              description={needsDeadline ? EXPIRED_NEEDS_DEADLINE : ev.hint}
              checked={events[ev.key]}
              disabled={disabled || needsDeadline}
              onChange={(e) => toggleEvent(ev.key, e.target.checked)}
              containerClassName="flex min-h-11 w-full items-center py-1"
            />
            );
          })}
        </fieldset>

        <div className="space-y-2 rounded-card border border-border bg-surface-sunken p-3">
          <p className="text-sm font-medium text-text-primary">Como a mensagem chega ao cliente</p>
          <p className="text-xs text-text-muted">Exemplo com um serviço seu. Nunca vai o nome do profissional, a sala, o preço nem o motivo.</p>
          {preview === undefined ? (
            <p className="text-sm text-text-muted">Carregando…</p>
          ) : preview === null ? null : (
            <ul className="space-y-2">
              {EVENTS.map((ev) => (
                <li key={`pv:${ev.key}`} className="text-sm text-text-secondary">
                  <span className="font-medium text-text-primary">{ev.label}: </span>
                  {preview[ev.key]}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-text-muted">Se a IA remarcar ou cancelar e a resposta dela não chegar ao cliente, vai a mesma mensagem de remarcação ou de cancelamento, alguns minutos depois.</p>
        </div>

        <p className="text-xs text-text-muted">Desfazer uma mudança logo depois de fazê-la não avisa o cliente: se a mensagem ainda não saiu, ela é cancelada.</p>
        <p className="text-xs text-text-muted">
          Por integração (API ou MCP) o cliente só é avisado quando a chamada manda notifyCustomer: true; sem isso, nada é enviado. Marcar um horário novo e fechar uma sala também não avisam o cliente.
        </p>
      </div>

      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          void save({ enabled: true, ...events }, "Aviso ao cliente ligado");
        }}
        title="Ligar o aviso automático ao cliente?"
        description="A partir de agora, quando alguém da equipe remarcar, cancelar, aprovar ou recusar um horário, o cliente recebe uma mensagem automática na conversa que já tem com você. Se a IA remarcar ou cancelar a pedido do cliente e a resposta dela não chegar a ele, a mesma mensagem é enviada no lugar. Quem ligou e quando fica registrado. Dá para desligar quando quiser."
        confirmLabel="Ligar o aviso"
        cancelLabel="Voltar"
      />
    </SectionCard>
  );
}
