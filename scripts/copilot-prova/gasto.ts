/**
 * Livro-caixa da rodada e o `fetch` que o respeita. Cada chamada ao modelo RESERVA o pior custo antes de sair e troca
 * a reserva pelo custo informado quando o `usage` chega; sem `usage` (erro no meio do fluxo), a reserva fica. Uma
 * chamada que passaria do teto não sai: o teto vale por chamada, não só entre turnos. A reserva usa a tabela de preços
 * ou a chamada mais cara já vista, e o pedido leva essa mesma tabela como `max_price`: o OpenRouter não roda o pedido
 * se nenhum provedor couber nela.
 */
import type { Alvo, Preco } from "./config";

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

/** Uma ida ao provedor. O que "respondeu" vem do que a resposta trouxe; ausente = ela não disse. */
export type ChamadaAoProvedor = {
  modeloPedido: string; provedorPedido?: string;
  modeloRespondeu?: string; provedorRespondeu?: string;
  /** Ausente = a rede caiu antes de haver resposta. */
  http?: number;
  custoUsd: number;
  /** `false` = o provedor não disse quanto cobrou e `custoUsd` é a reserva do pior caso (ou 0, na recusa sem custo). */
  custoInformado: boolean;
};
export type PedidoAoModelo = { model: string; max_tokens?: number; temperature?: number; provider?: Record<string, unknown>; messages: Array<{ role: string; content: unknown }>; tools?: unknown };

/**
 * Recusas que o provedor dá antes de processar, sem cobrar: chave, crédito, acesso, nenhum provedor elegível e excesso de
 * pedidos. Qualquer outro erro conta como a chamada mais cara possível: pode ter havido processamento.
 */
const RECUSA_SEM_CUSTO = new Set([401, 402, 403, 404, 429]);

type Opcoes = {
  gasto: Gasto;
  alvoAtual: () => Alvo;
  precoDe: (modelo: string) => Preco;
  /** Recebe cada chamada que sai; o objeto é completado enquanto a resposta chega. */
  registrar?: (chamada: ChamadaAoProvedor, pedido: PedidoAoModelo) => void;
  redirecionarPara?: string;
  /** `false` = quem mandou rodar morreu: nenhuma chamada nova. */
  vivo?: () => boolean;
};

/** Fica no lugar do `fetch` depois da rodada real: um job atrasado não acha rede sem trava. */
export const fetchBloqueado: typeof fetch = async () => {
  throw new Error("Prova: rede bloqueada, a prova terminou");
};

export function fetchComTeto(fetchReal: typeof fetch, o: Opcoes): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    // Nada além do provedor sai daqui (e-mail, webhook, Telegram), venha de onde vier.
    if (url.protocol !== "https:" || url.host !== HOST_DO_PROVEDOR) throw new Error(`Prova: rede bloqueada para ${url.host}`);
    const { gasto } = o;
    if (o.vivo && !o.vivo()) gasto.parada ??= "o comando foi encerrado";
    if (gasto.parada) throw new Error(`Prova interrompida: ${gasto.parada}`);

    const { modelo, provedor } = o.alvoAtual();
    const preco = o.precoDe(modelo);
    const original = JSON.parse(String(init?.body ?? "{}")) as PedidoAoModelo;
    // Só aqui, nunca no backend: em produção o provedor reserva é desejado; na medição ele estraga a comparação.
    const pedido: PedidoAoModelo = {
      ...original,
      provider: {
        ...original.provider,
        allow_fallbacks: false,
        ...(provedor ? { only: [provedor] } : {}),
        max_price: { prompt: String(preco.inPerM), completion: String(preco.outPerM) },
      },
    };
    const corpo = JSON.stringify(pedido);
    const maxSaida = pedido.max_tokens ?? 4_000;
    const pelaTabela = ((corpo.length / CARACTERES_POR_TOKEN) * preco.inPerM + maxSaida * preco.outPerM) / 1_000_000;
    const reserva = Math.max(pelaTabela, gasto.maiorChamadaUsd);
    if (gasto.usd + reserva > gasto.maxUsd) {
      gasto.parada = `teto de US$ ${gasto.maxUsd.toFixed(2)} atingido`;
      throw new Error(`Prova interrompida: ${gasto.parada}`);
    }
    gasto.usd += reserva;
    gasto.chamadas += 1;
    const chamada: ChamadaAoProvedor = { modeloPedido: pedido.model, ...(provedor ? { provedorPedido: provedor } : {}), custoUsd: reserva, custoInformado: false };
    o.registrar?.(chamada, pedido);

    const destino = o.redirecionarPara ? new URL(url.pathname, o.redirecionarPara) : url;
    // O cliente usa `redirect: "follow"`, que levaria a chave para um destino que esta trava não conferiu.
    const res = await fetchReal(destino, { ...init, body: corpo, redirect: "error" });
    chamada.http = res.status;
    if (!res.ok) {
      if (RECUSA_SEM_CUSTO.has(res.status)) {
        gasto.usd -= reserva;
        chamada.custoUsd = 0;
      }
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
          if (!chamada.provedorRespondeu || !chamada.modeloRespondeu) identificar(chamada, linha);
          if (acertado || !linha.startsWith("data:") || !linha.includes('"usage"')) continue;
          const custo = custoDaLinha(linha.slice(5), preco);
          if (custo === null) continue;
          gasto.usd += custo - reserva;
          gasto.maiorChamadaUsd = Math.max(gasto.maiorChamadaUsd, custo);
          chamada.custoUsd = custo;
          chamada.custoInformado = true;
          acertado = true;
        }
      },
    });
    return new Response(res.body.pipeThrough(espiar), { status: res.status, headers: res.headers });
  };
}

function identificar(chamada: ChamadaAoProvedor, linha: string) {
  if (!linha.startsWith("data: {")) return;
  try {
    const { model, provider } = JSON.parse(linha.slice(5)) as { model?: unknown; provider?: unknown };
    if (typeof model === "string" && model) chamada.modeloRespondeu = model;
    if (typeof provider === "string" && provider) chamada.provedorRespondeu = provider;
  } catch {
    // linha incompleta: as próximas repetem os dois campos
  }
}

const numero = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Custo da chamada, ou `null` para manter a reserva. Com chave própria de provedor, o OpenRouter manda `cost` 0 (ou só a
 * taxa dele) e o gasto real em `cost_details.upstream_inference_cost`. Custo 0 nunca é aceito: vale a tabela de preços
 * sobre os tokens (sem desconto de cache) e, sem tokens, a reserva.
 */
function custoDaLinha(json: string, preco: Preco): number | null {
  try {
    const u = (JSON.parse(json) as { usage?: Record<string, unknown> | null }).usage;
    if (!u) return null;
    const informado = numero(u.cost) + numero((u.cost_details as Record<string, unknown> | null | undefined)?.upstream_inference_cost);
    if (informado > 0) return informado;
    const entrada = numero(u.prompt_tokens);
    return entrada > 0 ? (entrada * preco.inPerM + numero(u.completion_tokens) * preco.outPerM) / 1_000_000 : null;
  } catch {
    return null;
  }
}
