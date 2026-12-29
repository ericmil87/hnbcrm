import { useQuery } from "convex/react";
import { Trans } from "@lingui/react/macro";
import { ChevronRight, Sparkles } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

/** O convite só aparece para quem configura a conta e com a IA ainda desligada. */
export function useShowAiActivation(organizationId: Id<"organizations">, canConfigure: boolean): boolean {
  const aiStatus = useQuery(api.aiSettings.getAiStatus, canConfigure ? { organizationId } : "skip");
  return canConfigure && aiStatus?.active === false;
}

export function AiActivationBanner({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full min-h-11 flex items-center gap-3 rounded-card border border-brand-500/30 bg-brand-500/5 px-4 py-3 text-left hover:bg-brand-500/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
    >
      <Sparkles size={18} className="shrink-0 text-brand-500" aria-hidden="true" />
      <span className="flex-1 min-w-0 text-sm text-text-primary">
        <Trans>Ative o atendente IA — responda clientes no WhatsApp com revisão humana</Trans>
      </span>
      <ChevronRight size={16} className="shrink-0 text-text-muted" aria-hidden="true" />
    </button>
  );
}
