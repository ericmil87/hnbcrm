import { t } from "@lingui/core/macro";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

export interface StatDelta {
  direction: "up" | "down" | "flat";
  /** A variação escrita ("13%", "2 a mais"): obrigatória, a seta sozinha não diz nada. */
  text: string;
}

export interface StatNumberProps {
  /** Já formatado por `lib/format`; ausente = "—". */
  value: string;
  /** Nome do número, quando o cartão em volta não o diz. */
  label?: string;
  delta?: StatDelta;
  /** Se subir é bom ou ruim; decide o verde ou vermelho da variação. Sem isto, fica neutra. */
  goodDirection?: "up" | "down";
  /** Base da comparação ("antes, 164"). */
  comparison?: string;
}

/** Número grande com variação rotulada. */
export function StatNumber({ value, label, delta, goodDirection, comparison }: StatNumberProps) {
  const Icon = delta?.direction === "up" ? ArrowUp : delta?.direction === "down" ? ArrowDown : Minus;
  // A seta é desenho: quem ouve a tela precisa da palavra.
  const spoken = delta?.direction === "up" ? t`subiu` : delta?.direction === "down" ? t`caiu` : t`igual`;
  const tone =
    !delta || !goodDirection || delta.direction === "flat"
      ? "text-text-secondary"
      : delta.direction === goodDirection
        ? "text-semantic-success"
        : "text-semantic-error";
  return (
    <div className="min-w-0">
      {label && <p className="text-xs font-medium text-text-muted">{label}</p>}
      <p className="break-words text-2xl font-bold text-text-primary tabular-nums">{value}</p>
      {(delta || comparison) && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted tabular-nums">
          {delta && (
            <span className={cn("inline-flex items-center gap-0.5 font-semibold", tone)}>
              <Icon size={12} aria-hidden="true" />
              <span className="sr-only">{spoken}</span>
              {delta.text}
            </span>
          )}
          {comparison && <span>{comparison}</span>}
        </p>
      )}
    </div>
  );
}
