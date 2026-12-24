// The organization's own fields in the item form: value ⇄ what the person types. Pure; validation is the server's.
import { tServer } from "@/i18n/serverText";
import { validateFieldValues } from "../../convex/lib/catalogFieldValues";
import type { CatalogFields, CatalogFieldValue } from "../../convex/lib/catalogTypes";
import type { CatalogFieldDef } from "./catalogListFields";

/** Lists are arrays; yes/no is "sim" | "nao"; blank = no value. */
export type FieldText = string | string[];
export type FieldTexts = Readonly<Record<string, FieldText>>;

function textOf(def: CatalogFieldDef, value: CatalogFieldValue | undefined): FieldText {
  if (def.type === "multiselect") return Array.isArray(value) ? value : [];
  if (value === undefined || Array.isArray(value)) return "";
  if (typeof value === "boolean") return value ? "sim" : "nao";
  return typeof value === "number" ? String(value).replace(".", ",") : value;
}

export const activeFields = (defs: readonly CatalogFieldDef[]) => defs.filter((def) => def.archivedAt === undefined);

export const fieldTexts = (defs: readonly CatalogFieldDef[], stored: CatalogFields = {}): FieldTexts =>
  Object.fromEntries(activeFields(defs).map((def) => [def.key, textOf(def, stored[def.key])]));

/** Options to show: an option taken off the list still belongs to the items that already had it. */
export function fieldOptions(def: CatalogFieldDef, stored: CatalogFieldValue | undefined): string[] {
  const options = def.options ?? [];
  const kept = Array.isArray(stored) ? stored : typeof stored === "string" && stored ? [stored] : [];
  return [...options, ...kept.filter((value) => !options.includes(value))];
}

export type FieldsInput = Record<string, string | boolean | string[] | null>;
export type FieldsResult = { ok: true; input: FieldsInput } | { ok: false; errors: Record<string, string> };

const same = (a: FieldText, b: FieldText) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Only the fields the person changed, for the server to merge: someone else's change to another field survives, and an
 * untouched number is not read back from its text. Required fields are checked on the merged result.
 */
export function fieldsFromTexts(defs: readonly CatalogFieldDef[], texts: FieldTexts, stored: CatalogFields = {}): FieldsResult {
  const input: FieldsInput = {};
  for (const def of activeFields(defs)) {
    const text = texts[def.key] ?? textOf(def, undefined);
    if (same(text, textOf(def, stored[def.key]))) continue;
    if (text.length === 0) input[def.key] = null;
    else input[def.key] = def.type === "boolean" ? text === "sim" : typeof text === "string" ? text : [...text];
  }
  const checked = validateFieldValues([...defs], input, { existing: stored, enforceRequired: true });
  if (checked.ok) return { ok: true, input };
  return { ok: false, errors: Object.fromEntries(checked.errors.map(({ key, message }) => [key, tServer(message)])) };
}
