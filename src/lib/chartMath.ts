/** Geometria pura dos gráficos de `components/ui/charts`. */

/** Topo "redondo" do eixo e 3 marcas intermediárias. */
export function niceTicks(max: number, count = 4, { integer = false }: { integer?: boolean } = {}): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const rough = max / count;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const steps = [1, 2, 2.5, 5, 10].map((m) => m * pow);
  // Passo inteiro para contagens pequenas: sem marcas "0,5 lead".
  const step = integer
    ? Math.max(1, steps.find((s) => s >= rough && Number.isInteger(s)) ?? Math.ceil(rough))
    : (steps.find((s) => s >= rough) ?? rough);
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

// ── Régua de espera ─────────────────────────────────────────────────────────

/** Limites das 4 faixas da régua, em minutos (a última vai até 1 dia). */
export const WAIT_BAND_EDGES_MIN = [0, 5, 30, 120, 1440] as const;
export const WAIT_BAND_COUNT = 4;
/** A partir daqui a espera é pintada de vermelho (corte fixo na primeira versão). */
export const WAIT_LATE_MIN = 120;
/** O corte do vermelho, um só para a tela inteira: a partir de 2 h (o mesmo do servidor em "esperando há mais de 2 h"). */
export const isWaitLate = (minutes: number): boolean => minutes >= WAIT_LATE_MIN;
/** Distância entre dois pontos da mesma faixa, em % da largura (encolhe quando não cabem todos). */
export const WAIT_MIN_GAP = 3.6;
/** Acima disto, a faixa vira uma pílula "+N". */
export const WAIT_MAX_DOTS_PER_BAND = 8;

const BAND_WIDTH = 100 / WAIT_BAND_COUNT;
const EDGE = 1.5;

/** Faixa (0 a 3) de uma espera; o limite exato já é da faixa de cima, como no servidor (`teamSnapshot`). */
export function waitBand(minutes: number): number {
  for (let i = 0; i < WAIT_BAND_COUNT - 1; i++) if (minutes < WAIT_BAND_EDGES_MIN[i + 1]) return i;
  return WAIT_BAND_COUNT - 1;
}

/** Posição em % da largura: linear na primeira faixa, logarítmica nas demais. */
export function waitPosition(minutes: number): number {
  const m = Math.max(0, minutes);
  const band = waitBand(m);
  const lo = WAIT_BAND_EDGES_MIN[band];
  const hi = WAIT_BAND_EDGES_MIN[band + 1];
  const fraction = band === 0 ? m / hi : Math.log(m / lo) / Math.log(hi / lo);
  return Math.min(100 - EDGE, Math.max(EDGE, BAND_WIDTH * (band + Math.min(1, fraction))));
}

export interface WaitDot {
  position: number;
  minutes: number;
  late: boolean;
}

export interface WaitPill {
  position: number;
  count: number;
  late: boolean;
}

/**
 * Pontos (e pílulas) da régua. Pontos próximos se afastam até `WAIT_MIN_GAP` (menos, se a faixa não
 * comportar) sem trocar de faixa: os que passariam do fim dela são empurrados de volta.
 */
export function layoutWaits(waitsMin: readonly number[]): { dots: WaitDot[]; pills: WaitPill[] } {
  const dots: WaitDot[] = [];
  const pills: WaitPill[] = [];
  const sorted = waitsMin.filter((m) => Number.isFinite(m)).sort((a, b) => a - b);
  for (let band = 0; band < WAIT_BAND_COUNT; band++) {
    const inBand = sorted.filter((m) => waitBand(Math.max(0, m)) === band);
    if (inBand.length === 0) continue;
    const late = band === WAIT_BAND_COUNT - 1;
    if (inBand.length > WAIT_MAX_DOTS_PER_BAND) {
      pills.push({ position: BAND_WIDTH * (band + 0.5), count: inBand.length, late });
      continue;
    }
    const gap =
      inBand.length > 1 ? Math.min(WAIT_MIN_GAP, (BAND_WIDTH - 2 * EDGE) / (inBand.length - 1)) : WAIT_MIN_GAP;
    const positions: number[] = [];
    for (const m of inBand) {
      const prev = positions[positions.length - 1] ?? -Infinity;
      positions.push(Math.max(waitPosition(m), prev + gap));
    }
    let limit = BAND_WIDTH * (band + 1) - EDGE;
    for (let i = positions.length - 1; i >= 0; i--) {
      positions[i] = Math.min(positions[i], limit);
      limit = positions[i] - gap;
    }
    inBand.forEach((m, i) => dots.push({ position: positions[i], minutes: m, late: isWaitLate(m) }));
  }
  return { dots, pills };
}

// ── Faixas de tempo ─────────────────────────────────────────────────────────

/** Índice da faixa onde cai a mediana (a faixa de baixo no empate); `null` sem nenhum caso. */
export function medianBandIndex(counts: readonly number[]): number | null {
  const total = counts.reduce((sum, c) => sum + Math.max(0, c), 0);
  if (total <= 0) return null;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    seen += Math.max(0, counts[i]);
    if (seen >= total / 2) return i;
  }
  return counts.length - 1;
}
