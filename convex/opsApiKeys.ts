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
import { isMembershipRevoked } from "./lib/auth";
import { writeLevelReasons } from "./lib/recordAccess";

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

/**
 * Op de LEITURA do pré-deploy: chaves ATIVAS cujas escritas passam a ser recusadas pelos níveis da rodada
 * (`lib/apiKeyModel.WRITE_FLOOR`, `lib/recordAccess`). Motivos por chave:
 * - `no_write:<categoria>`: nível efetivo (chave ∩ membro) abaixo do piso de escrita em `leads` (edit_own),
 *   `inbox` (reply) ou `tasks` (edit_own): a escrita nessa área vira 403;
 * - `own_only:<categoria>`: `edit_own` sem `edit_all` em `leads`/`tasks` num papel fora de
 *   `LEGACY_EDIT_OWN_ROLES` (ex.: gerente limitado): só altera os próprios registros;
 * - `stored_narrowed`: a chave tem `permissions` próprias acima do membro em alguma categoria (perde o excedente).
 * Chave cujo membro sumiu ou foi removido sai com `member_removed` (já não autentica hoje; só para contexto).
 *
 * Sai só ids, nome da chave, papel do membro e motivos: nunca hash, nome/e-mail do membro nem permissões.
 *
 *   npx convex run --prod opsApiKeys:internalListKeysAffectedByWriteLevels '{}'
 *   (repita com "cursor" enquanto isDone = false; `dryRun` é aceito e ignorado: a op nunca escreve)
 */
export const internalListKeysAffectedByWriteLevels = internalQuery({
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
        role: v.union(v.string(), v.null()),
        lastUsed: v.union(v.number(), v.null()),
        reasons: v.array(v.string()),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("apiKeys").paginate({ cursor: args.cursor ?? null, numItems: PAGE });
    const keys = [];
    for (const k of page.page) {
      if (!k.isActive) continue;
      const member = await ctx.db.get(k.teamMemberId);
      const reasons = writeLevelReasons(member && !isMembershipRevoked(member) ? member : null, k.permissions);
      if (reasons.length === 0) continue;
      keys.push({
        apiKeyId: k._id,
        name: k.name,
        organizationId: k.organizationId,
        teamMemberId: k.teamMemberId,
        role: member?.role ?? null,
        lastUsed: k.lastUsed ?? null,
        reasons,
      });
    }
    return { scanned: page.page.length, keys, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
