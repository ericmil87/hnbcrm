import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { requireAuth } from "./auth";
import { loadMemberScope } from "./memberScopeDb";

/**
 * Porta única de leitura das respostas de um formulário, completas (`formSubmissions`) e parciais
 * (`formPartials`). Exige login na org do argumento E que o formulário seja dessa org: os índices
 * são por `formId`, então checar só a org do argumento deixava ler o formulário de outra empresa.
 *
 * Carteira por responsável: as respostas trazem os dados completos do cliente (e o IP) de leads de
 * todas as carteiras; o membro restrito também não lê. `true` = pode ler; em `false`, quem chama
 * devolve lista vazia ou contagens zeradas no mesmo formato.
 */
export async function canReadSubmissions(
  ctx: QueryCtx,
  args: { formId: Id<"forms">; organizationId: Id<"organizations"> },
): Promise<boolean> {
  const me = await requireAuth(ctx, args.organizationId);
  const form = await ctx.db.get(args.formId);
  if (!form || form.organizationId !== args.organizationId) return false;
  return (await loadMemberScope(ctx, me)).all;
}
