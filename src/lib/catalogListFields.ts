// Filters by the organization's own fields: `?campos=` ⇄ screen ⇄ `fieldFilters` of the server. Pure; a value is checked by
// the same rule the server uses, so what it would refuse is never sent (a refused query would break the screen).
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { MAX_FIELD_FILTERS, validateFieldFilters } from "../../convex/lib/catalogFieldValues";
import { CATALOG_FIELD_KEY } from "../../convex/lib/catalogTypes";
import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import type { ParamCodec } from "./searchParamState";

export type CatalogFieldDef = FunctionReturnType<typeof api.catalogFields.listFieldDefs>[number];
export type ServerFieldFilter = NonNullable<NonNullable<FunctionArgs<typeof api.catalog.listItems>["filters"]>["fieldFilters"]>[number];

/** `eq` for text, lists and yes/no ("sim" | "nao"); `min` and `max` for number and date. */
export interface FieldFilterValue {
  eq?: string;
  min?: string;
  max?: string;
}
export type FieldFilterValues = Readonly<Record<string, FieldFilterValue>>;

const NO_FILTERS: FieldFilterValues = {};
const PARTS = ["eq", "min", "max"] as const;

/** `?campos=quartos.min=2&bairro.eq=Centro` (encoded by the router). Unknown pieces are dropped. */
export const fieldFiltersParam: ParamCodec<FieldFilterValues> = {
  parse: (raw) => {
    if (!raw) return NO_FILTERS;
    const values: Record<string, FieldFilterValue> = {};
    for (const [name, value] of new URLSearchParams(raw)) {
      const [key, part] = name.split(".");
      if (!CATALOG_FIELD_KEY.test(key) || !(PARTS as readonly string[]).includes(part) || !value.trim()) continue;
      if (!(key in values) && Object.keys(values).length >= MAX_FIELD_FILTERS) continue;
      values[key] = { ...values[key], [part]: value };
    }
    return values;
  },
  serialize: (values) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      for (const part of PARTS) if (value[part]?.trim()) params.set(`${key}.${part}`, value[part]!);
    }
    return params.toString() || null;
  },
};

/** `values` with one field changed; a blank part leaves the filter. */
export function withFieldFilter(values: FieldFilterValues, key: string, change: FieldFilterValue): FieldFilterValues {
  const merged = Object.fromEntries(Object.entries({ ...values[key], ...change }).filter(([, text]) => text?.trim()));
  const { [key]: _previous, ...rest } = values;
  return Object.keys(merged).length > 0 ? { ...rest, [key]: merged } : rest;
}

export const filterableFields = (defs: readonly CatalogFieldDef[]) => defs.filter((def) => def.filterable && def.archivedAt === undefined);

/**
 * Label of the system's product/service choice. A business template may bring its own "Tipo" field (apartment,
 * house…): when one of the fields shown beside it has that name, the system one says what it is about.
 */
export function itemTypeLabel(shown: readonly CatalogFieldDef[]): string {
  const plain = t`Tipo`;
  const clash = shown.some((def) => def.label.trim().toLocaleLowerCase() === plain.toLocaleLowerCase());
  return clash ? t`Tipo de cadastro` : plain;
}

function filterOf(def: CatalogFieldDef, { eq, min, max }: FieldFilterValue): ServerFieldFilter | null {
  const { key } = def;
  if (def.type === "boolean") return eq === "sim" ? { key, op: "is_true" } : eq === "nao" ? { key, op: "is_false" } : null;
  if (def.type === "number" || def.type === "date") {
    if (min && max) return { key, op: "between", value: [min, max] };
    if (min) return { key, op: "gte", value: min };
    return max ? { key, op: "lte", value: max } : null;
  }
  return eq ? { key, op: "eq", value: eq } : null;
}

/** Why this value cannot be used as a filter, in the server's words; `null` = fine or blank. */
export function fieldFilterError(def: CatalogFieldDef, value: FieldFilterValue | undefined): string | null {
  const filter = value ? filterOf(def, value) : null;
  if (!filter) return null;
  const checked = validateFieldFilters([def], [filter]);
  return checked.ok ? null : tServer(checked.errors[0].message);
}

/** Only the valid filters of fields that still accept one. */
export function serverFieldFilters(defs: readonly CatalogFieldDef[], values: FieldFilterValues): ServerFieldFilter[] {
  return filterableFields(defs).flatMap((def) => {
    const value = values[def.key];
    const filter = value ? filterOf(def, value) : null;
    return filter && fieldFilterError(def, value) === null ? [filter] : [];
  }).slice(0, MAX_FIELD_FILTERS);
}
