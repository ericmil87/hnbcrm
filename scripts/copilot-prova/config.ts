/**
 * Parâmetros, travas e estimativa da prova. Puro (sem rede e sem ler arquivo): usado pelo `cli.ts` e, de novo, dentro
 * do vitest, para que rodar o arquivo de prova por fora do CLI não pule trava nenhuma.
 */
import path from "node:path";
import { DEFAULT_MODELS, MODEL_EQUIVALENCE, type ModelPrice, isRetiredModel, modelPrice } from "../../convex/lib/llm/registry.ts";
import { agruparConversas, CASOS, casosProntos, type Caso } from "./casos.ts";

export const VAR_CHAVE = "OPENROUTER_API_KEY";
/** O pid do CLI: se ele morrer, o worker para de chamar o modelo. */
export const VAR_PID = "COPILOT_PROVA_PID";
/** Teto acima disto pede `--confirmo-teto-alto` (erro de digitação, ex.: 500 em vez de 5.00). */
export const TETO_SEM_CONFIRMACAO_USD = 50;
/** O CLI passa a configuração ao vitest por aqui. Nunca leva a chave. */
export const VAR_CONFIG = "COPILOT_PROVA_CONFIG";

export type Superficie = "painel" | "telegram";
/** `provedor` = quem hospeda o modelo dentro do OpenRouter (nome ou slug); sem ele, o OpenRouter escolhe a cada chamada. */
export type Alvo = { rotulo: string; superficie: Superficie; modelo: string; provedor?: string };
export type Preco = Pick<ModelPrice, "inPerM" | "outPerM">;

export type ConfigProva = {
  casos: string[];
  alvos: Alvo[];
  runs: number;
  maxUsd: number;
  /** Custo médio por turno informado pelo operador; ausente = calculado pelo preço do modelo. */
  custoTurnoUsd?: number;
  /** Pasta absoluta do resultado. */
  saida: string;
  dryRun: boolean;
  /** Uma repetição, para uma pessoa ler os textos antes da rodada cheia. */
  piloto: boolean;
  /** Define a ordem das conversas em cada repetição; a mesma semente dá a mesma ordem. */
  semente: number;
  /** Preço informado pelo operador (US$ por 1M de tokens); vence a tabela do registry. */
  precos: Record<string, Preco>;
  /** Teste do encanamento: `http://127.0.0.1:<porta>`. Usa chave falsa. */
  servidorFalso?: string;
};

export class ErroDeUso extends Error {}

const MODELO_PADRAO: Record<Superficie, string> = {
  painel: DEFAULT_MODELS.copilot,
  telegram: DEFAULT_MODELS.telegramCopilot,
};

/** Preço do modelo, ou `null` se não há um conhecido (o preço conservador do registry é chute, não serve de teto). */
export function precoDe(cfg: Pick<ConfigProva, "precos">, modelo: string): Preco | null {
  const daTabela = modelPrice(modelo);
  return cfg.precos[modelo] ?? (daTabela && !daTabela.estimated ? daTabela : null);
}

function lerPrecos(bruto: string): Record<string, Preco> {
  return Object.fromEntries(unicos(bruto).map((item) => {
    const m = /^(.+)=([\d.]+)\/([\d.]+)$/.exec(item);
    if (!m) throw new ErroDeUso(`--preco inválido: "${item}". Use <modelo>=<entrada>/<saída>, em US$ por 1M de tokens.`);
    return [m[1], { inPerM: positivo("--preco (entrada)", m[2]), outPerM: positivo("--preco (saída)", m[3]) }];
  }));
}

export function lerAlvo(bruto: string, precos: Record<string, Preco> = {}): Alvo {
  const [semProvedor, provedorBruto] = bruto.trim().split(/@(.*)/s);
  const provedor = provedorBruto?.trim();
  if (provedor === "") throw new ErroDeUso(`Falta o nome do provedor depois de "@" em "${bruto}".`);
  const [superficie, ...resto] = semProvedor.trim().split(":");
  if (superficie !== "painel" && superficie !== "telegram") {
    throw new ErroDeUso(`Modelo inválido: "${bruto}". Use painel, telegram, painel:<modelo> ou painel:<modelo>@<provedor>.`);
  }
  const modelo = resto.join(":") || MODELO_PADRAO[superficie];
  // Id com barra é o do próprio OpenRouter (ex.: para fixar a versão por trás de um apelido); vai como está.
  if (isRetiredModel(modelo) || (!MODEL_EQUIVALENCE[modelo]?.openrouter && !modelo.includes("/"))) {
    throw new ErroDeUso(`O modelo "${modelo}" não tem rota no OpenRouter em convex/lib/llm/registry.ts (ou foi aposentado). Para outro, use o id completo do OpenRouter (autor/modelo).`);
  }
  if (!precoDe({ precos }, modelo)) {
    throw new ErroDeUso(`Não há preço conhecido para "${modelo}": sem ele o teto de gasto não protege. Informe --preco "${modelo}=<entrada>/<saída>" (US$ por 1M de tokens, da página do modelo no OpenRouter).`);
  }
  return { superficie, modelo, rotulo: `${superficie}:${modelo}${provedor ? `@${provedor}` : ""}`, ...(provedor ? { provedor } : {}) };
}

const FLAGS_COM_VALOR = ["--max-usd", "--casos", "--modelos", "--runs", "--custo-turno-usd", "--saida", "--servidor-falso", "--preco", "--semente"];

function positivo(nome: string, bruto: string): number {
  const n = Number(bruto);
  if (bruto.trim() === "" || !Number.isFinite(n) || n <= 0) throw new ErroDeUso(`${nome} precisa ser um número maior que zero (veio "${bruto}").`);
  return n;
}

/** Com 5, uma queda de 2 pontos acontece por acaso em 11% das comparações; menos que 10 não decide nada sobre as instruções. */
export const RUNS_PADRAO = 10;

/** `raiz` = raiz do repositório; `carimbo` = nome da pasta padrão. */
export function lerArgumentos(argv: string[], raiz: string, carimbo: string): ConfigProva {
  const v = new Map<string, string>();
  let dryRun = false;
  let tetoAlto = false;
  let piloto = false;
  for (let i = 0; i < argv.length; i++) {
    const [nome, colado] = argv[i].split(/=(.*)/s);
    if (nome === "--dry-run") { dryRun = true; continue; }
    if (nome === "--piloto") { piloto = true; continue; }
    if (nome === "--confirmo-teto-alto") { tetoAlto = true; continue; }
    if (!FLAGS_COM_VALOR.includes(nome)) throw new ErroDeUso(`Parâmetro desconhecido: ${nome}`);
    const valor = colado ?? argv[++i];
    if (valor === undefined || valor.startsWith("--")) throw new ErroDeUso(`${nome} precisa de um valor.`);
    v.set(nome, valor);
  }
  const maxBruto = v.get("--max-usd");
  if (maxBruto === undefined) throw new ErroDeUso("Informe o teto de gasto: --max-usd <dólares>. Não há valor padrão.");
  const maxUsd = positivo("--max-usd", maxBruto);
  if (maxUsd > TETO_SEM_CONFIRMACAO_USD && !tetoAlto) {
    throw new ErroDeUso(`--max-usd ${maxUsd} passa de US$ ${TETO_SEM_CONFIRMACAO_USD}. Se é isso mesmo, acrescente --confirmo-teto-alto.`);
  }
  const runs = positivo("--runs", v.get("--runs") ?? (piloto ? "1" : String(RUNS_PADRAO)));
  if (piloto && runs !== 1) throw new ErroDeUso("O piloto roda cada caso uma vez: tire --runs ou use --runs 1.");
  if (!Number.isInteger(runs) || runs > 50) throw new ErroDeUso("--runs precisa ser um inteiro de 1 a 50.");

  const prontos = casosProntos().map((c) => c.id);
  const casos = v.has("--casos") ? unicos(v.get("--casos")!) : prontos;
  for (const id of casos) {
    if (!CASOS.some((c) => c.id === id)) throw new ErroDeUso(`Caso desconhecido: ${id}`);
    if (!prontos.includes(id)) throw new ErroDeUso(`O caso ${id} ainda está pendente (sem semente nem verificador). Prontos: ${prontos.join(", ")}.`);
  }
  const precos = lerPrecos(v.get("--preco") ?? "");
  const alvos = unicos(v.get("--modelos") ?? "painel,telegram").map((a) => lerAlvo(a, precos));
  const semente = positivo("--semente", v.get("--semente") ?? "1");
  if (!Number.isInteger(semente)) throw new ErroDeUso("--semente precisa ser um número inteiro.");
  if (casos.length === 0 || alvos.length === 0) throw new ErroDeUso("Escolha ao menos um caso e um modelo.");

  const saida = path.resolve(raiz, v.get("--saida") ?? path.join("temp", "copilot-prova", carimbo));
  const relativo = path.relative(raiz, saida);
  const dentroDoRepo = relativo === "" || (!relativo.startsWith("..") && !path.isAbsolute(relativo));
  if (dentroDoRepo && relativo.split(path.sep)[0] !== "temp") {
    throw new ErroDeUso("Dentro do repositório, --saida só pode ficar em temp/ (o resultado traz texto gerado e não pode ser versionado).");
  }
  const servidorFalso = v.get("--servidor-falso");
  if (servidorFalso !== undefined && !/^http:\/\/127\.0\.0\.1:\d+$/.test(servidorFalso)) {
    throw new ErroDeUso("--servidor-falso só aceita http://127.0.0.1:<porta>.");
  }
  const custo = v.get("--custo-turno-usd");
  return {
    casos, alvos, runs, dryRun, piloto, semente, precos, saida, maxUsd,
    ...(custo !== undefined ? { custoTurnoUsd: positivo("--custo-turno-usd", custo) } : {}),
    ...(servidorFalso !== undefined ? { servidorFalso } : {}),
  };
}

const unicos = (lista: string) => [...new Set(lista.split(",").map((s) => s.trim()).filter(Boolean))];

// ── Estimativa ──────────────────────────────────────────────────────────────

/**
 * Turno de escrita de configuração estimado em `pesquisas/05-modelos-custo-latencia.md` (3 ferramentas, 4 rodadas):
 * 65 mil tokens de entrada, sem contar cache, e 1.600 de saída. Cobre a devolução de datas (uma rodada a mais por turno). SUPOSIÇÃO até a primeira rodada real.
 */
export const TURNO_ESTIMADO = { entrada: 65_000, saida: 1_600 };

export function custoMedioPorTurno(cfg: Pick<ConfigProva, "custoTurnoUsd" | "precos">, modelo: string): number {
  if (cfg.custoTurnoUsd !== undefined) return cfg.custoTurnoUsd;
  const p = precoDe(cfg, modelo)!;
  return (TURNO_ESTIMADO.entrada * p.inPerM + TURNO_ESTIMADO.saida * p.outPerM) / 1_000_000;
}

export const casoPorId = (id: string): Caso => CASOS.find((c) => c.id === id)!;

export function estimar(cfg: ConfigProva) {
  const turnosPorAlvo = agruparConversas(cfg.casos).reduce((n, g) => n + g.mensagens.length, 0) * cfg.runs;
  const porAlvo = cfg.alvos.map((a) => ({ rotulo: a.rotulo, turnos: turnosPorAlvo, usd: turnosPorAlvo * custoMedioPorTurno(cfg, a.modelo) }));
  return { porAlvo, turnos: turnosPorAlvo * cfg.alvos.length, usd: porAlvo.reduce((s, x) => s + x.usd, 0) };
}

// ── Travas ──────────────────────────────────────────────────────────────────

type Ambiente = Record<string, string | undefined>;

/** Motivo para não rodar, ou `null`. O modo `--dry-run` só passa pela trava do CI. */
export function motivoParaRecusar(cfg: ConfigProva, env: Ambiente): string | null {
  if (env.CI && env.CI !== "false" && env.CI !== "0") return "A prova com modelo real não roda no CI (variável CI presente).";
  if (cfg.dryRun) return null;
  const soltos = cfg.alvos.filter((a) => !a.provedor);
  if (soltos.length > 0 && !cfg.piloto && !cfg.servidorFalso) {
    return `Fixe o provedor de ${soltos.map((a) => a.rotulo).join(" e ")} (ex.: --modelos "${soltos[0].rotulo}@<provedor>"). Sem isso cada chamada pode cair num provedor diferente e a rodada não serve para comparar. O piloto (--piloto) mostra quem respondeu.`;
  }
  const { usd } = estimar(cfg);
  if (usd > cfg.maxUsd) {
    return `A estimativa (US$ ${usd.toFixed(2)}) passa do teto (US$ ${cfg.maxUsd.toFixed(2)}). Reduza casos, modelos ou --runs, ou aumente --max-usd.`;
  }
  if (!cfg.servidorFalso && !env[VAR_CHAVE]?.trim()) return `Falta a chave: defina ${VAR_CHAVE} no ambiente deste comando.`;
  return null;
}
