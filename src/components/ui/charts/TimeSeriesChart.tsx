import { useMemo, useState } from "react";
import { niceTicks } from "@/lib/chartMath";
import { formatDayKeyMonth, formatFullDate } from "@/lib/format";
import { CHART_COLORS } from "./colors";
import { useElementWidth } from "./useElementWidth";

/**
 * Série diária em linha, área ou coluna. SVG próprio: eixo de quantidade a partir de zero, rótulo
 * direto no fim da linha, tooltip no toque ou hover.
 */

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
}

interface TimeSeriesChartProps {
  data: Array<{ date: string } & Record<string, number | string>>;
  series: SeriesDef[];
  kind?: "line" | "column";
  height?: number;
  formatValue: (n: number) => string;
  /** Texto no lugar do número de um ponto, quando ele não existe ("sem valor anotado"). */
  valueText?: (index: number) => string | undefined;
  formatAxis?: (n: number) => string;
  ariaLabel: string;
  /**
   * Série do período anterior, já alinhada ponto a ponto (lida de `data[i][key]`): linha tracejada
   * de contexto. Só no tipo `line`.
   */
  previous?: { key: string; label: string };
  /** Preenche a área sob a primeira série (só no tipo `line`). */
  area?: boolean;
  /** Desenha um ponto quando há um dia só (a linha sozinha não aparece). */
  showSinglePoint?: boolean;
  /** Marcas do eixo só em números inteiros (contagens pequenas). */
  integerTicks?: boolean;
  /** Linha tracejada numa altura fixa (média do período anterior). Quem chama escreve o que ela é. */
  reference?: number;
  /** Largura máxima da coluna: com um dia só, ela não vira um bloco do tamanho do cartão. */
  maxBarWidth?: number;
  /** Em tela estreita a última coluna fica rente à borda: o rótulo da data recua para não ser cortado. */
  keepLabelsInside?: boolean;
}

export function TimeSeriesChart({
  data,
  series,
  kind = "line",
  height = 220,
  formatValue,
  valueText,
  formatAxis,
  ariaLabel,
  previous,
  area = false,
  showSinglePoint = false,
  integerTicks = false,
  reference,
  maxBarWidth = Infinity,
  keepLabelsInside = false,
}: TimeSeriesChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const values = (i: number, key: string) => Number(data[i]?.[key] ?? 0);
  const maxValue = useMemo(() => {
    let max = reference ?? 0;
    for (const row of data) {
      for (const s of series) max = Math.max(max, Number(row[s.key] ?? 0));
      if (previous) max = Math.max(max, Number(row[previous.key] ?? 0));
    }
    return max;
  }, [data, series, previous, reference]);
  const ticks = niceTicks(maxValue, 4, { integer: integerTicks });
  const top = ticks[ticks.length - 1] || 1;

  const axisFmt = formatAxis ?? formatValue;
  const padLeft = Math.max(28, Math.max(...ticks.map((t) => axisFmt(t).length)) * 6.5 + 8);
  // Série sem nome (o título já diz o que é) não reserva espaço para o rótulo no fim da linha.
  const endLabels = kind === "line" && series.some((s) => s.label !== "");
  const padRight = endLabels ? 76 : 8;
  const padTop = 10;
  const padBottom = 24;
  const innerW = Math.max(0, width - padLeft - padRight);
  const innerH = height - padTop - padBottom;
  const n = data.length;

  const step = n > 0 ? innerW / n : 0;
  const xCenter = (i: number) =>
    kind === "column" ? padLeft + step * i + step / 2 : padLeft + (n <= 1 ? innerW / 2 : (innerW * i) / (n - 1));
  const y = (v: number) => padTop + innerH - (v / top) * innerH;

  // Rótulos do eixo X: ~6 datas, sempre incluindo a primeira e a última.
  const xLabelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 64))));
  const xLabels = data
    .map((d, i) => ({ i, date: d.date }))
    .filter(({ i }) => i % xLabelEvery === 0 || i === n - 1)
    .filter(({ i }, idx, arr) => i === n - 1 || idx === arr.length - 1 || n - 1 - i >= xLabelEvery * 0.6);

  // Rótulos no fim da linha sem se sobrepor.
  const endLabelPos = useMemo(() => {
    if (!endLabels || n === 0) return [];
    const items = series
      .map((s) => ({ s, y: y(values(n - 1, s.key)) }))
      .sort((a, b) => a.y - b.y);
    for (let i = 1; i < items.length; i++) {
      if (items[i].y - items[i - 1].y < 14) items[i].y = items[i - 1].y + 14;
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, series, width, top, endLabels]);

  const onPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    if (n === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - padLeft;
    const i =
      kind === "column"
        ? Math.floor(x / Math.max(step, 1))
        : Math.round(n <= 1 ? 0 : (x / Math.max(innerW, 1)) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };

  const hoverRow = hover !== null ? data[hover] : null;
  const compared = kind === "line" ? previous : undefined;
  const linePath = (key: string) =>
    data.map((_, i) => `${i === 0 ? "M" : "L"}${xCenter(i).toFixed(1)},${y(values(i, key)).toFixed(1)}`).join(" ");

  const chart = (
    <div ref={ref} className="relative w-full print:!h-auto" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          // Na impressão a largura muda sem novo render: o desenho encolhe em vez de ser cortado, e o texto
          // do eixo cresce para continuar legível no papel.
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={ariaLabel}
          className="block touch-pan-y print:h-auto print:max-w-full print:overflow-visible"
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={padLeft}
                x2={padLeft + innerW}
                y1={y(t)}
                y2={y(t)}
                style={{ stroke: CHART_COLORS.grid }}
                strokeWidth={1}
                strokeDasharray={t === 0 ? undefined : "2 4"}
              />
              <text
                x={padLeft - 8}
                y={y(t)}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={11}
                style={{ fill: CHART_COLORS.axis }}
                className="tabular-nums print:text-[15px]"
              >
                {axisFmt(t)}
              </text>
            </g>
          ))}

          {xLabels.map(({ i, date }) => (
            <text
              key={date}
              x={keepLabelsInside && kind === "column" ? Math.min(xCenter(i), width - 17) : xCenter(i)}
              y={height - 6}
              textAnchor={i === 0 && kind === "line" ? "start" : i === n - 1 && kind === "line" ? "end" : "middle"}
              fontSize={11}
              style={{ fill: CHART_COLORS.axis }}
              className="tabular-nums print:text-[15px]"
            >
              {formatDayKeyMonth(date)}
            </text>
          ))}

          {kind === "column" &&
            series.map((s, si) => {
              const natural = Math.max(1, (step * 0.72) / series.length);
              const barW = Math.min(maxBarWidth, natural);
              return data.map((_, i) => {
                const v = values(i, s.key);
                if (v <= 0) return null;
                const x =
                  barW < natural ? xCenter(i) - (barW * series.length) / 2 + barW * si : padLeft + step * i + step * 0.14 + barW * si;
                return (
                  <rect
                    key={`${s.key}-${i}`}
                    x={x}
                    y={y(v)}
                    width={barW}
                    height={Math.max(1, y(0) - y(v))}
                    rx={Math.min(2, barW / 2)}
                    style={{ fill: s.color }}
                    opacity={hover === null || hover === i ? 1 : 0.45}
                  />
                );
              });
            })}

          {kind === "line" && area && n > 1 && series[0] && (
            <path
              data-part="area"
              d={`${linePath(series[0].key)} L${xCenter(n - 1).toFixed(1)},${y(0)} L${xCenter(0).toFixed(1)},${y(0)} Z`}
              style={{ fill: series[0].color }}
              opacity={0.12}
            />
          )}

          {compared && (
            <path
              data-part="previous"
              d={linePath(compared.key)}
              fill="none"
              style={{ stroke: CHART_COLORS.context }}
              strokeWidth={1.5}
              strokeDasharray="4 4"
              strokeLinecap="round"
            />
          )}

          {kind === "line" &&
            series.map((s) => {
              const d = linePath(s.key);
              return (
                <path
                  key={s.key}
                  d={d}
                  fill="none"
                  style={{ stroke: s.color }}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              );
            })}

          {showSinglePoint &&
            kind === "line" &&
            n === 1 &&
            series.map((s) => <circle key={s.key} cx={xCenter(0)} cy={y(values(0, s.key))} r={4} style={{ fill: s.color }} />)}

          {reference !== undefined && reference > 0 && (
            <line
              data-part="reference"
              x1={padLeft}
              x2={padLeft + innerW}
              y1={y(reference)}
              y2={y(reference)}
              style={{ stroke: CHART_COLORS.axis }}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              pointerEvents="none"
            />
          )}

          {endLabelPos.map(({ s, y: ly }) => (
            <text
              key={s.key}
              x={padLeft + innerW + 8}
              y={ly}
              dominantBaseline="middle"
              fontSize={12}
              fontWeight={600}
              style={{ fill: s.color }}
            >
              {s.label}
            </text>
          ))}

          {hover !== null && (
            <g pointerEvents="none">
              <line
                x1={xCenter(hover)}
                x2={xCenter(hover)}
                y1={padTop}
                y2={padTop + innerH}
                style={{ stroke: CHART_COLORS.axis }}
                strokeWidth={1}
                opacity={0.5}
              />
              {kind === "line" &&
                series.map((s) => (
                  <circle
                    key={s.key}
                    cx={xCenter(hover)}
                    cy={y(values(hover, s.key))}
                    r={4}
                    style={{ fill: s.color, stroke: "var(--surface-raised)" }}
                    strokeWidth={2}
                  />
                ))}
            </g>
          )}
        </svg>
      )}

      {hoverRow && hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 rounded-lg border border-border bg-surface-overlay px-3 py-2 text-xs shadow-elevated"
          style={{
            left: Math.min(Math.max(xCenter(hover) - 70, 0), Math.max(0, width - 150)),
          }}
        >
          <p className="font-medium text-text-primary tabular-nums">{formatFullDate(hoverRow.date)}</p>
          {(compared ? [...series, { ...compared, color: CHART_COLORS.context }] : series).map((s) => (
            <p key={s.key} className="flex items-center gap-2 text-text-secondary">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ background: s.color }} />
              {s.label}
              <span className="ml-auto pl-3 font-semibold text-text-primary tabular-nums">
                {valueText?.(hover) ?? formatValue(Number(hoverRow[s.key] ?? 0))}
              </span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
  if (!compared) return chart;
  // Com comparação, a linha tracejada precisa de nome sem depender do toque.
  return (
    <div>
      {chart}
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 shrink-0" style={{ background: s.color }} aria-hidden="true" />
            {s.label}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span className="w-4 shrink-0 border-t-2 border-dashed border-text-muted" aria-hidden="true" />
          {compared.label}
        </li>
      </ul>
    </div>
  );
}
