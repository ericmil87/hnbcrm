// Scheduled prices in the item form. Pure; the rule (overlap, limits) is `convex/lib/catalogPrice.ts`, the same the server
// runs. Instants are typed in the organization's time zone.
import { ConvexError } from "convex/values";
import { t } from "@lingui/core/macro";
import { tServer } from "@/i18n/serverText";
import type { CatalogPriceMode } from "../../convex/lib/catalog";
import { parsePriceCents } from "../../convex/lib/catalogImport";
import { validateScheduledPrices } from "../../convex/lib/catalogPrice";
import type { CatalogScheduledPrice } from "../../convex/lib/catalogTypes";
import { minutesLabel, parseMinutes, zonedAtMinutes, zonedDateKey, zonedMinutes, isValidLocalDate } from "./agendaZone";
import { centsToText } from "./catalogForm";

/** `startsAt` and `endsAt` are the text of a `datetime-local` field; blank end = no end. */
export interface PriceRangeForm {
  id: string;
  price: string;
  startsAt: string;
  endsAt: string;
  label: string;
}

export const instantToText = (at: number, timeZone: string): string =>
  `${zonedDateKey(at, timeZone)}T${minutesLabel(zonedMinutes(at, timeZone))}`;

export function textToInstant(text: string, timeZone: string): number | null {
  const [date, time = ""] = text.split("T");
  const minutes = parseMinutes(time.slice(0, 5));
  return minutes === null || !isValidLocalDate(date) ? null : zonedAtMinutes(date, minutes, timeZone);
}

export const rangeForms = (ranges: readonly CatalogScheduledPrice[] = [], timeZone: string): PriceRangeForm[] =>
  ranges.map((range, index) => ({
    id: `faixa-${index}`,
    price: centsToText(range.priceCents),
    startsAt: instantToText(range.startsAt, timeZone),
    endsAt: range.endsAt === undefined ? "" : instantToText(range.endsAt, timeZone),
    label: range.label ?? "",
  }));

export type RangeErrors = Partial<Record<"price" | "startsAt" | "endsAt", string>>;
export type RangesResult =
  | { ok: true; ranges: CatalogScheduledPrice[] }
  | { ok: false; rows: Record<string, RangeErrors>; message: string };

export function rangesFromForms(forms: readonly PriceRangeForm[], priceMode: CatalogPriceMode, timeZone: string): RangesResult {
  const rows: Record<string, RangeErrors> = {};
  const ranges = forms.map((form): CatalogScheduledPrice => {
    const errors: RangeErrors = {};
    const priceCents = parsePriceCents(form.price);
    const startsAt = textToInstant(form.startsAt, timeZone);
    const endsAt = form.endsAt.trim() ? textToInstant(form.endsAt, timeZone) : undefined;
    if (!priceCents) errors.price = t`Informe um valor maior que zero`;
    if (startsAt === null) errors.startsAt = t`Informe a data e a hora de início`;
    if (endsAt === null) errors.endsAt = t`Data de fim inválida`;
    if (Object.keys(errors).length > 0) rows[form.id] = errors;
    return {
      priceCents: priceCents ?? 0,
      startsAt: startsAt ?? 0,
      ...(typeof endsAt === "number" ? { endsAt } : {}),
      ...(form.label.trim() ? { label: form.label.trim() } : {}),
    };
  });
  if (Object.keys(rows).length > 0) return { ok: false, rows, message: t`Revise os preços agendados` };
  try {
    return { ok: true, ranges: validateScheduledPrices({ priceMode }, ranges, { timeZone }) };
  } catch (e) {
    if (!(e instanceof ConvexError)) throw e;
    return { ok: false, rows: {}, message: tServer(e.data) };
  }
}

/** Compared as typed: an instant saved with seconds by another channel does not count as a change here. */
export const sameRangeForms = (a: readonly PriceRangeForm[], b: readonly PriceRangeForm[]): boolean => {
  const key = (forms: readonly PriceRangeForm[]) => JSON.stringify(forms.map((f) => [f.price, f.startsAt, f.endsAt, f.label]));
  return key(a) === key(b);
};

export type RangeStatus = "ended" | "active" | "upcoming";
export function rangeStatus(range: Pick<CatalogScheduledPrice, "startsAt" | "endsAt">, now: number): RangeStatus {
  if (range.endsAt !== undefined && range.endsAt <= now) return "ended";
  return range.startsAt > now ? "upcoming" : "active";
}
