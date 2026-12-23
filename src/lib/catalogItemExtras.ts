// Quantity, availability note, link and attachments in the item form. Pure. The server's rule for the link is in a module
// the browser cannot import (`convex/lib/catalogItemExtras.ts`); the test compares the two.
import { t } from "@lingui/core/macro";
import type { Id } from "../../convex/_generated/dataModel";
import { CATALOG_TEXT_LIMITS, MAX_ATTACHMENTS } from "../../convex/lib/catalogTypes";
import { noteError, parseQuantity } from "./catalogItemAvailability";

export interface ItemAttachment {
  fileId: Id<"files">;
  name: string;
  mimeType: string;
  size: number;
  /** `null` = the file no longer exists. */
  url: string | null;
}

export interface ItemExtrasForm {
  quantity: string;
  note: string;
  link: string;
  attachments: ItemAttachment[];
}

export const EMPTY_EXTRAS: ItemExtrasForm = { quantity: "", note: "", link: "", attachments: [] };

export const extrasForm = (
  item: { quantity?: number; availabilityNote?: string; link?: string },
  attachments: ItemAttachment[],
): ItemExtrasForm => ({
  quantity: item.quantity === undefined ? "" : String(item.quantity),
  note: item.availabilityNote ?? "",
  link: item.link ?? "",
  attachments,
});

export function linkError(raw: string): string | null {
  const link = raw.trim();
  if (!link) return null;
  const max = CATALOG_TEXT_LIMITS.link;
  if (link.length > max) return t`Use no máximo ${max} caracteres`;
  let url: URL | null = null;
  try {
    if (/^https:\/\/[^\s\\<>"]+$/i.test(link)) url = new URL(link);
  } catch {
    // Not an address: same refusal below.
  }
  return url?.hostname && !url.username && !url.password ? null : t`Use um endereço que comece com https://`;
}

export type ItemExtrasErrors = Partial<Record<"quantity" | "note" | "link", string>>;
export type ItemExtrasArgs = {
  quantity?: number | null;
  availabilityNote?: string;
  link?: string;
  attachments?: { fileId: Id<"files">; name: string }[];
};

/** Only what the person changed: a quantity someone else updated meanwhile is not written back. */
export function extrasArgs(
  form: ItemExtrasForm,
  initial: ItemExtrasForm = EMPTY_EXTRAS,
): { ok: true; args: ItemExtrasArgs } | { ok: false; errors: ItemExtrasErrors } {
  const errors: ItemExtrasErrors = {};
  const quantity = parseQuantity(form.quantity);
  const note = noteError(form.note);
  const link = linkError(form.link);
  if ("error" in quantity) errors.quantity = quantity.error;
  if (note) errors.note = note;
  if (link) errors.link = link;
  if ("error" in quantity || Object.keys(errors).length > 0) return { ok: false, errors };
  const ids = (list: ItemAttachment[]) => list.map((a) => a.fileId).join();
  return {
    ok: true,
    args: {
      ...(form.quantity.trim() !== initial.quantity.trim() ? { quantity: quantity.quantity } : {}),
      ...(form.note.trim() !== initial.note.trim() ? { availabilityNote: form.note } : {}),
      ...(form.link.trim() !== initial.link.trim() ? { link: form.link } : {}),
      ...(ids(form.attachments) !== ids(initial.attachments)
        ? { attachments: form.attachments.map(({ fileId, name }) => ({ fileId, name })) }
        : {}),
    },
  };
}

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,image/jpeg,image/png,image/webp,image/gif";
export const attachmentRoom = (current: number): number => Math.max(0, MAX_ATTACHMENTS - current);
