/**
 * Preço escrito nos textos do atendente (módulo `catalog`): quando o conhecimento ou as instruções têm um valor em reais
 * de item que existe no catálogo, o catálogo é a fonte. A trava deixa de liberar o valor do texto
 * (`renderCatalogReply`) e o editor avisa. Nada é apagado.
 *
 * Só item da equipe e visível, com os olhos da IA (item de gestão nunca); organização sem nenhum não confere nada. Quem
 * decide se o trecho fala do item é `itemCiter` (`lib/catalogAi.ts`). Os tetos valem em ordem de texto: o valor que
 * passa deles sai em `unchecked`, e a trava segura SÓ esses. Frete, taxa e pedido mínimo não gastam o teto nem ficam sem
 * conferir.
 */
import { v } from "convex/values";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { readAgentTexts } from "./lib/agentProfileTexts";
import { aiCatalogViewer, getVisibleItemByCode, requireCatalogReader, searchVisibleTerm, takeVisibleItems, type CatalogAiViewer } from "./lib/catalogAccess";
import { searchTokens } from "./lib/catalog";
import { searchForms } from "./lib/wordForms";
import { companyValues, itemCiter, possibleItemValues, separateCharges } from "./lib/catalogAi";
import { pricedAt } from "./lib/catalogPrice";
import { getModules } from "./lib/orgModules";
import { hasPermission } from "./lib/permissions";
import { catalogPriceModeValidator } from "./schema";

export const KNOWLEDGE_PRICE_LIMITS = {
  /** Valores conferidos, somando os textos (sem os de cobrança à parte). */
  values: 300,
  /** Palavras distintas procuradas no índice (as formas de uma palavra contam uma vez); também o teto de códigos e o de trechos inteiros. */
  terms: 150,
  itemsPerTerm: 12,
  /** Itens lidos por palavra de cobrança ("entrega"): só para achar o item que a tem no NOME ("Kit Entrega"). */
  itemsPerCharge: 40,
  /** Itens distintos comparados e tamanho somado de tudo que foi lido, em caracteres: folga para o tempo e a leitura de uma query. */
  items: 1500,
  itemChars: 6_000_000,
  /** Buscas ao mesmo tempo. */
  parallel: 10,
  /** Trechos devolvidos à tela, em cada lista. */
  shown: 20,
} as const;

type TextValue = { textIndex: number; start: number; cents: number; excerpt: string };
type CitedValue = TextValue & { item: Doc<"catalogItems"> };

/** Os valores dos textos que são de item do catálogo, e os que não deu para conferir. */
async function citedValues(ctx: QueryCtx, viewer: CatalogAiViewer, texts: string[]): Promise<{ values: CitedValue[]; unchecked: TextValue[] }> {
  const limits = KNOWLEDGE_PRICE_LIMITS;
  const all = texts.flatMap((text, textIndex) => companyValues(text).map((value) => ({ ...value, textIndex })));
  if (all.length === 0 || (await takeVisibleItems(ctx, viewer, { limit: 1 })).length === 0) return { values: [], unchecked: [] };

  const codes = new Set<string>();
  const words = new Set<string>();
  const charges = new Set<string>();
  let candidates = 0;
  /** `within` = coube nos tetos; o que não couber só fica conferido se citar um item achado pelos outros. */
  const checked = all.map((value) => {
    const charged = separateCharges(value.subject);
    if (charged.length > 0) {
      for (const word of charged) charges.add(word);
      return { ...value, words: [], codes: [], within: true };
    }
    const own = {
      codes: value.subject.split(/\s+/).map((word) => word.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, "")).filter((code) => /\p{L}/u.test(code) && /\d/.test(code)),
      words: searchTokens(value.subject).filter((token) => token.length >= 3 && !/^\d+$/.test(token)),
    };
    const fits = (seen: Set<string>, wanted: string[]) => new Set([...seen, ...wanted]).size <= limits.terms;
    const within = ++candidates <= limits.values && fits(codes, own.codes) && fits(words, own.words);
    if (within) {
      for (const code of own.codes) codes.add(code);
      for (const word of own.words) words.add(word);
    }
    return { ...value, ...own, within };
  });

  const items = new Map<Id<"catalogItems">, Doc<"catalogItems">>();
  const sizes = new Map<Id<"catalogItems">, number>();
  let chars = 0;
  const add = (found: Doc<"catalogItems">[]) => {
    for (const item of found) {
      if (!items.has(item._id)) {
        items.set(item._id, item);
        sizes.set(item._id, JSON.stringify(item).length);
      }
      // Item lido de novo gasta leitura de novo.
      chars += sizes.get(item._id)!;
    }
  };
  /** Procurados de fato: o que ficou para trás quando a leitura encheu não conta. */
  const done = new Set<string>();
  const readAll = async (terms: Iterable<string>, read: (term: string) => Promise<Doc<"catalogItems">[]>) => {
    const queue = [...terms];
    for (let i = 0; i < queue.length && chars < limits.itemChars && items.size < limits.items; i += limits.parallel) {
      const batch = queue.slice(i, i + limits.parallel);
      const found = await Promise.all(batch.map(read));
      for (const [at, term] of batch.entries()) {
        add(found[at]);
        done.add(term);
      }
    }
  };
  /** Palavra comum demais: o item pode ter ficado fora dos primeiros resultados. */
  const crowded = new Set<string>();
  const searchWord = async (word: string) => {
    const found = await Promise.all(searchForms(word).map((term) => searchVisibleTerm(ctx, viewer, { term, limit: limits.itemsPerTerm })));
    if (found.some((part) => part.length >= limits.itemsPerTerm)) crowded.add(word);
    return found.flat();
  };
  await readAll(codes, async (code) => {
    const item = await getVisibleItemByCode(ctx, viewer, code);
    return item ? [item] : [];
  });
  await readAll(charges, async (word) => (await Promise.all(searchForms(word).map((term) => searchVisibleTerm(ctx, viewer, { term, limit: limits.itemsPerCharge })))).flat());
  await readAll(words, searchWord);

  const cite = itemCiter([...items.values()]);
  const cited = checked.map((value) => ({ ...value, item: cite(value.subject) }));
  // Sem item e com palavra comum: procura o trecho inteiro, em que o item com mais palavras dele vem primeiro.
  const pending = cited.filter((value) => value.within && !value.item && value.words.some((word) => crowded.has(word)));
  const phraseOf = (value: { words: string[] }) => value.words.join(" ");
  const phrases = [...new Set(pending.map(phraseOf))].slice(0, limits.terms);
  await readAll(phrases, (term) => searchVisibleTerm(ctx, viewer, { term, limit: limits.itemsPerTerm }));
  const citeAgain = pending.length > 0 ? itemCiter([...items.values()]) : cite;
  const missed = new Set(pending.filter((value) => !done.has(phraseOf(value))));

  const values: CitedValue[] = [];
  const unchecked: TextValue[] = [];
  for (const value of cited) {
    const { textIndex, start, cents, excerpt } = value;
    const item = value.item ?? citeAgain(value.subject);
    if (item) values.push({ textIndex, start, cents, excerpt, item });
    else if (!value.within || missed.has(value) || ![...value.codes, ...value.words].every((term) => done.has(term))) {
      unchecked.push({ textIndex, start, cents, excerpt });
    }
  }
  return { values, unchecked };
}

/** Atendente: os itens que os textos citam com valor e os valores não conferidos (`start` em `texts[textIndex]`); a trava não libera nenhum dos dois. */
export const internalCitedItems = internalQuery({
  args: { organizationId: v.id("organizations"), texts: v.array(v.string()) },
  returns: v.object({
    items: v.array(v.object({ code: v.string(), name: v.string(), aliases: v.array(v.string()) })),
    unchecked: v.array(v.object({ textIndex: v.number(), start: v.number() })),
  }),
  handler: async (ctx, args) => {
    if (!(await getModules(ctx, args.organizationId)).catalog) return { items: [], unchecked: [] };
    const { values, unchecked } = await citedValues(ctx, aiCatalogViewer(args.organizationId), args.texts);
    const items = new Map(values.map(({ item }) => [item._id, { code: item.code, name: item.name, aliases: item.aliases }]));
    return { items: [...items.values()], unchecked: unchecked.map(({ textIndex, start }) => ({ textIndex, start })) };
  },
});

/**
 * Editor do conhecimento: trechos GRAVADOS com valor de item do catálogo. Para quem edita os textos (`settings: manage`)
 * e vê o catálogo; os demais, e o módulo desligado, recebem vazio. `now` = preço vigente.
 */
export const listPriceConflicts = query({
  args: { agentMemberId: v.id("teamMembers"), now: v.number() },
  returns: v.object({
    currency: v.string(),
    conflicts: v.array(
      v.object({
        source: v.union(v.literal("knowledge"), v.literal("persona")),
        excerpt: v.string(),
        textCents: v.number(),
        itemId: v.id("catalogItems"),
        itemName: v.string(),
        priceCents: v.number(),
        priceMode: v.optional(catalogPriceModeValidator),
      }),
    ),
    /** Trechos com valor que não deu para conferir (tetos ou falha): o atendente não repete estes valores. Os primeiros `shown`. */
    unchecked: v.array(v.object({ source: v.union(v.literal("knowledge"), v.literal("persona")), excerpt: v.string() })),
    /** Há trecho sem conferir, ou mais do que cabe nas listas. */
    partial: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const empty = { currency: "BRL", conflicts: [], unchecked: [], partial: false };
    const agent = await ctx.db.get(args.agentMemberId);
    if (!agent || agent.type !== "ai" || !agent.agentProfile) return empty;
    const viewer = await requireCatalogReader(ctx, agent.organizationId);
    if (!viewer || !hasPermission(viewer.permissions, "settings", "manage")) return empty;
    const priced = pricedAt(args.now);
    const texts = await readAgentTexts(ctx, agent);
    const sources = ["knowledge", "persona"] as const;
    const written = [texts.knowledge ?? "", texts.systemPrompt ?? ""];
    let checked: Awaited<ReturnType<typeof citedValues>>;
    try {
      checked = await citedValues(ctx, aiCatalogViewer(agent.organizationId), written);
    } catch (e) {
      // O editor segue funcionando e a tela mostra o que não deu para conferir. Só o tipo do erro vai ao log.
      console.warn(JSON.stringify({ event: "catalogKnowledgeFailed", where: "editor", error: e instanceof Error ? e.name : "erro" }));
      const possible = written.map((text) => new Set(possibleItemValues(text)));
      checked = {
        values: [],
        unchecked: written.flatMap((text, textIndex) => companyValues(text).filter(({ start }) => possible[textIndex].has(start)).map((value) => ({ ...value, textIndex }))),
      };
    }
    const { values, unchecked } = checked;
    const { shown } = KNOWLEDGE_PRICE_LIMITS;
    const org = await ctx.db.get(agent.organizationId);
    return {
      currency: org?.settings.currency ?? "BRL",
      conflicts: values.slice(0, shown).map(({ textIndex, cents, excerpt, item }) => {
        const { priceCents, priceMode } = priced(item);
        return {
          source: sources[textIndex],
          excerpt,
          textCents: cents,
          itemId: item._id,
          itemName: item.name,
          priceCents,
          ...(priceMode ? { priceMode } : {}),
        };
      }),
      unchecked: unchecked.slice(0, shown).map(({ textIndex, excerpt }) => ({ source: sources[textIndex], excerpt })),
      partial: unchecked.length > 0 || values.length > shown,
    };
  },
});
