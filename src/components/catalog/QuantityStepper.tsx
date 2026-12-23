import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ITEM_MAX_QUANTITY, stepQuantity } from "@/lib/catalogItemAvailability";
import { formatCount } from "@/lib/format";

/** Taps in a row become one change (and one line in the history). */
const SETTLE_MS = 600;

interface QuantityStepperProps {
  /** Item name, for the accessible labels. */
  name: string;
  value: number;
  onCommit: (quantity: number) => void;
}

/** − / + with the final quantity sent after the last tap. */
export function QuantityStepper({ name, value, onCommit }: QuantityStepperProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const waiting = useRef<{ timer: number; quantity: number } | null>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const shown = draft ?? value;

  // Leaving the screen before the pause ends still saves.
  useEffect(
    () => () => {
      if (!waiting.current) return;
      window.clearTimeout(waiting.current.timer);
      commit.current(waiting.current.quantity);
    },
    [],
  );

  const step = (by: 1 | -1) => {
    const quantity = stepQuantity(shown, by);
    if (waiting.current) window.clearTimeout(waiting.current.timer);
    setDraft(quantity);
    const timer = window.setTimeout(() => {
      waiting.current = null;
      setDraft(null);
      if (quantity !== value) commit.current(quantity);
    }, SETTLE_MS);
    waiting.current = { timer, quantity };
  };

  return (
    <div role="group" aria-label={t`Quantidade de ${name}`} className="inline-flex items-center rounded-full border border-border bg-surface-raised">
      <Button type="button" variant="ghost" iconOnly className="h-11 w-11" aria-label={t`Diminuir a quantidade de ${name}`} disabled={shown <= 0} onClick={() => step(-1)}>
        <Minus size={16} aria-hidden="true" />
      </Button>
      <span aria-live="polite" className="min-w-8 px-1 text-center text-sm font-semibold tabular-nums text-text-primary">
        {formatCount(shown)}
      </span>
      <Button type="button" variant="ghost" iconOnly className="h-11 w-11" aria-label={t`Aumentar a quantidade de ${name}`} disabled={shown >= ITEM_MAX_QUANTITY} onClick={() => step(1)}>
        <Plus size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}
