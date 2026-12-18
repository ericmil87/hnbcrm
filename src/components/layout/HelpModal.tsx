import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { ExternalLink, GraduationCap, LifeBuoy, MessageSquarePlus, Users } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { OnboardingTutorialModal } from "@/components/onboarding-chat/tutorial/OnboardingTutorial";
import { communityUrl } from "@/lib/communityLink";
import { track } from "@/lib/analytics";
import { supportEmail, unreadAriaLabel, unreadBadgeText } from "@/lib/supportUi";

const ITEM_CLASS =
  "flex w-full min-h-[44px] items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

export interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  /** Abre o formulário de chamado. Sem ele (e sem `onMyTickets`) o menu não mostra o suporte. */
  onNewTicket?: () => void;
  /** Vai para `/app/suporte`. */
  onMyTickets?: () => void;
  /** Chamados com resposta do suporte não lida (selo em "Meus chamados"). */
  unreadTickets?: number;
}

/**
 * Menu "Ajuda" do app: "Abrir chamado" e "Meus chamados" (com selo de não lidos), "Tutorial do atendente" (abre `OnboardingTutorialModal`) e,
 * só com `VITE_COMMUNITY_URL` válida, "Comunidade HNBCRM" (nova aba). O tutorial
 * fica montado aqui para continuar aberto depois que o menu fecha.
 */
export function HelpModal({ open, onClose, onNewTicket, onMyTickets, unreadTickets = 0 }: HelpModalProps) {
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const community = communityUrl();
  const fallbackEmail = supportEmail(import.meta.env.VITE_SUPPORT_EMAIL);
  useEffect(() => {
    if (open) track("help_opened");
  }, [open]);
  return (
    <>
      <Modal open={open} onClose={onClose} title={t`Ajuda`}>
        <ul className="space-y-1">
          {onNewTicket && (
            <li>
              <button
                type="button"
                className={ITEM_CLASS}
                onClick={() => {
                  track("help_topic_opened", { topic: "new_ticket" });
                  onClose();
                  onNewTicket();
                }}
              >
                <MessageSquarePlus size={18} className="shrink-0 text-brand-500" aria-hidden="true" />
                <span className="flex-1"><Trans>Abrir chamado</Trans></span>
              </button>
            </li>
          )}
          {onMyTickets && (
            <li>
              <button
                type="button"
                className={ITEM_CLASS}
                onClick={() => {
                  track("help_topic_opened", { topic: "my_tickets" });
                  onClose();
                  onMyTickets();
                }}
              >
                <LifeBuoy size={18} className="shrink-0 text-brand-500" aria-hidden="true" />
                <span className="flex-1"><Trans>Meus chamados</Trans></span>
                {unreadTickets > 0 && (
                  <span
                    role="img"
                    aria-label={unreadAriaLabel(unreadTickets)}
                    className="flex h-5 min-w-5 items-center justify-center rounded-full bg-badge-unread px-1 text-micro font-semibold leading-none text-badge-unread-fg tabular-nums"
                  >
                    {unreadBadgeText(unreadTickets)}
                  </span>
                )}
              </button>
            </li>
          )}
          <li>
            <button
              type="button"
              className={ITEM_CLASS}
              onClick={() => {
                track("help_topic_opened", { topic: "tutorial" });
                onClose();
                setTutorialOpen(true);
              }}
            >
              <GraduationCap size={18} className="shrink-0 text-brand-500" aria-hidden="true" />
              <span className="flex-1"><Trans>Tutorial do atendente</Trans></span>
            </button>
          </li>
          {community && (
            <li>
              <a href={community} target="_blank" rel="noopener noreferrer" className={ITEM_CLASS}
                onClick={() => {
                  track("help_topic_opened", { topic: "community" });
                  onClose();
                }}
              >
                <Users size={18} className="shrink-0 text-brand-500" aria-hidden="true" />
                <span className="flex-1"><Trans>Comunidade HNBCRM</Trans></span>
                <ExternalLink size={14} className="shrink-0" aria-hidden="true" />
                <span className="sr-only"><Trans>(abre em nova aba)</Trans></span>
              </a>
            </li>
          )}
        </ul>
        {fallbackEmail && (
          <p className="mt-3 px-3 text-caption text-text-muted">
            <Trans>Se o app estiver fora do ar, escreva para <a href={`mailto:${fallbackEmail}`} className="font-medium text-brand-500 underline underline-offset-2">{fallbackEmail}</a></Trans>
          </p>
        )}
      </Modal>
      <OnboardingTutorialModal open={tutorialOpen} onClose={() => setTutorialOpen(false)} />
    </>
  );
}
