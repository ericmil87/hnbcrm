/**
 * "Este cliente está com uma pessoa?", por LEAD (fonte única). Só leitura: serve ao roteamento (`lib/leadChannel.ts`,
 * em query e mutation) e às guardas de agente da REST (`lib/restSendGuard.ts`, `lib/restAgentOwnership.ts`).
 *
 *  - Assumido: o responsável do lead é uma pessoa ativa (não removida, não agente) e o lead tem conversa 1:1 não
 *    arquivada com pausa INDEFINIDA ("Assumir"/repasse aceito).
 *  - Repasse pendente: `handoffState` não concluído e não dirigido a um membro IA.
 *
 * Não importe `lib/inboundRouting` aqui: ele importa `leadChannel`, que importa este módulo (ciclo).
 */
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { isAgentActor } from "./agentActor";
import { isMembershipRevoked } from "./auth";
import { isAiPaused } from "./conversationAiMode";

type ReadCtx = { db: QueryCtx["db"] };

export type PersonHold =
  | { kind: "held"; lead: Doc<"leads">; owner: Doc<"teamMembers"> }
  | { kind: "handoff_pending"; lead: Doc<"leads">; target: Doc<"teamMembers"> | null };

/** Leads de um contato examinados (do mais recente ao mais antigo). */
export const PERSON_HOLD_LEADS_CAP = 10;
export const PERSON_HOLD_CONVERSATIONS_CAP = 50;
/** Contatos com o mesmo número examinados pela guarda por cliente. */
export const PERSON_HOLD_SIBLING_CONTACTS_CAP = 5;

export type PersonHoldOptions = {
  /** Posse do próprio ator não conta (não vale para o repasse pendente). */
  exceptMemberId?: Id<"teamMembers">;
  /** Recorte das conversas que valem como "assumida" (carteira: só as do número). */
  conversationFilter?: (conversation: Doc<"conversations">) => boolean;
};

/** Sem responsável e sem repasse aberto não há o que ler. (puro) */
export function mayBeHeld(lead: Pick<Doc<"leads">, "assignedTo" | "handoffState">): boolean {
  return lead.assignedTo !== undefined || (lead.handoffState !== undefined && lead.handoffState.status !== "completed");
}

/** Pessoa (outra que não o ator) responsável pelo lead, ou null. Removida ou inativa não está atendendo ninguém. */
export async function personOwningLead(
  ctx: ReadCtx,
  lead: Doc<"leads"> | null,
  exceptMemberId?: Id<"teamMembers">
): Promise<Doc<"teamMembers"> | null> {
  if (!lead?.assignedTo || lead.assignedTo === exceptMemberId) return null;
  const owner = await ctx.db.get(lead.assignedTo);
  if (!owner || owner.organizationId !== lead.organizationId || isMembershipRevoked(owner)) return null;
  return isAgentActor({ member: owner }) ? null : owner;
}

/** O lead tem conversa 1:1 não arquivada com pausa indefinida? */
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
    (c) => c.kind !== "group" && c.archivedAt === undefined && isAiPaused(c.aiPausedUntil) && (!filter || filter(c))
  );
}

/** Repasse do lead esperando uma PESSOA (`target` = destinatário, ou null), ou null se não há. */
export async function pendingPersonHandoff(
  ctx: ReadCtx,
  lead: Doc<"leads"> | null
): Promise<{ target: Doc<"teamMembers"> | null } | null> {
  const state = lead?.handoffState;
  if (!state || state.status === "completed") return null;
  const target = state.toMemberId ? await ctx.db.get(state.toMemberId) : null;
  if (target && isAgentActor({ member: target })) return null;
  return { target };
}

export async function personHoldOnLead(
  ctx: ReadCtx,
  lead: Doc<"leads">,
  opts: PersonHoldOptions = {}
): Promise<PersonHold | null> {
  if (!mayBeHeld(lead)) return null;
  const owner = await personOwningLead(ctx, lead, opts.exceptMemberId);
  if (owner && (await hasPausedConversation(ctx, lead._id, opts.conversationFilter))) {
    return { kind: "held", lead, owner };
  }
  const pending = await pendingPersonHandoff(ctx, lead);
  return pending ? { kind: "handoff_pending", lead, target: pending.target } : null;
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
