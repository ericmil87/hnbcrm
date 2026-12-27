/**
 * "Este ator é um agente?" — porta única (rodada de segurança da API, frente J).
 *
 * Regra do produto: "avisar, não travar". Risco que é decisão do operador HUMANO vira aviso + aceite explícito e
 * auditado; um agente (membro IA, ou a chave de API dele) NUNCA dá esse aceite nem faz os atos "só de pessoa"
 * (lançar/retomar campanha, reenviar uma campanha concluída, remover opt-out, ativar publicação em grupo, aceitar ou
 * recusar repasse que não foi dirigido a ele).
 *
 * "Agente" (frentes J + K):
 *  - membro `type: "ai"`: sempre agente, com ou sem chave;
 *  - chave de API com `actsAs` gravado: vale o que a chave diz (`agent` = robô usando o acesso do membro;
 *    `person` = aceite explícito e auditado de quem criou: "esta chave age como eu");
 *  - chave antiga sem `actsAs` e o app (sem chave): decide o tipo do membro, o comportamento de sempre.
 * Todo ponto que decide "pessoa x agente" chama `isAgentActor`/`assertHumanActor` com o membro E a chave
 * (`apiKeyActsAs` que a REST repassa), nunca `member.type === "ai"` direto.
 *
 * O Copiloto do app e a confirmação humana de `pendingActions` chegam aqui com o membro HUMANO que confirmou: não são
 * agentes para esta regra. O Atendente IA nativo não passa por estes atos.
 */
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";

export type ApiKeyActsAs = "agent" | "person";

/** Membro + chave (quando o ato veio pela REST/MCP). `apiKey` ausente = app ou chamada sem chave. */
export type AgentActorArgs = {
  member: Pick<Doc<"teamMembers">, "type"> | null | undefined;
  apiKey?: { actsAs?: ApiKeyActsAs } | null;
};

/** O ator é um agente (não pode dar aceite humano nem fazer ato "só de pessoa"). */
export function isAgentActor(args: AgentActorArgs): boolean {
  if (args.member?.type === "ai") return true;
  return args.apiKey?.actsAs === "agent";
}

/** Atalho para as internas que recebem `apiKeyActsAs` solto. */
export function agentActorOf(member: AgentActorArgs["member"], apiKeyActsAs: ApiKeyActsAs | undefined): boolean {
  return isAgentActor({ member, apiKey: apiKeyActsAs ? { actsAs: apiKeyActsAs } : null });
}

/** Prefixo estável que a REST transforma em 403 `{ code: "human_ack_required" }` (`router.ts`). */
export const HUMAN_ONLY_PREFIX = "HUMAN_ONLY:";

export type HumanOnlyAct =
  | "campaign_launch"
  | "campaign_resume"
  | "campaign_retry_completed"
  | "campaign_retry_auto_resume"
  | "opt_out_remove"
  | "group_post_activate"
  | "group_post_approve"
  | "group_post_edit_active"
  | "handoff_accept"
  | "handoff_reject";

const HUMAN_ONLY_MESSAGES: Record<HumanOnlyAct, string> = {
  campaign_launch:
    "Somente uma pessoa pode lançar uma campanha — a IA e chaves de API que agem como agente não podem dar os aceites do lançamento (consentimento LGPD, risco do número, mensagem privada a membros de grupo, limites acima do seguro). Deixe o rascunho pronto e peça a uma pessoa da equipe para lançar na tela de Campanhas.",
  campaign_resume:
    "Somente uma pessoa pode retomar uma campanha pausada — a IA e chaves de API que agem como agente não podem. Peça a uma pessoa da equipe para retomar na tela de Campanhas.",
  campaign_retry_completed:
    "Somente uma pessoa pode reenviar as falhas de uma campanha concluída (ela volta a enviar na hora) — a IA e chaves de API que agem como agente não podem. Peça a uma pessoa da equipe para fazer isso na tela de Campanhas.",
  campaign_retry_auto_resume:
    "Somente uma pessoa pode reenviar as falhas de uma campanha pausada pela franquia do plano: ela volta a enviar sozinha quando a franquia renovar, sem ninguém decidir. A IA e chaves de API que agem como agente não podem. Peça a uma pessoa da equipe para fazer isso na tela de Campanhas.",
  opt_out_remove:
    "Somente uma pessoa pode tirar um número da lista de supressão (opt-out) — a IA e chaves de API que agem como agente não podem. Peça a uma pessoa da equipe para fazer isso na tela de Campanhas.",
  group_post_activate:
    "Somente uma pessoa pode ativar uma publicação programada em grupo (a partir daí o CRM escreve sozinho na sala) — a IA e chaves de API que agem como agente não podem. Deixe a publicação pronta e peça a uma pessoa da equipe para ativar no app.",
  group_post_approve:
    "Somente uma pessoa pode aprovar o texto de uma publicação em grupo (é a aprovação humana que a publicação exige antes de sair) — a IA e chaves de API que agem como agente não podem, nem editando o texto. Você pode recusar o texto; para aprovar, peça a uma pessoa da equipe no app.",
  group_post_edit_active:
    "Somente uma pessoa pode mudar grupos, agenda ou conteúdo de uma publicação ATIVA — a IA e chaves de API que agem como agente não podem (renomear continua liberado). Peça a uma pessoa da equipe, ou pause a publicação e deixe a mudança pronta para alguém reativar.",
  handoff_accept:
    "Somente uma pessoa pode aceitar este repasse (aceitar é assumir a conversa) — a IA e chaves de API que agem como agente só aceitam repasse que outro membro dirigiu ao próprio agente. Deixe uma nota interna com o contexto e espere uma pessoa da equipe aceitar em Requer atenção.",
  handoff_reject:
    "Somente uma pessoa pode recusar este repasse (recusar é devolver a conversa à IA) — a IA e chaves de API que agem como agente só recusam repasse que outro membro dirigiu ao próprio agente. Deixe uma nota interna com o contexto e espere uma pessoa da equipe decidir em Requer atenção.",
};

export function humanOnlyMessage(act: HumanOnlyAct): string {
  return HUMAN_ONLY_MESSAGES[act];
}

/** Lança o erro "só de pessoa" quando o ator é um agente. */
export function assertHumanActor(actor: AgentActorArgs, act: HumanOnlyAct): void {
  if (isAgentActor(actor)) throw new ConvexError(`${HUMAN_ONLY_PREFIX} ${humanOnlyMessage(act)}`);
}

/**
 * Texto cru de um erro que chegou ao http action. Em produção o `message` de um `ConvexError` pode vir com prefixo do
 * runtime, pilha e outras linhas; o `data` (texto) é exatamente o que o servidor lançou, então é ele que vale.
 */
export function convexErrorText(error: unknown): string {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}

/** Mensagem de um erro "só de pessoa" (sem o prefixo, só a 1ª linha), ou null. */
export function parseHumanOnlyError(text: string): string | null {
  const at = text.indexOf(HUMAN_ONLY_PREFIX);
  if (at === -1) return null;
  let msg = text.slice(at + HUMAN_ONLY_PREFIX.length).split("\n")[0].trim();
  // Serializado como JSON dentro de outra string: corta a aspa final e desescapa.
  if (msg.endsWith('"')) msg = msg.slice(0, -1);
  return msg.replace(/\\"/g, '"').trim();
}
