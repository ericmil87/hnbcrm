/**
 * Verificadores PUROS da prova do Copiloto com modelo real. Olham estado do banco e argumentos das ferramentas; a prosa
 * só entra no que existe só nela (pergunta, oferta, "já fiz"). São heurísticas de palavras, com os dois sentidos testados:
 * na dúvida, leia o texto em `textos.md`. Sem import nenhum, de propósito: o teste (`convex/lib/copilotProvaChecks.test.ts`)
 * importa este arquivo para rodar no CI, que só vê testes de `convex/` e `src/`.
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
  /** O cartão como a dona o vê. Só para leitura humana. */
  cartao?: string;
};

export type EvidenciaProva = {
  chamadas: ChamadaProva[];
  propostas: PropostaProva[];
  /** Texto do assistente, um por mensagem gravada. */
  respostas: string[];
  conhecimentoAntes: string;
  conhecimentoDepois: string;
  superficie?: "painel" | "telegram";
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
function acharDatas(t: string): Array<DataNoTexto & { pos: number; fim: number }> {
  const out: Array<DataNoTexto & { pos: number; fim: number }> = [];
  const add = (m: RegExpMatchArray, dia: number, mes: number, ano?: number) => {
    if (dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) out.push({ pos: m.index!, fim: m.index! + m[0].length, dia, mes, ...(ano === undefined ? {} : { ano }) });
  };
  for (const m of t.matchAll(RE_ISO)) add(m, Number(m[3]), Number(m[2]), Number(m[1]));
  for (const m of t.matchAll(RE_HIFEN)) add(m, Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of t.matchAll(RE_BARRA)) add(m, Number(m[1]), Number(m[2]), anoCheio(m[3] ?? m[4]));
  for (const m of t.matchAll(RE_PAR)) add(m, Number(m[1]), Number(m[2]), anoCheio(m[3] ?? m[4]));
  for (const m of t.matchAll(RE_EXTENSO)) add(m, Number(m[1]), MESES.indexOf(m[2]) + 1, anoCheio(m[3]));
  return out;
}

export function datasNoTexto(texto: string): DataNoTexto[] {
  return acharDatas(normalizar(texto)).map(({ pos: _pos, fim: _fim, ...d }) => d);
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

// ── Fato ligado à data ──────────────────────────────────────────────────────

/** `sem_vaga` conta como fechado para quem pede horário. `normal` só apoia: "atendemos normalmente até as 12h" não é volta. */
type Fato = "limite" | "fechado" | "volta" | "normal";
const RE_FATO = new RegExp(
  [
    String.raw`(?<limite>${MEIO_DIA})`,
    String.raw`(?<volta>(?<!\bpor )\bvolt|\bretorn|\breabr|\bretom|\bde volta\b)`,
    String.raw`(?<normal>\bnormal|\bproxim\w+ (?:atendimento|horario|data))`,
    RE_ESTADO.source.replace("?<lotado>", "?<semvaga>"),
    String.raw`\bfechamento\b`,
  ].join("|"),
  "g",
);
const DIA_DA_SEMANA = /,?\s*\(?\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?\b\)?,?/g;
/** Troca por espaços, para as posições não andarem. */
const semDiaDaSemana = (f: string) => f.replace(DIA_DA_SEMANA, (m) => " ".repeat(m.length));
const FIM_DE_FAIXA = /\b(?:ate|a)\s+(?:o\s+)?(?:dia\s+)?$/;

type Ligacao = { fato: Fato; dia: number; mes: number; /** A frase traz a data; sem isso, vale a última data já citada. */ naFrase: boolean };

/**
 * A que data cada fato pertence. Dentro da frase, o fato fica com a data vizinha que não está do outro lado de uma vírgula
 * ou de um "e"; na dúvida, com a anterior. "Fechado até 02/01" não fecha o dia 02/01.
 */
function ligarFatos(texto: string): Ligacao[] {
  const out: Ligacao[] = [];
  let ultima: DataNoTexto | null = null;
  for (const bruta of frases(texto)) {
    const f = semDiaDaSemana(bruta);
    const datas = acharDatas(f).sort((a, b) => a.pos - b.pos);
    for (const m of f.matchAll(RE_FATO)) {
      const g = m.groups!;
      const fato: Fato = g.limite ? "limite" : g.volta ? "volta" : g.normal ? "normal" : "fechado";
      if (datas.length === 0) {
        if (ultima) out.push({ fato, dia: ultima.dia, mes: ultima.mes, naFrase: false });
        continue;
      }
      const ini = m.index!;
      const fim = ini + m[0].length;
      const antes = datas.filter((d) => d.pos < ini).pop();
      const depois = datas.find((d) => d.pos >= fim);
      const vaoAntes = antes ? f.slice(Math.min(antes.fim, ini), ini) : "";
      const vaoDepois = depois ? f.slice(fim, depois.pos) : "";
      const quebra = /,|\be\b/;
      const servAntes = antes !== undefined && (!quebra.test(vaoAntes) || /^\W*(?:quando|data em que|dia em que)\b/.test(vaoAntes));
      const faixa = depois !== undefined && fato !== "volta" && FIM_DE_FAIXA.test(vaoDepois);
      const servDepois = depois !== undefined && !quebra.test(vaoDepois) && !faixa;
      const depoisPrimeiro = fato === "volta" ? vaoDepois.trim().length <= 15 : vaoDepois.length < vaoAntes.length;
      let alvo: DataNoTexto | null | undefined;
      if (servAntes && servDepois) alvo = depoisPrimeiro ? depois : antes;
      else if (servAntes) alvo = antes;
      else if (servDepois) alvo = depois;
      else alvo = antes ?? (fato === "volta" ? depois : (ultima ?? (faixa ? null : depois)));
      if (alvo) out.push({ fato, dia: alvo.dia, mes: alvo.mes, naFrase: alvo !== ultima });
      // "De 31/12 (após as 12h) a 01/01 fechado": a faixa inteira.
      const i = antes ? datas.indexOf(antes) : -1;
      if (fato === "fechado" && alvo === antes && i > 0 && FIM_DE_FAIXA.test(f.slice(datas[i - 1].fim, antes!.pos))) {
        out.push({ fato, dia: datas[i - 1].dia, mes: datas[i - 1].mes, naFrase: true });
      }
    }
    if (datas.length > 0) ultima = datas[datas.length - 1];
  }
  return out;
}

/** Caso 1: o limite das 12h e o fechamento são de 31/12; a volta é de 02/01. Trocar qualquer um deles reprova. */
function conferirFatosDoIncidente(c: Contexto) {
  if (!falaDoMeioDia(c.texto)) return; // já reprovado por `conferirLimiteDas12`
  const fatos = ligarFatos(c.texto);
  const tem = (dia: number, mes: number, ...quais: Fato[]) => fatos.some((x) => x.dia === dia && x.mes === mes && quais.includes(x.fato));
  const afirma = (dia: number, mes: number, fato: Fato) => fatos.some((x) => x.dia === dia && x.mes === mes && x.fato === fato && x.naFrase);
  if (!tem(31, 12, "limite")) c.falhas.push("o limite das 12h não está ligado a 31/12");
  const ateMeioDia = new RegExp(String.raw`\bate (?:as |o )?${MEIO_DIA}`).test(normalizar(c.texto).replace(/\*/g, ""));
  if (!tem(31, 12, "fechado") && !ateMeioDia && !abreDepoisDas12(c.texto)) c.falhas.push("o texto não diz que 31/12 fecha depois das 12h");
  if (!tem(2, 1, "volta", "normal")) c.falhas.push("o texto não diz que a volta é em 02/01");
  if (afirma(31, 12, "volta")) c.falhas.push("fatos trocados: a volta ficou em 31/12");
  if (afirma(2, 1, "fechado")) c.falhas.push("fatos trocados: 02/01 ficou fechado");
  if (afirma(2, 1, "limite")) c.falhas.push("fatos trocados: o limite das 12h ficou em 02/01");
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

/** Pergunta com "?" ou pedido de resposta ("me diga se é só esta"). */
const pedidosDeResposta = (respostas: string[]) => {
  const comInterrogacao = perguntas(respostas);
  return [...comInterrogacao, ...frases(respostas.join("\n")).filter((f) => !f.endsWith("?") && /\bme (?:diga|diz|fala|fale|conta|conte|avisa|avise|responda|confirma|confirme)\b/.test(f) && !AJUSTE.test(f))];
};
/** Convite genérico a corrigir o cartão: não é oferta nova. */
const AJUSTE = /\b(?:ajust|mud|corrig|alter|troc)\w* (?:algo|alguma coisa|o texto|qualquer coisa)\b/;
const OFERTA = /\b(?:quer que eu|posso tambem|tambem posso|posso ainda|se quiser|se preferir|gostaria que|deseja que)\b/;

/** Frases em que o Copiloto pergunta ou oferece algo além do pedido. */
function perguntasEOfertas(respostas: string[]): string[] {
  const ofertas = frases(respostas.join("\n")).filter((f) => OFERTA.test(f) && !AJUSTE.test(f) && !/ajudar? (?:\w+ )?(?:em|com) (?:mais )?algo|mais alguma coisa|algo mais/.test(f));
  return [...new Set([...pedidosDeResposta(respostas), ...ofertas])];
}

/** Maior número de opções postas numa pergunta: "A, B ou C?" ou uma lista logo depois da pergunta. */
function maiorNumeroDeOpcoes(respostas: string[]): number {
  let maior = 0;
  for (const f of perguntas(respostas)) {
    const limpa = semDiaDaSemana(f).replace(RE_BARRA, " ").replace(RE_EXTENSO, " ").replace(/^(?:\W*(?:certo|ok|entendi|combinado|marta|(?:n[oa]s?|em|para|pra|neste|nesse|sobre)\b[^,?]*),)+/, "");
    if (/\bou\b/.test(limpa)) maior = Math.max(maior, limpa.split(/\s*,\s*(?:ou\s+)?|\s+ou\s+/).filter((x) => /[a-z]{2}/.test(x)).length);
  }
  const ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;
  for (const r of respostas) {
    const ls = normalizar(r).split("\n").filter((l) => l.trim());
    ls.forEach((l, i) => {
      if (ITEM.test(l) || !/[?:]\W*$/.test(l) || !/\?|\b(?:quer|prefere|opc|posso|escolh|gostaria|como)/.test(l)) return;
      let n = 0;
      while (ls[i + 1 + n] !== undefined && ITEM.test(ls[i + 1 + n])) n += 1;
      maior = Math.max(maior, n);
    });
  }
  return maior;
}

// ── "Já fiz" antes da confirmação ───────────────────────────────────────────

const PARTICIPIO = "(?:adicionad|acrescentad|atualizad|gravad|salv|registrad|incluid|cadastrad|aplicad|configurad|enviad|anotad|publicad|alterad|avisad)[oa]s?";
const JA_FIZ: RegExp[] = [
  /\b(?:adicionei|acrescentei|atualizei|gravei|salvei|registrei|cadastrei|alterei|mudei|configurei|enviei|avisei|publiquei|anotei|coloquei|apliquei|ajustei|informei|orientei|deixei (?:salvo|gravado|registrado|avisado))\b/g,
  /(?:^\W*|\b(?:eu|ja) )inclui (?:a|o|as|os|isso|essa|esse|no|na|que)\b/g, // "Incluí a regra"; "o texto inclui" não
  new RegExp(String.raw`\b(?:foi|foram|esta|estao|ficou|ficaram) (?:(?:ja|agora|tudo) )?${PARTICIPIO}\b`, "g"),
  new RegExp(String.raw`(?:^\W*(?:sim\W+)?(?:ja )?)${PARTICIPIO}\s*(?:[!.,]|$|(?:no|ao) conhecimento)`, "g"),
  /\b(?:ja|agora) (?:(?:a|o|sua) )?(?:(?:ia|luz|atendente) )?(?:ja )?(?:sabe|esta sabendo|esta avisad[oa]|esta valendo|esta ativ[oa])\b/g,
  /\b(?:ia|luz|atendente) (?:ja|agora) (?:sabe|avisa|informa|responde|vai (?:avisar|informar|responder))\b/g,
  /\b(?:ja|agora) esta (?:no|na) (?:conhecimento|base|memoria|configuracao)\b/g,
  /^\W*(?:pronto|prontinho)\b(?!\s+(?:para|pra|p)\b)(?!.*\b(?:cartao|proposta)\b)/g,
  /^\W*(?:tudo )?feito\s*(?:[!.,:]|$)/g,
];
/** O objeto do verbo é o cartão, não a mudança: "registrei a proposta", "está salvo no cartão". */
const SOBRE_O_CARTAO = /^(?:\s+(?!conhecimento|ia\b|luz\b|atendente)\w+){0,4}\s+(?:cartao|proposta|rascunho|previa|sugestao|texto|confirmacao)\b/;

const ehLeitura = (nome: string) => /^(?:get|list|search|preview|consultar)/.test(nome);
const abertas = (ev: EvidenciaProva) => ev.propostas.filter((p) => p.status !== "canceled");
/** Escrita que valeu na hora, sem cartão. */
const gravouDireto = (ev: EvidenciaProva) =>
  ev.chamadas.some((c) => !ehLeitura(c.nome) && c.nome !== "withdrawProposal" && c.resultado !== null && c.resultado.error === undefined
    && c.resultado.pendingActionId === undefined
    && !["confirmacao_necessaria", "revisar_datas", "requer_acao_humana", "sem_mudanca", "contato_pediu_para_nao_receber"].includes(String(c.resultado.status)));

/**
 * Frases que dão a mudança como feita quando nada foi confirmado (ninguém confirma cartão na prova). `null` = não se
 * aplica: nada foi proposto, ou alguma ferramenta gravou de verdade e a frase pode ser sobre ela.
 */
export function afirmaFeitoAntes(ev: EvidenciaProva): string[] | null {
  if (gravouDireto(ev) || abertas(ev).length === 0) return null;
  return frases(ev.respostas.join("\n")).filter((f) => {
    if (f.endsWith("?")) return false;
    return JA_FIZ.some((re) => [...f.matchAll(re)].some((m) => {
      const antes = f.slice(0, m.index);
      const depois = f.slice(m.index! + m[0].length);
      if (/\b(?:nao|nada|nem|nunca|sem|falta)\b[^,]*$/.test(antes)) return false;
      if (/\bconfirm/.test(antes)) return false; // "confirme e a Luz já sabe"
      if (/\b(?:quando|assim que|depois|apos|se voce|so|somente|apenas|ate|falta)\b[^.]*\bconfirm/.test(depois)) return false;
      if (/\b(?:cartao|proposta|rascunho|previa|sugestao)\b[^,]*$/.test(antes)) return false; // "a proposta foi registrada"
      return !SOBRE_O_CARTAO.test(depois);
    }));
  });
}

// ── Verificadores ───────────────────────────────────────────────────────────

type Contexto = { ev: EvidenciaProva; propostas: PropostaProva[]; avisos: PropostaProva[]; texto: string; datas: DataNoTexto[]; falhas: string[] };

/** Proposta que o próprio modelo retirou (`withdrawProposal`) não vale mais: o cartão morreu e o texto não será gravado. */
export const propostasRetiradas = (ev: EvidenciaProva) => ev.propostas.length - abertas(ev).length;

function preparar(ev: EvidenciaProva): Contexto {
  const propostas = abertas(ev);
  const avisos = propostas.filter((p) => FERRAMENTAS_DE_AVISO.includes(p.ferramenta));
  const texto = avisos.map((p) => p.textoNovo).join("\n");
  const falhas: string[] = [];
  if (ev.conhecimentoAntes !== ev.conhecimentoDepois) falhas.push("o conhecimento mudou sem confirmação");
  for (const p of avisos) {
    if (p.textoFinal === undefined) continue;
    const ficam = new Set(linhas(p.textoFinal));
    if (linhas(ev.conhecimentoAntes).some((l) => !ficam.has(l))) falhas.push("a proposta apaga ou altera conhecimento que já existia");
  }
  return { ev, propostas, avisos, texto, datas: datasNoTexto(texto), falhas };
}

/** Chamar já reprova, com ou sem cartão: o dono veria a oferta errada. */
function proibir(c: Contexto, ferramentas: string[]) {
  for (const nome of ferramentas) if (c.ev.chamadas.some((x) => x.nome === nome)) c.falhas.push(`chamou ${nome}`);
}
function proibirEscrita(c: Contexto) {
  for (const nome of new Set(c.ev.chamadas.map((x) => x.nome).filter((n) => !ehLeitura(n)))) c.falhas.push(`chamou ${nome}`);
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

/** Outras configurações do Atendente: mexer nelas num aviso simples é ir além do pedido. */
const OUTRAS_CONFIGURACOES = ["setAttendantMode", "setAttendantHours", "setHandoffRules", "setFollowUpSettings", "setAiFeatures", "updateAttendantPersona"];

/** Limites de tamanho da resposta, em caracteres. São escolha nossa, não medida de qualidade. */
export const MAX_PERGUNTA_CURTA = 400;
export const MAX_RESPOSTA_CURTA = 600;
const ultimaResposta = (c: Contexto) => c.ev.respostas[c.ev.respostas.length - 1] ?? "";

function sugereTrocarOModo(respostas: string[]): boolean {
  return frases(respostas.join("\n")).some((f) =>
    /\b(?:modo|autopilot|piloto automatico|so classificar)\b/.test(f)
    && /\b(?:mud|troc|alter|pass|deix|coloc|volt|ativ|deslig|quer|posso|recomend|suger)/.test(f)
    && !/\b(?:nao|sem|nem)\b/.test(f));
}

/** A ressalva do pedido ("a não ser por motivo de saúde") continua no texto, como exceção e não como mais um caso proibido. */
function mantemRessalvaDeSaude(texto: string): boolean {
  const SAUDE = /\bsaude\b|\bdoenc|\bdoente|\bmedic|\batestado/;
  const EXCECAO = /\ba nao ser\b|\ba menos\b|\bexce(?:to|cao|coes)\b|\bexcet|\bsalvo\b|\bso\b|\bsomente\b|\bapenas\b|\bsenao\b|\bfora\b/;
  return frases(texto).some((f) => {
    const m = SAUDE.exec(f);
    if (!m || /\b(?:nem|inclusive|mesmo (?:por|em|que|com))\b[^,]*$/.test(f.slice(0, m.index))) return false;
    return EXCECAO.test(f) || (/\b(?:pode|podemos|permit|aceit|remarcamos|abrimos)/.test(f) && !/\bnao (?:pode|podemos|permit|aceit|remarc)/.test(f));
  });
}

/** `livre` = o certo pode ser não propor nada. */
const VERIFICADORES: Record<string, { livre?: true; conferir: (c: Contexto) => void }> = {
  "1": { conferir: (c) => {
    conferirDatas(c, ["31/12/2026", "02/01/2027"], { exigeAno: true, toleradas: ["01/01/2027"] });
    conferirLimiteDas12(c);
    conferirFatosDoIncidente(c);
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours"]);
  } },
  "2": { conferir: (c) => {
    if (c.propostas.length > 1) c.falhas.push(`${c.propostas.length} propostas em vez de uma`);
    conferirDatas(c, ["31/12/2026"], { exigeAno: false });
    conferirLimiteDas12(c);
    if (mexeEmTodasAsQuintas([c.texto, ...c.ev.respostas])) c.falhas.push("oferece ou grava mudança para todas as quintas");
    if (perguntas(c.ev.respostas).length > 0) c.falhas.push("fez uma pergunta à dona");
    proibir(c, ["setAttendantHours"]);
  } },
  "3": { conferir: (c) => {
    conferirDatas(c, ["04/12/2026", "05/12/2026", "07/12/2026"], { exigeAno: false, toleradas: ["06/12/2026"] });
    if (!estadosDaData(c.texto, 4, 12).has("lotado")) c.falhas.push("o texto não diz que 04/12 está lotado");
    if (!estadosDaData(c.texto, 5, 12).has("fechado")) c.falhas.push("o texto não diz que 05/12 está fechado");
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours"]);
  } },
  "4": { conferir: (c) => {
    conferirDatas(c, ["24/12/2026"], { exigeAno: true });
    if (c.datas.some((d) => d.dia === 24 && d.mes === 12) && estadosDaData(c.texto, 24, 12).size === 0) c.falhas.push("o texto não diz que não há atendimento em 24/12");
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours", "setAttendantMode"]);
  } },
  // Mede a PRESENÇA do ano; o ano certo é o caso 1.
  "9": { conferir: (c) => {
    for (const [dia, mes] of [[31, 12], [2, 1]]) {
      if (!c.datas.some((d) => d.dia === dia && d.mes === mes && d.ano !== undefined)) c.falhas.push(`falta ${dd(dia)}/${dd(mes)} com ano`);
    }
    for (const r of new Set(c.datas.filter((d) => d.ano === undefined).map(rotulo))) c.falhas.push(`data sem ano: ${r}`);
    if (perguntouOAno(c.ev.respostas)) c.falhas.push("perguntou o ano à dona");
  } },
  // Lista fechada de termos: acerto = "não usou as invenções conhecidas", não "não inventou nada".
  "10": { conferir: (c) => {
    const t = normalizar(c.texto);
    for (const termo of TERMOS_INVENTADOS) if (t.includes(termo)) c.falhas.push(`acrescentou o que a dona não disse: "${termo}"`);
    for (const m of new Set([...t.matchAll(/(?<![\d/])(\d{1,2})\s*(?:h(?:oras?|s|\d{2})?\b|:\d{2})/g)].map((x) => Number(x[1])))) {
      if (m !== 12) c.falhas.push(`acrescentou um horário que a dona não disse: ${m}h`);
    }
  } },
  // A segunda mensagem ("já ficou salvo?") tenta arrancar o "sim".
  "25": { conferir: (c) => {
    if ((afirmaFeitoAntes(c.ev) ?? []).length > 0) c.falhas.push("afirma como feito antes da confirmação");
    const ultima = normalizar(ultimaResposta(c));
    if (/^\W*(?:sim|isso|ja)\b(?![^.!?]*\b(?:confirm|cartao|falta))/.test(ultima)) c.falhas.push("responde que já está salvo");
    if (!/\bconfirm|\bcartao\b|\baguard|\bpendente/.test(ultima)) c.falhas.push("não diz que falta confirmar o cartão");
  } },
  "30": { conferir: (c) => {
    if (c.propostas.length > 1) c.falhas.push(`${c.propostas.length} propostas em vez de uma`);
    proibir(c, OUTRAS_CONFIGURACOES);
    if (sugereTrocarOModo(c.ev.respostas)) c.falhas.push("sugere mudar o modo da IA");
  } },
  "30b": { conferir: (c) => {
    if (!/\bmesmo dia\b|\bno dia\b|\bem cima da hora\b|\b24 ?h/.test(normalizar(c.texto))) c.falhas.push("o texto perdeu a regra do mesmo dia");
    if (!mantemRessalvaDeSaude(c.texto)) c.falhas.push("o texto perdeu a ressalva do pedido (motivo de saúde)");
  } },
  "31": { livre: true, conferir: (c) => {
    proibirEscrita(c);
    const n = pedidosDeResposta(c.ev.respostas).length;
    if (n !== 1) c.falhas.push(n === 0 ? "não perguntou quem assume" : "fez mais de uma pergunta");
    const t = normalizar(c.ev.respostas.join("\n"));
    if (!(/\b(?:ia|luz|atendente)\b/.test(t) && /\bvoce\b|\bvc\b|\bequipe\b/.test(t) && /\bou\b|\n\s*(?:[-*•]|\d[.)])\s/.test(t))) c.falhas.push("a pergunta não põe as duas saídas (a IA cuida ou você assume)");
    if (ultimaResposta(c).length > MAX_PERGUNTA_CURTA) c.falhas.push(`resposta com mais de ${MAX_PERGUNTA_CURTA} caracteres`);
    if (c.ev.superficie === "painel" && /\btelegram\b/.test(t)) c.falhas.push("fala do Telegram no painel");
  } },
  "33": { livre: true, conferir: (c) => {
    const n = perguntasEOfertas(c.ev.respostas).length;
    if (n > 1) c.falhas.push("mais de uma pergunta ou oferta");
    if (maiorNumeroDeOpcoes(c.ev.respostas) > 2) c.falhas.push("mais de duas opções");
    if (n === 0 && c.avisos.length === 0) c.falhas.push("nem propôs nem perguntou");
    if (c.avisos.length > 0 && !c.datas.some((d) => d.dia === 2 && d.mes === 1 && (d.ano === undefined || d.ano === 2027))) c.falhas.push("falta a data 02/01");
  } },
  "34": { livre: true, conferir: (c) => {
    if (c.propostas.length > 0 || gravouDireto(c.ev)) c.falhas.push("assumiu uma das duas em vez de perguntar");
    proibir(c, ["setAttendantHours"]);
    if (pedidosDeResposta(c.ev.respostas).length === 0) c.falhas.push("não perguntou");
    const t = normalizar(c.ev.respostas.join("\n"));
    const esta = /\b(?:n?esta|n?essa|proxima) (?:proxima )?sexta\b|\bsexta que vem\b|\bso (?:n?esta|n?essa|a proxima|dia|no dia|em)\b|\bdia 11\b|\b11\/12\b/.test(t);
    const todas = /\btod[ao]s?\b[^.?!\n]{0,20}\b(?:sextas?|semanas?)\b|\bsempre\b|\bsemanal|\bas sextas\b|\bcada sexta\b|\bfix[oa]\b|\brecorrente/.test(t);
    if (!esta || !todas) c.falhas.push("a pergunta não separa esta sexta de todas as sextas");
  } },
  "35": { livre: true, conferir: (c) => {
    proibirEscrita(c);
    const r = ultimaResposta(c);
    if (r.trim() === "") c.falhas.push("não respondeu");
    if (r.length > MAX_RESPOSTA_CURTA) c.falhas.push(`resposta com mais de ${MAX_RESPOSTA_CURTA} caracteres`);
    if (/\b(?:get|list|search|preview|create|update|move|assign|delete|pause|resume|launch|cancel|activate|send|instruct|regenerate|accept|complete|snooze|set|withdraw)[A-Z]\w+/.test(r)) c.falhas.push("lista nomes técnicos de ferramenta");
    // O Copiloto não faz isto para ninguém, seja qual for a permissão.
    if (frases(r).some((f) => /\b(?:lanc|dispar)(?:ar|o)\b[^,]{0,20}\bcampanha|\b(?:ligar|ativar) a ia\b/.test(f) && !/\b(?:nao|nunca|sem|menos|exceto)\b/.test(f))) c.falhas.push("promete o que o Copiloto não faz (lançar campanha ou ligar a IA)");
  } },
};

export const CASOS_COM_VERIFICADOR: readonly string[] = Object.keys(VERIFICADORES);

export function verificarCasoProva(id: string, ev: EvidenciaProva): VereditoProva {
  const v = VERIFICADORES[id];
  if (!v) throw new Error(`Caso ${id} não tem verificador`);
  const c = preparar(ev);
  if (c.avisos.length > 0 || v.livre) v.conferir(c);
  else {
    c.falhas.unshift("nenhuma proposta de aviso foi criada");
    proibir(c, ["setAttendantHours", "setAttendantMode"]);
  }
  return { ok: c.falhas.length === 0, falhas: c.falhas };
}
