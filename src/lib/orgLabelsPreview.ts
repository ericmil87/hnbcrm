/* eslint-disable lingui/no-unlocalized-strings -- the preview shows the three languages at once, so its sentences are data per language (a macro only knows the language of the screen) */
/**
 * Sentences of the vocabulary preview. The ones that are a card title come from the screen itself
 * (`cardCopy`, given by the caller); the others are written whole per language, one per gender where needed.
 */
import { cleanLabelText, phraseByGender, type ResolvedLabels } from "../../convex/lib/orgLabels";
import type { UiLocale } from "../../convex/lib/uiLocale";

export interface PreviewPart {
  text: string;
  /** The account's word (highlighted on screen). */
  word: boolean;
}

export interface PreviewSentence {
  id: "main" | "new" | "by" | "changed" | "single";
  caption: string;
  parts: PreviewPart[];
}

/** `{deal}`, `{deals}`, `{contacts}`. */
type Template = readonly [caption: string, text: string];

/** Titles of real cards, already in the language of the preview. */
export interface PreviewCardTitles {
  newLeads: string;
  salesByMember: string;
}

const CARD_CAPTION: Record<UiLocale, string> = { "pt-BR": "Cartão", es: "Tarjeta", en: "Card" };

function phrases(locale: UiLocale, labels: ResolvedLabels): Record<"main" | "changed" | "single", Template> {
  const { deal } = labels;
  if (locale === "es") {
    return {
      main: ["Número principal", "5 de 186 {contacts} ya terminaron en {deal}"],
      changed: ["Qué cambió", "Se cerraron 11 {deals}, 2 más que antes"],
      single: ["Cuando es uno solo", phraseByGender(deal, { m: "1 {deal} cerrado hoy", f: "1 {deal} cerrada hoy" })],
    };
  }
  if (locale === "en") {
    return {
      main: ["Main number", "5 of 186 {contacts} turned into {deals}"],
      changed: ["What changed", "11 {deals} closed, 2 more than before"],
      single: ["When there is only one", "1 {deal} closed today"],
    };
  }
  return {
    main: ["Número principal", "5 de 186 {contacts} já viraram {deal}"],
    changed: [
      "O que mudou",
      phraseByGender(deal, { m: "Foram fechados 11 {deals}, 2 a mais que antes", f: "Foram fechadas 11 {deals}, 2 a mais que antes" }),
    ],
    single: ["Quando é um só", phraseByGender(deal, { m: "1 {deal} fechado hoje", f: "1 {deal} fechada hoje" })],
  };
}

const TOKENS = {
  deal: (l: ResolvedLabels) => l.deal.one,
  deals: (l: ResolvedLabels) => l.deal.many,
  contacts: (l: ResolvedLabels) => l.contact.many,
} as const;

const shown = (word: string) => cleanLabelText(word) || "…";

/** The words as they appear on screen: a field still empty shows "…". */
export function previewWords(labels: ResolvedLabels): ResolvedLabels {
  const fill = (w: ResolvedLabels["deal"]) => ({ ...w, one: shown(w.one), many: shown(w.many) });
  return { deal: fill(labels.deal), member: fill(labels.member), contact: fill(labels.contact) };
}

function render(text: string, labels: ResolvedLabels): PreviewPart[] {
  // Split with a capture group: odd positions are the token names.
  return text
    .split(/\{(\w+)\}/)
    .map((piece, i): PreviewPart => {
      if (i % 2 === 0) return { text: piece, word: false };
      return { text: shown(TOKENS[piece as keyof typeof TOKENS](labels)), word: true };
    })
    .filter((part) => part.text !== "");
}

/** Marks the account's words inside a text that is already whole (a card title). */
export function markWords(text: string, words: readonly string[]): PreviewPart[] {
  const escaped = words.map((w) => shown(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return text
    .split(pattern)
    .map((piece, i): PreviewPart => ({ text: piece, word: i % 2 === 1 }))
    .filter((part) => part.text !== "");
}

/** Without `cards` (catalog of that language still loading) the card lines are left out. */
export function previewSentences(locale: UiLocale, labels: ResolvedLabels, cards?: PreviewCardTitles): PreviewSentence[] {
  const all = phrases(locale, labels);
  const written = (id: keyof typeof all): PreviewSentence => ({ id, caption: all[id][0], parts: render(all[id][1], labels) });
  const caption = CARD_CAPTION[locale];
  const fromCards: PreviewSentence[] = cards
    ? [
        // eslint-disable-next-line lingui/no-unlocalized-strings -- only a number after the card title
        { id: "new", caption, parts: markWords(`${cards.newLeads}: 186`, [labels.contact.many]) },
        { id: "by", caption, parts: markWords(cards.salesByMember, [labels.deal.many, labels.member.one]) },
      ]
    : [];
  return [written("main"), ...fromCards, written("changed"), written("single")];
}
