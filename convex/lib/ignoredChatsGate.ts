/**
 * Contatos fora do CRM (1b) — portão de ENTRADA e recusas de SAÍDA.
 *
 * O par (número conectado, telefone) marcado é descartado na entrada e o CRM não envia para ele por
 * aquele número. Toda decisão sai de `channelConfigs.ignoredCount` de um doc de número JÁ EM MÃOS:
 * ausente/0 = nenhuma leitura de `ignoredChats` (conta sem o recurso não paga I/O). As leituras
 * da tabela ficam em `ignoredChatsDb.ts`; a regra pura em `ignoredChats.ts`.
 *
 * ENTRADA (ordem do ingest 1:1):
 *  1. portão principal ANTES de `whatsapp.internalRouteInbound` (contato/lead) e do download de mídia:
 *     `bridge.internalIngestBridgeMessage` (recebida, `fromMe`, histórico) e `whatsapp.internalIngestMessage`
 *     (API oficial) chamam `internal.ignoredChatsGate.internalIsChatIgnored` SÓ com `ignoredCount > 0`
 *     no doc/snapshot que já têm; REST `/conversations/receive` (sem número) checa "em qualquer número da
 *     org" dentro da mutation que já cria contato/lead (`assertRestReceiveNotIgnored`);
 *  2. reforço dentro de `conversations.internalReceiveMessage`/`internalReceiveDeviceMessage`: o chamador
 *     que tem o número passa `...ignoredGateArg(config, phone)` (vazio sem `ignoredCount`), a mutation
 *     relê a linha e, marcada, não grava nada e descarta o blob/`files` que o chamador já gravou.
 *     Guard de construção: `ignoredChatsGatePort.test.ts`.
 *
 * Corrida conhecida: um ingest agendado antes da marcação leva o snapshot velho (`ignoredCount` ausente)
 * e passa pelos dois pontos sem ler nada. Fechar aqui custaria um `get` do número por mensagem para todas
 * as contas; quem fecha é a varredura que a porta de marcar agenda 2 minutos depois de cada marcação.
 *
 * INSTAGRAM/MESSENGER (PR3): a chave é a identidade (PSID/IGSID). `metaMessaging.internalIngestEvent` e `handleEcho`
 * chamam `internal.ignoredChatsGate.internalIsIdentityIgnored` ANTES de `internalRouteMetaInbound` (identidade/
 * contato/lead) e do download de mídia, SÓ com `config.ignoredCount` (sem contador nada é chamado ou lido), e as
 * duas mutations de recebimento recebem `...ignoredIdentityGateArg(config, userId)` (mesmo reforço).
 *
 * SAÍDA: `assertConversationSendNotIgnored` (envio humano via `assertManualSendAllowed`, agendar); o
 * dispatch do WhatsApp é a última barreira de todo envio (IA, follow-up, campanha, boas-vindas, Copiloto,
 * Telegram e a agendada que vence depois da marcação; marcar já cancela as agendadas pendentes).
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { resolveConversationChannelConfig } from "./channelResolve";
import { discardUnlinkedAttachments } from "./fileRefs";
import { IGNORED_CHAT_SEND_ERROR, IGNORED_IDENTITY_SEND_ERROR } from "./ignoredChats";
import { findIgnoredChat, findIgnoredIdentity, isChatIgnored, isIdentityIgnored, isPhoneIgnoredOnAnyChannel } from "./ignoredChatsDb";
import { getLeadRef } from "./leadRef";

/**
 * Arg opcional de `internalReceiveMessage`/`internalReceiveDeviceMessage`: "confira este telefone" (WhatsApp)
 * ou "confira esta identidade" (Instagram/Messenger, PR3).
 */
export const ignoredGateValidator = v.union(v.object({ phone: v.string() }), v.object({ identity: v.string() }));
export type IgnoredGate = { phone: string } | { identity: string };

/**
 * Spread nos args das mutations de recebimento. `{}` quando o número não tem ninguém fora do CRM: a
 * mutation então não lê nada a mais. `phone` = telefone do contato como o provedor mandou.
 */
export function ignoredGateArg(
  channel: { ignoredCount?: number | null },
  phone: string,
): { ignoredGate?: IgnoredGate } {
  return channel.ignoredCount ? { ignoredGate: { phone } } : {};
}

/** Como `ignoredGateArg`, para Instagram/Messenger: `identity` = PSID/IGSID do remetente. Vazio sem `ignoredCount`. */
export function ignoredIdentityGateArg(
  channel: { ignoredCount?: number | null },
  identity: string,
): { ignoredGate?: IgnoredGate } {
  return channel.ignoredCount ? { ignoredGate: { identity } } : {};
}

/**
 * Reforço dentro das mutations de recebimento (última linha de defesa). `true` = o par está fora do CRM:
 * os anexos sem mensagem foram descartados (blob só pela porta `fileRefs`) e o chamador devolve `null`
 * sem gravar nada. Sem `ignoredGate` (número sem marcação) não lê nada.
 */
export async function discardIfIgnoredOnIngest(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    channelConfigId?: Id<"channelConfigs">;
    attachments?: Id<"files">[];
    ignoredGate?: IgnoredGate;
  },
): Promise<boolean> {
  // O chamador só manda o arg quando o doc do número dele tem `ignoredCount > 0` (`ignoredGateArg`).
  if (!args.ignoredGate || !args.channelConfigId) return false;
  const gate = args.ignoredGate;
  const row =
    "identity" in gate
      ? await findIgnoredIdentity(ctx, { channelConfigId: args.channelConfigId, identity: gate.identity })
      : await findIgnoredChat(ctx, { channelConfigId: args.channelConfigId, phone: gate.phone });
  if (!row) return false;
  await discardUnlinkedAttachments(ctx, args.organizationId, args.attachments);
  return true;
}

/**
 * REST `/conversations/receive` (WhatsApp, sem número): o portão roda DENTRO da mutation que a rota já
 * chama antes de criar contato/lead (`contacts.internalFindOrCreateContact` com o telefone,
 * `leads.internalEnsureLeadForContact` com o `contactId`), sem chamada de função a mais. Marcado em algum
 * número da org = `ConvexError({code: REST_RECEIVE_DISCARDED})`, nada gravado; a rota responde com a
 * forma de sucesso (`messageId: null`). Org sem nenhuma linha: uma faixa de índice vazia.
 */
export const REST_RECEIVE_DISCARDED = "private_contact_discarded";
export async function assertRestReceiveNotIgnored(
  ctx: QueryCtx | MutationCtx,
  args: { organizationId: Id<"organizations">; phone: string | undefined | null },
): Promise<void> {
  if (!args.phone) return;
  if (await isPhoneIgnoredOnAnyChannel(ctx, { organizationId: args.organizationId, phone: args.phone })) {
    throw new ConvexError({ code: REST_RECEIVE_DISCARDED });
  }
}
export function isRestReceiveDiscarded(error: unknown): boolean {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "object" && data !== null && (data as { code?: unknown }).code === REST_RECEIVE_DISCARDED) return true;
  // Atravessando `runMutation` o `data` pode chegar serializado na mensagem (convex-test faz assim).
  return error instanceof Error && error.message.includes(`"code":"${REST_RECEIVE_DISCARDED}"`);
}

type ChannelLike = { _id: Id<"channelConfigs">; ignoredCount?: number | null } | null;

/** Telefone do envio 1:1 (o mesmo do dispatch: `whatsappNumber ?? phone`). */
async function sendPhoneOf(ctx: QueryCtx | MutationCtx, conversation: Doc<"conversations">): Promise<string | null> {
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (!lead?.contactId) return null;
  const contact = await ctx.db.get(lead.contactId);
  if (!contact || contact.organizationId !== conversation.organizationId) return null;
  return contact.whatsappNumber ?? contact.phone ?? null;
}

/**
 * PSID/IGSID do contato da conversa NAQUELE número da Meta (`contactChannelIdentities`, a mesma leitura do
 * dispatch: `by_contact`). `null` sem identidade (já removida pela marcação: nada a barrar, o envio nem tem destino).
 */
async function metaIdentityOf(
  ctx: QueryCtx | MutationCtx,
  conversation: Doc<"conversations">,
  channelConfigId: Id<"channelConfigs">,
): Promise<string | null> {
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (!lead?.contactId) return null;
  const identities = await ctx.db
    .query("contactChannelIdentities")
    .withIndex("by_contact", (q) => q.eq("contactId", lead.contactId!))
    .take(50);
  return (
    identities.find((i) => i.channelConfigId === channelConfigId && i.organizationId === conversation.organizationId)?.externalId ?? null
  );
}

/**
 * O envio 1:1 desta conversa sairia para um contato fora do CRM? WhatsApp: par (número, telefone). Instagram/
 * Messenger: identidade naquele número da Meta. Sem `config` resolve o número da conversa (um `get`; é o
 * mesmo que o dispatch usa). Grupo e outros canais: nunca.
 */
export async function conversationSendIgnored(
  ctx: QueryCtx | MutationCtx,
  conversation: Doc<"conversations">,
  config?: ChannelLike,
): Promise<boolean> {
  if (conversation.kind === "group") return false;
  if (conversation.channel === "instagram" || conversation.channel === "messenger") {
    const channel = config === undefined ? await resolveConversationChannelConfig(ctx, conversation) : config;
    if (!channel?.ignoredCount) return false;
    const identity = await metaIdentityOf(ctx, conversation, channel._id);
    if (!identity) return false;
    return await isIdentityIgnored(ctx, { channel: { _id: channel._id, ignoredCount: channel.ignoredCount }, identity });
  }
  if (conversation.channel !== "whatsapp") return false;
  const channel = config === undefined ? await resolveConversationChannelConfig(ctx, conversation) : config;
  if (!channel?.ignoredCount) return false;
  const phone = await sendPhoneOf(ctx, conversation);
  if (!phone) return false;
  return await isChatIgnored(ctx, { channel: { _id: channel._id, ignoredCount: channel.ignoredCount }, phone });
}

/** Recusa de envio (texto do `ConvexError` em PT-BR, mostrado como veio). */
export async function assertConversationSendNotIgnored(
  ctx: QueryCtx | MutationCtx,
  conversation: Doc<"conversations">,
  config?: ChannelLike,
): Promise<void> {
  if (await conversationSendIgnored(ctx, conversation, config)) {
    throw new ConvexError(conversation.channel === "whatsapp" ? IGNORED_CHAT_SEND_ERROR : IGNORED_IDENTITY_SEND_ERROR);
  }
}

/** Recusa direta por (número em mãos, telefone): Nova conversa, lead de membro de grupo. */
export async function assertPairNotIgnored(
  ctx: QueryCtx | MutationCtx,
  channel: { _id: Id<"channelConfigs">; ignoredCount?: number | null },
  phone: string,
): Promise<void> {
  if (!channel.ignoredCount) return;
  if (await isChatIgnored(ctx, { channel: { _id: channel._id, ignoredCount: channel.ignoredCount }, phone })) {
    throw new ConvexError(IGNORED_CHAT_SEND_ERROR);
  }
}
