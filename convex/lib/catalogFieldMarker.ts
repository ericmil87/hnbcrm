// Marcador de campo do ramo na resposta do atendente: `{{pN.campo.<chave>}}`. Puro. O modelo não vê nem digita o valor do
// campo (taxa, sinal); o servidor o escreve, então nada depende do idioma da resposta nem de como o modelo traduz o rótulo.
import { fieldHasMoney, fieldMarkerText, findName, renderCatalogReply, type CatalogAiProduct, type CatalogRender, type CatalogSession } from "./catalogAi";
import { foldForSearch } from "./searchFold";

/** Uma moeda digitada logo antes do marcador ("R$ {{…}}") sai junto: o valor já traz a dele. */
const FIELD_MARKER = /(?:(?:R\$|US\$|€)\s*)?(\{\{\s*(p\d+)\.campo\.([a-z][a-z0-9_]*)\s*\}\})/gi;
const ITEM_MARKER = /\{\{\s*(p\d+)(?:\.v\d+)?\.(?:item|preco|preco_anterior|foto|link)\s*\}\}/g;

/** Marcador que também escreve um valor: a palavra de preço antes dele fala dele, e não do marcador seguinte. */
const VALUE_MARKER = /\{\{\s*p\d+(?:\.v\d+)?\.(?:preco|preco_anterior|campo\.[a-z][a-z0-9_]*)\s*\}\}/gi;

/** Cada valor vira um caractere de uso privado enquanto a trava confere o resto: não parece valor digitado nem marcador. */
const HOLD_FROM = 0xe000;
const PRIVATE = /[\uE000-\uF8FF]/g;
const MAX_FIELDS = 100;

type Mention = { start: number; end: number; codes: Set<string> };

const productOf = (session: CatalogSession, ref: string): CatalogAiProduct | undefined => session.products[Number(ref.slice(1)) - 1];

/**
 * As palavras que só um nome do turno tem ("Ipê", "Cedro"): é assim que a conversa os chama. Só as de inicial maiúscula, no
 * nome e no texto, para "jardim" ou "das" não contarem.
 */
function shortNames(session: CatalogSession): { word: string; code: string }[] {
  const generic = new Set([session.view.labels.singular, session.view.labels.plural].map(foldForSearch));
  const all = session.products.map(({ code, name }) => ({ code, words: name.split(/[^\p{L}\d]+/u).filter((w) => w.length >= 3 && /^\p{Lu}/u.test(w)) }));
  return all.flatMap(({ code, words }) =>
    words
      .filter((w) => !generic.has(foldForSearch(w)) && !all.some((other) => other.code !== code && other.words.some((x) => foldForSearch(x) === foldForSearch(w))))
      .map((word) => ({ word, code })),
  );
}

/** Onde o texto fala de um registro do turno: marcador, nome (homônimos juntos; o mais longo ganha) ou nome curto. */
function mentionsIn(session: CatalogSession, text: string): Mention[] {
  const found: Mention[] = [];
  let rest = text.replace(FIELD_MARKER, (marker) => " ".repeat(marker.length));
  const add = (start: number, length: number, codes: string[]) => {
    rest = rest.slice(0, start) + " ".repeat(length) + rest.slice(start + length);
    found.push({ start, end: start + length, codes: new Set(codes) });
  };
  for (const marker of [...rest.matchAll(ITEM_MARKER)]) {
    const product = productOf(session, marker[1]);
    if (product) add(marker.index, marker[0].length, [product.code]);
  }
  for (const { name } of [...session.products].sort((a, b) => b.name.length - a.name.length)) {
    const codes = session.products.filter((p) => findName(p.name, name).some((f) => f.length === p.name.length)).map((p) => p.code);
    for (const { start, length } of findName(rest, name)) add(start, length, codes);
  }
  for (const { word, code } of session.products.length > 1 ? shortNames(session) : []) {
    for (const { start, length } of findName(rest, word)) if (/^\p{Lu}/u.test(rest[start])) add(start, length, [code]);
  }
  return found.sort((a, b) => a.start - b.start);
}

type Span = { start: number; end: number };
/** Um marcador de campo já aceito no texto: o que vem depois dele, sem outro nome, continua falando do mesmo registro. */
type Placed = Span & { code: string };

const SENTENCE_BREAK = /[.!?;](?=\s)|\n/g;
const CLAUSE_BREAK = /[.!?;,](?=\s)|\n|\s(?:e|mas|já|enquanto|y|pero|mientras|and|but|while)(?=\s)/gi;
const PARAGRAPH_BREAK = /\n\s*\n/g;

/** O trecho entre as quebras em volta de `at`. Quebra dentro de um nome ("Casa e Jardim") não conta. */
function around(text: string, breaks: RegExp, at: Span, mentions: Mention[]): Span {
  const cuts = [...text.matchAll(breaks)]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }))
    .filter((cut) => !mentions.some((m) => cut.start >= m.start && cut.end <= m.end));
  return { start: cuts.filter((cut) => cut.end <= at.start).at(-1)?.end ?? 0, end: cuts.find((cut) => cut.start >= at.end)?.start ?? text.length };
}

/**
 * De que registro a frase do marcador fala. A menção mais próxima na mesma oração (antes; senão depois) decide; sem ela, a
 * última da mesma frase. Fora da frase, o assunto só vem do que foi dito desde o último marcador de campo, e só se foi UM
 * registro: depois de uma lista, "o condomínio é X" não diz de qual. `null` = o texto não diz.
 */
function subjectOf(text: string, mentions: Mention[], placed: Placed[], at: Span): Set<string> | "several" | null {
  const inside = (span: Span) => mentions.filter((m) => m.start >= span.start && m.end <= span.end);
  const before = (list: Mention[]) => list.filter((m) => m.end <= at.start);
  const after = (list: Mention[]) => list.filter((m) => m.start >= at.end);

  const clause = inside(around(text, CLAUSE_BREAK, at, mentions));
  const sentence = inside(around(text, SENTENCE_BREAK, at, mentions));
  const near = before(clause).at(-1) ?? after(clause)[0] ?? before(sentence).at(-1);
  if (near) return near.codes;

  const previous = placed.at(-1);
  const said = before(mentions).filter((m) => m.start >= (previous?.end ?? 0));
  const paragraph = around(text, PARAGRAPH_BREAK, at, mentions);
  const here = said.filter((m) => m.start >= paragraph.start);
  const topic = here.length > 0 ? here : said;
  if (topic.length === 0) return previous ? new Set([previous.code]) : (after(sentence)[0]?.codes ?? null);
  const [first] = topic;
  return topic.every((m) => m.codes.size === first.codes.size && [...m.codes].every((code) => first.codes.has(code))) ? first.codes : "several";
}

/** O marcador está na frase do registro dele? Valor igual no registro de que a frase fala também é verdade. */
function attribution(session: CatalogSession, text: string, mentions: Mention[], placed: Placed[], at: Span, own: CatalogAiProduct, key: string): "another" | "unnamed" | null {
  const value = fieldMarkerText(session, own, key);
  const subject = subjectOf(text, mentions, placed, at);
  if (subject === null || subject === "several") {
    const values = new Set(session.products.flatMap((p) => fieldMarkerText(session, p, key) ?? []));
    return values.size > 1 ? "unnamed" : null;
  }
  if (subject.has(own.code)) return null;
  return session.products.some((p) => subject.has(p.code) && fieldMarkerText(session, p, key) === value) ? null : "another";
}

// ── Taxa apresentada como preço ─────────────────────────────────────────────

const words = (list: string) => new Set(list.split(" "));
/** Já dobradas. As que não dizem mais nada além de "quanto custa" e as que nomeiam o preço do negócio. */
const PRICE_WORDS = words("preco valor custo precio costo price cost value aluguel alugueis locacao alquiler arriendo renta rent rental venda venta sale");
/** O que pode ficar entre a palavra de preço e o marcador sem mudar o assunto. */
const PRICE_GLUE = words(
  "e eh es is o a os as el la los las the um uma un una de do da dos das del of no na nos nas em en in por para pra ao dele dela deste desta desse dessa esse essa este esta " +
    "fica sai esta ta custa seria sera hoje atual atualmente total mensal mensual monthly anual mes ano month cada so apenas",
);
/** Liga um nome ao preço dele: "las expensas tienen un valor de", "o condomínio no valor de". */
const OWNER_LINK = words("de do da del of tem ten tiene tienen has have com con with no na in em en");
const ARTICLES = words("o a el la the um uma un una");

const tokens = (text: string) => foldForSearch(text).split(/[^a-z0-9²]+/).filter(Boolean);

/**
 * "O aluguel do Ipê é {{p1.campo.condominio}}" e "{{…}} de aluguel" dão a taxa como se fosse o preço. Só quando a palavra de
 * preço fala direto do marcador: com outro nome entre eles ("o valor do condomínio é", "las expensas tienen un valor de"),
 * ou sendo ela o nome do campo, passa. Um idioma que a lista não conhece também passa.
 */
function saidAsPrice(session: CatalogSession, text: string, mentions: Mention[], at: Span, key: string): boolean {
  const { labels, fields } = session.view;
  const label = tokens(fields.find((d) => d.key === key)?.label ?? "");
  const named = new Set([...label, ...key.split("_")]);
  const item = new Set([...tokens(labels.singular), ...tokens(labels.plural)]);
  const isGlue = (word: string) => PRICE_GLUE.has(word) || PRICE_WORDS.has(word) || item.has(word);
  // Nome do registro não é assunto; outro valor escrito ali encerra o trecho.
  let bare = text;
  for (const m of mentions) bare = bare.slice(0, m.start) + " ".repeat(m.end - m.start) + bare.slice(m.end);
  const clause = around(text, CLAUSE_BREAK, at, mentions);
  const lastValue = [...text.slice(clause.start, at.start).matchAll(VALUE_MARKER)].at(-1);
  const before = tokens(bare.slice(clause.start + (lastValue ? lastValue.index + lastValue[0].length : 0), at.start));
  const from = before.map((word) => PRICE_WORDS.has(word)).lastIndexOf(true);
  if (from >= 0) {
    if (named.has(before[from]) && !/^(?:preco|valor)$/.test(before[from])) return false;
    if (!before.slice(from + 1).every(isGlue)) return false;
    let owner = from - 1;
    let linked = false;
    while (owner >= 0 && (OWNER_LINK.has(before[owner]) || ARTICLES.has(before[owner]) || PRICE_WORDS.has(before[owner]))) {
      linked ||= OWNER_LINK.has(before[owner]);
      owner--;
    }
    return !(linked && owner >= 0 && !isGlue(before[owner]));
  }
  // O nome do campo já foi dito: o que vem depois é outro assunto.
  if (before.some((word) => named.has(word))) return false;
  const rest = bare.slice(at.end, clause.end).split("{{")[0];
  if (!/^\s*(?:(?:por|al|a|per|\/)\s*(?:m[êe]s|month)\s+)?\(?\s*(?:de|del|do|é|es|is|of|para)\s/i.test(rest)) return false;
  const next = tokens(rest);
  return next.some((word) => PRICE_WORDS.has(word) && !named.has(word)) && next.every(isGlue);
}

/** `renderCatalogReply` com os marcadores de campo. Porta de saída do atendente: quem monta a resposta chama esta. */
export function renderReply(session: CatalogSession, text: string, options: Parameters<typeof renderCatalogReply>[2] = {}): CatalogRender {
  const clean = text.replace(PRIVATE, " ");
  const markers = [...clean.matchAll(FIELD_MARKER)];
  if (markers.length === 0) return renderCatalogReply(session, clean, options);
  const mentions = mentionsIn(session, clean);
  const placed: Placed[] = [];
  let misplaced: Extract<CatalogRender, { ok: false }> | undefined;
  const values: string[] = [];
  let held = "";
  let last = 0;
  for (const found of markers) {
    const [whole, marker, ref, key] = found;
    const product = productOf(session, ref.toLowerCase());
    const value = product ? fieldMarkerText(session, product, key.toLowerCase()) : null;
    if (!product || value === null || values.length >= MAX_FIELDS) return { ok: false, reason: "marcador_desconhecido", evidence: marker };
    const end = found.index + whole.length;
    const at = { start: found.index, end };
    const field = attribution(session, clean, mentions, placed, at, product, key.toLowerCase())
      ?? (fieldHasMoney(session, product, key.toLowerCase()) && saidAsPrice(session, clean, mentions, at, key.toLowerCase()) ? "as_price" : null);
    if (field) misplaced ??= { ok: false, reason: "precos_sem_nome", evidence: marker, field };
    placed.push({ ...at, code: product.code });
    held += clean.slice(last, found.index) + String.fromCharCode(HOLD_FROM + values.length);
    values.push(value);
    last = end;
  }
  const release = (body: string) => body.replace(PRIVATE, (char) => values[char.charCodeAt(0) - HOLD_FROM] ?? "");
  const rendered = renderCatalogReply(session, held + clean.slice(last), options);
  if (!rendered.ok) return { ...rendered, evidence: rendered.evidence.replace(PRIVATE, (char) => markers[char.charCodeAt(0) - HOLD_FROM]?.[1] ?? "") };
  if (misplaced) return misplaced;
  return { ...rendered, text: release(rendered.text), fields: values };
}
