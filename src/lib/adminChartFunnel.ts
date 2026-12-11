// Pure rules of the /admin funnel: conversion percentages that survive zeros and odd data.

export interface FunnelStepInput {
  key: string;
  label: string;
  value: number;
}

export interface FunnelRow {
  key: string;
  label: string;
  /** Sanitized: NaN, infinite and negative values become 0. */
  value: number;
  /** Bar length, 0..100 (relative to the largest step, so a step bigger than the previous never overflows). */
  widthPct: number;
  /** Conversion from the previous step, or `null` (first step, or previous step is 0). */
  fromPrev: number | null;
  /** Conversion from the first step, or `null` (first step itself, or first step is 0). */
  fromFirst: number | null;
}

function clean(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** `value / base` in percent with one decimal; `null` when `base` is 0 (no Infinity/NaN). */
export function pct(value: number, base: number): number | null {
  const b = clean(base);
  if (b === 0) return null;
  return Math.round((clean(value) / b) * 1000) / 10;
}

/** "33,3%", "50%"; "—" for `null`. */
export function formatPct(n: number | null): string {
  if (n === null) return "—";
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1).replace(".", ",")}%`;
}

export function funnelRows(steps: ReadonlyArray<FunnelStepInput>): FunnelRow[] {
  const values = steps.map((s) => clean(s.value));
  const max = Math.max(0, ...values);
  return steps.map((s, i) => ({
    key: s.key,
    label: s.label,
    value: values[i],
    widthPct: max === 0 ? 0 : (values[i] / max) * 100,
    fromPrev: i === 0 ? null : pct(values[i], values[i - 1]),
    fromFirst: i === 0 ? null : pct(values[i], values[0]),
  }));
}

/** One-line text alternative of a funnel ("Cadastros: 100; Empresas criadas: 60 (60% da etapa anterior)..."). */
export function funnelSummary(rows: ReadonlyArray<FunnelRow>, fmt: (n: number) => string): string {
  if (rows.length === 0) return "Funil sem dados.";
  return rows
    .map((r, i) => (i === 0 ? `${r.label}: ${fmt(r.value)}` : `${r.label}: ${fmt(r.value)} (${formatPct(r.fromPrev)} da etapa anterior)`))
    .join("; ");
}
