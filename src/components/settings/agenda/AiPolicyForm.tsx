import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ChoiceCards } from "@/components/agenda/ChoiceCards";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { applyWizardAiChoice, autoAckText, type AiLevel, type AutomationForm, type HumanConfirmMode } from "@/lib/agendaAutomation";
import { VOCAB } from "@/lib/vocab";
import { AI_CANCEL_MIN_NOTICE_HOURS_LIMIT, MAX_AI_BOOKINGS_PER_ORG_PER_DAY_LIMIT } from "../../../../convex/lib/schedSettingsDefaults";

type AutoField = "book" | "reschedule" | "cancel";

interface AiPolicyFormProps {
  value: AutomationForm;
  onChange: (next: AutomationForm) => void;
  disabled?: boolean;
  errors?: { maxAiBookingsPerContactPerDay?: string; maxAiBookingsPerOrgPerDay?: string; cancelMinNoticeHours?: string };
  /** `wizard`: uma escolha só (não mexe / propõe / marca sozinha) e o interruptor das confirmações. */
  variant?: "panel" | "wizard";
  /**
   * Só no assistente: a IA da organização está ativa? `false` = só o interruptor das confirmações (que sem IA apenas
   * sugere) e a explicação com o atalho; `undefined`/`true` = tudo. As opções de IA só valem com a IA ligada.
   */
  aiActive?: boolean;
  /** Atalho para a configuração da IA (mostrado só no assistente sem IA ativa). */
  onOpenAiSettings?: () => void;
  /** "Você aceitou ... em 12/11/2026." (já montado; só aparece com aceite gravado). */
  ackNote?: string;
}

const LEVELS = (verb: string): Array<{ value: AiLevel; title: string; hint: string }> => [
  { value: "off", title: VOCAB.scheduling.onboarding.aiOptions.off, hint: `A IA não ${verb}.` },
  { value: "propose", title: VOCAB.scheduling.onboarding.aiOptions.propose, hint: "Ela escolhe o horário e você aprova antes de valer." },
  { value: "auto", title: VOCAB.scheduling.onboarding.aiOptions.auto, hint: "Vale na hora, sem passar por você." },
];

/** Remarcar: "propõe" é um PEDIDO de troca; o horário antigo continua valendo até a aprovação. */
const RESCHEDULE_LEVELS = LEVELS("remarca").map((o) =>
  o.value === "propose" ? { ...o, hint: "Ela pede a troca e você aprova; o horário antigo vale até lá." } : o,
);

/** Cancelar é sempre em duas fases: a IA pergunta ao cliente e só cancela depois que ele confirma. */
const CANCEL_LEVELS = [
  { value: "handoff" as const, title: "Chama a equipe", hint: "O cancelamento passa por uma pessoa." },
  { value: "auto" as const, title: "Cancela com a confirmação do cliente", hint: "A IA pergunta se ele confirma e só então cancela, sem passar por você." },
];

/** Enquanto as ferramentas de remarcar/cancelar estão em teste (`ai.changeToolsEnabled` desligado no servidor): o aviso mora junto da opção que afeta. */
const CHANGE_TOOLS_TEST_NOTE = {
  reschedule: "Em teste: por enquanto, quando o cliente pede para remarcar, a IA repassa para a equipe. Sua escolha fica salva e passa a valer quando a função for liberada.",
  cancel: "Em teste: por enquanto, quando o cliente pede para cancelar, a IA repassa para a equipe. Sua escolha fica salva e passa a valer quando a função for liberada.",
} as const;

const CONFIRM: Array<{ value: HumanConfirmMode; title: string; hint: string }> = [
  { value: "suggest", title: "Só sugerir (recomendado)", hint: "O sistema mostra a sugestão e você toca para marcar." },
  { value: "auto", title: "Marcar sozinho quando tiver certeza (experimental)", hint: "Experimental: pode marcar errado. Você é avisado e tem 24 h para Desfazer." },
  { value: "off", title: "Desligado", hint: "O sistema não interpreta suas mensagens." },
];

const INTERPRET_EXPLAIN =
  "Quando você escreve para o cliente “fechado, quinta às 10h”, o sistema entende o horário e sugere a marcação: você toca para marcar. Nada é marcado sozinho, a menos que você ligue a opção experimental.";
const AUTO_RISK =
  "Marcar sozinho é experimental: o sistema pode marcar errado (por exemplo, um horário que não era de atendimento). Você é avisado a cada marcação e pode desfazer em até 24 horas; nada é enviado ao cliente.";

const INTERPRET_EXPLAIN_NO_AI =
  "Quando você escreve para o cliente “fechado, quinta às 10h”, o sistema entende o horário e mostra a sugestão. Sem a IA ativa ele só sugere: você toca para marcar.";
const NO_AI_NOTE = "As opções de como a IA participa da agenda aparecem quando a IA da organização estiver ativa.";
const NO_AI_LINK = "Configurar a IA";

/** Política da IA por ação, com AVISO + ACEITE ao escolher "marca sozinha". Controlado, sem Convex. */
export function AiPolicyForm({ value, onChange, disabled, errors = {}, variant = "panel", ackNote, aiActive = true, onOpenAiSettings }: AiPolicyFormProps) {
  const [pending, setPending] = useState<{ next: AutomationForm } | null>(null);
  const switchId = useId();
  const set = (patch: Partial<AutomationForm>) => onChange({ ...value, ...patch });
  const needsAsk = (next: AutomationForm) => next.book === "auto" || next.reschedule === "auto" || next.cancel === "auto" ? !value.hasAck && !value.ackAcceptedNow : false;

  const pick = (field: AutoField, level: AiLevel | "handoff") => {
    const next = { ...value, [field]: level } as AutomationForm;
    if (level === "auto" && needsAsk(next)) setPending({ next });
    else onChange(next);
  };
  const pickWizard = (level: AiLevel) => {
    const next = applyWizardAiChoice(value, level);
    if (level === "auto" && needsAsk(next)) setPending({ next });
    else onChange(next);
  };
  const confirmAck = () => {
    if (pending) onChange({ ...pending.next, ackAcceptedNow: true });
    setPending(null);
  };

  const interpret =
    variant === "wizard" ? (
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-primary">{VOCAB.scheduling.onboarding.understandConfirmations}</p>
          <p className="mt-0.5 text-sm text-text-muted">{aiActive ? INTERPRET_EXPLAIN : INTERPRET_EXPLAIN_NO_AI}</p>
        </div>
        <Switch
          checked={value.humanConfirmMode !== "off"}
          onCheckedChange={(on) => set({ humanConfirmMode: on ? "suggest" : "off" })}
          label="Interpretar minhas confirmações pelo WhatsApp"
          hideLabel
          disabled={disabled}
        />
      </div>
    ) : (
      <div className="space-y-2">
        <p className="text-sm font-medium text-text-primary">Interpretar minhas confirmações pelo WhatsApp</p>
        <p className="text-sm text-text-muted">{INTERPRET_EXPLAIN}</p>
        <ChoiceCards label="Interpretar minhas confirmações pelo WhatsApp" options={CONFIRM} value={value.humanConfirmMode} disabled={disabled} onChange={(humanConfirmMode) => set({ humanConfirmMode })} />
        {value.humanConfirmMode === "auto" && (
          <p role="note" className="rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary">
            {AUTO_RISK}
          </p>
        )}
      </div>
    );

  if (variant === "wizard" && !aiActive) {
    return (
      <div className="space-y-4">
        {interpret}
        <div role="note" className="space-y-2 rounded-card border border-border bg-surface-sunken p-3">
          <p className="text-sm text-text-secondary">{NO_AI_NOTE}</p>
          {onOpenAiSettings && (
            <Button type="button" size="sm" variant="secondary" onClick={onOpenAiSettings}>
              {NO_AI_LINK}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {variant === "wizard" ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-text-primary">{VOCAB.scheduling.onboarding.steps.ai}</p>
          <ChoiceCards label={VOCAB.scheduling.onboarding.steps.ai} options={LEVELS("mexe na agenda")} value={value.book} disabled={disabled} onChange={pickWizard} />
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            {/* O texto é o rótulo da chave: tocar nele também liga e desliga (a chave em si já tem área de toque de 44 px). */}
            <label htmlFor={`${switchId}-consult`} className="min-w-0 flex-1 cursor-pointer">
              <span className="block text-sm font-medium text-text-primary">Consultar horários livres</span>
              <span className="block text-sm text-text-muted">A IA vê o que está livre e responde ao cliente.</span>
            </label>
            <Switch id={`${switchId}-consult`} checked={value.consult} onCheckedChange={(consult) => set({ consult })} label="Consultar horários livres" hideLabel disabled={disabled} />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">Marcar horário</p>
            <ChoiceCards label="Marcar horário" options={LEVELS("marca")} value={value.book} disabled={disabled} onChange={(v) => pick("book", v)} />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">Remarcar</p>
            <ChoiceCards label="Remarcar" options={RESCHEDULE_LEVELS} value={value.reschedule} disabled={disabled} onChange={(v) => pick("reschedule", v)} />
            {!value.changeToolsEnabled && value.reschedule !== "off" && <p className="text-sm text-text-muted">{CHANGE_TOOLS_TEST_NOTE.reschedule}</p>}
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">Cancelar</p>
            <ChoiceCards label="Cancelar" columns={2} options={CANCEL_LEVELS} value={value.cancel} disabled={disabled} onChange={(v) => pick("cancel", v)} />
            {!value.changeToolsEnabled && value.cancel === "auto" && <p className="text-sm text-text-muted">{CHANGE_TOOLS_TEST_NOTE.cancel}</p>}
          </div>
          {value.cancel === "auto" && (
            <FormField
              label="Antecedência mínima para a IA cancelar (horas)"
              hint="Mais perto do horário que isso, o cancelamento passa pela equipe. 0 = sem mínimo."
              error={errors.cancelMinNoticeHours}
            >
              {(aria) => <Input {...aria} type="number" inputMode="numeric" min={0} max={AI_CANCEL_MIN_NOTICE_HOURS_LIMIT} value={value.cancelMinNoticeHours} disabled={disabled} onChange={(e) => set({ cancelMinNoticeHours: e.target.value })} />}
            </FormField>
          )}
          {ackNote && <p className="text-sm text-text-muted">{ackNote}</p>}

          <div className="flex items-center justify-between gap-4">
            <label htmlFor={`${switchId}-first`} className="min-w-0 flex-1 cursor-pointer">
              <span className="block text-sm font-medium text-text-primary">Primeira visita sempre com aprovação</span>
              <span className="block text-sm text-text-muted">Mesmo com a IA marcando sozinha, quem nunca veio antes passa pela sua aprovação.</span>
            </label>
            <Switch id={`${switchId}-first`} checked={value.firstVisitNeedsApproval} onCheckedChange={(firstVisitNeedsApproval) => set({ firstVisitNeedsApproval })} label="Primeira visita sempre com aprovação" hideLabel disabled={disabled} />
          </div>

          <div className="flex items-center justify-between gap-4">
            <label htmlFor={`${switchId}-judge`} className="min-w-0 flex-1 cursor-pointer">
              <span className="block text-sm font-medium text-text-primary">Conferir as respostas da IA contra a agenda (recomendado)</span>
              <span className="block text-sm text-text-muted">Antes de enviar, o sistema confere se a IA não disse que um horário está marcado, remarcado ou cancelado sem ser verdade. Custa centésimos de centavo por mensagem.</span>
            </label>
            <Switch id={`${switchId}-judge`} checked={value.claimJudge} onCheckedChange={(claimJudge) => set({ claimJudge })} label="Conferir as respostas da IA contra a agenda" hideLabel disabled={disabled} />
          </div>

          <FormField label="Limite de marcações da IA por cliente, por dia" error={errors.maxAiBookingsPerContactPerDay}>
            {(aria) => <Input {...aria} type="number" inputMode="numeric" min={1} max={50} value={value.maxAiBookingsPerContactPerDay} disabled={disabled} onChange={(e) => set({ maxAiBookingsPerContactPerDay: e.target.value })} />}
          </FormField>

          <FormField
            label="Teto de horários que a IA marca sozinha por dia (toda a empresa)"
            hint="Passou disso, os próximos pedidos do dia aguardam a sua aprovação e você recebe um aviso. Pedidos que já aguardam aprovação não contam. 0 = sem teto."
            error={errors.maxAiBookingsPerOrgPerDay}
          >
            {(aria) => <Input {...aria} type="number" inputMode="numeric" min={0} max={MAX_AI_BOOKINGS_PER_ORG_PER_DAY_LIMIT} value={value.maxAiBookingsPerOrgPerDay} disabled={disabled} onChange={(e) => set({ maxAiBookingsPerOrgPerDay: e.target.value })} />}
          </FormField>
        </>
      )}

      {interpret}

      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={confirmAck}
        title="A IA vai agir sozinha"
        description={pending ? autoAckText(pending.next) : undefined}
        confirmLabel={VOCAB.scheduling.autoAck.confirm}
        cancelLabel="Voltar"
      />
    </div>
  );
}
