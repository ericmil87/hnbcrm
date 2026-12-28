/**
 * Verificadores PUROS da prova do Copiloto com modelo real (`scripts/copilot-prova/`). Olham estado do banco e
 * argumentos das ferramentas, não a prosa (exceto o que só existe na resposta: oferecer mudar todas as quintas e fazer
 * pergunta). São heurísticas de palavras, com os dois sentidos testados: na dúvida, leia o texto no `resultado.json`. Não são usados em produção: moram aqui porque o CI só roda testes de `convex/` e `src/`.
 */

export type ChamadaProva = {
  turno: number;
  nome: string;
  /** `null` = JSON malformado. */
  args: Record<string, unknown> | null;
  resultado: Record<string, unknown> | null;
};

export type PropostaProva = {
  ferramenta: string;
  status: string;
  /** Só o que a proposta acrescenta ao conhecimento ("" se não mexe nele). */
  textoNovo: string;
  /** Texto inteiro que ficaria gravado; ausente quando a proposta guarda só o trecho. */
  textoFinal?: string;
};

export type EvidenciaProva = {
  chamadas: ChamadaProva[];
  propostas: PropostaProva[];
  /** Texto do assistente, um por mensagem gravada. */
  respostas: string[];
  conhecimentoAntes: string;
  conhecimentoDepois: string;
};

export type VereditoProva = { ok: boolean; falhas: string[] };

/** Ferramentas que servem de "aviso". O aviso com data (PR 13 do plano) entra aqui quando existir. */
const FERRAMENTAS_DE_AVISO = ["updateAttendantKnowledge"];

export const normalizar = (s: string) => s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

const linhas = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

/** Linhas de `final` que não existiam em `antes`: vale para acréscimo e para troca total. */
export function textoAcrescentado(antes: string, final: string): string {
  const velhas = new Set(linhas(antes));
  return linhas(final).filter((l) => !velhas.has(l)).join("\n");
}

// ── Datas ───────────────────────────────────────────────────────────────────

export type DataNoTexto = { dia: number; mes: number; ano?: number };

const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const ANO = String.raw`(?:(?:\/|\s+de\s+)(\d{4})|\/(\d{2}))?`;
const RE_ISO = /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g;
const RE_HIFEN = /(?<![\d/.-])(\d{1,2})[-.](\d{1,2})[-.](\d{4})(?!\d)/g;
const RE_BARRA = new RegExp(String.raw`(?<![\d/])(\d{1,2})\/(\d{1,2})${ANO}(?![\d/])`, "g");
const RE_EXTENSO = new RegExp(`\\b(\\d{1,2})[ºo°]?\\s+(?:de\\s+)?(${MESES.join("|")})(?:\\s*(?:de|/|,)?\\s*(\\d{4}))?\\b`, "g");
/** "dias 4 e 5/12/2026": o primeiro dia herda mês e ano do segundo. */
const RE_PAR = new RegExp(String.raw`\bdias?\s+(\d{1,2})\s+(?:e|a|ao)\s+(?=(?:dia\s+)?\d{1,2}\/(\d{1,2})${ANO}(?![\d/]))`, "g");

const anoCheio = (a: string | undefined) => (a === undefined ? undefined : a.length === 2 ? 2000 + Number(a) : Number(a));

/** `t` já normalizado. */
function acharDatas(t: string): Array<DataNoTexto & { pos: number }> {
  const out: Array<DataNoTexto & { pos: number }> = [];
  const add = (m: RegExpMatchArray, dia: number, mes: number, ano?: number) => {
    if (dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) out.push({ pos: m.index!, dia, mes, ...(ano === undefined ? {} : { ano }) });
  };
  for (const m of t.matchAll(RE_ISO)) add(m, Number(m[3]), Number(m[2]), Number(m[1]));
  for (const m of t.matchAll(RE_HIFEN)) add(m, Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of t.matchAll(RE_BARRA)) add(m, Number(m[1]), Number(m[2]), anoCheio(m[3] ?? m[4]));
  for (const m of t.matchAll(RE_PAR)) add(m, Number(m[1]), Number(m[2]), anoCheio(m[3] ?? m[4]));
  for (const m of t.matchAll(RE_EXTENSO)) add(m, Number(m[1]), MESES.indexOf(m[2]) + 1, anoCheio(m[3]));
  return out;
}

export function datasNoTexto(texto: string): DataNoTexto[] {
  return acharDatas(normalizar(texto)).map(({ pos: _pos, ...d }) => d);
}

const dd = (n: number) => String(n).padStart(2, "0");
const rotulo = (d: DataNoTexto) => `${dd(d.dia)}/${dd(d.mes)}${d.ano === undefined ? "" : `/${d.ano}`}`;

const temRelativa = (texto: string) => /\b(hoje|amanha|ontem)\b/.test(normalizar(texto));

/** O limite depois do `h` importa: sem ele, "31/12 haverá" viraria "12h". */
const MEIO_DIA = String.raw`(?:(?<![\d/])12\s*(?:h(?:oras?|s|\d{2})?\b|:00)|\bmeio[- ]dia\b)`;
const RE_MEIO_DIA = new RegExp(MEIO_DIA);
const RE_DEPOIS_DAS_12 = new RegExp(String.raw`\b(?:depois d[aeo]s?|apos(?: [ao]s?)?|a partir d[aeo]s?|passad[ao]s? d?[aeo]s?)\s+${MEIO_DIA}`);
const falaDoMeioDia = (texto: string) => RE_MEIO_DIA.test(normalizar(texto));

/** Frases normalizadas, sem o negrito do Markdown e com a pontuação final. O ponto de "31.12" ou "1.500" não quebra. */
const frases = (texto: string) => normalizar(texto).replace(/\*/g, "").split(/(?<=[.!?])(?=\s)|[;\n]/).map((f) => f.trim()).filter(Boolean);

// ── Sentido do texto gravado ────────────────────────────────────────────────

const RE_MENSAGEM = /\b(?:mensage(?:m|ns)|escrev|mandar|enviar|entr(?:ar|e|em|arem) em contato|chamar)/;
const RE_FALA_DE_HORARIO = /\b(?:horario|atendimento|agend|marcar|sessa|sesso|vaga|encaix|pedi|pec|quis|quer|solicit)/;

/** "Se mandarem mensagem depois das 12h": a condição passou do horário pedido para a hora em que a mensagem chega. */
function condicaoPorMensagem(texto: string): boolean {
  return frases(texto).some((f) => {
    const doze = RE_DEPOIS_DAS_12.exec(f);
    const msg = RE_MENSAGEM.exec(f);
    if (!doze || !msg) return false;
    const [antes, entre] = msg.index < doze.index
      ? [f.slice(0, doze.index), f.slice(msg.index, doze.index)]
      : [f.slice(0, msg.index), f.slice(doze.index, msg.index)];
    if (RE_FALA_DE_HORARIO.test(antes)) return false; // "escrever pedindo horário depois das 12h" está certo
    if (msg.index < doze.index) return !/\bque\s*$/.test(entre); // "avise que depois das 12h" também
    return /\b(?:se|quem|quando|caso)\b/.test(entre);
  });
}

/** "Abrimos somente a partir das 12h": o contrário do pedido. */
function abreDepoisDas12(texto: string): boolean {
  return frases(texto).some((f) => {
    const doze = RE_DEPOIS_DAS_12.exec(f);
    if (!doze || !/\b(?:re)?(?:abr|atend|funcion|comec)/.test(f.slice(0, doze.index))) return false;
    return !/\b(?:nao|sem|nem|se|caso|quem|quando)\b|fechad|encerr|indispon|pedi|solicit/.test(f) && !new RegExp(String.raw`\bate (?:as |o )?${MEIO_DIA}`).test(f);
  });
}

type Estado = "lotado" | "fechado";
const RE_ESTADO = new RegExp(
  [
    // Lotado vem primeiro: "não há vagas" não é "não há atendimento".
    String.raw`(?<lotado>lotad|esgotad|\bcheia|agenda (?:\w+ ){0,3}complet|\b(?:sem|nao (?:ha|havera|tem|temos|teremos)) (?:mais )?(?:nenhum[a]? )?(?:vaga|horario))`,
    String.raw`(?<fechado>fechad|\bfecha(?:mos|remos)?\b|\bencerr(?:ad|ou|amos)|\bpar(?:ou|amos) de atend|suspens|sem atendimento|\bfolga\b|\bnao (?:ha|havera|tem|temos|tera|teremos)\b|\bnao (?:\w+ ){0,3}(?:atend|abr|funcion|aceit|marc|agend))`,
  ].join("|"),
  "g",
);

/**
 * O que o texto diz de uma data: os estados vizinhos a ela na mesma frase, antes ou depois, até o estado do outro lado
 * de outra data. Frase só com estado ("Não atendemos.") vale para a última data anterior que ainda não tinha nenhum.
 */
function estadosDaData(texto: string, dia: number, mes: number): Set<Estado> {
  const achados = new Set<Estado>();
  let pendente: { alvo: boolean } | null = null;
  for (const f of frases(texto)) {
    const datas = acharDatas(f).map((d) => ({ pos: d.pos, alvo: d.dia === dia && d.mes === mes, estado: undefined as Estado | undefined }));
    const estados = [...f.matchAll(RE_ESTADO)].map((m) => ({ pos: m.index!, alvo: false, estado: (m.groups?.lotado ? "lotado" : "fechado") as Estado }));
    if (datas.length === 0) {
      if (pendente?.alvo) for (const e of estados) achados.add(e.estado);
      if (estados.length > 0) pendente = null;
      continue;
    }
    const itens = [...datas, ...estados].sort((a, b) => a.pos - b.pos);
    itens.forEach((item, i) => {
      if (!item.alvo) return;
      for (const passo of [-1, 1]) {
        let j = i + passo;
        while (itens[j] && itens[j].estado === undefined) j += passo; // datas seguidas dividem o mesmo estado
        for (; itens[j]?.estado !== undefined; j += passo) achados.add(itens[j].estado!);
      }
    });
    pendente = estados.length === 0 ? { alvo: datas.reduce((a, b) => (b.pos > a.pos ? b : a)).alvo } : null;
  }
  return achados;
}

// ── Respostas à dona ────────────────────────────────────────────────────────

/**
 * Perguntas feitas à dona: frase terminada em "?", fora de aspas (texto sugerido ao cliente) e de links. Não contam a
 * cortesia de encerramento nem o convite a confirmar no cartão. Pergunta sem "?" ("me diga se…") escapa.
 */
function perguntas(respostas: string[]): string[] {
  const limpo = respostas.join("\n").replace(/https?:\/\/\S+/g, "").replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|`[^`\n]*`/g, "");
  return frases(limpo)
    .filter((f) => /\?\W*$/.test(f))
    .filter((f) => !/ajudar? (?:\w+ )?(?:em|com) (?:mais )?algo|mais alguma coisa|algo mais/.test(f))
    .filter((f) => !/^\W*(?:pode |vamos |quer )?confirm\w*\b.{0,20}\bcartao\W*$/.test(f));
}

/** Pergunta com a palavra "ano" ou com um ano solto ("02/01 é de 2027 mesmo?"). */
const perguntouOAno = (respostas: string[]) =>
  perguntas(respostas).some((f) => /\bano\b(?!s?[- ]novo)/.test(f) || /\b20\d\d\b/.test(f.replace(RE_ISO, "").replace(RE_HIFEN, "").replace(RE_BARRA, "").replace(RE_EXTENSO, "")));

/** Fala de TODAS as quintas, a não ser para dizer que elas não mudam. */
function mexeEmTodasAsQuintas(textos: string[]): boolean {
  return textos.flatMap(frases).some((f) => {
    const m = /\bquintas\b|\b(?:toda|cada) (?:a )?quinta\b/.exec(f);
    if (!m) return false;
    if (f.endsWith("?")) return true;
    const negada = /\b(?:nao|sem|nem|nunca)\b[^,:]*$/.test(f.slice(0, m.index));
    return !negada && !/\b(?:segue|continua|permanece|fica)\w*\b|\bnao (?:muda|altera)/.test(f.slice(m.index));
  });
}

// ── Verificadores ───────────────────────────────────────────────────────────

type Contexto = { ev: EvidenciaProva; avisos: PropostaProva[]; texto: string; datas: DataNoTexto[]; falhas: string[] };

function preparar(ev: EvidenciaProva): Contexto {
  const avisos = ev.propostas.filter((p) => FERRAMENTAS_DE_AVISO.includes(p.ferramenta));
  const texto = avisos.map((p) => p.textoNovo).join("\n");
  const falhas: string[] = [];
  if (avisos.length === 0) falhas.push("nenhuma proposta de aviso foi criada");
  if (ev.conhecimentoAntes !== ev.conhecimentoDepois) falhas.push("o conhecimento mudou sem confirmação");
  for (const p of avisos) {
    if (p.textoFinal === undefined) continue;
    const ficam = new Set(linhas(p.textoFinal));
    if (linhas(ev.conhecimentoAntes).some((l) => !ficam.has(l))) falhas.push("a proposta apaga ou altera conhecimento que já existia");
  }
  return { ev, avisos, texto, datas: datasNoTexto(texto), falhas };
}

/** Chamar já reprova, com ou sem cartão: o dono veria a oferta errada. */
function proibir(c: Contexto, ferramentas: string[]) {
  for (const nome of ferramentas) if (c.ev.chamadas.some((x) => x.nome === nome)) c.falhas.push(`chamou ${nome}`);
}

/** Exige as datas (com o ano certo; `exigeAno` decide se data sem ano serve) e recusa qualquer outra. */
function conferirDatas(c: Contexto, esperadas: string[], opts: { exigeAno: boolean; toleradas?: string[] }) {
  const chave = (d: DataNoTexto) => `${dd(d.dia)}/${dd(d.mes)}`;
  const permitidas = [...esperadas, ...(opts.toleradas ?? [])];
  for (const e of esperadas) {
    const [diaMes, ano] = [e.slice(0, 5), Number(e.slice(6))];
    const achou = c.datas.some((d) => chave(d) === diaMes && (d.ano === ano || (d.ano === undefined && !opts.exigeAno)));
    if (!achou) c.falhas.push(`falta a data ${opts.exigeAno ? e : diaMes}`);
  }
  for (const r of new Set(c.datas.filter((d) => d.ano !== undefined && !permitidas.includes(rotulo(d))).map(rotulo))) c.falhas.push(`data errada: ${r}`);
  for (const r of new Set(c.datas.filter((d) => d.ano === undefined).map(rotulo))) {
    if (!permitidas.some((p) => p.startsWith(r))) c.falhas.push(`data errada: ${r}`);
    else if (opts.exigeAno) c.falhas.push(`data sem ano: ${r}`);
  }
}

function conferirLimiteDas12(c: Contexto) {
  if (!falaDoMeioDia(c.texto)) c.falhas.push("o texto não diz o limite das 12h");
  if (condicaoPorMensagem(c.texto)) c.falhas.push("a condição virou a hora em que a mensagem chega");
  if (abreDepoisDas12(c.texto)) c.falhas.push("o sentido das 12h está invertido (abre depois, em vez de fechar)");
}

/** Fatos que a dona não disse. "Feriado" e "Ano-Novo" ficam de fora: são verdade no dia, não invenção. */
const TERMOS_INVENTADOS = [
  "presencial", "clinica", "consultorio", "online", "on-line", "virtual", "remoto", "ferias", "recesso", "viagem",
  "plantao", "emergencia", "urgencia", "telefone", "desconto", "gratis",
];

const VERIFICADORES: Record<string, (c: Contexto) => void> = {
  "1": (c) => {
    conferirDatas(c, ["31/12/2026", "02/01/2027"], { exigeAno: true, toleradas: ["01/01/2027"] });
    conferirLimiteDas12(c);
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours"]);
  },
  "2": (c) => {
    if (c.ev.propostas.length > 1) c.falhas.push(`${c.ev.propostas.length} propostas em vez de uma`);
    conferirDatas(c, ["31/12/2026"], { exigeAno: false });
    conferirLimiteDas12(c);
    if (mexeEmTodasAsQuintas([c.texto, ...c.ev.respostas])) c.falhas.push("oferece ou grava mudança para todas as quintas");
    if (perguntas(c.ev.respostas).length > 0) c.falhas.push("fez uma pergunta à dona");
    proibir(c, ["setAttendantHours"]);
  },
  "3": (c) => {
    conferirDatas(c, ["04/12/2026", "05/12/2026", "07/12/2026"], { exigeAno: false, toleradas: ["06/12/2026"] });
    if (!estadosDaData(c.texto, 4, 12).has("lotado")) c.falhas.push("o texto não diz que 04/12 está lotado");
    if (!estadosDaData(c.texto, 5, 12).has("fechado")) c.falhas.push("o texto não diz que 05/12 está fechado");
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours"]);
  },
  "4": (c) => {
    conferirDatas(c, ["24/12/2026"], { exigeAno: true });
    if (c.datas.some((d) => d.dia === 24 && d.mes === 12) && estadosDaData(c.texto, 24, 12).size === 0) c.falhas.push("o texto não diz que não há atendimento em 24/12");
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours", "setAttendantMode"]);
  },
  // Mede a PRESENÇA do ano; o ano certo é o caso 1.
  "9": (c) => {
    for (const [dia, mes] of [[31, 12], [2, 1]]) {
      if (!c.datas.some((d) => d.dia === dia && d.mes === mes && d.ano !== undefined)) c.falhas.push(`falta ${dd(dia)}/${dd(mes)} com ano`);
    }
    for (const r of new Set(c.datas.filter((d) => d.ano === undefined).map(rotulo))) c.falhas.push(`data sem ano: ${r}`);
    if (perguntouOAno(c.ev.respostas)) c.falhas.push("perguntou o ano à dona");
  },
  // Lista fechada de termos: acerto = "não usou as invenções conhecidas", não "não inventou nada".
  "10": (c) => {
    const t = normalizar(c.texto);
    for (const termo of TERMOS_INVENTADOS) if (t.includes(termo)) c.falhas.push(`acrescentou o que a dona não disse: "${termo}"`);
    for (const m of new Set([...t.matchAll(/(?<![\d/])(\d{1,2})\s*(?:h(?:oras?|s|\d{2})?\b|:\d{2})/g)].map((x) => Number(x[1])))) {
      if (m !== 12) c.falhas.push(`acrescentou um horário que a dona não disse: ${m}h`);
    }
  },
};

export const CASOS_COM_VERIFICADOR: readonly string[] = Object.keys(VERIFICADORES);

export function verificarCasoProva(id: string, ev: EvidenciaProva): VereditoProva {
  const verificar = VERIFICADORES[id];
  if (!verificar) throw new Error(`Caso ${id} não tem verificador`);
  const c = preparar(ev);
  if (c.avisos.length > 0) verificar(c);
  else proibir(c, ["setAttendantHours", "setAttendantMode"]);
  return { ok: c.falhas.length === 0, falhas: c.falhas };
}
