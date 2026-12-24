// Produtos que combinam: regras "quando o produto for X, oferecer Y". O sistema,
// não a IA, escolhe o que oferecer. Puro.
import { codeLimitOf } from "./catalog";
import { foldForSearch } from "./searchFold";

export const PAIRING_LIMITS = {
  rules: 100,
  suggestions: 8,
  text: 80,
  /** Tipos de complemento devolvidos numa busca. */
  groups: 3,
  /** Produtos de cada tipo. */
  perGroup: 2,
} as const;

export type PairingSuggestion = { kind: "search"; term: string } | { kind: "product"; code: string };

export type PairingRuleInput = { trigger: string; suggestions: PairingSuggestion[]; active?: boolean };

export class PairingValidationError extends Error {}

function fail(message: string): never {
  throw new PairingValidationError(message);
}

const clean = (value: string) => value.replace(/\s+/g, " ").trim();

export const pairingWords = (text: string) => foldForSearch(text).split(/[^a-z0-9]+/).filter(Boolean);

/** Mesma palavra, aceitando o plural simples ("cera" × "ceras"). */
const sameWord = (a: string, b: string) => a === b || a === `${b}s` || b === `${a}s`;

/** Todas as palavras de `wanted` aparecem, inteiras, no texto. */
export function containsWords(text: string, wanted: string): boolean {
  const have = pairingWords(text);
  const need = pairingWords(wanted);
  return need.length > 0 && need.every((word) => have.some((other) => sameWord(word, other)));
}

export function normalizePairing(input: PairingRuleInput): Required<PairingRuleInput> {
  const trigger = clean(input.trigger);
  if (pairingWords(trigger).length === 0) fail("Diga em que produtos a regra vale");
  if (trigger.length > PAIRING_LIMITS.text) fail(`Use no máximo ${PAIRING_LIMITS.text} caracteres`);
  const seen = new Set<string>();
  const suggestions: PairingSuggestion[] = [];
  for (const raw of input.suggestions) {
    const value = clean(raw.kind === "search" ? raw.term : raw.code);
    if (!value) continue;
    // O código escolhido vale até onde o cadastro aceita (o automático pode ter sufixo).
    const limit = raw.kind === "product" ? codeLimitOf(value) : PAIRING_LIMITS.text;
    if (value.length > limit) fail(`Use no máximo ${limit} caracteres`);
    const key = `${raw.kind}:${foldForSearch(value)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push(raw.kind === "search" ? { kind: "search", term: value } : { kind: "product", code: value });
  }
  if (suggestions.length === 0) fail("Inclua pelo menos um produto para oferecer");
  if (suggestions.length > PAIRING_LIMITS.suggestions) fail(`No máximo ${PAIRING_LIMITS.suggestions} ofertas por regra`);
  return { trigger, suggestions, active: input.active ?? true };
}

export type PairingProduct = { name: string; category?: string; tags: string[]; attributes?: { name: string; value: string }[] };

/** Gatilho por característica: "Ocasião: noite" (nome do atributo, dois-pontos, valor). */
export function traitTrigger(trigger: string): { name: string; value: string } | null {
  const at = trigger.indexOf(":");
  if (at <= 0) return null;
  const name = clean(trigger.slice(0, at));
  const value = clean(trigger.slice(at + 1));
  return name && value ? { name, value } : null;
}

/**
 * A regra vale para o produto quando o nome, a categoria ou uma etiqueta contém
 * as palavras dela; gatilho "Característica: valor" casa pelo perfil do produto
 * (atributo com esse nome cujo valor, separado por ";", é o pedido).
 */
export function ruleApplies(trigger: string, product: PairingProduct): boolean {
  const byTrait = traitTrigger(trigger);
  if (byTrait) {
    const name = foldForSearch(byTrait.name);
    return (product.attributes ?? []).some(
      (a) =>
        foldForSearch(a.name) === name &&
        a.value.split(";").some((part) => {
          const have = pairingWords(part).join(" ");
          const want = pairingWords(byTrait.value).join(" ");
          return have.length > 0 && (have === want || have === `${want}s` || want === `${have}s`);
        }),
    );
  }
  return containsWords([product.name, product.category ?? "", ...product.tags].join(" "), trigger);
}

/** Ofertas das regras ativas que valem para algum dos produtos, sem repetir e na ordem das regras. */
export function suggestionsFor(
  rules: { trigger: string; suggestions: PairingSuggestion[]; active: boolean }[],
  products: PairingProduct[],
): { trigger: string; suggestion: PairingSuggestion }[] {
  const out: { trigger: string; suggestion: PairingSuggestion }[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    if (!rule.active || !products.some((p) => ruleApplies(rule.trigger, p))) continue;
    for (const suggestion of rule.suggestions) {
      const key = JSON.stringify(suggestion).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ trigger: rule.trigger, suggestion });
    }
  }
  return out;
}
