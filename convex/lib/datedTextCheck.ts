/**
 * CONFERÊNCIA DE DATAS em texto livre escrito pelo Copiloto (puro: sem ctx, sem
 * `Date.now()`; quem chama passa o `now` e o fuso da org).
 *
 * O modelo escreve à mão datas que serão lidas semanas depois ("sábado,
 * 02/01/2026" quando o certo era 2027). Este módulo CLASSIFICA; nunca recusa.
 * Passe só o texto NOVO, não o conhecimento inteiro.
 *
 * SAÍDA de `checkDatedText`:
 *  - `findings`: um achado por problema, já sem repetição, na ordem do texto.
 *      `severity: "devolver"` = devolver ao modelo na primeira tentativa do
 *      turno (`buildDateReviewMessage`); depois disso, criar o cartão com
 *      `message` como aviso.
 *      `severity: "avisar"` = só a linha de aviso (`message`) no cartão.
 *  - `lines`: uma linha neutra por data reconhecida, inclusive as sem ano
 *      (resolvidas): "31/12/2026 · quinta-feira · daqui a 4 dias". Sem
 *      julgamento: um "✓" validaria também data com o ano errado.
 *
 * PARA QUEM LIGA:
 *  - o teto é de UMA devolução por turno, qualquer que seja o resultado da
 *    segunda conferência;
 *  - `excerpt` vem do texto em Unicode NFC. Para achá-lo no original, normalize o
 *    original também (`text.normalize("NFC")`).
 *
 * DECISÕES (falso alarme é o risco principal; na dúvida, silêncio):
 *  - dia/mês que não existe (31/02, 31/04, 29/02 fora de ano bissexto) só avisa, e não entra em `lines`;
 *  - uma data gera no máximo UM achado: dia da semana errado > fim de intervalo
 *    antes do início > passada > sem ano;
 *  - intervalo ("24/12 a 02/01") se resolve pela ponta FINAL: o fim é a próxima
 *    ocorrência e o início, a anterior mais próxima dele. Lista (vírgula, "e") não;
 *  - `DD/MM` só é data com palavra de data ao lado; o que parece fração ou nota
 *    ("3/4", "10/10") exige "dia" ou dia da semana encostado; "24/7" exige "dia";
 *    "sáb 9/12" que não cai num sábado é horário, não data;
 *  - o ano escrito vale para a outra ponta do intervalo ou da lista ("de 28/12 a
 *    02/01/2027") e para a mesma data repetida no texto;
 *  - regra recorrente ("todo 25/12", feriado nacional fixo em "não abrimos em" ou
 *    "feriados") some por completo: nem achado, nem linha;
 *  - início de vigência, fato consumado ("mudamos em", "antes de") e começo de
 *    intervalo ainda em curso: data passada só avisa;
 *  - "hoje" depois de "se", "quando", "caso" ou "quem" é o dia do cliente: só avisa;
 *  - `es` e `en`: só data com ano de 4 dígitos ou ISO, e nenhuma palavra
 *    relativa; em inglês, `01/02/2027` é ambíguo e fica em silêncio.
 *
 * As buscas são por regex sobre janelas curtas e de tamanho fixo em volta de
 * cada data, para o custo ser linear no tamanho do texto.
 */
import { safeTimezone } from "./promptDateTime";
import { addLocalDays, diffLocalDays, isValidLocalDate, type LocalDate, localDateOf, weekdayOf } from "./schedTime";

export type DateCheckLocale = "pt-BR" | "es" | "en";
export type DateFindingType =
  | "weekday_mismatch"
  | "inverted_range"
  | "past_date"
  | "missing_year"
  | "relative_word"
  | "impossible_date";
export type DateFindingSeverity = "devolver" | "avisar";

export type DateFinding = {
  type: DateFindingType;
  severity: DateFindingSeverity;
  /** Trecho como está no texto. */
  excerpt: string;
  /** Chave estável: a mesma para o mesmo problema escrito de outro jeito. */
  key: string;
  /** Frase pronta em português, sem instrução ao modelo (serve de aviso no cartão). */
  message: string;
  /** Data a que o achado se refere (a escrita, ou a resolvida quando falta o ano). `null` em `relative_word` e `impossible_date`. */
  date: LocalDate | null;
  /** Correção proposta; `label` em DD/MM/AAAA. */
  suggestion: { date: LocalDate; label: string } | null;
  /** Dia da semana real de `date` (0 = domingo). Só em `weekday_mismatch`. */
  actualWeekday?: number;
  /** Só em `relative_word`: há uma data na mesma frase. */
  nearDate?: boolean;
};

export type DateLine = {
  date: LocalDate;
  /** "31/12/2026 · quinta-feira · daqui a 4 dias" */
  label: string;
  /** 0 = domingo. */
  weekday: number;
  /** Dias de calendário no fuso da org (negativo = passado). */
  days: number;
};

export type DatedTextCheck = { findings: DateFinding[]; lines: DateLine[] };

/** "Recente": cerca de 13 meses. Mais velho que isso é história ("fundada em 10/03/2019"). */
const PAST_RECENT_DAYS = 396;
/** Data sem ano que caiu há até tantos dias: a mensagem lembra que pode ser dela que o texto fala. */
const JUST_PASSED_DAYS = 30;
/** Distância máxima, na mesma frase, para "hoje" contar como perto de uma data. */
const NEAR_DATE_CHARS = 120;
const CONTEXT_CHARS = 80;
const SENTENCE_CHARS = 200;
const MAX_MESSAGE_ITEMS = 10;

const WEEKDAY_NAMES = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

// ── Vocabulário (sempre sobre o texto dobrado: minúsculo e sem acento) ──────

const PT_MONTHS = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const ES_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const WEEKDAYS = new Map<string, { day: number; lang: "pt" | "es" | "en" }>();
for (const [lang, names] of [
  ["es", ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"]],
  ["en", ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]],
  ["pt", ["dom", "seg", "ter", "qua", "qui", "sex", "sab"]],
  ["pt", ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"]],
] as const) {
  names.forEach((name, day) => WEEKDAYS.set(name, { day, lang }));
}

/** Espaço que não quebra linha. */
const S = "[^\\S\\n]";
const WD = `(?:(?:segunda|terca|quarta|quinta|sexta)(?:(?:-|${S})feira)?|[2-6][ªa]\\.?(?:-|${S})?feira|${[...WEEKDAYS.keys()]
  .filter((n) => !/^(?:segunda|terca|quarta|quinta|sexta)$/.test(n))
  .sort((a, b) => b.length - a.length)
  .join("|")})`;
const B = "(?<![a-z0-9])"; // começo de palavra
const E = "(?![a-z0-9])"; // fim de palavra

/** Dia da semana logo ANTES da data: "sábado, 02/01", "sábado dia 02/01", "sáb. (02/01". */
const WEEKDAY_BEFORE = new RegExp(
  `(?<![a-z0-9-])(${WD})(?![a-z0-9])(\\.?)${S}{0,6}[,(:–—-]?${S}{0,6}(?:(?:que vem|agora|proxim[oa])${S}{0,3}[,(]?${S}{0,3})?(?:(?:n?o|em|el)${S}{1,3})?(?:dia${S}{1,3})?$`,
);
/** Dia da semana logo DEPOIS: "02/01 sábado", "02/01 (sábado)", "02/01 é sábado". */
const WEEKDAY_AFTER = new RegExp(
  `^(${S}{0,6}([,(:–—-]?)${S}{0,6}((?:(?:e|cai|caira|sera|foi|um|uma|num|numa|em|es|is)${S}{1,3}){0,3}))(${WD})${E}`,
);
/** "toda sexta", "segunda a sexta", "quinta e sexta": o dia não é o da data ao lado. */
const WEEKDAY_NOT_SINGLE_BEFORE = new RegExp(
  `(?:${B}(?:tod[oa]s?(?:${S}+[oa]s?)?|cada|every)|${B}${WD}s?${S}*(?:[,/–-]|${B}(?:e|a|ate|ou|y|and|to)${E}))${S}*(?:(?:a|o|de|na|no)${S}+)?$`,
);
const WEEKDAY_NOT_SINGLE_AFTER = new RegExp(
  `^${S}*(?:[,/–-]|(?:e|a|ate|ou|y|and|to)${E})${S}*(?:(?:a|o|de|na|no)${S}+)?${WD}s?${E}`,
);
/** "segunda parcela", "primeira …, segunda …": ordinal, não dia da semana. */
const ORDINAL_NOUN_AFTER = /^\s+(?:parcela|prestacao|mensalidade|cobranca|turma|etapa|fase|aula|sessao|dose|edicao|lote|via|chamada|vez|semana|unidade|opcao|filial|loja)/;
const ORDINAL_CONTEXT = new RegExp(`${B}(?:primeira|terceira|parcelas?)${E}`);
/** Depois de "02/01/2026, sábado": o que mostra que o dia fecha a data, em vez de abrir outra ideia. */
const WEEKDAY_CLOSES_DATE = /^\s*(?:$|[,.;:!?)–-]|e\s|as\s+\d|(?:de|pela|a)\s+(?:manha|tarde|noite)(?![a-z]))/;

const NEAR_WORDS = [
  "dias?", "datas?", "volt[a-z]*", "retorn[a-z]*", "retom[a-z]*", "reab[er][a-z]*", "viaj[a-z]*", "viagem",
  "nao\\s+(?:atend|abr|funcion|trabalh)[a-z]*", "sem\\s+(?:atendimento|expediente)", "fechad[oa]s?", "fecha(?:mos|r|ra|remos|rao|m)?",
  "feriados?", "recesso", "ferias", "folga", "venc[a-z]*", "validade", "valid[oa]s?", "prazo", "hoje", "amanha", "ontem",
  ...PT_MONTHS,
].join("|");
const CUE_DIRECT = new RegExp(`${B}(?:dias?|datas?|volt[a-z]*|retorn[a-z]*|reab[er][a-z]*):?\\s*\\(?$`);
const CUE_NEAR = new RegExp(`${B}(?:${NEAR_WORDS})(?:[^a-z0-9]+[a-z0-9]+){0,3}[^a-z0-9]*$`);
const CUE_HEADER = new RegExp(`${B}(?:${NEAR_WORDS})${E}`);
const CUE_WEAK = new RegExp(`${B}(?:em|no|ate|a partir d[eo]|desde|para)(?:\\s+os?)?\\s+$`);
const CUE_RANGE_START = new RegExp(`${B}(?:de|do|entre)\\s+$`);
const CUE_AFTER = /^[\s,:–-]*(?:[a-z]+\s+){0,2}(?:fechad|fecha|feriado|recesso|nao\s+(?:atend|abr|funcion|hav)|volt|retorn|estar|ate\s+(?:as|\d)|a partir das|[ad]as\s+\d)/;
const NOT_DATE_BEFORE = new RegExp(
  `(?:[$€#]|${B}(?:notas?|avaliacao|versao|parcelas?|tamanho|medida|pressao(?:\\s+(?:ate|de|em))?|apto|apartamento|sala|lote|bloco|casa|n[º°o]|numero|paginas?|capitulo|artigo|art|lei|processo|contrato|pedido|protocolo|placar|conta|agencia|codigo|turmas?|quadra|km|escala))\\.?\\s*$`,
);
const NOT_DATE_AFTER = /^\s*(?:%|x(?![a-z])|(?:de\s+)?(?:parcelas?|vezes|porc(?:ao|oes)|xicaras?|colher(?:es)?|copos?|litros?|kg|ml|gramas?|cm|metros?|polegadas?|pontos?|estrelas|anos|meses|dias|horas|minutos|pessoas|unidades|alunos|clientes|criancas)(?![a-z])|(?:e|,)\s*\d{1,2}\/(?:1[3-9]|2[0-4])(?!\d))/;
/** "10/11 das turmas" é proporção; "02/01 de férias" é data. */
const PROPORTION_AFTER = /^\s*d[oae]s?\s+(?!(?:manha|tarde|noite|ferias|recesso|folga)(?![a-z]))[a-z]/;
const VERSION_BEFORE = new RegExp(`(?:[$€]|${B}(?:versao|version|v))\\.?\\s*$`);
/** "Rua 7 de Setembro", "na 25 de Março", "Loja 25 de Março". O verbo no meio ("escola fecha 31 de…") desfaz o nome. */
const ADDRESS_BEFORE = new RegExp(
  `(?:${B}(?:rua|r|avenida|av|praca|travessa|alameda|rodovia|largo|bairro|vila|jardim|escola|colegio|hospital|edificio|shopping|ponte|viaduto|metro|estacao)\\.?(?:\\s+(?!(?:fech|volt|retorn|reab|abr|atend|funcion|estar|em|dia|ate|no)(?:[a-z]*)${E})[a-z]+){0,2}|${B}(?:unidade|galeria|clinica|loja|endereco:?)|${B}(?:[nd]a|com\\s+a))\\s+$`,
);

/** "31/12 do ano que vem": o ano está dito, só não está escrito. */
const NEXT_YEAR_AFTER = new RegExp(`^${S}{1,3}(?:do${S}{1,3}(?:ano${S}{1,3}que${S}{1,3}vem|proximo${S}{1,3}ano)|deste${S}{1,3}ano)${E}`);

const RECURRING_BEFORE = new RegExp(`${B}(?:todo|todos\\s+os|cada)\\s+(?:dias?\\s+)?$`);
const OPENING = "(?:fech|abr|atend|funcion)[a-z]*";
const RECURRING_SENTENCE = new RegExp(
  `${B}(?:todo ano|todos os anos|cada ano|anualmente|ano todo|ano inteiro|sempre\\s+(?!(?:que${E}|avis|inform|dig|diz|respond|confirm|pergunt|lembr|fal|orient|expli|peca|pedir))(?:[a-z]+\\s+)?${OPENING}|${OPENING}\\s+sempre|sempre(?=\\s*(?:[.;,!]|$)))${E}`,
);
/** Feriados nacionais de data fixa: "não abrimos em 25/12" vale todo ano. */
const FIXED_HOLIDAYS = new Set(["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"]);
const HOLIDAY_RULE = new RegExp(`${B}(?:feriados?${E}|nao\\s+(?:abr|atend|funcion))`);
/** O que mostra que se fala de UMA ocorrência, não da regra de todo ano. */
const ONE_OFF = new RegExp(`${B}(?:volt|retorn|reab|lotad|agenda|nest[ea]|est[ea]${E}|hoje${E}|amanha${E}|proxim)`);
/** Começo de vigência ou fato consumado: a data passada está certa. */
const START_BEFORE = new RegExp(
  `${B}(?:a\\s+partir\\s+d(?:el|[eoa]s?)|desde|(?:inaugurad|fundad|criad|nascid|publicad|assinad|atualizad)[oa]s?|nasceu|abriu|abrimos|lei|decreto|resolucao|portaria|from|since|starting|effective|as of)${E}(?:[^a-z0-9]+[a-z]+){0,3}[^a-z0-9]*$`,
);
const DONE = "(?:(?:inaugurad|fundad|criad|nascid|entregue|lancad|reajustad|assinad|publicad)[a-z]*|nasceu|abriu|mudamos|mudou)";
const DONE_NEAR = new RegExp(`${B}${DONE}(?:[^a-z0-9]+[a-z]+){0,3}[^a-z0-9]*$`);
/** Fato passado em qualquer ponto entre a data anterior (ou o começo da frase) e esta. */
const PAST_FACT_BEFORE = new RegExp(
  `${B}(?:${DONE}|mudaram|mudanca|abert[oa]s?|vigentes?|vigencia|em\\s+vigor|antes\\s+d[eoa]|(?:acab|termin|encerr|comec|aument|pass)(?:ou|aram)|encerrad[oa]s?|fechou|fecharam|foi|foram|compr(?:as|ou|aram|ad[oa]s?)|feit[oa]s?)${E}`,
);
const PAST_FACT_AFTER = /^(?:\s*em\s+diante|[^.\d]{0,20}(?<![a-z])(?:acabou|terminou|encerrou|nao\s+vale\s+mais))(?![a-z])/;
const CONDITIONAL_BEFORE = /(?<![a-z0-9-])(?:se|quando|caso|quem)(?![a-z0-9-])/;

/** O que pode haver entre duas datas da mesma lista ou intervalo. */
const LIST_LINK = /^\s*(?:,\s*e|[,–—-]|(?:e|a|ate|ao|ou|y|al|and|to|through)(?![a-z]))\s*(?:o\s+)?(?:(?:no\s+)?dias?\s+)?$/;
/** Intervalo: "24/12 a 02/01", "quinta, 24/12 a sábado, 02/01". Sem quebra de linha: "\n- " é item de lista. */
const RANGE_LINK = new RegExp(
  `^(?:${S}{0,3}[,(]?${S}{0,3}${WD}\\)?)?${S}{0,3}(?:[–—-]|(?:a|ate|ao|al|to|through)(?![a-z]))${S}{0,3}(?:o${S}{1,3})?(?:dia${S}{1,3})?(?:${WD}${S}{0,3}[,(]?${S}{0,3}(?:dia${S}{1,3})?)?$`,
);
const BETWEEN_BEFORE = new RegExp(`${B}entre\\s+(?:os?\\s+)?(?:dias?\\s+)?$`);

// ── Texto ───────────────────────────────────────────────────────────────────

/** Minúsculo e sem acento, com o MESMO comprimento (os índices valem nos dois textos). */
function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const f = c < "\u0080" ? c.toLowerCase() : c.normalize("NFD").charAt(0).toLowerCase();
    out += f.length === 1 ? f : c;
  }
  return out;
}

/** Posições onde uma frase termina. Ponto de abreviação ("sáb. 02/01", "av. ") não conta. */
function sentenceEnds(folded: string): number[] {
  const ends: number[] = [];
  for (const m of folded.matchAll(/[.!?;](?=\s|$)|\n/g)) {
    if (m[0] === "." && /(?<![a-z0-9])(?:seg|ter|qua|qui|sex|sab|dom|av|r|dra?|sra?|ex|obs)$/.test(folded.slice(Math.max(0, m.index - 5), m.index))) continue;
    ends.push(m.index);
  }
  ends.push(folded.length);
  return ends;
}

/** Título da lista em que `pos` abre um item ("Dias fechados:\n- 24/12"); vazio se não for item de lista. */
function listHeader(folded: string, pos: number): string {
  const bullet = /^\s*(?:[-•·–]\s*|\d+[.)]\s*)?$/;
  let lineStart = folded.lastIndexOf("\n", pos - 1) + 1;
  if (lineStart === 0 || pos - lineStart > 10 || !bullet.test(folded.slice(lineStart, pos))) return "";
  for (let i = 0; i < 10 && lineStart > 0; i++) {
    const end = lineStart - 1;
    lineStart = folded.lastIndexOf("\n", end - 1) + 1;
    const line = folded.slice(Math.max(lineStart, end - CONTEXT_CHARS), end).trim();
    if (line.endsWith(":")) return line;
    if (line !== "" && !/^(?:[-•·–]|\d)/.test(folded.slice(lineStart, end).trimStart())) return "";
  }
  return "";
}

/** Limites [início, fim) da frase que contém `pos`. */
function sentenceAt(ends: number[], pos: number): [number, number] {
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] >= pos) hi = mid;
    else lo = mid + 1;
  }
  return [lo === 0 ? 0 : ends[lo - 1] + 1, ends[lo]];
}

// ── Calendário ──────────────────────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number): LocalDate => `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(d)}`;
const yearOf = (date: LocalDate) => Number(date.slice(0, 4));
const dmy = (date: LocalDate) => `${date.slice(8)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;
const suggest = (date: LocalDate) => ({ date, label: dmy(date) });

/** Ocorrência de dia/mês mais próxima de `from`, inclusive, para a frente (+1) ou para trás (-1). 29/02 procura o bissexto. */
function occurrence(day: number, month: number, from: LocalDate, step: 1 | -1): LocalDate {
  for (let i = 0; i <= 8; i++) {
    const date = isoOf(yearOf(from) + i * step, month, day);
    if (isValidLocalDate(date) && (step === 1 ? date >= from : date <= from)) return date;
  }
  return from; // inalcançável: dia/mês já validado em ano bissexto, e há um a cada 8 anos
}

function distanceLabel(days: number): string {
  if (days === 0) return "hoje";
  if (days === 1) return "amanhã";
  if (days === -1) return "ontem";
  return days > 0 ? `daqui a ${days} dias` : `há ${-days} dias`;
}

// ── Reconhecimento ──────────────────────────────────────────────────────────

type WeekdayRef = { start: number; end: number; day: number; lang: "pt" | "es" | "en" };
type Mention = {
  start: number;
  end: number;
  day: number;
  month: number;
  year: number | null;
  /** Sem ano de 4 dígitos e em algarismos: precisa de palavra de data por perto. */
  needsCue: boolean;
  /** "do ano que vem" = 1, "deste ano" = 0. */
  yearOffset: number | null;
  before: WeekdayRef | null;
  after: WeekdayRef | null;
  /** Dia e mês plausíveis que o calendário não tem (31/02, 29/02/2027). */
  impossible: boolean;
};

function weekdayRef(name: string, start: number): WeekdayRef {
  const base = name.replace(/\.?(?:-|\s)?feira$/, "");
  const known = WEEKDAYS.get(base) ?? { day: Number(base[0]) - 1, lang: "pt" as const }; // "2ª feira" = segunda = 1
  return { start, end: start + name.length, ...known };
}

/** Dias da semana encostados na data, já sem os que são lista, faixa, recorrência ou ordinal. */
function adjacentWeekdays(text: string, folded: string, ends: number[], start: number, end: number) {
  const isOrdinal = (name: string, at: number, stop: number) => {
    if (!/^(?:segunda|quarta|quinta|sexta)$/.test(name)) return false;
    const [from, to] = sentenceAt(ends, at);
    return (
      ORDINAL_NOUN_AFTER.test(folded.slice(stop, stop + 20)) ||
      ORDINAL_CONTEXT.test(folded.slice(Math.max(from, at - SENTENCE_CHARS), Math.min(to, stop + SENTENCE_CHARS)))
    );
  };

  let before: WeekdayRef | null = null;
  const offset = Math.max(0, start - CONTEXT_CHARS);
  const b = WEEKDAY_BEFORE.exec(folded.slice(offset, start));
  if (b) {
    const [, name, dot] = b;
    const at = offset + b.index;
    const single = !WEEKDAY_NOT_SINGLE_BEFORE.test(folded.slice(Math.max(0, at - 40), at));
    const sentenceBreak = dot !== "" && name.length > 3; // "sábado. 31/12" é outra frase; "sáb. 31/12" não
    const verb = name === "ter" && !/^[.,]/.test(folded.slice(at + 3)); // "deve ter 31/12"
    if (single && !sentenceBreak && !verb && !isOrdinal(name, at, at + name.length)) before = weekdayRef(name, at);
  }

  let after: WeekdayRef | null = null;
  const a = WEEKDAY_AFTER.exec(folded.slice(end, end + CONTEXT_CHARS));
  if (a) {
    const [, lead, mark, copula, name] = a;
    const at = end + lead.length;
    const rest = folded.slice(at + name.length, at + name.length + CONTEXT_CHARS);
    const conjunction = /^e\s/.test(copula) && !/é/i.test(text.slice(end, at)); // "31/12 e sábado"
    const opensOther = /^[,:–—-]$/.test(mark) && copula === "" && !WEEKDAY_CLOSES_DATE.test(rest);
    const verb = name === "ter" && mark !== "(";
    if (!conjunction && !opensOther && !verb && !WEEKDAY_NOT_SINGLE_AFTER.test(rest) && !isOrdinal(name, at, at + name.length)) {
      after = weekdayRef(name, at);
    }
  }
  return { before, after };
}

const YEAR4 = "((?:19|20)\\d{2})(?!\\d)";
const NUMERIC_FULL = new RegExp(
  `(?<![a-z0-9/.$€-])(\\d{1,2})([/.-])(\\d{1,2})\\2${YEAR4}(?![/-]\\d|\\.\\d)|(?<![a-z0-9/.$€])(\\d{1,2})/(\\d{1,2})/${YEAR4}(?![/]|\\.\\d)`,
  "g",
);
const ISO_FULL = new RegExp(`(?<![a-z0-9/.-])${YEAR4}-(\\d{2})-(\\d{2})(?!\\d|[/-])`, "g");
const NUMERIC_SHORT = new RegExp(
  `(?<![a-z0-9/.$€])(\\d{1,2})/(\\d{1,2})(?:/(\\d{2})(?!\\d)|${S}{1,3}de${S}{1,3}${YEAR4})?(?![\\da-z/]|\\.\\d)`,
  "g",
);
const TEXTUAL = new RegExp(
  `(?<![a-z0-9/.,-])(\\d{1,2}|primeiro)${S}?[ºª°]?${S}{1,3}de${S}{1,3}(${[...new Set([...PT_MONTHS, ...ES_MONTHS])].join("|")})(?![a-z])(?:${S}{1,3}(?:del?${S}{1,3})?${YEAR4}(?![.,]\\d))?`,
  "g",
);
const EN_NAMES = `(${EN_MONTHS.join("|")}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)`;
const EN_MONTH_FIRST = new RegExp(`${B}${EN_NAMES}\\.?${S}{1,3}(\\d{1,2})(?:st|nd|rd|th)?,?${S}{1,3}${YEAR4}`, "g");
const EN_DAY_FIRST = new RegExp(`${B}(\\d{1,2})(?:st|nd|rd|th)?${S}{1,3}(?:of${S}{1,3})?${EN_NAMES}\\.?,?${S}{1,3}${YEAR4}`, "g");

/** "02/jan/2026", "2 de jan de 2026": abreviado, só com o ano junto ("5 de dez" é proporção). */
const PT_ABBREVIATED = new RegExp(
  `(?<![a-z0-9/.,-])(\\d{1,2})(?:[/-]|${S}{1,3}(?:de${S}{1,3})?)(${PT_MONTHS.map((m) => m.slice(0, 3)).join("|")})\\.?(?:[/-]|${S}{1,3}(?:de${S}{1,3})?)${YEAR4}`,
  "g",
);

const enMonth = (name: string) => EN_MONTHS.findIndex((m) => m.startsWith(name.slice(0, 3))) + 1;

function scan(text: string, folded: string, ends: number[], today: LocalDate, locale: DateCheckLocale): Mention[] {
  const out: Mention[] = [];
  const push = (m: { index: number; 0: string }, day: number, month: number, year: number | null, opts: { needsCue?: boolean; numeric?: boolean } = {}) => {
    const start = m.index;
    let end = start + m[0].length;
    const spoken = year === null ? NEXT_YEAR_AFTER.exec(folded.slice(end, end + 40)) : null;
    if (spoken) end += spoken[0].length;
    const { before, after } = adjacentWeekdays(text, folded, ends, start, end);
    if (opts.numeric && (locale === "en" || before?.lang === "en" || after?.lang === "en")) {
      // MM/DD × DD/MM: com os dois números até 12 não há como saber.
      if (day <= 12 && month <= 12 && day !== month) return;
      if (month > 12) [day, month] = [month, day];
    }
    if (month < 1 || month > 12 || day < 1 || day > 31) return; // "45/13" não é data
    const impossible = !isValidLocalDate(isoOf(year ?? 2000, month, day)); // 2000 é bissexto: 29/02 sem ano vale
    out.push({ start, end, day, month, year, needsCue: !spoken && (opts.needsCue ?? false), yearOffset: spoken ? (spoken[0].includes("deste") ? 0 : 1) : null, before, after, impossible });
  };
  const contextBefore = (at: number) => folded.slice(Math.max(0, at - CONTEXT_CHARS), at);

  for (const m of folded.matchAll(ISO_FULL)) push(m, Number(m[3]), Number(m[2]), Number(m[1]));
  for (const m of folded.matchAll(NUMERIC_FULL)) {
    if (VERSION_BEFORE.test(contextBefore(m.index))) continue;
    push(m, Number(m[1] ?? m[5]), Number(m[3] ?? m[6]), Number(m[4] ?? m[7]), { numeric: true });
  }
  for (const m of folded.matchAll(EN_MONTH_FIRST)) push(m, Number(m[2]), enMonth(m[1]), Number(m[3]));
  for (const m of folded.matchAll(EN_DAY_FIRST)) push(m, Number(m[1]), enMonth(m[2]), Number(m[3]));
  for (const m of folded.matchAll(TEXTUAL)) {
    const pt = PT_MONTHS.indexOf(m[2]) + 1;
    if (!m[3] && (locale !== "pt-BR" || pt === 0)) continue;
    if (!m[3] && ADDRESS_BEFORE.test(contextBefore(m.index))) continue;
    push(m, m[1] === "primeiro" ? 1 : Number(m[1]), pt || ES_MONTHS.indexOf(m[2]) + 1, m[3] ? Number(m[3]) : null);
  }
  for (const m of folded.matchAll(PT_ABBREVIATED)) {
    push(m, Number(m[1]), PT_MONTHS.findIndex((name) => name.startsWith(m[2])) + 1, Number(m[3]));
  }
  for (const m of folded.matchAll(NUMERIC_SHORT)) {
    if (m[4]) {
      push(m, Number(m[1]), Number(m[2]), Number(m[4]), { numeric: true });
    } else if (locale === "pt-BR") {
      let year = m[3] ? 2000 + Number(m[3]) : null;
      if (year !== null && year > yearOf(today) + 10) year -= 100; // "nasceu em 10/03/85"
      push(m, Number(m[1]), Number(m[2]), year, { needsCue: true });
    }
  }
  out.sort((x, y) => x.start - y.start);
  return acceptDates(folded, ends, out, today);
}

function isRange(folded: string, a: Mention, b: Mention): boolean {
  if (b.start < a.end || b.start - a.end > 50) return false;
  const between = folded.slice(a.end, b.start);
  if (RANGE_LINK.test(between)) return true;
  return /^\s+e\s+(?:o\s+)?(?:dia\s+)?$/.test(between) && BETWEEN_BEFORE.test(folded.slice(Math.max(0, a.start - 20), a.start));
}
const linked = (folded: string, a: Mention, b: Mention) =>
  isRange(folded, a, b) || (b.start - a.end <= 20 && b.start >= a.end && LIST_LINK.test(folded.slice(a.end, b.start)));

/** "sáb 9/12" que não cai num sábado, nem agora nem há pouco: é das 9 às 12. */
function weekdayContradicts(m: Mention, today: LocalDate): boolean {
  const weekday = m.before ?? m.after;
  if (!weekday || weekday.day === weekdayOf(occurrence(m.day, m.month, today, 1))) return false;
  const latest = occurrence(m.day, m.month, today, -1);
  return !(diffLocalDays(latest, today) <= JUST_PASSED_DAYS && weekdayOf(latest) === weekday.day);
}

/** Fica só com o que é data: ano de 4 dígitos, mês por extenso, ou algarismos com palavra de data por perto. */
function acceptDates(folded: string, ends: number[], mentions: Mention[], today: LocalDate): Mention[] {
  const barred = new Set<Mention>();
  const accepted = new Set<Mention>();
  mentions.forEach((m, i) => {
    if (!m.needsCue) return void accepted.add(m);
    const [from, to] = sentenceAt(ends, m.start);
    const before = folded.slice(Math.max(from, m.start - CONTEXT_CHARS), m.start);
    const after = folded.slice(m.end, Math.min(to, m.end + CONTEXT_CHARS));
    const raw = folded.slice(m.start, m.end);
    if (raw === "24/7") {
      if (/(?<![a-z0-9])(?<!noite e )dia\s+$/.test(before)) accepted.add(m);
      else barred.add(m);
      return;
    }
    const direct = CUE_DIRECT.test(before);
    if (NOT_DATE_BEFORE.test(before) || NOT_DATE_AFTER.test(after)) return void barred.add(m);
    if (!direct && PROPORTION_AFTER.test(after)) return void barred.add(m);
    const smallFirst = m.year === null && !/(?:^|\/)0/.test(raw) && m.day <= m.month;
    // Dia da semana em inglês não serve de pista: "Saturday 01/02" pode ser MM/DD.
    const weekday = m.before?.lang === "pt" || m.after?.lang === "pt";
    if (weekday && !direct && smallFirst && weekdayContradicts(m, today)) return void barred.add(m);
    if (weekday || direct) return void accepted.add(m);
    const looksLikeFraction = smallFirst && (m.day === m.month || m.month <= 10);
    if (looksLikeFraction) {
      if (/^(?:1\/[2-5]|2\/[35]|3\/[45])$/.test(raw)) barred.add(m); // "dia 31/12, 1/2 período"
      return;
    }
    const next = mentions[i + 1];
    const startsRange = CUE_RANGE_START.test(before) && next !== undefined && linked(folded, m, next);
    if (CUE_NEAR.test(before) || CUE_WEAK.test(before) || startsRange || CUE_AFTER.test(after) || CUE_HEADER.test(listHeader(folded, m.start))) accepted.add(m);
  });
  // A pista vale para a lista inteira: "dias 24/12, 25/12 e 1/1".
  const spread = (a: Mention, b: Mention, from: Mention, to: Mention) => {
    if (accepted.has(from) && !barred.has(to) && linked(folded, a, b)) accepted.add(to);
  };
  for (let i = 1; i < mentions.length; i++) spread(mentions[i - 1], mentions[i], mentions[i - 1], mentions[i]);
  for (let i = mentions.length - 1; i > 0; i--) spread(mentions[i - 1], mentions[i], mentions[i], mentions[i - 1]);
  return mentions.filter((m) => accepted.has(m));
}

/** Tira as datas de regra permanente ("todo 25/12", "sempre fechamos em 25/12", "feriados: 07/09"). */
function dropRecurring(folded: string, ends: number[], mentions: Mention[]): Mention[] {
  let previous: Mention | null = null;
  let previousRecurring = false;
  return mentions.filter((m) => {
    const [from, to] = sentenceAt(ends, m.start);
    const sentence = folded.slice(Math.max(from, m.start - SENTENCE_CHARS), Math.min(to, m.end + SENTENCE_CHARS));
    const recurring =
      RECURRING_BEFORE.test(folded.slice(Math.max(from, m.start - CONTEXT_CHARS), m.start)) ||
      (m.year === null &&
        (RECURRING_SENTENCE.test(sentence) || (previousRecurring && previous !== null && linked(folded, previous, m))));
    previous = m;
    previousRecurring = recurring;
    const holiday =
      m.year === null && FIXED_HOLIDAYS.has(`${pad2(m.month)}-${pad2(m.day)}`) && isHolidayRule(m, sentence);
    return !recurring && !holiday;
  });
}

const isHolidayRule = (m: Mention, sentence: string) =>
  m.yearOffset === null && !m.before && !m.after && HOLIDAY_RULE.test(sentence) && !ONE_OFF.test(sentence);

type Resolved = Mention & {
  date: LocalDate;
  /** `written` = ano no texto; `inherited` = ano claro pelo contexto; `guessed` = próxima ocorrência. */
  yearFrom: "written" | "inherited" | "guessed";
  /** Esta data e a seguinte são início e fim de um intervalo. */
  startsRange: boolean;
  endsRange: boolean;
  /** Próxima ocorrência; num início de intervalo, a que antecede o fim (já corrigido). */
  proposed: LocalDate;
};

function resolveYears(folded: string, mentions: Mention[], today: LocalDate): Resolved[] {
  const links = mentions.map((m, i) => i + 1 < mentions.length && linked(folded, m, mentions[i + 1]));
  const ranges = mentions.map((m, i) => links[i] && isRange(folded, m, mentions[i + 1]));
  const found: (LocalDate | null)[] = mentions.map((m) => {
    if (m.year !== null) return isoOf(m.year, m.month, m.day);
    if (m.yearOffset === null) return null;
    return occurrence(m.day, m.month, isoOf(yearOf(today) + m.yearOffset, 1, 1), 1);
  });
  const inherit = () => {
    for (let i = mentions.length - 2; i >= 0; i--) {
      const next = found[i + 1];
      if (!found[i] && links[i] && next) found[i] = occurrence(mentions[i].day, mentions[i].month, next, -1);
    }
    for (let i = 1; i < mentions.length; i++) {
      const prev = found[i - 1];
      if (!found[i] && links[i - 1] && prev) found[i] = occurrence(mentions[i].day, mentions[i].month, prev, 1);
    }
  };
  inherit();
  // A mesma data já escrita com ano em outro ponto do texto (só se for uma só).
  const byDay = new Map<string, LocalDate | null>();
  for (const date of found) {
    if (!date) continue;
    const k = date.slice(5);
    byDay.set(k, byDay.has(k) && byDay.get(k) !== date ? null : date);
  }
  mentions.forEach((m, i) => (found[i] ??= byDay.get(`${pad2(m.month)}-${pad2(m.day)}`) ?? null));
  inherit();

  const out: Resolved[] = [];
  for (let i = mentions.length - 1; i >= 0; i--) {
    const m = mentions[i];
    const end = ranges[i] ? out[i + 1] : null;
    const upcoming = occurrence(m.day, m.month, today, 1);
    const proposed = end ? occurrence(m.day, m.month, end.date >= today ? end.date : end.proposed, -1) : upcoming;
    out[i] = {
      ...m,
      date: found[i] ?? proposed,
      yearFrom: m.year !== null ? "written" : found[i] && m.yearOffset === null ? "inherited" : "guessed",
      startsRange: ranges[i],
      endsRange: i > 0 && ranges[i - 1],
      proposed,
    };
  }
  return out;
}

/** O dia da semana de cada data. Entre duas datas ("31/12, quinta, 01/01, sexta") fica com a que ele acerta. */
function pairWeekdays(dates: Resolved[]): (WeekdayRef | null)[] {
  const taken = new Set<number>();
  return dates.map((m, i) => {
    if (m.before && !taken.has(m.before.start)) return m.before;
    if (!m.after) return null;
    const next = dates[i + 1];
    if (next?.before?.start === m.after.start && weekdayOf(m.date) !== m.after.day) return null;
    taken.add(m.after.start);
    return m.after;
  });
}

// ── Achados ─────────────────────────────────────────────────────────────────

/** Intervalo com o fim antes do início: qual ponta corrigir. O fim que ainda não passou é a âncora. */
function invertedRange(start: Resolved, end: Resolved, today: LocalDate): { wrong: "start" | "end"; fix: LocalDate } | null {
  if (start.date <= end.date || diffLocalDays(today, start.date) < -PAST_RECENT_DAYS) return null;
  if (end.date >= today) return { wrong: "start", fix: start.proposed };
  const after = occurrence(end.day, end.month, start.date, 1);
  return { wrong: "end", fix: after >= today ? after : end.proposed };
}

function dateFinding(text: string, folded: string, ends: number[], dates: Resolved[], i: number, weekday: WeekdayRef | null, today: LocalDate): DateFinding | null {
  const m = dates[i];
  const next = m.startsRange ? dates[i + 1] : null;
  const previous = m.endsRange ? dates[i - 1] : null;
  const days = diffLocalDays(today, m.date);
  const latest = occurrence(m.day, m.month, today, -1);
  const sinceLatest = diffLocalDays(latest, today);
  const justPassed =
    m.yearFrom === "guessed" && m.yearOffset === null && !next && !previous && sinceLatest > 0 && sinceLatest <= JUST_PASSED_DAYS;
  const actual = weekdayOf(m.date);
  const [from, to] = sentenceAt(ends, m.start);
  const before = folded.slice(Math.max(from, m.start - CONTEXT_CHARS, dates[i - 1]?.end ?? 0), m.start);

  if (weekday && weekday.day !== actual) {
    const start = Math.min(m.start, weekday.start);
    let end = Math.max(m.end, weekday.end);
    if (text[end] === ")" && text.slice(start, end).includes("(")) end++;
    const excerpt = text.slice(start, end);
    const claimed = WEEKDAY_NAMES[weekday.day];
    const fact = `${dmy(m.date)} ${days < 0 ? "foi" : "é"} ${WEEKDAY_NAMES[actual]}, não ${claimed}.`;
    let message = `"${excerpt}": ${fact}`;
    if (m.yearFrom === "guessed") {
      message = `"${excerpt}" está sem ano, e a próxima ocorrência não bate: ${fact}`;
      if (justPassed && weekdayOf(latest) === weekday.day) message += ` ${dmy(latest)} foi ${claimed}, ${distanceLabel(-sinceLatest)}.`;
    }
    // Só a próxima ocorrência: numa data futura com o dia errado, o erro provável é o dia, não o ano.
    const yearSlip = m.yearFrom === "written" && m.proposed !== m.date && weekdayOf(m.proposed) === weekday.day && !DONE_NEAR.test(before);
    return {
      type: "weekday_mismatch",
      severity: "devolver",
      excerpt,
      key: `weekday_mismatch|${m.date}|${weekday.day}`,
      message,
      date: m.date,
      suggestion: yearSlip ? suggest(m.proposed) : null,
      actualWeekday: actual,
    };
  }

  const excerpt = text.slice(m.start, m.end);
  const outgoing = next && invertedRange(m, next, today);
  const incoming = previous && invertedRange(previous, m, today);
  const fix = outgoing?.wrong === "start" ? outgoing.fix : incoming?.wrong === "end" ? incoming.fix : null;
  if (fix) {
    return {
      type: "inverted_range",
      severity: "devolver",
      excerpt,
      key: `inverted_range|${m.date}`,
      message: outgoing?.wrong === "start" ? `"${excerpt}" é depois do fim do intervalo.` : `"${excerpt}" é antes do início do intervalo.`,
      date: m.date,
      suggestion: suggest(fix),
    };
  }
  if (m.yearFrom === "guessed") {
    const sentence = folded.slice(Math.max(from, m.start - SENTENCE_CHARS), Math.min(to, m.end + SENTENCE_CHARS));
    // Feriado local ("feriado de 25/01") deve valer todo ano, mas não dá para ter certeza.
    const yearly = /(?<![a-z])feriados?(?![a-z])/.test(sentence) && isHolidayRule(m, sentence);
    return {
      type: "missing_year",
      severity: yearly ? "avisar" : "devolver",
      excerpt,
      key: `missing_year|${pad2(m.month)}-${pad2(m.day)}`,
      message: `"${excerpt}" está sem ano.${justPassed ? ` ${dmy(latest)} foi ${distanceLabel(-sinceLatest)}; a próxima é ${dmy(m.date)}.` : ""}`,
      date: m.date,
      suggestion: yearly ? null : suggest(m.date),
    };
  }
  if (m.yearFrom === "written" && days < 0 && days >= -PAST_RECENT_DAYS) {
    const rangeEnd = outgoing?.fix ?? next?.date;
    const started =
      START_BEFORE.test(before) ||
      PAST_FACT_BEFORE.test(before) ||
      PAST_FACT_AFTER.test(folded.slice(m.end, Math.min(to, m.end + 40))) ||
      (rangeEnd !== undefined && rangeEnd >= today);
    return {
      type: "past_date",
      severity: started ? "avisar" : "devolver",
      excerpt,
      key: `past_date|${m.date}`,
      message: `"${excerpt}" já passou (${distanceLabel(days)}).`,
      date: m.date,
      suggestion: started ? null : suggest(m.proposed),
    };
  }
  return null;
}

function impossibleFinding(excerpt: string, m: Mention): DateFinding {
  return {
    type: "impossible_date",
    severity: "avisar",
    excerpt,
    key: `impossible_date|${m.year ?? ""}-${pad2(m.month)}-${pad2(m.day)}`,
    message: `"${excerpt}" não existe no calendário.`,
    date: null,
    suggestion: null,
  };
}

const RELATIVE = new RegExp(`(?<![a-z0-9-])(?:depois\\s{1,3}de\\s{1,3}amanha|anteontem|hoje|amanha|ontem)(?![a-z0-9-])`, "g");
const RELATIVE_OFFSET: Record<string, number> = { hoje: 0, amanha: 1, ontem: -1, anteontem: -2 };

function relativeFindings(text: string, folded: string, ends: number[], dates: Resolved[], today: LocalDate): { at: number; finding: DateFinding }[] {
  const out: { at: number; finding: DateFinding }[] = [];
  for (const m of folded.matchAll(RELATIVE)) {
    const start = m.index;
    const end = start + m[0].length;
    const [from, to] = sentenceAt(ends, start);
    if (m[0] === "hoje") {
      if (/^\s+em\s+dia(?![a-z])/.test(folded.slice(end, end + 12))) continue; // "hoje em dia"
      const before = folded.slice(Math.max(from, start - CONTEXT_CHARS), start);
      if (/ate\s+$/.test(before) && /(?<![a-z])desde\s/.test(before)) continue; // "desde 2005 até hoje"
    }
    const nearDate = dates.some(
      (d) => d.start >= from && d.end <= to && Math.max(d.start - end, start - d.end) <= NEAR_DATE_CHARS,
    );
    // "Se pedirem para hoje…": é o dia em que o cliente fala, não o dia em que o texto foi escrito.
    const customersDay = CONDITIONAL_BEFORE.test(folded.slice(Math.max(from, start - SENTENCE_CHARS), start));
    const returns = nearDate && !customersDay;
    const word = m[0].replace(/\s+/g, " ");
    const excerpt = text.slice(start, end);
    out.push({
      at: start,
      finding: {
        type: "relative_word",
        severity: returns ? "devolver" : "avisar",
        excerpt,
        key: `relative_word|${word}`,
        message: `"${excerpt}" muda de sentido conforme o dia em que o texto for lido.`,
        date: null,
        suggestion: returns ? suggest(addLocalDays(today, RELATIVE_OFFSET[word] ?? 2)) : null,
        nearDate,
      },
    });
  }
  return out;
}

type CheckOptions = { now: number; timezone: string; locale?: DateCheckLocale };

/** Confere as datas de `text`. Ver o topo do arquivo para o contrato. Fuso inválido cai no padrão do produto. */
export function checkDatedText(text: string, opts: CheckOptions): DatedTextCheck {
  return datedTextChecker(opts)(text);
}

/** O mesmo `checkDatedText` para muitos trechos: fuso e "hoje" são resolvidos uma vez só. */
export function datedTextChecker(opts: CheckOptions): (text: string) => DatedTextCheck {
  const locale = opts.locale ?? "pt-BR";
  const today = localDateOf(opts.now, safeTimezone(opts.timezone));
  return (text) => checkOn(text, today, locale);
}

function checkOn(text: string, today: LocalDate, locale: DateCheckLocale): DatedTextCheck {
  const source = text.normalize("NFC");
  // Data dentro de link não é do texto, e markdown não separa o dia da data. Os espaços mantêm os índices.
  const folded = fold(source)
    .replace(/(?:https?:\/\/|www\.)\S+/g, (url) => " ".repeat(url.length))
    .replace(/[*_]/g, " ");
  const ends = sentenceEnds(folded);

  const mentions = scan(source, folded, ends, today, locale);
  const existing = mentions.filter((m) => !m.impossible);
  const dates = resolveYears(folded, dropRecurring(folded, ends, existing), today);
  const weekdays = pairWeekdays(dates);

  const found: { at: number; finding: DateFinding }[] = [];
  dates.forEach((m, i) => {
    const finding = dateFinding(source, folded, ends, dates, i, weekdays[i], today);
    if (finding) found.push({ at: m.start, finding });
  });
  for (const m of mentions) {
    if (m.impossible) found.push({ at: m.start, finding: impossibleFinding(source.slice(m.start, m.end), m) });
  }
  if (locale === "pt-BR") found.push(...relativeFindings(source, folded, ends, dates, today));
  found.sort((a, b) => a.at - b.at);

  // Um por chave; se a gravidade variar entre repetições, vale a maior.
  const byKey = new Map<string, DateFinding>();
  for (const { finding } of found) {
    const seen = byKey.get(finding.key);
    if (!seen || (seen.severity === "avisar" && finding.severity === "devolver")) byKey.set(finding.key, finding);
  }

  const lines = new Map<LocalDate, DateLine>();
  for (const { date } of dates) {
    if (lines.has(date)) continue;
    const weekday = weekdayOf(date);
    const days = diffLocalDays(today, date);
    lines.set(date, { date, label: `${dmy(date)} · ${WEEKDAY_NAMES[weekday]} · ${distanceLabel(days)}`, weekday, days });
  }
  return { findings: [...byKey.values()], lines: [...lines.values()] };
}

function instruction(f: DateFinding): string {
  if (!f.suggestion) return "Corrija o dia da semana ou a data, e escreva o ano.";
  const target = `${f.suggestion.label} (${WEEKDAY_NAMES[weekdayOf(f.suggestion.date)]})`;
  if (f.type === "past_date") return `Use ${target} se o texto fala da próxima; se é um fato que já aconteceu, mantenha como está; se já venceu, tire do texto.`;
  if (f.type === "missing_year") return `Use ${target}; se vale todo ano, escreva "todo ano".`;
  if (f.type === "relative_word") return `Use ${target}; se "${f.excerpt}" é o dia em que o cliente fala, mantenha como está.`;
  return `Use ${target}.`;
}

/** Texto que volta ao MODELO como resultado da ferramenta. `null` = nada a devolver (só avisos, ou nenhum achado). */
export function buildDateReviewMessage(findings: DateFinding[]): string | null {
  const items = findings.filter((f) => f.severity === "devolver");
  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_MESSAGE_ITEMS).map((f) => `- ${f.message} ${instruction(f)}`);
  if (items.length > shown.length) shown.push(`- e mais ${items.length - shown.length} com o mesmo tipo de problema.`);
  return ["Há datas a corrigir no texto:", ...shown, "Corrija o texto e chame a ferramenta de novo; não pergunte o ano à pessoa."].join("\n");
}
