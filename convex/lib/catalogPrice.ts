// Preço com vigência (promoção com validade, lote por data, reajuste agendado). Puro: a tela pode importar.
// PORTA ÚNICA do "preço de agora": quem mostra ou soma preço ao cliente passa por `effectivePrice` /
// `withEffectivePrice` com um `now` explícito (guard: `catalogPricePort.test.ts`).
//
// Os instantes são epoch ms. A faixa vale em `startsAt <= now < endsAt`; o servidor não interpreta fuso
// ao avaliar (quem converte "até 15/01" em instante é a tela).
// Variações com preço próprio não têm faixa (v1): a faixa vale só para o preço principal do item.
import { ConvexError } from "convex/values";
import { CATALOG_LIMITS, type CatalogPriceMode } from "./catalog";
import { CATALOG_TEXT_LIMITS, MAX_SCHEDULED_PRICES, type CatalogScheduledPrice } from "./catalogTypes";

export const MAX_PRICE_LABEL = CATALOG_TEXT_LIMITS.priceLabel;
/** Piso e teto dos instantes aceitos do cliente. */
export const MIN_PRICE_INSTANT = Date.UTC(2000, 0, 1);
export const MAX_PRICE_INSTANT = Date.UTC(2100, 0, 1);

/** O que um item precisa ter para o preço ser resolvido. */
export type PricedItem = {
  priceCents: number;
  priceMode?: CatalogPriceMode;
  compareAtPriceCents?: number;
  scheduledPrices?: CatalogScheduledPrice[];
};

export type EffectivePrice = {
  priceCents: number;
  source: "base" | "scheduled";
  label?: string;
  endsAt?: number;
  basePriceCents: number;
};

/**
 * A faixa vigente. Sob consulta não tem faixa. A validação recusa sobreposição; em dado antigo sobreposto
 * vence a de `startsAt` mais recente (empate: o menor preço, a favor do cliente).
 */
function activeRange(item: PricedItem, now: number): CatalogScheduledPrice | undefined {
  if (item.priceMode === "on_quote") return undefined;
  let found: CatalogScheduledPrice | undefined;
  for (const range of item.scheduledPrices ?? []) {
    if (!(range.startsAt <= now && (range.endsAt === undefined || now < range.endsAt))) continue;
    if (!found || range.startsAt > found.startsAt || (range.startsAt === found.startsAt && range.priceCents < found.priceCents)) {
      found = range;
    }
  }
  return found;
}

export function effectivePrice(item: PricedItem, now: number): EffectivePrice {
  const range = activeRange(item, now);
  if (!range) return { priceCents: item.priceCents, source: "base", basePriceCents: item.priceCents };
  return {
    priceCents: range.priceCents,
    source: "scheduled",
    ...(range.label ? { label: range.label } : {}),
    ...(range.endsAt !== undefined ? { endsAt: range.endsAt } : {}),
    basePriceCents: item.priceCents,
  };
}

/**
 * O item como o cliente o vê em `now`. Sem faixa vigente devolve o PRÓPRIO item. Com faixa, uma cópia com o
 * preço vigente e sem `scheduledPrices` (aplicar de novo não muda nada). A cópia é só para exibir e somar:
 * nunca a grave.
 *
 * "De R$ X" (só preço fixo): faixa abaixo do base e item sem "de" = o base vira o "de"; havendo "de" no
 * cadastro, ele fica. Um "de" que deixou de ser maior que o preço vigente (reajuste para cima) some.
 */
export function withEffectivePrice<T extends PricedItem>(item: T, now: number): T {
  const price = effectivePrice(item, now);
  if (price.source === "base") return item;
  const { scheduledPrices: _ranges, compareAtPriceCents, ...rest } = item;
  const fixed = (item.priceMode ?? "fixed") === "fixed";
  const before =
    compareAtPriceCents ?? (fixed && price.priceCents < price.basePriceCents ? price.basePriceCents : undefined);
  return {
    ...rest,
    priceCents: price.priceCents,
    ...(before !== undefined && before > price.priceCents ? { compareAtPriceCents: before } : {}),
  } as T;
}

/** `now` que veio do cliente: fora da faixa aceita é erro, não preço errado. */
export function assertPriceInstant(now: number): void {
  if (!Number.isFinite(now) || now < MIN_PRICE_INSTANT || now > MAX_PRICE_INSTANT) throw new ConvexError("Data inválida");
}

/**
 * Resolve o preço de cada item de uma query que recebe `now` OPCIONAL do cliente (query não lê o relógio). Sem `now`
 * (tela antiga) o item sai com o preço base, como sempre.
 */
export function pricedAt(now: number | undefined): <T extends PricedItem>(item: T) => T {
  if (now === undefined) return (item) => item;
  assertPriceInstant(now);
  return (item) => withEffectivePrice(item, now);
}

/** Próximo instante depois de `now` em que o VALOR muda, ou `null`. */
export function nextPriceChange(item: PricedItem, now: number): number | null {
  if (item.priceMode === "on_quote") return null;
  const current = effectivePrice(item, now).priceCents;
  const instants = (item.scheduledPrices ?? [])
    .flatMap((r) => (r.endsAt === undefined ? [r.startsAt] : [r.startsAt, r.endsAt]))
    .filter((at) => at > now)
    .sort((a, b) => a - b);
  return instants.find((at) => effectivePrice(item, at).priceCents !== current) ?? null;
}

// ── Validação ──────────────────────────────────────────────────────────────

function fail(message: string): never {
  throw new ConvexError(message);
}

const validInstant = (at: number) => Number.isInteger(at) && at >= MIN_PRICE_INSTANT && at <= MAX_PRICE_INSTANT;

function dateText(at: number, timeZone: string): string {
  const format = (zone: string) =>
    new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: zone }).format(at);
  try {
    return format(timeZone);
  } catch {
    return `${format("UTC")} UTC`;
  }
}

/**
 * Confere a lista INTEIRA de faixas de um item e devolve as faixas normalizadas, em ordem de início.
 * Faixa já encerrada é aceita (histórico) e conta no teto. `timeZone` só serve às mensagens.
 */
export function validateScheduledPrices(
  item: Pick<PricedItem, "priceMode">,
  ranges: CatalogScheduledPrice[],
  options: { timeZone?: string } = {},
): CatalogScheduledPrice[] {
  if (ranges.length === 0) return [];
  if (item.priceMode === "on_quote") fail("Item sob consulta não tem preço agendado.");
  if (ranges.length > MAX_SCHEDULED_PRICES) {
    fail(`Use no máximo ${MAX_SCHEDULED_PRICES} preços agendados. Remova as faixas já encerradas.`);
  }
  const sorted = ranges.map((range) => {
    const { priceCents, startsAt, endsAt } = range;
    if (!Number.isInteger(priceCents) || priceCents <= 0 || priceCents > CATALOG_LIMITS.priceCents) {
      fail("Preço agendado inválido: informe um valor maior que zero.");
    }
    if (!validInstant(startsAt)) fail("Preço agendado: data de início inválida.");
    if (endsAt !== undefined && !validInstant(endsAt)) fail("Preço agendado: data de fim inválida.");
    if (endsAt !== undefined && endsAt <= startsAt) fail("Preço agendado: o fim precisa ser depois do início.");
    const label = range.label?.trim() ?? "";
    if (/[\u0000-\u001F\u007F\u2028\u2029]/.test(label)) fail("Rótulo do preço agendado: use uma linha só.");
    if (label.length > MAX_PRICE_LABEL) fail(`Rótulo do preço agendado: máximo de ${MAX_PRICE_LABEL} caracteres.`);
    return { priceCents, startsAt, ...(endsAt !== undefined ? { endsAt } : {}), ...(label ? { label } : {}) };
  });
  sorted.sort((a, b) => a.startsAt - b.startsAt);

  const timeZone = options.timeZone ?? "UTC";
  const name = (r: CatalogScheduledPrice) => {
    const period = `${dateText(r.startsAt, timeZone)} ${r.endsAt === undefined ? "sem fim" : `a ${dateText(r.endsAt, timeZone)}`}`;
    return r.label ? `"${r.label}" (${period})` : `de ${period}`;
  };
  for (let i = 1; i < sorted.length; i++) {
    const [previous, next] = [sorted[i - 1], sorted[i]];
    if (previous.endsAt === undefined) {
      fail(`A faixa ${name(previous)} não tem fim e se sobrepõe à faixa ${name(next)}. Só a última pode ficar sem fim.`);
    }
    if (next.startsAt < previous.endsAt!) {
      fail(`As faixas ${name(previous)} e ${name(next)} se sobrepõem.`);
    }
  }
  return sorted;
}
