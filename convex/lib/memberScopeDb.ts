/**
 * Carteira por responsável — PORTA de leitura (a regra pura está em `memberScope.ts`).
 *
 * Toda função registrada que lê `conversations`, `messages` ou `conversationRuntime` em nome de
 * um membro passa por uma destas funções (guard de build: `memberScopePort.test.ts`):
 *
 *  - `loadMemberScope(ctx, member)`: o escopo do leitor, uma vez por função. Admin, gerente e IA
 *    saem sem NENHUMA leitura; os demais leem o doc da org (e os números só se o módulo estiver ligado).
 *  - `canAccessConversation` / `filterVisibleConversations`: queries (devolvem `null`/lista menor).
 *  - `assertConversationAccess` / `assertMessageAccess`: mutations e actions (lançam o mesmo
 *    "não encontrada" de uma conversa de outra org; nunca "sem permissão", que confirmaria a existência).
 *  - `listScopedConversations`: a lista do membro restrito, sempre por índice (nunca filtro depois de `take`).
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { batchGet } from "./batchGet";
import { modulesOf } from "./orgModules";
import {
  SCOPE_ALL,
  buildMemberScope,
  canSeeConversation,
  conversationVerdictWithoutLead,
  seesWholeOrg,
  type MemberScope,
  type ScopeConversation,
} from "./memberScope";

type ReadCtx = { db: QueryCtx["db"] };
type ScopeMember = Pick<Doc<"teamMembers">, "_id" | "organizationId" | "role" | "type">;

const CHANNEL_SCAN_CAP = 200;
/** Leads atribuídos ao membro que entram na LISTA (por id e no painel do lead a regra é exata). */
export const SCOPED_LIST_LEAD_CAP = 50;
const SCOPED_LIST_CONVERSATIONS_PER_LEAD = 10;

export const CONVERSATION_NOT_FOUND = "Conversa não encontrada";
export const MESSAGE_NOT_FOUND = "Mensagem não encontrada";

/**
 * Escopo do leitor. `org` = doc da organização quando quem chama já o leu (evita a releitura).
 */
export async function loadMemberScope(
  ctx: ReadCtx,
  member: ScopeMember,
  org?: Pick<Doc<"organizations">, "settings"> | null,
): Promise<MemberScope> {
  if (seesWholeOrg(member)) return SCOPE_ALL;
  const orgDoc = org !== undefined ? org : await ctx.db.get(member.organizationId);
  if (!modulesOf(orgDoc).memberScope) return SCOPE_ALL;
  const channels = await ctx.db
    .query("channelConfigs")
    .withIndex("by_organization", (q) => q.eq("organizationId", member.organizationId))
    .take(CHANNEL_SCAN_CAP);
  return buildMemberScope(member, true, channels);
}

/** Decide uma conversa já lida; lê o lead só quando ele é o que decide. */
export async function canSeeConversationDoc(
  ctx: ReadCtx,
  scope: MemberScope,
  conversation: ScopeConversation,
  lead?: Pick<Doc<"leads">, "assignedTo"> | null,
): Promise<boolean> {
  const verdict = conversationVerdictWithoutLead(scope, conversation);
  if (verdict !== "needs_lead") return verdict;
  const leadDoc = lead !== undefined ? lead : conversation.leadId ? await ctx.db.get(conversation.leadId) : null;
  return canSeeConversation(scope, conversation, leadDoc);
}

/** Query de detalhe: o membro vê esta conversa? (Carrega o escopo.) */
export async function canAccessConversation(
  ctx: ReadCtx,
  member: ScopeMember,
  conversation: ScopeConversation,
  lead?: Pick<Doc<"leads">, "assignedTo"> | null,
): Promise<boolean> {
  const scope = await loadMemberScope(ctx, member);
  return await canSeeConversationDoc(ctx, scope, conversation, lead);
}

/** Mutation/action: lança "Conversa não encontrada" quando o membro não vê a conversa. */
export async function assertConversationAccess(
  ctx: ReadCtx,
  member: ScopeMember,
  conversation: ScopeConversation,
  lead?: Pick<Doc<"leads">, "assignedTo"> | null,
): Promise<void> {
  if (!(await canAccessConversation(ctx, member, conversation, lead))) {
    throw new ConvexError(CONVERSATION_NOT_FOUND);
  }
}

/**
 * Mutation que chega à conversa por OUTRO doc (agendada, follow-up): carrega o escopo primeiro e só
 * lê a conversa para o membro restrito. Quem vê tudo não ganha a conversa (doc quente) no conjunto
 * de leitura da mutation. Conversa apagada = não vê (restrito).
 */
export async function assertConversationIdAccess(
  ctx: ReadCtx,
  member: ScopeMember,
  conversationId: Id<"conversations">,
): Promise<void> {
  const scope = await loadMemberScope(ctx, member);
  if (!(await canSeeConversationId(ctx, scope, conversationId))) throw new ConvexError(CONVERSATION_NOT_FOUND);
}

/** Mesma coisa com o escopo já carregado (laços sobre várias conversas). */
export async function assertConversationVisible(
  ctx: ReadCtx,
  scope: MemberScope,
  conversation: ScopeConversation,
): Promise<void> {
  if (!(await canSeeConversationDoc(ctx, scope, conversation))) {
    throw new ConvexError(CONVERSATION_NOT_FOUND);
  }
}

/** O membro vê a conversa desta mensagem? Mensagem sem conversa legível = não vê (restrito). */
export async function canAccessMessage(
  ctx: ReadCtx,
  member: ScopeMember,
  message: Pick<Doc<"messages">, "conversationId">,
): Promise<boolean> {
  const scope = await loadMemberScope(ctx, member);
  if (scope.all) return true;
  const conversation = await ctx.db.get(message.conversationId);
  if (!conversation) return false;
  return await canSeeConversationDoc(ctx, scope, conversation);
}

export async function assertMessageAccess(
  ctx: ReadCtx,
  member: ScopeMember,
  message: Pick<Doc<"messages">, "conversationId">,
): Promise<void> {
  if (!(await canAccessMessage(ctx, member, message))) throw new ConvexError(MESSAGE_NOT_FOUND);
}

/** O membro vê a conversa deste id? Id inexistente = `false` para o restrito, `true` para quem vê tudo. */
export async function canSeeConversationId(
  ctx: ReadCtx,
  scope: MemberScope,
  conversationId: Id<"conversations">,
): Promise<boolean> {
  if (scope.all) return true;
  const conversation = await ctx.db.get(conversationId);
  if (!conversation) return false;
  return await canSeeConversationDoc(ctx, scope, conversation);
}

/**
 * Filtra conversas JÁ lidas de um conjunto COMPLETO (ex.: todas as de um lead). Não use sobre o
 * resultado de um `take(n)` de lista: a lista do restrito sai de `listScopedConversations`.
 * `leadMap` = leads já lidos (id → doc), quando houver.
 */
export async function filterVisibleConversations<C extends ScopeConversation>(
  ctx: ReadCtx,
  scope: MemberScope,
  conversations: C[],
  leadMap?: Map<string, Pick<Doc<"leads">, "assignedTo"> | null | undefined>,
): Promise<C[]> {
  if (scope.all) return conversations;
  const verdicts = conversations.map((c) => conversationVerdictWithoutLead(scope, c));
  const missing = conversations
    .filter((c, i) => verdicts[i] === "needs_lead" && !(leadMap && c.leadId && leadMap.has(c.leadId)))
    .map((c) => c.leadId);
  const fetched = missing.length > 0 ? await batchGet(ctx.db, missing) : new Map<string, any>();
  return conversations.filter((c, i) => {
    const verdict = verdicts[i];
    if (verdict !== "needs_lead") return verdict;
    const lead = (c.leadId && (leadMap?.get(c.leadId) ?? fetched.get(c.leadId))) || null;
    return canSeeConversation(scope, c, lead);
  });
}

/**
 * Lista do membro RESTRITO, por índice e por última mensagem (desc): um range por número de que é
 * responsável + o range das conversas atribuídas a ele + as conversas dos leads atribuídos a ele
 * (os `SCOPED_LIST_LEAD_CAP` leads de atividade mais recente, até 10 conversas por lead). Os ranges
 * por número e por atribuição devolvem as `readLimit` mais recentes (a união das top-N de cada um
 * contém a top-N da união); a fonte por lead é limitada pelo teto: conversa de um lead atribuído
 * além dele abre por link e pela busca, mas não entra na lista. Devolve SEM ordenar nem cortar.
 *
 * `channelConfigId`: restringe a um número. Do membro: só o range dele. De outro: só as fontes de
 * atribuição, filtradas por aquele número.
 */
export async function listScopedConversations(
  ctx: ReadCtx,
  scope: Extract<MemberScope, { all: false }>,
  opts: {
    organizationId: Id<"organizations">;
    archived: boolean;
    readLimit: number;
    channelConfigId?: Id<"channelConfigs">;
  },
): Promise<Doc<"conversations">[]> {
  const { organizationId, archived, readLimit } = opts;
  const ownedIds = [...scope.ownedChannelIds] as Id<"channelConfigs">[];
  const channelIds = opts.channelConfigId
    ? ownedIds.filter((id) => id === opts.channelConfigId)
    : ownedIds;
  const ownsRequested = !!opts.channelConfigId && channelIds.length > 0;

  const byChannel = Promise.all(
    channelIds.map((channelConfigId) =>
      ctx.db
        .query("conversations")
        .withIndex("by_organization_and_channel_config_and_archived_and_last_message", (q) => {
          const base = q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId);
          return archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
        })
        .order("desc")
        .take(readLimit),
    ),
  );
  // Número pedido é do membro: o range dele já contém tudo o que as outras fontes dariam ali.
  const byAssigned = ownsRequested
    ? Promise.resolve([] as Doc<"conversations">[])
    : ctx.db
        .query("conversations")
        .withIndex("by_organization_and_assigned_and_archived_and_last_message", (q) => {
          const base = q.eq("organizationId", organizationId).eq("assignedTo", scope.memberId);
          return archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
        })
        .order("desc")
        .take(readLimit);
  const byLead = ownsRequested
    ? Promise.resolve([] as Doc<"conversations">[])
    : (async () => {
        const leads = await ctx.db
          .query("leads")
          // Por atividade (não por criação): o cliente de um lead antigo que escreve agora sobe.
          .withIndex("by_organization_and_assigned_and_last_activity", (q) =>
            q.eq("organizationId", organizationId).eq("assignedTo", scope.memberId),
          )
          .order("desc")
          .take(SCOPED_LIST_LEAD_CAP);
        const perLead = await Promise.all(
          leads.map((l) =>
            ctx.db
              .query("conversations")
              .withIndex("by_lead", (q) => q.eq("leadId", l._id))
              .order("desc")
              .take(SCOPED_LIST_CONVERSATIONS_PER_LEAD),
          ),
        );
        return perLead.flat().filter((c) => c.organizationId === organizationId && (archived ? !!c.archivedAt : !c.archivedAt));
      })();

  const [channelRows, assignedRows, leadRows] = await Promise.all([byChannel, byAssigned, byLead]);
  const seen = new Set<string>();
  const out: Doc<"conversations">[] = [];
  for (const c of [...channelRows.flat(), ...assignedRows, ...leadRows]) {
    if (seen.has(c._id)) continue;
    if (opts.channelConfigId && c.channelConfigId !== opts.channelConfigId) continue;
    seen.add(c._id);
    out.push(c);
  }
  return out;
}

/**
 * Anexos que um membro RESTRITO pode pôr numa mensagem: arquivo que ele mesmo subiu, ou anexo de
 * uma mensagem de conversa da carteira dele. Sem isto, mandar o `fileId` do anexo de um colega
 * religaria o arquivo à mensagem nova (`files.messageId`) e abriria a URL. Quem vê tudo: sem leitura.
 */
export async function assertAttachmentsInScope(
  ctx: ReadCtx,
  member: ScopeMember,
  attachments: Id<"files">[] | undefined,
): Promise<void> {
  if (!attachments || attachments.length === 0) return;
  const scope = await loadMemberScope(ctx, member);
  if (scope.all) return;
  for (const fileId of attachments) {
    const file = await ctx.db.get(fileId);
    let ok = !!file && file.uploadedBy !== undefined && file.uploadedBy === scope.memberId;
    if (!ok && file?.messageId) {
      const message = await ctx.db.get(file.messageId);
      ok = !!message && (await canSeeConversationId(ctx, scope, message.conversationId));
    }
    if (!ok) throw new ConvexError("Anexo inválido para esta organização");
  }
}
