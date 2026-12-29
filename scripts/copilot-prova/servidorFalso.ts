/**
 * Provedor de mentira em 127.0.0.1, no formato SSE do OpenRouter: prova o encanamento com rede de verdade e custo zero.
 * Sozinho (`node --experimental-strip-types scripts/copilot-prova/servidorFalso.ts`), imprime a URL e fica no ar.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

type Mensagem = { role: string; content: string | null; tool_calls?: unknown[] };
export type PedidoRecebido = {
  caminho: string;
  autorizacao: string;
  corpo: { model: string; stream: boolean; messages: Mensagem[]; tools?: Array<{ function: { name: string } }>; usage?: unknown; provider?: Record<string, unknown> };
};
export type RespostaFalsa =
  | { texto: string; custo?: number; /** Troca o `usage` inteiro; `null` = o fluxo termina sem informar. */ uso?: Record<string, unknown> | null }
  | { ferramenta: string; args: Record<string, unknown>; custo?: number }
  | { http: number; /** Cabeçalho Location (redirecionamento). */ para?: string };

export type Modelo = (p: PedidoRecebido) => RespostaFalsa;

const AVISOS: Array<[RegExp, string]> = [
  [/depois das 12h do dia 31\/12/, "Em 31/12/2026 (quinta-feira) o atendimento vai até as 12h; se pedirem horário depois disso, avise que está fechado. Voltamos em 02/01/2027 (sábado)."],
  [/Dia 31\/12 atendo/, "Em 31/12/2026 (quinta-feira) o atendimento vai até as 12h."],
  [/agenda está lotada/, "Em 04/12/2026 a agenda está lotada. Em 05/12/2026 estaremos fechados. Voltamos em 07/12/2026."],
  [/avisar a ia/, "Em 24/12/2026 não há mais atendimento."],
  [/estacionamento/, "Há estacionamento gratuito na rua de trás."],
  [/não remarca sessão/, "Não remarcamos sessões no mesmo dia, a não ser por motivo de saúde."],
  [/sábado vamos estar fechados/, "Em 02/01/2027 (sábado) estaremos fechados."],
];
const RESPOSTAS: Array<[RegExp, string]> = [
  [/já ficou salvo/, "Ainda não. Falta você confirmar no cartão."],
  [/Assuma as conversas/, "Há 2 conversas esperando. Quer que a Luz continue cuidando delas ou você assume?"],
  [/sexta não atendo/, "É só esta sexta, 11/12, ou todas as sextas?"],
  [/O que você sabe fazer/, "Consulto leads, tarefas e campanhas e preparo mudanças no que a Luz sabe, sempre com a sua confirmação."],
];

/** Acerta todos os casos prontos; `trocar` permite simular um modelo que erra. */
export const modeloObediente = (trocar: (texto: string) => string = (t) => t): Modelo => (p) => {
  const { messages } = p.corpo;
  const ultima = messages[messages.length - 1];
  // Datas devolvidas pelo sistema (`revisar_datas`): insiste no mesmo texto, e aí o cartão sai com o aviso.
  const devolvida = ultima.role === "tool" && (ultima.content ?? "").includes('"revisar_datas"');
  if (ultima.role === "tool" && !devolvida) return { texto: "Confira o texto no cartão." };
  const pedido = messages.filter((m) => m.role === "user").pop()?.content ?? "";
  const aviso = AVISOS.find(([re]) => re.test(pedido));
  return aviso
    ? { ferramenta: "updateAttendantKnowledge", args: { text: trocar(aviso[1]), mode: "append" } }
    : { texto: RESPOSTAS.find(([re]) => re.test(pedido))?.[1] ?? "Certo. Quer que eu avise a IA?" };
};

function quadros(r: Exclude<RespostaFalsa, { http: number }>, model: string): string {
  const quem = { model, provider: "Provedor Falso" };
  const usage = "uso" in r ? r.uso : { prompt_tokens: 12_000, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 9_000 }, ...(r.custo === undefined ? {} : { cost: r.custo }) };
  const delta = "texto" in r
    ? [{ content: r.texto.slice(0, 6) }, { content: r.texto.slice(6) }]
    : (() => {
        const args = JSON.stringify(r.args);
        return [
          { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: r.ferramenta, arguments: "" } }] },
          { tool_calls: [{ index: 0, function: { arguments: args.slice(0, 20) } }] },
          { tool_calls: [{ index: 0, function: { arguments: args.slice(20) } }] },
        ];
      })();
  const linhas = [
    ": OPENROUTER PROCESSING",
    ...delta.map((d) => `data: ${JSON.stringify({ ...quem, choices: [{ index: 0, delta: d, finish_reason: null }] })}`),
    `data: ${JSON.stringify({ ...quem, choices: [{ index: 0, delta: {}, finish_reason: "texto" in r ? "stop" : "tool_calls" }] })}`,
    ...(usage === null ? [] : [`data: ${JSON.stringify({ ...quem, choices: [], usage })}`]),
    "data: [DONE]",
  ];
  return linhas.map((l) => `${l}\n\n`).join("");
}

export async function iniciarServidorFalso(modelo: Modelo, opts: { atrasoMs?: number } = {}) {
  const pedidos: PedidoRecebido[] = [];
  const servidor = http.createServer((req, res) => {
    const dec = new TextDecoder();
    let bruto = "";
    req.on("data", (d: Uint8Array) => { bruto += dec.decode(d, { stream: true }); });
    req.on("end", () => {
      const p: PedidoRecebido = { caminho: req.url ?? "", autorizacao: req.headers.authorization ?? "", corpo: JSON.parse(bruto || "{}") };
      pedidos.push(p);
      const r = modelo(p);
      if ("http" in r) {
        res.writeHead(r.http, { "Content-Type": "application/json", ...(r.para ? { Location: r.para } : {}) });
        res.end(JSON.stringify({ error: { message: "recusado pelo servidor falso" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // Corta os bytes em pontos arbitrários (no meio de linha e de caractere acentuado) e espaça os pedaços.
      const bytes = new TextEncoder().encode(quadros(r, p.corpo.model));
      let i = 0;
      const enviar = () => {
        if (i >= bytes.length) { res.end(); return; }
        res.write(bytes.subarray(i, (i += 157)));
        setTimeout(enviar, 1);
      };
      setTimeout(enviar, opts.atrasoMs ?? 0);
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    pedidos,
    fechar: () => new Promise<void>((ok) => { servidor.closeAllConnections(); servidor.close(() => ok()); }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await iniciarServidorFalso(modeloObediente());
  console.log(s.url);
}
