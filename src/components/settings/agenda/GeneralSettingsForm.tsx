import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { AI_AND_LINK_CAN, AI_AND_LINK_TEXT } from "@/lib/agendaClientSelfService";
import { Globe } from "lucide-react";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { APPROVAL_HOLD_HOURS_LIMITS, DEPOSIT_HOLD_MIN_LIMITS, SUGGESTED_DEPOSIT_HOLD_MIN, GRID_MINUTES_OPTIONS, SUGGESTED_APPROVAL_HOLD_HOURS } from "../../../../convex/lib/schedConstants";
import { stageChoiceGroups, type GeneralErrors, type GeneralForm, type StageOption } from "@/lib/agendaConfigForms";
import { TAB_ROUTES } from "@/lib/routes";
import { NoticeField } from "./NoticeField";
import { SwitchRow } from "./SwitchRow";

interface GeneralSettingsFormProps {
  value: GeneralForm;
  onChange: (next: GeneralForm) => void;
  errors?: GeneralErrors;
  disabled?: boolean;
  services: Array<{ _id: string; name: string }>;
  boards: Array<{ _id: string; name: string; stages: StageOption[] }>;
  timezoneLabel: string;
}

/** Ajustes gerais da Agenda (controlado, sem Convex). */
export function GeneralSettingsForm({ value, onChange, errors = {}, disabled, services, boards, timezoneLabel }: GeneralSettingsFormProps) {
  const set = (patch: Partial<GeneralForm>) => onChange({ ...value, ...patch });
  const groups = (selected: string) => stageChoiceGroups(boards, [selected]);
  const holdMin = APPROVAL_HOLD_HOURS_LIMITS.min;
  const holdMax = APPROVAL_HOLD_HOURS_LIMITS.max;
  const { min: sinalMin, max: sinalMax } = DEPOSIT_HOLD_MIN_LIMITS;
  const holdSuggested = SUGGESTED_APPROVAL_HOLD_HOURS;
  const stageSelect = (label: string, hint: string, key: "onScheduledStageId" | "onCompletedStageId" | "onNoShowStageId") => (
    <FormField label={label} hint={hint}>
      {(aria) => (
        <Select {...aria} value={value[key]} disabled={disabled} onValueChange={(v) => set({ [key]: v } as Partial<GeneralForm>)} options={[{ value: "", label: t`Não mover` }]} groups={groups(value[key])} />
      )}
    </FormField>
  );
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <p className="text-sm font-medium text-text-primary"><Trans>Horários oferecidos</Trans></p>
        <FormField label={t`De quanto em quanto tempo`} hint={t`Os horários livres aparecem neste passo, por exemplo de 30 em 30 minutos.`} error={errors.gridMinutes}>
          {(aria) => (
            <Select {...aria} value={value.gridMinutes} disabled={disabled} onValueChange={(gridMinutes) => set({ gridMinutes })} options={GRID_MINUTES_OPTIONS.map((m) => ({ value: String(m), label: t`${m} minutos` }))} />
          )}
        </FormField>
        <NoticeField label={t`Antecedência mínima`} hint={t`Quanto tempo antes ${AI_AND_LINK_TEXT} ${AI_AND_LINK_CAN} marcar. A equipe pode marcar a qualquer hora.`} value={value.minNotice} error={errors.minNotice} disabled={disabled} onChange={(minNotice) => set({ minNotice })} />
        <FormField label={t`Até quantos dias à frente`} hint={t`Quão longe no futuro dá para marcar.`} error={errors.maxAdvanceDays}>
          {(aria) => <Input {...aria} type="number" inputMode="numeric" min={1} max={730} value={value.maxAdvanceDays} disabled={disabled} onChange={(e) => set({ maxAdvanceDays: e.target.value })} />}
        </FormField>
        <p className="flex items-start gap-2 rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
          <Globe size={16} className="mt-0.5 shrink-0 text-brand-500" aria-hidden="true" />
          <span>
            {/* Link em linha própria: dentro da frase tinha 17 px de altura; aqui tem 44 px de toque. */}
            <Trans>
              Os horários seguem o fuso da empresa: <strong>{timezoneLabel}</strong>. Para mudar, vá em:
              <Link className="flex min-h-11 w-fit items-center font-medium text-brand-500 underline" to={`${TAB_ROUTES.settings}?secao=general`}>Configurações › Dados da empresa</Link>
              Não dá para trocar o fuso enquanto houver horários marcados no futuro.
            </Trans>
          </span>
        </p>
      </section>

      <section className="space-y-3">
        <p className="text-sm font-medium text-text-primary"><Trans>Marcação pela equipe</Trans></p>
        <SwitchRow
          title={t`Marcação rápida`}
          description={t`Tocar num horário vazio da grade abre uma folha curta: basta o nome, com sinal pago e observação opcionais. Também marca em horário que já passou e lista quem ficou sem contato ligado.`}
          checked={value.quickBooking}
          disabled={disabled}
          onChange={(quickBooking) => set({ quickBooking })}
        />
      </section>

      <section className="space-y-3">
        <p className="text-sm font-medium text-text-primary"><Trans>Confirmações pelo WhatsApp</Trans></p>
        <FormField label={t`Serviço padrão`} hint={t`Usado quando a confirmação do cliente não diz qual serviço é.`}>
          {(aria) => (
            <Select {...aria} value={value.defaultServiceId} disabled={disabled} onValueChange={(defaultServiceId) => set({ defaultServiceId })} options={[{ value: "", label: t`Nenhum` }, ...services.map((s) => ({ value: s._id, label: s.name }))]} />
          )}
        </FormField>
      </section>

      <section className="space-y-3">
        <div>
          <p className="text-sm font-medium text-text-primary"><Trans>Etapa do funil</Trans></p>
          <p className="text-sm text-text-muted"><Trans>Mova o lead de etapa sozinho. Etapas de perda não aparecem: elas pedem um motivo.</Trans></p>
        </div>
        {stageSelect(t`Ao marcar um horário`, t`O lead vai para esta etapa quando o horário é marcado.`, "onScheduledStageId")}
        {stageSelect(t`Ao atender`, t`Quando o atendimento é concluído.`, "onCompletedStageId")}
        {stageSelect(t`Quando o cliente faltar`, t`Quando o horário é marcado como falta.`, "onNoShowStageId")}
      </section>

      <section className="space-y-3">
        <div>
          <p className="text-sm font-medium text-text-primary"><Trans>Pedidos aguardando aprovação</Trans></p>
          <p className="text-sm text-text-muted"><Trans>Pedidos da IA e do link ficam segurando o horário até a equipe decidir. Defina até quando.</Trans></p>
        </div>
        <FormField label={t`Pedido sem resposta`} hint={t`Ao vencer, o horário volta a ficar livre e a equipe é avisada. O pedido continua na fila de pendências para recusar ou marcar de novo.`}>
          {(aria) => (
            <Select
              {...aria}
              value={value.holdMode}
              disabled={disabled}
              onValueChange={(mode) => set({ holdMode: mode === "on" ? "on" : "off", ...(mode === "on" && value.holdHours === "" ? { holdHours: String(SUGGESTED_APPROVAL_HOLD_HOURS) } : {}) })}
              options={[
                { value: "off", label: t`Vence só quando o horário passar` },
                { value: "on", label: t`Vence depois de um prazo` },
              ]}
            />
          )}
        </FormField>
        {value.holdMode === "on" && (
          <FormField label={t`Pedido sem resposta vence depois de (horas) e libera o horário`} hint={t`De ${holdMin} a ${holdMax} horas. Sugestão: ${holdSuggested}. Pedidos que já estavam aguardando contam o prazo a partir de quando você ligar.`} error={errors.holdHours}>
            {(aria) => <Input {...aria} type="number" inputMode="numeric" min={APPROVAL_HOLD_HOURS_LIMITS.min} max={APPROVAL_HOLD_HOURS_LIMITS.max} value={value.holdHours} disabled={disabled} onChange={(e) => set({ holdHours: e.target.value })} />}
          </FormField>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <p className="text-sm font-medium text-text-primary"><Trans>Sinal de quem vem pela primeira vez</Trans></p>
          <p className="text-sm text-text-muted"><Trans>Vale só para pedidos feitos pela IA. Cliente da casa e horários marcados pela equipe não entram.</Trans></p>
        </div>
        <SwitchRow
          title={t`Liberar a vaga sem o comprovante`}
          description={t`Se o cliente não enviar uma imagem ou um arquivo na conversa dentro do prazo, a vaga volta a ficar livre. Quem confere o pagamento é a equipe, ao aprovar.`}
          checked={value.depositMode === "on"}
          disabled={disabled}
          onChange={(on) => set({ depositMode: on ? "on" : "off", ...(on && value.depositHoldMin === "" ? { depositHoldMin: String(SUGGESTED_DEPOSIT_HOLD_MIN) } : {}) })}
        />
        {value.depositMode === "on" && (
          <>
            <FormField label={t`Segurar a vaga por quantos minutos`} hint={t`De ${sinalMin} a ${sinalMax} minutos, contados do pedido. Pedidos feitos antes de ligar não vencem por isto.`} error={errors.depositHoldMin}>
              {(aria) => <Input {...aria} type="number" inputMode="numeric" min={sinalMin} max={sinalMax} value={value.depositHoldMin} disabled={disabled} onChange={(e) => set({ depositHoldMin: e.target.value })} />}
            </FormField>
            <FormField label={t`Lembrar o cliente depois de quantos minutos`} hint={t`Vazio = sem lembrete. Só é enviado se o aviso automático ao cliente estiver ligado em Automação.`} error={errors.depositRemindMin}>
              {(aria) => <Input {...aria} type="number" inputMode="numeric" min={1} max={sinalMax} value={value.depositRemindMin} disabled={disabled} onChange={(e) => set({ depositRemindMin: e.target.value })} />}
            </FormField>
            <SwitchRow
              title={t`Aceitar a palavra do cliente`}
              description={t`A IA pergunta se a pessoa já foi atendida. Quem disser que sim não paga sinal e fica marcado como cliente da casa, mas a primeira visita continua passando pela sua aprovação se essa trava estiver ligada. Desligado: só conta a marca no contato ou um atendimento concluído.`}
              checked={value.depositTrust}
              disabled={disabled}
              onChange={(depositTrust) => set({ depositTrust })}
            />
          </>
        )}
      </section>

      <CollapsibleSection title={t`Atendimentos sem desfecho`}>
        <div className="space-y-4 pb-3">
          <p className="text-sm text-text-muted"><Trans>Depois do horário, o atendimento que ninguém marcou como atendido, falta ou cancelado vira pendência e a equipe recebe um aviso por dia.</Trans></p>
          <FormField label={t`Esperar quantos minutos depois do fim`} hint={t`De 30 a 720 minutos.`} error={errors.outcomeGraceMin}>
            {(aria) => <Input {...aria} type="number" inputMode="numeric" min={30} max={720} value={value.outcomeGraceMin} disabled={disabled} onChange={(e) => set({ outcomeGraceMin: e.target.value })} />}
          </FormField>
          <FormField label={t`Hora do aviso diário`} hint={t`De 0 a 23 (horário da empresa). Por exemplo, 8 para as 8h.`} error={errors.outcomeNoticeHour}>
            {(aria) => <Input {...aria} type="number" inputMode="numeric" min={0} max={23} value={value.outcomeNoticeHour} disabled={disabled} onChange={(e) => set({ outcomeNoticeHour: e.target.value })} />}
          </FormField>
        </div>
      </CollapsibleSection>
    </div>
  );
}
