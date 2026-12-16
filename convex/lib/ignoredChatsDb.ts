/**
 * Contatos fora do CRM — leituras ao banco (a regra pura está em `ignoredChats.ts`). Só índice, nunca `.filter()`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ignoredPhoneCandidates } from "./ignoredChats";

type ReadCtx = { db: QueryCtx["db"] };

/** A linha do par (número, telefone) tentando cada grafia do telefone; `null` se não há. */
export async function findIgnoredChat(
  ctx: ReadCtx,
  args: { channelConfigId: Id<"channelConfigs">; phone: string },
): Promise<Doc<"ignoredChats"> | null> {
  for (const phone of ignoredPhoneCandidates(args.phone)) {
    const row = await ctx.db
      .query("ignoredChats")
      .withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", args.channelConfigId).eq("phone", phone))
      .first();
    if (row) return row;
  }
  return null;
}

/**
 * Portão barato do ingest: `false` SEM NENHUMA leitura quando o número não tem contato fora do CRM
 * (`ignoredCount` ausente/0). Conta sem o recurso não paga I/O por mensagem.
 */
export async function isChatIgnored(
  ctx: ReadCtx,
  args: { channel: { _id: Id<"channelConfigs">; ignoredCount?: number }; phone: string },
): Promise<boolean> {
  if (!args.channel.ignoredCount) return false;
  return (await findIgnoredChat(ctx, { channelConfigId: args.channel._id, phone: args.phone })) !== null;
}
