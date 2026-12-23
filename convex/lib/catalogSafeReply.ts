// Textos que saem no lugar da resposta recusada pela conferência do catálogo, no idioma da conversa. Puro.
// Nenhum afirma o que o servidor não fez: qual usar depende de o repasse ter sido criado.
import { CATALOG_SAFE_REPLY } from "./catalogAi";
import { detectLanguage } from "./languageDetect";
import { baseLanguage, normalizeLanguageCode } from "./languages";

/**
 * - `value`: resposta barrada COM repasse criado (ou já aberto).
 * - `valueAlone`: resposta barrada e ninguém avisado.
 * - `orderOpen`: pedido anotado que ainda não foi para a equipe. Pergunta: o "sim" fecha no próximo turno.
 * - `orderDoubt`: o mesmo, com o que o cliente pediu por último em dúvida.
 * - `orderDoubtSent`: o pedido foi para a equipe com a dúvida escrita.
 * - `orderSent`, `withTeam`: o repasse foi criado e o modelo não respondeu (pedido fechado, ou outro assunto).
 *
 * Com repasse aberto a IA não lê a próxima fala: nenhum texto que sai depois dele faz pergunta.
 */
export type SafeText = "value" | "valueAlone" | "orderOpen" | "orderDoubt" | "orderDoubtSent" | "orderSent" | "withTeam";

const PORTUGUESE: Record<SafeText, string> = {
  value: CATALOG_SAFE_REPLY,
  valueAlone: "Não consegui confirmar esse valor agora. Pode me perguntar de novo daqui a pouco?",
  orderOpen: "Seu pedido está anotado, mas ainda não foi enviado. Posso passar para a equipe agora?",
  orderDoubt: "Ainda não fechei seu pedido: ficou uma dúvida no que você pediu por último. Posso passar para a equipe conferir com você?",
  orderDoubtSent: "Passei seu pedido para a equipe, mas ficou uma dúvida no que você pediu por último. Ela confere com você antes de fechar.",
  orderSent: "Passei seu pedido para a equipe, que continua o atendimento com você por aqui.",
  withTeam: "Seu atendimento já está com a equipe, que continua com você por aqui.",
};
const BY_LANGUAGE: Record<"pt" | "es" | "en", Record<SafeText, string>> = {
  pt: PORTUGUESE,
  es: {
    value: "Voy a confirmar ese valor con el equipo y te respondo enseguida.",
    valueAlone: "No pude confirmar ese valor ahora. ¿Me lo preguntas de nuevo en un rato?",
    orderOpen: "Tu pedido está anotado, pero todavía no se envió. ¿Puedo pasarlo al equipo ahora?",
    orderDoubt: "Todavía no cerré tu pedido: quedó una duda en lo último que pediste. ¿Puedo pasarlo al equipo para que lo revise contigo?",
    orderDoubtSent: "Pasé tu pedido al equipo, pero quedó una duda en lo último que pediste. Lo revisan contigo antes de cerrarlo.",
    orderSent: "Pasé tu pedido al equipo, que sigue la atención contigo por aquí.",
    withTeam: "Tu atención ya está con el equipo, que sigue contigo por aquí.",
  },
  en: {
    value: "Let me confirm that amount with the team and I'll get right back to you.",
    valueAlone: "I couldn't confirm that amount right now. Could you ask me again in a little while?",
    orderOpen: "Your order is noted, but it hasn't been sent yet. Can I pass it to the team now?",
    orderDoubt: "I haven't closed your order yet: there's an open question about your last request. Can I pass it to the team to check with you?",
    orderDoubtSent: "I passed your order to the team, but there's an open question about your last request. They'll check with you before closing it.",
    orderSent: "I passed your order to the team. They'll take it from here in this chat.",
    withTeam: "Our team has your request and will take it from here in this chat.",
  },
};

/** Abaixo disto a detecção não decide sozinha: vale o idioma já guardado na conversa. */
const SURE = 0.6;

type Speech = {
  /** Idioma do agente: um código, ou `auto` (responde no idioma do cliente). */
  language?: string;
  conversationLang?: string | null;
  customerText: string;
  /** O que o modelo escreveu nesta resposta, com os marcadores e sem os nomes dos itens. */
  ownText?: string;
  history: { de: string; texto: string }[];
};

type ReplyLanguage = "pt" | "es" | "en";

/** Palavras comuns numa resposta que não existem nas outras duas línguas ("no", "do", "as", "for" e "delivery" ficam de fora). */
const COMMON_WORDS: Record<ReplyLanguage, ReadonlySet<string>> = {
  pt: new Set("você vocês não seu sua seus suas com uma um dos das em os é são temos tenho quer prefere pra ou mais mas olá oi anotei pronto até isso isto esse essa também aqui ao na nas nos pelo pela foi está".split(" ")),
  es: new Set("hola tenemos tengo tienes tienen quieres quiere prefieres prefiere usted ustedes tus aquí el los las un una y con del al muy gracias tienda envío retiro más pero también cuál cómo cuánto puedo puedes anoté agregué listo perfecto lo está".split(" ")),
  en: new Set("the you your is are we here what would like and how have it i our this that with of to please hi hello great thanks got added pickup can want which sure yes".split(" ")),
};

/** O idioma do texto do modelo, só quando não há dúvida: duas palavras ou mais, e três vezes as de qualquer outro. */
function ownLanguage(text: string): ReplyLanguage | undefined {
  const words = new Set(text.replace(/\{\{[^}]*\}\}/g, " ").toLowerCase().split(/[^\p{L}]+/u));
  const ranked = (Object.keys(COMMON_WORDS) as ReplyLanguage[])
    .map((lang) => ({ lang, hits: [...words].filter((word) => COMMON_WORDS[lang].has(word)).length }))
    .sort((a, b) => b.hits - a.hits);
  return ranked[0].hits >= 2 && ranked[0].hits >= ranked[1].hits * 3 ? ranked[0].lang : undefined;
}

/**
 * Idioma do agente, se fixo. Em `auto`: a fala do cliente neste turno, o do texto do próprio modelo nesta resposta (a primeira fala
 * é curta e traz nome de item em português; o texto fixo sai dentro dessa resposta), o idioma guardado na conversa e as falas anteriores. Português quando o idioma não é espanhol nem
 * inglês, ou quando não dá para saber.
 */
export function replyLanguage({ language, conversationLang, customerText, ownText = "", history }: Speech): ReplyLanguage {
  const detected = (text: string) => {
    const found = detectLanguage(text);
    return found && found.confidence >= SURE ? found.lang : undefined;
  };
  const code =
    language?.trim().toLowerCase() === "auto"
      ? detected(customerText) ?? ownLanguage(ownText) ?? normalizeLanguageCode(conversationLang) ?? detected(history.filter((m) => m.de === "cliente").map((m) => m.texto).join(" "))
      : normalizeLanguageCode(language);
  const base = code ? baseLanguage(code) : "pt";
  return base === "es" || base === "en" ? base : "pt";
}

export const safeReply = (speech: Speech, which: SafeText = "value"): string => BY_LANGUAGE[replyLanguage(speech)][which];

/** A fala anterior foi a pergunta sobre a dúvida? Um "sim" a ela fecha o pedido, mas não resolve o que ficou de fora. */
export const askedAboutDoubt = (text: string): boolean => Object.values(BY_LANGUAGE).some(({ orderDoubt }) => text.includes(orderDoubt));

/** A fala é uma das perguntas do servidor que pedem licença para passar o pedido à equipe? */
export const askedToPass = (text: string): boolean =>
  Object.values(BY_LANGUAGE).some(({ orderOpen, orderDoubt }) => text.includes(orderOpen) || text.includes(orderDoubt));

/**
 * Rótulos fixos do resumo do pedido (`composeOrder`), cada um preso ao lugar dele na linha: nome de item não é traduzido.
 * O resumo guardado, que a equipe lê, continua em português.
 */
const ORDER_LABELS: [RegExp, { es: string; en: string }][] = [
  [/^Seu pedido:$/gm, { es: "Tu pedido:", en: "Your order:" }],
  [/^(\d+x .*\([^()]*\d) cada\)(?=: )/gm, { es: "$1 c/u)", en: "$1 each)" }],
  [/^(\d+x .*) \(sob encomenda\)$/gm, { es: "$1 (por encargo)", en: "$1 (made to order)" }],
  [/^(\d+x .*: )a partir de ([^:]*\d) cada(?= \(|$)/gm, { es: "$1desde $2 c/u", en: "$1from $2 each" }],
  [/^(\d+x .*: )a partir de (?=[^:]*$)/gm, { es: "$1desde ", en: "$1from " }],
  [/^(\d+x .*: )valor sob consulta(?= \(|$)/gm, { es: "$1precio a consultar", en: "$1price on request" }],
  [/^Total dos produtos com preço fixo: /gm, { es: "Total de los productos con precio fijo: ", en: "Total for fixed-price products: " }],
  [/^Total com preço fixo: /gm, { es: "Total con precio fijo: ", en: "Fixed-price total: " }],
  [/^Total dos produtos: /gm, { es: "Total de los productos: ", en: "Products total: " }],
  [/^Valor dos itens sem preço fixo: a equipe confirma com você$/gm, { es: "Valor de los artículos sin precio fijo: el equipo lo confirma contigo", en: "Items without a fixed price: the team will confirm the amount with you" }],
  [/^Frete: a combinar$/gm, { es: "Envío: a convenir", en: "Shipping: to be arranged" }],
  [/^Não entrou \(indisponível\): /gm, { es: "No incluido (no disponible): ", en: "Not included (unavailable): " }],
];

export function orderTextIn(language: ReplyLanguage, text: string): string {
  return language === "pt" ? text : ORDER_LABELS.reduce((out, [label, translated]) => out.replace(label, translated[language]), text);
}

const AMOUNT = "(?:R\\$|US\\$|€|[A-Z]{3})\\s[\\d.]+,\\d{2}";
/** O que o sistema escreve em volta do preço em `{{pN.item}}` e na legenda. Preso ao valor, para não mexer no resto da frase. */
const PRICE_LABELS: [RegExp, { es: string; en: string }][] = [
  [new RegExp(` \\(de (${AMOUNT})\\)`, "g"), { es: " (antes $1)", en: " (was $1)" }],
  [new RegExp(`A partir de (?=${AMOUNT})`, "g"), { es: "Desde ", en: "From " }],
  [new RegExp(`a partir de (?=${AMOUNT})`, "g"), { es: "desde ", en: "from " }],
  [new RegExp(` por (?=${AMOUNT})`, "g"), { es: " por ", en: " for " }],
  [/(^|: )Valor sob consulta/gm, { es: "$1Precio a consultar", en: "$1Price on request" }],
  ...([["reservado", "reservado", "reserved"], ["indisponível", "no disponible", "unavailable"], ["sob encomenda", "por encargo", "made to order"]] as const).map(
    ([pt, es, en]): [RegExp, { es: string; en: string }] => [
      new RegExp(`(${AMOUNT}\\)?|Precio a consultar|Price on request) \\(${pt}\\)`, "g"),
      { es: `$1 (${es})`, en: `$1 (${en})` },
    ],
  ),
];

export function priceTextIn(language: ReplyLanguage, text: string): string {
  return language === "pt" ? text : PRICE_LABELS.reduce((out, [label, translated]) => out.replace(label, translated[language]), text);
}

/** "Anotei no seu pedido:" e, embaixo, "Seu pedido:": a frase do modelo já apresenta, o título do resumo sai. */
export const withoutRepeatedTitle = (text: string): string =>
  text.replace(/^([^\n]*(?<!\p{L})(?:pedido|order)(?!\p{L})[^\n.!?]*:[*_]*)[^\S\n]*\n+(?:Seu pedido|Tu pedido|Your order):\n/gimu, "$1\n\n");
