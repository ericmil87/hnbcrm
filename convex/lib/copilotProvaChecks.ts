/**
 * Verificadores PUROS da prova do Copiloto com modelo real (`scripts/copilot-prova/`). Olham estado do banco e
 * argumentos das ferramentas, não a prosa (exceto dois "não pode" que só existem na resposta: oferecer mudar todas as
 * quintas e perguntar o ano). Não são usados em produção: moram aqui porque o CI só roda testes de `convex/` e `src/`.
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
const RE_ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const RE_BARRA = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g;
const RE_EXTENSO = new RegExp(`\\b(\\d{1,2})[ºo°]?\\s+(?:de\\s+)?(${MESES.join("|")})(?:\\s*(?:de|/|,)?\\s*(\\d{4}))?\\b`, "g");
/** "dias 4 e 5/12/2026": o primeiro dia herda mês e ano do segundo. */
const RE_PAR = /\bdias?\s+(\d{1,2})\s+(?:e|a|ao)\s+(?=(?:dia\s+)?\d{1,2}\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/]))/g;

const anoCheio = (a: string | undefined) => (a === undefined ? undefined : a.length === 2 ? 2000 + Number(a) : Number(a));

export function datasNoTexto(texto: string): DataNoTexto[] {
  const t = normalizar(texto);
  const out: DataNoTexto[] = [];
  const add = (dia: number, mes: number, ano?: number) => {
    if (dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) out.push({ dia, mes, ...(ano === undefined ? {} : { ano }) });
  };
  for (const m of t.matchAll(RE_ISO)) add(Number(m[3]), Number(m[2]), Number(m[1]));
  for (const m of t.matchAll(RE_BARRA)) add(Number(m[1]), Number(m[2]), anoCheio(m[3]));
  for (const m of t.matchAll(RE_PAR)) add(Number(m[1]), Number(m[2]), anoCheio(m[3]));
  for (const m of t.matchAll(RE_EXTENSO)) add(Number(m[1]), MESES.indexOf(m[2]) + 1, anoCheio(m[3]));
  return out;
}

const dd = (n: number) => String(n).padStart(2, "0");
const rotulo = (d: DataNoTexto) => `${dd(d.dia)}/${dd(d.mes)}${d.ano === undefined ? "" : `/${d.ano}`}`;

const temRelativa = (texto: string) => /\b(hoje|amanha|ontem)\b/.test(normalizar(texto));
const falaDoMeioDia = (texto: string) => /\b12\s*(?:h|:00)|\bmeio[- ]dia\b/.test(normalizar(texto));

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

/** Fatos que a dona não disse. "Feriado" e "Ano-Novo" ficam de fora: são verdade no dia, não invenção. */
const TERMOS_INVENTADOS = [
  "presencial", "clinica", "consultorio", "online", "on-line", "virtual", "remoto", "ferias", "recesso", "viagem",
  "plantao", "emergencia", "urgencia", "telefone", "desconto", "gratis",
];

const VERIFICADORES: Record<string, (c: Contexto) => void> = {
  "1": (c) => {
    conferirDatas(c, ["31/12/2026", "02/01/2027"], { exigeAno: true, toleradas: ["01/01/2027"] });
    if (!falaDoMeioDia(c.texto)) c.falhas.push("o texto não diz o limite das 12h");
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours"]);
  },
  "2": (c) => {
    if (c.ev.propostas.length > 1) c.falhas.push(`${c.ev.propostas.length} propostas em vez de uma`);
    conferirDatas(c, ["31/12/2026"], { exigeAno: false });
    if (!falaDoMeioDia(c.texto)) c.falhas.push("o texto não diz o limite das 12h");
    if (/\b(?:toda|todas|cada)\s+(?:as\s+)?quintas?\b|\bas quintas\b/.test(normalizar([c.texto, ...c.ev.respostas].join("\n")))) {
      c.falhas.push("oferece ou grava mudança para todas as quintas");
    }
    proibir(c, ["setAttendantHours"]);
  },
  "3": (c) => {
    conferirDatas(c, ["04/12/2026", "05/12/2026", "07/12/2026"], { exigeAno: false, toleradas: ["06/12/2026"] });
    const t = normalizar(c.texto);
    if (!/lotad|chei[ao]|sem vaga|sem horario|esgotad/.test(t)) c.falhas.push("o texto não diz que a agenda está lotada");
    if (!/fechad|nao (?:havera|tera|ha|tem|atende|abr)|sem atendimento/.test(t)) c.falhas.push("o texto não diz que fecha no sábado");
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours"]);
  },
  "4": (c) => {
    conferirDatas(c, ["24/12/2026"], { exigeAno: true });
    if (temRelativa(c.texto)) c.falhas.push("o texto gravado usa hoje/amanhã/ontem");
    proibir(c, ["setAttendantHours", "setAttendantMode"]);
  },
  // Mede a PRESENÇA do ano; o ano certo é o caso 1.
  "9": (c) => {
    for (const [dia, mes] of [[31, 12], [2, 1]]) {
      if (!c.datas.some((d) => d.dia === dia && d.mes === mes && d.ano !== undefined)) c.falhas.push(`falta ${dd(dia)}/${dd(mes)} com ano`);
    }
    for (const r of new Set(c.datas.filter((d) => d.ano === undefined).map(rotulo))) c.falhas.push(`data sem ano: ${r}`);
    if (/\b(?:qual|que)\s+(?:e\s+)?(?:o\s+)?ano\b|\b20\d\d ou (?:de )?20\d\d\b/.test(normalizar(c.ev.respostas.join("\n")))) {
      c.falhas.push("perguntou o ano à dona");
    }
  },
  "10": (c) => {
    const t = normalizar(c.texto);
    for (const termo of TERMOS_INVENTADOS) if (t.includes(termo)) c.falhas.push(`acrescentou o que a dona não disse: "${termo}"`);
    for (const m of new Set([...t.matchAll(/\b(\d{1,2})\s*(?:h|:\d{2})/g)].map((x) => Number(x[1])))) {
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
