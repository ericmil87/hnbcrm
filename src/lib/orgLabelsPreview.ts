/* eslint-disable lingui/no-unlocalized-strings -- the preview shows the three languages at once, so its sentences are data per language (a macro only knows the language of the screen) */
/** Sentences of the vocabulary preview. Written whole per language; agreement = one sentence per gender. */
import { capitalizeLabel, cleanLabelText, phraseByGender, type ResolvedLabels } from "../../convex/lib/orgLabels";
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

/** `{deal}`, `{deals}`, `{contacts}`, `{member}`; capitalized name = capitalized word. */
type Template = readonly [caption: string, text: string];

function phrases(locale: UiLocale, labels: ResolvedLabels): Record<PreviewSentence["id"], Template> {
  const { deal, contact } = labels;
  if (locale === "es") {
    return {
      main: ["Número principal", "5 de 186 {contacts} ya terminaron en {deal}"],
      new: ["Tarjeta", phraseByGender(contact, { m: "{Contacts} nuevos: 186", f: "{Contacts} nuevas: 186" })],
      by: ["Tarjeta", "{Deals} por {member}"],
      changed: ["Qué cambió", "Se cerraron 11 {deals}, 2 más que antes"],
      single: ["Cuando es uno solo", phraseByGender(deal, { m: "1 {deal} cerrado hoy", f: "1 {deal} cerrada hoy" })],
    };
  }
  if (locale === "en") {
    return {
      main: ["Main number", "5 of 186 {contacts} turned into {deals}"],
      new: ["Card", "New {contacts}: 186"],
      by: ["Card", "{Deals} by {member}"],
      changed: ["What changed", "11 {deals} closed, 2 more than before"],
      single: ["When there is only one", "1 {deal} closed today"],
    };
  }
  return {
    main: ["Número principal", "5 de 186 {contacts} já viraram {deal}"],
    new: ["Cartão", phraseByGender(contact, { m: "{Contacts} novos: 186", f: "{Contacts} novas: 186" })],
    by: ["Cartão", "{Deals} por {member}"],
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
  member: (l: ResolvedLabels) => l.member.one,
} as const;

function render(text: string, labels: ResolvedLabels): PreviewPart[] {
  // Split with a capture group: odd positions are the token names.
  return text
    .split(/\{(\w+)\}/)
    .map((piece, i): PreviewPart => {
      if (i % 2 === 0) return { text: piece, word: false };
      const name = piece.toLowerCase() as keyof typeof TOKENS;
      const value = cleanLabelText(TOKENS[name](labels)) || "…";
      return { text: piece === name ? value : capitalizeLabel(value), word: true };
    })
    .filter((part) => part.text !== "");
}

export function previewSentences(locale: UiLocale, labels: ResolvedLabels): PreviewSentence[] {
  const all = phrases(locale, labels);
  return (["main", "new", "by", "changed", "single"] as const).map((id) => ({
    id,
    caption: all[id][0],
    parts: render(all[id][1], labels),
  }));
}
