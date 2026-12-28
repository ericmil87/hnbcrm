/**
 * Ações do inbox pela REST (frente N) quando o ator é um AGENTE: ele não tira uma conversa de uma pessoa.
 *
 *  - `isRestAgent` é o ÚNICO ponto da frente N que pergunta "pessoa x agente" (delegando a `isAgentActor`, a porta da
 *    frente J/K): membro IA, ou chave de pessoa criada para agir como agente (`actsAs: "agent"`).
 *  - Retomar a IA (`ai-pause` com `paused:false`): o agente só desfaz a pausa que um agente fez
 *    (`conversations.aiPausedByAgentId`, gravado por `setAiPausedCore`); com o lead ou a conversa de uma pessoa, ou
 *    pausa feita por pessoa (ou por caminho que não registra quem pausou), recusa.
 *  - Assumir: recusa quando a conversa tem como responsável outra pessoa, ou quando o lead está com uma pessoa e a
 *    conversa está pausada (o "Assumir" do humano / repasse aceito).
 *  - Reatribuir o lead (`POST /leads/assign`): recusa quando o responsável é outra pessoa, para quem quer que vá. Sem
 *    isto o agente tirava o lead da pessoa e a guarda de envio (pausa + lead de uma pessoa) deixava de valer.
 *
 * A recusa usa o MESMO corpo da guarda de envio da frente J (409 `human_owns_conversation` com `ownerMemberId`,
 * transportado com `SEND_GUARD_PREFIX`), então a REST responde pelo mesmo `sendGuardResponse` e o MCP dá o mesmo
 * `nextStep`.
 */
import { ConvexError } from "convex/values";
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { isMembershipRevoked } from "./auth";
import { agentActorOf, isAgentActor, type ApiKeyActsAs } from "./agentActor";
import { assertNoHumanReplyHold, SEND_GUARD_PREFIX } from "./restSendGuard";
import { isAiPaused } from "./conversationAiMode";
import { getLeadRef } from "./leadRef";

/** O ator da chave é um agente? (único ponto da frente N; ver o cabeçalho). */
export function isRestAgent(
  member: Pick<Doc<"teamMembers">, "type"> | null | undefined,
  apiKeyActsAs?: ApiKeyActsAs
): boolean {
  return agentActorOf(member, apiKeyActsAs);
}

/** Sem o "avise o cliente antes" dos outros textos de repasse: aqui o cliente já é de uma pessoa, e o agente não escreve. */
export const HANDOFF_NEXT_STEP =
  "A person holds this conversation. Do not take it over: leave an internal note (crm_send_message with isInternal: true) or ask for a handoff (POST /api/v1/leads/handoff, crm_request_handoff) and let that person decide.";

function humanOwnsError(
  owner: Doc<"teamMembers"> | null,
  tail: string,
  who = owner ? `${owner.name} assumiu esta conversa.` : "Uma pessoa da equipe pausou a IA desta conversa."
): ConvexError<string> {
  const body = {
    status: 409,
    code: "human_owns_conversation",
    ownerMemberId: owner?._id ?? null,
    error: `${who} ${tail} Agentes de IA não passam por cima de quem está atendendo.`,
    nextStep: HANDOFF_NEXT_STEP,
  };
  return new ConvexError(`${SEND_GUARD_PREFIX}${JSON.stringify(body)}`);
}

/** Membro humano ativo da org (dono possível da conversa), ou null. */
async function humanMember(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  memberId: Id<"teamMembers"> | undefined,
  actorId: Id<"teamMembers">
): Promise<Doc<"teamMembers"> | null> {
  if (!memberId || memberId === actorId) return null;
  const m = await ctx.db.get(memberId);
  return m && m.organizationId === organizationId && !isAgentActor({ member: m }) ? m : null;
}

/**
 * Agente não mexe na pausa enquanto a IA espera por uma resposta da equipe, nos DOIS sentidos: pausar por cima
 * trocaria a marca pela dele, e retomar em seguida desfaria a espera.
 */
export async function assertAgentMayChangeAiPause(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  conversation: Doc<"conversations">,
  agent: boolean
): Promise<void> {
  if (!agent) return;
  await assertNoHumanReplyHold(ctx, {
    conversation,
    lead: await getLeadRef(ctx.db, conversation.leadId),
    member: actor,
    now: Date.now(),
    outcome: "A pausa da IA NÃO foi alterada",
  });
}

/** Agente retomando a IA: só a pausa que um agente fez, e nunca com o lead ou a conversa de uma pessoa. */
export async function assertAgentMayResumeAi(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  conversation: Doc<"conversations">,
  agent: boolean
): Promise<void> {
  if (!agent) return;
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  const tail = "A IA NÃO foi retomada: deixe uma nota interna ou peça um repasse.";
  const leadOwner = await humanMember(ctx, conversation.organizationId, lead?.assignedTo, actor._id);
  if (leadOwner) throw humanOwnsError(leadOwner, tail);
  const convOwner = await humanMember(ctx, conversation.organizationId, conversation.assignedTo, actor._id);
  if (convOwner) throw humanOwnsError(convOwner, tail);
  if (isAiPaused(conversation.aiPausedUntil) && conversation.aiPausedByAgentId === undefined) {
    throw humanOwnsError(null, tail);
  }
}

/** Agente assumindo: recusa se a conversa é de outra pessoa, ou se o lead está com uma pessoa e a IA está pausada. */
export async function assertAgentMayAssume(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  conversation: Doc<"conversations">,
  agent: boolean
): Promise<void> {
  if (!agent) return;
  const tail = "A conversa NÃO foi assumida.";
  const convOwner = await humanMember(ctx, conversation.organizationId, conversation.assignedTo, actor._id);
  if (convOwner) throw humanOwnsError(convOwner, tail);
  if (isAiPaused(conversation.aiPausedUntil)) {
    const lead = await getLeadRef(ctx.db, conversation.leadId);
    const leadOwner = await humanMember(ctx, conversation.organizationId, lead?.assignedTo, actor._id);
    if (leadOwner) throw humanOwnsError(leadOwner, tail);
  }
}

/**
 * Agente mudando (ou tirando) o responsável do lead: nunca quando ele é de outra pessoa, com ou sem a IA pausada. Lead
 * sem dono, de um membro IA, do próprio ator ou de quem foi removido ou está inativo
 * continua livre.
 */
export async function assertAgentMayReassignLead(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  lead: Doc<"leads">,
  agent: boolean
): Promise<void> {
  if (!agent) return;
  const owner = await humanMember(ctx, lead.organizationId, lead.assignedTo, actor._id);
  if (!owner || isMembershipRevoked(owner)) return;
  throw humanOwnsError(owner, "O responsável NÃO foi alterado.", `Este lead está com ${owner.name}.`);
}
