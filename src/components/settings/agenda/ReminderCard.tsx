import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SectionCard } from "@/components/ui/SectionCard";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { mutationErrorMessage } from "@/lib/errors";
import { defineCopy } from "@/i18n/defineCopy";

interface ReminderCardProps {
  organizationId: Id<"organizations">;
  now: number;
  canManage: boolean;
  /** `settings.reminders` do `getConfig` (ausente = sem acesso à automação). */
  value: { enabled: boolean; ack?: { by: string; at: number }; dayBefore: boolean; dayBeforeAtMin: number; hoursBefore?: number; confirmByReply?: boolean };
}

const HOUR_OPTIONS = defineCopy(() => [
  { value: "", label: t`Desligado` },
  ...[2, 3, 4, 6, 8, 12].map((h) => ({ value: String(h), label: t`${h} horas antes` })),
]);
/** Véspera só entre 08:00 e 20:00: o lembrete nunca sai fora de 08:00-21:00. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
const AT_OPTIONS = Array.from({ length: 13 }, (_, i) => i + 8).map((h) => ({ value: String(h * 60), label: `${String(h).padStart(2, "0")}:00` }));

/**
 * Lembrete ao cliente antes do horário. Desligado em toda org até uma pessoa com `agenda: manage` ligar AQUI (o primeiro
 * "ligar" grava o aceite PRÓPRIO do lembrete, auditado). Só pelo WhatsApp conectado por QR code. Salva sozinho.
 */
export function ReminderCard({ organizationId, now, canManage, value }: ReminderCardProps) {
  const updateSettings = useMutation(api.schedulingConfig.updateSettings);
  const preview = useQuery(api.schedulingReminders.previewReminderTexts, canManage ? { organizationId, now } : "skip");
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const disabled = saving || !canManage;

  const save = async (patch: { enabled?: boolean; dayBefore?: boolean; dayBeforeAtMin?: number; hoursBefore?: number | null }, ok: string, remindersAck?: boolean) => {
    setSaving(true);
    try {
      await updateSettings({ organizationId, patch: { reminders: patch }, ...(remindersAck ? { remindersAck: true } : {}) });
      toast.success(ok);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar.`));
    } finally {
      setSaving(false);
    }
  };

  const onSwitch = (on: boolean) => {
    if (!on) return void save({ enabled: false }, t`Lembrete ao cliente desligado`);
    if (!value.ack) return setAsking(true);
    void save({ enabled: true }, t`Lembrete ao cliente ligado`);
  };

  return (
    <SectionCard
      title={t`Lembrar o cliente antes do horário`}
      description={t`Mensagem automática pelo WhatsApp conectado por QR code, na conversa que o cliente já tem com você. Não sai pela API oficial do WhatsApp, Instagram nem Messenger.`}
    >
      <div className="space-y-4">
        <Switch
          checked={value.enabled}
          onCheckedChange={onSwitch}
          disabled={disabled}
          label={t`Lembrar o cliente automaticamente`}
          description={value.enabled ? t`Ligado: o cliente recebe o lembrete dos horários marcados ou confirmados.` : t`Desligado: nada é enviado ao cliente.`}
        />
        {!canManage && <p className="text-caption text-text-muted"><Trans>Só quem administra a agenda altera isto.</Trans></p>}

        <div className="space-y-3">
          <Switch
            checked={value.dayBefore}
            onCheckedChange={(on) => void save({ dayBefore: on }, t`Alterações salvas`)}
            disabled={disabled}
            label={t`Lembrete na véspera`}
            description={t`Um lembrete no dia anterior ao horário, no fuso da sua organização.`}
          />
          {value.dayBefore && (
            <Select
              id="reminder-day-before-at"
              label={t`Hora do lembrete da véspera`}
              value={String(value.dayBeforeAtMin - (value.dayBeforeAtMin % 60))}
              onValueChange={(val) => void save({ dayBeforeAtMin: Number(val) }, t`Alterações salvas`)}
              options={AT_OPTIONS}
              disabled={disabled}
              hint={t`Entre 08:00 e 20:00. Sai a partir da hora que você escolher (até cerca de uma hora depois). Horário marcado depois dessa hora não recebe o lembrete da véspera.`}
            />
          )}
          <Select
            id="reminder-hours-before"
            label={t`Lembrete algumas horas antes`}
            value={value.hoursBefore === undefined ? "" : String(value.hoursBefore)}
            onValueChange={(val) => void save({ hoursBefore: val === "" ? null : Number(val) }, t`Alterações salvas`)}
            options={HOUR_OPTIONS}
            disabled={disabled}
            hint={t`De 2 a 12 horas. Se a véspera já foi enviada, este só sai no dia do atendimento. Fora de 08:00-21:00 sai na última passada antes das 21:00 da véspera.`}
          />
        </div>

        <div className="space-y-2 rounded-card border border-border bg-surface-sunken p-3">
          <p className="text-sm font-medium text-text-primary"><Trans>Como a mensagem chega ao cliente</Trans></p>
          <p className="text-xs text-text-muted">
            {value.confirmByReply
              ? <Trans>Exemplo com um serviço seu. Nunca vai o nome do profissional, a sala nem o preço. Se o cliente responder SIM ao lembrete que pede confirmação, a presença fica confirmada sozinha; outras respostas ficam com a equipe ou a IA.</Trans>
              : <Trans>Exemplo com um serviço seu. Nunca vai o nome do profissional, a sala nem o preço. O cliente pode responder e a equipe ou a IA cuidam da resposta.</Trans>}
          </p>
          {value.confirmByReply && <p className="text-xs font-medium text-text-secondary"><Trans>Confirmação de presença por resposta: em teste</Trans></p>}
          {preview === undefined ? (
            <p className="text-sm text-text-muted"><Trans>Carregando…</Trans></p>
          ) : preview === null ? null : (
            <ul className="space-y-2">
              <li className="text-sm text-text-secondary"><span className="font-medium text-text-primary"><Trans>Véspera: </Trans></span>{preview.dayBefore}</li>
              <li className="text-sm text-text-secondary"><span className="font-medium text-text-primary"><Trans>Horas antes: </Trans></span>{preview.hoursBefore}</li>
            </ul>
          )}
        </div>

        <p className="text-xs text-text-muted"><Trans>Só recebe quem tem conversa de WhatsApp pelo QR code, não pediu para parar e não está marcado como não cliente. Pedidos aguardando aprovação, cancelados e sem lugar não são lembrados.</Trans></p>
      </div>

      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          void save({ enabled: true }, t`Lembrete ao cliente ligado`, true);
        }}
        title={t`Ligar o lembrete automático ao cliente?`}
        description={t`A partir de agora, clientes com horário marcado recebem um lembrete automático pelo WhatsApp conectado por QR code, entre 08:00 e 21:00, sem ninguém da equipe enviar. Nada é enviado retroativamente: só valem os horários cujo momento de lembrete ainda não passou. Quem ligou e quando fica registrado. Dá para desligar quando quiser.`}
        confirmLabel={t`Ligar o lembrete`}
        cancelLabel={t`Voltar`}
      />
    </SectionCard>
  );
}
