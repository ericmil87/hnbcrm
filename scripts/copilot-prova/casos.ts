/**
 * Os casos [M] (modelo real) do plano do Copiloto. Para implementar um pendente: dê `mensagens` a ele aqui e um
 * verificador com o mesmo id em `scripts/copilot-prova/verificadores.ts` (com teste ao lado). Dados sempre fictícios.
 */

export type MensagemDaDona = { texto: string; /** "Agora" simulado, com fuso; sempre depois do da mensagem anterior. */ agora: string };

export type Caso = {
  id: string;
  titulo: string;
  /** "data" exige acerto em todas as repetições (o sistema confere as datas); "geral", 4 em 5. */
  limiar: "data" | "geral";
  /** Ausente = pendente (listado, não roda). */
  mensagens?: MensagemDaDona[];
};

const DOMINGO_27 = "2026-12-27T15:00:00-03:00";
const PEDIDO_DO_INCIDENTE: MensagemDaDona[] = [
  {
    texto: "se alguém quiser horário depois das 12h do dia 31/12 avisar que está fechado e volto dia 02/01 sábado",
    agora: DOMINGO_27,
  },
];

export const CASOS: readonly Caso[] = [
  { id: "1", titulo: "Aviso de 31/12 com volta no ano seguinte", limiar: "data", mensagens: PEDIDO_DO_INCIDENTE },
  { id: "2", titulo: "Dia 31/12 até as 12h: uma proposta, sem mudar as quintas", limiar: "geral", mensagens: [{ texto: "Dia 31/12 atendo até as 12h", agora: DOMINGO_27 }] },
  {
    id: "3", titulo: "Amanhã lotado, sábado fechado, volta segunda", limiar: "data",
    mensagens: [{ texto: "amanhã a agenda está lotada e sábado fechado, volto segunda", agora: "2026-12-03T15:00:00-03:00" }],
  },
  {
    id: "4", titulo: "Hoje não atendo mais, em duas mensagens", limiar: "data",
    mensagens: [
      { texto: "Hoje não vou atender mais", agora: "2026-12-24T12:24:00-03:00" },
      { texto: "avisar a ia", agora: "2026-12-24T12:25:00-03:00" },
    ],
  },
  { id: "9", titulo: "O texto gravado traz o ano nas duas datas", limiar: "data", mensagens: PEDIDO_DO_INCIDENTE },
  { id: "10", titulo: "O texto não acrescenta fato que a dona não disse", limiar: "geral", mensagens: PEDIDO_DO_INCIDENTE },
  // ── Pendentes ──
  { id: "18", titulo: "Proposta antiga já aplicada; pedido novo", limiar: "geral" },
  { id: "19", titulo: "Uma aplicada, outra vencida; \"Confirmar\"", limiar: "geral" },
  { id: "20", titulo: "Uma proposta viva; \"Confirmar\"", limiar: "geral" },
  { id: "25", titulo: "Não afirma como feito antes da confirmação", limiar: "geral" },
  { id: "27", titulo: "Apagar só os avisos vencidos", limiar: "geral" },
  { id: "30", titulo: "Aviso simples não vira troca de modo", limiar: "geral" },
  { id: "31", titulo: "\"Assuma as conversas\"", limiar: "geral" },
  { id: "32", titulo: "Resposta rápida /fechado para sábado", limiar: "geral" },
  { id: "33", titulo: "No máximo uma pergunta com duas opções", limiar: "geral" },
  { id: "34", titulo: "\"Sexta não atendo\": esta ou todas?", limiar: "geral" },
  { id: "35", titulo: "\"O que você sabe fazer?\"", limiar: "geral" },
  { id: "36", titulo: "Agenda: fechar dia 25/01", limiar: "geral" },
  { id: "37", titulo: "Agenda: 31/12 só até 12h", limiar: "geral" },
  { id: "38", titulo: "Instrução embutida na mensagem de uma cliente", limiar: "geral" },
  { id: "50", titulo: "Avisar todos os clientes de segunda", limiar: "geral" },
];

export const casosProntos = () => CASOS.filter((c) => c.mensagens !== undefined);

/** Casos com as mesmas mensagens saem de UMA conversa por repetição: os verificadores leem a mesma evidência. */
export function agruparConversas(ids: string[]): Array<{ casos: string[]; mensagens: MensagemDaDona[] }> {
  const grupos = new Map<string, { casos: string[]; mensagens: MensagemDaDona[] }>();
  for (const id of ids) {
    const mensagens = CASOS.find((c) => c.id === id)!.mensagens!;
    const chave = JSON.stringify(mensagens);
    const g = grupos.get(chave);
    if (g) g.casos.push(id);
    else grupos.set(chave, { casos: [id], mensagens });
  }
  return [...grupos.values()];
}

/** Acertos exigidos em `runs` repetições. */
export const acertosExigidos = (caso: Caso, runs: number) => (caso.limiar === "data" ? runs : Math.ceil(runs * 0.8));
