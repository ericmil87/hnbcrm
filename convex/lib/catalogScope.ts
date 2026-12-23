// Escopo gravado no item (`catalogItems.scopeKey`) e campos que uma regravação não pode perder. Puro.
import type { Doc } from "../_generated/dataModel";
import type { CatalogVisibility } from "./catalogTypes";

type Scoped = { visibility?: CatalogVisibility; ownerMemberId?: string };

/** Ausente = `team` (item anterior ao campo). */
export function visibilityOf(item: Scoped): CatalogVisibility {
  return item.visibility ?? "team";
}

/**
 * Chave derivada de visibilidade e dono, para listar e buscar por índice sem filtrar depois de paginar:
 *  - `team`: a equipe toda vê, com ou sem dono;
 *  - `admins`: item de gestão, com ou sem dono (vê o dono e a gestão);
 *  - `p:<dono>`: item privado (Entrega 2). Sem dono vira `p:`, que não casa com ninguém.
 *
 * `admins` é UMA chave, sem o dono: índice de busca só filtra por igualdade, então "todos os de gestão" precisa ser
 * um valor só. Em troca, a chave sozinha não autoriza: membro comum lê `admins` SEMPRE junto do próprio
 * `ownerMemberId`. Quem monta as faixas é `visibleScopeRanges` (lib/catalogAccess.ts); não monte à mão.
 */
export function scopeKeyFor(item: Scoped): string {
  const visibility = visibilityOf(item);
  return visibility === "private" ? `p:${item.ownerMemberId ?? ""}` : visibility;
}

/** `visibility` + `scopeKey` a gravar. Todo insert de item espalha isto; mudar dono ou visibilidade recalcula os dois. */
export function scopeFields(item: Scoped = {}): { visibility: CatalogVisibility; scopeKey: string } {
  return { visibility: visibilityOf(item), scopeKey: scopeKeyFor(item) };
}

/**
 * Campos do item que `normalizeProduct` não conhece. As escritas do formulário, da importação e em massa usam
 * `db.replace`; sem copiar isto, editar o preço apagaria dono e visibilidade (um item de gestão viraria da equipe).
 * Campo novo em `catalogItems` entra aqui ou em `normalizeProduct` (`catalogContract.test.ts` cobra).
 * `imageFiles` fica de fora: quem grava decide (`reconcileProductImages`).
 */
export const CARRIED_FIELDS = [
  "ownerMemberId",
  "fields",
  "quantity",
  "availabilityNote",
  "availabilityUpdatedAt",
  "availabilityUpdatedBy",
  "availabilityCheckedAt",
  "link",
  "attachments",
  "scheduledPrices",
] as const satisfies readonly (keyof Doc<"catalogItems">)[];

type Carried = Pick<Doc<"catalogItems">, (typeof CARRIED_FIELDS)[number]>;

/** O que uma regravação (`db.replace`) leva do documento atual, com o escopo sempre gravado. */
export function carriedItemFields(current: Carried & Scoped): Carried & { visibility: CatalogVisibility; scopeKey: string } {
  const kept = Object.fromEntries(
    CARRIED_FIELDS.filter((key) => current[key] !== undefined).map((key) => [key, current[key]]),
  ) as Carried;
  return { ...kept, ...scopeFields(current) };
}
