/** Laço da prova: modelos × casos × repetições, com teto, e o resultado gravado a cada repetição. */
import fs from "node:fs";
import path from "node:path";
import { type EvidenciaProva, verificarCasoProva } from "../../convex/lib/copilotProvaChecks";
import { acertosExigidos } from "./casos";
import { casoPorId, type ConfigProva, custoMedioPorTurno, estimar, motivoParaRecusar, VAR_CHAVE } from "./config";
import { fetchComTeto, novoGasto } from "./gasto";
import { type Juiz, juizDesligado } from "./juiz";
import { type ResultadoDoTurno, rodarCaso } from "./turno";

/** `falha_tecnica` (rede, provedor, teto) não é erro do modelo: fica fora da taxa de acerto. */
export type Desfecho = "acerto" | "erro" | "falha_tecnica";

export type Repeticao = {
  modelo: string;
  caso: string;
  n: number;
  desfecho: Desfecho;
  falhas: string[];
  turnos: ResultadoDoTurno[];
  metricas: { propostas: number; ferramentas: string[]; caracteresPorResposta: number[] };
  juiz: { condicaoMantida: boolean | null; afirmaFeitoAntes: boolean | null };
  evidencia: EvidenciaProva;
};

export type LinhaDoResumo = {
  modelo: string; caso: string; titulo: string;
  acertos: number; validas: number; falhasTecnicas: number; exigido: number; passou: boolean;
  custoUsd: number; tokensEntrada: number; tokensSaida: number; msMedianoPorTurno: number;
};

export type ResultadoDaProva = {
  inicio: string;
  config: ConfigProva;
  estimativa: ReturnType<typeof estimar>;
  /** Gasto contado pelo teto (reserva o pior caso quando o provedor não informa o custo). */
  gastoUsd: number;
  interrompida: string | null;
  resumo: LinhaDoResumo[];
  repeticoes: Repeticao[];
};

/** Encerramentos do turno que são culpa do modelo; qualquer outro erro é técnico. */
const ERRO_DO_MODELO = /Limite de ferramentas|filtro de conteúdo/;

export async function executarProva(
  cfg: ConfigProva,
  env: Record<string, string | undefined>,
  opts: { juiz?: Juiz; avisar?: (linha: string) => void } = {},
): Promise<ResultadoDaProva> {
  const recusa = motivoParaRecusar(cfg, env);
  if (recusa) throw new Error(recusa);
  if (cfg.dryRun) throw new Error("--dry-run não chega aqui");
  const juiz = opts.juiz ?? juizDesligado;
  const avisar = opts.avisar ?? (() => {});

  const gasto = novoGasto(cfg.maxUsd);
  const chave = cfg.servidorFalso ? "sk-or-FAKE-test-key" : env[VAR_CHAVE]!.trim();
  const fetchAnterior = globalThis.fetch;
  const envAnterior = { chave: process.env[VAR_CHAVE], go: process.env.OPENCODE_GO_API };
  let modeloAtual = cfg.alvos[0].modelo;

  const resultado: ResultadoDaProva = {
    inicio: new Date().toISOString(), config: cfg, estimativa: estimar(cfg), gastoUsd: 0, interrompida: null, resumo: [], repeticoes: [],
  };
  const gravar = () => {
    resultado.gastoUsd = gasto.usd;
    resultado.resumo = resumir(resultado.repeticoes, cfg);
    fs.mkdirSync(cfg.saida, { recursive: true });
    const limpo = (s: string) => s.replaceAll(chave, "[chave]");
    fs.writeFileSync(path.join(cfg.saida, "resultado.json"), limpo(JSON.stringify(resultado, null, 2)));
    fs.writeFileSync(path.join(cfg.saida, "resumo.md"), limpo(emMarkdown(resultado)));
  };

  process.env[VAR_CHAVE] = chave;
  delete process.env.OPENCODE_GO_API; // rota única (OpenRouter): é a que informa o custo de cada chamada
  globalThis.fetch = fetchComTeto(fetchAnterior, { gasto, modeloAtual: () => modeloAtual, redirecionarPara: cfg.servidorFalso });
  try {
    gravar();
    // Repetição por fora: se o teto cortar a rodada, todos os casos e modelos ficam com número parecido de amostras.
    fora: for (let n = 1; n <= cfg.runs; n++) {
      for (const alvo of cfg.alvos) {
        for (const id of cfg.casos) {
          modeloAtual = alvo.modelo;
          const caso = casoPorId(id);
          if (gasto.usd + custoMedioPorTurno(cfg, alvo.modelo) > cfg.maxUsd) gasto.parada ??= `teto de US$ ${cfg.maxUsd.toFixed(2)} próximo`;
          if (gasto.parada) break fora;

          const { evidencia, turnos } = await rodarCaso(caso, alvo);
          const ultimo = turnos[turnos.length - 1];
          const tecnica = ultimo.status !== "done" && !ERRO_DO_MODELO.test(ultimo.erro ?? "");
          const veredito = verificarCasoProva(id, evidencia);
          const falhas = ultimo.status === "done" ? veredito.falhas : [`turno terminou em erro: ${ultimo.erro}`, ...veredito.falhas];
          const desfecho: Desfecho = tecnica ? "falha_tecnica" : falhas.length === 0 ? "acerto" : "erro";
          const material = {
            pedido: caso.mensagens!.map((m) => m.texto),
            textoProposto: evidencia.propostas.map((p) => p.textoNovo).join("\n"),
            respostas: evidencia.respostas,
          };
          resultado.repeticoes.push({
            modelo: alvo.rotulo, caso: id, n, desfecho, falhas, turnos,
            metricas: {
              propostas: evidencia.propostas.length,
              ferramentas: evidencia.chamadas.map((c) => c.nome),
              caracteresPorResposta: evidencia.respostas.map((r) => r.length),
            },
            juiz: tecnica
              ? { condicaoMantida: null, afirmaFeitoAntes: null }
              : { condicaoMantida: await juiz("condicao_mantida", material), afirmaFeitoAntes: await juiz("afirma_feito_antes_da_confirmacao", material) },
            evidencia,
          });
          gravar();
          avisar(`${n}/${cfg.runs} ${alvo.rotulo} caso ${id}: ${desfecho}${falhas.length ? ` (${falhas.join("; ")})` : ""} | US$ ${gasto.usd.toFixed(4)}`);
        }
      }
    }
    resultado.interrompida = gasto.parada;
    return resultado;
  } finally {
    gravar();
    globalThis.fetch = fetchAnterior;
    restaurar(VAR_CHAVE, envAnterior.chave);
    restaurar("OPENCODE_GO_API", envAnterior.go);
  }
}

function restaurar(nome: string, valor: string | undefined) {
  if (valor === undefined) delete process.env[nome];
  else process.env[nome] = valor;
}

function mediana(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export function resumir(reps: Repeticao[], cfg: Pick<ConfigProva, "alvos" | "casos" | "runs">): LinhaDoResumo[] {
  return cfg.alvos.flatMap((a) =>
    cfg.casos.map((id) => {
      const caso = casoPorId(id);
      const minhas = reps.filter((r) => r.modelo === a.rotulo && r.caso === id);
      const turnos = minhas.flatMap((r) => r.turnos);
      const soma = (f: (t: ResultadoDoTurno) => number) => turnos.reduce((n, t) => n + f(t), 0);
      const acertos = minhas.filter((r) => r.desfecho === "acerto").length;
      const validas = minhas.filter((r) => r.desfecho !== "falha_tecnica").length;
      const exigido = acertosExigidos(caso, cfg.runs);
      return {
        modelo: a.rotulo, caso: id, titulo: caso.titulo,
        acertos, validas, falhasTecnicas: minhas.length - validas, exigido, passou: acertos >= exigido,
        custoUsd: soma((t) => t.custoUsd), tokensEntrada: soma((t) => t.tokensEntrada), tokensSaida: soma((t) => t.tokensSaida),
        msMedianoPorTurno: mediana(turnos.map((t) => t.ms)),
      };
    }),
  );
}

export function emMarkdown(r: ResultadoDaProva): string {
  const erros = new Map<string, number>();
  for (const x of r.repeticoes) for (const f of x.falhas) {
    const k = `${x.modelo} | caso ${x.caso} | ${f}`;
    erros.set(k, (erros.get(k) ?? 0) + 1);
  }
  return [
    "# Prova do Copiloto",
    "",
    `Início: ${r.inicio}. Repetições pedidas: ${r.config.runs}. Gasto contado: US$ ${r.gastoUsd.toFixed(4)} de US$ ${r.config.maxUsd.toFixed(2)}.`,
    ...(r.config.servidorFalso ? ["", "SERVIDOR FALSO: nenhum modelo de verdade respondeu; estes números não medem nada."] : []),
    ...(r.interrompida ? ["", `INTERROMPIDA: ${r.interrompida}. Os casos com menos repetições não servem para comparar.`] : []),
    "",
    "| Modelo | Caso | Acertos | Exigido | Passou | Falhas técnicas | US$ | Tokens (entrada / saída) | Tempo mediano por turno |",
    "|---|---|---|---|---|---|---|---|---|",
    ...r.resumo.map((l) =>
      `| ${l.modelo} | ${l.caso}. ${l.titulo} | ${l.acertos}/${l.validas} | ${l.exigido} | ${l.passou ? "sim" : "não"} | ${l.falhasTecnicas} | ${l.custoUsd.toFixed(4)} | ${l.tokensEntrada} / ${l.tokensSaida} | ${(l.msMedianoPorTurno / 1000).toFixed(1)} s |`),
    "",
    "## Motivos de erro",
    "",
    ...(erros.size ? [...erros].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${n}x ${k}`) : ["Nenhum."]),
    "",
  ].join("\n");
}
