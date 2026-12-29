import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { SlideOver } from "@/components/ui/SlideOver";
import { templateHighlights, type TemplateChoice } from "@/lib/layoutDraft";
import { cn } from "@/lib/utils";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import type { TemplateSegment } from "../../../convex/lib/widgetCatalog";
import { SEGMENT_LABELS } from "./customizeCopy";

export interface TemplatePickerProps {
  open: boolean;
  onClose: () => void;
  choices: readonly TemplateChoice[];
  /** O modelo que está no rascunho, sem ajustes. */
  current: TemplateSegment | null;
  labels: ResolvedLabels;
  onPick: (choice: TemplateChoice) => void;
}

const HIGHLIGHTS = 4;

/** Troca os cartões do rascunho pelos de um ramo; nada é gravado aqui. */
export function TemplatePicker({ open, onClose, choices, current, labels, onPick }: TemplatePickerProps) {
  return (
    <SlideOver open={open} onClose={onClose} title={t`Usar outro modelo`}>
      <div className="space-y-3 p-4 md:p-6">
        <p className="text-sm text-text-secondary">
          <Trans>Troca os cartões desta página. Os que você criou ficam guardados, escondidos no fim. Só vale depois de salvar.</Trans>
        </p>
        <ul className="space-y-2.5">
          {choices.map((choice) => {
            const name = SEGMENT_LABELS[choice.segment];
            const inUse = choice.segment === current;
            const cards = templateHighlights(choice, choices)
              .slice(0, HIGHLIGHTS)
              .map((id) => cardCopy(id, labels).title)
              .join(", ");
            return (
              <li key={choice.segment}>
                <button
                  type="button"
                  aria-current={inUse || undefined}
                  onClick={() => onPick(choice)}
                  className={cn(
                    "min-h-11 w-full rounded-card border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                    inUse ? "border-brand-500 bg-brand-500/10" : "border-border hover:bg-surface-overlay"
                  )}
                >
                  <span className="block text-sm font-semibold text-text-primary">{inUse ? t`${name} (em uso)` : name}</span>
                  <span className="mt-0.5 block text-xs text-text-secondary">{cards}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </SlideOver>
  );
}
