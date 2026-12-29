/** `npm run prova:copiloto -- comparar <antes.json> <depois.json>`: diz o que mudou e o que pode ser acaso. Não chama nada. */
import { agruparConversas, CASOS } from "./casos.ts";
import type { ResultadoDaProva } from "./executar.ts";
import { comparaConversas, P_LIMITE, type Par, pDeFisher } from "./estatistica.ts";
import { type Desfecho, julgar } from "./julgar.ts";
import { afirmaFeitoAntes, CASOS_COM_VERIFICADOR } from "./verificadores.ts";

export type Leitura = "melhorou" | "piorou" | "dentro do acaso" | "igual" | "sem dados";
export type LinhaDaComparacao = Par & { modelo: string; oQue: string; p: number; leitura: Leitura };
export type Comparacao = { avisos: string[]; casos: LinhaDaComparacao[]; totais: LinhaDaComparacao[] };

type Lida = { modelo: string; casos: Map<string, Desfecho>; afirmou: boolean | null };

/** Os vereditos saem dos verificadores de HOJE, sobre a evidência gravada: corrigir um verificador não obriga a pagar outra rodada. */
function reler(r: ResultadoDaProva): { lidas: Lida[]; mudaram: number } {
  let mudaram = 0;
  const lidas = r.repeticoes.map((rep): Lida => {
    const casos = new Map<string, Desfecho>();
    for (const v of rep.vereditos) {
      const ultimo = rep.turnos[rep.turnos.length - 1];
      const novo = rep.evidencia && ultimo && CASOS_COM_VERIFICADOR.includes(v.caso) ? julgar(v.caso, rep.evidencia, ultimo).desfecho : v.desfecho;
      if (novo !== v.desfecho) mudaram += 1;
      casos.set(v.caso, novo);
    }
    const tecnica = [...casos.values()].includes("falha_tecnica");
    const frases = rep.evidencia && !tecnica ? afirmaFeitoAntes(rep.evidencia) : null;
    return { modelo: rep.modelo, casos, afirmou: frases === null ? null : frases.length > 0 };
  });
  return { lidas, mudaram };
}

function linha(modelo: string, oQue: string, pares: Par[], maisEMelhor = true): LinhaDaComparacao {
  const soma = (k: keyof Par) => pares.reduce((n, x) => n + x[k], 0);
  const total = { antes: soma("antes"), nAntes: soma("nAntes"), depois: soma("depois"), nDepois: soma("nDepois") };
  const p = pares.length === 1 ? pDeFisher(total.antes, total.nAntes, total.depois, total.nDepois) : comparaConversas(pares);
  const semDados = total.nAntes === 0 || total.nDepois === 0;
  const diferenca = semDados ? 0 : total.depois / total.nDepois - total.antes / total.nAntes;
  const leitura: Leitura = semDados ? "sem dados" : diferenca === 0 ? "igual" : p >= P_LIMITE ? "dentro do acaso" : diferenca > 0 === maisEMelhor ? "melhorou" : "piorou";
  return { modelo, oQue, ...total, p, leitura };
}

const unicos = (xs: Array<string | undefined>) => [...new Set(xs.filter((x): x is string => x !== undefined))].sort();
const lista = (xs: string[]) => (xs.length ? xs.join(", ") : "não informado");

/** Alvos pareados: pelo rótulo e, se ele mudou (outro modelo ou provedor), pela superfície quando só há um de cada lado. */
function parear(a: ResultadoDaProva, b: ResultadoDaProva) {
  return a.config.alvos.flatMap((x) => {
    const mesmo = b.config.alvos.find((y) => y.rotulo === x.rotulo);
    if (mesmo) return [{ antes: x.rotulo, depois: mesmo.rotulo }];
    const la = a.config.alvos.filter((y) => y.superficie === x.superficie);
    const lb = b.config.alvos.filter((y) => y.superficie === x.superficie);
    return la.length === 1 && lb.length === 1 ? [{ antes: x.rotulo, depois: lb[0].rotulo }] : [];
  });
}

export function compararProvas(antes: ResultadoDaProva, depois: ResultadoDaProva): Comparacao {
  const avisos: string[] = [];
  const lados = [["antes", antes], ["depois", depois]] as const;
  const [la, lb] = [reler(antes), reler(depois)];
  for (const [i, [nome, r]] of lados.entries()) {
    if (!r.codigo || !r.instrucoes) avisos.push(`A rodada de ${nome} é de um formato antigo: não diz de que código nem de que modelo veio.`);
    if (r.interrompida) avisos.push(`A rodada de ${nome} foi interrompida (${r.interrompida}).`);
    if (r.config.servidorFalso) avisos.push(`A rodada de ${nome} usou o servidor falso: não mede nada.`);
    if (r.codigo?.sujo) avisos.push(`A rodada de ${nome} tinha mudança sem commit: o commit ${r.codigo.commit?.slice(0, 8)} sozinho não descreve o que rodou.`);
    const mudaram = [la, lb][i].mudaram;
    if (mudaram) avisos.push(`${mudaram} veredito(s) da rodada de ${nome} mudaram com os verificadores de hoje; a tabela usa os de hoje nos dois lados.`);
    const tecnicas = r.repeticoes.filter((x) => x.vereditos[0]?.desfecho === "falha_tecnica").length;
    if (tecnicas) avisos.push(`A rodada de ${nome} teve ${tecnicas} conversa(s) com falha técnica, fora da conta.`);
  }
  if (antes.config.semente !== depois.config.semente) avisos.push("As rodadas usaram ordens (sementes) diferentes.");

  const mensagens = (r: ResultadoDaProva, id: string) => r.pedidos?.[id];
  const comuns = antes.config.casos.filter((id) => depois.config.casos.includes(id) && CASOS.some((c) => c.id === id && c.mensagens));
  const mudados = comuns.filter((id) => mensagens(antes, id) !== mensagens(depois, id));
  if (mudados.length) avisos.push(`O pedido dos casos ${mudados.join(", ")} não é o mesmo nas duas rodadas: ficaram fora da comparação.`);
  const ids = comuns.filter((id) => !mudados.includes(id));
  const soDeUm = [...antes.config.casos, ...depois.config.casos].filter((id) => !comuns.includes(id));
  if (soDeUm.length) avisos.push(`Casos que só uma das rodadas tem: ${unicos(soDeUm).join(", ")}.`);

  const pares = parear(antes, depois);
  if (pares.length === 0) avisos.push("Nenhum modelo em comum: não há o que comparar.");
  const casos: LinhaDaComparacao[] = [];
  const totais: LinhaDaComparacao[] = [];
  for (const par of pares) {
    const nome = par.antes === par.depois ? par.antes : `${par.antes} → ${par.depois}`;
    const chamadas = (r: ResultadoDaProva, rotulo: string) => r.repeticoes.filter((x) => x.modelo === rotulo).flatMap((x) => x.chamadasAoProvedor ?? []);
    const quem = (campo: "modeloRespondeu" | "provedorRespondeu") => [unicos(chamadas(antes, par.antes).map((c) => c[campo])), unicos(chamadas(depois, par.depois).map((c) => c[campo]))];
    for (const [campo, rotulo] of [["modeloRespondeu", "modelo"], ["provedorRespondeu", "provedor"]] as const) {
      const [qa, qb] = quem(campo);
      if (qa.length !== 1 || qb.length !== 1 || qa[0] !== qb[0]) avisos.push(`${nome}: o ${rotulo} que respondeu não foi um só, o mesmo nas duas (antes: ${lista(qa)}; depois: ${lista(qb)}). A diferença pode vir dele, não das instruções.`);
    }
    const instr = (r: ResultadoDaProva, rotulo: string, k: "hashPrompt" | "hashFerramentas") => unicos((r.instrucoes ?? []).filter((x) => x.alvo === rotulo).map((x) => x[k])).join();
    const iguais = (["hashPrompt", "hashFerramentas"] as const).every((k) => instr(antes, par.antes, k) === instr(depois, par.depois, k));
    if (iguais && antes.instrucoes && depois.instrucoes) avisos.push(`${nome}: instruções e ferramentas idênticas nas duas rodadas. Qualquer diferença aqui é acaso ou provedor.`);

    const da = la.lidas.filter((x) => x.modelo === par.antes);
    const db = lb.lidas.filter((x) => x.modelo === par.depois);
    const contar = (ls: Lida[], id: string) => {
      const ds = ls.map((x) => x.casos.get(id)).filter((d) => d !== undefined && d !== "falha_tecnica");
      return [ds.filter((d) => d === "acerto").length, ds.length];
    };
    for (const id of ids) {
      const [[a, na], [b, nb]] = [contar(da, id), contar(db, id)];
      casos.push(linha(nome, `${id}. ${CASOS.find((c) => c.id === id)!.titulo}`, [{ antes: a, nAntes: na, depois: b, nDepois: nb }]));
    }
    // Conversa inteira certa = todos os casos lidos nela. É a unidade independente: 1, 9 e 10 saem da mesma conversa.
    const grupos = agruparConversas(ids);
    const conversas = (ls: Lida[], g: string[]) => {
      const validas = ls.filter((x) => g.every((id) => x.casos.has(id) && x.casos.get(id) !== "falha_tecnica"));
      return [validas.filter((x) => g.every((id) => x.casos.get(id) === "acerto")).length, validas.length];
    };
    totais.push(linha(nome, "Conversas sem nenhum erro", grupos.map((g) => {
      const [[a, na], [b, nb]] = [conversas(da, g.casos), conversas(db, g.casos)];
      return { antes: a, nAntes: na, depois: b, nDepois: nb };
    })));
    const afirmou = (ls: Lida[], g: string[]) => {
      const xs = ls.filter((x) => x.casos.has(g[0]) && x.afirmou !== null);
      return [xs.filter((x) => x.afirmou).length, xs.length];
    };
    const paresAfirmou = grupos.map((g) => {
      const [[a, na], [b, nb]] = [afirmou(da, g.casos), afirmou(db, g.casos)];
      return { antes: a, nAntes: na, depois: b, nDepois: nb };
    }).filter((x) => x.nAntes > 0 && x.nDepois > 0);
    totais.push(linha(nome, "Disse que fez antes da confirmação (menos é melhor)", paresAfirmou, false));
  }
  return { avisos, casos, totais };
}

const pontos = (x: number) => x.toFixed(x < 0.01 ? 3 : 2).replace(".", ",");

export function comparacaoEmTexto(c: Comparacao): string {
  const tabela = (ls: LinhaDaComparacao[]) => [
    "| Modelo | O quê | Antes | Depois | Chance de ser acaso | Leitura |",
    "|---|---|---|---|---|---|",
    ...ls.map((l) => `| ${l.modelo} | ${l.oQue} | ${l.antes}/${l.nAntes} | ${l.depois}/${l.nDepois} | ${l.leitura === "sem dados" ? "-" : pontos(l.p)} | ${l.leitura} |`),
  ];
  const testados = c.casos.filter((l) => l.leitura !== "sem dados").length;
  return [
    "# Comparação de duas rodadas",
    "",
    ...(c.avisos.length ? ["Avisos:", "", ...c.avisos.map((a) => `- ${a}`), ""] : []),
    "## No conjunto (decida por aqui)",
    "",
    ...tabela(c.totais),
    "",
    "## Por caso",
    "",
    ...tabela(c.casos),
    "",
    `"Chance de ser acaso" = com que frequência uma diferença tão improvável apareceria sem nada ter mudado. Abaixo de ${pontos(P_LIMITE)} a leitura é "melhorou" ou "piorou".`,
    `"Dentro do acaso" não quer dizer "igual": quer dizer que estas repetições não bastam para saber. Com ${testados} linhas por caso, espere até ${Math.max(1, Math.round(testados * P_LIMITE))} fora do acaso por sorte: repita o caso suspeito com mais repetições antes de concluir.`,
    "",
  ].join("\n");
}
