/** Cores dos gráficos, sempre por token: mudam com o tema. */
export const CHART_COLORS = {
  // brand-500 do tema ativo (laranja no Escuro/Claro, verde nos temas WhatsApp): a métrica de resultado.
  primary: "var(--color-brand-500)",
  context: "var(--text-muted)", // série de contexto
  spend: "var(--text-muted)",
  grid: "var(--border-default)",
  axis: "var(--text-muted)",
};

/**
 * Tons das peças em HTML (classes, porque `var(--rgb-*)` não é usado fora de `index.css`).
 * `soft` é o tom da marca a 35%; `chart1`..`chart4` servem para séries com identidade própria.
 */
export const TONE_CLASS = {
  primary: "bg-brand-500",
  soft: "bg-brand-500/35",
  muted: "bg-border-strong",
  error: "bg-semantic-error",
  chart1: "bg-chart-1",
  chart2: "bg-chart-2",
  chart3: "bg-chart-3",
  chart4: "bg-chart-4",
} as const;

export type ChartTone = keyof typeof TONE_CLASS;
