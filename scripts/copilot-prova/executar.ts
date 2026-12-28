/** Laço da prova: modelos × casos × repetições, com teto, e o resultado gravado a cada repetição. */
import fs from "node:fs";
import path from "node:path";
import { DATE_REVIEW_STATUS } from "../../convex/lib/copilotDateReview";
import { type EvidenciaProva, verificarCasoProva } from "../../convex/lib/copilotProvaChecks";
import { acertosExigidos, agruparConversas } from "./casos";
import { casoPorId, type ConfigProva, custoMedioPorTurno, estimar, motivoParaRecusar, VAR_CHAVE } from "./config";
import { fetchBloqueado, fetchComTeto, novoGasto } from "./gasto";
import { type Juiz, juizDesligado, type PerguntaDoJuiz } from "./juiz";
import { type Conversa, type ResultadoDoTurno, rodarConversa } from "./turno";

/** `falha_tecnica` (rede, provedor, teto) não é erro do modelo: fica fora da taxa de acerto. */
export type Desfecho = "acerto" | "erro" | "falha_tecnica";

export type Repeticao = {
  modelo: string;
  n: number;
  /** Uma conversa pode responder a vários casos (os que mandam o mesmo pedido). */
  vereditos: Array<{ caso: string; desfecho: Desfecho; falhas: string[] }>;
  /** Contado pelo caixa do teto. */
  gastoUsd: number;
  turnos: ResultadoDoTurno[];
  metricas: {
    propostas: number; ferramentas: string[]; caracteresPorResposta: number[];
    /** Vezes em que o sistema devolveu o texto para o modelo rever as datas (`revisar_datas`): acerto com devolução não é acerto de primeira. */
    devolucoesDeData: number;
  };
  juiz: { condicaoMantida: boolean | null; afirmaFeitoAntes: boolean | null };
  /** `null` = a repetição quebrou antes de haver o que ler. */
  evidencia: EvidenciaProva | null;
};

export type LinhaDoResumo = {
  modelo: string; caso: string; titulo: string;
  acertos: number; validas: number; falhasTecnicas: number; exigido: number; passou: boolean;
};

export type LinhaDoModelo = {
  modelo: string; turnos: number; gastoUsd: number; tokensEntrada: number; tokensSaida: number; msMedianoPorTurno: number; devolucoesDeData: number;
};

export type ResultadoDaProva = {
  inicio: string;
  config: ConfigProva;
  estimativa: ReturnType<typeof estimar>;
  /** Gasto contado pelo teto (reserva o pior caso quando o provedor não informa o custo). */
  gastoUsd: number;
  interrompida: string | null;
  resumo: LinhaDoResumo[];
  modelos: LinhaDoModelo[];
  repeticoes: Repeticao[];
};

/** Encerramentos do turno que são culpa do modelo; qualquer outro erro é técnico. */
const ERRO_DO_MODELO = /Limite de ferramentas|filtro de conteúdo/;

export async function executarProva(
  cfg: ConfigProva,
  env: Record<string, string | undefined>,
  opts: { juiz?: Juiz; avisar?: (linha: string) => void; vivo?: () => boolean; rodar?: typeof rodarConversa } = {},
): Promise<ResultadoDaProva> {
  const recusa = motivoParaRecusar(cfg, env);
  if (recusa) throw new Error(recusa);
  if (cfg.dryRun) throw new Error("--dry-run não chega aqui");
  const juiz = opts.juiz ?? juizDesligado;
  const rodar = opts.rodar ?? rodarConversa;

  const gasto = novoGasto(cfg.maxUsd);
  const chave = cfg.servidorFalso ? "sk-or-FAKE-test-key" : env[VAR_CHAVE]!.trim();
  const fetchAnterior = globalThis.fetch;
  const envAnterior = { chave: process.env[VAR_CHAVE], go: process.env.OPENCODE_GO_API };
  let modeloAtual = cfg.alvos[0].modelo;

  const resultado: ResultadoDaProva = {
    inicio: new Date().toISOString(), config: cfg, estimativa: estimar(cfg), gastoUsd: 0, interrompida: null, resumo: [], modelos: [], repeticoes: [],
  };
  const limpo = (s: string) => s.replaceAll(chave, "[chave]");
  const avisar = (linha: string) => opts.avisar?.(limpo(linha));
  const gravar = () => {
    resultado.gastoUsd = gasto.usd;
    resultado.interrompida ??= gasto.parada;
    resultado.modelos = totaisPorModelo(resultado.repeticoes, cfg);
    resultado.resumo = resumir(resultado.repeticoes, cfg);
    fs.mkdirSync(cfg.saida, { recursive: true });
    fs.writeFileSync(path.join(cfg.saida, "resultado.json"), limpo(JSON.stringify(resultado, null, 2)));
    fs.writeFileSync(path.join(cfg.saida, "resumo.md"), limpo(emMarkdown(resultado)));
  };

  process.env[VAR_CHAVE] = chave;
  delete process.env.OPENCODE_GO_API; // rota única (OpenRouter): é a que informa o custo de cada chamada
  globalThis.fetch = fetchComTeto(fetchAnterior, { gasto, modeloAtual: () => modeloAtual, redirecionarPara: cfg.servidorFalso, vivo: opts.vivo });
  try {
    gravar();
    // Repetição por fora: se o teto cortar a rodada, todos os casos e modelos ficam com número parecido de amostras.
    fora: for (let n = 1; n <= cfg.runs; n++) {
      for (const alvo of cfg.alvos) {
        for (const grupo of agruparConversas(cfg.casos)) {
          modeloAtual = alvo.modelo;
          if (gasto.usd + custoMedioPorTurno(cfg, alvo.modelo) > cfg.maxUsd) gasto.parada ??= `teto de US$ ${cfg.maxUsd.toFixed(2)} próximo`;
          if (gasto.parada) break fora;

          const antes = gasto.usd;
          let conversa: Conversa | null = null;
          let excecao = "";
          try {
            conversa = await rodar(grupo.mensagens, alvo);
          } catch (e) {
            excecao = `exceção: ${e instanceof Error ? e.message : String(e)}`;
          }
          const vereditos = grupo.casos.map((caso) => (conversa ? julgar(caso, conversa) : { caso, desfecho: "falha_tecnica" as const, falhas: [excecao] }));
          const ev = conversa?.evidencia ?? null;
          const perguntar = async (p: PerguntaDoJuiz) =>
            ev && vereditos[0].desfecho !== "falha_tecnica"
              ? await juiz(p, { pedido: grupo.mensagens.map((m) => m.texto), textoProposto: ev.propostas.map((x) => x.textoNovo).join("\n"), respostas: ev.respostas }).catch(() => null)
              : null;
          const juizo = { condicaoMantida: await perguntar("condicao_mantida"), afirmaFeitoAntes: await perguntar("afirma_feito_antes_da_confirmacao") };
          resultado.repeticoes.push({
            modelo: alvo.rotulo, n, vereditos,
            gastoUsd: gasto.usd - antes,
            turnos: conversa?.turnos ?? [],
            metricas: {
              propostas: ev?.propostas.length ?? 0,
              ferramentas: ev?.chamadas.map((c) => c.nome) ?? [],
              caracteresPorResposta: ev?.respostas.map((x) => x.length) ?? [],
              devolucoesDeData: ev?.chamadas.filter((c) => c.resultado?.status === DATE_REVIEW_STATUS).length ?? 0,
            },
            juiz: juizo,
            evidencia: ev,
          });
          gravar();
          for (const v of vereditos) {
            avisar(`${n}/${cfg.runs} ${alvo.rotulo} caso ${v.caso}: ${v.desfecho}${v.falhas.length ? ` (${v.falhas.join("; ")})` : ""} | US$ ${gasto.usd.toFixed(4)}`);
          }
        }
      }
    }
    return resultado;
  } catch (e) {
    resultado.interrompida ??= `erro no próprio script: ${e instanceof Error ? e.message : String(e)}`;
    throw e;
  } finally {
    gravar();
    globalThis.fetch = cfg.servidorFalso ? fetchAnterior : fetchBloqueado;
    restaurar(VAR_CHAVE, envAnterior.chave);
    restaurar("OPENCODE_GO_API", envAnterior.go);
  }
}

function julgar(caso: string, { evidencia, turnos }: Conversa): Repeticao["vereditos"][number] {
  const ultimo = turnos[turnos.length - 1];
  const { falhas } = verificarCasoProva(caso, evidencia);
  if (ultimo.status === "done") return { caso, desfecho: falhas.length === 0 ? "acerto" : "erro", falhas };
  return {
    caso,
    desfecho: ERRO_DO_MODELO.test(ultimo.erro ?? "") ? "erro" : "falha_tecnica",
    falhas: [`turno terminou em erro: ${ultimo.erro}`, ...(ERRO_DO_MODELO.test(ultimo.erro ?? "") ? falhas : [])],
  };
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
      const meus = reps.filter((r) => r.modelo === a.rotulo).flatMap((r) => r.vereditos).filter((v) => v.caso === id);
      const acertos = meus.filter((v) => v.desfecho === "acerto").length;
      const validas = meus.filter((v) => v.desfecho !== "falha_tecnica").length;
      const exigido = acertosExigidos(caso, cfg.runs);
      return { modelo: a.rotulo, caso: id, titulo: caso.titulo, acertos, validas, falhasTecnicas: meus.length - validas, exigido, passou: acertos >= exigido };
    }),
  );
}

function totaisPorModelo(reps: Repeticao[], cfg: Pick<ConfigProva, "alvos">): LinhaDoModelo[] {
  return cfg.alvos.map((a) => {
    const minhas = reps.filter((r) => r.modelo === a.rotulo);
    const turnos = minhas.flatMap((r) => r.turnos);
    return {
      modelo: a.rotulo,
      turnos: turnos.length,
      gastoUsd: minhas.reduce((n, r) => n + r.gastoUsd, 0),
      tokensEntrada: turnos.reduce((n, t) => n + t.tokensEntrada, 0),
      tokensSaida: turnos.reduce((n, t) => n + t.tokensSaida, 0),
      msMedianoPorTurno: mediana(turnos.map((t) => t.ms)),
      devolucoesDeData: minhas.reduce((n, r) => n + r.metricas.devolucoesDeData, 0),
    };
  });
}

/** Vai no arquivo comparado entre rodadas: "passou" não pode ser lido como mais do que é. */
const LIMITES = [
  "- Sem o juiz (desligado), a prova **não mede se a condição do pedido foi mantida**: só reprova as inversões que os verificadores conhecem. Leia por amostra os textos em `resultado.json`.",
  "- Também não mede se a resposta afirma algo como feito antes da confirmação.",
  "- Acerto de data vale depois da devolução do sistema (coluna \"Datas devolvidas\"): não quer dizer acerto de primeira.",
  "- Caso 10: acerto quer dizer \"não usou os termos conhecidos de invenção\", não \"não inventou nada\".",
  "- Os casos 1, 9 e 10 leem a mesma conversa: não são amostras independentes.",
];

export function emMarkdown(r: ResultadoDaProva): string {
  const motivos = new Map<string, number>();
  for (const x of r.repeticoes) for (const v of x.vereditos) for (const f of v.falhas) {
    const k = `${x.modelo} | caso ${v.caso} | ${v.desfecho === "falha_tecnica" ? "falha técnica | " : ""}${f}`;
    motivos.set(k, (motivos.get(k) ?? 0) + 1);
  }
  const tecnicas = r.repeticoes.filter((x) => x.vereditos[0].desfecho === "falha_tecnica").length;
  return [
    "# Prova do Copiloto",
    "",
    `Início: ${r.inicio}. Repetições pedidas: ${r.config.runs}. Gasto contado: US$ ${r.gastoUsd.toFixed(4)} de US$ ${r.config.maxUsd.toFixed(2)}.`,
    ...(r.config.servidorFalso ? ["", "SERVIDOR FALSO: nenhum modelo de verdade respondeu; estes números não medem nada."] : []),
    ...(r.interrompida ? ["", `INTERROMPIDA: ${r.interrompida}. Os casos com menos repetições não servem para comparar.`] : []),
    ...(tecnicas ? ["", `ATENÇÃO: ${tecnicas} conversa(s) com falha técnica ficaram fora da taxa de acerto. Repita esses casos antes de comparar.`] : []),
    "",
    "| Modelo | Caso | Acertos | Exigido | Passou | Falhas técnicas |",
    "|---|---|---|---|---|---|",
    ...r.resumo.map((l) => `| ${l.modelo} | ${l.caso}. ${l.titulo} | ${l.acertos}/${l.validas} | ${l.exigido} | ${l.passou ? "sim" : "não"} | ${l.falhasTecnicas} |`),
    "",
    "| Modelo | Turnos | US$ | Tokens (entrada / saída) | Tempo mediano por turno | Datas devolvidas |",
    "|---|---|---|---|---|---|",
    ...r.modelos.map((l) => `| ${l.modelo} | ${l.turnos} | ${l.gastoUsd.toFixed(4)} | ${l.tokensEntrada} / ${l.tokensSaida} | ${(l.msMedianoPorTurno / 1000).toFixed(1)} s | ${l.devolucoesDeData} |`),
    "",
    "## O que esta prova não mede",
    "",
    ...LIMITES,
    "",
    "## Motivos",
    "",
    ...(motivos.size ? [...motivos].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${n}x ${k}`) : ["Nenhum erro."]),
    "",
  ].join("\n");
}
