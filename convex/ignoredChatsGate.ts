/**
 * Contatos fora do CRM — consultas do portão de entrada chamadas por actions (ingest do bridge, API
 * oficial). Quem chama só chega aqui com `ignoredCount > 0` no doc/snapshot do número que já tem:
 * conta sem o recurso não faz esta chamada. Regras em `lib/ignoredChatsGate.ts`.
 */
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { findIgnoredChat } from "./lib/ignoredChatsDb";

/** O par (número, telefone) está fora do CRM? Tenta as duas grafias do 9º dígito. */
export const internalIsChatIgnored = internalQuery({
  args: { channelConfigId: v.id("channelConfigs"), phone: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => (await findIgnoredChat(ctx, args)) !== null,
});
