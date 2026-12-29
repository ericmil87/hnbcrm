import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cn } from "@/lib/utils";
import { layoutWaits, WAIT_LATE_MIN } from "@/lib/chartMath";
import { formatDuration } from "@/lib/format";

export interface WaitRulerProps {
  /** Tempo que cada cliente já espera, em milissegundos (um ponto por cliente). */
  waitsMs: number[];
  /** Escreve ao lado a espera mais longa. */
  showLongest?: boolean;
  /** Escreve a escala (agora, 5 min, 30 min, 2 h, 1 dia) abaixo. */
  showScale?: boolean;
  className?: string;
}

/**
 * Régua de espera: 4 faixas iguais (até 5 min, 5 a 30, 30 min a 2 h, mais de 2 h). Não depende de
 * cor: posição, texto da maior espera e rótulo com todos os tempos.
 */
export function WaitRuler({ waitsMs, showLongest = false, showScale = false, className }: WaitRulerProps) {
  const minutes = waitsMs.filter((ms) => Number.isFinite(ms)).map((ms) => Math.max(0, ms) / 60_000);
  const { dots, pills } = layoutWaits(minutes);
  const sorted = [...minutes].sort((a, b) => b - a);
  const times = sorted.map((m) => formatDuration(m * 60)).join(", ");
  const count = sorted.length;
  const label = count === 0 ? t`Ninguém esperando` : t`${count} esperando: ${times}`;
  const longest = sorted[0];
  const longestText = longest === undefined ? "" : formatDuration(longest * 60);
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-start gap-2">
        <div className="min-w-[120px] flex-1">
          <div role="img" aria-label={label} className="relative h-6">
            <span className="absolute inset-y-0.5 left-3/4 right-0 rounded bg-semantic-error/10" />
            <span className="absolute inset-x-0 top-[11px] h-0.5 bg-border" />
            {["left-1/4", "left-1/2", "left-3/4"].map((left) => (
              <span key={left} className={cn("absolute top-1.5 h-3 w-px bg-border-strong", left)} />
            ))}
            {dots.map((d, i) => (
              <span
                key={i}
                data-part="dot"
                className={cn(
                  "absolute top-[7px] h-2.5 w-2.5 -translate-x-1/2 rounded-full ring-2 ring-surface-raised",
                  d.late ? "bg-semantic-error" : "bg-text-secondary"
                )}
                style={{ left: `${d.position}%` }}
              />
            ))}
            {pills.map((p) => (
              <span
                key={p.position}
                data-part="pill"
                className={cn(
                  "absolute top-1 h-4 -translate-x-1/2 rounded-full px-1.5 text-micro font-semibold leading-4 text-surface-raised tabular-nums",
                  p.late ? "bg-semantic-error" : "bg-text-secondary"
                )}
                style={{ left: `${p.position}%` }}
              >
                +{p.count}
              </span>
            ))}
          </div>
          {showScale && (
            <div aria-hidden="true" className="relative h-4 text-micro text-text-muted tabular-nums">
              <span className="absolute left-0">
                <Trans>agora</Trans>
              </span>
              <span className="absolute left-1/4 -translate-x-1/2 whitespace-nowrap">
                <Trans>5 min</Trans>
              </span>
              <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">
                <Trans>30 min</Trans>
              </span>
              <span className="absolute left-3/4 -translate-x-1/2 whitespace-nowrap">
                <Trans>2 h</Trans>
              </span>
              <span className="absolute right-0">
                <Trans>1 dia</Trans>
              </span>
            </div>
          )}
        </div>
        {showLongest && longest !== undefined && (
          <span
            className={cn(
              "shrink-0 text-xs leading-6 tabular-nums",
              longest >= WAIT_LATE_MIN ? "font-semibold text-semantic-error" : "text-text-secondary"
            )}
          >
            <Trans>há {longestText}</Trans>
          </span>
        )}
      </div>
    </div>
  );
}
