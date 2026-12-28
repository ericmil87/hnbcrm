/**
 * Livro-caixa da rodada e o `fetch` que o respeita. Cada chamada ao modelo RESERVA o pior custo antes de sair e troca
 * a reserva pelo custo informado quando o `usage` chega; sem `usage` (erro no meio do fluxo), a reserva fica. Uma
 * chamada que passaria do teto não sai: o teto vale por chamada, não só entre turnos. A reserva usa a tabela de preços
 * ou a chamada mais cara já vista; só um provedor que cobre acima das duas passa do teto, e por uma chamada.
 */
import { estimateRunCost } from "../../convex/lib/aiSpend";
import { modelPrice } from "../../convex/lib/llm/registry";

const HOST_DO_PROVEDOR = "openrouter.ai";
/** Conservador: texto em português rende mais caracteres por token que isto. */
const CARACTERES_POR_TOKEN = 3;

export type Gasto = {
  readonly maxUsd: number;
  usd: number;
  chamadas: number;
  maiorChamadaUsd: number;
  /** Preenchido quando não faz sentido continuar (teto, chave recusada, sem crédito). */
  parada: string | null;
};

export const novoGasto = (maxUsd: number): Gasto => ({ maxUsd, usd: 0, chamadas: 0, maiorChamadaUsd: 0, parada: null });

type Opcoes = { gasto: Gasto; modeloAtual: () => string; redirecionarPara?: string };

export function fetchComTeto(fetchReal: typeof fetch, o: Opcoes): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    // Nada além do provedor sai daqui (e-mail, webhook, Telegram), venha de onde vier.
    if (url.protocol !== "https:" || url.host !== HOST_DO_PROVEDOR) throw new Error(`Prova: rede bloqueada para ${url.host}`);
    const { gasto } = o;
    if (gasto.parada) throw new Error(`Prova interrompida: ${gasto.parada}`);

    const modelo = o.modeloAtual();
    const corpo = String(init?.body ?? "");
    const maxSaida = Number((JSON.parse(corpo || "{}") as { max_tokens?: number }).max_tokens ?? 4_000);
    const preco = modelPrice(modelo)!;
    const pelaTabela = ((corpo.length / CARACTERES_POR_TOKEN) * preco.inPerM + maxSaida * preco.outPerM) / 1_000_000;
    const reserva = Math.max(pelaTabela, gasto.maiorChamadaUsd);
    if (gasto.usd + reserva > gasto.maxUsd) {
      gasto.parada = `teto de US$ ${gasto.maxUsd.toFixed(2)} atingido`;
      throw new Error(`Prova interrompida: ${gasto.parada}`);
    }
    gasto.usd += reserva;
    gasto.chamadas += 1;

    const destino = o.redirecionarPara ? new URL(url.pathname, o.redirecionarPara) : url;
    const res = await fetchReal(destino, init);
    if (!res.ok) {
      gasto.usd -= reserva; // recusada: não gerou tokens
      if (res.status === 401 || res.status === 402 || res.status === 403) gasto.parada = `o provedor recusou a chave ou o crédito (HTTP ${res.status})`;
      return res;
    }
    if (!res.body) return res;

    const dec = new TextDecoder();
    let resto = "";
    let acertado = false;
    const espiar = new TransformStream<Uint8Array, Uint8Array>({
      transform(pedaco, controle) {
        controle.enqueue(pedaco);
        const partes = (resto + dec.decode(pedaco, { stream: true })).split("\n");
        resto = partes.pop() ?? "";
        for (const linha of partes) {
          if (acertado || !linha.startsWith("data:") || !linha.includes('"usage"')) continue;
          const custo = custoDaLinha(linha.slice(5), modelo);
          if (custo === null) continue;
          gasto.usd += custo - reserva;
          gasto.maiorChamadaUsd = Math.max(gasto.maiorChamadaUsd, custo);
          acertado = true;
        }
      },
    });
    return new Response(res.body.pipeThrough(espiar), { status: res.status, headers: res.headers });
  };
}

function custoDaLinha(json: string, modelo: string): number | null {
  try {
    const u = (JSON.parse(json) as { usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } | null }).usage;
    if (!u) return null;
    const usage = { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, ...(typeof u.cost === "number" ? { costUsd: u.cost } : {}) };
    return estimateRunCost({ model: modelo, usage }).costUsd;
  } catch {
    return null;
  }
}
