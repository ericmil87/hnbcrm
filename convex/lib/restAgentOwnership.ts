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
 *  - Excluir o lead (`POST /leads/delete`): recusa o lead de uma pessoa e o com repasse esperando uma pessoa.
 *  - Número do contato (`contacts/update`, `contacts/enrich`, `/conversations/start`): o agente não muda `phone` nem
 *    `whatsappNumber` de um cliente atendido (`lib/personHold.ts`), nem põe o número dele em outro contato. Sem isto a
 *    próxima mensagem do cliente caía fora da conversa da pessoa.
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
import { contactsSharingNumbers, SEND_GUARD_PREFIX } from "./restSendGuard";
import { firstPersonHold, pendingPersonHandoff, PERSON_HOLD_LEADS_CAP, type PersonHold } from "./personHold";
import { canSeeLeadDoc, loadMemberScope } from "./memberScopeDb";
import { phoneLookupCandidates } from "./phone";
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

/** Agente não exclui o lead de uma pessoa (a exclusão apagaria a posse), nem um com repasse esperando uma pessoa. */
export async function assertAgentMayDeleteLead(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  lead: Doc<"leads">,
  agent: boolean
): Promise<void> {
  if (!agent) return;
  const tail = "O lead NÃO foi excluído.";
  const owner = await humanMember(ctx, lead.organizationId, lead.assignedTo, actor._id);
  if (owner && !isMembershipRevoked(owner)) throw humanOwnsError(owner, tail, `Este lead está com ${owner.name}.`);
  const pending = await pendingPersonHandoff(ctx, lead);
  if (pending) throw humanOwnsError(pending.target, tail, "Há um repasse deste lead esperando uma pessoa.");
}

/** Uma pessoa atende (ou é esperada em) algum lead deste contato? `onlyVisible` recorta pela carteira do ator. */
export async function contactPersonHold(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  contact: Doc<"contacts">,
  onlyVisible = false
): Promise<PersonHold | null> {
  const rows = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .order("desc")
    .take(PERSON_HOLD_LEADS_CAP * 2);
  const leads: Doc<"leads">[] = [];
  const scope = onlyVisible ? await loadMemberScope(ctx, actor) : null;
  for (const lead of rows) {
    if (lead.organizationId !== contact.organizationId) continue;
    if (scope && !scope.all && !(await canSeeLeadDoc(ctx, scope, lead))) continue;
    leads.push(lead);
  }
  return await firstPersonHold(ctx, leads, { exceptMemberId: actor._id });
}

/** `b` é a mesma sequência de dígitos de `a`, ou a outra grafia BR (9º dígito)? */
function isRespelling(a: string, b: string): boolean {
  const digits = (v: string) => v.replace(/\D/g, "");
  return digits(a) !== "" && phoneLookupCandidates(digits(a)).includes(digits(b));
}

/**
 * Agente mudando `phone`/`whatsappNumber`: recusa se o contato está com uma pessoa, ou se o número novo é de outro
 * contato que uma pessoa atende. Qualquer mudança do TEXTO gravado conta (o ingest procura o contato por igualdade).
 * `respellingAllowed`: a grafia que o WhatsApp confirmou para o mesmo número (`/start`) passa.
 */
export async function assertAgentMayChangeContactNumber(
  ctx: MutationCtx,
  args: {
    contact: Doc<"contacts">;
    next: { phone?: unknown; whatsappNumber?: unknown };
    member: Doc<"teamMembers">;
    apiKeyActsAs?: ApiKeyActsAs;
    respellingAllowed?: boolean;
  }
): Promise<void> {
  const { contact, next, member } = args;
  if (!agentActorOf(member, args.apiKeyActsAs)) return;
  const current = [contact.phone, contact.whatsappNumber].filter((n): n is string => !!n);
  const changed: string[] = [];
  let changes = false;
  for (const field of ["phone", "whatsappNumber"] as const) {
    const value = next[field];
    if (value === undefined || (value || "") === (contact[field] ?? "")) continue;
    const text = typeof value === "string" ? value : "";
    if (text && args.respellingAllowed && current.some((n) => isRespelling(n, text))) continue;
    changes = true;
    if (text) changed.push(text);
  }
  if (!changes) return;
  const tail = "O número NÃO foi alterado.";
  const own = await contactPersonHold(ctx, member, contact);
  if (own) {
    // Carteira: o responsável de um lead fora da carteira do ator não é revelado.
    const scope = await loadMemberScope(ctx, member);
    const visible = scope.all || (await canSeeLeadDoc(ctx, scope, own.lead));
    const holder = visible ? (own.kind === "held" ? own.owner : own.target) : null;
    throw humanOwnsError(holder, tail, "Uma pessoa da equipe atende este cliente.");
  }
  if (changed.length === 0) return;
  for (const other of await contactsSharingNumbers(ctx, contact.organizationId, contact, changed)) {
    const hold = await contactPersonHold(ctx, member, other, true);
    if (hold) {
      throw humanOwnsError(hold.kind === "held" ? hold.owner : hold.target, tail, "Este número é de um cliente que uma pessoa atende.");
    }
  }
}
