// How the screens call one catalog item. Single place: the name chosen by the organization
// (`getViewerAccess().labels`) comes in through here, so no screen spells the word on its own.
// The name may be masculine or feminine: sentences around it must not agree with it.
import { t } from "@lingui/core/macro";

export interface ItemLabels {
  singular: string;
  plural: string;
}

/** The organization's names, only when it saved its own; otherwise the screen uses its translated word. */
export function labelsOf(source: { labels?: ItemLabels; customLabels?: boolean } | null | undefined): ItemLabels | undefined {
  return source?.customLabels ? source.labels : undefined;
}

/** First letter in upper case (locale aware: "índice" -> "Índice"). For titles and the start of a sentence. */
export const capitalize = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** Mid-sentence form of a saved name: "Imóveis" -> "imóveis". An acronym ("SKU", "ABCd") is left as typed. */
function midSentence(name: string): string {
  const [first] = name.split(" ");
  const rest = first.slice(1);
  return rest === rest.toLocaleLowerCase() ? name.charAt(0).toLocaleLowerCase() + name.slice(1) : name;
}

/** "item" or "itens", for the middle of a sentence. `labels` = the organization's own names. */
export function itemLabel(count: number = 1, labels?: ItemLabels): string {
  if (labels) return midSentence(count === 1 ? labels.singular : labels.plural);
  return count === 1 ? t`item` : t`itens`;
}

export interface CatalogVocab {
  /** The saved names; `undefined` = default. What pure text builders receive. */
  labels?: ItemLabels;
  one: string;
  many: string;
  /** Capitalized, for titles, tabs and the start of a sentence. */
  One: string;
  Many: string;
  /** The word that goes with a count. */
  of: (count: number) => string;
}

export function catalogVocab(labels?: ItemLabels): CatalogVocab {
  const one = itemLabel(1, labels);
  const many = itemLabel(2, labels);
  return { labels, one, many, One: capitalize(one), Many: capitalize(many), of: (count) => itemLabel(count, labels) };
}
