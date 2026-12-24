// Alterações em massa na tela: texto da confirmação, prévia do reajuste e envio
// em lotes. Puro.
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { formatLocale } from "@/i18n/formatLocale";
import { formatCount } from "./format";
import { adjustCents, PRICE_ADJUST_RANGE, type CatalogAvailability, type CatalogBulkChange } from "../../convex/lib/catalog";
import { AVAILABILITY_LABELS } from "./catalogForm";
import { batches } from "./catalogImportRun";
import type { CatalogRow } from "./catalogFilters";
import { itemLabel, type ItemLabels } from "./catalogItemLabel";
import { visibilityLabel, type OwnerId } from "./catalogItemScope";
import type { CatalogVisibility } from "../../convex/lib/catalogTypes";

/** Dono (`null` = da empresa) e/ou visibilidade; o que não vier fica como está. */
export type ScopeChange = { kind: "scope"; ownerMemberId?: OwnerId; visibility?: CatalogVisibility };
export type ScreenChange = CatalogBulkChange | ScopeChange | { kind: "delete" };
/** O que o resumo da alteração lê de cada item. */
export type BulkRow = Pick<CatalogRow, "name" | "priceCents" | "priceMode">;

export const BULK_ACTIONS = defineCopy(() => [
  { value: "availability" as const, label: t`Mudar disponibilidade` },
  { value: "visible" as const, label: t`Mostrar ou ocultar` },
  { value: "category" as const, label: t`Mudar categoria` },
  { value: "brand" as const, label: t`Mudar marca` },
  { value: "priceAdjust" as const, label: t`Reajustar preço (%)` },
  { value: "scope" as const, label: t`Mudar responsável ou quem vê` },
  { value: "delete" as const, label: t`Excluir` },
]);

export type BulkAction = (typeof BULK_ACTIONS)[number]["value"];

/** "Deixar como está" nos dois campos de `scopeFromInput`. */
export const KEEP_VALUE = "__manter__";

/** Responsável (`""` = empresa) e quem vê; os dois em "deixar como está" = nada a aplicar. */
export function scopeFromInput(owner: string, visibility: string): ScopeChange | null {
  if (owner === KEEP_VALUE && visibility === KEEP_VALUE) return null;
  return {
    kind: "scope",
    ...(owner !== KEEP_VALUE ? { ownerMemberId: (owner || null) as OwnerId } : {}),
    ...(visibility !== KEEP_VALUE ? { visibility: visibility as CatalogVisibility } : {}),
  };
}

/** Monta a alteração a partir do campo da barra; `null` = ainda falta preencher. `scope` tem dois campos: `scopeFromInput`. */
export function changeFromInput(action: Exclude<BulkAction, "scope">, value: string): ScreenChange | null {
  switch (action) {
    case "availability":
      return value in AVAILABILITY_LABELS ? { kind: "availability", availability: value as CatalogAvailability } : null;
    case "visible":
      return value === "sim" || value === "nao" ? { kind: "visible", visible: value === "sim" } : null;
    case "category":
      return { kind: "category", category: value.trim() };
    case "brand":
      return { kind: "brand", brand: value.trim() };
    case "priceAdjust": {
      const text = value.trim().replace("%", "").replace(",", ".");
      const percent = Number(text);
      if (!text || !Number.isFinite(percent) || percent === 0) return null;
      if (percent < PRICE_ADJUST_RANGE.min || percent > PRICE_ADJUST_RANGE.max) return null;
      return { kind: "priceAdjust", percent };
    }
    case "delete":
      return { kind: "delete" };
  }
}

const counted = (n: number, labels?: ItemLabels) => `${formatCount(n)} ${itemLabel(n, labels)}`;

/** Frase da confirmação; o reajuste mostra exemplos com a mesma conta do servidor. */
export function describeChange(
  change: ScreenChange,
  rows: readonly BulkRow[],
  money: (cents: number) => string,
  ownerName: (owner: OwnerId) => string = () => "",
  labels?: ItemLabels,
): string {
  const who = counted(rows.length, labels);
  switch (change.kind) {
    case "availability": {
      const availability = AVAILABILITY_LABELS[change.availability];
      return t`${who}: disponibilidade passa a “${availability}”.`;
    }
    case "visible":
      if (change.visible) {
        return rows.length === 1 ? t`${who}: passa a aparecer no atendimento.` : t`${who}: passam a aparecer no atendimento.`;
      }
      return rows.length === 1 ? t`${who}: sai do atendimento.` : t`${who}: saem do atendimento.`;
    case "category": {
      const { category } = change;
      return category ? t`${who}: categoria passa a “${category}”.` : t`${who}: a categoria será apagada.`;
    }
    case "brand": {
      const { brand } = change;
      return brand ? t`${who}: marca passa a “${brand}”.` : t`${who}: a marca será apagada.`;
    }
    case "price": {
      const price = money(change.priceCents);
      return t`${who}: preço passa a ${price}.`;
    }
    case "priceAdjust": {
      // Sob consulta não tem valor: o reajuste não muda nada nele.
      const examples = rows
        .filter((r) => r.priceMode !== "on_quote")
        .slice(0, 3)
        .map((r) => `${r.name}: ${money(r.priceCents)} → ${money(adjustCents(r.priceCents, change.percent))}`);
      const signed = `${change.percent > 0 ? "+" : ""}${change.percent.toLocaleString(formatLocale())}%`;
      const list = examples.join("; ");
      const rest = rows.length - examples.length;
      return rest > 0 ? t`${who} com reajuste de ${signed}. ${list} e mais ${rest}.` : t`${who} com reajuste de ${signed}. ${list}.`;
    }
    case "scope": {
      const owner = change.ownerMemberId === undefined ? null : ownerName(change.ownerMemberId);
      const level = change.visibility === undefined ? null : visibilityLabel(change.visibility);
      if (owner !== null && level !== null) return t`${who}: responsável passa a “${owner}” e quem vê, a “${level}”.`;
      if (owner !== null) return t`${who}: responsável passa a “${owner}”.`;
      return level !== null ? t`${who}: quem vê passa a “${level}”.` : who;
    }
    case "delete":
      return rows.length === 1 ? t`${who} sai do catálogo. Não dá para desfazer.` : t`${who} saem do catálogo. Não dá para desfazer.`;
  }
}

export interface BulkTotals {
  updated: number;
  unchanged: number;
  errors: { itemId: string; name: string; message: string }[];
}

/** Envia em lotes; os lotes já aplicados ficam se um seguinte falhar. */
export async function runBulk<Id>(
  ids: Id[],
  send: (chunk: Id[]) => Promise<BulkTotals>,
  onProgress?: (done: number) => void,
): Promise<BulkTotals> {
  const totals: BulkTotals = { updated: 0, unchanged: 0, errors: [] };
  let done = 0;
  for (const chunk of batches(ids)) {
    const result = await send(chunk);
    totals.updated += result.updated;
    totals.unchanged += result.unchanged;
    totals.errors.push(...result.errors);
    done += chunk.length;
    onProgress?.(done);
  }
  return totals;
}
