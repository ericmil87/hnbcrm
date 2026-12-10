/**
 * Carteira por responsável — escopo do ATOR das funções `internal*` da REST/MCP.
 *
 * A REST autentica uma API key que pertence a um membro e chama `internal*` informando o id dele
 * (`teamMemberId`/`actorMemberId`). Aqui esse id vira o `MemberScope` pela porta única
 * (`loadMemberScope`): sem id (ingest, crons, formulário) = `SCOPE_ALL`, nada muda; com id, o
 * membro tem de existir e ser da org (senão a função recusa, fail-closed). Admin, gerente, IA e
 * módulo desligado saem sem leitura extra além do próprio membro.
 */
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { SCOPE_ALL, type MemberScope } from "./memberScope";
import { loadMemberScope } from "./memberScopeDb";

export async function restActorScope(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  actorMemberId: Id<"teamMembers"> | undefined,
): Promise<MemberScope> {
  if (actorMemberId === undefined) return SCOPE_ALL;
  const member = await ctx.db.get(actorMemberId);
  if (!member || member.organizationId !== organizationId) throw new Error("Team member not found");
  return await loadMemberScope(ctx, member);
}
