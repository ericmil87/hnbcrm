/** Rules of the "Palavras do seu negócio" form (Configurações). Pure; the server rules live in `setOrgLabels`. */
import {
  GENERAL_LABELS,
  LABEL_KEYS,
  LABEL_MAX_LENGTH,
  SEGMENT_LABELS,
  cleanLabelText,
  type LabelGender,
  type LabelKey,
  type LabelWord,
  type OrgLabels,
} from "../../convex/lib/orgLabels";
import type { UiLocale } from "../../convex/lib/uiLocale";

/** `null` = the default of the line of business (nothing stored; shown translated). */
export type DraftWord = LabelWord | null;
/** Only the keys the person touched; the others follow what the server has. */
export type LabelEdits = Partial<Record<LabelKey, DraftWord>>;

const word = (one: string, many: string, gender: LabelGender = "m"): LabelWord => ({ one, many, gender });
type ByLocale = Record<UiLocale, LabelWord>;

const from = (segment: keyof typeof SEGMENT_LABELS, key: LabelKey): ByLocale => ({
  "pt-BR": SEGMENT_LABELS[segment]["pt-BR"][key],
  es: SEGMENT_LABELS[segment].es[key],
  en: SEGMENT_LABELS[segment].en[key],
});

/** Tap suggestions, in the order of the approved design. */
const SUGGESTIONS: Record<LabelKey, ReadonlyArray<{ id: string; words: ByLocale }>> = {
  deal: [
    { id: "venda", words: { "pt-BR": GENERAL_LABELS["pt-BR"].deal, es: GENERAL_LABELS.es.deal, en: GENERAL_LABELS.en.deal } },
    { id: "reserva", words: from("hotelaria", "deal") },
    { id: "tratamento", words: from("saude", "deal") },
    {
      id: "consulta",
      words: { "pt-BR": word("consulta", "consultas", "f"), es: word("consulta", "consultas", "f"), en: word("appointment", "appointments", "f") },
    },
    { id: "matricula", words: from("educacao", "deal") },
    {
      id: "contrato",
      words: { "pt-BR": word("contrato", "contratos"), es: word("contrato", "contratos"), en: word("contract", "contracts") },
    },
  ],
  contact: [
    { id: "lead", words: from("imobiliaria", "contact") },
    { id: "cliente", words: from("ecommerce", "contact") },
    { id: "paciente", words: from("saude", "contact") },
    {
      id: "hospede",
      words: { "pt-BR": word("hóspede", "hóspedes"), es: word("huésped", "huéspedes"), en: word("guest", "guests") },
    },
    { id: "interessado", words: from("educacao", "contact") },
  ],
  member: [
    { id: "corretor", words: from("imobiliaria", "member") },
    { id: "vendedor", words: from("ecommerce", "member") },
    { id: "atendente", words: from("hotelaria", "member") },
    { id: "terapeuta", words: from("saude", "member") },
  ],
};

export interface Suggestion {
  id: string;
  word: LabelWord;
}

/** Same word on screen (invisible characters and extra spaces do not count). */
export function sameWord(a: LabelWord, b: LabelWord): boolean {
  return (
    cleanLabelText(a.one) === cleanLabelText(b.one) &&
    cleanLabelText(a.many) === cleanLabelText(b.many) &&
    a.gender === b.gender
  );
}

/** Suggestions in the language of the screen; the default of the line of business is always among them. */
export function suggestionsFor(key: LabelKey, locale: UiLocale, fallback: LabelWord): Suggestion[] {
  const list = SUGGESTIONS[key].map((s) => ({ id: s.id, word: s.words[locale] }));
  return list.some((s) => sameWord(s.word, fallback)) ? list : [{ id: "padrao", word: fallback }, ...list];
}

/** Plural guess while the singular is typed; the person can always correct it. */
export function suggestPlural(one: string, locale: UiLocale): string {
  if (!one) return "";
  if (locale === "en") {
    if (/[^aeiou]y$/i.test(one)) return `${one.slice(0, -1)}ies`;
    return /(s|x|ch|sh)$/i.test(one) ? `${one}es` : `${one}s`;
  }
  if (locale === "es") {
    if (/z$/i.test(one)) return `${one.slice(0, -1)}ces`;
    return /[aeiouáéíóú]$/i.test(one) ? `${one}s` : `${one}es`;
  }
  if (/ão$/i.test(one)) return one.replace(/ão$/i, "ões");
  if (/m$/i.test(one)) return one.replace(/m$/i, "ns");
  if (/[rz]$/i.test(one)) return `${one}es`;
  // "papel" -> "papéis"; with the accent earlier in the word, "imóvel" -> "imóveis".
  if (/el$/i.test(one)) return one.replace(/el$/i, /[áéíóú]/i.test(one) ? "eis" : "éis");
  if (/l$/i.test(one)) return one.replace(/l$/i, "is");
  return `${one}s`;
}

/** New singular: the plural follows only while it is still the guess. */
export function withSingular(current: LabelWord, one: string, locale: UiLocale): LabelWord {
  const follows = current.many === suggestPlural(current.one, locale);
  return { ...current, one, many: follows ? suggestPlural(one, locale) : current.many };
}

export type WordFieldError = "empty" | "long";

export function fieldError(text: string): WordFieldError | undefined {
  const clean = cleanLabelText(text);
  if (!clean) return "empty";
  return clean.length > LABEL_MAX_LENGTH ? "long" : undefined;
}

export const draftOf = (key: LabelKey, edits: LabelEdits, saved: OrgLabels): DraftWord => {
  const edited = edits[key];
  return edited !== undefined ? edited : (saved[key] ?? null);
};

const sameDraft = (a: DraftWord, b: DraftWord): boolean => (a === null || b === null ? a === b : sameWord(a, b));

/** Keys whose draft differs from what the server has. */
export function dirtyKeys(edits: LabelEdits, saved: OrgLabels): LabelKey[] {
  return LABEL_KEYS.filter((key) => !sameDraft(draftOf(key, edits, saved), saved[key] ?? null));
}

export function isInvalid(edits: LabelEdits, saved: OrgLabels): boolean {
  return LABEL_KEYS.some((key) => {
    const draft = draftOf(key, edits, saved);
    return draft !== null && Boolean(fieldError(draft.one) || fieldError(draft.many));
  });
}

/** What `setOrgLabels` receives: only the changed keys; both words empty removes the label. */
export function labelsPatch(edits: LabelEdits, saved: OrgLabels, defaults: Record<LabelKey, LabelWord>): OrgLabels {
  const patch: OrgLabels = {};
  for (const key of dirtyKeys(edits, saved)) {
    const draft = draftOf(key, edits, saved);
    patch[key] = draft
      ? { one: cleanLabelText(draft.one), many: cleanLabelText(draft.many), gender: draft.gender }
      : { one: "", many: "", gender: defaults[key].gender };
  }
  return patch;
}

/** After saving: forget the edits that were sent; what was typed meanwhile stays. */
export function editsAfterSave(current: LabelEdits, sent: LabelEdits): LabelEdits {
  const next: LabelEdits = { ...current };
  for (const key of LABEL_KEYS) {
    if (next[key] === sent[key]) delete next[key];
  }
  return next;
}
