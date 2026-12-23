// Catálogo no atendente de IA: o que o modelo vê, como o preço entra na resposta
// e o que é barrado. Puro. Princípio: o modelo NUNCA recebe nem digita valores;
// escreve marcadores e o servidor preenche com o cadastro.
import { wordForms } from "./wordForms";
import type { CatalogAvailability, CatalogItemType, CatalogPriceMode } from "./catalog";
import { parsePriceCents } from "./catalogImport";
import { formatFieldValue, fieldsForModel, type FieldDef } from "./catalogFieldValues";
import { effectivePrice, withEffectivePrice } from "./catalogPrice";
import { CATALOG_TEXT_LIMITS, isSellable, type CatalogFields, type CatalogFieldValue, type CatalogScheduledPrice } from "./catalogTypes";
import { DEFAULT_CATALOG_LABELS } from "./catalogSettings";
import { foldForSearch, foldWithMap } from "./searchFold";
import { isPhotoLine, MAX_REPLY_PHOTOS, photoLine } from "./replyParts";
import type { OrderState } from "./catalogOrderStore";

export const CATALOG_TOOL = "consultarCatalogo";

export type CatalogLabels = { singular: string; plural: string };

/** O nome do item no meio de uma frase: "Imóvel" vira "imóvel"; sigla ("SKU") fica. Sem o que imitaria marcador ou marcação. */
export function labelInText(label: string): string {
  const clean = label.replace(/[<>{}"\s]+/g, " ").trim();
  return /^\p{Lu}\p{Ll}/u.test(clean) ? clean.charAt(0).toLowerCase() + clean.slice(1) : clean;
}

/**
 * Bloco do catálogo no prompt. O nome do item é da organização, então as frases não usam artigo nem adjetivo junto dele.
 * `shop` = extensão Loja (pedido e combinações); sem ela a IA só informa. `photos: false` = o turno não envia foto.
 */
export function catalogPromptBlock(options: { labels: CatalogLabels; shop: boolean; fields: boolean; sharesQuantity: boolean; photos?: boolean }): string {
  const [one, many] = [labelInText(options.labels.singular), labelInText(options.labels.plural)];
  return [
    `CATÁLOGO DA EMPRESA: cada registro se chama "${one}" (no plural, "${many}"); use esse nome com o cliente. Você NÃO sabe o que existe nem os preços de memória. Só valem os registros do campo catalogo_encontrado e os devolvidos por consultarCatalogo (chame SOZINHA e espere o resultado).`,
    "PREÇO: nunca escreva um preço. Para apresentar um registro, escreva o marcador {{p1.item}} (o sistema troca pelo nome exato, preço e situação de p1). O marcador já traz nome E preço: não escreva o nome nem {{p1.preco}} junto dele. Falando de UM único registro, pode usar {{p1.preco}} no meio da frase. Variação com preço próprio: {{p1.v1.preco}}. Não repita valores que aparecem no histórico: consulte de novo. Com preco_valido_ate, esse preço vale até o fim daquele dia (ou até a hora indicada): pode avisar o cliente.",
    'VALOR CITADO PELO CLIENTE: se ele disser quanto algo custa ("vi por tanto, confirma?", "ainda é esse preço?"), nunca comece com "sim", "confirmo", "isso mesmo" nem "segue o mesmo": apresente o valor do catálogo com {{pN.item}}. Com valor_citado_confere "não", diga também que o valor citado não confere. Com valor_citado_confere "sim", ele está certo: diga que confere. Sem esse campo, não diga que confere nem que não confere. Nunca escreva o número que ele disse; fale "esse valor". Proposta ou pedido de desconto ("fecha por tanto?", "aceita tanto?") NÃO é valor citado: não diga que não confere, nem aceite; diga que quem avalia é a equipe.',
    'PROMOÇÃO: só diga que um registro está em promoção ou com desconto se ele tiver em_promocao "sim" ou se a descrição dele disser. Com em_promocao "sim" o preço anterior EXISTE no cadastro: {{pN.item}} já o mostra ("de R$ …") e {{pN.preco_anterior}} o escreve sozinho. Se o cliente perguntar quanto era antes, responda com ele; nunca diga que não tem o valor anterior. Preço de registro que apareça nas instruções ou no conhecimento não vale, nem a condição escrita junto dele (promoção, desconto, prazo): valem o preço e a situação do catálogo. Condição geral da empresa (desconto no pix, por exemplo) continua valendo.',
    "Se mais de uma opção parecer com o pedido, mostre as que recebeu (até 5), uma por linha com {{pN.item}}, e pergunte qual é; nunca escolha sozinho. Havendo catalogo_mais_opcoes ou mais_opcoes, diga em poucas palavras que existem outras. Se o cliente quiser ver o que há, sem dizer o quê, consulte sem busca nem filtro e pergunte o que ele procura; se pedir mais ou o resto, consulte de novo igual, com as já mostradas em excluir.",
    "FORMATO: escreva pouco. Separe a resposta em blocos curtos com uma linha em branco entre eles (cada bloco vira um balão): uma saudação ou confirmação de poucas palavras, a lista, a pergunta. Não detalhe sem o cliente perguntar.",
    options.photos === false
      ? "FOTO: nesta mensagem não é possível enviar foto. Não diga que está enviando, que segue ou que vai junto; se o assunto for foto, ofereça mandar quando o cliente responder."
      : "FOTO: quando o cliente pedir para ver, pedir foto ou imagem, consulte e escreva {{pN.foto}} sozinho numa linha para cada opção (até 4). A foto já sai com nome e preço: não repita {{pN.item}} junto. Só há foto quando o registro tem o campo foto; se não tiver, diga que não há. Nunca envie foto sem o cliente pedir. Não use {{pN.foto}} na mesma resposta que imageUrl.",
    "LINK: quando o registro tiver o campo link e o cliente quiser mais detalhes, escreva {{pN.link}}. Nunca escreva um endereço por conta própria.",
    options.fields
      ? "CARACTERÍSTICAS: o campo campos traz o que a empresa cadastrou; responda só com o que está nele. Quando a característica tem dinheiro (uma taxa, um sinal), ela vem com um marcador como {{p1.campo.taxa}}: a informação EXISTE e você só não vê o número. Responda copiando o marcador como veio, em qualquer idioma, dizendo do que ele é e de qual registro; o sistema escreve o valor com a moeda. Nunca digite esse número, nem do histórico, nunca diga que não tem a informação, nunca some esses valores nem os apresente como preço. Para procurar por característica, use os filtros de consultarCatalogo."
      : "",
    "SITUAÇÃO: só ofereça como livre o que estiver disponível. Reservado e indisponível: diga a situação e procure outra opção, com esse registro em excluir e a mesma categoria e finalidade do que o cliente quer (quem quer alugar não recebe o que está à venda), usando os filtros. Não ofereça como opção o que não está livre: se não houver outra, diga isso e ofereça chamar a equipe. Não prometa data nem lista de espera e não diga quem reservou.",
    options.sharesQuantity
      ? "QUANTIDADE: pode informar quantidade_disponivel quando ela vier. Sem esse campo, e sobre quantidade de uma variação, diga que vai confirmar."
      : "QUANTIDADE: você não sabe quantas unidades há. Se perguntarem, diga que vai confirmar.",
    ...(options.shop
      ? [
          "PEDIDO E TOTAL: o sistema GUARDA o pedido desta conversa (campo pedido_atual) e faz as contas; nunca some nem escreva um total. Use montarPedido SOZINHA e espere: acao \"adicionar\" só com o que o cliente ACABOU de escolher; \"remover\" para tirar (sem quantidade sai tudo daquele registro); \"definir\" para trocar a lista inteira; \"ver\" (sem itens) para mostrar o total ou fechar; \"limpar\" para cancelar. Nunca reenvie com adicionar o que já está no pedido. Para mostrar o pedido escreva {{pedido}} sozinho num bloco, sem repetir a lista. Se vier status pendente, resolva a dúvida com o cliente antes.",
          "FECHAR O PEDIDO: antes de fechar, pergunte o que falta (entrega ou retirada, pagamento). Quando o cliente confirmar o pedido (\"pode fechar\", \"é isso\") ou perguntar como pagar o que escolheu, chame montarPedido com acao \"ver\" e, em seguida, requestHandoff NO MESMO TURNO, com o pedido no resumo; só depois responda. O que ele não informou vai como \"a combinar com a equipe\", nunca \"sem entrega\". Depois do repasse você não lê mais a conversa: a mensagem de fechamento não faz pergunta. Dúvida ou \"quero marcar\" não é fechamento. Sem requestHandoff ninguém da equipe fica sabendo: nunca diga \"fechado\", \"pedido confirmado\" ou \"passei para a equipe\" sem ter chamado.",
          "VARIAÇÃO ESCOLHIDA: para falar de uma variação (tamanho, cor), use {{p1.v2.item}} (nome, variação, preço e situação dela), nunca {{p1.item}}, que fala do registro inteiro.",
          "CONFIRMAR COM A EQUIPE: se disser que vai confirmar ou verificar algo com a equipe, chame requestHandoff no mesmo turno; senão, não prometa retorno.",
          "COMPLEMENTOS: quando o cliente fizer uma escolha, consulte-a e ofereça o que vier em combina_com (ou catalogo_combina_com), um tipo por vez, no máximo duas ofertas por pedido, apresentando com {{pN.item}}. Sem esse campo, não invente complemento.",
        ]
      : [
          "FECHAMENTO: você consulta e informa, mas NÃO monta pedido, não reserva, não soma e não escreve total. Quando o cliente quiser fechar ou reservar, passe para a equipe.",
        ]),
    "SEM PREÇO FIXO: com forma_de_preco \"sob consulta\" não há valor: apresente com {{pN.item}} (o sistema escreve \"Valor sob consulta\"), não prometa valor, faixa nem desconto, pergunte o que a equipe precisa saber para calcular e passe para a equipe. Com \"a partir de\", o valor final depende do que o cliente escolher: deixe isso claro.",
    "Se não encontrar, não repita a mesma consulta e siga a orientacao que voltou; se ela não mandar procurar de outro jeito, diga que não achou e pergunte mais detalhes ou ofereça chamar a equipe. Não invente opção, benefício, característica nem disponibilidade. [valor] num texto é um valor que você não vê: se vier com marcador, use o marcador; se não, diga que vai confirmar.",
  ].filter(Boolean).join("\n");
}

export const CATALOG_SAFE_REPLY = "Vou confirmar esse valor certinho com a equipe e já te respondo.";

export type CatalogAiProduct = {
  code: string;
  name: string;
  brand?: string;
  category?: string;
  description?: string;
  itemType?: CatalogItemType;
  priceMode?: CatalogPriceMode;
  priceCents: number;
  compareAtPriceCents?: number;
  scheduledPrices?: CatalogScheduledPrice[];
  availability: CatalogAvailability;
  attributes: { name: string; value: string }[];
  variants: { name: string; priceCents?: number; availability?: CatalogAvailability }[];
  imageUrls?: string[];
  /** Valores dos campos do ramo; só os que a IA usa chegam ao modelo. */
  fields?: CatalogFields;
  quantity?: number;
  link?: string;
};

export const AVAILABILITY_TEXT: Record<CatalogAvailability, string> = {
  available: "disponível",
  reserved: "reservado",
  unavailable: "indisponível",
  on_request: "sob encomenda",
};

/** Preço, situação e preço anterior que a legenda mostra. `priceMode` ausente = fixo. */
export type CaptionPrice = {
  priceCents: number;
  compareAtPriceCents?: number;
  availability: CatalogAvailability;
  priceMode?: CatalogPriceMode;
};

export const ON_QUOTE_TEXT = "Valor sob consulta";

/** Só há "antes era" quando ele é maior que o preço mostrado agora. */
const hasPromo = (price: CaptionPrice) =>
  price.compareAtPriceCents !== undefined && price.compareAtPriceCents > price.priceCents && (price.priceMode ?? "fixed") === "fixed";

/** Só o valor: "R$ 32,50", "A partir de R$ 49,90" ou "Valor sob consulta" (nunca "R$ 0,00"). */
export function priceValueText(price: Pick<CaptionPrice, "priceCents" | "priceMode">, currency?: string): string {
  if (price.priceMode === "on_quote") return ON_QUOTE_TEXT;
  const value = formatCatalogMoney(price.priceCents, currency);
  return price.priceMode === "from" ? `A partir de ${value}` : value;
}

/**
 * "R$ 32,50 (de R$ 35,90) (sob encomenda)"; sem preço fixo, "A partir de R$ 49,90" ou "Valor sob consulta"
 * (o preço anterior só vale para preço fixo). A mesma regra para a IA e para o envio da equipe.
 */
export function productPriceText(price: CaptionPrice, currency?: string): string {
  const before = hasPromo(price) ? ` (de ${formatCatalogMoney(price.compareAtPriceCents!, currency)})` : "";
  const value = `${priceValueText(price, currency)}${before}`;
  const status = price.availability === "available" ? "" : ` (${AVAILABILITY_TEXT[price.availability]})`;
  return `${value}${status}`;
}

/** Legenda da foto do produto: nome numa linha, preço na outra. */
export function productCaption(name: string, price: CaptionPrice, currency?: string): string {
  return `${name}\n${productPriceText(price, currency)}`;
}

/** Produto em texto corrido: "Nome por R$ 32,50 (de R$ 35,90)", "Nome: A partir de R$ 49,90" ou "Nome: Valor sob consulta". */
export function productLine(name: string, price: CaptionPrice, currency?: string): string {
  const plain = (price.priceMode ?? "fixed") === "fixed";
  return `${name}${plain ? " por " : ": "}${productPriceText(price, currency)}`;
}

const MAX_VARIANTS_SHOWN = 30;
const MAX_DESCRIPTION = 300;
/** Tetos do que um registro leva ao modelo em campos do ramo. */
const MAX_FIELDS_SHOWN = 30;
const MAX_FIELD_TEXT = 300;

/** O que a organização configurou e muda a visão do modelo. */
export type CatalogViewOptions = {
  /** Nome do item na organização ("o condomínio desse imóvel é…" também é falar do campo). */
  labels: CatalogLabels;
  /** Campos do ramo que a IA usa. */
  fields: FieldDef[];
  /** Fuso em que "válido até" é escrito. */
  timeZone: string;
  /** A empresa deixou a IA dizer a quantidade (`aiSharesQuantity`). */
  sharesQuantity: boolean;
  /** `false` = o turno não envia foto (follow-up): o registro não oferece `{{pN.foto}}`. */
  photos?: boolean;
};

/** Produtos já mostrados ao modelo neste turno, na ordem: p1, p2… */
export type CatalogSession = {
  /** Instante do turno: um só, para o preço com vigência não mudar no meio. */
  now: number;
  /** Já com o preço vigente em `now`. */
  products: CatalogAiProduct[];
  view: CatalogViewOptions;
  /** Pedido calculado neste turno: entra no lugar de `{{pedido}}`, ou antes do último bloco sem o marcador. */
  order?: { text: string; used: CatalogUsage[] };
  /** Pedido guardado da conversa, lido no começo do turno. */
  saved?: OrderState;
  /** Pedido alterado neste turno: é o que o envio grava. */
  state?: OrderState;
  /** Códigos que o MODELO recebeu neste turno por recomendação e por combinação. Oferta é só o que sai na resposta (`citedCodes`). */
  offered?: { recommendation: Set<string>; pairing: Set<string> };
  /** Preços que o cliente citou na fala deste turno (`lib/catalogQuotedPrice.ts`). */
  quoted?: QuotedValue[];
};

/**
 * Valor citado pelo cliente. `accepts`: ele e, com quantidade na fala, o valor de cada um. `charge`: frete, taxa etc.
 * `subject`: o trecho da fala que diz do que ele é. `offer`: o cliente propõe o valor ("fecha por…?"), não o cita.
 */
export type QuotedValue = { cents: number; accepts: number[]; charge: boolean; subject: string; offer?: true };

/** O preço de cada variação (a que não tem o seu vale o do registro) ou, sem variações, o do registro. Já vigentes, como em `session.products`. */
const variantPrices = (product: CatalogAiProduct, variants = product.variants): number[] =>
  variants.length > 0 ? variants.map((v) => v.priceCents ?? product.priceCents) : [product.priceCents];

/** Todos os preços do registro. Com variações, o do cadastro só conta se alguma o usa. Sob consulta não tem. */
export const currentPrices = (product: CatalogAiProduct): number[] => (product.priceMode === "on_quote" ? [] : variantPrices(product));

/** As variações de que a frase fala ("a caneca de 500" → 500 ml), pelas palavras que não são de todas. Nenhuma = todas. */
export function saidVariants(subject: string, product: Pick<CatalogAiProduct, "variants">): CatalogAiProduct["variants"] {
  const wordsOf = (text: string) => new Set(foldForSearch(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 2));
  const said = wordsOf(subject);
  const named = product.variants.map((v) => wordsOf(v.name));
  const found = product.variants.filter((_, i) => [...named[i]].some((w) => said.has(w) && !named.every((other) => other.has(w))));
  return found.length > 0 ? found : product.variants;
}

/** Valor citado que dá para comparar. `cited`: nome (dobrado) do registro do turno de que a frase fala, se ela diz o nome inteiro. */
export type ComparableQuote = QuotedValue & { cited?: string };

/**
 * Os valores citados que o servidor sabe conferir. Ficam de fora a cobrança à parte (frete, taxa, sinal) e o que a frase
 * diz ser de um registro sob consulta: o valor combinado com a equipe não está no cadastro. `products` são só os do
 * turno, que a IA já vê: preço de item que ela não alcança nunca entra na comparação.
 */
export function comparableQuotes(quoted: readonly QuotedValue[], products: readonly CatalogAiProduct[]): ComparableQuote[] {
  const prices = quoted.filter((quote) => !quote.charge);
  if (prices.length === 0) return [];
  const citedIn = itemCiter(products.map(({ code, name, priceMode }) => ({ code, name, aliases: [], priceMode })));
  return prices.flatMap((quote) => {
    const cited = citedIn(quote.subject);
    if (cited?.priceMode === "on_quote") return [];
    return [cited ? { ...quote, cited: foldForSearch(cited.name) } : quote];
  });
}

/** "A partir de": do mínimo para cima, o valor citado pode ser o que a equipe passou. Se a frase fala de outro registro, não. */
export const mayBeAboveMinimum = (quote: ComparableQuote, item: { name: string; priceMode?: CatalogPriceMode; priceCents: number }): boolean =>
  item.priceMode === "from" && quote.cents >= item.priceCents && (quote.cited === undefined || quote.cited === foldForSearch(item.name));

/** O valor citado (ou o de cada um, com quantidade) é um dos preços do registro; se a fala diz a variação, só o dela. */
export const isPriceOf = (quote: QuotedValue, product: CatalogAiProduct): boolean => {
  const prices = product.priceMode === "on_quote" ? [] : variantPrices(product, saidVariants(quote.subject, product));
  return quote.accepts.some((cents) => prices.includes(cents));
};

/**
 * O cliente citou um preço: diz ao modelo, que não vê valores, se é o deste registro. "não" só quando nenhum valor citado
 * serve a nenhum registro do turno; senão ele é o de outro, e o campo não vem.
 */
function quotedCheck(session: CatalogSession, quotes: ComparableQuote[], product: CatalogAiProduct): { valor_citado_confere?: "sim" | "não" } {
  if (quotes.length === 0 || currentPrices(product).length === 0 || quotes.some((quote) => mayBeAboveMinimum(quote, product))) return {};
  if (quotes.some((quote) => isPriceOf(quote, product))) return { valor_citado_confere: "sim" };
  const explained = session.products.some((other) => quotes.some((quote) => isPriceOf(quote, other) || mayBeAboveMinimum(quote, other)));
  // "O condomínio é 480, né?": é o valor de uma característica, que não sai como preço confirmado nem como preço errado.
  return explained || quotes.some((quote) => quotedField(session, quote) !== "none") ? {} : { valor_citado_confere: "não" };
}

/** O valor citado é o de um campo que a IA usa, num registro do turno? `named`: e a fala diz o nome do campo. */
export function quotedField(session: CatalogSession, quote: QuotedValue): "named" | "value" | "none" {
  const subject = foldForSearch(quote.subject);
  let found: "value" | "none" = "none";
  for (const product of session.products) {
    for (const def of session.view.fields) {
      const text = product.fields?.[def.key] === undefined ? null : fieldMarkerText(session, product, def.key);
      if (!text || !findMoney(text).some((money) => money.cents !== null && quote.accepts.includes(money.cents))) continue;
      if (subject.includes(foldForSearch(fieldPhrase(def.label)))) return "named";
      found = "value";
    }
  }
  return found;
}

export function createCatalogSession(now: number = Date.now()): CatalogSession {
  return { now, products: [], view: { labels: DEFAULT_CATALOG_LABELS, fields: [], timeZone: "UTC", sharesQuantity: false }, offered: { recommendation: new Set(), pairing: new Set() } };
}

const variantKey = (p: Pick<CatalogAiProduct, "variants">) => p.variants.map((v) => v.name).join("|");

/** A marca só distingue quando o nome ainda não a diz. */
function extraBrand(p: Pick<CatalogAiProduct, "name" | "brand">): string {
  const brand = foldForSearch(p.brand ?? "");
  return brand && !foldForSearch(p.name).includes(brand) ? brand : "";
}

/** Para o cliente é a mesma oferta: nome, marca, preços, situação e variações iguais. */
export function offerSignature(p: CatalogAiProduct): string {
  return JSON.stringify([
    foldForSearch(p.name),
    extraBrand(p),
    p.priceMode ?? "fixed",
    p.priceCents,
    p.compareAtPriceCents ?? null,
    p.availability,
    p.variants.map((v) => [foldForSearch(v.name), v.priceCents ?? null, v.availability ?? null]),
    // Preço agendado diferente = oferta diferente (quem deduplica é query, sem `now`).
    (p.scheduledPrices ?? []).map((r) => [r.priceCents, r.startsAt, r.endsAt ?? null]),
    // Dois imóveis de mesmo nome e preço, um com 2 e outro com 3 quartos, não são a mesma oferta.
    Object.entries(p.fields ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);
}

const MAX_VARIANTS_IN_LABEL = 3;

/** Nome que vai ao cliente: com outro produto de mesmo nome, ganha a marca e/ou as variações. */
export function displayName(session: CatalogSession, product: CatalogAiProduct): string {
  const folded = foldForSearch(product.name);
  const peers = session.products.filter((p) => p !== product && foldForSearch(p.name) === folded);
  const brand = extraBrand(product);
  const details: string[] = [];
  if (brand && peers.some((p) => extraBrand(p) !== brand)) details.push(product.brand!);
  const needsVariants = peers.some((p) => extraBrand(p) === brand && variantKey(p) !== variantKey(product));
  if (needsVariants && product.variants.length > 0) {
    const shown = product.variants.slice(0, MAX_VARIANTS_IN_LABEL).map((v) => v.name).join(", ");
    details.push(product.variants.length > MAX_VARIANTS_IN_LABEL ? `${shown}…` : shown);
  }
  return details.length > 0 ? `${product.name} (${details.join(" · ")})` : product.name;
}

// `{{p1.item}} está saindo por {{p1.preco}}`: o item já traz o preço, o trecho repetido sai.
const REPEATED_PRICE = new RegExp(
  "(\\{\\{\\s*(p\\d+(?:\\.v\\d+)?)\\.item\\s*\\}\\}(?:\\s+est[aá]\\s+dispon[ií]vel)?)" +
    "(?:\\s*[—–:-]\\s*|,?\\s+(?:e\\s+)?(?:o\\s+(?:valor|pre[cç]o)\\s+[eé]\\s+|(?:(?:est[aá]|sai|fica)\\s+)?(?:saindo\\s+)?(?:por|em)\\s+))" +
    "\\{\\{\\s*\\2\\.preco\\s*\\}\\}",
  "gi",
);

/** Atributos de mesmo nome se juntam com "; " (antes o último apagava os outros). */
function attributesForModel(attributes: { name: string; value: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of attributes) {
    const name = stripMoney(a.name);
    const value = stripMoney(a.value, a.name);
    out[name] = out[name] ? `${out[name]}; ${value}` : value;
  }
  return out;
}

/** Só endereço da web vai ao cliente. */
const webLink = (product: CatalogAiProduct) => (/^https?:\/\//i.test(product.link ?? "") ? product.link : undefined);

/** Número em reais (condomínio, taxa): sai pelo marcador do campo; digitado, só passa por `isFieldValue`. */
const isMoneyField = (def: FieldDef) => def.type === "number" && /^(?:(?:mil|milh[õo]es|milh[ãa]o)\s+(?:de\s+)?)?(?:R\$|US\$|\$|€|£|reais|real|d[óo]lares|euros?|BRL|USD|EUR)(?![\p{L}\d])/iu.test(def.unit ?? "");
/** "mil reais" → 1.000: o número guardado não é o valor. */
const unitScale = (def: FieldDef) => (/^milh/i.test(def.unit ?? "") ? 1_000_000 : /^mil\s/i.test(def.unit ?? "") ? 1000 : 1);

/** Valor em reais com o símbolo na frente, também em unidade composta: "R$ 480", "R$ 12/m²". */
function moneyFieldText(def: FieldDef, value: number): string {
  const [, symbol, rest] = def.unit!.match(/^(R\$|US\$|\$|€|£)(.*)$/i) ?? [];
  if (!symbol) return formatFieldValue(def, value);
  return `${symbol} ${formatFieldValue({ type: "number", unit: "R$" }, value).replace(/^R\$ /, "")}${rest}`;
}

/**
 * O valor do campo como o SERVIDOR o escreve na resposta. O conteúdo é dado do cadastro, não confiável: numa linha só, com
 * teto e sem o que imitaria marcador (`{{…}}`) ou linha de foto.
 */
export function fieldReplyText(def: FieldDef, value: CatalogFieldValue): string {
  if (typeof value === "number" && isMoneyField(def)) return moneyFieldText(def, value);
  const text = formatFieldValue(def, value)
    .replace(/[{}\uE000-\uF8FF]/g, " ")
    .replace(/\[(?=\s*foto\s+\d)/gi, "(")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= CATALOG_TEXT_LIMITS.fieldText) return text;
  // Corta em palavra inteira e nunca no meio de um valor.
  return `${text.slice(0, CATALOG_TEXT_LIMITS.fieldText).replace(/\s+\S*$/, "").replace(/\s*(?:R\$|US\$|€)$/i, "")}…`;
}

/** O campo tem dinheiro (número em reais, ou texto e opção com valor)? Rótulo que só diz "preço" ou "valor" nunca sai por aqui. */
const hasMoney = (def: FieldDef, value: CatalogFieldValue): boolean =>
  typeof value === "number" ? isMoneyField(def) : moneyRanges(fieldReplyText(def, value), def.label).length > 0;

/** O campo da chave traz dinheiro neste registro? Data, prazo e texto comum não podem ser confundidos com preço. */
export function fieldHasMoney(session: CatalogSession, product: CatalogAiProduct, key: string): boolean {
  const def = session.view.fields.find((d) => d.key === key);
  const value = product.fields?.[key];
  return def !== undefined && value !== undefined && hasMoney(def, value);
}

/** O texto que `{{pN.campo.<chave>}}` escreve, ou `null`: só campo que a IA usa, preenchido no registro. */
export function fieldMarkerText(session: CatalogSession, product: CatalogAiProduct, key: string): string | null {
  const def = session.view.fields.find((d) => d.key === key && d.archivedAt === undefined && d.aiVisible !== false);
  const value = def && product.fields && Object.prototype.hasOwnProperty.call(product.fields, key) ? product.fields[key] : undefined;
  if (!def || value === undefined || (hasMoney(def, value) && !fieldPhrase(def.label))) return null;
  return fieldReplyText(def, value) || null;
}

/**
 * `{ rótulo: texto }` dos campos que a IA usa. Valor em dinheiro nunca vai: o campo em reais é só o marcador
 * `{{pN.campo.<chave>}}`, e o texto livre ou a opção com valor vai com `[valor]` no lugar dele, mais o marcador.
 */
function fieldsView(defs: FieldDef[], fields: CatalogFields | undefined, ref: string): Record<string, string> {
  const shown = defs.flatMap((def) => Object.keys(fieldsForModel([def], fields)).map((label) => ({ def, label, value: fields![def.key] })));
  const names = distinctNames(shown.map(({ label }) => stripMoney(label)));
  return Object.fromEntries(
    shown.slice(0, MAX_FIELDS_SHOWN).map(({ def, value }, i) => {
      const label = names[i];
      const text = fieldReplyText(def, value);
      if (!hasMoney(def, value)) return [label, typeof value === "number" ? text : text.slice(0, MAX_FIELD_TEXT)];
      const rest = typeof value === "number" ? "[valor]" : stripMoney(text, def.label).slice(0, MAX_FIELD_TEXT);
      if (!fieldPhrase(def.label)) return [label, rest];
      const marker = `{{${ref}.campo.${def.key}}}`;
      return [label, rest.split("[valor]").join("").trim() ? `${rest} (texto completo: ${marker})` : marker];
    }),
  );
}

/** Último momento do preço vigente: "30/09/2026" se a faixa acaba à meia-noite, senão com a hora. */
function lastMoment(endsAt: number, timeZone: string): string {
  const format = (at: number, zone: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", { timeZone: zone, ...options }).format(at);
  const write = (zone: string) => {
    const time = format(endsAt, zone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const day = format(endsAt - 1, zone, { day: "2-digit", month: "2-digit", year: "numeric" });
    return time === "00:00" ? day : `${day} às ${time}`;
  };
  try {
    return write(timeZone);
  } catch {
    return `${write("UTC")} UTC`;
  }
}

/**
 * Põe os produtos no turno (p1, p2…), sem repetir. Quem mostra mais de uma lista na mesma resposta registra todas antes:
 * `valor_citado_confere` olha o turno inteiro. Porta única dos preços do turno: `{{pN.*}}`, legendas e registro saem daqui.
 */
export function registerProducts(session: CatalogSession, products: readonly CatalogAiProduct[]): void {
  for (const product of products) {
    if (!session.products.some((p) => p.code === product.code)) session.products.push(withEffectivePrice(product, session.now));
  }
}

/**
 * Registra os produtos e devolve a visão que vai ao modelo, sem valor em dinheiro (só marcadores): também o escrito em
 * descrição, campo, atributo, variação, marca e categoria vira `[valor]`. Fica o do NOME do item ("Vale-presente R$ 100"), que a
 * IA usa para chamá-lo. A nota de disponibilidade nunca entra: é recado da equipe ("reservado para
 * Fulano") e pode ter nome de outro cliente.
 */
export function viewForModel(session: CatalogSession, products: CatalogAiProduct[]): Record<string, unknown>[] {
  registerProducts(session, products);
  const quotes = comparableQuotes((session.quoted ?? []).filter((quote) => !quote.offer), session.products);
  return products.map((product) => {
    const index = session.products.findIndex((p) => p.code === product.code);
    const ref = `p${index + 1}`;
    const { endsAt } = effectivePrice(product, session.now);
    const campos = fieldsView(session.view.fields, product.fields, ref);
    const variantNames = modelVariants(product);
    const description = product.description ? stripMoney(product.description).slice(0, MAX_DESCRIPTION) : undefined;
    return {
      ref,
      nome: product.name,
      ...(product.brand ? { marca: stripMoney(product.brand) } : {}),
      ...(product.category ? { categoria: stripMoney(product.category) } : {}),
      ...(description ? { descricao: description } : {}),
      ...(product.itemType === "service" ? { tipo: "serviço" } : {}),
      ...(product.priceMode === "on_quote" ? { forma_de_preco: "sob consulta" } : {}),
      ...(product.priceMode === "from" ? { forma_de_preco: "a partir de" } : {}),
      situacao: AVAILABILITY_TEXT[product.availability],
      ...(session.view.sharesQuantity && product.quantity !== undefined ? { quantidade_disponivel: product.quantity } : {}),
      apresentar_com: `{{${ref}.item}}`,
      preco: `{{${ref}.preco}}`,
      ...quotedCheck(session, quotes, session.products[index]),
      ...(hasPromo(wholePrice(session.products[index])) ? { em_promocao: "sim", preco_anterior: `{{${ref}.preco_anterior}}` } : {}),
      ...(endsAt !== undefined ? { preco_valido_ate: lastMoment(endsAt, session.view.timeZone) } : {}),
      ...(Object.keys(campos).length > 0 ? { campos } : {}),
      ...(webLink(product) ? { link: `{{${ref}.link}}` } : {}),
      ...(product.imageUrls?.[0] && session.view.photos !== false ? { foto: `{{${ref}.foto}}` } : {}),
      ...(product.attributes.length > 0 ? { atributos: attributesForModel(product.attributes) } : {}),
      ...(product.variants.length > 0
        ? {
            variacoes: product.variants.slice(0, MAX_VARIANTS_SHOWN).map((v, i) => ({
              nome: variantNames[i],
              ...(v.availability ? { situacao: AVAILABILITY_TEXT[v.availability] } : {}),
              ...(v.priceCents !== undefined ? { preco: `{{${ref}.v${i + 1}.preco}}` } : {}),
            })),
          }
        : {}),
    };
  });
}

export function formatCatalogMoney(cents: number, currency: string = "BRL"): string {
  const whole = Math.floor(cents / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const fraction = String(cents % 100).padStart(2, "0");
  const symbol = currency === "BRL" ? "R$" : currency === "USD" ? "US$" : currency === "EUR" ? "€" : currency;
  return `${symbol} ${whole},${fraction}`;
}

// ── Valores soltos ─────────────────────────────────────────────────────────

/** Espaço na mesma linha: a unidade ou a contagem nunca está na linha de baixo ("Total: 120\nVamos fechar?"). */
const GAP = "[^\\S\\n]";

export const NOT_A_PRICE_UNIT =
  `(?!${GAP}*(?:%|(?:ml|mg|mcg|g|kg|kcal|l|un|und|unidades?|x|min|h|hs|horas?|dias?|cm|mm|km|anos?|vezes)\\b))(?![.,]?\\d)` +
  // Hora: "15:30".
  "(?!(?<=(?<!\\d)(?:[01]?\\d|2[0-3])):[0-5]\\d(?!\\d))";

/** Número inteiro, com ou sem ponto de milhar ("250", "1.250"). */
const WHOLE_NUMBER = "(\\d{1,3}(?:\\.\\d{3})+|\\d+)";

/** O mesmo, com dois dígitos ou mais: depois de "dá", "deu" e "total", um dígito só é quase sempre contagem ("dá 2 a 3 demãos"). */
const LARGE_NUMBER = "(\\d{1,3}(?:\\.\\d{3})+|\\d{2,})";

const COUNT_NOUN =
  "(?:itens|item|produto|unidade|pe[çc]a|caixa|par|kit|pacote|op[çc][ãa]o|cor|cores|tamanho|pessoa|cliente|minutinho|minuto|segundo|semana|m[êe]s|dia|hora|ano|vez|metro|litro|quilo|grama|parcela|dose|ponto|estrela|frasco|noite|di[áa]ria|sess[ãa]o|aula|vaga|aplica[çc][ãa]o|dem[ãa]o|camada|m|m2|m²|gb|mb|por\\s+cento)(?![\\p{L}\\d])";

/** Plural logo depois do número também é contagem ("total de 3 batons"), menos as palavras que continuam uma frase de preço. */
const PLURAL_NOUN =
  "(?!(?:mais|menos|nos|nas|dos|das|aos|[àa]s|os|pros|pras|pelos|pelas|dois|duas|tr[êe]s|seis|todos|todas|ambos|ambas|juntos|juntas|eles|elas|quantos|quantas|quais|\\p{L}+mos|" +
  "depois|antes|ap[óo]s|ali[áa]s|apenas|reais|d[óo]lares|euros)(?!\\p{L}))\\p{L}+s(?!\\p{L})";

/**
 * Contagens, prazos e medidas que aparecem depois de "total", "deu" e "dá" sem ser preço. Na dúvida, barra:
 * uma nova tentativa do modelo custa menos que um valor inventado.
 */
export const NOT_A_COUNT =
  `(?!${GAP}*(?:[ªº°]|h\\d|${COUNT_NOUN}))(?!(?<!\\d{3})/\\d)(?!${GAP}+${PLURAL_NOUN})` +
  // "10 a 12 aplicações". Sem o nome da contagem ("120 ou 130"), com três dígitos ou com parcela, continua sendo valor.
  `(?!(?<!\\d{3})(?:${GAP}+(?:a|ou|at[ée])${GAP}+|[-–])\\d{2}(?!\\d)${GAP}*(?!parcela)(?:${COUNT_NOUN}|${PLURAL_NOUN}))` +
  `(?!${GAP}+de${GAP}+cada${GAP}+(?:cor|tom|tamanho|modelo|tipo|sabor)(?!\\p{L}))` +
  // "só dá 10 por cliente" é limite de compra; "dá 89 por pacote" é preço.
  `(?!(?<=(?<!\\p{L})s[óo]\\s+d[áa]\\s+\\d{2})${GAP}+por${GAP}+(?:cliente|cpf|pedido)(?!\\p{L}))`;

/** "custa só 89", "sai por apenas 89", "custa a partir de 89". */
const HEDGE = "(?:(?:s[óo]|apenas|somente|quase|uns|cerca\\s+de|em\\s+torno\\s+de|por\\s+volta\\s+de|a\\s+partir\\s+de)\\s+)?";

const PRICE_TRIGGER =
  "(?:custa[mr]?|sa(?:i|ir|em)\\s+por|saindo\\s+por|fica\\s+por|ficam?\\s+em|por\\s+apenas|(?:pre[cç]o|valor)(?:\\s+[eé]|\\s+de)?)\\s*(?:[:=–—-]\\s*)?" + HEDGE;

/** Gatilhos com palavras no meio: "o preço dele é 89", "preço do batom: 89", "faço os dois por 89". */
const WORDY_PRICE_TRIGGER =
  "(?<!\\p{L})(?:(?:pre[çc]o|valor)(?:\\s+\\p{L}+){0,4}?\\s+(?:é|eh|fica|sai|está|era|foi)(?:\\s*[:=]\\s*|\\s+)" +
  // Na linha de baixo, um dígito só é numeração de lista ("Valor de cada opção:\n1. …").
  `|(?:pre[çc]o|valor)(?:\\s+\\p{L}+){1,4}\\s*[:=](?:${GAP}*|\\s*(?=\\D{0,20}\\d{2}))` +
  "|(?:fa[çc]o|fazemos|fazer|deixo|deixamos|fecho|fechamos|vendo|vendemos|consigo)(?:\\s+\\p{L}+){0,3}?\\s+por(?:\\s*[:=]\\s*|\\s+))" + HEDGE;

/** "em 3x de 40", "3 vezes de 40"; "2x de 12 em 12 horas" é intervalo. */
const INSTALLMENT_TRIGGER = "(?<!\\d)\\d{1,2}\\s*(?:x|vezes)\\s+(?:sem\\s+juros\\s+)?de\\s+(?!\\d+\\s+em\\s+\\d)";

/** "o total dá 120", "deu 89", "total: 250". "da" sem acento só depois de quem pode "dar" um valor (evita "da 25 de Março"). */
const TOTAL_TRIGGER =
  "(?<![\\p{L}\\d])(?:" +
  "total(?:\\s+(?:geral|final|parcial|a\\s+pagar|d[oa]s?\\s+\\p{L}+|com\\s+(?:o\\s+)?\\p{L}+))?(?:\\s+(?:[ée]|foi|ser[áa]|fica|ficou|sai|saiu|deu|d[áa]|vai\\s+(?:dar|ser|ficar|sair)))?(?:\\s+(?:de|em|por))?" +
  "|deu|dá|(?:vai|deve)\\s+dar|da(?<=(?:^|[.!?;:,\\n]|(?<!\\p{L})(?:tudo|isso|isto|s[óo]|a[íi]|ent[ãa]o|assim|juntos|juntas|pedido|soma|conta))\\s*da)" +
  ")\\s*(?:[:=–—-]\\s*)?(?:(?:tudo|no\\s+total|ao\\s+todo|uns|s[óo]|apenas|exatamente|cerca\\s+de|por\\s+volta\\s+de)\\s+)?";

const NUMBER_WORDS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19,
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90,
  cem: 100, cento: 100, duzentos: 200, trezentos: 300, quatrocentos: 400, quinhentos: 500,
  seiscentos: 600, setecentos: 700, oitocentos: 800, novecentos: 900, mil: 1000,
};
// Também com acento: o texto do modelo é lido como veio, para o trecho recortado bater com o original.
const NUMBER_WORD = `(?:${[...Object.keys(NUMBER_WORDS), "três"].join("|")})`;
const SPELLED_NUMBER = `${NUMBER_WORD}(?:\\s+(?:e\\s+)?${NUMBER_WORD})*`;
/** Por extenso depois de um gatilho, inteiro. De "um" a "nove" sozinhos ficam de fora ("custa um pouco mais", "deu dois"). */
const SPELLED_AFTER_TRIGGER =
  `(?!(?:uma?|dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove)(?!\\p{L})(?!\\s+(?:e\\s+)?${NUMBER_WORD}(?!\\p{L})))` +
  `(${SPELLED_NUMBER})(?!\\p{L})(?!\\s+(?:e\\s+)?${NUMBER_WORD}(?!\\p{L}))${NOT_A_COUNT}`;

/** "cento e vinte" → 120; "mil e duzentos" → 1200. */
function spelledNumber(text: string): number {
  let total = 0;
  let group = 0;
  for (const word of foldForSearch(text).split(/\s+/)) {
    if (word === "mil") {
      total += Math.max(group, 1) * 1000;
      group = 0;
    } else group += NUMBER_WORDS[word] ?? 0;
  }
  return total + group;
}

const spelledToCents = (match: RegExpMatchArray) => spelledNumber(match[1]) * 100;
const digitsToCents = (match: RegExpMatchArray) => parsePriceCents(match[1].replace(/[.,]$/, ""));

function moneyPatterns(): { pattern: RegExp; cents: (match: RegExpMatchArray) => number | null }[] {
  return [
    { pattern: /(?:R\$|US\$|€)\s*(?:[:=–—-]\s*)?(\d[\d.,]*\d|\d)/gi, cents: digitsToCents },
    { pattern: /(?<![\d.,])(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})(?![\d])(?![^\S\n]*(?:ml|mg|mcg|g|kg|kcal|l|cm|mm|km|m|m2|ha|%)\b)/gi, cents: digitsToCents },
    { pattern: /(\d[\d.,]*\d|\d)\s*(?:reais|real|contos?)\b/gi, cents: digitsToCents },
    { pattern: new RegExp(`${PRICE_TRIGGER}${WHOLE_NUMBER}${NOT_A_PRICE_UNIT}`, "gi"), cents: digitsToCents },
    {
      pattern: new RegExp(`(?:${WORDY_PRICE_TRIGGER}|${INSTALLMENT_TRIGGER})${WHOLE_NUMBER}${NOT_A_PRICE_UNIT}${NOT_A_COUNT}`, "giu"),
      cents: digitsToCents,
    },
    { pattern: new RegExp(`${TOTAL_TRIGGER}${LARGE_NUMBER}${NOT_A_PRICE_UNIT}${NOT_A_COUNT}`, "giu"), cents: digitsToCents },
    // "são 120 no total": só de três dígitos para cima ("são 12 no total" costuma ser quantidade de cores ou modelos).
    { pattern: /(?<!\p{L})são\s+(\d{1,3}(?:\.\d{3})+|\d{3,})(?=\s+(?:no\s+total|ao\s+todo)(?!\p{L}))/giu, cents: digitsToCents },
    {
      // Por extenso, com "reais" ao lado ("cento e vinte reais", "vinte reais e cinquenta centavos").
      pattern: new RegExp(`(?<!\\p{L})(${SPELLED_NUMBER})\\s+reais(?:\\s+e\\s+(${SPELLED_NUMBER})\\s+centavos)?(?!\\p{L})`, "giu"),
      cents: (match) => spelledNumber(match[1]) * 100 + (match[2] ? spelledNumber(match[2]) : 0),
    },
    { pattern: new RegExp(`(?:R\\$|US\\$|€)\\s*(?:[:=–—-]\\s*)?(${SPELLED_NUMBER})(?!\\p{L})`, "giu"), cents: spelledToCents },
    {
      pattern: new RegExp(`(?:${PRICE_TRIGGER}|${WORDY_PRICE_TRIGGER}|${INSTALLMENT_TRIGGER}|${TOTAL_TRIGGER})(?<!\\p{L})${SPELLED_AFTER_TRIGGER}`, "giu"),
      cents: spelledToCents,
    },
  ];
}

/** Formatação do WhatsApp, caracteres invisíveis e emoji viram espaço (mesmo comprimento): "R$ *89*" é um valor como outro. */
const NOISE = /[*_~`]|[\u00AD\u200B-\u200D\u2060\uFE0F\uFEFF]|\p{Extended_Pictographic}|\p{Emoji_Modifier}/gu;
export const withoutFormatting = (text: string) => text.replace(NOISE, (found) => " ".repeat(found.length));

type LocatedMoney = { evidence: string; cents: number | null; start: number; end: number };

function locateMoney(text: string): LocatedMoney[] {
  const found: LocatedMoney[] = [];
  const plain = withoutFormatting(text);
  for (const { pattern, cents } of moneyPatterns()) {
    for (const match of plain.matchAll(pattern)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (found.some((f) => start < f.end && end > f.start)) continue;
      found.push({ evidence: text.slice(start, end).trim(), cents: cents(match), start, end });
    }
  }
  return found;
}

/** Valores em dinheiro citados num texto: o trecho e os centavos. */
export function findMoney(text: string): { evidence: string; cents: number | null }[] {
  return locateMoney(text).map(({ evidence, cents }) => ({ evidence, cents }));
}

// ── Valor que consta nos textos da empresa ─────────────────────────────────

/** Distância máxima entre o valor e a palavra que diz do que ele é. */
const CONTEXT_WINDOW = 40;

/** Palavras que não dizem DE QUE é o valor: gramática, verbos de preço, comércio em geral e forma de pagamento. */
const EMPTY_WORDS = new Set(
  (
    "a o as os um uma uns umas de do da dos das em no na nos nas ao aos e ou por para pra pro pelo pela com sem que se " +
    "eh sao ser sera foi esta este esse essa isso isto aqui ai la ja so apenas mais menos muito tambem ate cada todo toda tudo " +
    "seu sua nosso nossa voce voces vc te me lhe eu nos ele ela oi ola sim nao tem temos ter vai fica ficam ficou sai saem saindo " +
    "custa custam custo preco valor valores total soma reais real apenas partir deu dar hoje agora novo nova " +
    "cliente produto produtos item itens unidade pedido cobramos cobra " +
    "loja site compra comprar comprando venda vende vendemos vendendo oferta promocao disponivel " +
    "pix cartao dinheiro boleto credito debito vista"
  ).split(" "),
);

/** Frete, entrega e envio são a mesma cobrança, em qualquer dos idiomas em que a IA responde. */
const DELIVERY = "frete";
const DELIVERY_WORD = /^(?:fretes?|entregas?|entregamos?|entregar|envios?|enviamos?|enviar|flete|shipping|delivery|deliver)$/;

/** Lugar de um nome ou marcador de produto: conta como contexto e nunca casa com o texto da empresa. */
const PRODUCT_FILL = "\u25A0";

function contextWords(text: string): string[] {
  return foldForSearch(text)
    .split(/[^a-z0-9\u25A0]+/)
    .filter((w) => w.includes(PRODUCT_FILL) || (w.length >= 3 && !/^\d+$/.test(w) && !EMPTY_WORDS.has(w)))
    .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w))
    .filter((w) => !EMPTY_WORDS.has(w))
    // "compra mínima" e "pedido mínimo" são a mesma coisa.
    .map((w) => (w === "minima" ? "minimo" : DELIVERY_WORD.test(w) ? DELIVERY : w));
}

/** Já na forma de `contextWords`. Dizem ONDE a cobrança vale, não de que ela é: "R$ 25,00 em outros bairros da cidade". */
const PLACE_WORDS = new Set(
  contextWords(
    "centro central bairro regiao zona cidade municipio capital interior estado endereco local demais outro outra resto restante fora dentro perto longe for forem fosse ficar mora " +
    "dependendo conforme varia variam segundo " +
    "barrio ciudad otro demas los las del en " +
    "downtown center neighborhood city other area the and are is in to it s"
  ),
);
/** O texto diz que o valor é o piso ou a condição da cobrança, não ela: "frete grátis acima de R$ 250". */
const THRESHOLD_WORDS = new Set(contextWords("minimo gratis acima isento"));

/**
 * A resposta dá a cobrança uma vez e segue com outro valor dela: "o frete é R$ 15 no Centro ou R$ 25 nos demais bairros".
 * Vale só quando o que cerca este valor é nada ou lugar: "o frete é R$ 15 e o batom, R$ 25" fala do batom.
 * `places`: o que se diz junto deste valor, sem o que pertence ao anterior.
 */
function continuesDelivery(reply: string, money: LocatedMoney): { inherits: boolean; places: string[] } {
  const all = locateMoney(reply);
  const since = textBefore(reply, money, all);
  const own = since.split(/[.,;!?\n]+|\s(?:e|mas|ou|y|o|and|or)\s/i).pop() ?? "";
  const next = all.filter((m) => m.start >= money.end).sort((a, b) => a.start - b.start)[0];
  const after = reply.slice(money.end, next?.start).split(/[.,;!?\n]|\s(?:e|mas|ou|y|o|and|or)\s/i)[0];
  const places = [...contextWords(own), ...contextWords(after)].filter((w) => w !== DELIVERY);
  const around = [...contextWords(since), ...places].filter((w) => w !== DELIVERY);
  const sentence = reply.slice(0, money.start).split(/[.!?]\s|\n/).pop() ?? "";
  return { inherits: around.every((w) => PLACE_WORDS.has(w)) && contextWords(sentence).includes(DELIVERY), places };
}

/** Trecho antes do valor: até 40 caracteres, sem palavra cortada e sem passar por outro valor. */
function textBefore(text: string, money: LocatedMoney, all: LocatedMoney[]): string {
  const floor = Math.max(0, ...all.filter((m) => m.end <= money.start).map((m) => m.end));
  const from = money.start - CONTEXT_WINDOW;
  if (from <= floor) return text.slice(floor, money.start);
  const cut = /[\p{L}\d]/u.test(text[from - 1]);
  return text.slice(from, money.start).replace(cut ? /^[\p{L}\d]+/u : /^$/, "");
}

/** Depois do valor só vale o complemento dele: "R$ 15,00 de frete", "R$ 20 (Santos)", "R$ 18 para Niterói". */
function complementAfter(text: string, money: LocatedMoney): string {
  const after = text.slice(money.end, money.end + CONTEXT_WINDOW);
  const match = after.match(/^\s*(?:\(([^)\n]*)\)|(?:de|do|da|para|pra)\s+([^.,;:!?()\n]*))/i);
  return (match?.[1] ?? match?.[2] ?? "").split(/\s(?:e|mas|mais|com)\s/i)[0];
}

/** Na resposta vale a oração mais próxima do valor que diga alguma coisa; "frete grátis e o batom custa X" fala do batom. */
function nearestClauseWords(before: string): string[] {
  const clauses = before.split(/[.,;!?\n]+|\s(?:e|mas)\s/i);
  for (const clause of clauses.reverse()) {
    const words = contextWords(clause);
    if (words.length > 0) return words;
  }
  return [];
}

/**
 * O valor escrito na resposta está nos textos da empresa falando da MESMA coisa? "Frete R$ 15,00"
 * libera "o frete é R$ 15,00" e não "o batom custa R$ 15,00". Compara as palavras em volta do valor
 * nos dois lados (sem acento e sem palavras vazias). `reply` já vem com nomes de produto cobertos.
 */
export function isCompanyValue(
  reply: string,
  money: { cents: number | null; start: number; end: number },
  allowedTexts: (string | null | undefined)[],
  /** Nome do item na organização: "o imóvel custa R$ 50" não diz de que é o valor, como "o produto custa". */
  labels: CatalogLabels = DEFAULT_CATALOG_LABELS,
  /** Valores de cada texto que são preço de item do catálogo, ou que não deu para conferir: não liberam nada. */
  outdated: ValuePositions = new Map(),
): boolean {
  if (money.cents === null) return false;
  const target: LocatedMoney = { evidence: "", ...money };
  const said = new Set([
    ...nearestClauseWords(textBefore(reply, target, locateMoney(reply))),
    ...contextWords(complementAfter(reply, target)),
  ]);
  for (const word of contextWords(`${labels.singular} ${labels.plural}`)) said.delete(word);
  const { inherits, places } = continuesDelivery(reply, target);
  if (inherits) said.add(DELIVERY);
  if (said.size === 0) return false;
  const sentence = contextWords(reply.slice(0, money.start).split(/[.!?]\s|\n/).pop() ?? "");
  return allowedTexts.some((text) => {
    if (!text) return false;
    const all = locateMoney(text);
    // No texto da empresa, a linha inteira antes do valor diz do que ele é.
    const ownWords = (m: LocatedMoney) => [...contextWords(textBefore(text, m, all).split(/[.;!?]\s|\n/).pop() ?? ""), ...contextWords(complementAfter(text, m))];
    return all.some((m) => {
      if (m.cents !== money.cents || outdated.get(text)?.has(m.start)) return false;
      const own = ownWords(m);
      const shared = own.filter((w) => said.has(w));
      if (shared.some((w) => w !== DELIVERY)) return true;
      if (shared.length > 0) return !own.some((w) => THRESHOLD_WORDS.has(w)) || sentence.some((w) => THRESHOLD_WORDS.has(w));
      // "Frete: Centro R$ 15; demais bairros R$ 25": o título vale para a lista toda. Se a resposta diz o lugar de outro valor
      // da lista ("o frete no Centro é R$ 25"), não.
      const title = text.slice(0, m.start).split(/[.!?]\s|\n/).pop()?.match(/^\s*([^:;,\d]{1,40}):/)?.[1] ?? "";
      if (!said.has(DELIVERY) || !contextWords(title).includes(DELIVERY) || own.some((w) => THRESHOLD_WORDS.has(w))) return false;
      const elsewhere = new Set(all.filter((other) => other.cents !== m.cents).flatMap(ownWords));
      return !places.some((w) => elsewhere.has(w) && !own.includes(w));
    });
  });
}

// ── Preço do catálogo escrito nos textos da empresa ────────────────────────

/** O que identifica um item no texto da empresa: nome, apelidos ou código. */
export type NamedCatalogItem = { code: string; name: string; aliases: string[] };

/** Um valor escrito num texto da empresa e o trecho que diz do que ele é. */
export type CompanyValue = { cents: number; start: number; excerpt: string; subject: string };

const MAX_SUBJECT = 200;
const MAX_EXCERPT = 160;
const SENTENCE_BREAK = /[.;!?]\s|\n/;

/**
 * Cada valor do texto com o "assunto" dele: o que vem na mesma frase desde o valor anterior, mais o complemento
 * ("R$ 15 de frete"). Sem palavra própria ("de R$ 35 por R$ 29"), vale o assunto do valor anterior da mesma frase.
 */
export function companyValues(text: string): CompanyValue[] {
  const all = locateMoney(text).sort((a, b) => a.start - b.start);
  const out: CompanyValue[] = [];
  let previous: { end: number; subject: string } | undefined;
  for (const money of all) {
    const floor = Math.max(previous?.end ?? 0, money.start - MAX_SUBJECT);
    const pieces = text.slice(floor, money.start).split(SENTENCE_BREAK);
    const sameSentence = previous !== undefined && pieces.length === 1;
    const own = `${pieces[pieces.length - 1]} ${complementAfter(text, money)}`;
    const subject = sameSentence && contextWords(own).length === 0 ? previous!.subject : own;
    previous = { end: money.end, subject };
    if (money.cents === null) continue;
    const lineStart = text.lastIndexOf("\n", money.start) + 1;
    const lineEnd = text.indexOf("\n", money.end);
    const from = Math.max(lineStart, money.start - MAX_EXCERPT / 2);
    const excerpt = text.slice(from, Math.min(lineEnd < 0 ? text.length : lineEnd, from + MAX_EXCERPT)).trim();
    out.push({ cents: money.cents, start: money.start, excerpt, subject });
  }
  return out;
}

/** Palavras que dizem que o valor é de uma cobrança à parte, mesmo citando um item ("frete do Batom X"). */
const SEPARATE_CHARGE = /(?<![a-z])(?:fretes?|entregas?|envios?|taxas?|minim[oa]s?|sinal|entrada|caucao|deposito)(?![a-z])/g;
/** As palavras de cobrança à parte que o trecho tem, já dobradas; vazio = o valor pode ser o de um item. */
export const separateCharges = (subject: string): string[] => foldForSearch(subject).match(SEPARATE_CHARGE) ?? [];

/** Como o item pode aparecer escrito. Nome de uma ou duas letras e código só de número casariam com qualquer coisa. */
function itemMentions(item: NamedCatalogItem): string[] {
  const code = /\p{L}/u.test(item.code) && !item.code.startsWith("auto:") ? [item.code] : [];
  return [item.name, ...item.aliases, ...code].filter((name) => foldForSearch(name).trim().length >= 3);
}

/**
 * Procura, em vários trechos, o item do catálogo de que cada um fala (`undefined` = nenhum). Nome inteiro, apelido ou
 * código, com a mesma dobra de texto da busca (caixa, acento, plural, hífen); o nome mais longo ganha. Fora do nome,
 * frete, taxa, pedido mínimo etc. tiram o valor do item.
 *
 * Cada nome é preparado UMA vez e guardado pela primeira palavra: um trecho só olha os nomes que começam por uma palavra
 * dele. Comparar tudo com tudo estourava o tempo da query (60 valores × 720 itens com apelidos).
 */
export function itemCiter<T extends NamedCatalogItem>(items: readonly T[]): (subject: string) => T | undefined {
  type Named = { item: T; order: number; matcher: NameMatcher };
  const byWord = new Map<string, Named[]>();
  /** Nome sem letra latina nem número: não há palavra por onde achar. */
  const unindexed: Named[] = [];
  let order = 0;
  for (const item of items) {
    for (const name of itemMentions(item)) {
      const matcher = nameMatcher(name);
      if (!matcher) continue;
      const named = { item, order: order++, matcher };
      if (matcher.needs.length === 0) unindexed.push(named);
      for (const form of matcher.needs[0] ?? []) {
        const list = byWord.get(form);
        if (list) list.push(named);
        else byWord.set(form, [named]);
      }
    }
  }
  return (subject) => {
    const text = foldText(subject);
    const candidates = new Set([...text.tokens].flatMap((token) => byWord.get(token) ?? []).concat(unindexed));
    let best: { item: T; length: number } | undefined;
    let rest = subject;
    for (const { item, matcher } of [...candidates].sort((a, b) => a.order - b.order)) {
      for (const { start, length } of occurrences(matcher, text)) {
        rest = rest.slice(0, start) + " ".repeat(length) + rest.slice(start + length);
        if (!best || length > best.length) best = { item, length };
      }
    }
    return best && separateCharges(rest).length === 0 ? best.item : undefined;
  };
}

/** Valores de um texto da empresa pelo começo (`start`) deles: identifica o valor sem repetir o que está escrito. */
export type ValuePositions = ReadonlyMap<string, ReadonlySet<number>>;

/**
 * A conferência falhou: os valores que podem ser de item. Frete, taxa e pedido mínimo ficam de fora (nunca são preço de
 * item, a não ser no nome dele, e o item do turno segue conferido); nos demais não há como distinguir.
 */
export function possibleItemValues(text: string): number[] {
  return companyValues(text).filter((value) => separateCharges(value.subject).length === 0).map((value) => value.start);
}

/** Posições, em cada texto, dos valores que são preço de item do catálogo. */
function outdatedValues(texts: (string | null | undefined)[], items: readonly NamedCatalogItem[]): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  if (items.length === 0) return out;
  const citedItem = itemCiter(items);
  for (const text of texts) {
    if (!text) continue;
    out.set(text, new Set(companyValues(text).filter((v) => citedItem(v.subject)).map((v) => v.start)));
  }
  return out;
}

// ── Valor de campo do ramo ─────────────────────────────────────────────────

/** Onde a resposta fala de um produto (marcador ou nome) e de quais ele pode ser (homônimos). */
type Mention = { start: number; end: number; products: CatalogAiProduct[] };

/** O que pode ficar entre o nome do campo e o valor: "o condomínio desse imóvel é de R$ 500". O resto ("incluso", "preço") barra. */
const FIELD_GLUE = new Set(
  ("e eh de do da dos das no na em o a desse dessa deste desta dele dela valor tem fica sai por custa esta hoje atual " + "atualmente mensal anual").split(" "),
);
/** Depois de "com condomínio", só isto: "com condomínio de R$ 500" fala da taxa; "com condomínio sai por R$ 500", do preço. */
const INCLUDED_GLUE = new Set("de do da no valor".split(" "));
const INCLUDES_FIELD = /(?:^|[^a-z0-9])(?:com|sem|mais|menos|incluindo|inclui|incluso|inclusa|junto|alem)\s+(?:o|a|do|da)?\s*$|[+/&]\s*$/;
const SUMS_UP = /(?:^|[^a-z0-9])(?:total|totais|soma|somando|somados|juntos|juntas)(?![a-z0-9])/;
const CLAUSE_END = /[.,;!?\n]|\s(?:e|mas)\s/gi;

/** "Condomínio (R$)" → "Condomínio". Vazio quando o rótulo só diz "preço"/"valor": esse nunca libera nada. */
function fieldPhrase(label: string): string {
  const phrase = label.replace(/\([^)]*\)/g, " ").replace(/[^\p{L}\d]+/gu, " ").trim();
  return contextWords(phrase).length > 0 ? phrase : "";
}

/** `text` (do valor anterior até este) termina dizendo que o valor é deste campo? */
function namedBefore(text: string, phrase: string, labels: Set<string>): boolean {
  const cut = [...text.matchAll(CLAUSE_END)].at(-1);
  const before = cut ? text.slice(cut.index + cut[0].length) : text;
  const found = findName(before, phrase).at(-1);
  if (!found || SUMS_UP.test(foldForSearch(before))) return false;
  const lead = foldForSearch(before.slice(0, found.start));
  const words = foldForSearch(before.slice(found.start + found.length)).split(/[\s:=–—()"-]+/).filter(Boolean);
  // "aluguel e condomínio: R$ 500" soma os dois; depois de outro valor ("IPTU R$ 100 e condomínio R$ 500"), não.
  const joined = cut !== undefined && cut[0].trim().toLowerCase() === "e" && text.slice(0, cut.index).trim() !== "" && lead.trim() === "";
  const included = joined || INCLUDES_FIELD.test(lead);
  if (included && !words.includes("de")) return false;
  return words.every((word) => word.includes(PRODUCT_FILL) || (included ? INCLUDED_GLUE.has(word) : FIELD_GLUE.has(word) || labels.has(word)));
}

/** O valor é seguido do campo: "R$ 500 de condomínio", "R$ 500/mês (condomínio)". "(condomínio incluso)" fala do preço. */
function namedAfter(after: string, phrase: string): boolean {
  const opening = after.match(/^\s*(?:(?:\/|por\s)\s*(?:m[êe]s|ano)|mensais|anuais)?\s*(\(\s*|(?:de|do|da)\s+(?:[oa]\s+)?)/i);
  const found = opening && findName(after, phrase).find((f) => f.start === opening[0].length);
  if (!found) return false;
  const next = after.slice(found.start + found.length);
  return opening[1].startsWith("(") ? /^\s*\)/.test(next) : !/^\s*(?:inclu|junto)/i.test(next);
}

/**
 * O valor escrito é o de um campo em reais ("o condomínio do Solar é R$ 500") do registro de que a frase fala? Exige o
 * NOME do campo colado ao valor, na mesma oração, e que o valor seja o do campo daquele registro: o mesmo número como
 * preço, ou na taxa de outro, continua barrado. Sem registro citado, só passa se todos os do turno têm esse valor.
 * `covered` já vem com nomes e marcadores cobertos; `previousEnd` = fim do valor anterior.
 */
function isFieldValue(session: CatalogSession, covered: string, mentions: Mention[], money: LocatedMoney, previousEnd: number): boolean {
  if (money.cents === null) return false;
  const defs = session.view.fields.filter(isMoneyField);
  if (defs.length === 0) return false;
  const before = covered.slice(previousEnd, money.start);
  const after = covered.slice(money.end).split(CLAUSE_END)[0];

  const inside = mentions.find((m) => m.start >= money.end && m.end <= money.end + after.length);
  const previous = mentions.filter((m) => m.end <= money.start).at(-1);
  const said = inside ?? previous;
  const all = new Set(mentions.flatMap((m) => m.products));
  const subjects = said ? said.products : all.size > 0 ? [...all] : session.products;

  const labels = new Set([session.view.labels.singular, session.view.labels.plural].map(foldForSearch));
  return defs.some((def) => {
    const phrase = fieldPhrase(def.label);
    if (!phrase) return false;
    const holds = (product: CatalogAiProduct) => {
      const value = product.fields?.[def.key];
      return typeof value === "number" && Math.round(value * unitScale(def) * 100) === money.cents;
    };
    if (subjects.length === 0 || !subjects.every(holds)) return false;
    return namedAfter(after, phrase) || namedBefore(before, phrase, labels);
  });
}

// ── Dinheiro nos textos do cadastro ────────────────────────────────────────
// Só para o que VAI AO MODELO: aqui esconder de mais custa uma palavra. A trava da resposta usa `locateMoney`, mais estrita.

const COIN = "(?:R\\$|US\\$|U\\$S|\\$|€|£|(?<!\\p{L})(?:BRL|USD|EUR|GBP))";
const AMOUNT = "(?:\\d[\\d.,]*\\d|\\d)";
const COIN_NAME = "(?:reais|real|contos?|d[óo]lares|d[óo]lar|euros?|libras\\s+esterlinas|BRL|USD|EUR|GBP|€|£)(?!\\p{L})";
const SCALE = "(?:mil|milh[ãa]o|milh[õo]es|mi)(?![\\p{L}\\d])(?:\\s+e\\s+(?:meio|\\d{1,3}(?:\\s+mil)?)(?![\\p{L}\\d]))?";
const SCALED = `${AMOUNT}\\s*(?:${SCALE}|k(?![\\p{L}\\d]))`;
const RANGE = "\\s*(?:a|at[ée]|ou|-|–)\\s*";
/** Depois de "390 mil": o fim, pontuação ou palavra que continua uma frase de preço. Um nome ("2 mil panfletos") é contagem. */
const PRICE_GOES_ON =
  "(?=\\s*(?:$|[^\\s\\p{L}\\d]|\\n)|\\s+(?:[àa]|ou|e|no|na|em|com|sem|por|para|pra|mais|menos|cada|mensais|anuais|at[ée]|se|negoci[áa]vel|parcelad[oa]s?|financiad[oa]s?|de\\s+(?:entrada|sinal|desconto|multa|cau[çc][ãa]o|luvas|itbi|taxa))(?!\\p{L}))";
/** Uma cobrança e o número dela, sem moeda: "sinal de 1.500", "caução: 3 aluguéis de 2100". */
const CHARGED =
  "(?<!\\p{L})(?:sinal|entrada|cau[çc][ãa]o|dep[óo]sito|taxa|multa|alugu[ée]is|aluguel|mensalidade|di[áa]ria|parcelas?|presta[çc](?:ão|ões)|condom[íi]nio|iptu|frete|pre[çc]o|valor|custo|desconto|sal[áa]rio|renda)" +
  "(?:\\s+(?:de|é|em|por|at[ée]|a\\s+partir\\s+de|m[íi]nim[oa]|m[áa]xim[oa]|mensal|anual|extra|fix[oa]|total))*\\s*[:=–-]?\\s*";
const NOT_A_UNIT = "(?!\\p{L})(?!\\s*(?:v|volts?|w|watts?|hz|ma|mah|amperes?|rpm|mbps|dpi|btus?|lm|k)(?!\\p{L}))(?!\\s*/)";

const MONEY_TEXT: RegExp[] = [
  new RegExp(`${COIN}\\s*(?:[:=–—-]\\s*)?${AMOUNT}(?:\\s*(?:${SCALE}|k(?![\\p{L}\\d])))?(?:${RANGE}(?:${COIN}\\s*)?\\d[\\d.,]+(?:\\s*${SCALE})?${NOT_A_PRICE_UNIT}${NOT_A_COUNT})?`, "giu"),
  new RegExp(`(?<![\\d.,])(?:${AMOUNT}${RANGE})?${AMOUNT}(?:\\s*${SCALE})?\\s*(?:de\\s+)?${COIN_NAME}`, "giu"),
];
/** Sem moeda ao lado: só vale se o texto antes não disser que o número conta outra coisa. */
const MONEY_GUESS: RegExp[] = [
  new RegExp(`(?<![\\d.,])(?:${AMOUNT}(?:\\s*${SCALE})?(?:${RANGE}|\\s+e\\s+))?${AMOUNT}\\s*${SCALE}${PRICE_GOES_ON}`, "giu"),
  // "k" sozinho é também quilômetro, quilate e resolução ("tv 4k"): só depois de uma palavra de preço.
  new RegExp(`(?<=${CHARGED}|(?<!\\p{L})(?:por|at[ée]|a\\s+partir\\s+de)\\s+)(?<![\\d.,])${SCALED}`, "giu"),
  new RegExp(`(?<=${CHARGED})(?<![\\d.,])(?!(?:19|20)\\d{2}(?!\\d))(?:\\d{1,3}(?:\\.\\d{3})+|\\d{3,})(?![\\d.,]*\\d)${NOT_A_PRICE_UNIT}${NOT_A_COUNT}${NOT_A_UNIT}`, "giu"),
  new RegExp(`(?<=(?<!\\p{L})\\d{1,2}\\s+alugu[ée]is\\s+de\\s+)${AMOUNT}`, "giu"),
];
const COUNTS_OTHER =
  /(?<![a-z])(?:tiragem|quantidade|capacidade|quilometragem|km|rodad[oa]s?|rodou|unidades|rpm|potencia|btus?|lumens|ciclos|estoque|pessoas|populacao|seguidores|clientes|garantia|autonomia|cep|telefone|codigo|matricula|protocolo|resolucao|tv|tela|corrida|ouro)(?![a-z])/;

/** Onde o texto do cadastro fala em dinheiro, em ordem e sem sobreposição. `about`: do que ele é (rótulo do campo). */
function moneyRanges(text: string, about = ""): { start: number; end: number }[] {
  const plain = withoutFormatting(text);
  const of = (patterns: RegExp[]) => patterns.flatMap((pattern) => [...plain.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length })));
  const guessed = of(MONEY_GUESS).filter(({ start }) => !COUNTS_OTHER.test(foldForSearch(`${about}: ${plain.slice(0, start).split(/[.;,!?]\s|\n/).pop() ?? ""}`)));
  const all = [...locateMoney(text), ...of(MONEY_TEXT), ...guessed].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const { start, end } of all) {
    const last = out[out.length - 1];
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else out.push({ start, end });
  }
  return out;
}

/** O texto do cadastro como o modelo o vê: cada valor em dinheiro vira `[valor]`. */
export function stripMoney(text: string, about?: string): string {
  return moneyRanges(text, about).reverse().reduce((out, { start, end }) => {
    const [, before, , after] = text.slice(start, end).match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    return `${out.slice(0, start)}${before}[valor]${after}${out.slice(end)}`;
  }, text);
}

/** Nomes que ficaram iguais sem o valor ganham a posição: cada um continua servindo para escolher. */
const distinctNames = (names: string[], word = "opção"): string[] => {
  const folded = names.map((name) => foldForSearch(name).trim());
  return names.map((name, i) => (folded.indexOf(folded[i]) !== folded.lastIndexOf(folded[i]) ? `${name} (${word} ${i + 1})` : name));
};

/** As opções da lista como o modelo as vê, na ordem do cadastro. A volta é `optionFromModel`. */
export const modelOptions = (options: readonly string[]): string[] => distinctNames(options.map((option) => stripMoney(option)));

const pick = (names: readonly string[], options: readonly string[], said: string): string => {
  const key = (name: string) => foldForSearch(name).replace(/\s+/g, " ").trim();
  const at = names.findIndex((name) => key(name) === key(said));
  return at >= 0 ? options[at] : said;
};

/** O nome que o modelo escolheu → a opção do cadastro. O que não é opção volta como veio. */
export const optionFromModel = (options: readonly string[], said: string): string => pick(modelOptions(options), options, said);

type Variants = Pick<CatalogAiProduct, "variants">;
/** As variações como o modelo as vê: "P R$ 55" vira "P" (um pedaço do nome já serve ao pedido), e só valor vira `[valor]`. */
const modelVariants = ({ variants }: Variants): string[] =>
  distinctNames(variants.map(({ name }) => {
    const hidden = stripMoney(name);
    return hidden === name ? name : hidden.replace(/[\s(:–—-]*\[valor\][\s)]*$/, "") || hidden;
  }));

/** Os nomes das variações sem valor em dinheiro, na ordem do cadastro. */
export const variantNamesForModel = (product: Variants): string[] => modelVariants(product);

/** Uma variação do cadastro como o modelo a vê. A que saiu do cadastro fica só sem o valor. */
export function variantForModel(product: Variants | undefined, name: string): string {
  const at = product?.variants.findIndex((v) => v.name === name) ?? -1;
  return at >= 0 ? modelVariants(product!)[at] : modelVariants({ variants: [{ name }] })[0];
}

/**
 * O nome de variação que o modelo escreveu → o do cadastro. `null` = ambíguo: sem o valor, mais de uma tem esse nome ("P" e
 * "P R$ 60"), e escolher aqui daria ao cliente um preço que ninguém confirmou.
 */
export function variantFromModel(product: Variants, said: string): string | null {
  const names = modelVariants(product);
  const key = foldForSearch(said).replace(/\s+/g, " ").trim();
  const numbered = names.filter((name, i) => name !== product.variants[i].name && foldForSearch(name).replace(/ \(opcao \d+\)$/, "").trim() === key);
  if (numbered.length > 1) return null;
  return pick(names, product.variants.map((v) => v.name), said);
}

export { wordForms };

/** Um texto dobrado uma vez, com as palavras dele, para procurar vários nomes. */
type FoldedText = { folded: string; map: number[]; length: number; tokens: ReadonlySet<string> };
function foldText(text: string): FoldedText {
  const { folded, map } = foldWithMap(text);
  return { folded, map, length: text.length, tokens: new Set(folded.split(/[^a-z0-9]+/).filter(Boolean)) };
}

/**
 * Um nome pronto para ser procurado. `needs` = o que o texto precisa ter entre as palavras dele (uma das formas de cada
 * entrada) para o nome PODER aparecer: descarta quase tudo sem expressão regular, que só é compilada quando preciso.
 */
type NameMatcher = { needs: readonly (readonly string[])[]; pattern: () => RegExp };
function nameMatcher(name: string): NameMatcher | null {
  const words = foldForSearch(withoutFormatting(name)).split(/[\s-]+/).filter(Boolean).map(wordForms);
  if (words.length === 0) return null;
  // Palavra com pontuação ("c/gel") tem uma forma só, e cada trecho de letras e números dela é uma palavra do texto.
  const needs = words.flatMap((forms) => (forms.length > 1 ? [forms] : forms[0].split(/[^a-z0-9]+/).filter(Boolean).map((part) => [part])));
  let compiled: RegExp | undefined;
  const pattern = () => {
    const source = words.map((forms) => `(?:${forms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`).join("[\\s-]+");
    return (compiled ??= new RegExp(`(?<![a-z0-9])${source}(?![a-z0-9]|[.,]\\d)`, "g"));
  };
  return { needs, pattern };
}

const mayAppear = ({ needs }: NameMatcher, { tokens }: FoldedText) => needs.every((forms) => forms.some((form) => tokens.has(form)));

function occurrences(matcher: NameMatcher, text: FoldedText): { start: number; length: number }[] {
  if (!mayAppear(matcher, text)) return [];
  return [...text.folded.matchAll(matcher.pattern())].map((match) => {
    const start = text.map[match.index ?? 0];
    return { start, length: (text.map[(match.index ?? 0) + match[0].length] ?? text.length) - start };
  });
}

/**
 * Onde o nome do produto aparece, sem diferenciar maiúscula, acento, plural, hífen nem espaços repetidos. Não
 * corta palavra nem número: "Batom 25" não cobre parte de "batom 25,00".
 */
export function findName(text: string, name: string): { start: number; length: number }[] {
  const matcher = nameMatcher(name);
  return matcher ? occurrences(matcher, foldText(text)) : [];
}

// ── Preenchimento ──────────────────────────────────────────────────────────

/** Um valor que entrou na resposta, para o registro do turno. */
export type CatalogUsage = {
  code: string;
  name: string;
  variant?: string;
  priceCents: number;
  /** Ausente = fixo. "A partir de" e sob consulta não entram em soma. */
  priceMode?: Exclude<CatalogPriceMode, "fixed">;
  compareAtPriceCents?: number;
  availability: CatalogAvailability;
};

/** Foto pedida na resposta, na ordem das linhas `[foto N: …]` do texto. */
export type CatalogPhoto = { code: string; caption: string; imageUrl: string };

export type CatalogRender =
  | { ok: true; text: string; used: CatalogUsage[]; photos: CatalogPhoto[]; /** Textos de campo escritos pelo servidor (`renderReply`). */ fields?: string[] }
  | {
      ok: false;
      reason: "marcador_desconhecido" | "preco_digitado" | "precos_sem_nome";
      evidence: string;
      /** O valor está nos textos da empresa e não vale: é de item do catálogo, ou não deu para conferir de que ele é. */
      written?: "catalog" | "unchecked";
      /** Marcador de campo: a frase fala de outro registro, não diz de qual, ou o apresenta como preço. */
      field?: "another" | "unnamed" | "as_price";
    };

const MARKER = /\{\{\s*(p\d+)(?:\.(v\d+))?\.(item|preco|preco_anterior|foto|link)\s*\}\}/g;
const PHOTO_MARKER = /\{\{\s*(p\d+)\.foto\s*\}\}/g;
const ORDER_MARKER = /\{\{\s*pedido\s*\}\}/g;

/** Códigos dos registros que o texto do modelo apresenta por marcador (`{{pN…}}`): o que o cliente vai ver. */
export function citedCodes(session: CatalogSession, text: string): Set<string> {
  return new Set([...text.matchAll(MARKER)].flatMap((m) => session.products[Number(m[1].slice(1)) - 1]?.code ?? []));
}

/**
 * O preço que representa o registro inteiro. Com variações de preços diferentes não há um só: "a partir de" o menor entre
 * as que dá para vender. Nunca o preço base como se fosse o de uma variação que tem o dela.
 */
function wholePrice(product: CatalogAiProduct): CaptionPrice {
  if ((product.priceMode ?? "fixed") !== "fixed" || product.variants.length === 0) return product;
  const prices = product.variants.map((v) => ({ cents: v.priceCents ?? product.priceCents, sellable: isSellable(v.availability ?? product.availability) }));
  const distinct = new Set(prices.map((p) => p.cents));
  if (distinct.size === 1 && distinct.has(product.priceCents)) return product;
  const sellable = prices.filter((p) => p.sellable);
  const lowest = Math.min(...(sellable.length > 0 ? sellable : prices).map((p) => p.cents));
  return { priceCents: lowest, availability: product.availability, ...(distinct.size > 1 ? { priceMode: "from" as const } : {}) };
}

/** O preço e a situação de uma variação; sem preço próprio vale o do registro. */
function variantPrice(product: CatalogAiProduct, variant: CatalogAiProduct["variants"][number]): CaptionPrice {
  const availability = variant.availability ?? product.availability;
  return variant.priceCents !== undefined ? { priceCents: variant.priceCents, availability } : { ...product, availability };
}

/** Logo depois do marcador, a frase do modelo diz a situação: "{{p1.item}} está reservado no momento". */
const SAID_STATUS =
  /^[^\S\n]*(?:[—–,:-][^\S\n]*)?(?:(?:mas|e|que|ela|ele|infelizmente)[^\S\n]+)*est[aá][^\S\n]+(?:(?:no[^\S\n]+momento|agora|hoje)[^\S\n]+)?(reservad[oa]|indispon[ií]vel|sob[^\S\n]+encomenda)(?!\p{L})/iu;

/** A frase repete a situação do marcador: "(reservado) está reservado" sai uma vez só. */
function withoutSaidStatus<T extends CaptionPrice>(price: T, after: string): T {
  const said = foldForSearch(after.match(SAID_STATUS)?.[1] ?? "").replace(/a$/, "o");
  return said && said === foldForSearch(AVAILABILITY_TEXT[price.availability]).replace(/a$/, "o") ? { ...price, availability: "available" } : price;
}

/** "A Poltrona Linho está saindo por {{p1.item}}": o nome já está na frase, o marcador escreve só o preço. */
const PRICE_INTRO = /[*_]*[^\S\n]+(?:(?:(?:est[aá]|sai|fica)[^\S\n]+)?(?:saindo[^\S\n]+)?por|custa)[^\S\n]+[*_]*$/iu;

function nameJustSaid(before: string, name: string): boolean {
  const intro = before.match(PRICE_INTRO);
  if (!intro) return false;
  const said = before.slice(0, intro.index);
  return foldForSearch(said.slice(-name.length)) === foldForSearch(name) && !/[\p{L}\d]$/u.test(said.slice(0, -name.length));
}

/** Linha só com o item de um produto cuja foto vai junto: a legenda já diz tudo. */
function dropItemsWithPhoto(text: string): string {
  const withPhoto = new Set([...text.matchAll(PHOTO_MARKER)].map((m) => m[1]));
  if (withPhoto.size === 0) return text;
  return text
    .split("\n")
    .filter((line) => {
      const only = line.match(/^\s*(?:[-•*]\s*)?\{\{\s*(p\d+)\.item\s*\}\}\s*$/);
      return !only || !withPhoto.has(only[1]);
    })
    .join("\n");
}

/**
 * Troca os marcadores pelos dados do cadastro e barra qualquer valor que o
 * modelo tenha digitado, menos o de um campo em reais dito com o nome do campo
 * e do registro certo (`isFieldValue`). `allowedTexts` são textos da própria empresa
 * (conhecimento, instruções, notas): um valor escrito neles pode ser repetido
 * quando fala da mesma coisa (frete, pedido mínimo; ver `isCompanyValue`).
 *
 * `standingTexts` são os textos permanentes (conhecimento e instruções do atendente), um subconjunto de
 * `allowedTexts`: neles, valor de item do catálogo (`catalogItems` + os do turno) NÃO libera, vale o cadastro. Nota
 * da equipe e orientação humana ficam de fora: são decisão de uma pessoa sobre esta conversa.
 * `standingUnchecked`: os valores deles que não deu para conferir se são de item; só esses também não liberam.
 */
export function renderCatalogReply(
  session: CatalogSession,
  text: string,
  options: {
    currency?: string;
    allowedTexts?: (string | null | undefined)[];
    standingTexts?: (string | null | undefined)[];
    catalogItems?: readonly NamedCatalogItem[];
    standingUnchecked?: ValuePositions;
  } = {},
): CatalogRender {
  // 0. A linha `[foto N: …]` é do sistema: escrita pelo modelo, chegaria ao cliente ou trocaria a foto.
  const typedPhoto = text.split("\n").find(isPhotoLine);
  if (typedPhoto) return { ok: false, reason: "marcador_desconhecido", evidence: typedPhoto.trim() };

  // 1. Valores digitados, olhando o texto SEM os marcadores e sem os nomes dos produtos. `covered` tem o
  // mesmo comprimento, com o lugar deles preenchido: diz que ali se falava de um produto.
  let bare = text;
  let covered = text;
  const cover = (length: number) => (length > 2 ? ` ${PRODUCT_FILL.repeat(length - 2)} ` : PRODUCT_FILL.repeat(length));
  const hide = (at: number, length: number) => {
    bare = bare.slice(0, at) + " ".repeat(length) + bare.slice(at + length);
    covered = covered.slice(0, at) + cover(length) + covered.slice(at + length);
  };
  const mentions: Mention[] = [];
  for (const marker of [...text.matchAll(MARKER), ...text.matchAll(ORDER_MARKER)]) {
    const start = marker.index ?? 0;
    hide(start, marker[0].length);
    const product = marker[1] ? session.products[Number(marker[1].slice(1)) - 1] : undefined;
    if (product) mentions.push({ start, end: start + marker[0].length, products: [product] });
  }
  // Só depois dos marcadores: `preco_anterior` tem sublinhado.
  bare = withoutFormatting(bare);
  covered = withoutFormatting(covered);
  for (const product of [...session.products].sort((a, b) => b.name.length - a.name.length)) {
    const found = findName(bare, product.name);
    if (found.length === 0) continue;
    const folded = foldForSearch(product.name);
    const products = session.products.filter((p) => foldForSearch(p.name) === folded);
    for (const { start, length } of found) {
      hide(start, length);
      mentions.push({ start, end: start + length, products });
    }
  }
  mentions.sort((a, b) => a.start - b.start);
  const typed = locateMoney(bare).sort((a, b) => a.start - b.start);
  const items = [...(options.catalogItems ?? []), ...session.products.map(({ code, name }) => ({ code, name, aliases: [] }))];
  const ofItems: ValuePositions = typed.length > 0 ? outdatedValues(options.standingTexts ?? [], items) : new Map();
  const unchecked: ValuePositions = options.standingUnchecked ?? new Map();
  const blocked: ValuePositions = new Map([...new Set([...ofItems.keys(), ...unchecked.keys()])].map((key) => [key, new Set([...(ofItems.get(key) ?? []), ...(unchecked.get(key) ?? [])])]));
  const isWritten = (money: LocatedMoney, except: ValuePositions) => isCompanyValue(covered, money, options.allowedTexts ?? [], session.view.labels, except);
  const loose = typed.find((m, i) => !isWritten(m, blocked) && !isFieldValue(session, covered, mentions, m, typed[i - 1]?.end ?? 0));
  if (loose) {
    const written = isWritten(loose, ofItems) ? "unchecked" : isWritten(loose, new Map()) ? "catalog" : undefined;
    return { ok: false, reason: "preco_digitado", evidence: loose.evidence, ...(written ? { written } : {}) };
  }

  // 2. Marcadores.
  let failure: CatalogRender | null = null;
  const used = new Map<string, CatalogUsage>();
  const standalone = new Set<string>();
  const money = (cents: number) => formatCatalogMoney(cents, options.currency);
  const photos: CatalogPhoto[] = [];
  const template = dropItemsWithPhoto(text.replace(REPEATED_PRICE, "$1"));
  const filled = template.replace(MARKER, (marker: string, ref: string, variantRef: string | undefined, field: string, offset: number) => {
    const product = session.products[Number(ref.slice(1)) - 1];
    const variant = variantRef && product ? product.variants[Number(variantRef.slice(1)) - 1] : undefined;
    const missing =
      !product ||
      (variantRef !== undefined && !(variant && (field === "item" || (field === "preco" && variant.priceCents !== undefined)))) ||
      (field === "preco_anterior" && !hasPromo(wholePrice(product))) ||
      (field === "link" && !webLink(product));
    if (missing) {
      failure ??= { ok: false, reason: "marcador_desconhecido", evidence: marker };
      return marker;
    }
    // O endereço sai do cadastro, sem contar como preço usado.
    if (field === "link") return webLink(product)!;
    const price = variant ? variantPrice(product, variant) : wholePrice(product);
    const inherits = variant?.priceCents === undefined;
    // "A partir de" por causa das variações fica sem `priceMode`: a conferência do valor citado o trataria como mínimo aberto.
    used.set(`${product.code}|${variant?.name ?? ""}`, {
      code: product.code,
      name: product.name,
      ...(variant ? { variant: variant.name } : {}),
      priceCents: price.priceCents,
      ...(inherits && product.priceMode && product.priceMode !== "fixed" ? { priceMode: product.priceMode } : {}),
      ...(inherits && product.compareAtPriceCents !== undefined ? { compareAtPriceCents: product.compareAtPriceCents } : {}),
      availability: price.availability,
    });
    if (field === "item") {
      const suffix = variant ? ` - ${variant.name}` : "";
      const shown = withoutSaidStatus(price, template.slice(offset + marker.length));
      // "Por a partir de" não se diz: sem preço fixo a linha segue inteira.
      const onlyPrice = (price.priceMode ?? "fixed") === "fixed" && nameJustSaid(template.slice(0, offset), product.name + suffix);
      return onlyPrice ? productPriceText(shown, options.currency) : productLine(displayName(session, product) + suffix, shown, options.currency);
    }
    if (field === "foto") {
      if (photos.some((p) => p.code === product.code)) return "";
      const imageUrl = product.imageUrls?.[0];
      // Sem foto ou acima do teto: o produto sai em texto.
      if (!imageUrl || photos.length >= MAX_REPLY_PHOTOS) return productLine(displayName(session, product), price, options.currency);
      const caption = productCaption(displayName(session, product), price, options.currency);
      photos.push({ code: product.code, caption, imageUrl });
      return `\n\n${photoLine(photos.length, caption)}\n\n`;
    }
    standalone.add(product.code);
    if (field === "preco") return priceValueText(price, options.currency).replace(/^[AV]/, (c) => c.toLowerCase());
    return money(price.compareAtPriceCents!);
  });
  if (failure) return failure;
  const withOrder = placeOrder(session, filled);
  for (const item of session.order?.used ?? []) used.set(`${item.code}|${item.variant ?? ""}`, item);
  const rendered =
    photos.length > 0 || session.order ? withOrder.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : withOrder;
  const leftover = rendered.match(/\{\{[^}]*\}?\}?/);
  if (leftover) return { ok: false, reason: "marcador_desconhecido", evidence: leftover[0] };
  // Dois produtos com preço solto: nada garante qual valor é de qual.
  if (standalone.size > 1) return { ok: false, reason: "precos_sem_nome", evidence: [...standalone].join(", ") };
  return { ok: true, text: rendered, used: [...used.values()], photos };
}

const TITLE_TAIL = "pedido(?:\\s+(?:ficou|fica|est[aá]|assim|agora|at[eé]\\s+agora|por\\s+enquanto|atualizado|completo))*";
/** Só um título ("Seu pedido:", "Aqui está o seu pedido:"), numa linha ou depois de outra frase: o resumo já traz o dele. */
const ORDER_TITLE = new RegExp(`(^|\\n|[.!?…]\\s+)[*_]*(?:(?:aqui\\s+est[aá]|este\\s+é|segue)\\s+)?(?:o\\s+)?(?:seu\\s+)?${TITLE_TAIL}[*_]*\\s*[:.]?[*_]*\\s*$`, "iu");
/** Frase do modelo que já apresenta o pedido ("Anotei seu pedido:"): fica, e o título que sai é o do resumo. */
const PRESENTS_ORDER = new RegExp(`(?<!\\p{L})seu\\s+${TITLE_TAIL}[*_]*:[*_]*$`, "iu");

function appendOrder(before: string, order: string): string {
  const kept = before.replace(ORDER_TITLE, "$1").trimEnd();
  return [kept, PRESENTS_ORDER.test(kept) ? order.replace(/^Seu pedido:\n/, "") : order].filter(Boolean).join("\n\n");
}

/**
 * O resumo calculado entra onde o modelo escreveu `{{pedido}}`. Se o pedido mudou
 * ou foi mostrado e ele esqueceu o marcador, o resumo entra antes do último bloco:
 * o cliente sempre vê o pedido e o total feitos pelo sistema.
 */
function placeOrder(session: CatalogSession, text: string): string {
  const order = session.order;
  if (!order) return text;
  const [before, ...rest] = text.split(ORDER_MARKER);
  if (rest.length > 0) {
    return `${appendOrder(before, order.text)}\n\n${rest.join("")}`;
  }
  const parts = text.trim().split(/\n\s*\n/);
  const last = parts.length > 1 ? parts.splice(-1) : [];
  return [appendOrder(parts.join("\n\n"), order.text), ...last].join("\n\n");
}

/** O que dizer ao modelo para ele refazer. */
export function catalogRetryHint(failure: Extract<CatalogRender, { ok: false }>): string {
  // Está nos textos da empresa, mas copiá-lo de novo seria recusado de novo.
  if (failure.written === "unchecked") {
    return `Resposta recusada: não foi possível conferir o valor "${failure.evidence}" das instruções com o catálogo, e a condição escrita junto dele (promoção, desconto, prazo) também não vale. Não escreva esse valor de novo: consulte o catálogo e use {{p1.item}} ou {{p1.preco}}; se não encontrar, diga que vai confirmar o valor com a equipe.`;
  }
  if (failure.written === "catalog") {
    return `Resposta recusada: o valor "${failure.evidence}" é de um registro do catálogo, e vale o preço do cadastro, não o das instruções. A condição escrita junto dele (promoção, desconto, prazo) também não vale. Não escreva esse valor de novo: consulte o catálogo e use {{p1.item}} ou {{p1.preco}}.`;
  }
  if (failure.reason === "preco_digitado") {
    return `Resposta recusada: você escreveu um valor ("${failure.evidence}"). Não digite preços; consulte o catálogo e use {{p1.item}} ou {{p1.preco}}. Se for um valor de campos (taxa, sinal), escreva o marcador que está nele (ex.: {{p1.campo.taxa}}) no lugar do número, com o nome do campo e de qual registro ele é. Se for um valor das instruções da empresa (frete, pedido mínimo), diga na mesma frase do que ele é, com as palavras das instruções; se não der, responda à pergunta sem valor nenhum (ex.: se entregam, pergunte o bairro). Preço de registro do catálogo vale o do cadastro, mesmo que as instruções tragam outro.`;
  }
  if (failure.field === "as_price") {
    return `Resposta recusada: ${failure.evidence} é o valor de uma característica, não o preço nem o aluguel. Diga o nome da característica junto dele; para o preço, use {{pN.item}} ou {{pN.preco}}.`;
  }
  if (failure.field === "unnamed") {
    return `Resposta recusada: com mais de um registro, a frase com ${failure.evidence} precisa dizer de qual ele é. Escreva o nome do registro na mesma frase, antes do marcador.`;
  }
  if (failure.reason === "precos_sem_nome" && failure.evidence.includes(".campo.")) {
    return `Resposta recusada: ${failure.evidence} é de um registro e a frase fala de outro. Diga o nome do registro certo na mesma frase, ou use o marcador do registro de que está falando.`;
  }
  if (failure.reason === "precos_sem_nome") {
    return "Resposta recusada: com mais de uma opção, use {{p1.item}}, {{p2.item}} (nome e preço juntos), nunca {{p1.preco}} solto.";
  }
  if (isPhotoLine(failure.evidence)) {
    return "Resposta recusada: não escreva a linha da foto. Para enviar a foto, use {{p1.foto}} sozinho numa linha.";
  }
  if (/pedido/i.test(failure.evidence)) {
    return "Resposta recusada: {{pedido}} só existe depois de chamar montarPedido neste atendimento. Chame montarPedido com todos os itens.";
  }
  return `Resposta recusada: o marcador ${failure.evidence} não existe. Use apenas os marcadores que a consulta devolveu.`;
}
