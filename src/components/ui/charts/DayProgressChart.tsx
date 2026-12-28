import { Trans } from "@lingui/react/macro";
import { CHART_COLORS } from "./colors";
import { useElementSize } from "./useElementWidth";

export interface DayProgressChartProps {
  /** Acumulado de hoje, por hora de relógio (24 casas); só até `nowHour` é desenhado. */
  today: number[];
  /** Faixa de um dia normal: o menor e o maior acumulado por hora. */
  band?: { low: number[]; high: number[]; label: string };
  from: number;
  to: number;
  nowHour: number;
  nowMinute: number;
  ariaLabel: string;
  /** Altura mínima: num pai flex em coluna, o gráfico ocupa a que sobrar. */
  minHeight?: number;
}

const PAD_X = 4;
const PAD_TOP = 8;
const AXIS = 20;

/** O dia até agora, acumulado, sobre a faixa de um dia normal. A curva começa em zero no início da primeira hora. */
export function DayProgressChart({ today, band, from, to, nowHour, nowMinute, ariaLabel, minHeight = 120 }: DayProgressChartProps) {
  const [ref, width, measured] = useElementSize<HTMLDivElement>();
  const height = Math.max(minHeight, measured);
  const innerW = Math.max(0, width - PAD_X * 2);
  const innerH = height - PAD_TOP - AXIS;
  const span = Math.max(1, to + 1 - from);
  const current = today[nowHour] ?? 0;
  const top = Math.max(1, current, ...(band?.high.slice(0, to + 1) ?? []));
  // O acumulado da hora `h` vale no FIM dela.
  const x = (hour: number) => PAD_X + ((hour - from) / span) * innerW;
  const y = (v: number) => PAD_TOP + innerH - (v / top) * innerH;
  const point = (hour: number, v: number) => `${x(hour).toFixed(1)},${y(v).toFixed(1)}`;
  const hours = Array.from({ length: span }, (_, i) => from + i);
  const curve = (values: number[]) => [point(from, values[from - 1] ?? 0), ...hours.map((h) => point(h + 1, values[h] ?? 0))];
  const nowX = nowHour + nowMinute / 60;
  const line = [point(from, today[from - 1] ?? 0), ...hours.filter((h) => h < nowHour).map((h) => point(h + 1, today[h] ?? 0)), point(nowX, current)];
  const step = Math.max(1, Math.ceil(span / Math.max(2, Math.floor(innerW / 90))));

  return (
    <div className="flex flex-1 flex-col">
      <div ref={ref} className="relative w-full flex-1" style={{ minHeight }}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label={ariaLabel} className="absolute inset-0 block">
            {band && (
              <polygon
                data-part="band"
                points={[...curve(band.high), ...curve(band.low).reverse()].join(" ")}
                style={{ fill: CHART_COLORS.context }}
                opacity={0.22}
              />
            )}
            <line x1={PAD_X} x2={PAD_X + innerW} y1={y(0)} y2={y(0)} style={{ stroke: CHART_COLORS.grid }} />
            <polyline data-part="today" points={line.join(" ")} fill="none" style={{ stroke: CHART_COLORS.primary }} strokeWidth={2} strokeLinejoin="round" />
            <circle cx={x(nowX)} cy={y(current)} r={5} style={{ fill: CHART_COLORS.primary, stroke: "var(--surface-raised)" }} strokeWidth={2} />
            {hours
              .filter((_, i) => i % step === 0)
              .map((h) => (
                <text
                  key={h}
                  x={x(h)}
                  y={height - 5}
                  textAnchor={h === from ? "start" : "middle"}
                  fontSize={11}
                  style={{ fill: CHART_COLORS.axis }}
                  className="tabular-nums"
                >
                  {`${h}h`}
                </text>
              ))}
          </svg>
        )}
      </div>
      {band && (
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
          <li className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-sm bg-brand-500" aria-hidden="true" />
            <Trans>Hoje</Trans>
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-sm bg-text-muted/30" aria-hidden="true" />
            {band.label}
          </li>
        </ul>
      )}
    </div>
  );
}
