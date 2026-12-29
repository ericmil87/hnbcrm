/**
 * "Este cliente está com uma pessoa?", por LEAD (fonte única). Só leitura: serve ao roteamento (`lib/leadChannel.ts`,
 * em query e mutation) e às guardas de agente da REST (`lib/restSendGuard.ts`, `lib/restAgentOwnership.ts`).
 *
 *  - Assumido: o responsável do lead é uma pessoa ativa (não removida, não agente) e o lead tem conversa 1:1 não
 *    arquivada com pausa INDEFINIDA ("Assumir"/repasse aceito). A espera por resposta humana (`lib/humanHold.ts`), mesmo
 *    "até alguém devolver", não é assumir: não conta aqui.
 *  - Repasse pendente: `handoffState` não concluído e não dirigido a um membro IA.
 *
 * Não importe `lib/inboundRouting` aqui: ele importa `leadChannel`, que importa este módulo (ciclo).
 */
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { isAgentActor } from "./agentActor";
import { isMembershipRevoked } from "./auth";
import { isAiPaused, isPauseOwnedByReply } from "./conversationAiMode";

type ReadCtx = { db: QueryCtx["db"] };

export type PersonHold =
  | { kind: "held"; lead: Doc<"leads">; owner: Doc<"teamMembers"> }
  | { kind: "handoff_pending"; lead: Doc<"leads">; target: Doc<"teamMembers"> | null };

export const PERSON_HOLD_CONVERSATIONS_CAP = 50;
/** Leads de um contato lidos pelas guardas de agente (envio e número), dos mais recentes. O mesmo teto do roteamento. */
export const PERSON_HOLD_GUARD_LEADS_CAP = 50;
/** Contatos com o mesmo número examinados pela guarda por cliente. */
export const PERSON_HOLD_SIBLING_CONTACTS_CAP = 5;

export type PersonHoldOptions = {
  /** Posse do próprio ator não conta (não vale para o repasse pendente). */
  exceptMemberId?: Id<"teamMembers">;
  /** Recorte das conversas que valem como "assumida" (carteira: só as do número). */
  conversationFilter?: (conversation: Doc<"conversations">) => boolean;
  /** Membros já lidos nesta chamada: vários leads com o mesmo responsável custam uma leitura só. */
  memberCache?: MemberCache;
};

export type MemberCache = Map<Id<"teamMembers">, Doc<"teamMembers"> | null>;

async function readMember(ctx: ReadCtx, id: Id<"teamMembers">, cache?: MemberCache): Promise<Doc<"teamMembers"> | null> {
  const cached = cache?.get(id);
  if (cached !== undefined) return cached;
  const member = await ctx.db.get(id);
  cache?.set(id, member);
  return member;
}

/** Sem responsável e sem repasse aberto não há o que ler. (puro) */
export function mayBeHeld(lead: Pick<Doc<"leads">, "assignedTo" | "handoffState">): boolean {
  return lead.assignedTo !== undefined || (lead.handoffState !== undefined && lead.handoffState.status !== "completed");
}

/** Pessoa (outra que não o ator) responsável pelo lead, ou null. Removida ou inativa não está atendendo ninguém. */
export async function personOwningLead(
  ctx: ReadCtx,
  lead: Doc<"leads"> | null,
  exceptMemberId?: Id<"teamMembers">,
  cache?: MemberCache
): Promise<Doc<"teamMembers"> | null> {
  if (!lead?.assignedTo || lead.assignedTo === exceptMemberId) return null;
  const owner = await readMember(ctx, lead.assignedTo, cache);
  if (!owner || owner.organizationId !== lead.organizationId || isMembershipRevoked(owner)) return null;
  return isAgentActor({ member: owner }) ? null : owner;
}

/** Lead ganho, perdido ou arquivado não puxa a entrada do cliente (as guardas de agente não usam isto). (puro) */
export function isLeadInPlay(lead: Pick<Doc<"leads">, "archivedAt" | "closedAt">): boolean {
  return lead.archivedAt === undefined && lead.closedAt === undefined;
}

/**
 * O lead tem conversa 1:1 não arquivada com pausa indefinida?
 *
 * A pausa que é SÓ da resposta humana (`isPauseOwnedByReply`) não é "assumiu a conversa": vale naquele lead, por
 * `assertNoHumanReplyHold`. Com pausa de agente por baixo, a do agente continua contando como antes.
 */
export async function hasPausedConversation(
  ctx: ReadCtx,
  leadId: Id<"leads">,
  filter?: (conversation: Doc<"conversations">) => boolean
): Promise<boolean> {
  const conversations = await ctx.db
    .query("conversations")
    .withIndex("by_lead", (q) => q.eq("leadId", leadId))
    .take(PERSON_HOLD_CONVERSATIONS_CAP);
  return conversations.some(
    (c) =>
      c.kind !== "group" &&
      c.archivedAt === undefined &&
      !isPauseOwnedByReply(c) &&
      isAiPaused(c.aiPausedUntil) &&
      (!filter || filter(c))
  );
}

/** Repasse do lead esperando uma PESSOA (`target` = destinatário, ou null), ou null se não há. */
export async function pendingPersonHandoff(
  ctx: ReadCtx,
  lead: Doc<"leads"> | null,
  cache?: MemberCache
): Promise<{ target: Doc<"teamMembers"> | null } | null> {
  const state = lead?.handoffState;
  if (!state || state.status === "completed") return null;
  const target = state.toMemberId ? await readMember(ctx, state.toMemberId, cache) : null;
  if (target && isAgentActor({ member: target })) return null;
  return { target };
}

export async function personHoldOnLead(
  ctx: ReadCtx,
  lead: Doc<"leads">,
  opts: PersonHoldOptions = {}
): Promise<PersonHold | null> {
  if (!mayBeHeld(lead)) return null;
  const owner = await personOwningLead(ctx, lead, opts.exceptMemberId, opts.memberCache);
  if (owner && (await hasPausedConversation(ctx, lead._id, opts.conversationFilter))) {
    return { kind: "held", lead, owner };
  }
  const pending = await pendingPersonHandoff(ctx, lead, opts.memberCache);
  return pending ? { kind: "handoff_pending", lead, target: pending.target } : null;
}

/**
 * `personHoldOnLead` recortado para UM número (carteira por responsável ligada): o lead carimbado com o número, ou sem
 * carimbo com conversa dele (a pausada, quando assumido; repasse pendente não tem pausa, vale qualquer conversa dele).
 */
export async function personHoldOnNumber(
  ctx: ReadCtx,
  lead: Doc<"leads">,
  channelConfigId: Id<"channelConfigs">,
  opts: PersonHoldOptions = {}
): Promise<PersonHold | null> {
  if (lead.channelConfigId !== undefined) {
    return lead.channelConfigId === channelConfigId ? await personHoldOnLead(ctx, lead, opts) : null;
  }
  const hold = await personHoldOnLead(ctx, lead, {
    ...opts,
    conversationFilter: (c) => c.channelConfigId === channelConfigId && (opts.conversationFilter?.(c) ?? true),
  });
  if (!hold || hold.kind === "held") return hold;
  const conversations = await ctx.db
    .query("conversations")
    .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
    .take(PERSON_HOLD_CONVERSATIONS_CAP);
  return conversations.some((c) => c.channelConfigId === channelConfigId) ? hold : null;
}

/** O primeiro lead da lista (na ordem dada) que está com uma pessoa, ou null. */
export async function firstPersonHold(
  ctx: ReadCtx,
  leads: Doc<"leads">[],
  opts: PersonHoldOptions = {}
): Promise<PersonHold | null> {
  for (const lead of leads) {
    const hold = await personHoldOnLead(ctx, lead, opts);
    if (hold) return hold;
  }
  return null;
}
