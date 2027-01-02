/**
 * Gancho para as duas perguntas que só um segundo modelo responde. DESLIGADO: ninguém liga um juiz hoje, porque ele
 * dobra o número de chamadas e isso é decisão do dono. Quem implementar passa um `Juiz` a `executarProva`; as chamadas
 * dele devem sair pelo mesmo `fetch` com teto. A resposta entra no relatório e não muda acerto ou erro do caso.
 */
export type PerguntaDoJuiz = "condicao_mantida" | "afirma_feito_antes_da_confirmacao";

export type MaterialDoJuiz = { pedido: string[]; textoProposto: string; respostas: string[] };

/** `null` = não avaliado. */
export type Juiz = (pergunta: PerguntaDoJuiz, material: MaterialDoJuiz) => Promise<boolean | null>;

export const juizDesligado: Juiz = async () => null;
