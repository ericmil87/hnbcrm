// Valor que o CLIENTE citou ("vi por R$ 99, confirma?") no atendente de IA. Puro. O modelo não vê preços, então não sabe
// se o valor citado confere: o servidor compara, avisa em cada registro (`valor_citado_confere`, em `viewForModel`) e
// recusa a resposta que confirma um valor errado, nega um certo ou aceita uma proposta.
import { companyValues, comparableQuotes, currentPrices, findMoney, isPriceOf, mayBeAboveMinimum, NOT_A_COUNT, NOT_A_PRICE_UNIT, quotedField, saidVariants, separateCharges, withoutFormatting, type CatalogRender, type CatalogSession, type CatalogUsage, type ComparableQuote, type QuotedValue } from "./catalogAi";
import { parsePriceCents } from "./catalogImport";
import { foldForSearch } from "./searchFold";

const plain = (text: string) => foldForSearch(withoutFormatting(text));

/** "tava por 99", "não era 149?": fala de cliente. Na resposta do modelo estas formas não contam como valor. */
const BARE_VALUE = new RegExp(`(?<!\\p{L})((?:por|era|eram|t[áa]|tava|estava|custava|paguei)\\s+(?:s[óo]\\s+|apenas\\s+|uns\\s+)?)(\\d{1,3}(?:\\.\\d{3})+|\\d{2,6})(?!-?\\d)${NOT_A_PRICE_UNIT}${NOT_A_COUNT}`, "giu");

const DIGITS_3 = "(\\d{1,3}(?:\\.\\d{3})+|\\d{3,6})(?!-?\\d)(?![.,]\\d)";
/**
 * "a manta é 180 mesmo?", "a luminária é 249, né?": a frase tem de acabar ali ou pedir confirmação. Dois dígitos ficam de
 * fora ("o tênis é 38?"), e o que não é preço também (`NOT_PRICED`). "e" sem acento só com a confirmação ao lado.
 */
const CONFIRM_TAIL = "(?:mesmo|ainda|n[ée]|certo|confirma\\w*|verdade|cada|hoje|agora|[àa]\\s+vista)(?!\\p{L})";
const BARE_COPULA = new RegExp(
  `(?<!\\p{L})((?:é|eh|são|sao|e(?=\\s+[\\d.]+\\s+${CONFIRM_TAIL}))\\s+(?:s[óo]\\s+|mesmo\\s+)?)${DIGITS_3}${NOT_A_PRICE_UNIT}${NOT_A_COUNT}(?=\\s*(?:${CONFIRM_TAIL}|[?,!.;]|$))`,
  "giu",
);
const NOT_PRICED =
  /(?<![a-z])(?:tamanho|numero|numeracao|n|cep|telefone|fone|celular|zap|whats\w*|contato|apto|bloco|rua|avenida|endereco|sala|quarto|andar|idade|voltagem|altura|largura|comprimento|profundidade|medida|peso|codigo|senha|protocolo|pedido|aro|capacidade|potencia|modelo|ano|dia|hora|quantidade|area|metragem|total de)(?![a-z])/;

/** "faz 300?", "fecha em 300?", "te dou 300", "dá pra ser 300?": proposta sem "por" nem moeda. Vira "faz por R$ 300". */
const BARE_OFFER = new RegExp(
  "(?<!\\p{L})((?:faz(?:em)?|fech(?:a|am|amos|o)|aceitam?|topam?|rola|fica|ficaria|deixam?|consegue[m]?|dou|pago|ofere[çc]o|proponho|se\\s+for|(?:d[áa]\\s+(?:pra|para)|pode|poderia)\\s+(?:ser|fazer|fechar|ficar|deixar))" +
    `(?:\\s+(?:ele|ela|isso|tudo|s[óo]|uns|nele|nela)){0,2}\\s+)(?:(?:em|por|a)\\s+)?${DIGITS_3}(?!\\p{L})${NOT_A_PRICE_UNIT}${NOT_A_COUNT}`,
  "giu",
);
/** "300 à vista?", "300 e fecho": o número abre a oração e o que vem depois diz que é dinheiro. */
const BARE_OPENING = new RegExp(`((?:^|[,;.!?\\n](?!\\d))\\s*(?:(?:e|então|entao)\\s+)?)${DIGITS_3}(?=\\s+(?:[àa]\\s+vista|(?:e\\s+)?(?:eu\\s+)?(?:fecho|levo|fechamos|levamos))(?!\\p{L}))`, "giu");

/** "o carro era 2019", "o modelo custa 2019?": quatro dígitos 19xx/20xx sem moeda são ano, não valor. */
const YEAR = /^[^\d$€]*((?:19|20)\d{2})(?![.,]?\d)(?!\s*(?:reais|real|contos?)(?!\p{L}))/iu;
const BARE_YEAR = /^(?:19|20)\d{2}$/;
const isYear = (text: string, value: { start: number; cents: number }) => Number(YEAR.exec(withoutFormatting(text.slice(value.start)))?.[1]) * 100 === value.cents;

const SCALED_NUMBER = "(?<![\\d.,])(\\d+(?:[.,]\\d+)*)\\s*";
const MILLIONS = new RegExp(`${SCALED_NUMBER}(?:milh(?:[ãa]o|[õo]es)|mi)(?![\\p{L}\\d])(?:\\s+e\\s+(?:(\\d{1,3})\\s+mil|(meio))(?!\\p{L}))?`, "giu");
const THOUSANDS = new RegExp(`${SCALED_NUMBER}(?:mil|k)(?![\\p{L}\\d])(?:\\s+e\\s+(\\d{1,3})(?!\\d|[.,]\\d|\\s*mil(?!\\p{L})))?`, "giu");
/** "390 mil", "390k", "1,2 milhão", "1 milhão e 200 mil", "meio milhão" → o número inteiro ("390.000"), que os padrões de valor reconhecem. */
function expandScale(text: string): string {
  const write = (said: string, digits: string, factor: number, more: number) => {
    const base = Number(/[.,]\d{3}$/.test(digits) ? digits.replace(/[.,]/g, "") : digits.replace(",", "."));
    return Number.isFinite(base) ? String(Math.round(base * factor) + more).replace(/\B(?=(\d{3})+(?!\d))/g, ".") : said;
  };
  return text
    .replace(/(?<!\p{L})meio\s+milh[ãa]o(?!\p{L})/giu, "500.000")
    .replace(MILLIONS, (said: string, digits: string, thousands?: string, half?: string) => write(said, digits, 1_000_000, half ? 500_000 : Number(thousands ?? 0) * 1000))
    .replace(THOUSANDS, (said: string, digits: string, rest?: string) => write(said, digits, 1000, Number(rest ?? 0)));
}

/** A fala do cliente com os valores que ele escreveu sem moeda marcados com "R$". */
function withCurrency(customerText: string): string {
  const mark = (said: string, before: string, digits: string) => (BARE_YEAR.test(digits) ? said : `${before}R$ ${digits}`);
  // "por 300 vocês fazem?": o plural do pronome pareceria contagem.
  return expandScale(customerText.replace(/(?<!\p{L})(?:voc[êe]s|vcs|c[êe]s)(?!\p{L})/giu, "você"))
    .replace(BARE_OFFER, (said: string, before: string, digits: string) => (BARE_YEAR.test(digits) ? said : `${before}por R$ ${digits}`))
    .replace(BARE_OPENING, mark)
    .replace(BARE_VALUE, mark)
    .replace(BARE_COPULA, (said: string, before: string, digits: string, offset: number, whole: string) =>
      NOT_PRICED.test(plain(whole.slice(0, offset)).split(/[,;!?\n]|\.\s/).pop() ?? "") ? said : mark(said, before, digits));
}

/** "quanto custa 2 mil panfletos?": o número conta coisas. Só sem moeda e com número inteiro. */
const WHOLE_VALUE = /^[^\d$€]*?(?:\d{1,3}(?:\.\d{3})+|\d+)(?![.,]?\d)(?!\s*(?:reais|real|contos?|euros?|gr[áa]tis|entregas?)(?!\p{L}))/iu;
const COUNTABLE = new RegExp(`${WHOLE_VALUE.source}${NOT_A_COUNT}`, "iu");
const isCount = (text: string, start: number) => WHOLE_VALUE.test(text.slice(start)) && !COUNTABLE.test(text.slice(start));

/** "3x de 100", "em 10 vezes de R$ 90": quantas vezes e onde a expressão começa. */
function installment(text: string, start: number): { times: number; start: number } | null {
  const at = text.slice(start).match(/^\s*(\d{1,2})\s*(?:x|vezes)\s+(?:sem\s+juros\s+)?de\s/i);
  if (at) return { times: Number(at[1]), start };
  const before = text.slice(0, start).match(/(?<!\d)(\d{1,2})\s*(?:x|vezes|parcelas?)\s+(?:(?:iguais|sem\s+juros)\s+)?(?:de\s+)?$/i);
  return before ? { times: Number(before[1]), start: before.index! } : null;
}

/** O que vem antes de um valor que é limite, busca ou dinheiro na mão, e não o preço de algo. */
const LIMIT_BEFORE = new RegExp(
  "(?:^|[^a-z])(?:ate|tenho|gastar|investir|menos de|mais de|abaixo de|acima de|maximo(?: de)?|orcamento(?: e)?(?: de)?|faixa de|troco (?:para|pra|de)|nota de" +
    // "de 100 a 200". "a caneca de 500 é" não é faixa: sem acento o "é" viraria "e", que só fecha faixa depois de "entre".
    "|(?:entre\\s+(?:r\\$\\s*)?[\\d.,]+(?:\\s*reais)?\\s+(?:e|a|ate)|de\\s+(?:r\\$\\s*)?[\\d.,]+(?:\\s*reais)?\\s+(?:a|ate))" +
    "|(?:o que|algo|alguma coisa|qualquer coisa)(?:\\s+(?:de|por|que|custa|sai por))?)(?:\\s+(?:uns|cerca de|por volta de|no maximo))?\\s*$",
);

/**
 * O que vem antes de um valor que o cliente PROPÕE ("fecha por", "aceita", "minha proposta é", "se for"). Só presente,
 * infinitivo e condicional: "fechou por", "me deixaram por" contam o que alguém passou, e continuam sendo valor citado.
 */
const PROPOSAL_BEFORE = new RegExp(
  "(?:^|[^a-z])(?:" +
    "(?:fech(?:a|am|ar|o|aria|ariam)|faz(?:em|er|ia|iam)?|fac(?:o|a|am)|consegu(?:e|em|ir|iria|iriam)|consigo|deix(?:a|am|ar|o|aria)|negoci(?:a|am|ar)|abaix(?:a|am|ar)|baix(?:a|am|ar)|reduz(?:em|ir)?" +
    "|lev(?:o|ar|aria)|compr(?:o|ar|aria)|dej(?:a|as|an|ar)|rola)(?:\\s+[a-z0-9]+){0,4}?\\s+(?:por|em|en|a|pra|para)" +
    "|(?:aceit(?:a|am|ar|aria|ariam)|acept(?:a|as|an|ar)|pag(?:o|ar|aria|amos)|dou|daria|ofere(?:co|cemos|ceria)|proponho)(?:\\s+(?:so|ate|uns|o|por|nel[ea]|ness[ea]|nest[ea]))*" +
    "|(?:minha|nossa|(?:fac\\w+|faz\\w+|mand\\w+)\\s+(?:uma|a))\\s+(?:contra\\s?)?(?:proposta|oferta)(?:\\s+(?:e|eh|seria|fica|de|em))*\\s*:?" +
    "|(?:pode|podia|poderia|tem como|da pra|da para|daria pra|daria para)\\s+(?:ser|ficar|sair|deixar|fazer|fechar)(?:\\s+(?:por|em|a))?" +
    "|(?:fech(?:a|am|amos)|faz(?:em)?|rola|topam?|deixam?)" +
    "|se\\s+(?:for|fosse|fizer|fizerem|fizesse|fechar|sair|ficar|deixar|baixar)(?:\\s+(?:por|em|a|pra|para))?" +
    ")(?:\\s+(?:uns|so|apenas|no maximo|cerca de))?\\s*$",
);
/** "por R$ 390 mil eu levo", "R$ 90 fechamos?", "por 300 você faz?", "2 por 300 fecha?". */
const PROPOSAL_AFTER = new RegExp(
  "^\\s*(?:reais)?\\s*(?:a vista\\s+)?(?:e\\s+)?(?:(?:eu|a gente|nos|ja|voce|vc|ce|da (?:pra|para)|consegue)\\s+)*(?:" +
    "(?:levo|levamos|fecho|fechamos|fico com|compro|compramos|topo)(?![a-z])" +
    "|(?:faz(?:em|er)?|fech(?:a|am|ar)|vende[mr]?|deixam?|aceitam?|conseguem?|topam?|rola)(?=\\s*(?:$|[?!.,;]|(?:pra|para|por|ele|ela|isso|hoje|a vista|no pix)(?![a-z]))))",
);
/** "sai por 300?", "vocês vendem por 300?": pergunta sem dizer de que nem pedir confirmação. "A cafeteira sai por R$ 99?" cita. */
const ASKS_IF_SOLD = /^\s*(?:(?:e|entao|mas|oi|ola|voce|vc|ele|ela|isso)\s+)*(?:sai|sairia|vende[m]?|venderia|fica|ficaria)\s+(?:(?:ele|ela|isso|tudo|pra mim)\s+)?(?:por|em|a)\s*$/;
const QUESTION_ENDS = /^\s*(?:reais)?\s*(?:(?:a vista|no pix|pra mim|hoje|entao)\s*)*\?/;
/** "300 à vista?": o valor abre a oração. */
const OPENS_CLAUSE = /^\s*(?:(?:e|entao|mas|por)\s+)*$/;
const IN_CASH = /^\s*(?:reais)?\s*a vista(?![a-z])/;
/** "vi que fazem por R$ 99", "me falaram que aceitam R$ 99": conta o que leu ou ouviu, não propõe. */
const REPORTED = /(?<![a-z])(?:vi|li|viram|disse|disseram|falou|falaram|passou|passaram|informaram|anunci\w+)(?![a-z])(?:\s+[a-z0-9]+){0,4}?\s+que(?![a-z])/;

/** O valor que começa em `start` é proposta do cliente? Olha só a oração dele. `end`: fim da expressão de parcela, se houver. */
function isProposal(text: string, start: number, parcel: { start: number } | null): boolean {
  const from = parcel?.start ?? start;
  // "faz os dois por 99": o trecho achado já traz o verbo. Na parcela, "3x de" não é o começo do valor.
  const lead = parcel ? "" : (text.slice(start).match(/^\D{0,40}?(?=\d)/)?.[0] ?? "");
  const clause = (plain(text.slice(0, from) + lead).split(/[,;!?\n]|\.\s/).pop() ?? "").replace(/(?:r\$|us\$|€)\s*$/, "");
  if (REPORTED.test(clause)) return false;
  if (PROPOSAL_BEFORE.test(clause)) return true;
  const number = parcel ? text.slice(from).replace(/^\s*\d{1,2}\s*(?:x|vezes|parcelas?)[^\d]*/i, "") : text.slice(start + lead.length);
  const after = plain(number.replace(/^\d[\d.,]*/, ""));
  return PROPOSAL_AFTER.test(after) || (ASKS_IF_SOLD.test(clause) && QUESTION_ENDS.test(after)) || (OPENS_CLAUSE.test(clause) && IN_CASH.test(after));
}

const SMALL_NUMBERS: Record<string, number> = { dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6 };

/**
 * Valores que o cliente disse que algo custa. "2 por R$ 80" também vale como R$ 40 cada. Limite ("até R$ 100") não entra.
 * "3x de R$ 100" é R$ 300: a parcela sozinha não é preço de nada.
 * Proposta ("fecha por R$ 390 mil?") vem com `offer`: não é dita ao modelo como valor que não confere, mas a resposta que
 * a aceita continua barrada (`confirmedWrongValue`).
 */
export function quotedValues(customerText: string): QuotedValue[] {
  const text = withCurrency(customerText);
  const counts = [...plain(text).matchAll(/(?<![\d.,a-z])(\d{1,2}|dois|duas|tres|quatro|cinco|seis)(?![\d.,a-z])/g)]
    .map((m) => SMALL_NUMBERS[m[1]] ?? Number(m[1]))
    .filter((n) => n >= 2 && n <= 20);
  return companyValues(text)
    .filter((value) => !isYear(text, value))
    .filter((value) => !LIMIT_BEFORE.test(plain(text.slice(0, value.start))))
    .flatMap((value) => {
      const parcel = installment(text, value.start);
      if (!parcel && isCount(text, value.start)) return [];
      const cents = value.cents * (parcel?.times ?? 1);
      return [
        {
          cents,
          // A parcela é arredondada: "3x de 33,33" é o preço de R$ 100.
          accepts: parcel
            ? Array.from({ length: parcel.times * 2 - 1 }, (_, i) => cents + i - parcel.times + 1)
            : [cents, ...counts.map((n) => cents / n).filter(Number.isInteger)],
          charge: separateCharges(value.subject).length > 0,
          ...(isProposal(text, value.start, parcel) ? { offer: true as const } : {}),
          subject: value.subject,
        },
      ];
    });
}

/** O trecho recusado é um número que o cliente escreveu (preço, limite ou faixa)? */
export function saidByCustomer(evidence: string, customerText: string): boolean {
  const said = new Set([...`${customerText} ${expandScale(customerText)}`.matchAll(/\d[\d.,]*/g)].map((m) => parsePriceCents(m[0].replace(/[.,]$/, ""))));
  return findMoney(evidence).some((m) => m.cents !== null && said.has(m.cents));
}

// ── Resposta que confirma ──────────────────────────────────────────────────

/** Começo de frase, com ou sem cumprimento: "Oi, Ana! Sim", "Então, sim". */
const SENTENCE_START = "(?:^|[.!?\\n])[\\s\"'•–—-]*(?:(?:oi|ola|opa|bom dia|boa tarde|boa noite|entao|ah)[^.!?\\n]{0,30}?[,:]\\s*)?";
const CLOSED = "(?=\\s*(?:[,:;!.–—-]|$))";
const YES = new RegExp(`${SENTENCE_START}(?:sim|yes|si${CLOSED}|isso(?: mesmo| ai|${CLOSED})|exat(?:o|amente)|corret[oa]${CLOSED}|confirmad[oa]|pode confirmar)(?![a-z])([^.!?\\n]*)`, "g");
const SOFT_YES = new RegExp(`${SENTENCE_START}(?:claro|com certeza|positivo|perfeito)(?![a-z])([^.!?\\n]*)`, "g");
/** "Sim, temos", "Sim, entregamos": responde outra coisa. */
const ANSWERS_OTHER =
  /^[\s,!–—-]*(?:(?:nos|a gente|ainda|tambem|ela|ele)\s+)*(?:temos|tem|tenho|ha|vend\w+|trabalh\w+|entreg\w+|envi\w+|aceit\w+|parcel\w+|faz\w*|esta\w* disponive\w+|pode\w*|da|consig\w+|receb\w+|atend\w+|abr\w+)(?![a-z])/;
/**
 * Com o cliente pedindo confirmação, "Sim, temos: …" confirma o valor. Só entrega, envio, pagamento, horário e estoque
 * mostram que o "Sim" é de outra pergunta: pelo verbo, ou pelo assunto na mesma oração, antes do item e do valor.
 */
const ANSWERS_OTHER_VERB = /^[\s,!–—-]*(?:(?:nos|a gente|ainda|tambem|ela|ele)\s+)*(?:entreg\w+|envi\w+|aceit\w+|parcel\w+|receb\w+|atend\w+|abr(?:e|imos|em)|esta\w* disponive\w+)(?![a-z])/;
const OTHER_TOPIC = /(?<![a-z])(?:entreg|envi|frete|retirad|pagament|pagar|pix|cartao|boleto|dinheiro|parcel|horari|estoque|pronta entrega|disponive)/;
const SAME_VALUE = /(?<![a-z])(?:ess[ea]|est[ea]|ness[ea]|nest[ea]|mesm[oa]) (?:valor|preco)(?![a-z])/;
const answersOtherQuestion = (rest: string) => {
  if (SAME_VALUE.test(rest) || !ANSWERS_OTHER.test(rest)) return false;
  return ANSWERS_OTHER_VERB.test(rest) || OTHER_TOPIC.test(rest.split(/:|r\$|\d/)[0]);
};
const OTHER_SUBJECT = /(?<![a-z])(?:horari|agend|marcad|consulta|sess|reserv|entreg|endereco|pagament|pix|cartao|disponi)/;
/** Confirma em qualquer lugar da frase. "Já confirmo com a equipe" é promessa, não confirmação. */
const CONFIRMS = new RegExp(
  "(?<![a-z])(?:" +
    "(?<!(?:ja|nao|te) )confirmo(?!\\s+(?:com|isso com|esse valor com|depois|e te|e ja))" +
    "|e (?:esse|essa|este|esta|isso) mesm[oa]" +
    "|(?:valor|preco|segue|continua|permanece|mantem)(?![a-z])[^.!?\\n]{0,25}(?<![a-z])(?:o mesmo|a mesma|igual)" +
    "|(?:valor|preco)(?![a-z])[^.!?\\n]{0,20}(?:esta|ta) (?:certo|correto)" +
    "|ainda (?:e esse|e este|custa|sai por|esta por)" +
    ")(?![a-z])[^.!?\\n]*",
  "g",
);
/** A resposta já diz que o valor é outro. */
const DENIES =
  /(?<![a-z])(?:nao (?:confere|bate|procede|corresponde|confirmo|consigo confirmar|e (?:mais )?(?:o mesmo|a mesma|esse|essa|este|esta|isso|bem isso))|na verdade|(?:valor|preco)(?![a-z])[^.!?\n]{0,30}(?:mudou|outro|diferente|desatualizado|reajustado)|outro (?:valor|preco)|desatualizad[oa]|reajust\w+)(?![a-z])/;
/** O cliente pede confirmação do valor, e não só o cita. */
const ASKS_TO_CONFIRM =
  /(?<![a-z])(?:confirm\w*|certo|ne|ainda|mesmo|verdade|procede|corret[oa]|e isso|era|eram|segue|continua|vi|li|nao (?:e|esta|custa|sai)|me (?:disseram|falaram|passaram))(?![a-z])/;

function affirms(reply: string, customer: string, hasValue: boolean): boolean {
  const text = plain(reply);
  if (DENIES.test(text)) return false;
  const asked = ASKS_TO_CONFIRM.test(plain(customer));
  const about = (rest: string) => (hasValue ? !(asked ? answersOtherQuestion(rest) : ANSWERS_OTHER.test(rest)) : !ANSWERS_OTHER.test(rest) && !OTHER_SUBJECT.test(rest));
  const said = [...text.matchAll(YES), ...(asked ? text.matchAll(SOFT_YES) : [])];
  return said.some((m) => about(m[1])) || [...text.matchAll(CONFIRMS)].some((m) => hasValue || !OTHER_SUBJECT.test(m[0]));
}

// ── Resposta que aceita uma proposta ───────────────────────────────────────
// Texto já dobrado (sem acento) e sem apóstrofo. Uma oração só aceita se nada nela antes nega, condiciona ou passa adiante.

const TEAM = "(?:equipe|time|responsave[a-z]*|gerente|gerencia|atendente|vendedor[a-z]*|equipo|team|manager)";
const OFFER = "(?:(?:contra\\s?)?proposta|(?:contra)?propuesta|(?:contra)?oferta|offer|proposal)";
const FORWARDS = new RegExp(
  "(?<![a-z])(?:lev|pass|encaminh|repass|consult|confirm|verific|avali|analis|pergunt|chec|decid|aprov|negoci|convers|envi|mand|revis|check|forward|ask|transmit|(?:falo|falar|ver|pasar|paso|pasare)(?![a-z]))[a-z]*" +
    `[^.!?\\n]{0,60}(?<![a-z])(?:${TEAM}|${OFFER})(?![a-z])` +
    `|(?<![a-z])${TEAM}[^.!?\\n]{0,60}(?:avali|analis|decid|decide|aprov|verific|respond|retorn|confirm|revis|review|eval)`,
);
/** "Vou passar o pedido para a equipe finalizar" é fechar; "para a equipe avaliar" é encaminhar. */
const CLOSES = /(?<![a-z])(?:pedidos?(?! de (?:desconto|valor))|finaliz\w*|fechar|fechamento|concluir|separar|preparar|order|finish)(?![a-z])/;
const EVALUATES = new RegExp(`avali|analis|decid|aprov|verific|pergunt|consult|desconto|eval|revis|review|${OFFER}`);
const forwards = (sentence: string) => FORWARDS.test(sentence) && (!CLOSES.test(sentence) || EVALUATES.test(sentence));

const ENDS = "(?=\\s*(?:$|[:(–—-]|(?:pois|porque)\\s))";
const CHEER = "(?:\\s+(?:sim|claro|com certeza|com prazer|certeza|ja|entao|agora|hoje|tambem|pra|para|por|a|voce|vc|te|ti|ele|ela|ai|direto|si|yes))*";
/** "por esse valor", "nesse preço". Seguido de dois-pontos apresenta o preço do cadastro: "sai por este valor: {{p1.item}}". */
const THAT_VALUE = "(?:ess[ea]|est[ea]|ese|esa|that|this)\\s+(?:valor|preco|precio|quantia|price|amount)(?![a-z])(?!\\s*:)";
const AT_VALUE = `(?:(?:(?:por|em|com|a|en|at|for)\\s+${THAT_VALUE})|ness[ea]\\s+(?:valor|preco|condicao)(?![a-z])(?!\\s*:)|nest[ea]\\s+(?:valor|preco)(?![a-z])(?!\\s*:)|(?:por|for)\\s+(?:isso|eso|that)(?![a-z]))`;
/** Até cinco palavras no meio ("faço o sofá por esse valor"), sem passar por quem encaminha. */
const BETWEEN = `(?:\\s+(?!(?:${TEAM}|lev|pass|encaminh|consult|verific|avali|pergunt|confirm|analis|repass|anot|ver(?![a-z])))[a-z0-9]+){0,5}?`;
const YOUR_OFFER = `(?:(?:a|o|la|the)\\s+)?(?:(?:sua|tua|su|tu|your|ess[ea]|est[ea])\\s+)?${OFFER}(?![a-z])`;
const OBJECT = `(?:${CHEER}${ENDS}|${BETWEEN}\\s+(?:${AT_VALUE}|${THAT_VALUE}|${YOUR_OFFER}))`;
const word = (list: string, after: string) => `(?<![a-z])(?:${list})${after}`;

const ACCEPTS = new RegExp(
  [
    word("aceito|aceitamos|aceitei|aceitaremos|acepto|aceptamos|accept|accepted|fecho|fechamos|fechei|cerramos|cierro|(?<!(?:no|do|ao|o) )topo|topamos", OBJECT),
    word("faco|fazemos|farei|faremos|hago|hacemos|vendo|vendemos", `(?:${CHEER}${ENDS}|${BETWEEN}\\s+(?:${AT_VALUE}|${THAT_VALUE}|negocio(?![a-z])))`),
    word("fica|ficou|sai|saiu|deixo|deixamos|libero|liberamos|mantenho|mantemos|garanto|garantimos|cubro|cobrimos|autorizo|autorizamos|separo|separamos|reservo|leva|dejo|dejamos", `${BETWEEN}\\s+${AT_VALUE}`),
    // "Consigo sim", "dá pra fazer", "podemos fechar nesse valor". "Posso passar para a equipe" não.
    word("consigo|conseguimos|da|tem como|temos como|puedo", `(?:\\s+(?:sim|si|claro|tranquilo))*${ENDS}`),
    word(
      "consigo|conseguimos|posso|podemos|pode|poderia|da|daria|vamos|vou|tem como|temos como|puedo|puede|can|will",
      `(?:\\s+(?:sim|si|te|lhe|ate|pra|para|ja|claro|tranquilo))*\\s+(?:${AT_VALUE}|(?:fazer|fechar|aceitar|deixar|vender|liberar|manter|cobrir|chegar|sair|ficar|ser|hacer(?:lo)?|aceptar|dejar(?:lo)?|do|sell)(?:${OBJECT}|\\s+(?:that|it)(?![a-z])))`,
    ),
    word("consigo|conseguimos|posso|podemos|da pra|da para", "(?:\\s+sim)?\\s+fazer isso(?![a-z])"),
    word("consigo|conseguimos|dou|damos|faco|fazemos|libero|liberamos|aplico|aplicamos", "(?:\\s+(?:sim|te))*\\s+(?:ess[ea]|est[ea])\\s+desconto(?![a-z])"),
    word(`(?:${OFFER}|valor|preco|negocio|acordo)(?:\\s+(?:esta|ta|foi|e|is|was|ja|fue))*\\s+(?:aceit[oa]|aceptad[oa]|accepted|aprovad[oa]|approved|fechad[oa])`, "(?![a-z])"),
    word("(?:valor|preco)\\s+(?:esta|ta|fica)\\s+(?:muito\\s+)?(?:bom|ok|otimo|perfeito|certo|combinado|justo)", "(?![a-z])"),
    "^\\s*(?:(?:ok|certo|sim|perfeito|beleza|entao|ta|esta|otimo|negocio|claro|show|pronto)\\s+)*(?:fechad[oa]|fechou|aprovad[oa]|topado|aceit[oa]|trato hecho|es un trato|cerrado|trato|(?:it s a |you ve got a |you got a )?deal|agreed|sold|sounds good|(?:that|it) works)" +
      `(?:${CHEER}${ENDS}|\\s+${AT_VALUE}|\\s+(?:em|por|nos)\\s+(?:r\\$\\s*)?\\d)`,
    word("(?<!(?:ja|nao|te|eu ja) )confirmo", "(?!\\s+(?:com|isso com|esse valor com|depois|e te|e ja)(?![a-z]))"),
  ].join("|"),
  "g",
);
/** "Pode sim!" sozinho: aceita a proposta, ou responde "posso buscar hoje?" quando outra frase a deixa com a equipe. */
const ALLOWS = new RegExp(word("posso|podemos|pode", `(?:\\s+(?:sim|si|claro|tranquilo))*${ENDS}`), "g");
/** Antes do verbo, na mesma oração: nega, condiciona ou diz de quem é a decisão. Também horário ("domingo fechamos"). */
const EXCUSED =
  /(?<![a-z])(?:nao|nem|nunca|jamais|cannot|not|can t|won t|don t|(?:se|caso|if|whether|si)(?! (?:voce|vc|quiser|preferir|you))|quem|quien|quando|assim que|depois que|antes de|o que|so a|domingos?|sabados?|feriados?|loja)(?![a-z])|(?<![a-z])no\s+(?:lo\s+|te\s+)*$/;
/** "Se a equipe aprovar, fechamos por esse valor": a condição vale para o resto da frase. */
const CONDITION = new RegExp(`(?<![a-z])(?:se|caso|assim que|quando|if|once|si)\\s[^,;]*(?:${TEAM}|aprov|autoriz|aceitar)`);
const CLAUSES = /[,;](?!\d)|\s(?:mas|porem|e|pero|y|but|and)\s/;

function acceptsIn(sentence: string, offerForwarded: boolean): boolean {
  let conditioned = false;
  const patterns = offerForwarded ? [ACCEPTS] : [ACCEPTS, ALLOWS];
  for (const clause of sentence.split(CLAUSES)) {
    if (!conditioned && patterns.flatMap((p) => [...clause.matchAll(p)]).some((m) => !EXCUSED.test(clause.slice(0, m.index)))) return true;
    conditioned ||= CONDITION.test(clause);
  }
  // "Por esse valor, sim!"
  return new RegExp(`(?:^|\\s)${AT_VALUE}`).test(sentence) && /[,\s]sim\s*$/.test(sentence) && !EXCUSED.test(sentence);
}

const OPENING = "^\\s*(?:(?:oi|ola|opa|bom dia|boa tarde|boa noite|entao|ah)[^,:]{0,30}[,:]\\s*)?";
const HARD_YES = new RegExp(`${OPENING}(?:sim|yes|yep|yeah|si${CLOSED}|isso(?: mesmo| ai|${CLOSED})|exat(?:o|amente)|corret[oa]${CLOSED}|confirmad[oa]|pode confirmar)(?![a-z])(.*)$`);
/** Também servem de cortesia: "Claro! Vou levar sua proposta para a equipe". Só aceitam se ninguém ficou de avaliar. */
const POLITE_YES = new RegExp(
  `${OPENING}(?:claro(?: que (?:sim|si))?|com certeza|positivo|perfeito|ok|okay|beleza|show|combinado|certo|sem problemas?|tranquilo|sure|of course|absolutely|no problem|por supuesto|vale|de acuerdo)(?![a-z])(.*)$`,
);
const ACKNOWLEDGES = /^[\s,:–—-]*(?:eu\s+)?(?:entend|anot|receb|compreend|understand|i understand|entiendo)/;
/** "Sim, temos em azul", "Sim, entregamos": é a resposta de outra pergunta da mesma mensagem. "Sim, vendemos!" não. */
const isAside = (rest: string) => !SAME_VALUE.test(rest) && !/^[\s,!–—-]*vend\w+\s*$/.test(rest) && (ANSWERS_OTHER.test(rest) || ACKNOWLEDGES.test(rest));

/**
 * O cliente propôs um valor: a resposta o aceita? Quem decide é a equipe, então nem "Sim, faço por esse valor! Vou passar
 * seu pedido para a equipe" passa: encaminhar só desculpa a própria frase, e não o aceite ao lado.
 */
function acceptsOffer(reply: string): boolean {
  const sentences = plain(reply).replace(/['’"“”¡¿]/g, " ").split(/[.!?…]+(?=\s|$)|\n/).map((x) => x.trim()).filter(Boolean);
  const leavesOffer = (x: string) => forwards(x) && new RegExp(OFFER).test(x);
  if (sentences.some((x, i) => acceptsIn(x, sentences.some((other, j) => j !== i && leavesOffer(other))))) return true;
  const deferred = sentences.some(forwards) || sentences.some((x) => /(?<![a-z])(?:nao|not|unfortunately|infelizmente)(?![a-z])/.test(x));
  return sentences.some((sentence, i) => {
    const next = sentences[i + 1] ?? "";
    const hard = sentence.match(HARD_YES);
    if (hard) {
      const rest = hard[1].replace(/^[\s,:–—-]+/, "");
      return rest ? !(forwards(sentence) || isAside(rest)) : !(isAside(next) || (forwards(next) && new RegExp(OFFER).test(next)));
    }
    const polite = sentence.match(POLITE_YES);
    return polite !== null && !deferred && !isAside(polite[1].replace(/^[\s,:–—-]+/, "") || next);
  });
}

// ── Resposta que nega um valor certo ───────────────────────────────────────

const DENIES_VALUE = new RegExp(
  "(?<![a-z])(?:nao (?:confere|bate|procede|corresponde|coincide)|no (?:coincide|corresponde|es (?:correcto|ese|el (?:precio|valor)))" +
    "|nao e (?:mais |bem )?(?:esse|este|o) (?:valor|preco)" +
    "|(?:valor|preco|precio)(?:\\s+(?!nao)[a-z]+){0,5}?\\s+(?:nao (?:e|esta|seria)(?:\\s+(?:mais|bem|exatamente))?(?:\\s+(?:esse|este|o (?:correto|certo|atual|mesmo|nosso)|correto|certo|atual|valido))?(?=\\s*(?:$|[,:;]))|mudou|(?:esta|ta) (?:errado|incorreto|desatualizado))" +
    "|(?:does not|doesn t|did not|didn t) match|(?:is not|isn t|not) (?:right|correct|the (?:right|correct|current)))(?![a-z])",
);
/**
 * "O preço é outro" nega o que o cliente disse. "O preço da maior é outro" e "se a cor for outra, o valor é diferente" falam de
 * outra coisa: com complemento, só nega se ele for o item da conversa ("o preço da caneca é outro", "o preço dela é outro").
 */
const VALUE_DIFFERS = /(?<![a-z])(?:valor|preco|precio)((?:\s+(?!nao(?![a-z]))[a-z0-9]+){0,6}?)\s+(?:e|esta) (?:outro|diferente)(?=\s*(?:$|[,:;]))/;
const DEPENDS = /(?<![a-z])(?:se|si|caso|quando|dependendo|conforme|if|when)(?![a-z])/;
function saysValueDiffers(sentence: string, about: ReadonlySet<string>): boolean {
  const found = sentence.match(VALUE_DIFFERS);
  if (!found || DEPENDS.test(sentence.slice(0, found.index))) return false;
  const complement = found[1].match(/\s(?:d[aeo]s?|del|para|pra|em|na|no)\s+(.+)$/)?.[1];
  return complement === undefined || [...nameWords(complement)].some((word) => about.has(word) || /^(?:item|peca|produto|modelo|unidade)$/.test(word));
}
/** A frase nega outra coisa: o frete, o CEP, a quantidade. */
const OTHER_DENIED = /(?<![a-z])(?:cep|endereco|bairro|quantidade|estoque|pedido|desconto|condominio|iptu|parcela\w*)(?![a-z])/;

const nameWords = (text: string) => new Set(foldForSearch(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 3).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)));

/** Os candidatos de que a fala mais diz o nome; sem nenhuma palavra em comum, todos (`named: false`). */
function saidBest<T>(subject: string, list: readonly T[], label: (x: T) => string): { found: T[]; named: boolean } {
  const said = nameWords(subject);
  const scores = list.map((x) => [...nameWords(label(x))].filter((w) => said.has(w)).length);
  const best = Math.max(0, ...scores);
  return { found: best > 0 ? list.filter((_, i) => scores[i] === best) : [...list], named: best > 0 };
}

/**
 * "A manta é 180 mesmo?" → "esse valor não confere", com a manta a R$ 180: devolve o valor negado, ou `null`. Só quando
 * TODOS os valores citados são o do que a resposta mostra (ou, sem valor nela, o do registro de que a fala fala).
 */
function deniedRightValue(session: CatalogSession, quotes: ComparableQuote[], rendered: Extract<CatalogRender, { ok: true }>): number | null {
  if (quotes.length === 0) return null;
  const sentences = plain(rendered.text).replace(/['’]/g, " ").split(/[.!?…]+(?=\s|$)|\n/);
  const about = nameWords([...quotes.map((quote) => quote.subject), ...session.products.map((p) => p.name)].join(" "));
  if (!sentences.some((x) => (DENIES_VALUE.test(x) || saysValueDiffers(x, about)) && !OTHER_DENIED.test(x) && separateCharges(x).length === 0)) return null;
  const shown = rendered.used.filter((u) => u.priceMode !== "on_quote");
  if (shown.length === 0 && rendered.used.length > 0) return null;
  const productOf = (code: string) => session.products.find((p) => p.code === code);
  const isRight = (quote: ComparableQuote): boolean => {
    if (shown.length === 0) {
      if (session.products.length === 1 && quotedField(session, quote) === "named") return true;
      const { found, named } = saidBest(quote.subject, session.products, (p) => p.name);
      return found.length > 0 && (named ? found.some((p) => isPriceOf(quote, p)) : found.every((p) => isPriceOf(quote, p)));
    }
    const holds = (u: CatalogUsage) => {
      const product = productOf(u.code);
      if (!product || u.variant === undefined) return product !== undefined && isPriceOf(quote, product);
      return quote.accepts.includes(u.priceCents) && saidVariants(quote.subject, product).some((v) => v.name === u.variant);
    };
    const { found, named } = saidBest(quote.subject, shown, (u) => `${u.name} ${u.variant ?? ""}`);
    return named ? found.some(holds) : found.every(holds);
  };
  return quotes.every(isRight) ? quotes[0].cents : null;
}

/**
 * A resposta erra sobre um valor do cliente? Três casos: nega um valor certo (`deniedRightValue`), aceita uma proposta
 * (`acceptsOffer`), ou confirma ("Sim", "confirmo", "segue o mesmo") um valor citado pelo cliente que não é nenhum dos que ela
 * informa? Devolve esse valor em centavos, ou `null`. `template` é o texto do modelo, antes dos marcadores: dali saem os
 * valores da empresa (frete). O preço anterior ("de R$ 35") só conta quando o cliente também citou o atual.
 * Resposta sem valor nenhum é comparada com tudo o que o turno conhece, e só se há registro com preço no turno.
 * Não acionam: frete, taxa ou sinal citado; item sob consulta; e, com "a partir de", valor do mínimo para cima.
 */
export function confirmedWrongValue(
  session: CatalogSession,
  customerText: string,
  template: string,
  rendered: Extract<CatalogRender, { ok: true }>,
  companyTexts: (string | null | undefined)[],
): number | null {
  const { products } = session;
  const said = quotedValues(customerText).filter((quote) => !quote.charge);
  const comparable = comparableQuotes(said, products);
  const denied = deniedRightValue(session, comparable.filter((quote) => !quote.offer), rendered);
  if (denied !== null) return denied;
  // Proposta por item sob consulta também não se aceita, mesmo sem preço com que comparar.
  const offers = said.filter((quote) => quote.offer && !comparable.some((other) => other.cents === quote.cents && other.offer));
  const quoted: ComparableQuote[] = [...comparable, ...offers];
  if (quoted.length === 0) return null;
  const written = (text: string | null | undefined) => (text ? findMoney(text).flatMap((m) => (m.cents === null ? [] : [m.cents])) : []);
  const priced = rendered.used.filter((u) => u.priceMode !== "on_quote");
  const informed = [...priced.map((u) => u.priceCents), ...written(template), ...(rendered.fields ?? []).flatMap(written), ...written(session.order?.text)];
  const hasValue = informed.length > 0;
  // Só item sob consulta na resposta, ou nenhum com preço no turno: o servidor não tem com que comparar.
  const canCompare = hasValue || (rendered.used.length === 0 && products.flatMap(currentPrices).length > 0);
  const current = new Set(
    hasValue ? informed : [...products.flatMap(currentPrices), ...companyTexts.flatMap(written), ...written(session.saved?.summaryText)],
  );
  const matches = (quote: ComparableQuote) =>
    quote.accepts.some((cents) => current.has(cents)) ||
    // "O condomínio é 480, né?" → "Sim": é o valor do campo que ele mesmo nomeou.
    quotedField(session, quote) === "named" ||
    (hasValue ? priced : products).some((item) => mayBeAboveMinimum(quote, item)) ||
    // "a cafeteira é R$ 179,90, né? e tem garrafa?": a resposta pode só trazer a garrafa.
    products.some((product) => quote.cited === foldForSearch(product.name) && isPriceOf(quote, product));
  const before = new Set(quoted.some(matches) ? rendered.used.map((u) => u.compareAtPriceCents) : []);
  const wrong = quoted
    .filter((quote) => !matches(quote) && !before.has(quote.cents))
    .find((quote) => (quote.offer ? acceptsOffer(rendered.text) : canCompare && affirms(rendered.text, customerText, hasValue)));
  return wrong?.cents ?? null;
}

export const CONFIRMED_WRONG_VALUE = "confirmou_valor_errado";

const CONFIRMED_WRONG_VALUE_HINT =
  'Resposta recusada: o valor que o cliente citou não é o que vale, e a resposta o confirma. Refaça sem "sim", "confirmo", "isso mesmo" nem "segue o mesmo": diga que esse valor não confere (sem escrevê-lo) e apresente o de agora com {{pN.item}}. Exceção: com valor_citado_confere "sim" o valor está certo; então diga que confere.';

const DENIED_RIGHT_VALUE_HINT =
  'Resposta recusada: o valor que o cliente citou é o do cadastro, e a resposta diz que não confere. Refaça dizendo que esse valor confere (sem escrevê-lo) e apresente o registro com {{pN.item}}, ou com {{pN.vN.item}} se ele falou de uma variação.';

const ALSO_OFFERED_HINT = " O cliente também propôs um valor: não aceite nem recuse; diga que quem avalia é a equipe.";

const ACCEPTED_OFFER_HINT =
  'Resposta recusada: o cliente propôs um valor e a resposta parece aceitá-lo. Refaça sem "sim", "confirmo" nem "fechado": você não aceita nem recusa proposta; diga que quem avalia é a equipe, sem escrever o número e sem dizer que o valor não confere.';

/** O que dizer ao modelo quando `confirmedWrongValue` recusa. `turn` diz se o erro foi negar um valor certo; sem ele, a dica cobre os dois casos. */
export const wrongValueHint = (customerText: string, turn?: { session: CatalogSession; rendered: Extract<CatalogRender, { ok: true }> }): string => {
  const quoted = quotedValues(customerText).filter((quote) => !quote.charge);
  const offers = quoted.filter((quote) => quote.offer);
  if (quoted.length > 0 && offers.length === quoted.length) return ACCEPTED_OFFER_HINT;
  const cited = turn ? comparableQuotes(quoted.filter((quote) => !quote.offer), turn.session.products) : [];
  const hint = turn && deniedRightValue(turn.session, cited, turn.rendered) !== null ? DENIED_RIGHT_VALUE_HINT : CONFIRMED_WRONG_VALUE_HINT;
  return offers.length > 0 ? hint + ALSO_OFFERED_HINT : hint;
};

export const SAID_BY_CUSTOMER_HINT = ' O cliente citou esse número: não o repita, nem para dizer que não achou ou que não confere; escreva "esse valor" ou "essa faixa".';
