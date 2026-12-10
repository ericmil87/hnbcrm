/** Soma dos `items[]` de um corpo de `POST /checkouts` (T5: a página lista plano, canais e add-on). */
export function itemsTotal(body: Record<string, unknown>): number {
  const items = (body.items as Array<{ value: number; quantity?: number }> | undefined) ?? [];
  return Math.round(items.reduce((sum, i) => sum + Math.round(i.value * 100) * (i.quantity ?? 1), 0)) / 100;
}
