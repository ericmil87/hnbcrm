// Fechamento do pedido, dos dois lados da conversa. Puro, por padrões, em português, espanhol e inglês:
//  - `claimsOrderHandedOff`: a RESPOSTA afirma que o pedido foi fechado ou que a equipe foi avisada?
//  - `customerClosedOrder`: o CLIENTE pediu para fechar? Só com isto o servidor abre repasse por conta própria.
// Quem junta os dois é `attendantCatalog.ts`. Na dúvida, nenhum dos dois aciona.
import { withoutFormatting } from "./catalogAi";
import { askedToPass } from "./catalogSafeReply";
import { foldForSearch } from "./searchFold";

/** Sem formatação, sem acento e em minúsculas. "à" vira "ao" antes, para não se confundir com o artigo. */
const plainText = (text: string) =>
  foldForSearch(withoutFormatting(text).replace(/à(s?)(?=\s)/gi, "ao$1").replace(/[’‘]/g, "'"));
/** Lista escrita em linhas ("Domingo:" e, embaixo, "Fechado"): o rótulo e o valor são a mesma frase. */
const sentencesOf = (plain: string) =>
  plain.replace(/:[^\S\n]*\n+/g, ": ").split(/(?<=[.!?…])\s+|\n+|(?=[¿¡])/).map((s) => s.replace(/^[^a-z0-9{]+/, "").trim()).filter(Boolean);
const anyOf = (patterns: string[]) => patterns.map((p) => `(?:${p})`).join("|");

// ── O que a resposta afirma ──

const TEAM = "(?:(?:a|o|as|os|uma?|nossa|nosso|pessoa|alguem|da|do)\\s+)*(?:equipe|time|atendentes?|vendedor(?:a|es)?)\\b";
const TO_TEAM = `(?:para|pra|pro|ao)\\s+(?:${TEAM}|elas?\\b|eles\\b)`;
const TEAM_ES = "(?:al|a\\s+nuestro|para\\s+el)\\s+equipo\\b";
const TEAM_EN = "to\\s+(?:the|our)\\s+(?:[a-z]+\\s+)?team\\b";
/** Até o fim da oração: "passei seu pedido, com entrega, para a equipe". */
const GAP = "[^.!?\\n]{0,60}?";

const TEAM_TOLD = new RegExp(
  `\\b(?:${anyOf([
    `(?:passei|repassei|encaminhei|enviei|mandei|transferi)\\s${GAP}${TO_TEAM}`,
    `pedi\\s+(?:para|pra|ao)\\s+${TEAM}`,
    `(?:avisei|chamei|acionei|notifiquei)\\s+(?:${TEAM}|elas?\\b|eles\\b)`,
    `(?:estou|to)\\s+(?:ja\\s+)?(?:passando|repassando|encaminhando|enviando|transferindo)\\s${GAP}${TO_TEAM}`,
    `(?:estou|to)\\s+(?:ja\\s+)?(?:avisando|chamando|acionando)\\s+${TEAM}`,
    `(?:foi|esta)\\s+(?:sendo\\s+)?(?:passad|repassad|encaminhad|enviad)[oa]\\s${GAP}${TO_TEAM}`,
    `(?:pedido\\s+(?:ja\\s+)?(?:esta|ficou)|ja\\s+esta)\\s+com\\s+${TEAM}`,
    "equipe\\s+(?:ja\\s+)?(?:foi|esta)\\s+(?:avisada|ciente)\\b",
    "equipe\\s+ja\\s+(?:recebeu|tem|esta\\s+com)\\s+(?:o\\s+)?(?:seu\\s+)?pedido\\b",
    // "que pase tu pedido" é pedido ou condição, não passado.
    `(?<!que\\s)(?:pase|envie|mande|derive|pasado|enviado|derivado|pasando|enviando)\\s${GAP}${TEAM_ES}`,
    `(?<!que\\s)avise\\s+${TEAM_ES}`,
    "pedido\\s+(?:ya\\s+)?(?:esta|quedo)\\s+con\\s+(?:el|nuestro)\\s+equipo\\b",
    "equipo\\s+(?:ya\\s+)?(?:fue|esta)\\s+avisado\\b",
    "equipo\\s+ya\\s+(?:recibio|tiene)\\s+(?:tu|su|el)\\s+pedido\\b",
    `(?:passed|sent|forwarded|handed|submitted|passing|sending|forwarding)\\s${GAP}${TEAM_EN}`,
    "(?:notified|informed|alerted)\\s+(?:the|our)\\s+team\\b",
    "team\\s+(?:has\\s+been|have\\s+been|was|is)\\s+(?:already\\s+)?(?:notified|informed)\\b",
    "team\\s+(?:already\\s+)?has\\s+your\\s+order\\b",
  ])})`,
  "g",
);

/** Promessa de agora: "vou passar seu pedido para a equipe". Só com o pedido citado e sem nada a perguntar. */
const PROMISED = new RegExp(
  `\\b(?:${anyOf([
    `(?:vou|irei)\\s+(?:ja\\s+)?(?:passar|repassar|encaminhar|enviar|mandar|transferir)\\s${GAP}\\b(?:pedido|compra)\\b${GAP}\\s${TO_TEAM}`,
    `(?:voy|vamos)\\s+a\\s+(?:pasar|enviar|mandar|derivar)(?:le)?\\s${GAP}\\bpedido\\b${GAP}\\s${TEAM_ES}`,
    `(?:i'll|i\\s+will|i'm\\s+going\\s+to|let\\s+me)\\s+(?:now\\s+)?(?:pass|send|forward|submit)\\s${GAP}\\border\\b${GAP}\\s${TEAM_EN}`,
  ])})`,
  "g",
);
const WAITS_FOR_CUSTOMER = /\bme\s+(?:confirm|diz|diga|pass|inform|mand|envi)|\b(?:preciso|basta|falta|need|necesito|dime|confirmame|tell\s+me)\b/;

const SUBJECT = "(?:^|[^a-z0-9\\s]\\s*|\\b(?:o|a|seu|sua|teu|el|la|tu|su|the|your)\\s+)";
/** Com o verbo: "seu pedido está confirmado", "tu pedido fue cerrado", "your order is confirmed". */
const CLOSED_SAID = new RegExp(
  anyOf([
    `${SUBJECT}(?:pedido|compra)\\s+(?:ja\\s+|ya\\s+)?(?:esta|ta|foi|ficou|fue|quedo|ha\\s+sido)\\s+(?:ja\\s+|ya\\s+)?(?:fechad|confirmad|finalizad|concluid|registrad|realizad|efetuad|cerrad|completad)[oa]\\b`,
    `${SUBJECT}order\\s+(?:is|was|has\\s+been)\\s+(?:now\\s+|already\\s+)?(?:confirmed|placed|closed|completed?|finali[sz]ed|registered)\\b`,
    "\\b(?:fechei|confirmei|finalizei|conclui)\\s+(?:o\\s+|a\\s+)?(?:seu\\s+|sua\\s+)?(?:pedido|compra)\\b",
    // Sem "ya"/"he", "confirme tu pedido" é um pedido ao cliente.
    "\\b(?:ya|he)\\s+(?:cerre|confirme|finalice|cerrado|confirmado|finalizado)\\s+(?:el|tu|su)\\s+pedido\\b",
    "\\bi(?:'ve|\\s+have)?\\s+(?:just\\s+)?(?:confirmed|placed|closed|finali[sz]ed|completed)\\s+(?:the|your)\\s+order\\b",
  ]),
  "g",
);
/** Sem o verbo, só como anúncio: "Pedido fechado!". "O pedido fechado até as 14h sai hoje" fala de um pedido qualquer. */
const CLOSED_TITLE = new RegExp(
  `${SUBJECT}(?:(?:pedido|compra)\\s+(?:ja\\s+)?(?:fechad|confirmad|finalizad|concluid|registrad|realizad|efetuad|feit|cerrad)[oa]|order\\s+(?:confirmed|placed|completed?))` +
    "(?:\\s+(?:com\\s+sucesso|con\\s+exito|successfully)\\b|(?=\\s+(?:com\\s+\\d|(?:para|pra)\\s+(?:hoje|amanha|entrega|retirada)\\b))|(?=\\s*(?:$|[^\\sa-z0-9]))|(?=\\s{2,}))",
  "g",
);
/** "Fechado!", "Perfeito, fechado.": só depois de palavra de acordo. "Domingo fechado" é horário; "Fechado, só o sabonete" é "certo". */
const CLOSED_ALONE =
  /^(?:(?:perfeito|prontinho|pronto|otimo|otima|certo|combinado|beleza|maravilha|show|legal|excelente|isso|ok|oba|feito|tudo|entao|negocio|sim|claro|perfecto|listo)[,!]?\s+){0,2}(?:fechado|trato\s+hecho)\s*(?:[!.:]|$)/;

/** "Perfeito! Está fechado.": a frase de acordo é a anterior. Sozinho, "Está fechado" responde se a loja abre. */
const CLOSED_AFTER_CHEER =
  /^(?:(?:perfeito|prontinho|pronto|otimo|combinado|beleza|maravilha|show|excelente|oba|feito|tudo\s+certo|perfecto|listo)[,!.]*\s+){1,3}(?:ja\s+|ya\s+)?(?:esta|ta|ficou|quedo)\s+(?:tudo\s+|todo\s+)?(?:fechado|cerrado)\s*(?:[!.:]|$)/;

const NEGATED = /(?:\b(?:nao|nem|nunca|not|never|cannot|sem|sin|without)|n't)(?:\s+[a-z']+)?\s*$|\bno\s+(?:(?:te|le|se|lo|he|ha)\s+)?$/;
/** "can be sent to the team": possível ou futuro, não feito. */
const NOT_YET = /\b(?:can|could|will|would|to)\s+(?:be|get|have\s+it)\s*$/;
/** "se o pedido já foi encaminhado": condição, não afirmação. */
const CONDITION =
  /\b(?:se|quando|caso|assim\s+que|depois\s+que|antes\s+de|ate|si|cuando|en\s+cuanto|una\s+vez|despues\s+de|para\s+que|if|when|once|as\s+soon\s+as|after|before|until)\b/;
/** "com o pedido fechado", "falta o pedido confirmado": sem verbo, a preposição já tira a afirmação. */
const NOT_A_TITLE = /\b(?:com|sem|de|do|para|pra|um|cada|todo|depois|apos|antes|ainda|falta|con|sin|un|cada|para|with|for|an|every|no)\s*$|\b(?:ainda|falta|depois|apos|antes|para|pra|sem|quem)\b/;
const CONDITION_AFTER = /\b(?:quando|se|caso|assim\s+que|depois|apos|antes|mediante|cuando|si|despues|when|once|if|after|until|only)\b/;
/** "Fechado, 2 canecas! Mais alguma coisa?": o pedido segue aberto, "fechado" é só "certo". */
const STILL_OPEN =
  /\b(?:mais\s+(?:alguma|algum|algo)|algo\s+(?:mais|mas)|anything\s+else|quer\s+(?:acrescentar|adicionar|incluir|que\s+eu)|posso\s+(?:ja\s+)?(?:passar|encaminhar|fechar|confirmar|chamar)|(?:puedo|can\s+i|shall\s+i)\s+(?:pasar|cerrar|confirmar|pass|close|confirm)|antes\s+de\s+(?:passar|fechar|encaminhar)|esta\s+certo|confirma)\b[^.!\n]*\?/;

const CLAUSE = /[,;:—–(]/;
/** O trecho antes do achado na mesma oração, com a oração condicional que a introduz ("Se já pagou, o pedido foi…"). */
function lead(sentence: string, at: number): string {
  const clauses = sentence.slice(0, at).replace(/\bnao\s+se\s+[a-z]+/g, "").split(CLAUSE);
  const own = clauses.pop() ?? "";
  const before = clauses.pop() ?? "";
  return clauses.length === 0 && /^\s*(?:se|quando|caso|assim\s+que|si|cuando|if|when|once)\b/.test(before) ? `${before} ${own}` : own;
}
const after = (sentence: string, end: number) => sentence.slice(end).split(CLAUSE)[0];

/** A resposta diz que a equipe já foi avisada, ou que o pedido está fechado? Lê o texto do modelo, antes dos marcadores. */
export function claimsOrderHandedOff(text: string): boolean {
  const plain = plainText(text);
  const sentences = sentencesOf(plain);
  let said = "";
  for (const sentence of sentences) {
    // "Já avisei a equipe, tudo bem?" afirma antes da pergunta; "Já foi para a equipe?" e "…, ou ainda não?" só perguntam.
    const [, body, tail] = sentence.match(/^(.*)[,;—–]([^,;—–]*)\?$/) ?? [];
    const stated = !sentence.endsWith("?") ? sentence : body !== undefined && !/^\s*(?:ou|or|o)\b/.test(tail) ? body : "";
    for (const match of stated.matchAll(TEAM_TOLD)) {
      const before = lead(stated, match.index);
      if (NEGATED.test(before) || NOT_YET.test(before) || CONDITION.test(`${before}${match[0]}`)) continue;
      // Pronome só é a equipe se ela já foi citada e se o que foi passado é o pedido: "mandei as opções para ela ver".
      const pronoun = /\b(?:elas?|eles)$/.test(match[0]);
      const team = /\b(?:equipe|time|atendentes?|vendedor(?:a|es)?)\b/;
      if (pronoun && !(team.test(`${said} ${stated.slice(0, match.index)}`) && /\b(?:pedido|compra|solicitacao|avisei|chamei|acionei|notifiquei)\b/.test(match[0]))) continue;
      return true;
    }
    said += ` ${sentence}`;
  }
  if (STILL_OPEN.test(plain)) return false;
  const asks = plain.includes("?") || WAITS_FOR_CUSTOMER.test(plain);
  return sentences.some((sentence, i) => {
    if (sentence.endsWith("?")) return false;
    const holds = (pattern: RegExp, title = false) =>
      [...sentence.matchAll(pattern)].some((match) => {
        const before = lead(sentence, match.index);
        if (NEGATED.test(before) || CONDITION.test(before) || (title && NOT_A_TITLE.test(before))) return false;
        return !CONDITION_AFTER.test(after(sentence, match.index + match[0].length));
      });
    if (CLOSED_AFTER_CHEER.test(`${sentences[i - 1] ?? ""} ${sentence}`.trim()) || CLOSED_AFTER_CHEER.test(sentence)) return true;
    return CLOSED_ALONE.test(sentence) || holds(CLOSED_SAID) || holds(CLOSED_TITLE, true) || (!asks && holds(PROMISED));
  });
}

// ── O que o cliente pediu ──

const ORDER_OBJECT = "(?:(?:o|a|os|as|meu|minha|esse|esses|este|essa|el|la|mi|ese|the|my|this)\\s+)?(?:pedido|compra|order)";
/** O que pode vir depois de "pode fechar" sem mudar o pedido: "por 300", "que horas", "amanhã" mudam. */
const CLOSE_TAIL = `(?:\\s+(?:${ORDER_OBJECT}|tudo|isso|assim|entao|sim|ja|agora|ai|pra\\s+mim|para\\s+mim|por\\s+favor|pfv|pf|please|now|ahora|todo|(?:no|em|na|via|con|with)\\s+(?:o\\s+)?(?:pix|cartao|dinheiro|boleto|debito|credito|tarjeta|efectivo|card|cash)))*$`;
const CLAUSE_START = "(?:^|\\b(?:e|entao|ok|sim|y|and|si|yes|isso|ja)\\s+)";
/** Vale também como pergunta: "pode fechar o pedido?". */
const CUSTOMER_CLOSES = new RegExp(
  `${CLAUSE_START}(?:${anyOf([
    `(?:ja\\s+)?(?:pode|podem|podes|vou|quero|queria|gostaria\\s+de|vamos|bora|puedes|puede|quiero|you\\s+can|i\\s+want\\s+to|i'd\\s+like\\s+to|let's|please)\\s+(?:ja\\s+)?(?:fechar|finalizar|encerrar|concluir|cerrar|close|finali[sz]e|complete)${CLOSE_TAIL}`,
    `(?:pode|podem|vou|quero|puedes|quiero|you\\s+can|i\\s+want\\s+to|i'd\\s+like\\s+to|please)\\s+(?:confirmar|mandar|enviar|separar|passar|confirm|place|send)\\s+${ORDER_OBJECT}(?:\\s+(?:para|pra|ao)\\s+(?:a\\s+)?equipe)?${CLOSE_TAIL}`,
    `(?:pode|podem)\\s+(?:passar|mandar|encaminhar)\\s+(?:para|pra|ao)\\s+(?:a\\s+)?equipe`,
    `(?:fecha|fechar|feche|finaliza|finalizar|confirma|confirmo|confirmar|cierra|cerrar|confirm|i\\s+confirm|place|close|complete)\\s+${ORDER_OBJECT}${CLOSE_TAIL}`,
  ])})`,
);
/** "como pago?", "me manda a chave pix". */
const CUSTOMER_PAYS = new RegExp(
  `${CLAUSE_START}(?:${anyOf([
    "(?:como|onde|donde)\\s+(?:eu\\s+|que\\s+eu\\s+)?(?:pago|faco\\s+(?:o\\s+pagamento|para\\s+pagar|pra\\s+pagar)|posso\\s+pagar|puedo\\s+pagar|hago\\s+el\\s+pago)$",
    "how\\s+(?:do|can)\\s+i\\s+pay$",
    "(?:me\\s+)?(?:manda|envia|passa)\\s+(?:a\\s+chave|o\\s+pix|a\\s+chave\\s+(?:do\\s+)?pix|o\\s+link\\s+de\\s+pagamento)$",
    "qual\\s+(?:e\\s+)?(?:a\\s+chave(?:\\s+(?:do\\s+)?pix)?|o\\s+pix)$",
    `vou\\s+pagar${CLOSE_TAIL}`,
  ])})`,
);
/** Oração inteira, e nunca como pergunta: "é isso?" e "fecha?" perguntam. */
const CUSTOMER_DONE = new RegExp(
  `^(?:(?:e|entao|ok|sim|nao|si|no|yes)\\s+)?(?:${anyOf([
    `(?:fecha|fechar|fechado|fechou|fechamos|finaliza|finalizar|confirmo|confirmado|pedido\\s+(?:fechado|confirmado)|cierra|cierralo|confirm|i\\s+confirm|go\\s+ahead)${CLOSE_TAIL}`,
    "(?:(?:e|eh|era)\\s+)?(?:so|somente|apenas)\\s+isso(?:\\s+(?:mesmo|ai))?",
    "(?:e|eh)\\s+isso(?:\\s+(?:mesmo|ai))?",
    "(?:mais\\s+)?nada\\s+mais",
    "eso\\s+es\\s+todo|es\\s+todo|nada\\s+mas",
    "that's\\s+(?:all|it)|that\\s+is\\s+all|nothing\\s+else",
  ])})(?:\\s+(?:por\\s+favor|obrigad[oa]|please|thanks|gracias))?$`,
);
/** Ordem no fim da oração: "coloca mais 3 e fecha". */
const CUSTOMER_ALSO = new RegExp(`\\b(?:e|y|and)\\s+(?:ja\\s+)?(?:pode\\s+)?(?:fecha|fechar|finaliza|cierra|close)${CLOSE_TAIL}`);
/** Recuo: vence qualquer fechamento da mesma fala. Pedir desconto também: o preço ainda não está acertado. */
const CUSTOMER_HOLDS = new RegExp(
  `\\b(?:${anyOf([
    "espera|pera|calma|aguarda|ainda\\s+nao|todavia\\s+no|not\\s+yet|wait|hold\\s+on",
    "(?:vou|preciso|quero|deixa\\s+eu|deixa|lo\\s+voy\\s+a|voy\\s+a|tengo\\s+que|let\\s+me|i'll|i\\s+need\\s+to)\\s+(?:me\\s+)?(?:pensar|ver|decidir|escolher|pensarlo|think|see|decide)",
    "(?:depois|mais\\s+tarde)\\s+(?:eu\\s+)?(?:fecho|confirmo|te\\s+falo|vejo)",
    "(?:ainda|still|todavia)\\s+(?:vendo|olhando|escolhendo|decidindo|pensando|viendo|mirando|eligiendo|looking|choosing|deciding|browsing|thinking)",
    "(?:ainda\\s+)?(?:estou|to|tou|estoy|i'm|i\\s+am)\\s+(?:ainda\\s+|so\\s+|todavia\\s+|solo\\s+|still\\s+|just\\s+)?(?:vendo|olhando|escolhendo|decidindo|pensando|na\\s+duvida|em\\s+duvida|viendo|mirando|eligiendo|looking|choosing|deciding|browsing|thinking)",
    "(?<!\\bnao\\s+(?:quero\\s+|vou\\s+|precisa\\s+|e\\s+para\\s+|e\\s+pra\\s+)?)cancel(?!amento)[a-z]*",
    "desist[a-z]*|esquece|esqueca|deixa\\s+(?:pra|para)\\s+la|mudei\\s+de\\s+ideia|olvidalo|never\\s*mind|changed\\s+my\\s+mind",
    // "Não quero mais nada" encerra a lista; "não quero mais" desiste dela.
    "nao\\s+(?:vou\\s+)?quer(?:o|er)\\s+mais(?!\\s+(?:nada|nenhum))|ya\\s+no\\s+(?:lo\\s+|la\\s+)?quiero|don't\\s+want\\s+(?:it|them)\\s+anymore",
    "(?:desconto|descuento|discount)\\b[^.!?\\n]*\\?",
  ])})(?![a-z])`,
);
const CUSTOMER_UNSURE = /\b(?:nao|se|quando|antes|depois|sem|if|when|don't|not|cuando|si\s+[a-z]+)\b/;
const TO_PASS = "(?:passar|mandar|enviar|encaminhar|chamar|fechar|seguir|ir)";
const YES = `(?:${anyOf([
  "sim|s{1,4}|isso|isso\\s+mesmo|ok|okay|okey|certo|perfeito|beleza|blz|positivo|com\\s+certeza|confirmo|a?ham|ahan|uhum|uhu|tudo\\s+bem|ta\\s+(?:bom|certo)|bora|vamos|fechado",
  `pode(?:m)?(?:\\s+(?:ser|sim|ja|${TO_PASS}))*`,
  "claro(?:\\s+que\\s+(?:sim|si))?|quero|quero\\s+sim|por\\s+favor|manda|mande|passa|passe|envia|encaminha|chama",
  "si|dale|vale|perfecto|por\\s+supuesto|pasalo|pasaselo|envialo|mandalo|(?:lo\\s+)?(?:puedes|puede)(?:\\s+(?:pasarlo|enviarlo|mandarlo|hacerlo))?",
  "yes|yeah|yep|yup|sure|of\\s+course|absolutely|please(?:\\s+do)?|go\\s+(?:ahead|for\\s+it)|(?:you\\s+can\\s+)?(?:pass|send|do)\\s+it",
])})`;
/** O que acompanha o "sim" sem mudar nada: "sim, pode passar pra equipe agora, obrigada". */
const YES_TAIL = `(?:${anyOf([
  "agora|ja|ai|entao|tambem|tudo|ahora|ya|now|then|obrigad[oa]|obg|valeu|vlw|gracias|thanks|thank\\s+you|pf|pfv|pls|e|y|and",
  "(?:(?:o|meu|el|mi|the|my)\\s+)*(?:pedido|order)",
  "(?:para|pra|pro|ao|al|to)\\s+(?:(?:a|o|el|the)\\s+)?(?:equipe|time|equipo|team|eles|elas?|ellos|them)",
])})`;
const ONLY_YES = new RegExp(`^${YES}(?:[\\s,.!]+(?:${YES}|${YES_TAIL}))*[\\s,.!]*$`);

const ASKS_LEAVE =
  "(?:posso|podemos|vamos|bora|quer(?:es)?(?:\\s+que\\s+(?:eu|a\\s+gente))?|quieres(?:\\s+que)?|puedo|can\\s+i|shall\\s+(?:i|we)|should\\s+i|may\\s+i|want\\s+(?:me\\s+)?to|would\\s+you\\s+like\\s+(?:me\\s+)?to)";
const SOON = "(?:\\s+(?:ja|agora|entao|so|ya|ahora|now|then|just|go\\s+ahead\\s+and))*";
/** O pedido como objeto, sem "pedido de desconto". "Pedido de 2 canecas" é o pedido. */
const THE_ORDER = "(?:(?:o|a|seu|sua|teu|esse|este|el|tu|su|the|your|this)\\s+)*(?:pedido|compra|order)\\b(?!\\s+de\\s+(?!\\d|uma?\\b|dois|duas|tres))";
/** Fechar outra coisa ("fechar o horário") não é fechar o pedido. */
const NO_OTHER_OBJECT = `(?!${SOON}\\s+(?:o|a|os|as|uma?|seu|sua|el|la|un|una|tu|su|the|your)\\s+(?!(?:seu\\s+|sua\\s+)?(?:pedido|compra|order)\\b))`;
/**
 * A pergunta da IA que o "sim" responde. Só a de FECHAR, ou a de passar/enviar O PEDIDO: "quer que eu chame a equipe para ver o
 * desconto?" e "posso confirmar o endereço do pedido?" tratam de outro assunto. As perguntas fixas do servidor: `askedToPass`.
 */
const ASKED_TO_CLOSE = new RegExp(
  anyOf([
    `\\b${ASKS_LEAVE}${SOON}\\s+(?:fechar|feche|finalizar|finalize|concluir|encerrar|cerrar|cierre|close|finali[sz]e|complete)\\b${NO_OTHER_OBJECT}`,
    `^(?:[a-z]+,\\s+|entao\\s+|ja\\s+)*(?:fecho|fechamos|finalizo|finalizamos|cierro|cerramos)\\b${NO_OTHER_OBJECT}`,
    `\\b${ASKS_LEAVE}${SOON}\\s+(?:passar|passe|repassar|repasse|encaminhar|encaminhe|enviar|envie|mandar|mande|pasar|pase|derivar|pass|send|submit|forward|place)${SOON}\\s+${THE_ORDER}`,
    `^(?:[a-z]+,\\s+|entao\\s+|ja\\s+)*(?:passo|encaminho|envio|mando|paso)${SOON}\\s+${THE_ORDER}`,
  ]),
);
/** Pergunta com alternativa, ou sobre outro assunto do pedido: o "sim" não diz que é para fechar. */
const ASKED_OTHER = /\b(?:ou|or|o\s+(?:quieres|prefieres)|desconto|duvida|proposta|garantia|troca|descuento|duda|cambio|discount|question|refund)\b/;

/** O que cada oração do cliente faz com o pedido; `other` é qualquer outro assunto. */
function customerClauses(whole: string): ("close" | "pay" | "other")[] {
  return sentencesOf(whole).flatMap((sentence) => {
    const asks = sentence.endsWith("?");
    return sentence.split(/[,;:—–.!?…]/).flatMap((piece) => {
      const clause = piece.replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
      if (!clause) return [];
      if (!asks && CUSTOMER_DONE.test(clause)) return ["close" as const];
      if (CUSTOMER_UNSURE.test(clause)) return ["other" as const];
      if (CUSTOMER_CLOSES.test(clause) || (!asks && CUSTOMER_ALSO.test(clause))) return ["close" as const];
      return [CUSTOMER_PAYS.test(clause) ? ("pay" as const) : ("other" as const)];
    });
  });
}

type Talk = ReadonlyArray<{ de: string; texto: string }>;
/** Falas do cliente desde a última resposta. */
function customerTurn(history: Talk): { start: number; whole: string } {
  let start = history.length;
  while (start > 0 && history[start - 1].de === "cliente") start--;
  const words = (texto: string) => plainText(/[\p{L}\d]/u.test(texto) ? texto : texto.replace(/(?:👍|👌|✅|🆗|🤝|🙌)/gu, " sim ")).trim();
  return { start, whole: history.slice(start).map((m) => words(m.texto)).filter(Boolean).join("\n") };
}

/** Falas da IA (ou da equipe) logo antes da fala do cliente que começa em `start`. */
function saidBefore(history: Talk, start: number): Talk {
  let before = start;
  while (before > 0 && history[before - 1].de !== "cliente") before--;
  return history.slice(before, start);
}

/** A última mensagem antes da fala do cliente foi a pergunta fixa do servidor ("Posso passar para a equipe agora?")? */
export function serverJustAsked(history: Talk): boolean {
  const said = saidBefore(history, customerTurn(history).start);
  return said.length > 0 && askedToPass(said[said.length - 1].texto);
}

const saysYes = (text: string) => ONLY_YES.test(text.replace(/[^a-z0-9?'\s,.!]+/g, " ").replace(/\s+/g, " ").trim());
/** "Sim, e quero entrega": aceita e acrescenta. Com pergunta, "não" ou "mas" a fala muda o que foi perguntado. */
function startsWithYes(whole: string): boolean {
  if (whole.includes("?") || /\b(?:nao|mas|porem|antes|depois|se|pero|but|not|don't|unless)\b/.test(whole)) return false;
  return saysYes(whole.split(/[,;.!\n]/)[0]);
}

/** O cliente só repetiu que quer fechar, sem outro assunto (pagar é outro assunto: pode precisar da equipe). */
export function onlyClosesOrder(history: Talk): boolean {
  const { whole } = customerTurn(history);
  const clauses = CUSTOMER_HOLDS.test(whole) ? [] : customerClauses(whole);
  return clauses.length > 0 && clauses.every((clause) => clause === "close");
}

/** O cliente recuou nesta fala: cancelar, "vou pensar", "ainda não", pedir desconto. */
export const customerHoldsOrder = (history: Talk): boolean => CUSTOMER_HOLDS.test(customerTurn(history).whole);

/** O cliente pediu para fechar, perguntou como pagar, ou disse "sim" à pergunta de fechar? Uma oração de recuo vence. Lê só as falas do turno e a pergunta logo antes. */
export function customerClosedOrder(history: Talk): boolean {
  const { start, whole } = customerTurn(history);
  if (!whole || CUSTOMER_HOLDS.test(whole)) return false;
  if (customerClauses(whole).some((clause) => clause !== "other")) return true;
  if (serverJustAsked(history)) return saysYes(whole) || startsWithYes(whole);
  if (!saysYes(whole)) return false;
  const lastWords = sentencesOf(saidBefore(history, start).map((m) => plainText(m.texto)).join("\n"));
  return lastWords.some((sentence) => sentence.endsWith("?") && ASKED_TO_CLOSE.test(sentence) && !ASKED_OTHER.test(sentence));
}

export const ORDER_NOT_HANDED_OFF = "pedido_sem_repasse";

export const ORDER_NOT_HANDED_OFF_HINT =
  "Resposta recusada: ela diz que o pedido foi fechado ou que a equipe foi avisada, mas requestHandoff não foi chamado e ninguém sabe do pedido. Se o cliente confirmou o pedido, chame requestHandoff agora, com o pedido no resumo, e responda em seguida. Se ele ainda está escolhendo, refaça a resposta sem dizer isso.";

/** O último `montarPedido` não ficou ok: o pedido guardado não tem tudo o que o cliente pediu. */
export const ORDER_IN_DOUBT_HINT =
  "Resposta recusada: ela dá o pedido por fechado, mas requestHandoff não foi chamado e o que o cliente pediu por último ficou em dúvida e NÃO entrou no pedido. Diga ao cliente o que ficou em dúvida e pergunte. Se ele já mandou fechar, chame requestHandoff com a dúvida no resumo, sem dizer que o pedido está fechado.";
