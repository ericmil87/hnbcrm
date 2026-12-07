/**
 * Carteira por responsável (módulo opcional `memberScope`) — regra PURA de visibilidade.
 *
 * Eixo de ESCOPO, separado do nível de permissão (`inbox: reply` continua dizendo o que o membro
 * pode FAZER; o escopo diz em QUAIS conversas). Com o módulo ligado:
 *  - vê tudo: papel `admin` ou `manager`, e membro IA (ator de sistema);
 *  - restrito: todo o resto (papel `agent`, e qualquer papel desconhecido — fail-closed).
 *
 * O membro restrito vê uma conversa quando ao menos uma condição vale:
 *  1. é responsável pelo número da conversa (`channelConfigs.ownerMemberIds`);
 *  2. a conversa está atribuída a ele (`conversations.assignedTo`);
 *  3. o lead da conversa está atribuído a ele (`leads.assignedTo`).
 * Na dúvida (conversa sem número, número sem responsável, lead apagado) ele NÃO vê.
 *
 * Com o módulo desligado todo mundo é `SCOPE_ALL` e nada muda. As leituras ao banco ficam em
 * `memberScopeDb.ts` (a porta); aqui não entra `ctx`.
 */
import type { Doc, Id } from "../_generated/dataModel";

/** Teto de responsáveis por número (ex.: corretor + assistente). */
export const MAX_CHANNEL_OWNERS = 5;

export type MemberScope =
  | { all: true }
  | {
      all: false;
      memberId: Id<"teamMembers">;
      /** Ids (string) dos `channelConfigs` de que o membro é responsável. */
      ownedChannelIds: ReadonlySet<string>;
    };

export const SCOPE_ALL: MemberScope = { all: true };

type ScopeMember = Pick<Doc<"teamMembers">, "_id" | "role" | "type">;

/** Papéis que veem a organização inteira mesmo com o módulo ligado. */
export function seesWholeOrg(member: Pick<Doc<"teamMembers">, "role" | "type">): boolean {
  return member.role === "admin" || member.role === "manager" || member.type === "ai";
}

/** Escopo do leitor a partir do que já foi lido (membro, módulo, números da org). */
export function buildMemberScope(
  member: ScopeMember,
  moduleOn: boolean,
  channels: ReadonlyArray<Pick<Doc<"channelConfigs">, "_id" | "ownerMemberIds">>,
): MemberScope {
  if (!moduleOn || seesWholeOrg(member)) return SCOPE_ALL;
  const owned = new Set<string>();
  for (const c of channels) {
    if (c.ownerMemberIds?.includes(member._id)) owned.add(c._id);
  }
  return { all: false, memberId: member._id, ownedChannelIds: owned };
}

export type ScopeConversation = Pick<Doc<"conversations">, "channelConfigId" | "assignedTo" | "leadId">;

/**
 * Decisão SEM o lead: `true` = vê, `false` = não vê, `"needs_lead"` = só o lead decide
 * (quem chama lê o lead e usa `canSeeConversation`).
 */
export function conversationVerdictWithoutLead(
  scope: MemberScope,
  conversation: ScopeConversation,
): boolean | "needs_lead" {
  if (scope.all) return true;
  if (conversation.channelConfigId && scope.ownedChannelIds.has(conversation.channelConfigId)) return true;
  if (conversation.assignedTo !== undefined && conversation.assignedTo === scope.memberId) return true;
  return conversation.leadId ? "needs_lead" : false;
}

/** Decisão completa. `lead` = o lead da conversa já lido (`null`/ausente = sem lead ou apagado). */
export function canSeeConversation(
  scope: MemberScope,
  conversation: ScopeConversation,
  lead?: Pick<Doc<"leads">, "assignedTo"> | null,
): boolean {
  const verdict = conversationVerdictWithoutLead(scope, conversation);
  if (verdict !== "needs_lead") return verdict;
  if (scope.all) return true;
  return !!lead && lead.assignedTo !== undefined && lead.assignedTo === scope.memberId;
}

/** O membro restrito é responsável por este número? (Quem vê tudo: sempre `true`.) */
export function ownsChannel(scope: MemberScope, channelConfigId: Id<"channelConfigs"> | undefined | null): boolean {
  if (scope.all) return true;
  return !!channelConfigId && scope.ownedChannelIds.has(channelConfigId);
}

/** Normaliza a lista de responsáveis: sem repetidos, ordem preservada. */
export function normalizeOwnerIds<T extends string>(ids: readonly T[]): T[] {
  return [...new Set(ids)];
}

// ── Leads, contatos e tarefas ────────────────────────────────────────────────

export type ScopeLead = Pick<Doc<"leads">, "assignedTo" | "channelConfigId">;

/**
 * Lead pela regra direta: atribuído ao membro OU atendido por um número de que ele é responsável
 * (`leads.channelConfigId`). `false` aqui ainda pode virar `true` pela conversa (porta
 * `canSeeLeadDoc`: lead sem número cuja conversa está na carteira dele).
 */
export function canSeeLeadDirect(scope: MemberScope, lead: ScopeLead): boolean {
  if (scope.all) return true;
  if (lead.assignedTo !== undefined && lead.assignedTo === scope.memberId) return true;
  return !!lead.channelConfigId && scope.ownedChannelIds.has(lead.channelConfigId);
}

type ScopeTask = Pick<Doc<"tasks">, "assignedTo" | "assigneeIds" | "createdBy">;

/** Tarefa pela regra direta: responsável (principal ou secundário) ou criador. */
export function isOwnTask(scope: MemberScope, task: ScopeTask): boolean {
  if (scope.all) return true;
  if (task.assignedTo !== undefined && task.assignedTo === scope.memberId) return true;
  if (task.assigneeIds?.includes(scope.memberId)) return true;
  return task.createdBy !== undefined && task.createdBy === scope.memberId;
}
