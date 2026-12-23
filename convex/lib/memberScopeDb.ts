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
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { batchGet } from "./batchGet";
import { catalogFileVerdict, detachCatalogFile, type FileDestination } from "./catalogFileAccess";
import { modulesOf } from "./orgModules";
import {
  SCOPE_ALL,
  buildMemberScope,
  canSeeConversation,
  conversationVerdictWithoutLead,
  seesWholeOrg,
  canSeeLeadDirect,
  isOwnTask,
  type MemberScope,
  type ScopeConversation,
  type ScopeLead,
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
  return (await listScopedConversationsPage(ctx, scope, opts)).rows;
}

/**
 * `listScopedConversations` com página (fila da REST, frente N): `beforeLastMessageAt` aplica o cursor DENTRO das
 * fontes por número e por responsável (só nas não arquivadas, onde `lastMessageAt` é o próximo campo do índice) e
 * `saturated` diz se alguma fonte voltou cheia (pode haver mais além do recorte).
 */
export async function listScopedConversationsPage(
  ctx: ReadCtx,
  scope: Extract<MemberScope, { all: false }>,
  opts: {
    organizationId: Id<"organizations">;
    archived: boolean;
    readLimit: number;
    channelConfigId?: Id<"channelConfigs">;
    beforeLastMessageAt?: number;
  },
): Promise<{ rows: Doc<"conversations">[]; saturated: boolean }> {
  const { organizationId, archived, readLimit } = opts;
  const before = archived ? undefined : opts.beforeLastMessageAt;
  const ownedIds = [...scope.ownedChannelIds] as Id<"channelConfigs">[];
  const channelIds = opts.channelConfigId
    ? ownedIds.filter((id) => id === opts.channelConfigId)
    : ownedIds;
  const ownsRequested = !!opts.channelConfigId && channelIds.length > 0;
  let leadSaturated = false;

  const byChannel = Promise.all(
    channelIds.map((channelConfigId) =>
      ctx.db
        .query("conversations")
        .withIndex("by_organization_and_channel_config_and_archived_and_last_message", (q) => {
          const base = q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId);
          if (archived) return base.gt("archivedAt", undefined);
          const live = base.eq("archivedAt", undefined);
          return before !== undefined ? live.lte("lastMessageAt", before) : live;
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
          if (archived) return base.gt("archivedAt", undefined);
          const live = base.eq("archivedAt", undefined);
          return before !== undefined ? live.lte("lastMessageAt", before) : live;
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
        leadSaturated =
          leads.length >= SCOPED_LIST_LEAD_CAP || perLead.some((rows) => rows.length >= SCOPED_LIST_CONVERSATIONS_PER_LEAD);
        return perLead.flat().filter((c) => c.organizationId === organizationId && (archived ? !!c.archivedAt : !c.archivedAt));
      })();

  const [channelRows, assignedRows, leadRows] = await Promise.all([byChannel, byAssigned, byLead]);
  const saturated =
    leadSaturated || assignedRows.length >= readLimit || channelRows.some((rows) => rows.length >= readLimit);
  const seen = new Set<string>();
  const out: Doc<"conversations">[] = [];
  for (const c of [...channelRows.flat(), ...assignedRows, ...leadRows]) {
    if (seen.has(c._id)) continue;
    if (opts.channelConfigId && c.channelConfigId !== opts.channelConfigId) continue;
    seen.add(c._id);
    out.push(c);
  }
  return { rows: out, saturated };
}

/**
 * Arquivos que o membro pode pôr numa mensagem, campanha, publicação ou foto. Foto ou anexo de item do catálogo: só quem vê
 * o item (`catalogFileAccess.ts`), qualquer que seja o papel. Os demais: o RESTRITO só usa o que ele mesmo subiu ou o anexo
 * de uma mensagem de conversa da carteira dele (senão mandar o `fileId` do anexo de um colega religaria o arquivo à mensagem
 * nova, `files.messageId`, e abriria a URL). Passe o documento quando já o leu: aí quem vê tudo não custa leitura nenhuma.
 */
export async function assertAttachmentsInScope(
  ctx: ReadCtx,
  member: ScopeMember,
  attachments: (Id<"files"> | Doc<"files">)[] | undefined,
): Promise<void> {
  if (!attachments || attachments.length === 0) return;
  const rest: (Doc<"files"> | null)[] = [];
  for (const entry of attachments) {
    const file = typeof entry === "string" ? await ctx.db.get(entry) : entry;
    const ofCatalog = file && (await catalogFileVerdict(ctx, member, file));
    if (ofCatalog === false) throw new ConvexError("Anexo inválido para esta organização");
    if (!ofCatalog) rest.push(file);
  }
  if (rest.length === 0) return;
  const scope = await loadMemberScope(ctx, member);
  if (scope.all) return;
  for (const file of rest) {
    let ok = !!file && file.uploadedBy !== undefined && file.uploadedBy === scope.memberId;
    if (!ok && file?.messageId) {
      const message = await ctx.db.get(file.messageId);
      ok = !!message && (await canSeeConversationId(ctx, scope, message.conversationId));
    }
    if (!ok) throw new ConvexError("Anexo inválido para esta organização");
  }
}

/**
 * `assertAttachmentsInScope` de quem vai GRAVAR a referência: devolve, por id pedido, o id a gravar. É o próprio, menos no
 * arquivo de item do catálogo, que vira uma cópia comum (`detachCatalogFile`): apagar o destino não mexe no item.
 */
export async function takeAttachments(
  ctx: MutationCtx,
  member: ScopeMember,
  files: Doc<"files">[],
  destination: FileDestination,
): Promise<(fileId: Id<"files">) => Id<"files">> {
  await assertAttachmentsInScope(ctx, member, files);
  const ids = new Map<Id<"files">, Id<"files">>();
  for (const file of files) if (!ids.has(file._id)) ids.set(file._id, await detachCatalogFile(ctx, member, file, destination));
  return (fileId) => ids.get(fileId) ?? fileId;
}

// ── Leads, contatos e tarefas (PR 2) ─────────────────────────────────────────

export const LEAD_NOT_FOUND = "Lead não encontrado";
export const CONTACT_NOT_FOUND = "Contato não encontrado";
export const TASK_NOT_FOUND = "Task not found";

const LEAD_CONVERSATIONS_CAP = 10;
const CONTACT_LEADS_CAP = 50;
/** Leads lidos por número para montar a lista de CONTATOS do membro restrito. */
export const SCOPED_CONTACTS_LEAD_CAP = 500;

type LeadForScope = ScopeLead & Pick<Doc<"leads">, "_id">;

/**
 * Lead na carteira? Regra direta (atribuído a ele / número dele) e, só quando ela nega, a conversa:
 * lead sem número cuja conversa está num número dele ou atribuída a ele (Central).
 */
export async function canSeeLeadDoc(ctx: ReadCtx, scope: MemberScope, lead: LeadForScope): Promise<boolean> {
  if (scope.all || canSeeLeadDirect(scope, lead)) return true;
  const conversations = await ctx.db
    .query("conversations")
    .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
    .take(LEAD_CONVERSATIONS_CAP);
  // O lead não é dele (regra direta negou): só número/atribuição da CONVERSA contam aqui.
  return conversations.some((c) => conversationVerdictWithoutLead(scope, { ...c, leadId: undefined }) === true);
}

export async function canAccessLead(ctx: ReadCtx, member: ScopeMember, lead: LeadForScope): Promise<boolean> {
  return await canSeeLeadDoc(ctx, await loadMemberScope(ctx, member), lead);
}

export async function assertLeadAccess(ctx: ReadCtx, member: ScopeMember, lead: LeadForScope): Promise<void> {
  if (!(await canAccessLead(ctx, member, lead))) throw new ConvexError(LEAD_NOT_FOUND);
}

export async function assertLeadVisible(ctx: ReadCtx, scope: MemberScope, lead: LeadForScope): Promise<void> {
  if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new ConvexError(LEAD_NOT_FOUND);
}

/** Id de lead: inexistente = `false` para o restrito. */
export async function canSeeLeadId(ctx: ReadCtx, scope: MemberScope, leadId: Id<"leads">): Promise<boolean> {
  if (scope.all) return true;
  const lead = await ctx.db.get(leadId);
  return !!lead && (await canSeeLeadDoc(ctx, scope, lead));
}

/** Filtra leads de um conjunto COMPLETO (ex.: os de um contato). Lista do restrito: `listScopedLeads`. */
export async function filterVisibleLeads<L extends LeadForScope>(ctx: ReadCtx, scope: MemberScope, leads: L[]): Promise<L[]> {
  if (scope.all) return leads;
  const verdicts = await Promise.all(leads.map((l) => canSeeLeadDoc(ctx, scope, l)));
  return leads.filter((_, i) => verdicts[i]);
}

/**
 * Leads do membro RESTRITO, por índice: um range por número de que é responsável
 * (`by_organization_and_channel_config_and_board_and_archived`) + os atribuídos a ele
 * (`by_organization_and_assigned`). `archived`: false = só ativos, true = só arquivados,
 * "any" = os dois. O corte de arquivados sai do índice (com ou sem `boardId`) na fonte por número;
 * na fonte "atribuídos" é conferido em memória. Devolve sem ordenar; até `limit` por fonte.
 * Fica de fora da LISTA o lead sem número e sem dono que só entra pela conversa (por id ele abre).
 */
export async function listScopedLeads(
  ctx: ReadCtx,
  scope: Extract<MemberScope, { all: false }>,
  opts: {
    organizationId: Id<"organizations">;
    boardId?: Id<"boards">;
    archived: boolean | "any";
    limit: number;
    /** Opcional: `capped` vira true se alguma fonte devolveu `limit` linhas (pode haver mais). Só leitura de aviso. */
    report?: { capped: boolean };
  },
): Promise<Doc<"leads">[]> {
  const { organizationId, boardId, archived, limit } = opts;
  const matches = (l: Doc<"leads">) =>
    l.organizationId === organizationId &&
    (!boardId || l.boardId === boardId) &&
    (archived === "any" || (archived ? !!l.archivedAt : !l.archivedAt));
  const byChannel = Promise.all(
    ([...scope.ownedChannelIds] as Id<"channelConfigs">[]).map((channelConfigId) =>
      boardId
        ? ctx.db
            .query("leads")
            .withIndex("by_organization_and_channel_config_and_board_and_archived", (q) => {
              const onBoard = q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId).eq("boardId", boardId);
              if (archived === "any") return onBoard;
              return archived ? onBoard.gt("archivedAt", undefined) : onBoard.eq("archivedAt", undefined);
            })
            .order("desc")
            .take(limit)
        : // Sem funil: o corte de arquivados sai do índice (arquivado não ocupa vaga) e, entre os
          // ativos, a ordem é a de criação (mais recentes primeiro).
          ctx.db
            .query("leads")
            .withIndex("by_organization_and_channel_config_and_archived", (q) => {
              const base = q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId);
              if (archived === "any") return base;
              return archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
            })
            .order("desc")
            .take(limit),
    ),
  );
  const byAssigned = ctx.db
    .query("leads")
    .withIndex("by_organization_and_assigned", (q) =>
      q.eq("organizationId", organizationId).eq("assignedTo", scope.memberId),
    )
    .order("desc")
    .take(limit);
  const [channelRows, assignedRows] = await Promise.all([byChannel, byAssigned]);
  if (opts.report && (assignedRows.length >= limit || channelRows.some((rows) => rows.length >= limit))) opts.report.capped = true;
  const seen = new Set<string>();
  const out: Doc<"leads">[] = [];
  for (const l of [...channelRows.flat(), ...assignedRows]) {
    if (seen.has(l._id) || !matches(l)) continue;
    seen.add(l._id);
    out.push(l);
  }
  return out;
}

/**
 * Filtro do funil por número: o leitor pode olhar este número? Quem vê tudo: só se o número existe
 * NA MESMA org; o restrito: só os números de que é responsável (os da org dele, por construção).
 * Número de outra org, inexistente ou alheio = `false` (o chamador devolve "sem leads", sem erro).
 */
export async function canFilterByChannel(
  ctx: ReadCtx,
  scope: MemberScope,
  organizationId: Id<"organizations">,
  channelConfigId: Id<"channelConfigs">,
): Promise<boolean> {
  if (!scope.all) return scope.ownedChannelIds.has(channelConfigId);
  const channel = await ctx.db.get(channelConfigId);
  return !!channel && channel.organizationId === organizationId;
}

/**
 * Leads de UM número (já autorizado por `canFilterByChannel`), por índice, mais recentes primeiro.
 * Com `boardId` o range é o do funil; arquivados saem do índice (não ocupam vaga). Sempre `take(limit)`.
 */
export async function listLeadsOfChannel(
  ctx: ReadCtx,
  opts: {
    organizationId: Id<"organizations">;
    channelConfigId: Id<"channelConfigs">;
    boardId?: Id<"boards">;
    archived: boolean;
    limit: number;
  },
): Promise<Doc<"leads">[]> {
  const { organizationId, channelConfigId, boardId, archived, limit } = opts;
  if (boardId) {
    return await ctx.db
      .query("leads")
      .withIndex("by_organization_and_channel_config_and_board_and_archived", (q) => {
        const onBoard = q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId).eq("boardId", boardId);
        return archived ? onBoard.gt("archivedAt", undefined) : onBoard.eq("archivedAt", undefined);
      })
      .order("desc")
      .take(limit);
  }
  return await ctx.db
    .query("leads")
    .withIndex("by_organization_and_channel_config_and_archived", (q) => {
      const base = q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId);
      return archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
    })
    .order("desc")
    .take(limit);
}

type ContactForScope = Pick<Doc<"contacts">, "_id" | "organizationId" | "createdByMemberId">;

/** Contato na carteira? Criado por ele, ou com ao menos um lead na carteira. */
export async function canSeeContactDoc(ctx: ReadCtx, scope: MemberScope, contact: ContactForScope): Promise<boolean> {
  if (scope.all) return true;
  if (contact.createdByMemberId !== undefined && contact.createdByMemberId === scope.memberId) return true;
  const leads = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .order("desc")
    .take(CONTACT_LEADS_CAP);
  const inOrg = leads.filter((l) => l.organizationId === contact.organizationId);
  if (inOrg.some((l) => canSeeLeadDirect(scope, l))) return true;
  for (const l of inOrg) {
    if (await canSeeLeadDoc(ctx, scope, l)) return true;
  }
  return false;
}

export async function canAccessContact(ctx: ReadCtx, member: ScopeMember, contact: ContactForScope): Promise<boolean> {
  return await canSeeContactDoc(ctx, await loadMemberScope(ctx, member), contact);
}

export async function assertContactAccess(ctx: ReadCtx, member: ScopeMember, contact: ContactForScope): Promise<void> {
  if (!(await canAccessContact(ctx, member, contact))) throw new ConvexError(CONTACT_NOT_FOUND);
}

export async function canSeeContactId(ctx: ReadCtx, scope: MemberScope, contactId: Id<"contacts">): Promise<boolean> {
  if (scope.all) return true;
  const contact = await ctx.db.get(contactId);
  return !!contact && (await canSeeContactDoc(ctx, scope, contact));
}

/**
 * Ids dos contatos do membro RESTRITO, derivados dos leads dele (por índice): até
 * `SCOPED_CONTACTS_LEAD_CAP` leads por número + os atribuídos a ele. Contato criado por ele sem
 * lead não entra aqui (abre por id e pela busca).
 */
export async function listScopedContactIds(
  ctx: ReadCtx,
  scope: Extract<MemberScope, { all: false }>,
  organizationId: Id<"organizations">,
): Promise<Id<"contacts">[]> {
  const leads = await listScopedLeads(ctx, scope, { organizationId, archived: "any", limit: SCOPED_CONTACTS_LEAD_CAP });
  const ids = new Set<Id<"contacts">>();
  for (const l of leads) if (l.contactId) ids.add(l.contactId);
  return [...ids];
}

type TaskForScope = Pick<Doc<"tasks">, "assignedTo" | "assigneeIds" | "createdBy" | "leadId" | "contactId">;

/** Tarefa na carteira? Dele (responsável/criador), ou de um lead/contato da carteira. */
export async function canSeeTaskDoc(ctx: ReadCtx, scope: MemberScope, task: TaskForScope): Promise<boolean> {
  if (scope.all || isOwnTask(scope, task)) return true;
  if (task.leadId) return await canSeeLeadId(ctx, scope, task.leadId);
  if (task.contactId) return await canSeeContactId(ctx, scope, task.contactId);
  return false;
}

export async function canAccessTask(ctx: ReadCtx, member: ScopeMember, task: TaskForScope): Promise<boolean> {
  return await canSeeTaskDoc(ctx, await loadMemberScope(ctx, member), task);
}

export async function assertTaskAccess(ctx: ReadCtx, member: ScopeMember, task: TaskForScope): Promise<void> {
  // Mesmo erro (e mesmo tipo) da tarefa inexistente nas funções de tarefa: não confirma que o id existe.
  if (!(await canAccessTask(ctx, member, task))) throw new Error(TASK_NOT_FOUND);
}

export const CONTACT_SHARED_ERROR =
  "Este contato também é atendido por outro responsável. Peça a um administrador para mudar o tipo do contato.";

/**
 * Ações que mexem em TODOS os leads do contato (tipo do contato: arquiva/restaura leads, cancela
 * repasses e follow-ups). O membro restrito só as faz quando todos os leads do contato são da
 * carteira dele; senão a marcação dele arquivaria o lead de um colega. Quem vê tudo: sem leitura.
 */
export async function contactWhollyInScope(
  ctx: ReadCtx,
  scope: MemberScope,
  contact: Pick<Doc<"contacts">, "_id" | "organizationId">,
): Promise<boolean> {
  if (scope.all) return true;
  const leads = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .take(51);
  if (leads.length > 50) return false;
  const own = leads.filter((l) => l.organizationId === contact.organizationId);
  return (await filterVisibleLeads(ctx, scope, own)).length === own.length;
}
