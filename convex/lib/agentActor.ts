/**
 * "Este ator é um agente?" — porta única (rodada de segurança da API, frente J).
 *
 * Regra do produto: "avisar, não travar". Risco que é decisão do operador HUMANO vira aviso + aceite explícito e
 * auditado; um agente (membro IA, ou a chave de API dele) NUNCA dá esse aceite nem faz os atos "só de pessoa"
 * (lançar/retomar campanha, reenviar uma campanha concluída, remover opt-out, ativar publicação em grupo).
 *
 * Hoje "agente" = membro `type: "ai"`. A frente K (chaves "de agente" para membro humano) estende ESTA função; todo
 * ponto que decide "pessoa x agente" chama `isAgentActor`, nunca `member.type === "ai"` direto.
 *
 * O Copiloto do app e a confirmação humana de `pendingActions` chegam aqui com o membro HUMANO que confirmou: não são
 * agentes para esta regra. O Atendente IA nativo não passa por estes atos.
 */
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";

/** O ator é um agente de IA (não pode dar aceite humano nem fazer ato "só de pessoa"). */
export function isAgentActor(member: Pick<Doc<"teamMembers">, "type"> | null | undefined): boolean {
  return member?.type === "ai";
}

/** Prefixo estável que a REST transforma em 403 `{ code: "human_ack_required" }` (`router.ts`). */
export const HUMAN_ONLY_PREFIX = "HUMAN_ONLY:";

export type HumanOnlyAct =
  | "campaign_launch"
  | "campaign_resume"
  | "campaign_retry_completed"
  | "opt_out_remove"
  | "group_post_activate";

const HUMAN_ONLY_MESSAGES: Record<HumanOnlyAct, string> = {
  campaign_launch:
    "Somente uma pessoa pode lançar uma campanha — a IA e chaves de API de membros de IA não podem dar os aceites do lançamento (consentimento LGPD, risco do número, mensagem privada a membros de grupo, limites acima do seguro). Deixe o rascunho pronto e peça a uma pessoa da equipe para lançar na tela de Campanhas.",
  campaign_resume:
    "Somente uma pessoa pode retomar uma campanha pausada — a IA e chaves de API de membros de IA não podem. Peça a uma pessoa da equipe para retomar na tela de Campanhas.",
  campaign_retry_completed:
    "Somente uma pessoa pode reenviar as falhas de uma campanha concluída (ela volta a enviar na hora) — a IA e chaves de API de membros de IA não podem. Peça a uma pessoa da equipe para fazer isso na tela de Campanhas.",
  opt_out_remove:
    "Somente uma pessoa pode tirar um número da lista de supressão (opt-out) — a IA e chaves de API de membros de IA não podem. Peça a uma pessoa da equipe para fazer isso na tela de Campanhas.",
  group_post_activate:
    "Somente uma pessoa pode ativar uma publicação programada em grupo (a partir daí o CRM escreve sozinho na sala) — a IA e chaves de API de membros de IA não podem. Deixe a publicação pronta e peça a uma pessoa da equipe para ativar no app.",
};

export function humanOnlyMessage(act: HumanOnlyAct): string {
  return HUMAN_ONLY_MESSAGES[act];
}

/** Lança o erro "só de pessoa" quando o ator é um agente. */
export function assertHumanActor(member: Pick<Doc<"teamMembers">, "type"> | null | undefined, act: HumanOnlyAct): void {
  if (isAgentActor(member)) throw new ConvexError(`${HUMAN_ONLY_PREFIX} ${humanOnlyMessage(act)}`);
}
