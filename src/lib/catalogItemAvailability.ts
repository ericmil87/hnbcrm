// Availability and quantity in one touch: what the screen shows before the server answers. Pure. The rule is the
// server's (`convex/lib/catalogAvailabilityOps.ts`, which the browser cannot import); the test compares the two.
import { t } from "@lingui/core/macro";
import { CATALOG_TEXT_LIMITS, type CatalogAvailability } from "../../convex/lib/catalogTypes";
import { formatCount } from "./format";

export const ITEM_MAX_QUANTITY = 999_999;

export interface ItemAvailabilityState {
  availability: CatalogAvailability;
  quantity?: number;
  availabilityNote?: string;
}

/** The arguments of `catalogAvailability.setItemAvailability`, without the item. */
export interface ItemAvailabilityPatch {
  availability?: CatalogAvailability;
  quantity?: number | null;
  note?: string;
  reopen?: boolean;
}

export function optimisticAvailability(current: ItemAvailabilityState, patch: ItemAvailabilityPatch): ItemAvailabilityState {
  const quantity = patch.quantity === undefined ? current.quantity : (patch.quantity ?? undefined);
  const note = patch.note === undefined ? current.availabilityNote : patch.note.replace(/\s+/g, " ").trim() || undefined;
  let availability = patch.availability ?? current.availability;
  if (!patch.availability) {
    if (patch.quantity === 0 && (current.quantity !== 0 || current.availability === "available")) availability = "unavailable";
    if (patch.reopen && availability === "unavailable" && quantity !== 0) availability = "available";
  }
  return { availability, ...(quantity !== undefined ? { quantity } : {}), ...(note ? { availabilityNote: note } : {}) };
}

export const stepQuantity = (quantity: number, by: 1 | -1): number => Math.min(Math.max(quantity + by, 0), ITEM_MAX_QUANTITY);

/** Color only reinforces the label, which is always written. */
export const AVAILABILITY_TONES: Record<CatalogAvailability, "success" | "warning" | "error" | "info"> = {
  available: "success",
  reserved: "warning",
  unavailable: "error",
  on_request: "info",
};

/** Blank = the item does not control quantity. */
export function parseQuantity(text: string): { quantity: number | null } | { error: string } {
  const clean = text.trim();
  if (!clean) return { quantity: null };
  const quantity = /^\d+$/.test(clean) ? Number(clean) : NaN;
  const max = formatCount(ITEM_MAX_QUANTITY);
  return quantity <= ITEM_MAX_QUANTITY ? { quantity } : { error: t`Use um número inteiro de 0 a ${max}` };
}

export function noteError(note: string): string | null {
  const max = CATALOG_TEXT_LIMITS.availabilityNote;
  return note.replace(/\s+/g, " ").trim().length > max ? t`Use no máximo ${max} caracteres` : null;
}
