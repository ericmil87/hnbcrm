import { cn } from "@/lib/utils";
import { CHART_COLORS } from "./colors";

export interface SparklineProps {
  values: number[];
  ariaLabel: string;
  className?: string;
}

const W = 100;
const H = 24;
const PAD = 3;

/** Mini-linha de tendência, sem eixo: a escala é a da própria série, a partir de zero. */
export function Sparkline({ values, ariaLabel, className }: SparklineProps) {
  if (values.length === 0) return null;
  const max = Math.max(1, ...values);
  const x = (i: number) => (values.length === 1 ? W / 2 : (W * i) / (values.length - 1));
  const y = (v: number) => H - PAD - (Math.max(0, v) / max) * (H - PAD * 2);
  // Um ponto só: traço de comprimento quase nulo com ponta redonda (não distorce ao esticar).
  const d =
    values.length === 1
      ? `M${x(0)} ${y(values[0])}h.01`
      : values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
      className={cn("block h-6 w-full overflow-visible", className)}
    >
      <path
        d={d}
        fill="none"
        style={{ stroke: CHART_COLORS.primary }}
        strokeWidth={values.length === 1 ? 6 : 2}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
