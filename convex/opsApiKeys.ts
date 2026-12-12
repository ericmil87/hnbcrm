/**
 * Op de LEITURA para o pré-deploy da rodada de segurança da API: chaves de API com `permissions` PRÓPRIAS gravadas.
 * Desde a rodada, a permissão efetiva de uma chave é a interseção chave ∩ membro (`lib/apiKeyModel.ts`) e os níveis
 * "próprio × de todos" mudaram; são essas chaves que podem perder acesso e merecem um aviso ao dono.
 *
 * Sai só id da chave, nome, org, membro dono, ativa/inativa e `actsAs` — nunca o hash nem as permissões.
 *
 *   npx convex run opsApiKeys:internalListKeysWithStoredPermissions '{}'
 *   (repita com "cursor" enquanto isDone = false; `dryRun` é aceito e ignorado: a op nunca escreve)
 */
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";

const PAGE = 200;

export const internalListKeysWithStoredPermissions = internalQuery({
  args: {
    // Convenção das ops; esta só lê.
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    scanned: v.number(),
    keys: v.array(
      v.object({
        apiKeyId: v.id("apiKeys"),
        name: v.string(),
        organizationId: v.id("organizations"),
        teamMemberId: v.id("teamMembers"),
        isActive: v.boolean(),
        actsAs: v.union(v.literal("agent"), v.literal("person"), v.null()),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("apiKeys").paginate({ cursor: args.cursor ?? null, numItems: PAGE });
    const keys = page.page
      .filter((k) => k.permissions !== undefined)
      .map((k) => ({
        apiKeyId: k._id,
        name: k.name,
        organizationId: k.organizationId,
        teamMemberId: k.teamMemberId,
        isActive: k.isActive,
        actsAs: k.actsAs ?? null,
      }));
    return { scanned: page.page.length, keys, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
