import { useMemo, useRef } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Bot } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { segmentTemplate } from "../../../../convex/lib/onboardingTemplates";
import { AttendantSimulator } from "@/components/ai/AttendantSimulator";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionCard } from "@/components/ui/SectionCard";
import { Spinner } from "@/components/ui/Spinner";
import { pickEditableAttendant } from "@/lib/attendantConfig";
import { mutationErrorMessage } from "@/lib/errors";
import { VOCAB } from "@/lib/vocab";
import type { OnboardingStatus } from "@/lib/onboardingWizard";
import { WizardNav } from "./OnboardingWizardV2View";

interface StepTestProps {
  organizationId: Id<"organizations">;
  status: OnboardingStatus;
  /** Volta ao passo 4 ("Ajustar persona" ou "Criar atendente"). */
  onAdjustPersona: () => void;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
  skipLoading?: boolean;
  /** Avisa o container que "feito" já foi enviado (evita um "pulou" por cima ao continuar logo). */
  onMarked?: () => void;
}

/** Passo 5: conversa simulada com o Atendente IA (sandbox). A primeira resposta marca o passo como feito. */
export function StepTest({ organizationId, status, onAdjustPersona, onBack, onNext, onSkip, skipLoading, onMarked }: StepTestProps) {
  const attendants = useQuery(api.aiSettings.listAttendants, { organizationId }) as
    | Array<{ _id: Id<"teamMembers">; status: string; removedAt?: number | null }>
    | undefined;
  const aiStatus = useQuery(api.aiSettings.getAiStatus, { organizationId });
  const markStep = useMutation(api.onboarding.markWizardStep);
  const marked = useRef(false);
  const attendant = pickEditableAttendant(attendants);
  const suggestions = useMemo(() => segmentTemplate(status.segment).simulatorPrompts, [status.segment]);
  const tested = status.steps?.test === "done";
  const nomeAtendente = VOCAB.attendant.name;

  const handleFirstReply = () => {
    if (marked.current || tested) return;
    marked.current = true;
    // `onMarked` só depois da gravação: se a rede falhar, o passo continua pendente (e a tela também).
    markStep({ organizationId, step: "test", status: "done" })
      .then(() => onMarked?.())
      .catch((e) => {
        marked.current = false;
        toast.error(mutationErrorMessage(e, t`Não foi possível salvar o teste.`));
      });
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title={t`Teste seu atendente`}
        description={t`Converse como se fosse um cliente. A IA responde e mostra o que faria com a conversa. Nada chega a um cliente de verdade.`}
      >
        {attendants === undefined || aiStatus === undefined ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : !attendant ? (
          <EmptyState
            icon={Bot}
            size="sm"
            title={t`Crie o ${nomeAtendente} primeiro`}
            description={t`Sem atendente não há o que testar. Volte ao passo anterior para criar o seu.`}
            action={{ label: t`Voltar para o Atendente IA`, onClick: onAdjustPersona }}
          />
        ) : !aiStatus.active ? (
          // O simulador gasta IA da plataforma: só roda com a IA ativa (aceite dado por clique humano).
          <EmptyState
            icon={Bot}
            size="sm"
            title={t`Ative a IA para testar o atendente`}
            description={t`O teste usa a IA da sua organização. Ative a IA e aceite os termos no passo anterior, depois volte aqui.`}
            action={{ label: t`Voltar para o Atendente IA`, onClick: onAdjustPersona }}
          />
        ) : (
          <AttendantSimulator
            variant="inline"
            organizationId={organizationId}
            agentMemberId={attendant._id}
            suggestions={suggestions}
            onFirstReply={handleFirstReply}
            onAdjustPersona={onAdjustPersona}
          />
        )}
      </SectionCard>
      <WizardNav onBack={onBack} onSkip={status.steps?.test === "pending" ? onSkip : undefined} skipLoading={skipLoading} onContinue={onNext} />
    </div>
  );
}
