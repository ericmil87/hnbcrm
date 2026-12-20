import { useEffect, useId, useRef } from "react";
import { Cookie } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { ConsentState } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

export interface ConsentBannerViewProps {
  /** "choice" = Aceitar/Recusar; "no-tracking" = the browser asked not to be tracked (only a notice). */
  mode: "choice" | "no-tracking";
  /** Current choice (shown when the preferences are reopened). */
  current: ConsentState;
  /** Opened from "Preferências de cookies": takes focus and closes on Esc. */
  reopened: boolean;
  onAccept: () => void;
  onReject: () => void;
  onClose: () => void;
  onOpenPrivacy: () => void;
}

const CURRENT_LABEL: Record<ConsentState, string | null> = defineCopy(() => ({
  granted: t`Sua escolha atual: aceitar.`,
  denied: t`Sua escolha atual: recusar.`,
  unset: null,
}));

/**
 * Aviso de cookies: pequeno, no rodapé da tela, sem bloquear a página (não é modal). Dois botões de
 * mesmo peso, nada pré-marcado. Apresentacional (o container é `ConsentBannerRoot`).
 */
export function ConsentBannerView({ mode, current, reopened, onAccept, onReject, onClose, onOpenPrivacy }: ConsentBannerViewProps) {
  const titleId = useId();
  const firstAction = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (reopened) firstAction.current?.focus();
  }, [reopened]);

  useEffect(() => {
    if (!reopened) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reopened, onClose]);

  const currentLabel = mode === "choice" && reopened ? CURRENT_LABEL[current] : null;

  return (
    <section
      role="region"
      aria-labelledby={titleId}
      className="fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 pointer-events-none"
    >
      <div className="pointer-events-auto mx-auto flex max-w-3xl flex-col gap-3 rounded-card border border-border bg-surface-raised p-4 text-text-primary shadow-elevated md:flex-row md:items-center md:gap-4">
        <div className="flex min-w-0 flex-1 gap-3">
          <Cookie size={20} className="mt-0.5 shrink-0 text-brand-500" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="text-sm font-semibold">
              <Trans>Cookies e medição de uso</Trans>
            </h2>
            {mode === "choice" ? (
              <p className="text-sm text-text-secondary">
                <Trans>Com a sua permissão, usamos cookies para medir o uso do site e gravar a navegação nas páginas
                públicas, com os campos mascarados. Sem ela, só contamos as visitas, sem cookies.</Trans>{" "}
                <a
                  href="/privacidade#medicao-de-uso"
                  onClick={(e) => {
                    e.preventDefault();
                    onOpenPrivacy();
                  }}
                  className="font-medium text-brand-600 underline underline-offset-2 hover:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <Trans>Política de privacidade</Trans>
                </a>
              </p>
            ) : (
              <p className="text-sm text-text-secondary">
                <Trans>Seu navegador pede para não ser rastreado. Respeitamos esse pedido: nada é medido nesta visita.</Trans>
              </p>
            )}
            {currentLabel && <p className="text-caption text-text-muted">{currentLabel}</p>}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {mode === "choice" ? (
            <>
              <Button ref={firstAction} variant="secondary" size="md" className="flex-1 md:flex-none" onClick={onReject}>
                <Trans>Recusar</Trans>
              </Button>
              <Button variant="secondary" size="md" className="flex-1 md:flex-none" onClick={onAccept}>
                <Trans>Aceitar</Trans>
              </Button>
            </>
          ) : (
            <Button ref={firstAction} variant="secondary" size="md" className="flex-1 md:flex-none" onClick={onClose}>
              <Trans>Fechar</Trans>
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
