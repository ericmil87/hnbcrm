import type { CardSize } from "../../../convex/lib/widgetCatalog";

const COLUMNS: Record<CardSize, number> = { P: 1, M: 2, G: 4 };

/**
 * Na grade de 4 colunas (computador), índice do M que ficaria sozinho na última linha: ele ocupa a
 * linha inteira, para a página não terminar com buraco. `null` quando não há.
 */
export function loneMediumIndex(sizes: readonly CardSize[]): number | null {
  let used = 0;
  let row: number[] = [];
  sizes.forEach((size, i) => {
    if (used + COLUMNS[size] > 4) {
      used = 0;
      row = [];
    }
    used += COLUMNS[size];
    row.push(i);
  });
  return row.length === 1 && sizes[row[0]] === "M" ? row[0] : null;
}
