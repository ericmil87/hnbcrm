/**
 * Agenda v2 (D2) — o que o CLIENTE quer, lido do texto dele (puro, só léxico; nunca decide reserva).
 *
 * Duas serventias: (1) a busca de horários recusa quem pediu para remarcar/cancelar um horário que já tem (o modelo mais fraco
 * ofereceu horários novos em vez de repassar); (2) o texto seguro do guard e o motivo do repasse dizem o que o cliente queria.
 */
import { norm } from "./schedTimeText";

export type CustomerIntent = "remarcar" | "cancelar" | "presenca" | "grupo" | "marcar";

const REMARCAR =
  /\b(?:remarc\w*|reagend\w*|trocar\s+(?:de\s+|o\s+|meu\s+|minha\s+|a\s+)?(?:horario|dia|consulta|sessao|agendamento|hora)|mudar\s+(?:de\s+|o\s+|meu\s+|minha\s+|a\s+)?(?:horario|dia|consulta|sessao|agendamento|hora)|adiar|antecipar|outro\s+(?:dia|horario)\s+(?:pra|para)\s+(?:minha|meu|a|o)\s+(?:consulta|sessao|horario|aula|atendimento))\b/;
const CANCELAR_EXPLICIT = /\b(?:cancel\w*|desmarc\w*)\b/;
/** "Não vou poder ir sábado" só é cancelamento quando a mesma mensagem NÃO pede outro período/dia ("…, tem à tarde?"). */
const CANCELAR_IMPLICIT =
  /\b(?:nao\s+(?:vou|consigo|posso|poderei)\s+(?:mais\s+)?(?:poder\s+)?(?:ir|comparecer|aparecer|vir)|nao\s+vai\s+dar\s+(?:pra|para)\s+(?:eu\s+)?(?:ir|comparecer))\b/;
const ASKS_OTHER_SLOT =
  /\b(?:tem|teria|da pra|pode ser|podemos|consegue|outro|outra)\b[^.!?]*\?|\boutro\s+(?:dia|horario|periodo)\b|\b(?:de manha|de tarde|a tarde|a noite|domingo|segunda|terca|quarta|quinta|sexta|sabado)\b[^.!?]*\?/;
const PRESENCA = /\b(?:confirm\w*\s+(?:a\s+|minha\s+|nossa\s+)?presenca|presenca\s+confirmada|estarei\s+(?:ai|presente|la)|vou\s+(?:estar\s+)?(?:ai|la)\s+(?:sim|com certeza))\b/;

/** Parentesco/companhia: sem isto, "eu e a Maria", "meu cabelo também" ou "para mim" não são grupo. */
const KIN = "(?:filho|filha|marido|esposa|esposo|mulher|namorad[oa]|amig[oa]|mae|pai|irma[o]?|prima|primo|tia|tio|avo|neto|neta|sobrinh[oa]|colega|noiv[oa]|genro|nora|vizinh[oa]|cunhad[oa]|sogr[oa]|enteado|enteada|padrasto|madrasta|companheir[oa]|parceir[oa])";
const NUM = "(?:duas|dois|tres|quatro|2|3|4)";
/** `GRUPO_COUNT` aceita grupos maiores que o teto da IA ("somos 5 pessoas"): a recusa manda repassar. */
const NUM_ANY = "(?:duas|dois|tres|quatro|cinco|seis|[2-9])";
/** Verbo de marcar logo depois de "vamos/vão/vêm" ("vamos fazer", "vão marcar"): "vamos viajar", "vão levar" não são o pedido. */
const BOOK_VERB = "(?:fazer|marcar|agendar|cortar|querer)";
/** Número de pessoas dito às claras ("pra nós três", "somos em 3", "a gente é em 3", "somos um casal"): vale sem outra palavra de intenção. */
const GRUPO_COUNT = new RegExp(
  `\\b(?:(?:para|pra)\\s+${NUM_ANY}\\s+pessoas|(?:para|pra)\\s+nos\\s+${NUM}|(?:somos|seremos|vamos em)\\s+(?:em\\s+)?${NUM_ANY}\\b|a gente\\s+(?:e|eh|somos|vai ser|vamos ser)\\s+(?:em\\s+)?${NUM}\\b|somos\\s+(?:um|uma)\\s+(?:casal|dupla|trio|familia)|(?:nos|a gente)\\s+(?:dois|duas|tres)\\s+(?:queremos|quer|gostariamos|vamos\\s+${BOOK_VERB})|nos\\s+(?:dois|duas|tres)\\s+(?:juntos|juntas))\\b`
);
const FOLKS = "(?:pessoas|menin[oa]s|rapazes|mocas|homens|mulheres|amig[oa]s|criancas|adultos|clientes)";
/** "É pra 3 amigas": número + gente com "para". ("Somos 2 amigas" já é `GRUPO_COUNT`.) */
const COUNT_FOR = new RegExp(`\\b(?:sao|serao|vao ser|eh)\\s+(?:para|pra)\\s+${NUM}\\s+${FOLKS}\\b`);
/** "São 2 meninos." como frase INTEIRA (sem "?"): é a contagem de quem vai. */
const COUNT_ALONE = new RegExp(`^\\W*(?:(?:sim|isso|entao|ah|olha|na verdade)\\W+)?(?:sao|serao|vao ser|eh)\\s+${NUM}\\s+${FOLKS}\\W*$`);
/** No meio de outra frase é só um indício ("sábado, são 2 meninos"); "tenho filhos, são 2 meninos" e "são 2 pessoas atendendo" não são quem vai. */
const COUNT_LOOSE = new RegExp(`\\b(?:sao|serao|vao ser|eh)\\s+${NUM}\\s+${FOLKS}\\b(?!\\s+(?:que\\s+)?(?:\\w+ndo|atendem|trabalham)\\b)`);
const HAS_KIDS = /\b(?:tenho|temos|tem)\b/;
/** Frases com a própria pontuação ("?" muda o sentido da contagem). */
const sentencesOf = (raw: string): string[] => (raw.match(/[^.!?\n]+[.!?\n]*/g) ?? []).filter((x) => /[\p{L}\d]/u.test(x));
/** Companhia/parentesco: exige também intenção de marcar (`BOOKING_INTENT`). */
const GRUPO_KIN = new RegExp(
  `\\b(?:(?:eu|nos)\\s+e\\s+(?:(?:a|o)\\s+)?(?:minha|meu|uma|um)\\s+${KIN}|(?:eu|nos)\\s+e\\s+(?:a|o)\\s+[a-z]+\\s+(?:queremos|gostariamos|precisamos|querem|(?:vamos|vem|vao)\\s+${BOOK_VERB})\\b|(?:para|pra|pro)\\s+(?:mim|nos)\\s+e\\s+(?:(?:para|pra|pro)\\s+)?(?:(?:a|o)\\s+|minha\\s+|meu\\s+|uma\\s+|um\\s+)(?:minha\\s+|meu\\s+)?${KIN}|(?:minha|meu)\\s+${KIN}\\s+tambem\\s+(?:quer(?!\\s+(?:ir|vir)\\b)|gostaria|precisa)\\b)`
);
/** "Meu marido vai comigo", "vou com minha mãe": vai junto, mas pode ser só companhia (indício, não certeza). */
const KIN_COMES = new RegExp(`\\b(?:(?:vou|ir|irei|iria)\\s+com\\s+(?:a\\s+|o\\s+)?(?:minha|meu|uma|um)\\s+${KIN}|(?:minha|meu)\\s+${KIN}\\s+(?:tambem\\s+)?(?:(?:quer|vai|vem)\\s+(?:junto|comigo)|(?:quer|vai|vem)\\s+(?:ir|vir)\\s+(?:junto|comigo))|(?:minha|meu)\\s+${KIN}\\s+tambem\\s+(?:vai|vem|quer)\\b)`);
/** Palavras que NÃO são nome de acompanhante: título ("eu e o Dr. Paulo"), coisa ("eu e o plano"), possessivo, dia, advérbio. */
const NOT_PERSON =
  "(?:dr|dra|doutor|doutora|professor|professora|prof|profa|plano|convenio|cartao|seguro|banco|sistema|site|app|aplicativo|horario|dia|resto|final|fim|minha|meu|minhas|meus|sua|seu|uma|um|voce|voces|vc|vcs|que|nao|isso|melhor|hoje|amanha|depois|semana|manha|tarde|noite|segunda|terca|quarta|quinta|sexta|sabado|domingo|agora|logo|cedo|mais|ja|so|marcar|agendar)";
/** Uma palavra que pode ser NOME de pessoa (fora da lista acima), ou o pronome ela/ele. */
const PERSON = `(?:(?:a|o)\\s+)?(?!${NOT_PERSON}\\b)[a-z]{2,}`;
/** Verbo no PLURAL de pedido logo depois da menção ("eu e a Ana queremos", "meu marido e eu gostaríamos", "vamos fazer"). */
const PLURAL_REQ = `\\s*,?\\s*(?:tambem\\s+)?(?:queremos|gostariamos|precisamos|queriamos|podemos|querem|(?:vamos|vem|vao)\\s+${BOOK_VERB})\\b`;
/** "eu e a Ana", "nós e o Pedro", "eu e ela". */
const NAME_FWD = new RegExp(`\\b(?:eu|nos)\\s+e\\s+${PERSON}\\b`, "g");
/** "a Ana e eu", "meu marido e eu" (ordem invertida). */
const NAME_REV = new RegExp(`\\b(?:(?:a|o)\\s+(?!${NOT_PERSON}\\b)[a-z]{2,}|(?:minha|meu)\\s+${KIN})\\s+e\\s+eu\\b`, "g");
/** Lista com parentes: "Eu, minha mãe e minha tia queremos marcar". */
const LIST_KIN = new RegExp(`\\beu\\s*,\\s*(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}(?:\\s*,\\s*(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN})*\\s+e\\s+(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}${PLURAL_REQ}`);
/** "Massagem de casal", "horário pra casal": o serviço já é para duas pessoas. */
const CASAL = /\b(?:de|para|pra|em)\s+casal\b|\bmassagem\s+(?:de\s+)?casal\b/;
/** "Juntas" grudado na menção ("eu e a Ana, juntas"); "trabalhamos juntas" (outro assunto) não conta. */
const TOGETHER_NEXT = /^\s*,?\s*(?:juntas?|juntos?)\b/;
/** Juntos no MESMO horário, em qualquer lugar do pedido. */
const SAME_SLOT = /\b(?:mesma turma|mesmo horario|ao mesmo tempo|mesma sessao|mesma aula)\b/;
/**
 * A oração da menção: da última pontuação (inclusive vírgula) antes dela até o fim da frase. "No mesmo horário de sempre, eu e a Ana
 * conversamos…" não liga o "mesmo horário" à menção (revisão do PR #217).
 */
function clauseOf(n: string, at: number): string {
  const start = Math.max(...[".", "!", "?", ";", ",", "\n"].map((c) => n.lastIndexOf(c, at))) + 1;
  const rest = n.slice(at);
  const end = rest.search(/[.!?;\n]/);
  return n.slice(start, end < 0 ? n.length : at + end);
}

/** A menção fecha o pedido: só pontuação depois ("Queria marcar um corte, eu e o Pedro"). */
const MENTION_ENDS = /^\s*[.!?]*\s*$/;

/**
 * Outra pessoa pelo NOME ou pronome (rodada de melhorias, medido com modelo real: "Queria uma aula de pilates amanhã à noite eu e a Ana, juntas
 * na mesma turma" não casava nada e a busca saiu sem `people`, registrando 1 pessoa).
 *
 * PRECISÃO antes de tudo (revisão do PR #217: o "pedido antes da menção" levou o falso grupo do blind de 2/34 para 14/34 com "Quero agendar,
 * eu e a Carla somos amigas", "eu e a Bia trabalhamos juntas", "eu e o pai dela vamos levar"): a menção só vale grudada no PEDIDO — verbo
 * de pedido no plural logo depois, "juntas" logo depois, "mesmo horário/mesma turma" no texto, ou a menção fechando o pedido (nada depois).
 */
function mentionsCompanionByName(n: string): boolean {
  if (LIST_KIN.test(n)) return true;
  for (const re of [NAME_FWD, NAME_REV]) {
    re.lastIndex = 0;
    for (let m = re.exec(n); m; m = re.exec(n)) {
      const after = n.slice(m.index + m[0].length);
      if (new RegExp(`^${PLURAL_REQ}`).test(after) || TOGETHER_NEXT.test(after) || SAME_SLOT.test(clauseOf(n, m.index))) return true;
      if (re === NAME_FWD && MENTION_ENDS.test(after) && BOOKING_INTENT.test(n.slice(0, m.index))) return true;
      // Objeto direto do pedido: "Pode marcar eu e a Sofia quinta de manhã?" (verbo de marcar IMEDIATAMENTE antes, sem vírgula)
      if (re === NAME_FWD && /\b(?:marcar|agendar|marca|agenda|reservar)\s+(?:(?:pra|para)\s+)?$/.test(n.slice(0, m.index))) return true;
    }
  }
  return false;
}

/**
 * "pra mim e pra ela", "pra mim e pro meu marido", "pra mim e pra a Ana", "pra mim e pra Ana" (nome com MAIÚSCULA no original).
 * Sem artigo/pronome/possessivo/maiúscula não vale: "pra mim é pro final do mês" escrito sem acento ("pra mim e pro final").
 */
const PRA_MIM_N = new RegExp(`\\b(?:para|pra)\\s+mim\\s+e\\s+(?:(?:para|pra)\\s+(?:ela|ele|(?:a|o)\\s+(?!${NOT_PERSON}\\b)[a-z]{2,})|(?:para|pra|pro)\\s+(?:a\\s+|o\\s+)?(?:minha|meu)\\s+${KIN})\\b`);
const PRA_MIM_CAP = /\b(?:[Pp]ara|[Pp]ra)\s+[Mm]im\s+[Ee]\s+(?:[Pp]ara|[Pp]ra|[Pp]ro)\s+(?:[ao]\s+)?\p{Lu}\p{Ll}+/u;
/** Palavra com maiúscula que não é nome de gente: dia, mês, saudação, resposta. */
const NOT_NAME = "(?:Segunda|Ter[cç]a|Quarta|Quinta|Sexta|S[aá]bado|Domingo|Hoje|Amanh[aã]|Janeiro|Fevereiro|Mar[cç]o|Abril|Maio|Junho|Julho|Agosto|Setembro|Outubro|Novembro|Dezembro|Natal|Obrigad[oa]|Bom|Boa|Pix|Doutora?|Dra?|Perfeito|Perfeita|[OÓ]timo|[OÓ]tima|Maravilha|Beleza|Blz|Certo|Certinho|Show|Legal|Massa|Top|Valeu|Ok|Okay|Sim|N[aã]o|Isso|Fechado|Combinado|Ent[aã]o|Tamb[eé]m|Por|Pode|Posso|Quero|Queria|Gostaria|Qual|Quando|Quanto|Como|Onde|Tem|Tenho|Se|Mas|Agora|Depois|Seria|Prefiro|Aguardo|Espero|Ol[aá]|Oi|Ah|Muito|Mais|Nada|S[oó]|Aqui|Esse|Essa|Este|Esta|Urgente)";
/**
 * "para mim e Caio", "pra mim e o Caio" (sem repetir a preposição; simulação de 29/12): o nome com MAIÚSCULA tem de FECHAR a oração, para
 * "pra mim e Caio me indicou" (quem indicou) não virar grupo. Dia, mês e saudação com maiúscula não são gente.
 */
const PRA_MIM_NAME = new RegExp(
  `\\b(?:[Pp]ara|[Pp]ra)\\s+[Mm]im\\s+[Ee]\\s+(?:[ao]\\s+)?(?!${NOT_NAME}(?!\\p{L}))\\p{Lu}\\p{Ll}+(?:\\s+\\p{Lu}\\p{Ll}+)?\\s*(?=$|[.!?,;\\n]|(?:juntos|juntas|na|no|[àa]s|amanh[aã]|hoje|dia)(?!\\p{L}))`,
  "u"
);
/** "quero levar minha irmã comigo amanhã às 16h": só com data ou hora na mesma frase; a que só vai ver/esperar sai antes (`VIEW_ONLY`). */
const BRING_KIN_SLOT = new RegExp(`\\b(?:quero|queria|gostaria de|vou)\\s+(?:levar|trazer)\\s+(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}\\s+(?:comigo|junto)\\b[^.!?]{0,40}?(?:\\b(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|dia\\s+\\d)|\\bas\\s+\\d)`);

/** "2ª feira", "3a-feira", "2º horário": dia da semana ou ordem, nunca quantas pessoas. */
const ORDINAL = /(?<![\p{L}\d])\d+\s*(?:[ªº°](?:\s*-?\s*feira)?|a?\s*-?\s*feira)(?!\p{L})/giu;
/** "Meu marido também quer saber o preço": ele quer informação, não horário. */
const WANTS_INFO =
  /(?<!\p{L})(?:minha|meu)\s+\p{L}+\s+(?:tamb[eé]m\s+)?(?:quer(?:ia)?|gostaria\s+de|pediu\s+(?:pra|para))\s+(?:tamb[eé]m\s+)?(?:saber|conhecer|entender|perguntar|tirar|falar|conversar|receber)(?!\p{L})[^.!?;,\n]*/giu;
const INFO_IS_SLOT = /hor[aá]rio|vaga|marca|agenda|(?:pra|para)\s+el[ea]/i;
/** "Eu e meu marido conversamos e resolvi marcar": o que os dois fizeram ou gostam, não quem vai. */
const WE_TALKED =
  /(?<!\p{L})(?:eu|n[oó]s)\s+e\s+(?:[ao]\s+)?(?:(?:minha|meu)\s+)?\p{L}+\s+(?:j[aá]\s+)?(?:conversamos|falamos|pensamos|vimos|olhamos|discutimos|decidimos|resolvemos|combinamos|gostamos|adoramos|amamos|moramos|trabalhamos|estudamos)(?!\p{L})[^.!?;\n]*/giu;
const WE_WANT = /(?<!\p{L})(?:queremos|quer[ií]amos|gostar[ií]amos|precisamos|vamos|n[oó]s|a\s+gente|el[ea]\s+tamb[eé]m|(?<!(?:mor|trabalh|estud)amos\s+)junt[oa]s|(?:decidimos|resolvemos|combinamos)\s+(?:de\s+)?(?:marcar|agendar|fazer|ir))(?!\p{L})/iu;

/**
 * Toda leitura passa por aqui ANTES de normalizar. "É" sozinho vira "eh" ("pra mim é pro final do mês" não pode virar "pra mim e pro
 * final…") e sai o que parece grupo e não é (`ORDINAL`, `WANTS_INFO`, `WE_TALKED`).
 */
function withEh(text: string): string {
  return text
    .replace(ORDINAL, "ordinal")
    .replace(WANTS_INFO, (all) => (INFO_IS_SLOT.test(all) ? all : ""))
    .replace(WE_TALKED, (all) => (WE_WANT.test(all.replace(/^\s*n[oó]s/i, "")) ? all : ""))
    .replace(/(^|[\s,;:(])[éÉ](?=$|[\s,.;:!?)])/g, "$1eh");
}

/** O cliente quer MARCAR (não está contando o passado): sem isto a menção a parentesco não vira grupo. */
const BOOKING_INTENT = /\b(?:marcar|agendar|queria|quero|queremos|gostaria|gostariamos|horario|vaga|consulta|sessao|corte|aula|atendimento|avaliacao|cortar|fazer|massagem)\b/;
const PAST = /\b(?:fui|fomos|foi|estive|estivemos|semana passada|mes passado|ontem|antes)\b/;
/** "nós dois" só com verbo de marcar e sem passado ("nós dois já conversamos por telefone" não é grupo). */
const NOS_N = /\bnos\s+(?:duas|dois|tres|quatro)\b/;
const NOS_N_BOOK = /\b(?:marcar|agendar|horario|vaga)\b/;
/**
 * "Dá pra atender nós dois?": o número FECHA a oração ("atendem nos dois endereços" é lugar). "Cabe os dois?" só com parente na mesma fala:
 * sozinho são dois serviços, dois convênios ("encaixar os dois, corte e barba").
 */
const ATTEND_CLOSE = "(?=\\s*(?:$|[.!?,;\\n]|juntos?\\b|juntas?\\b|(?:ao|no)\\s+mesmo\\b|hoje\\b|amanha\\b|(?:na\\s+|no\\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)\\b))";
const ATTEND_US = new RegExp(`\\b(?:atend\\w+|cabe\\w*|encaix\\w+)\\s+(?:a\\s+)?nos\\s+${NUM}\\b${ATTEND_CLOSE}`);
const ATTEND_BOTH = new RegExp(`\\b(?:atend\\w+|cabe\\w*|encaix\\w+)\\s+(?:os\\s+(?:dois|tres|quatro)|as\\s+(?:duas|tres|quatro)\\s+(?:juntas|ao\\s+mesmo\\s+tempo))\\b${ATTEND_CLOSE}`);
const KIN_CITED = new RegExp(`\\b(?:minha|meu)\\s+${KIN}\\b`);
const NOS_N_PAST = /\bja\b|\b(?:conversamos|falamos|fizemos|viemos|tivemos|vimos|combinamos|marcamos|agendamos)\b/;
/** "Só pra mim", "só eu", "a sessão é só minha", "apenas eu": negação explícita vence qualquer menção a outra pessoa. */
const ONLY_ME = new RegExp(
  `\\b(?:so|apenas|somente)\\s+(?:(?:comigo|mim|uma\\s+pessoa)\\b|eu\\b(?!\\s+e\\s+(?:minha|meu|a|o|ela|ele)\\b)|(?:pra|para)\\b(?!\\s+mim\\s+e\\s+(?:pra|para|pro|minha|meu)\\b)|(?:minh[ao]|meu)\\b(?!\\s+${KIN}))|\\bsou so eu\\b|\\bsou eu mesm[oa]\\b|\\b(?:1|uma)\\s+pessoa\\b|^\\s*(?:so\\s+)?(?:1|uma|eu)\\s*[.!]?\\s*$|\\beh\\s+(?:so\\s+)?(?:pra|para)\\s+mim\\b(?!\\s+e\\b)`
);
/** A companhia só espera/acompanha: não é mais uma pessoa a atender. */
const COMPANION_ONLY = /\b(?:so|apenas|somente)\s+(?:vai\s+|vem\s+)?(?:me\s+)?(?:espera\w*|acompanha\w*|assist\w+|leva\w*|busca\w*|dirig\w+|vai junto|vem junto)\b|\bnao\s+(?:vai|vem|quer)\s+(?:fazer|marcar|cortar)\b/;
const MARCAR = /\b(?:marcar|agendar|horario|vaga|consulta|sessao|atendimento|agenda)\b/;

/**
 * Revisão do #259 (B3): pedidos de grupo REAIS que o detector não via e que, com a recusa `unconfirmed`, viravam "consulte para uma pessoa".
 *  - "pra minha filha e pra mim", "pra ela e pra mim" (a ordem inversa de `PRA_MIM_N`);
 *  - "tem horário pra duas no sábado?", "pode ser pra 3?": número de pessoas sem "pessoas" (nunca hora: "pra duas da tarde", "pra 3h",
 *    "pra duas e meia"; nunca quantidade de outra coisa: "pra duas semanas", "pra 3 sessões");
 *  - "vou levar minha filha também, ela corta junto": a companhia que TAMBÉM é atendida (a que só espera/assiste sai em `COMPANION_ONLY`).
 */
const PRA_KIN_MIM = new RegExp(`\\b(?:para|pra|pro)\\s+(?:(?:a|o)\\s+)?(?:(?:minha|meu)\\s+${KIN}|ela|ele)\\s+e\\s+(?:para|pra)\\s+mim\\b`);
const PRA_N_PEOPLE =
  /(?<!\b(?:as|a|dia|ate|das|de)\s)\b(?:para|pra)\s+(?:duas|dois|tres|quatro|[2-4])\b(?!\s*(?:h\b|hs\b|:|horas?\b|da\s+(?:tarde|manha|noite)|em\s+ponto|e\s+(?:meia|quinze|trinta|\d)|\d|semanas?\b|meses\b|dias\b|sess\w*|aulas?\b|vezes\b|minutos\b|reais\b|anos\b|parcelas?\b|horarios?\b))/;
const BRING_KIN = new RegExp(`\\b(?:vou\\s+levar|levo|levarei|vou\\s+trazer|trago)\\s+(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}\\b[^.!?]{0,60}?\\b(?:junto|juntos|juntas|tambem)\\b`);
/** "Eu e esposa juntos", "eu e minha irmã, juntas": dispensa verbo de marcar. "Juntos há 5 anos" é outra conversa. */
const ME_AND_KIN_TOGETHER = new RegExp(`\\beu\\s+e\\s+(?:(?:a|o)\\s+)?(?:(?:minha|meu)\\s+)?${KIN}\\s*,?\\s*(?:juntas?|juntos?)\\b(?!\\s+(?:ha|faz|desde|a\\s+\\d)\\b)`);
/** "Duas consultas", "dois atendimentos": quantos serviços (sessões de pacote ficam de fora: "2 sessões" costuma ser a mesma pessoa). */
const COUNT_SERVICES = /\b(duas|dois|tres|quatro|[2-4])\s+(?:atendimentos|consultas|massagens|cortes|horarios|vagas|lugares|avaliacoes)\b/;
const WITH_KIN = new RegExp(`\\b(?:com|e)\\s+(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}\\b`);
const FOR_KIN = new RegExp(`\\b(?:para|pra|pro)\\s+(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}\\b`);
/** A lista de quem vai ser atendido: "pro meu filho e pra minha sogra", "pra mim, pra minha mãe e pra minha tia" (quem escreve pode não ir). */
const BENEFICIARY = `(?:mim|(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN})`;
const BENEFICIARIES = new RegExp(
  `\\b(?:para|pra|pro)\\s+${BENEFICIARY}(?:\\s*(?:,|e)\\s*(?:(?:para|pra|pro)\\s+)${BENEFICIARY}|\\s*(?:,|e)\\s*(?:minha|meu)\\s+${KIN}(?!\\s+(?:tambem\\s+)?(?:me\\b|que\\b|ja\\b|disse|falou|indicou|recomendou|foi|eh|e\\b(?!\\s+(?:minha|meu)\\s+${KIN}\\b)|vai|vem|quer|gosta|esta|ta\\b|mora|adora)))+`
);
const GIFT = /\b(?:presente|vale|cupom|brinde|lembrancinha)\b/;
function beneficiaryCount(n: string): number {
  const m = GIFT.test(n) ? null : BENEFICIARIES.exec(n);
  return m ? (m[0].match(new RegExp(`\\bmim\\b|\\b(?:minha|meu)\\s+${KIN}\\b`, "g")) ?? []).length : 0;
}

/** A companhia só vai ver/assistir/acompanhar ("vou levar minha filha também pra ela ver"). */
const VIEW_ONLY = /\b(?:pra|para)\s+(?:ela|ele)\s+(?:ver|assistir|olhar|conhecer|acompanhar|esperar|me\s+acompanhar)\b|\b(?:so|apenas)\s+(?:pra|para)\s+(?:ver|acompanhar|assistir|olhar)\b|\b(?:vai|vem)\s+(?:so\s+)?(?:me\s+)?(?:assistir|olhar|esperar|acompanhar)\b|\b(?:fica|ficar|ficam)\s+(?:so\s+)?(?:\w+\s+){0,2}?(?:esperando|aguardando|assistindo|olhando|na\s+recepcao|no\s+carro)\b|\b(?:ela|ele)\s+(?:me\s+)?(?:espera|aguarda)\b/;
/** Quem só dá carona ("ela me leva de carro", "é ele quem dirige"). */
const RIDE_ONLY = /\b(?:me|nos)\s+(?:leva|levar|busca|buscar|deixa|deixar|traz)\b|\b(?:ela|ele|quem|que)\s+(?:vai\s+)?(?:dirige|dirigir|dirigindo)\b|\bde\s+carona\b/;
const notServed = (n: string): boolean => VIEW_ONLY.test(n) || RIDE_ONLY.test(n);
const OTHER_TOO = /\b(?:ela|ele)\s+(?:tambem\s+)?(?:corta|faz|vai\s+(?:fazer|cortar)|quer\s+(?:fazer|cortar))\s+(?:junto|tambem)\b/;

/**
 * O quanto o texto prova que vai MAIS DE UMA pessoa ser atendida:
 *  - `certo`: disse o número, ou pediu para si e para outra pessoa;
 *  - `duvida`: outra pessoa vai junto, mas não se sabe se ela é atendida ("meu marido vai comigo");
 *  - `casal`: o nome do serviço já fala em duas pessoas ("massagem de casal"): depende de como ele está cadastrado.
 */
export type GroupEvidence = "certo" | "duvida" | "casal";
export function groupEvidence(text: string): GroupEvidence | null {
  const raw = withEh(text);
  const n = norm(raw);
  if (ONLY_ME.test(n) || COMPANION_ONLY.test(n)) return null;
  if (PAST.test(n)) {
    // "Somos 4 amigos, dá pra amanhã às 10h? Todos já fomos aí": o passado de uma frase não apaga o pedido feito em OUTRA (simulação de 29/12).
    const all = sentencesOf(raw);
    const found = all.filter((p) => !PAST.test(norm(p))).map((p) => (all.length > 1 ? groupEvidence(p) : null));
    return found.find((x) => x === "certo") ?? found.find((x) => x !== null) ?? null;
  }
  const booking = BOOKING_INTENT.test(n);
  const unserved = notServed(n);
  const sentences = sentencesOf(raw).map((p) => ({ n: norm(p), asks: p.includes("?") }));
  if (GRUPO_COUNT.test(n) || COUNT_FOR.test(n) || ATTEND_US.test(n) || (ATTEND_BOTH.test(n) && KIN_CITED.test(n)) || PRA_N_PEOPLE.test(n) || sentences.some((p) => !p.asks && COUNT_ALONE.test(p.n))) return "certo";
  if (OTHER_TOO.test(n) && !unserved) return "certo";
  const services = COUNT_SERVICES.test(n);
  if (ME_AND_KIN_TOGETHER.test(n) || ((booking || services) && beneficiaryCount(n) >= 2) || (services && WITH_KIN.test(n) && !unserved)) return "certo";
  if (PRA_MIM_NAME.test(raw)) return "certo";
  if (booking) {
    if (PRA_KIN_MIM.test(n) || GRUPO_KIN.test(n)) return "certo";
    if (NOS_N.test(n) && NOS_N_BOOK.test(n) && !NOS_N_PAST.test(n)) return "certo";
    if (PRA_MIM_N.test(n) || PRA_MIM_CAP.test(raw) || mentionsCompanionByName(n)) return "certo";
  }
  // 2ª revisão do #259: "vou levar minha filha também" dita SOZINHA não tem verbo de marcar e conta; a que só vai ver/esperar/dar carona não
  if (!unserved && (BRING_KIN.test(n) || BRING_KIN_SLOT.test(n) || (booking && KIN_COMES.test(n)))) return "duvida";
  // "duas consultas pra minha mãe": podem ser duas da mesma pessoa
  if (services && FOR_KIN.test(n) && !unserved) return "duvida";
  if (sentences.some((p) => !p.asks && COUNT_LOOSE.test(p.n) && !HAS_KIDS.test(p.n))) return "duvida";
  return booking && CASAL.test(n) ? "casal" : null;
}

/** O texto fala de MAIS DE UMA pessoa que querem marcar? (número de pessoas, ou parentesco/companhia + intenção de marcar; "só eu" vence.) */
export function mentionsGroup(text: string): boolean {
  return groupEvidence(text) !== null;
}

/** O cliente fala do PRÓPRIO horário ("minha sessão já está marcada", "já tenho horário", "marquei quinta"): só aí o texto seguro da premissa falsa. */
const OWN_BOOKING = /\b(?:ja tenho|ja temos|a gente (?:ja\s+)?tem\s+(?:um\s+|uma\s+)?(?:horario|sessao|consulta|aula|agendamento|reserva)|(?:tenho|temos)\s+(?:um\s+|uma\s+)?(?:horario|sessao|consulta|aula|agendamento|hora marcada|reserva)|marquei|marcamos|agendei|agendamos|ja\s+(?:esta|ta)\s+(?:marcad|agendad|confirmad))/;
export function talksAboutOwnBooking(text: string): boolean {
  const n = norm(text);
  if (STATUS_POSSESSIVE.test(n) || STATUS_ONLY.test(n)) return true;
  const m = OWN_BOOKING.exec(n);
  // "não tenho horário ainda", "nunca marquei": negação logo antes não é falar do próprio horário
  return m !== null && !/\b(?:nao|nunca|nem)\s+(?:\S+\s+){0,2}$/.test(n.slice(0, m.index));
}

const COUNT_WORD: Record<string, number> = { duas: 2, dois: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, ambas: 2, ambos: 2 };
const COUNT = "(duas|dois|tres|quatro|cinco|seis|[2-9])";
/** Número logo seguido de marca de hora ("2 da tarde", "duas horas", "2h"): é hora, não pessoas. */
const COUNT_IS_HOUR = /^\s*(?:h\b|:|horas?\b|da\s+(?:tarde|manha|noite)|em ponto)/;
/** Resposta INDIVIDUAL à pergunta de quantas pessoas ("só eu", "uma", "é pra mim", "não", "sou eu mesma"). */
const ANSWER_ALONE = /^\W*(?:nao|nao\W+obrigad[oa])\W*$/;

/**
 * Resposta CURTA do cliente à pergunta de quantas pessoas são (revisão do PR #217): "duas", "nós duas", "2", "duas pessoas", "sim, as
 * duas", "somos 3" → o número; "eu e ela", "eu e a Ana", "eu e minha filha" → 2; "a gente", "eu, minha mãe e minha tia" → "grupo"
 * (tamanho não dito). `null` = individual ou nada de grupo. Usada SÓ depois da pergunta (não exige intenção de marcar, ao contrário de
 * `mentionsGroup`). "às duas" (com crase) é hora e sai antes.
 */
export function groupCountAnswer(text: string): number | "grupo" | null {
  const raw = withEh(text).replace(/(^|\s)[àÀ]s\s+\S+/g, "$1 ");
  const n = norm(raw);
  if (!n.trim() || ONLY_ME.test(n) || ANSWER_ALONE.test(n) || COMPANION_ONLY.test(n)) return null;
  const counted = (word: string) => COUNT_WORD[word] ?? Number(word);
  const patterns = [
    new RegExp(`\\b(?:somos|seremos|sao|serao|vamos ser|vai ser|a gente eh|nos|as|os|todas|todos)\\s+(?:em\\s+)?${COUNT}\\b`, "g"),
    new RegExp(`\\b${COUNT}\\s+pessoas\\b`, "g"),
    new RegExp(`^\\W*(?:(?:sim|isso|sao|serao|seremos|somos)\\W+)*${COUNT}\\b`, "g"),
  ];
  for (const re of patterns) {
    for (const m of n.matchAll(re)) {
      const after = n.slice((m.index ?? 0) + m[0].length);
      if (COUNT_IS_HOUR.test(after)) continue;
      // "dia 2", "quinta as 2" (sem crase): dígito depois de "dia"/"as"/"os" é data ou hora
      if (/^\d/.test(m[1]) && (/\bdia\s*$/.test(n.slice(0, m.index ?? 0)) || /^(?:as|os)\s/.test(m[0]))) continue;
      return counted(m[1]);
    }
  }
  if (/\b(?:ambas|ambos)\b/.test(n)) return 2;
  if (/\beu\s*,\s*(?:(?:a|o)\s+)?(?:minha|meu|[a-z]{2,})\b[^.!?]{0,40}\be\s+/.test(n)) return "grupo";
  if (new RegExp(`\\beu\\s+e\\s+(?:(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}|ela|ele|(?:a|o)\\s+(?!${NOT_PERSON}\\b)[a-z]{2,})\\b`).test(n)) return 2;
  // 3ª revisão do #259: "pra mim e pra ela", "pra minha filha e eu", "sim, minha filha também" também respondem 2 (a IA perguntava de novo)
  // 4ª revisão: com ressalva (acompanhar, "mas", "depois de mim", horários diferentes) não conta: `null` e a IA pergunta
  const OTHER = `(?:(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}|ela|ele)`;
  const DOUBT = /\b(?:nao|acompanh\w*|so\s+(?:vem|vai|espera|assiste)|mas|porem|depois|antes|diferentes?|separad\w*|outro\s+(?:horario|dia))\b/;
  if (!DOUBT.test(n)) {
    if (new RegExp(`\\b(?:pra|para)\\s+mim\\s+e\\s+(?:(?:pra|para)\\s+)?${OTHER}\\b`).test(n)) return 2;
    if (new RegExp(`\\b(?:(?:pra|para)\\s+)?${OTHER}\\s+e\\s+(?:(?:pra|para)\\s+)?(?:eu|mim)\\b`).test(n)) return 2;
    if (new RegExp(`\\b(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}\\s+tambem\\b`).test(n)) return 2;
  }
  if (/\ba gente\b|\b(?:ela|ele)\s+tambem\b|\bmais\s+(?:uma|um)\s+pessoa\b/.test(n)) return "grupo";
  return null;
}

/**
 * O cliente pergunta como ficou o pedido/horário dele ("e aí, confirmou?", "deu certo meu horário?", "que dia é mesmo o meu?", "já está
 * marcado?"). Só serve para escolher o texto seguro montado a partir do ESTADO (nunca decide reserva).
 */
const STATUS_POSSESSIVE = /\b(?:meu|minha)\s+(?:horario|pedido|agendamento|consulta|sessao|vaga|reserva|aula)\b/;
/** A mensagem INTEIRA é só a pergunta da situação ("e aí, confirmou?", "deu certo?", "já está marcado?"): sem posse, mas sem outro assunto. */
const STATUS_ONLY = /^\W*(?:e ai\W+)?(?:ja\s+)?(?:confirm(?:ou|aram)|aprov(?:ou|aram)|deu certo|foi (?:aprovad|confirmad|marcad)\w*|(?:esta|ta) (?:marcad|confirmad|aprovad)\w*)\W*$/;
/** Pergunta de outro assunto que cita "minha consulta" ("quanto custa a minha consulta?"): não é pergunta da situação. */
const NOT_STATUS = /\b(?:quanto|preco|valor|custa|pagar|pagamento|endereco|onde|promocao|desconto|convenio)\b/;
export function asksPedidoStatus(text: string): boolean {
  const n = norm(text);
  if (NOT_STATUS.test(n)) return false;
  // Só posse + estado ("meu horário", "minha consulta", "confirmou o meu"): "e aí, tudo bem?", "que dia vocês atendem?", "qual horário vocês abrem?",
  // "alguma novidade sobre o preço?" e "quando é a promoção?" NÃO são perguntas da situação do pedido.
  return STATUS_POSSESSIVE.test(n) || STATUS_ONLY.test(n) || /\b(?:confirm(?:ou|aram)|aprov(?:ou|aram)|deu certo)\s+(?:o|a)\s+(?:meu|minha)\b/.test(n);
}

/** A primeira intenção de agenda do texto, na ordem de gravidade (remarcar e cancelar antes de marcar). `null` = nenhuma. */
export function detectCustomerIntent(text: string): CustomerIntent | null {
  const n = norm(text);
  if (!n.trim()) return null;
  if (CANCELAR_EXPLICIT.test(n)) return "cancelar";
  if (CANCELAR_IMPLICIT.test(n) && !ASKS_OTHER_SLOT.test(n)) return "cancelar";
  if (REMARCAR.test(n)) return "remarcar";
  if (PRESENCA.test(n)) return "presenca";
  if (mentionsGroup(text)) return "grupo";
  return MARCAR.test(n) ? "marcar" : null;
}

/**
 * Mensagens do cliente DESDE a última oferta da IA (mensagem da IA com horário): é aí que o pedido de grupo vale. Sem oferta no
 * histórico, as últimas `last` mensagens do cliente.
 */
export function customerSinceOffer(history: ReadonlyArray<{ de: string; texto: string }>, last = 6): string {
  const TIME = /\d{1,2}\s*h(?:\d{2})?\b|\d{1,2}:\d{2}/;
  let from = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].de === "ia" && TIME.test(history[i].texto)) {
      from = i + 1;
      break;
    }
  }
  return history
    .slice(from)
    .filter((m) => m.de === "cliente")
    .slice(-last)
    .map((m) => m.texto)
    .join(" ")
    .slice(0, 2000);
}

/** A IA perguntou quantas pessoas são ("quantas pessoas?", "são só você?", "é só para você?"): a recusa `pedido_de_grupo` manda perguntar isso. */
const ASKED_HOW_MANY = /\bquant[oa]s\s+(?:pessoas|vao|sao|vem)\b|\bquantas?\s+(?:sao|vao|serao)\b|\b(?:e|sao)\s+(?:so|apenas)\s+(?:para\s+|pra\s+)?(?:voce|vc|uma pessoa)\b|\bvao\s+(?:no\s+mesmo|juntos|juntas)\b/;

/** A IA já perguntou, na conversa, quantas pessoas são? (última fala da IA/equipe com a pergunta; vale mesmo com cliente depois.) */
export function iaAskedHowMany(history: ReadonlyArray<{ de: string; texto: string }>): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].de === "cliente") continue;
    return ASKED_HOW_MANY.test(norm(history[i].texto));
  }
  return false;
}

/**
 * Simulação de 11/12 (laço "é pra vocês duas juntas?" depois de horário tomado): o cliente JÁ respondeu à pergunta de quantas pessoas no
 * trecho dado (o chamador corta na última reserva confirmada pela IA)? Cada pergunta da IA que casa `ASKED_HOW_MANY` é lida com as falas
 * do cliente logo depois dela (até a próxima fala da IA/equipe); vale a ÚLTIMA resposta que decide: grupo ("eu e minha filha", "duas") =
 * `true`, individual ("só eu", "não", "só acompanha") = `false`; resposta que não diz nada não muda o que valia.
 */
export function groupAnsweredIn(history: ReadonlyArray<{ de: string; texto: string }>): boolean {
  let answered = false;
  for (let i = 0; i < history.length; i++) {
    const m = history[i];
    // Revisão do #267: fala do cliente que diz que é SÓ ele ("na verdade só eu, ela desistiu"), mesmo fora da resposta à pergunta, zera.
    if (m.de === "cliente") {
      if (saysAloneNow(m.texto)) answered = false;
      continue;
    }
    if (!ASKED_HOW_MANY.test(norm(m.texto))) continue;
    const parts: string[] = [];
    for (let j = i + 1; j < history.length && history[j].de === "cliente"; j++) parts.push(history[j].texto);
    if (parts.length === 0) continue;
    const text = parts.join(" ").slice(0, 800);
    const ans = groupCountAnswer(text);
    if (ans === "grupo" || (typeof ans === "number" && ans >= 2)) answered = true;
    else if (answersAlone(text)) answered = false;
    // as falas lidas como resposta não são relidas (uma delas pode ser "só eu" dentro da resposta de grupo já decidida acima)
    i += parts.length;
  }
  return answered;
}

/**
 * 2ª revisão do #267: "vou sozinha", "minha filha desistiu", "ela não vai mais", "cancela a da minha filha, fica só a minha". Sempre com a
 * ressalva de `saysAloneNow` (grupo na própria frase não zera); na dúvida, zera (a IA pergunta de novo: o erro barato).
 */
const ALONE_NOW =
  /\bsozinh[ao]s?\b|\bdesist\w*|\b(?:ela|ele|(?:o|a)\s+\w+|(?:meu|minha)\s+\w+)\s+(?:nao\s+vai\s+mais|nao\s+vem\s+mais|nao\s+vai\s+poder)\b|\b(?:fica|eh?|agora\s+eh?)\s+(?:so|apenas|somente)\s+(?:a\s+minha|o\s+meu)\b|\b(?:tira|tirar|retira|remove)\s+(?:a|o)\s+(?:minha|meu)\s+\w+|\b(?:so|apenas|somente)\s+(?:a\s+minha|o\s+meu)(?=\s*(?:$|[.,!;\n])|\s+(?:entao|mesmo|por|agora|as|pra|para|hoje|amanha|horario|atendimento|e\s+(?:cancela|desmarca|tira|deixa))\b)/;
/** "Vai ser um horário só": com "?" ou "pra nós" é outra coisa. */
const ONE_SLOT =
  /(?<!\b(?:em|no|nesse|tem)\s+)\b(?:(?:um|1)\s+(?:horario|atendimento)\s+so|(?:so|apenas|somente)\s+(?:um|1)\s+(?:horario|atendimento))\b(?!\s+(?:pra|para|que|tem|livre|vago|disponivel)\b)[^.!?\n]*(?:[.!\n]|$)/;
/** "não vou sozinha" é o contrário (alguém vai junto). */
const NOT_ALONE = /\bnao\s+(?:vou|vai|vem|irei)\s+sozinh/;

/**
 * Revisão do #267: a fala do cliente, POR SI SÓ, diz que agora é só ele ("na verdade só eu", "ela só acompanha", "1 pessoa") sem trazer
 * grupo junto ("só eu e minha filha" não conta). O "não" solto fica de fora: fora da resposta à pergunta de quantas pessoas ele responde
 * outra coisa ("esse horário serve?" → "não") e zerar o grupo por ele traria de volta o laço da pergunta.
 */
export function saysAloneNow(text: string): boolean {
  const n = norm(withEh(text));
  if (!ONLY_ME.test(n) && !COMPANION_ONLY.test(n) && !ONE_SLOT.test(n) && !(ALONE_NOW.test(n) && !NOT_ALONE.test(n))) return false;
  if (mentionsGroup(text)) return false;
  // o "só" pode estar grudado no grupo ("é só eu e minha filha"): sem ele, a frase ainda conta 2+ = não é "só eu"
  const withoutOnly = text.replace(/\b(?:s[óo]|apenas|somente)\s+/gi, "");
  for (const t of [text, withoutOnly]) {
    const ans = groupCountAnswer(t);
    if (ans === "grupo" || (typeof ans === "number" && ans >= 2)) return false;
  }
  return true;
}

/** A resposta diz que é SÓ o cliente ("só eu", "não", "é pra mim", "ela só acompanha"). */
function answersAlone(text: string): boolean {
  const n = norm(withEh(text));
  return ONLY_ME.test(n) || ANSWER_ALONE.test(n) || COMPANION_ONLY.test(n);
}

/**
 * O texto do cliente em que o pedido de grupo vale: depois de a IA perguntar quantas pessoas são, SÓ o que o cliente respondeu
 * ("sou eu mesma", "1 pessoa", "uma" resolvem; sem isto a recusa não teria saída); senão, desde a última oferta.
 */
export function customerTextForGroup(history: ReadonlyArray<{ de: string; texto: string }>): string {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].de !== "cliente" && ASKED_HOW_MANY.test(norm(history[i].texto))) {
      return history
        .slice(i + 1)
        .filter((m) => m.de === "cliente")
        .map((m) => m.texto)
        .join(" ")
        .slice(0, 2000);
    }
    if (history[i].de === "ia" && /\d{1,2}\s*h(?:\d{2})?\b|\d{1,2}:\d{2}/.test(history[i].texto)) break;
  }
  return customerSinceOffer(history);
}

/** Sobra do formatador do histórico ("[áudio transcrito]: não", "sim (editada)"). */
const bareText = (t: string): string => t.replace(/^\s*\[áudio transcrito\]:\s*/i, "").replace(/\s*\(editada\)\s*$/i, "");

const HOUR_CITED = /\d{1,2}\s*(?:h\b|hs\b|hrs\b|horas?\b|:\d{2})|[àÀ]s\s+\d/i;
/** "pra 2", "pra duas" (hora é feminina: "pra dois" é gente), sem gente logo depois. */
const PRA_N_HOUR = /\b(?:para|pra)\s+(duas|tr[eê]s|quatro|[2-4])(?![\p{L}\d])(?!\s+(?:pessoas|menin|rapaz|mo[cç]as|homens|mulheres|amig|crian[cç]as|adultos|clientes))/giu;

/**
 * "Pode marcar pra 2 então" respondendo a uma oferta das 14:00: o 2 é a HORA. Tira o "pra N" quando N bate (em 12 h) com uma hora ofertada e a
 * própria mensagem não cita a hora de outro jeito ("às 14h pra 2" continua sendo gente).
 */
export function withoutOfferHour(text: string, offerHours: readonly number[]): string {
  if (offerHours.length === 0 || HOUR_CITED.test(text)) return text;
  return text.replace(PRA_N_HOUR, (all, word: string) => (offerHours.some((h) => h % 12 === (COUNT_WORD[norm(word)] ?? Number(word))) ? "" : all));
}

/**
 * O que a conversa diz sobre QUANTAS pessoas vão, para a reserva de um código consultado para menos gente:
 * número = tamanho dito; `true` = grupo sem tamanho; `"duvida"`/`"casal"` = ver `GroupEvidence`; `false` = o cliente disse que é só ele;
 * `undefined` = nada dito (ou a dúvida já foi perguntada e a resposta não trouxe ninguém).
 */
export type PartySignal = number | boolean | "duvida" | "casal" | undefined;

const ASKS_OTHERS = new RegExp(
  `\\b(?:mais\\s+alguem|mais\\s+(?:uma\\s+)?pessoas?|outras?\\s+pessoas?|acompanhantes?|alguem\\s+(?:mais|junto|vai|com)|tambem\\s+(?:vai|vao|vem|sera|serao|participa)|(?:vai|vao|vem)\\s+(?:\\w+\\s+){0,4}?(?:tambem|juntos?|juntas?|com\\s+(?:voce|vc))|(?:os|as|voces|vcs)\\s+(?:dois|duas|tres|quatro)|juntos|juntas|(?:seu|sua)\\s+${KIN})\\b`
);
const ASKS_ALONE = /\b(?:so|apenas|somente)\s+(?:(?:para|pra)\s+)?(?:voce|vc|uma\s+pessoa)\b|\bsozinh[ao]\b|\b(?:para|pra)\s+(?:uma|1)\s+pessoa\b/;
const ASKS_COUNT = /\bquant[oa]s\s+(?:pessoas|vao|sao|serao|vem)\b/;
/** Pergunta de outro assunto (visita anterior): o "não" dela não fala de quantas pessoas vão. */
const ASKS_VISIT = /\b(?:primeira\s+vez|antes|ja\s+(?:\w+\s+)?(?:veio|vieram|foi|foram|fez|fizeram|conhec\w+)|alguma\s+vez)\b/;

/** O que a pergunta pode trazer depois de "quem vai ser atendido": só o horário. "Primeiro", "com a Lívia", "do cadastro" são outra pergunta. */
const WHO_END = "(?=\\W*$|\\s+(?:(?:nesse|neste)\\s+(?:horario|dia)|nessa\\s+(?:hora|sessao|consulta)|hoje|amanha|(?:na\\s+|no\\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo))\\W*$)";
/** "Quem vai ser atendido?", "pra quem é o horário?": a resposta é a pessoa. "Por quem/com quem" é o profissional. */
const ASKS_WHO = new RegExp(
  `(?<!\\b(?:por|com)\\s+)\\bquem\\s+(?:vai|vem|sera|seria|eh)\\b(?:\\s+[a-z]+){0,2}?\\s+(?:atendid\\w*|(?:o|a)\\s+(?:paciente|cliente))${WHO_END}|\\b(?:pra|para)\\s+quem\\s+(?:eh|e|sera|seria|vai\\s+ser)(?:\\s+(?:o|a|esse|essa)\\s+(?:horario|atendimento|consulta|sessao|vaga))?${WHO_END}`
);
/** "É só para o seu filho (ou para mais alguém)?": a pergunta já nomeia uma pessoa só. "Só ela tem alergia?" não é isso. */
const SINGLE_NAMED = `(?:(?:(?:o|a)\\s+)?(?:seu|sua)\\s+${KIN}|ele|ela)`;
const ASKS_SINGLE = new RegExp(`\\b(?:so|apenas|somente)\\s+(?:(?:para|pra|pro)\\s+(?:o\\s+|a\\s+)?${SINGLE_NAMED}(?=\\W*$|\\s*,?\\s*ou\\b|\\s+(?:nesse|neste)\\s+horario\\b)|${SINGLE_NAMED}\\s+(?:que\\s+)?vai\\s+ser\\s+atendid\\w*${WHO_END})`);
/** Fala de gente, mas não de quem vai ser atendido: "uma só" e "só ela" respondem outra coisa. */
const ASKS_OTHER_TOPIC = /\b(?:alerg\w+|restric\w+|gestantes?|gravid\w+|pag(?:a|ar|am|arem|amento)|(?:mesma|qual|que)\s+sala|cadastro|contato|responsavel|primeir[oa](?!\s+vez)|pacientes?\s+nov[oa]s?)\b/;

type PartyQuestion = { others: boolean; alone: boolean; count: boolean; who: boolean; single: boolean; mixed: boolean };
/** A fala da IA/equipe pergunta quantas pessoas vão? `mixed` = há outra pergunta junto: "sim" e "não" soltos não provam nada. */
function partyQuestionOf(text: string): PartyQuestion | null {
  const asks = sentencesOf(text).filter((p) => p.includes("?")).map((p) => norm(withEh(p)));
  const about = asks.filter((p) => !ASKS_VISIT.test(p) && !ASKS_OTHER_TOPIC.test(p) && (ASKS_OTHERS.test(p) || ASKS_ALONE.test(p) || ASKS_COUNT.test(p) || ASKS_WHO.test(p) || ASKS_SINGLE.test(p)));
  if (about.length === 0) return null;
  const has = (re: RegExp) => about.some((p) => re.test(p));
  const single = has(ASKS_SINGLE);
  // em "só para o seu filho?", "seu filho" não é mais alguém
  const others = about.some((p) => ASKS_OTHERS.test(p.replace(ASKS_SINGLE, " ")));
  return { others, alone: single || has(ASKS_ALONE), count: has(ASKS_COUNT), who: has(ASKS_WHO), single, mixed: asks.length > about.length };
}

const SAYS_NO = /^\W*(?:nao|ninguem|nenhum[a]?|negativo)\b(?!\s+(?:sei|entendi)\b)/;
const SAYS_YES = /^\W*(?:sim|isso|vai|vao|vamos|claro|com certeza|exato|aham|uhum|ss?)\b/;
const NOT_ONLY_ME = /\bnao\s+(?:eh|e|sou|vai\s+ser|seria)\s+(?:so|apenas|somente)\b/;
const OTHER_SERVED = new RegExp(
  `\\b(?:ela|ele|elas|eles|(?:minha|meu)\\s+${KIN})\\s+(?:tambem\\b(?!\\s+nao\\b)|(?:vai|vao|quer|querem)\\s+(?:sim|fazer|participar|ser\\s+atendid\\w*))`
);

const WHO = `(?:(?:minha|meu)\\s+${KIN}|(?:minhas|meus)\\s+[a-z]+s)`;
/** Respondendo a uma oferta, "minha irmã vai também" ou "vou levar meu filho" já pede a pergunta, mesmo sem verbo de marcar. */
const SOMEONE_ALONG = new RegExp(
  `\\b${WHO}\\s+(?:tambem\\s+(?:vai|vao|vem|quer|querem)|(?:vai|vao|vem|quer|querem)\\s+(?:(?:ir|vir|fazer)\\s+)?(?:tambem|junto|comigo))\\b|\\b(?:vou\\s+levar|levo|levarei|vou\\s+com)\\s+(?:(?:a|o)\\s+)?${WHO}(?:\\s+(?:tambem|juntos?|juntas?|comigo))?\\s*(?=$|[.!,;\\n])`
);
/** "Às 15h, eu e a Lívia", "vamos eu e minha irmã": sem verbo de marcar a menção tem de fechar a oração ou seguir falando do horário. */
const ME_AND_OTHER = new RegExp(
  `\\beu\\s+e\\s+(?:(?:(?:a|o)\\s+)?(?:minha|meu)\\s+${KIN}|(?:a|o)\\s+(?!${NOT_PERSON}\\b)[a-z]{2,}|ela|ele)\\s*(?=$|[.!,;\\n]|(?:vamos|iremos|juntos?|juntas?|tambem|as|no|na|nesse|nessa|hoje|amanha|entao|mesmo|por\\s+favor)\\b)|\\b(?:(?:minha|meu)\\s+${KIN}|ela|ele|(?:a|o)\\s+(?!${NOT_PERSON}\\b)[a-z]{2,})\\s+e\\s+eu\\s*(?=$|[.!,;\\n]|vamos\\b)`
);
/** `groupEvidence` de quem está respondendo a uma oferta. */
function evidenceAtOffer(text: string): GroupEvidence | null {
  const n = norm(withEh(text));
  const found = groupEvidence(text);
  if (found === null && PAST.test(n)) {
    // o passado de uma frase não apaga a resposta dada em outra (mesma regra de `groupEvidence`)
    const said = sentencesOf(text).filter((p) => !PAST.test(norm(p))).map(evidenceAtOffer);
    return said.find((x) => x === "certo") ?? said.find((x) => x !== null) ?? null;
  }
  if (found !== null || ONLY_ME.test(n) || COMPANION_ONLY.test(n) || notServed(n)) return found;
  if (beneficiaryCount(n) >= 2 || PRA_MIM_N.test(n) || PRA_MIM_CAP.test(withEh(text))) return "certo";
  return SOMEONE_ALONG.test(n) || ME_AND_OTHER.test(n) ? "duvida" : null;
}

/** "Minha mãe também quer": mais uma pessoa DEPOIS de um grupo já dito. */
const JOINS = new RegExp(`\\b(?:minha|meu)\\s+(${KIN})\\s+(?:tambem\\s+(?:quer|vai|vem|gostaria)(?!\\s+(?:pagar|levar|buscar|ligar|falar|passar|ver|saber)\\b)|(?:quer|vai|vem)\\s+(?:(?:ir|vir|fazer)\\s+)?tambem)\\b`, "g");
const JOINS_PAIR = new RegExp(`\\b(?:minha|meu)\\s+(${KIN})\\s+e\\s+(?:minha|meu)\\s+(${KIN})\\s+tambem\\s+(?:querem|vao|vem)\\b`, "g");
/** Quantas pessoas NOVAS entram: a que a conversa já citou está na conta, e o número dito às claras vence a soma. */
function joining(text: string, earlier: string): number {
  const n = norm(withEh(text));
  if (notServed(n) || COMPANION_ONLY.test(n) || PAST.test(n) || GRUPO_COUNT.test(n) || COUNT_LOOSE.test(n) || PRA_N_PEOPLE.test(n)) return 0;
  return new Set([...n.matchAll(JOINS), ...[...n.matchAll(JOINS_PAIR)].flatMap((m) => [["", m[1]], ["", m[2]]])].map((m) => m[1]).filter((kin) => !new RegExp(`\\b${kin}\\b`).test(earlier))).size;
}
/** Só a pessoa, como resposta a "vai mais alguém?": "minha irmã", "sim, meu marido". */
const ANSWER_WHO = new RegExp(`^\\W*(?:(?:sim|vai|isso|so)\\W+)*(?:(?:a|o)\\s+)?${WHO}\\W*$`);
const ONE_OTHER = `(?:ele|ela|(?:o\\s+|a\\s+)?(?:minha|meu|nosso|nossa)\\s+${KIN})\\W*$`;
/** A outras perguntas ("mais alguém vai com você?"), "só ele" é quem vai junto: só vale com "só pra". */
const ANSWER_ONLY_FOR = new RegExp(`^\\W*(?:(?:nao|sim|eh|vai|ser|entao)\\W+)*(?:so|apenas|somente)\\s+(?:pra|para|pro)\\s+${ONE_OTHER}`);

/** Palavra depois de "só o/a" que não é gente: "só o primeiro", "só o das 10h", "só a massagem". */
const NOT_SOMEONE = `(?:${NOT_PERSON}|primeir[oa]|segund[oa]|ultim[oa]|outr[oa]|das|de|da|do|que|hora|preco|valor|pix|sinal|nome|corte|barba|cabelo|unha|massagem|consulta|sessao|aula|limpeza|avaliacao|retorno|servico|atendimento)`;
const CHILD = "(?:crianca|menin[oa]|bebe|garot[oa]|rapaz|moca)";
const SOLO_LEAD = "^(?:(?:ja\\s+(?:disse|falei|respondi)|como\\s+(?:eu\\s+)?(?:disse|falei)|nao|sim|isso|entao|olha|eh|era|seria|vai\\s+ser|quem\\s+vai(?:\\s+ser)?|vai|quero|queria|marca|marcar|pode\\s+marcar)\\s+)*";
const SOLO_TAIL = "(?:\\s+(?:mesm[oa]|so|apenas|sim|vai|que\\s+vai|por\\s+favor|de\\s+\\d+\\s+anos))*$";
const SOLO_COUNT = new RegExp(`${SOLO_LEAD}(?:(?:so|apenas|somente)\\s+)?(?:um|uma|1)(?:\\s+(?:pessoa|so|apenas|adult[oa]|${CHILD}))?${SOLO_TAIL}`);
const SOLO_WHO = new RegExp(`${SOLO_LEAD}((?:so|apenas|somente)\\s+)?(?:(?:pra|para|pro)\\s+)?(?:(ele|ela)|(?:(?:o|a)\\s+)?(minha|meu|nosso|nossa)\\s+(${KIN})(?:\\s+(?!${NOT_SOMEONE}\\b|que\\b|vai\\b|mesm|sim\\b|so\\b)[a-z]{3,})?|(?:(?:o|a)\\s+)?(${CHILD})|(o|a)\\s+(?!${NOT_SOMEONE}\\b)([a-z]{2,}))${SOLO_TAIL}`);
/** Nome próprio, com ou sem artigo ("Davi", "é o Davi mesmo"), lido no original: a maiúscula é o que o separa de "o primeiro". */
const SOLO_NAME = new RegExp(`(?<!\\p{L})(?:([oa])\\s+)?(?!${NOT_NAME}(?!\\p{L}))\\p{Lu}\\p{Ll}+(?:\\s+\\p{Lu}\\p{Ll}+)*`, "u");
/** Sinal de mais gente na resposta ("e a mãe", "mais eu", "também", "as crianças", "casal"): não é uma pessoa só. */
const MORE_THAN_ONE = new RegExp(
  `\\be\\s+(?:eu|mim|ele|ela|a|o|minha|meu|nosso|nossa|uma|um|outr[oa]|mais|pra|para|pro|\\d)\\b|\\bmais\\s+(?:eu|um|uma|alguem|a|o|minha|meu|ele|ela)\\b|\\bcom\\s+(?:a|o|minha|meu|ele|ela|mim)\\b|\\btambem\\b|\\bjunt[oa]s?\\b|\\b(?:todos|todas|todo\\s+mundo|familia|pessoal|galera|casal|gemeos|gemeas|a\\s+gente|nos|ambos|ambas|dupla|trio)\\b|\\b(?:os|as|meus|minhas|nossos|nossas)\\s+[a-z]+|\\beu\\b`
);
/** "A gente só acompanha", "eu só levo": quem fala não é atendido. A oração inteira sai antes da leitura. */
const ONLY_ESCORTS = /\bacompanh\w*|\b(?:so|apenas)\s+(?:vou\s+|vamos\s+)?(?:lev\w+|busc\w+|esper\w+)\b/;
/**
 * A resposta nomeia UMA pessoa e mais ninguém? Só vale quando a pergunta era sobre quem ou quantas vão ser atendidas. Oração que não fala de gente ("pode ser às 10h") não conta nem a favor nem contra.
 */
function namesOnePerson(raw: string): boolean {
  const clauses = withEh(raw)
    .split(/[,.;:!?\n]+/)
    .map((x) => x.trim())
    .filter((x) => x !== "" && !ONLY_ESCORTS.test(norm(x)))
    .map((x) => x.replace(/(?<!\p{L})eu\s+(?=(?:j[aá]|quero|queria|disse|falei|acho)(?!\p{L}))/giu, ""));
  const counts = new Set<string>();
  const kin = new Set<string>();
  const children = new Set<string>();
  const names = new Set<string>();
  const genders = new Set<string>();
  let pronoun = false;
  for (const clause of clauses) {
    const n = norm(clause).replace(/\s+/g, " ").replace(/\bpro\b/g, "para o").trim();
    if (MORE_THAN_ONE.test(n)) return false;
    const only = /\b(?:so|apenas|somente)\b/.test(n);
    if (SOLO_COUNT.test(n)) {
      counts.add(n);
      continue;
    }
    const who = SOLO_WHO.exec(n);
    const name = SOLO_NAME.exec(clause);
    if (who) {
      const [, , ele, owner, relative, child, article, word] = who;
      if (ele) pronoun = true;
      if (relative) kin.add(relative);
      if (child) children.add(child);
      if (word) {
        // minúscula ("só o davi") só com "só"; sem ele, "o davi" pode ser qualquer coisa
        if (!only && !name) continue;
        names.add(word);
      }
      const female = article ?? (owner ? (/^(?:minha|nossa)$/.test(owner) ? "a" : "o") : undefined);
      if (female) genders.add(female);
    } else if (name && new RegExp(`${SOLO_LEAD}(?:(?:so|apenas|somente)\\s+)?(?:(?:para\\s+o|para|pra)\\s+)?${norm(name[0]).replace(/[^a-z\s]/g, "")}${SOLO_TAIL}`).test(n)) {
      names.add(norm(name[0]));
      if (name[1]) genders.add(name[1]);
    }
  }
  // "o Davi, meu filho" é a mesma pessoa; "o Davi, a Lívia", "meu filho, minha filha" e "um adulto, uma criança" são duas
  if (counts.size > 1 || kin.size > 1 || children.size > 1 || names.size > 1 || genders.size > 1) return false;
  return counts.size + kin.size + children.size + names.size > 0 || pronoun;
}
const ANSWER_ONE = /^\W*(?:uma|um)(?:\s+(?:so|mesmo|pessoa))+\W*$/;

/** "Eu mesma", "pra mim", "pode marcar pra mim": como resposta à pergunta de quantas pessoas, é só ele. */
const ANSWER_ME = /^\W*(?:(?:sim|isso|so|nao|eh|sou)\W+)*(?:eu\s+mesm[oa]|eu(?=\W*$))\b(?!\s*,?\s*e\b)/;
const FOR_ME = /(?:^\W*(?:(?:sim|isso|so|nao)\W+)*|\b(?:marca|marcar|marque|agenda|agendar|agende|reserva|reservar|registra|registrar|ser|eh)\s+)(?:pra|para)\s+mim\b(?!\s*,?\s*(?:e|mais|com)\b)(?!\s*,\s*(?:pra|para|pro|minha|meu)\b)/;

const sizeIn = (text: string): number | true => {
  const n = groupCountAnswer(text);
  const plain = norm(withEh(text));
  const listed = beneficiaryCount(plain);
  if (listed >= 2) return listed;
  if (typeof n === "number") return n;
  const services = COUNT_SERVICES.exec(plain);
  if (services) return COUNT_WORD[services[1]] ?? Number(services[1]);
  if (ME_AND_KIN_TOGETHER.test(plain)) return 2;
  const m = /\b(?:para|pra|somos|sao|em)\s+(?:nos\s+)?(duas|dois|tres|quatro|cinco|seis|[2-9])\b/.exec(plain);
  return m ? (COUNT_WORD[m[1]] ?? Number(m[1])) : true;
};

/** A recusa mandou perguntar com outras palavras: "não" nega o grupo; "eu mesma" e "pra mim", só se a fala da IA era sobre quem vai. */
function saidOnlyMe(text: string, asked: string): boolean {
  const n = norm(withEh(text));
  const q = norm(withEh(asked));
  const aboutPeople = ASKS_OTHERS.test(q) || ASKS_ALONE.test(q) || ASKS_COUNT.test(q);
  return ANSWER_ALONE.test(n) || (aboutPeople && evidenceAtOffer(text) === null && (ANSWER_ME.test(n) || FOR_ME.test(n)));
}

/** Resposta do cliente à pergunta de quantas pessoas. `undefined` = não respondeu nada sobre isso. */
function partyAnswer(raw: string, clean: string, q: PartyQuestion): number | boolean | undefined {
  const n = norm(withEh(raw));
  const onlyAlone = q.alone && !q.others && !q.count;
  const no = SAYS_NO.test(n);
  if (NOT_ALONE.test(n) || (onlyAlone && NOT_ONLY_ME.test(n))) return true;
  if (saysAloneNow(raw) || ANSWER_ONE.test(n) || ANSWER_ONLY_FOR.test(n)) return false;
  const count = groupCountAnswer(raw);
  if (typeof count === "number" && count >= 2) return count;
  if ((q.count || q.who || q.single) && !q.mixed && groupEvidence(raw) !== "certo" && namesOnePerson(raw)) return false; // com outra pergunta junto, "só ela" pode ser a resposta dela
  if (count === "grupo" && !no) return true;
  const evidence = evidenceAtOffer(q.count ? raw : clean);
  if (evidence === "certo") return sizeIn(raw);
  if (OTHER_SERVED.test(n) && !notServed(n)) return true;
  if (evidence === null && !ANSWER_WHO.test(n) && !q.mixed && (ANSWER_ME.test(n) || FOR_ME.test(n))) return false;
  if (no && q.who && !q.count && !q.alone && !q.others) return undefined; // "não" não responde "quem vai?"
  if (no) return q.mixed && ANSWER_ALONE.test(n) ? undefined : onlyAlone;
  if (evidence === "duvida" || (q.others && ANSWER_WHO.test(n))) return true; // perguntado se vai mais alguém, disse quem vai
  if (!q.mixed && SAYS_YES.test(n) && q.others !== q.alone) return q.others;
  return undefined;
}

/**
 * Lê a conversa (desde a última reserva: o chamador corta) e devolve o que vale AGORA sobre quantas pessoas vão. Cada leva de mensagens do
 * cliente atualiza o anterior: dizer grupo ou dizer que é só ele vale até ele mesmo mudar. Depois da pergunta de quantas pessoas vão, só a
 * resposta conta; a DÚVIDA rende uma pergunta só (qualquer resposta que não traga outra pessoa a encerra), o grupo dito com certeza só sai com
 * uma resposta que o negue. `asked` = uma recusa já mandou perguntar: vale mesmo que a pergunta da IA use outras palavras.
 */
export function partySignalOf(history: ReadonlyArray<{ de: string; texto: string }>, opts: { offerHours?: readonly number[]; asked?: boolean } = {}): PartySignal {
  let now: PartySignal = undefined;
  let spoken: string[] = [];
  /** Tudo o que já foi dito antes da leva em leitura (normalizado): quem já foi citado não entra duas vezes na conta. */
  let earlier = "";
  for (let i = 0; i < history.length; ) {
    if (history[i].de !== "cliente") {
      spoken.push(bareText(history[i++].texto));
      continue;
    }
    const burst: string[] = [];
    while (i < history.length && history[i].de === "cliente") burst.push(bareText(history[i++].texto));
    const clean = burst.map((x) => withoutOfferHour(x, opts.offerHours ?? []));
    const asked = spoken.join("\n");
    spoken = [];
    const before = `${earlier}\n${norm(asked)}`;
    earlier = `${before}\n${norm(burst.join("\n"))}`;
    const open: boolean = now === "duvida" || now === "casal";
    const q = partyQuestionOf(asked);
    if (q) {
      const answer = partyAnswer(burst.join("\n"), clean.join("\n"), q);
      if (answer !== undefined) now = answer;
      else if (open) now = undefined;
      continue;
    }
    if (opts.asked && asked && now !== undefined && now !== false) {
      // A recusa mandou perguntar e a IA usou outras palavras: "não" seco (fora da pergunta de visita) nega; a dúvida acaba de qualquer jeito.
      if (asked.includes("?") && !ASKS_VISIT.test(norm(asked)) && saidOnlyMe(burst.join(" "), asked)) now = false;
      else if (open) now = undefined;
    }
    const stated: boolean = typeof now === "number" || now === true;
    const more: number = stated ? joining(clean.join("\n"), before) : 0;
    if (more > 0 && !clean.some(saysAloneNow)) {
      now = (typeof now === "number" ? now : 2) + more;
      continue;
    }
    let found = false;
    for (const text of [...clean, ...(clean.length > 1 ? [clean.join("\n")] : [])]) {
      if (found && text === clean.join("\n")) break; // a leva junta só serve quando nenhuma mensagem, sozinha, disse nada
      // "Uma" e "1" soltos só contam gente quando a pergunta era essa (acima): aqui são a hora ou a opção
      if (/^\W*(?:so\s+)?(?:1|uma)\W*$/.test(norm(text))) continue;
      if (saysAloneNow(text)) {
        now = false;
        found = true;
        continue;
      }
      const evidence = evidenceAtOffer(text);
      if (evidence === null) continue;
      found = true;
      if (evidence === "certo") now = sizeIn(text);
      // grupo já dito continua valendo; o indício não o rebaixa, nem reabre a dúvida que a resposta acabou de encerrar
      else if (now === false || now === undefined) now = opts.asked && open ? undefined : evidence;
    }
  }
  return now;
}

const PERIOD_ONLY =
  /^(?:(?:oi|ola|sim|ok|entao|pode|ser|seria|prefiro|quero|queria|melhor|acho|que|eh|so|para|pra|pela|na|no|parte|periodo|turno|a|de|da)\s+)*(manha|tarde|noite|tardinha)(?:\s+(?:eh|seria|fica|melhor|perfeito|otimo|bom|por|favor|pfv|entao|mesmo|obrigad[oa]|pra|para|mim|pode|ser))*$/;
/** Resposta a "já veio aqui?", que costuma vir junto: não escolhe horário. */
const CAME_BEFORE = /^(?:(?:sim|nao)\s*)?(?:(?:eu\s+)?ja\s+(?:sou|fui|vim|fiz|conheco)(?:\s+[a-z]+){0,4}|(?:eu\s+)?nunca\s+(?:fui|vim|fiz)(?:\s+[a-z]+){0,3}|(?:eh\s+)?(?:a\s+)?(?:minha\s+)?primeira\s+vez|sou\s+(?:cliente|paciente|nov[oa])(?:\s+[a-z]+){0,2}|sim|nao)$/;
const PICKS = /\b(?:primeir[oa](?!\s+vez)|segund[oa]|ultim[oa]|qualquer|esse|essa|aquele|horario|hora)\b/;
const periodOf = (texts: readonly string[]): "manha" | "tarde" | "noite" | undefined => {
  const plain = (x: string) => norm(withEh(x)).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const all = texts.map(bareText);
  const pieces = all.flatMap((x) => x.split(/[\n.!?;,]+/)).map(plain).filter((x) => x !== "");
  const rest = pieces.filter((x) => !CAME_BEFORE.test(x) || PICKS.test(x));
  const word = (PERIOD_ONLY.exec(plain(all.join(" "))) ?? PERIOD_ONLY.exec(rest.join(" ")))?.[1];
  return word === undefined ? undefined : word === "manha" || word === "noite" ? word : "tarde";
};
/**
 * O cliente respondeu SÓ o turno ("Tarde")? Com mais de um horário ofertado nele, reservar o primeiro é escolher por ele. Se a resposta
 * anterior já tinha sido só o turno, a pergunta já foi feita: `undefined`, para não virar laço.
 */
export function periodOnlyAnswer(history: ReadonlyArray<{ de: string; texto: string }>): "manha" | "tarde" | "noite" | undefined {
  const bursts: string[][] = [];
  history.forEach((m, i) => {
    if (m.de !== "cliente") return;
    if (i > 0 && history[i - 1].de === "cliente") bursts.at(-1)!.push(m.texto);
    else bursts.push([m.texto]);
  });
  if (history.at(-1)?.de !== "cliente" || (bursts.length > 1 && periodOf(bursts.at(-2)!) !== undefined)) return undefined;
  return periodOf(bursts.at(-1)!);
}

/** O cliente citou um serviço que NÃO é o do agendamento que já tem? (tem corte marcado e pede horário de barba: não é remarcar.) */
export function mentionsOtherService(text: string, services: readonly string[], upcomingServices: readonly string[]): boolean {
  const n = norm(text);
  const mine = new Set(upcomingServices.map((x) => norm(x)));
  return services.map((x) => norm(x)).some((sv) => sv.length >= 3 && !mine.has(sv) && n.includes(sv));
}

/** Só remarcar/cancelar: é o que a busca de horários recusa (a equipe cuida; a IA não oferece horário novo). */
export function isChangeIntent(intent: CustomerIntent | null): intent is "remarcar" | "cancelar" {
  return intent === "remarcar" || intent === "cancelar";
}

/** As mensagens do cliente depois da última fala da IA/equipe (o "turno" do cliente), juntas. */
export function customerTail(history: ReadonlyArray<{ de: string; texto: string }>): string {
  const parts: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].de !== "cliente") break;
    parts.unshift(history[i].texto);
  }
  return parts.join(" ").slice(0, 800);
}

// ---------------------------------------------------------------------------
// B3: confirmação do cancelamento (defesa determinística por trás da decisão do modelo)
// ---------------------------------------------------------------------------

/**
 * LISTA BRANCA FECHADA (re-revisão do PR #231): o texto INTEIRO da resposta, normalizado, tem de ser uma destas afirmações curtas. Lógica
 * invertida: tudo o que não está aqui NÃO é sim ("manter, sim", "pode manter", "vou sim", "quero remarcar", "ok obrigado"…).
 */
const CANCEL_YES = new Set([
  "sim",
  "s",
  "ss",
  "sim pode",
  "sim pode cancelar",
  "pode cancelar",
  "pode sim",
  "cancela",
  "cancelar",
  "pode cancelar sim",
  "quero cancelar",
  "sim quero cancelar",
  "confirmo",
  "confirmo o cancelamento",
  "isso",
  "isso mesmo",
  "isso sim",
  "sim por favor",
  "pode",
  // acabamento do PR #231 (variantes seguras)
  "sim cancela",
  "cancela sim",
  "sim cancele",
  "cancele",
  "sim confirmo",
  "sim sim",
  "sim quero",
]);
/** Só quando a intenção pendente é DESISTIR de um pedido ("desisto" de um horário marcado não é pedido de cancelamento claro). */
const WITHDRAW_YES = new Set(["desisto", "sim desisto"]);
/** Cortesia que pode vir DEPOIS da afirmação (nunca sozinha). Mais longas primeiro. */
const COURTESY = ["ta bom", "por favor", "obrigado", "obrigada", "valeu", "ok", "ta"];
/** Teto de palavras da resposta inteira (afirmação + cortesia). */
const CANCEL_ANSWER_MAX_WORDS = 6;
/** Só para escolher a mensagem ao modelo (o veredito "não é sim" vale igual): negativa ou vontade de manter/trocar. */
const ANSWER_NO = /\b(?:nao|n|nem|nunca|negativo|manter|mantem|mantenha|continua|continuar|deixa|deixar|remarc\w*|troc\w*|mud\w*|vou|ir|comparecer)\b/;

export type CancelConfirmAnswer = "sim" | "nao" | "vago";

/** Minúsculas, sem acento, sem pontuação nem emoji (o `?` fica: pergunta de volta nunca é sim), espaços únicos. */
function normalizeAnswer(text: string): string {
  return norm(text)
    .replace(/[^a-z0-9?\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * O que o cliente respondeu à pergunta de confirmação do cancelamento (as mensagens dele DEPOIS da pergunta, concatenadas). Só "sim" quando o
 * texto inteiro é uma afirmação da lista branca, seguida no máximo de cortesia, em até 6 palavras, sem `?` nem número. Qualquer outra coisa
 * NÃO cancela ("nao" quando há negativa/vontade de manter ou trocar; "vago" no resto, inclusive cortesia sozinha e áudio sem texto).
 */
export function cancelConfirmAnswer(text: string, kind: "cancel" | "withdraw" = "cancel"): CancelConfirmAnswer {
  const isYes = (x: string) => CANCEL_YES.has(x) || (kind === "withdraw" && WITHDRAW_YES.has(x));
  const n = normalizeAnswer(text);
  if (n.length === 0) return "vago";
  if (n.includes("?") || /\d/.test(n)) return ANSWER_NO.test(n) ? "nao" : "vago";
  const words = n.split(" ");
  if (words.length <= CANCEL_ANSWER_MAX_WORDS) {
    let rest = ` ${n} `;
    // tira a cortesia do FIM, quantas vierem ("pode cancelar, obrigada", "sim por favor, valeu")
    for (let changed = true; changed; ) {
      changed = false;
      for (const c of COURTESY) {
        if (rest.endsWith(` ${c} `) && rest.trim() !== c) {
          rest = rest.slice(0, rest.length - c.length - 1);
          changed = true;
        }
      }
    }
    const core = rest.trim();
    if (isYes(core) || isYes(n)) return "sim";
  }
  return ANSWER_NO.test(n) ? "nao" : "vago";
}

// ---------------------------------------------------------------------------
// Bloco 3: o cliente confirma presença respondendo ao lembrete (determinístico, sem modelo)
// ---------------------------------------------------------------------------

/**
 * LISTA BRANCA FECHADA da resposta "confirmo presença" ao lembrete que terminou com a pergunta canônica (`PRESENCE_PROMPT`). Mesma lógica
 * invertida do cancelamento: o texto INTEIRO, normalizado, tem de ser uma destas afirmações (mais cortesia no fim). "vou" sozinho, "ok",
 * "beleza", "👍", "acho que sim" e qualquer frase com ressalva NÃO confirmam (seguem para a IA ou para a equipe como antes).
 */
const PRESENCE_YES = new Set([
  "sim",
  "s",
  "ss",
  "sim sim",
  "confirmo",
  "sim confirmo",
  "confirmo sim",
  "confirmado",
  "confirmada",
  "confirmo presenca",
  "confirmo a presenca",
  "confirmo minha presenca",
  "sim confirmo presenca",
  "sim confirmo a presenca",
  "presenca confirmada",
  "vou sim",
  "sim vou",
  "sim eu vou",
  "eu vou",
  "estarei la",
  "sim estarei la",
  "estarei la sim",
  "com certeza",
  "sim com certeza",
  "pode confirmar",
  "pode confirmar sim",
  "sim pode confirmar",
  // Rodada de acertos, item 5: afirmações INEQUÍVOCAS de que vem, ditas de outro jeito. "👍" segue FORA: no WhatsApp é o "ok/recebi"
  // genérico (lido como ciência do lembrete, não compromisso de vir) e foi excluído de propósito no #251; "claro" e "vou" sozinhos também.
  "estarei ai",
  "estarei presente",
  "sim estarei",
  "estarei sim",
  "sim estarei presente",
  "vou estar la",
  "vou estar ai",
  "vou estar la sim",
  "sim vou estar la",
  "pode contar comigo",
  "sim pode contar comigo",
  "confirmadissimo",
  "confirmadissima",
  "sim confirmado",
  "sim confirmada",
  "confirmado sim",
  "confirmada sim",
  "claro que sim",
  "sim claro",
  "claro que vou",
]);
/** Cortesia que pode vir DEPOIS da afirmação (nunca sozinha). Mais longas primeiro. */
const PRESENCE_COURTESY = ["ate amanha", "ate mais", "ate la", "ta bom", "por favor", "obrigado", "obrigada", "brigado", "brigada", "valeu", "ok", "ta"];
const PRESENCE_ANSWER_MAX_WORDS = 6;

/**
 * O cliente confirmou presença com a resposta INTEIRA (lista branca fechada + cortesia no fim, até 6 palavras, sem `?` nem número)?
 * PURO. Só a resposta ao lembrete com a pergunta canônica é avaliada (o contexto é decidido em `lib/schedReminderOps.ts`). Negativas,
 * "não vou", "cancela" e qualquer outra coisa = `false`: nada é cancelado aqui, a mensagem segue o fluxo normal.
 */
export function presenceConfirmAnswer(text: string): boolean {
  if (typeof text !== "string") return false;
  const n = normalizeAnswer(text);
  if (n.length === 0 || n.includes("?") || /\d/.test(n)) return false;
  if (n.split(" ").length > PRESENCE_ANSWER_MAX_WORDS) return false;
  let rest = ` ${n} `;
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of PRESENCE_COURTESY) {
      if (rest.endsWith(` ${c} `) && rest.trim() !== c) {
        rest = rest.slice(0, rest.length - c.length - 1);
        changed = true;
      }
    }
  }
  return PRESENCE_YES.has(rest.trim());
}
