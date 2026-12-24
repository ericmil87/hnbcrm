// Catálogo de produtos (módulo `catalog`): regras puras, sem Convex.
// Genérico de propósito: serve a qualquer negócio que venda itens com preço.
// Preço é SEMPRE inteiro em centavos; a busca é determinística (mesma entrada,
// mesma ordem), porque o atendente de IA vai responder a partir dela.
import type { CatalogAvailability } from "./catalogTypes";
import { foldForSearch } from "./searchFold";
import { wordForms } from "./wordForms";

export const CATALOG_LIMITS = {
  code: 80,
  name: 200,
  brand: 80,
  category: 80,
  description: 4000,
  imageUrl: 2000,
  images: 10,
  aliases: 20,
  tags: 20,
  shortText: 80,
  attributes: 30,
  attributeValue: 500,
  variants: 100,
  priceCents: 1_000_000_000, // 10 milhões na moeda da org
  quantity: 1_000_000_000,
} as const;

export type { CatalogAvailability };

/** Produto (padrão) ou serviço: muda os textos da tela e o que o atendente diz. */
export type CatalogItemType = "product" | "service";

/**
 * Como o preço é apresentado. `fixed` (padrão): o valor do cadastro. `from`: "A partir de" o valor
 * (o final depende da escolha). `on_quote`: sem valor; o cliente vê "Valor sob consulta" e o
 * preço guardado é sempre 0 (nunca mostrado).
 */
export type CatalogPriceMode = "fixed" | "from" | "on_quote";

/** Preço que entra numa soma (pedido): só o fixo. */
export function hasFixedPrice(p: { priceMode?: CatalogPriceMode }): boolean {
  return (p.priceMode ?? "fixed") === "fixed";
}

export type CatalogVariant = {
  name: string;
  code?: string;
  priceCents?: number;
  availability?: CatalogAvailability;
  /** Informativo: o módulo não dá baixa de estoque. */
  quantity?: number;
};

export type CatalogAttribute = { name: string; value: string };

export type CatalogProductInput = {
  code?: string;
  /**
   * Código do produto num sistema externo (ERP, loja virtual): liga o produto à fonte para sincronizar.
   * Único por organização quando preenchido. Não entra na busca do atendente.
   */
  externalCode?: string;
  name: string;
  aliases?: string[];
  brand?: string;
  category?: string;
  description?: string;
  /** Ausente = produto. Gravado só quando é serviço. */
  itemType?: CatalogItemType;
  /** Ausente = fixo. Gravado só quando não é fixo. */
  priceMode?: CatalogPriceMode;
  priceCents: number;
  /** Preço "de" (riscado). Só existe quando é maior que o atual e o preço é fixo. */
  compareAtPriceCents?: number;
  availability?: CatalogAvailability;
  visible?: boolean;
  /** A primeira é a principal. Além do teto, as extras são descartadas. */
  imageUrls?: string[];
  tags?: string[];
  attributes?: CatalogAttribute[];
  variants?: CatalogVariant[];
};

export type CatalogProductData = Omit<CatalogProductInput, "code" | "availability" | "visible" | "imageUrls" | "aliases" | "tags" | "attributes" | "variants"> & {
  code: string;
  availability: CatalogAvailability;
  visible: boolean;
  imageUrls: string[];
  aliases: string[];
  tags: string[];
  attributes: CatalogAttribute[];
  variants: CatalogVariant[];
  sortName: string;
  searchText: string;
};

export class CatalogValidationError extends Error {}

function fail(message: string): never {
  throw new CatalogValidationError(message);
}

function clean(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function optionalText(value: string | undefined, max: number, label: string): string | undefined {
  const text = clean(value);
  if (!text) return undefined;
  if (text.length > max) fail(`${label}: máximo de ${max} caracteres`);
  return text;
}

function requiredCents(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > CATALOG_LIMITS.priceCents) {
    fail(`${label} inválido`);
  }
  return value;
}

export const PRICE_REQUIRED = "Informe um preço maior que zero ou use Sob consulta";
export const PRICE_ON_QUOTE = "Este item é sob consulta. Para dar um preço, informe também a forma: preço fixo ou a partir de.";

/** O que o item tem gravado, para não cobrar de novo um preço 0 de antes da regra. */
export type StoredPrices = Pick<CatalogProductInput, "priceCents" | "priceMode" | "variants">;

/** Preço próprio da variação: ausente = o do item; 0 sairia como "R$ 0,00". */
function variantCents(value: number, name: string, stored: StoredPrices | undefined): number {
  const label = `Preço da variação ${name}`;
  if (value === 0 && stored?.variants?.some((v) => v.priceCents === 0 && foldForSearch(clean(v.name)) === foldForSearch(name))) return 0;
  return requiredCents(value, label) || fail(`${label}: informe um valor maior que zero ou deixe sem preço próprio`);
}

/**
 * Item sob consulta que recebe um valor SEM a forma de preço: seria descartado em silêncio (o guardado é sempre 0).
 * 0 é o próprio valor guardado (tela antiga que devolve o que leu) e passa.
 */
export function assertPriceModeSent(
  sent: { priceMode?: CatalogPriceMode; priceCents?: number },
  current: { priceMode?: CatalogPriceMode },
): void {
  if (current.priceMode === "on_quote" && sent.priceMode === undefined && sent.priceCents) fail(PRICE_ON_QUOTE);
}

/** Lista sem repetidos (comparação sem acento nem caixa), na ordem de entrada. */
function uniqueList(values: string[] | undefined, max: number, label: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values ?? []) {
    const text = optionalText(raw, CATALOG_LIMITS.shortText, label);
    if (!text) continue;
    const key = foldForSearch(text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  if (out.length > max) fail(`${label}: máximo de ${max} itens`);
  return out;
}

/** Parte legível de um código derivado (produto sem código próprio). */
function slug(text: string): string {
  return foldForSearch(text).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * Código de quem não tem código: derivado de nome + marca, estável entre
 * importações. Dois produtos com o mesmo nome e marca colidem, e a importação
 * avisa em vez de escolher um deles.
 */
export function derivedCode(name: string, brand?: string): string {
  const base = [slug(name), slug(brand ?? "")].filter(Boolean).join("--");
  return `auto:${base}`.slice(0, CATALOG_LIMITS.code);
}

/**
 * `auto:<nome>--<marca>~<6 aleatórios>`: o código derivado que não pode ser o próprio derivado, porque é de item de gestão ou
 * porque o derivado já tem dono (`freeAutoCode`, lib/catalogAccess.ts). Aleatório: um número em ordem contaria os itens de
 * mesmo nome. Começa por letra, para não se confundir com o sufixo numérico (`~2`) de itens antigos. O nome nunca gera "~".
 */
const RANDOM_SUFFIX = /~[a-z][a-z0-9]{5}$/;
const AUTO_SUFFIX = /~(?:\d{1,4}|[a-z][a-z0-9]{5})$/;
const isAutoCode = (code: string): boolean => code.startsWith("auto:");
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const BASE36 = `${LETTERS}0123456789`;
export function autoCodeWithSuffix(base: string): string {
  const random = crypto.getRandomValues(new Uint32Array(6));
  return `${base}~${[...random].map((n, i) => (i === 0 ? LETTERS[n % 26] : BASE36[n % 36])).join("")}`;
}
/** Código automático que diz algo sobre os outros itens: o derivado puro ou o sufixo numérico antigo. */
export const isGuessableAutoCode = (code: string): boolean => isAutoCode(code) && !RANDOM_SUFFIX.test(code);

/** Sufixo numérico (`~2`), que os itens antigos tinham e a recodificação trocou. */
export const isNumberedAutoCode = (code: string): boolean => isAutoCode(code) && /~\d{1,4}$/.test(code);

/** O código derivado sem o sufixo (o que uma planilha sem código produz); código digitado volta igual. */
export const autoCodeBase = (code: string): string => (isAutoCode(code) ? code.replace(AUTO_SUFFIX, "") : code);

/** Tamanho máximo deste código: o sufixo do automático não conta (cortar o nome juntaria itens diferentes). */
export const codeLimitOf = (code: string): number => CATALOG_LIMITS.code + code.length - autoCodeBase(code).length;

/** Quem cadastra não digitou código: o gravado será o derivado. */
export const hasNoCode = (input: { code?: string }): boolean => !clean(input.code);

/** Quem cadastra digitou um código automático (`auto:…`), que contém o nome de um item. */
export const typedAutoCode = (input: { code?: string }): boolean => isAutoCode(clean(input.code));

export function catalogSearchText(p: {
  code: string;
  name: string;
  aliases: string[];
  brand?: string;
  category?: string;
  tags: string[];
  variants: CatalogVariant[];
  /** Só os VALORES entram (perfil: "noite; academia"); o nome do atributo seria ruído. */
  attributes?: CatalogAttribute[];
}): string {
  const parts = [
    p.name,
    ...p.aliases,
    p.brand,
    p.category,
    ...p.tags,
    ...(p.attributes ?? []).map((a) => a.value),
    ...p.variants.flatMap((v) => [v.name, v.code]),
    isAutoCode(p.code) ? undefined : p.code,
  ];
  return foldForSearch(parts.filter(Boolean).join(" "));
}

/**
 * Valida e normaliza um produto. Lança `CatalogValidationError` em PT-BR. `stored` = o item que recebe a alteração: preço 0
 * é recusado no cadastro e quando o preço ou a forma mudam, mas quem já está a 0 muda nos outros campos.
 */
export function normalizeProduct(input: CatalogProductInput, stored?: StoredPrices): CatalogProductData {
  const name = optionalText(input.name, CATALOG_LIMITS.name, "Nome") ?? fail("Nome é obrigatório");
  const brand = optionalText(input.brand, CATALOG_LIMITS.brand, "Marca");
  const code = optionalText(input.code, codeLimitOf(clean(input.code)), "Código") ?? derivedCode(name, brand);
  const externalCode = optionalText(input.externalCode, CATALOG_LIMITS.code, "Código externo");
  const itemType: CatalogItemType = input.itemType === "service" ? "service" : "product";
  const priceMode: CatalogPriceMode = input.priceMode === "from" || input.priceMode === "on_quote" ? input.priceMode : "fixed";
  // Sob consulta não tem valor: o guardado é 0 e nada de preço "de" nem preço de variação.
  const onQuote = priceMode === "on_quote";
  const priceCents = onQuote ? 0 : requiredCents(input.priceCents, "Preço");
  // Valor 0 seria dito ao cliente como "R$ 0,00": quem não tem preço usa "sob consulta".
  const kept = stored !== undefined && stored.priceCents === priceCents && (stored.priceMode ?? "fixed") === priceMode;
  if (priceMode === "from" && priceCents === 0 && !kept) fail('Informe o valor de "A partir de"');
  if (priceMode === "fixed" && priceCents === 0 && !kept) fail(PRICE_REQUIRED);

  let compareAtPriceCents: number | undefined;
  // "A partir de R$ X" com preço riscado confundiria o cliente: promoção só no preço fixo.
  if (input.compareAtPriceCents !== undefined && priceMode === "fixed") {
    const value = requiredCents(input.compareAtPriceCents, "Preço original");
    // "De R$ 10 por R$ 10" não é promoção: o campo some.
    if (value > priceCents) compareAtPriceCents = value;
  }

  const imageUrls: string[] = [];
  for (const raw of input.imageUrls ?? []) {
    const url = optionalText(raw, CATALOG_LIMITS.imageUrl, "Imagem");
    if (!url) continue;
    // `http` só para o próprio computador (ambiente de desenvolvimento e teste).
    if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])\S+$/i.test(url)) fail("Imagem: use um endereço https://");
    if (!imageUrls.includes(url) && imageUrls.length < CATALOG_LIMITS.images) imageUrls.push(url);
  }

  const variants: CatalogVariant[] = [];
  const variantNames = new Set<string>();
  for (const v of input.variants ?? []) {
    const vName = optionalText(v.name, CATALOG_LIMITS.shortText, "Variação") ?? fail("Variação sem nome");
    const key = foldForSearch(vName);
    if (variantNames.has(key)) fail(`Variação repetida: ${vName}`);
    variantNames.add(key);
    const vCode = optionalText(v.code, CATALOG_LIMITS.code, "Código da variação");
    if (v.quantity !== undefined && (!Number.isInteger(v.quantity) || v.quantity < 0 || v.quantity > CATALOG_LIMITS.quantity)) {
      fail(`Quantidade inválida na variação ${vName}`);
    }
    variants.push({
      name: vName,
      ...(vCode ? { code: vCode } : {}),
      ...(v.priceCents !== undefined && !onQuote ? { priceCents: variantCents(v.priceCents, vName, stored) } : {}),
      ...(v.availability ? { availability: v.availability } : {}),
      ...(v.quantity !== undefined ? { quantity: v.quantity } : {}),
    });
  }
  if (variants.length > CATALOG_LIMITS.variants) fail(`Máximo de ${CATALOG_LIMITS.variants} variações`);

  const attributes: CatalogAttribute[] = [];
  for (const a of input.attributes ?? []) {
    const aName = optionalText(a.name, CATALOG_LIMITS.shortText, "Atributo");
    const aValue = optionalText(a.value, CATALOG_LIMITS.attributeValue, `Atributo ${aName ?? ""}`.trim());
    if (aName && aValue) attributes.push({ name: aName, value: aValue });
  }
  if (attributes.length > CATALOG_LIMITS.attributes) fail(`Máximo de ${CATALOG_LIMITS.attributes} atributos`);

  const aliases = uniqueList(input.aliases, CATALOG_LIMITS.aliases, "Apelidos");
  const tags = uniqueList(input.tags, CATALOG_LIMITS.tags, "Etiquetas");
  const category = optionalText(input.category, CATALOG_LIMITS.category, "Categoria");
  // A descrição preserva as quebras de linha.
  const description = (input.description ?? "").trim() || undefined;
  if (description && description.length > CATALOG_LIMITS.description) {
    fail(`Descrição: máximo de ${CATALOG_LIMITS.description} caracteres`);
  }

  return {
    code,
    ...(externalCode ? { externalCode } : {}),
    name,
    aliases,
    ...(brand ? { brand } : {}),
    ...(category ? { category } : {}),
    ...(description ? { description } : {}),
    ...(itemType === "service" ? { itemType } : {}),
    ...(priceMode !== "fixed" ? { priceMode } : {}),
    priceCents,
    ...(compareAtPriceCents !== undefined ? { compareAtPriceCents } : {}),
    availability: input.availability ?? "available",
    visible: input.visible ?? true,
    imageUrls,
    tags,
    attributes,
    variants,
    sortName: foldForSearch(name),
    searchText: catalogSearchText({ code, name, aliases, brand, category, tags, variants, attributes }),
  };
}

// ── Alterações em massa ────────────────────────────────────────────────────

export type CatalogBulkChange =
  | { kind: "availability"; availability: CatalogAvailability }
  | { kind: "visible"; visible: boolean }
  /** Texto vazio limpa o campo. */
  | { kind: "category"; category: string }
  | { kind: "brand"; brand: string }
  /** Reajuste em %; vale também para o preço próprio das variações. */
  | { kind: "priceAdjust"; percent: number }
  /** Preço de UM produto (edição rápida); sem `compareAtPriceCents`, o preço "de" sai. */
  | { kind: "price"; priceCents: number; compareAtPriceCents?: number };

export const PRICE_ADJUST_RANGE = { min: -90, max: 500 } as const;

/** Preço reajustado, em centavos inteiros (a mesma conta vale na prévia da tela). */
export function adjustCents(cents: number, percent: number): number {
  return Math.round((cents * (100 + percent)) / 100);
}

/** O produto com a alteração aplicada, ainda por validar com `normalizeProduct`. */
export function applyBulkChange(product: CatalogProductInput, change: CatalogBulkChange): CatalogProductInput {
  switch (change.kind) {
    case "availability":
      return { ...product, availability: change.availability };
    case "visible":
      return { ...product, visible: change.visible };
    case "category":
      return { ...product, category: change.category };
    case "brand":
      return { ...product, brand: change.brand };
    case "price":
      assertPriceModeSent(change, product);
      return { ...product, priceCents: change.priceCents, compareAtPriceCents: change.compareAtPriceCents };
    case "priceAdjust": {
      const { percent } = change;
      if (!Number.isFinite(percent) || percent < PRICE_ADJUST_RANGE.min || percent > PRICE_ADJUST_RANGE.max) {
        fail(`Reajuste: use um valor entre ${PRICE_ADJUST_RANGE.min}% e ${PRICE_ADJUST_RANGE.max}%`);
      }
      return {
        ...product,
        priceCents: adjustCents(product.priceCents, percent),
        variants: product.variants?.map((v) =>
          v.priceCents === undefined ? v : { ...v, priceCents: adjustCents(v.priceCents, percent) },
        ),
      };
    }
  }
}

// ── Busca determinística ───────────────────────────────────────────────────

const STOPWORDS = new Set(
  "a o as os um uma de da do das dos e em no na para pra por com sem que tem voces voce vcs vc qual quanto custa valor preco quero queria gostaria me manda ver ai oi ola bom boa dia tarde noite".split(" "),
);

/** Termos significativos de uma pergunta ("quanto custa a base X?" → base, x). */
export function searchTokens(query: string): string[] {
  const all = foldForSearch(query).split(/[^a-z0-9]+/).filter(Boolean);
  const useful = all.filter((t) => !STOPWORDS.has(t));
  return [...new Set(useful.length > 0 ? useful : all)].slice(0, 12);
}

export type RankableProduct = {
  code: string;
  name: string;
  aliases: string[];
  sortName: string;
  searchText: string;
  availability?: CatalogAvailability;
};

/** Termo digitado → palavras parecidas do catálogo (erro de digitação). */
export type SpellingAlternatives = Map<string, string[]>;

export const MIN_FUZZY_LENGTH = 4;
const MAX_ALTERNATIVES = 3;

/** Só palavra: medida, cor e código com número nunca são "corrigidos". */
export function canCorrect(token: string): boolean {
  return token.length >= MIN_FUZZY_LENGTH && /^[a-z]+$/.test(token);
}

/** Erros aceitos numa correção do termo. */
export function spellingDistance(token: string): 1 | 2 {
  return token.length >= 7 ? 2 : 1;
}

/** Letras presentes na palavra, um bit por letra. */
function letterMask(word: string): number {
  let mask = 0;
  for (let i = 0; i < word.length; i++) mask |= 1 << (word.charCodeAt(i) - 97);
  return mask;
}

function bitCount(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count++;
  return count;
}

/** Distância de edição com troca de letras vizinhas; para ao passar de `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let older: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, older[j - 2] + 1);
      current.push(value);
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    older = previous;
    previous = current;
  }
  return previous[b.length];
}

/** As palavras do vocabulário mais próximas do termo (até 3, ordem estável). */
export function closestWords(token: string, vocabulary: Iterable<string>): string[] {
  if (!canCorrect(token)) return [];
  let best: number = spellingDistance(token);
  const letters = letterMask(token);
  let found: string[] = [];
  for (const word of vocabulary) {
    if (!canCorrect(word)) continue;
    // Cada erro muda no máximo duas letras do conjunto: descarta a maioria sem calcular a distância.
    if (bitCount(letters ^ letterMask(word)) > 2 * best) continue;
    const distance = editDistance(token, word, best);
    if (distance > best) continue;
    if (distance < best) {
      best = distance;
      found = [];
    }
    found.push(word);
  }
  return found.sort().slice(0, MAX_ALTERNATIVES);
}

/** O termo está no produto: palavra inteira, singular ou plural dela, começo de palavra ou correção. */
function matchToken(words: string[], token: string, alternatives?: SpellingAlternatives) {
  if (words.includes(token)) return { kind: "whole" as const, word: token };
  const other = wordForms(token).find((form) => words.includes(form));
  if (other) return { kind: "form" as const, word: other };
  // Começo de palavra só a partir de 3 letras: "de" não casa "depilação".
  if (token.length >= 3 && words.some((w) => w.startsWith(token))) return { kind: "prefix" as const, word: token };
  const word = alternatives?.get(token)?.find((w) => words.includes(w));
  return word ? { kind: "corrected" as const, word } : null;
}

const MATCH_POINTS = { whole: [10, 5], form: [8, 5], prefix: [5, 5], corrected: [3, 3] } as const;
// Quem pergunta começa pelo tipo do produto ("esmalte vermelho"): no empate,
// o nome com o primeiro termo vence o que só tem o complemento.
const FIRST_TERM_BONUS = 10;

/** Quantos termos da consulta o produto atende (para medir "tão parecido quanto"). */
export function matchedTerms(product: RankableProduct, query: string, alternatives?: SpellingAlternatives): number {
  const words = product.searchText.split(/[^a-z0-9]+/).filter(Boolean);
  return searchTokens(query).filter((token) => matchToken(words, token, alternatives)).length;
}

/**
 * Pontua um produto para a consulta. 0 = não casa.
 * 1000 código exato; 900 nome ou apelido exato; depois pela fração dos termos
 * presentes (palavra inteira vale mais que o singular ou plural dela, e este mais que começo de palavra), com bônus quando
 * os termos estão no nome ou num apelido. Palavra corrigida vale menos que a
 * escrita certa.
 */
export function scoreProduct(product: RankableProduct, query: string, alternatives?: SpellingAlternatives): number {
  const folded = foldForSearch(query).replace(/\s+/g, " ").trim();
  if (!folded) return 0;
  if (foldForSearch(product.code) === folded) return 1000;
  const names = [product.name, ...product.aliases].map((n) => foldForSearch(n).replace(/\s+/g, " ").trim());
  if (names.includes(folded)) return 900;

  const tokens = searchTokens(query);
  if (tokens.length === 0) return 0;
  const words = product.searchText.split(/[^a-z0-9]+/).filter(Boolean);
  const nameWords = new Set(names.join(" ").split(/[^a-z0-9]+/).filter(Boolean));
  let points = 0;
  let matched = 0;
  tokens.forEach((token, index) => {
    const match = matchToken(words, token, alternatives);
    if (!match) return;
    matched++;
    const [base, inName] = MATCH_POINTS[match.kind];
    points += base;
    if (!nameWords.has(match.word)) return;
    points += inName;
    if (index === 0) points += FIRST_TERM_BONUS;
  });
  if (matched === 0) return 0;
  return Math.round((matched / tokens.length) * 500) + points;
}

export const AVAILABILITY_ORDER: Record<CatalogAvailability, number> = { available: 0, on_request: 1, reserved: 2, unavailable: 3 };

/**
 * Ordena por pontuação; no empate, o disponível vem antes e depois valem nome e
 * código, para a ordem ser estável.
 */
export function rankProducts<T extends RankableProduct>(
  products: T[],
  query: string,
  alternatives?: SpellingAlternatives,
): { product: T; score: number }[] {
  return products
    .map((product) => ({ product, score: scoreProduct(product, query, alternatives) }))
    .filter((r) => r.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        AVAILABILITY_ORDER[a.product.availability ?? "available"] - AVAILABILITY_ORDER[b.product.availability ?? "available"] ||
        a.product.sortName.localeCompare(b.product.sortName) ||
        a.product.code.localeCompare(b.product.code),
    );
}
