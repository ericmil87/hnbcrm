/**
 * Autorização das superfícies de GRUPO sem sessão (REST via API key, MCP): o
 * ator chega por `actorMemberId`. Com ele ausente, o caminho é o normal de
 * sessão (`requirePermission`).
 *
 * Mesma forma de `lib/campaignAuth.ts`, com uma diferença: grupos atravessam
 * DUAS categorias de RBAC — `inbox` (ler/escrever na sala é ler/escrever numa
 * conversa), `settings` (acompanhar um grupo e sincronizar a lista mexem na
 * configuração do número) e `campaigns` (publicações programadas). Por isso a
 * categoria é argumento, em vez de fixa como lá.
 *
 * As funções PÚBLICAS nunca aceitam `actorMemberId` (não está no validator
 * delas) — só os wrappers `internal*` de `groupsInternal.ts`. O gate de rota
 * (`ROUTE_PERMISSIONS`) já checou a permissão da chave; aqui re-checamos membro
 * ativo + RBAC do próprio membro + org (defesa em camadas, fail-closed).
 */
import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../_generated/server";
import { requirePermission } from "./auth";
import { assertAgentCan } from "./agentSecurity";
import type { PermissionCategory } from "./permissions";
import { ownsChannel, type MemberScope } from "./memberScope";
import { canSeeConversationDoc, loadMemberScope } from "./memberScopeDb";

/** `apiKeyActsAs`: `actsAs` da chave REST (frente K) para `assertHumanActor`; ausente = decide o tipo do membro. */
export type InternalActorArgs = { actorMemberId?: Id<"teamMembers">; via?: string; apiKeyActsAs?: "agent" | "person" };

/**
 * Exige `category:level` do ator e devolve o membro que assina a operação.
 *
 * Com `actorMemberId`, a checagem de org é o que segura o multi-tenant: a chave
 * da Org A não alcança o grupo da Org B mesmo com o id inteiro em mãos (a
 * mensagem é a de "não encontrado", para não confirmar a existência do id).
 */
export async function authorizeGroups(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  category: PermissionCategory,
  level: string,
  actorMemberId?: Id<"teamMembers">
): Promise<Doc<"teamMembers">> {
  if (actorMemberId === undefined) {
    return await requirePermission(ctx, organizationId, category, level);
  }
  const member = await assertAgentCan(ctx, actorMemberId, category, level);
  if (member.organizationId !== organizationId) throw new Error("Grupo não encontrado");
  return member;
}

/** Membro autorizado + o escopo dele na Carteira por responsável (carregado uma vez). */
export type GroupAuth = { member: Doc<"teamMembers">; scope: MemberScope };

/**
 * `authorizeGroups` + o escopo do ator (sessão ou `actorMemberId` da REST/MCP): a porta única das
 * superfícies de grupo que leem ou agem sobre UMA sala ou listam salas. Quem vê tudo (módulo
 * desligado, admin, gerente, IA) não paga leitura extra.
 */
export async function authorizeGroupsScoped(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  category: PermissionCategory,
  level: string,
  actorMemberId?: Id<"teamMembers">
): Promise<GroupAuth> {
  const member = await authorizeGroups(ctx, organizationId, category, level, actorMemberId);
  return { member, scope: await loadMemberScope(ctx, member) };
}

export const GROUP_NOT_FOUND = "Grupo não encontrado";

type ScopeGroup = Pick<Doc<"groupChats">, "channelConfigId" | "conversationId">;

/**
 * Regra de LISTA (sem leitura): o restrito vê as salas dos números de que é responsável.
 * Uma sala de outro número cuja conversa está atribuída a ele só aparece no detalhe
 * (`canSeeGroupDoc`) e pela lista de conversas.
 */
export function groupVisibleByChannel(scope: MemberScope, group: Pick<ScopeGroup, "channelConfigId">): boolean {
  return ownsChannel(scope, group.channelConfigId);
}

/**
 * Regra de DETALHE: responsável pelo número da sala OU a conversa da sala é visível pela regra
 * geral (porta `canSeeConversationDoc`). `conversation` = a conversa da sala já lida, se houver.
 */
export async function canSeeGroupDoc(
  ctx: QueryCtx | MutationCtx,
  scope: MemberScope,
  group: ScopeGroup,
  conversation?: Doc<"conversations"> | null
): Promise<boolean> {
  if (scope.all) return true;
  if (ownsChannel(scope, group.channelConfigId)) return true;
  const conv =
    conversation !== undefined ? conversation : group.conversationId ? await ctx.db.get(group.conversationId) : null;
  if (!conv) return false;
  return await canSeeConversationDoc(ctx, scope, conv);
}

/** Mutation/action: lança o mesmo "Grupo não encontrado" de uma sala de outra org. */
export async function assertGroupVisible(
  ctx: QueryCtx | MutationCtx,
  scope: MemberScope,
  group: ScopeGroup
): Promise<void> {
  if (!(await canSeeGroupDoc(ctx, scope, group))) throw new Error(GROUP_NOT_FOUND);
}

/**
 * Versão NÃO-lançante de `authorizeGroups`, para decidir se um campo sensível
 * entra no retorno de uma query que já autorizou num nível mais baixo. Usada
 * por `getGroup`, que é `inbox:view_own` mas só devolve a chave do NOSSO número
 * a quem administra o canal (review de segurança nº 9).
 */
export async function groupsActorHas(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  category: PermissionCategory,
  level: string,
  actorMemberId?: Id<"teamMembers">
): Promise<boolean> {
  try {
    await authorizeGroups(ctx, organizationId, category, level, actorMemberId);
    return true;
  } catch {
    return false;
  }
}

/** Marca a auditoria com a origem da chamada ("api" | "mcp"). */
export const viaMeta = (via?: string): Record<string, unknown> => (via ? { via } : {});

export const GROUP_POST_NOT_FOUND = "Publicação não encontrada";

/** Publicação programada: o restrito só vê/age nas do número de que é responsável. */
export function groupPostVisible(scope: MemberScope, post: Pick<Doc<"groupPosts">, "channelConfigId">): boolean {
  return ownsChannel(scope, post.channelConfigId);
}

/**
 * Autoriza uma ação sobre UMA publicação (RBAC + carteira). Publicação de outro número lança o
 * mesmo erro da inexistente.
 */
export async function authorizeGroupPost(
  ctx: QueryCtx | MutationCtx,
  post: Pick<Doc<"groupPosts">, "organizationId" | "channelConfigId">,
  category: PermissionCategory,
  level: string,
  actorMemberId?: Id<"teamMembers">
): Promise<GroupAuth["member"]> {
  const { member, scope } = await authorizeGroupsScoped(ctx, post.organizationId, category, level, actorMemberId);
  if (!groupPostVisible(scope, post)) throw new Error(GROUP_POST_NOT_FOUND);
  return member;
}
