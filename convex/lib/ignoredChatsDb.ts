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

/** A linha da identidade (Instagram/Messenger) naquele número da Meta; `null` se não há. */
export async function findIgnoredIdentity(
  ctx: ReadCtx,
  args: { channelConfigId: Id<"channelConfigs">; identity: string },
): Promise<Doc<"ignoredChats"> | null> {
  if (!args.identity) return null;
  return await ctx.db
    .query("ignoredChats")
    .withIndex("by_channel_config_and_identity", (q) => q.eq("channelConfigId", args.channelConfigId).eq("identity", args.identity))
    .first();
}

/** Como `isChatIgnored`, para identidade: `false` SEM NENHUMA leitura com `ignoredCount` ausente/0. */
export async function isIdentityIgnored(
  ctx: ReadCtx,
  args: { channel: { _id: Id<"channelConfigs">; ignoredCount?: number }; identity: string },
): Promise<boolean> {
  if (!args.channel.ignoredCount) return false;
  return (await findIgnoredIdentity(ctx, { channelConfigId: args.channel._id, identity: args.identity })) !== null;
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

/**
 * Entrada SEM número conectado (REST `POST /conversations/receive` de WhatsApp não diz por qual número a
 * mensagem veio): o telefone está fora do CRM em ALGUM número da org? Na dúvida, a privacidade vence.
 * Org sem nenhuma linha = uma faixa de índice vazia (nenhum documento lido); só com linha os números
 * da org são lidos e cada um com `ignoredCount > 0` é consultado.
 */
export async function isPhoneIgnoredOnAnyChannel(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; phone: string },
): Promise<boolean> {
  const any = await ctx.db
    .query("ignoredChats")
    .withIndex("by_organization_and_channel_config", (q) => q.eq("organizationId", args.organizationId))
    .first();
  if (!any) return false;
  // Teto de 100 números por org (o mesmo de `lib/ignoredChatsOps.ts`): só roda com alguma linha na org.
  const channels = await ctx.db
    .query("channelConfigs")
    .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
    .take(100);
  for (const channel of channels) {
    if (await isChatIgnored(ctx, { channel, phone: args.phone })) return true;
  }
  return false;
}
