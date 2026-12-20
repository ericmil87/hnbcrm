import { useState } from "react";
import { CheckCircle2, GraduationCap } from "lucide-react";
import { Bubble } from "@/components/landing/kit";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BlockCard } from "../blocks/BlockCard";
import { TUTORIAL_CARDS, type TutorialBubble, type TutorialCardData } from "./tutorialCards";

const VARIANT: Record<TutorialBubble["from"], "in" | "out" | "ai"> = {
  customer: "in",
  team: "out",
  ai: "ai",
  copilot: "ai",
};

/** Cena de 2 bolhas do kit (entram em sequência; sem movimento fica parada). */
export function TutorialScene({ card }: { card: TutorialCardData }) {
  return (
    <div role="group" aria-label={t`Exemplo de conversa`} className="space-y-1.5 rounded-card bg-chat-bg p-3">
      {card.scene.map((b, i) => (
        <Bubble
          key={`${card.id}:${i}`}
          variant={VARIANT[b.from]}
          side={b.from === "customer" ? "start" : "end"}
          label={b.label}
          tail={true}
          enter
          enterDelayMs={i * 450}
        >
          {b.text}
        </Bubble>
      ))}
    </div>
  );
}

export interface OnboardingTutorialProps {
  /** Terminou os cartões (ou pulou). Só avisa quem usa; nada é gravado aqui. */
  onDone?: () => void;
  /** Quando o tutorial está dentro de um `Modal`: o fim mostra "Concluir" ao lado de "Ver de novo". */
  onClose?: () => void;
  /** Cartões a mostrar (padrão: todos). */
  cards?: readonly TutorialCardData[];
  className?: string;
}

/**
 * Tutorial guiado: um cartão por vez, cada um com a cena de 2 bolhas e o botão
 * "Entendi". Usado no fim do teste do atendente e, depois, pelo menu de ajuda
 * (`OnboardingTutorialModal`).
 */
export function OnboardingTutorial({ onDone, onClose, cards = TUTORIAL_CARDS, className }: OnboardingTutorialProps) {
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const card = cards[index];

  if (finished || !card) {
    return (
      <BlockCard title={t`Tutorial`} icon={GraduationCap} className={className}>
        <p className="flex items-center gap-1.5 text-text-primary">
          <CheckCircle2 className="size-4 text-semantic-success" aria-hidden="true" />
          <Trans>Pronto. Você pode rever este tutorial quando quiser, pelo menu de ajuda.</Trans>
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setIndex(0);
              setFinished(false);
            }}
          >
            <Trans>Ver de novo</Trans>
          </Button>
          {onClose && (
            <Button size="sm" onClick={onClose}>
              <Trans>Concluir</Trans>
            </Button>
          )}
        </div>
      </BlockCard>
    );
  }

  const last = index === cards.length - 1;
  const numero = index + 1;
  const totalCartoes = cards.length;
  const next = () => {
    if (last) {
      setFinished(true);
      onDone?.();
    } else {
      setIndex(index + 1);
    }
  };

  return (
    <BlockCard title={t`Como funciona no dia a dia`} icon={GraduationCap} className={className}>
      <p className="text-caption text-text-muted tabular-nums" aria-live="polite">
        <Trans>Cartão {numero} de {totalCartoes}</Trans>
      </p>
      <h4 className="mt-1 text-sm font-semibold text-text-primary">{card.title}</h4>
      <p className="mt-1 text-text-secondary">{card.body}</p>
      <div className="mt-2">
        <TutorialScene card={card} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={next}>
          <Trans>Entendi</Trans>
        </Button>
        {!last && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setFinished(true);
              onDone?.();
            }}
          >
            <Trans>Pular tutorial</Trans>
          </Button>
        )}
      </div>
    </BlockCard>
  );
}

export interface OnboardingTutorialModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Tutorial dentro de um `Modal`, para o menu de ajuda do app.
 * Entrada no menu: item "Tutorial do atendente" em "Ajuda" abre este componente.
 */
export function OnboardingTutorialModal({ open, onClose }: OnboardingTutorialModalProps) {
  return (
    <Modal open={open} onClose={onClose} title={t`Tutorial do atendente`}>
      <OnboardingTutorial onClose={onClose} className="max-w-none border-0 p-0 shadow-none" />
    </Modal>
  );
}
