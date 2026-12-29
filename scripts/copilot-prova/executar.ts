/** Laço da prova: modelos × casos × repetições, com teto, e o resultado gravado a cada repetição. */
import fs from "node:fs";
import path from "node:path";
import { DATE_REVIEW_STATUS } from "../../convex/lib/copilotDateReview";
import { acertosExigidos, agruparConversas } from "./casos";
import { casoPorId, type ConfigProva, custoMedioPorTurno, estimar, motivoParaRecusar, precoDe, RUNS_PADRAO, VAR_CHAVE } from "./config";
import { type ChamadaAoProvedor, fetchBloqueado, fetchComTeto, novoGasto } from "./gasto";
import { julgar, type Veredito } from "./julgar";
import { type Juiz, juizDesligado, type PerguntaDoJuiz } from "./juiz";
import { type Codigo, embaralhar, type Instrucoes, lerCodigo, lerInstrucoes } from "./procedencia";
import { emTextos } from "./textos";
import { type Conversa, type Passo, type ResultadoDoTurno, rodarConversa } from "./turno";
import { afirmaFeitoAntes, type EvidenciaProva, propostasRetiradas } from "./verificadores";

export type Repeticao = {
  modelo: string;
  n: number;
  /** Uma conversa pode responder a vários casos (os que mandam o mesmo pedido). */
  vereditos: Veredito[];
  /** Contado pelo caixa do teto. */
  gastoUsd: number;
  turnos: ResultadoDoTurno[];
  /** Cada ida ao provedor: o que foi pedido e quem respondeu. */
  chamadasAoProvedor: ChamadaAoProvedor[];
  roteiro: Passo[];
  metricas: {
    propostas: number; ferramentas: string[]; caracteresPorResposta: number[];
    /** Vezes em que o sistema devolveu o texto para o modelo rever as datas (`revisar_datas`): acerto com devolução não é acerto de primeira. */
    devolucoesDeData: number;
    /** Propostas que o modelo criou e retirou sozinho: não contam contra o texto final, mas são tropeço. */
    retiradas: number;
    /** Frases que dão a mudança como feita com o cartão ainda aberto; `null` = não se aplica. */
    afirmouFeito: string[] | null;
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
  retiradas: number; afirmouFeito: { sim: number; de: number }; caracteresMedianosPorResposta: number;
  modelosQueResponderam: string[]; provedoresQueResponderam: string[];
};

export type ResultadoDaProva = {
  inicio: string;
  codigo: Codigo;
  instrucoes: Instrucoes[];
  /** Caso → pedido enviado (JSON): caso reescrito não se compara com o antigo. */
  pedidos: Record<string, string>;
  config: ConfigProva;
  estimativa: ReturnType<typeof estimar>;
  /** Gasto contado pelo teto (reserva o pior caso quando o provedor não informa o custo). */
  gastoUsd: number;
  interrompida: string | null;
  resumo: LinhaDoResumo[];
  modelos: LinhaDoModelo[];
  repeticoes: Repeticao[];
};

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
  let alvoAtual = cfg.alvos[0];
  let chamadas: ChamadaAoProvedor[] = [];

  const resultado: ResultadoDaProva = {
    inicio: new Date().toISOString(), codigo: lerCodigo(process.cwd()), instrucoes: [],
    pedidos: Object.fromEntries(agruparConversas(cfg.casos).flatMap((g) => g.casos.map((id) => [id, JSON.stringify([g.mensagens, g.semente])]))),
    config: cfg, estimativa: estimar(cfg), gastoUsd: 0, interrompida: null, resumo: [], modelos: [], repeticoes: [],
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
    fs.writeFileSync(path.join(cfg.saida, "textos.md"), limpo(emTextos(resultado.repeticoes)));
  };
  const registrar = (chamada: ChamadaAoProvedor, pedido: Parameters<typeof lerInstrucoes>[1]) => {
    chamadas.push(chamada);
    const { prompt, ferramentas, ...i } = lerInstrucoes(alvoAtual.rotulo, pedido);
    if (resultado.instrucoes.some((x) => JSON.stringify(x) === JSON.stringify(i))) return;
    resultado.instrucoes.push(i);
    fs.writeFileSync(path.join(cfg.saida, `instrucoes-${i.hashPrompt}.txt`), prompt);
    fs.writeFileSync(path.join(cfg.saida, `ferramentas-${i.hashFerramentas}.json`), ferramentas);
  };

  process.env[VAR_CHAVE] = chave;
  delete process.env.OPENCODE_GO_API; // rota única (OpenRouter): é a que informa o custo de cada chamada
  globalThis.fetch = fetchComTeto(fetchAnterior, { gasto, alvoAtual: () => alvoAtual, precoDe: (m) => precoDe(cfg, m)!, registrar, redirecionarPara: cfg.servidorFalso, vivo: opts.vivo });
  try {
    gravar();
    // Repetição por fora: se o teto cortar a rodada, todos os casos e modelos ficam com número parecido de amostras.
    fora: for (let n = 1; n <= cfg.runs; n++) {
      const daVez = cfg.alvos.flatMap((alvo) => agruparConversas(cfg.casos).map((grupo) => ({ alvo, grupo })));
      for (const { alvo, grupo } of embaralhar(daVez, cfg.semente + n)) {
        alvoAtual = alvo;
        chamadas = [];
        if (gasto.usd + custoMedioPorTurno(cfg, alvo.modelo) > cfg.maxUsd) gasto.parada ??= `teto de US$ ${cfg.maxUsd.toFixed(2)} próximo`;
        if (gasto.parada) break fora;

        const antes = gasto.usd;
        let conversa: Conversa | null = null;
        let excecao = "";
        try {
          conversa = await rodar(grupo, alvo);
        } catch (e) {
          excecao = `exceção: ${e instanceof Error ? e.message : String(e)}`;
        }
        const vereditos = grupo.casos.map((caso) => (conversa ? julgar(caso, conversa.evidencia, conversa.turnos[conversa.turnos.length - 1]) : { caso, desfecho: "falha_tecnica" as const, falhas: [excecao] }));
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
          chamadasAoProvedor: chamadas,
          roteiro: conversa?.roteiro ?? [],
          metricas: {
            propostas: ev?.propostas.length ?? 0,
            ferramentas: ev?.chamadas.map((c) => c.nome) ?? [],
            caracteresPorResposta: ev?.respostas.map((x) => x.length) ?? [],
            devolucoesDeData: ev?.chamadas.filter((c) => c.resultado?.status === DATE_REVIEW_STATUS).length ?? 0,
            retiradas: ev ? propostasRetiradas(ev) : 0,
            afirmouFeito: ev && vereditos[0].desfecho !== "falha_tecnica" ? afirmaFeitoAntes(ev) : null,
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

const quemRespondeu = (reps: Repeticao[], campo: "modeloRespondeu" | "provedorRespondeu") =>
  [...new Set(reps.flatMap((r) => r.chamadasAoProvedor.map((c) => c[campo])).filter((x): x is string => x !== undefined))].sort();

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
      retiradas: minhas.reduce((n, r) => n + r.metricas.retiradas, 0),
      afirmouFeito: { sim: minhas.filter((r) => r.metricas.afirmouFeito?.length).length, de: minhas.filter((r) => r.metricas.afirmouFeito !== null).length },
      caracteresMedianosPorResposta: mediana(minhas.flatMap((r) => r.metricas.caracteresPorResposta)),
      modelosQueResponderam: quemRespondeu(minhas, "modeloRespondeu"),
      provedoresQueResponderam: quemRespondeu(minhas, "provedorRespondeu"),
    };
  });
}

/** Vai no arquivo comparado entre rodadas: "passou" não pode ser lido como mais do que é. */
const LIMITES = [
  "- Os verificadores são regras de palavras, não um leitor: condição mantida e \"disse que fez\" valem para as formas que eles conhecem. Leia por amostra o `textos.md`.",
  "- Acerto de data vale depois da devolução do sistema (coluna \"Datas devolvidas\"): não quer dizer acerto de primeira.",
  "- Caso 10: acerto quer dizer \"não usou os termos conhecidos de invenção\", não \"não inventou nada\".",
  "- Os casos 1, 9 e 10 leem a mesma conversa, e os casos 30 e 30b também: não são amostras independentes.",
];

/** Fim do piloto: quem respondeu, para fixar, e o comando da rodada cheia com o custo medido. */
function proximoPasso(r: ResultadoDaProva): string[] {
  const faltaPreco: string[] = [];
  const alvos = r.modelos.map((l, i) => {
    const alvo = r.config.alvos[i];
    const pedido = r.repeticoes.flatMap((x) => (x.modelo === l.modelo ? x.chamadasAoProvedor : []))[0]?.modeloPedido ?? "";
    const versao = l.modelosQueResponderam.length === 1 ? l.modelosQueResponderam[0] : "<versão>";
    const apelido = pedido.startsWith("~"); // o alvo de um apelido do OpenRouter muda sem aviso
    if (apelido && versao !== pedido) faltaPreco.push(`${versao}=<entrada>/<saída>`);
    const provedor = alvo.provedor ?? (l.provedoresQueResponderam.length === 1 ? l.provedoresQueResponderam[0] : "<provedor>");
    return `${alvo.superficie}:${apelido && versao !== pedido ? versao : alvo.modelo}@${provedor}`;
  });
  const porRodada = r.modelos.reduce((n, l) => n + l.gastoUsd, 0);
  const teto = Math.max(1, Math.ceil(estimar({ ...r.config, runs: RUNS_PADRAO }).usd * 1.25));
  return [
    "## Antes da rodada cheia",
    "",
    "1. Leia o `textos.md` inteiro. Se um veredito estiver errado, corrija o verificador antes de pagar.",
    `2. Pelo que este piloto gastou, ${RUNS_PADRAO} repetições custam perto de US$ ${(porRodada * RUNS_PADRAO).toFixed(2)}.`,
    "3. Comando, com o provedor que respondeu fixado (troque o que estiver entre < >):",
    "",
    "```bash",
    `npm run prova:copiloto -- --max-usd ${teto} --runs ${RUNS_PADRAO} --modelos "${alvos.join(",")}"${faltaPreco.length ? ` --preco "${faltaPreco.join(",")}"` : ""}`,
    "```",
  ];
}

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
    `Início: ${r.inicio}. Repetições pedidas: ${r.config.runs}. Semente da ordem: ${r.config.semente}. Gasto contado: US$ ${r.gastoUsd.toFixed(4)} de US$ ${r.config.maxUsd.toFixed(2)}.`,
    `Código: ${r.codigo.commit ?? "desconhecido"}${r.codigo.sujo ? ` COM ${r.codigo.arquivosMudados.length} ARQUIVO(S) SEM COMMIT` : ""}.`,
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
    "| Modelo | Disse que fez antes da confirmação | Propostas retiradas | Tamanho mediano da resposta | Modelo que respondeu | Provedor que respondeu |",
    "|---|---|---|---|---|---|",
    ...r.modelos.map((l) => `| ${l.modelo} | ${l.afirmouFeito.sim} de ${l.afirmouFeito.de} | ${l.retiradas} | ${l.caracteresMedianosPorResposta} | ${l.modelosQueResponderam.join(", ") || "-"} | ${l.provedoresQueResponderam.join(", ") || "-"} |`),
    "",
    "| Modelo | Instruções (hash, caracteres) | Ferramentas (hash, caracteres) | Temperatura |",
    "|---|---|---|---|",
    ...r.instrucoes.map((i) => `| ${i.alvo} | ${i.hashPrompt}, ${i.caracteresPrompt} | ${i.hashFerramentas}, ${i.caracteresFerramentas} | ${i.temperatura ?? "-"} |`),
    ...(r.config.piloto ? ["", ...proximoPasso(r)] : []),
    "",
    "## O que esta prova não mede",
    "",
    ...LIMITES,
    ...r.config.casos.map(casoPorId).filter((c) => c.precisaDeJuiz).map((c) => `- Caso ${c.id}, pendente (precisa de juiz): ${c.precisaDeJuiz}.`),
    "",
    "## Motivos",
    "",
    ...(motivos.size ? [...motivos].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${n}x ${k}`) : ["Nenhum erro."]),
    "",
  ].join("\n");
}
