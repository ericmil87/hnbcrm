/**
 * Carteira por responsável — o NÚMERO do lead (`leads.channelConfigId`) e o isolamento por número.
 *
 * Sem o módulo, um contato tem UM lead (o mais recente) e UMA conversa de WhatsApp: quando o
 * cliente escreve para outro número da org, a mesma conversa troca de número. Com dois membros
 * concorrentes, cada um responsável por um número, isso entregaria o histórico de um ao outro.
 *
 * Com o módulo `memberScope` ligado, lead (e, por consequência, a conversa, que é única por
 * lead + canal) passa a ser POR NÚMERO: o cliente que fala com dois números tem dois leads e duas
 * conversas, e quem vê tudo enxerga os dois no funil.
 *
 * A carteira NUNCA é expressa em `leads.assignedTo`: esse campo é o interruptor da IA (condição
 * `lead_de_humano` da elegibilidade) e atribuir o lead ao responsável do número calaria o
 * atendente nos modos "sugerir" e "responder sozinha".
 *
 * Custo com o módulo DESLIGADO: nenhuma leitura a mais. O doc da org só é lido quando há sinal de
 * carteira (número com responsável, ou lead do contato já carimbado com outro número), e uma org
 * com o módulo desligado nunca tem lead carimbado.
 *
 * Única porta que escreve `leads.channelConfigId` (guard `leadChannelPort.test.ts`).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { modulesOf } from "./orgModules";

/** O que a porta precisa do número (cabe no snapshot do ingest, sem reler `channelConfigs`). */
export type PortfolioChannel = {
  _id: Id<"channelConfigs">;
  ownerMemberIds?: Id<"teamMembers">[];
};

const LEAD_CONVERSATIONS_CAP = 10;

/** Há sinal de carteira que justifique ler o doc da org? (puro) */
export function hasPortfolioSignal(
  channel: PortfolioChannel,
  contactLeads: ReadonlyArray<Pick<Doc<"leads">, "channelConfigId">>,
): boolean {
  if ((channel.ownerMemberIds?.length ?? 0) > 0) return true;
  return contactLeads.some((l) => l.channelConfigId !== undefined);
}

export type LeadForChannel =
  /** Módulo desligado (ou sem número): vale a regra de sempre, o lead mais recente do contato. */
  | { isolate: false; leadId: Id<"leads"> | null }
  /** Módulo ligado: o lead DESTE número, ou `null` = criar um novo, carimbado. */
  | { isolate: true; leadId: Id<"leads"> | null };

/**
 * Escolhe o lead do contato para uma mensagem/conversa NESTE número.
 * `contactLeads` = leads do contato nesta org, do mais recente para o mais antigo (já lidos).
 * Lead legado sem número é ADOTADO (e carimbado) quando não tem conversa em outro número.
 */
export async function resolveLeadForChannel(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    contactLeads: Doc<"leads">[];
    channel?: PortfolioChannel;
    /** Doc da org, quando quem chama já o leu. */
    org?: Pick<Doc<"organizations">, "settings"> | null;
  },
): Promise<LeadForChannel> {
  const { contactLeads, channel } = args;
  const mostRecent = contactLeads[0]?._id ?? null;
  if (!channel || !hasPortfolioSignal(channel, contactLeads)) return { isolate: false, leadId: mostRecent };
  const org = args.org !== undefined ? args.org : await ctx.db.get(args.organizationId);
  if (!modulesOf(org).memberScope) return { isolate: false, leadId: mostRecent };

  const own = contactLeads.find((l) => l.channelConfigId === channel._id);
  if (own) return { isolate: true, leadId: own._id };

  for (const lead of contactLeads) {
    if (lead.channelConfigId !== undefined) continue;
    const conversations = await ctx.db
      .query("conversations")
      .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
      .take(LEAD_CONVERSATIONS_CAP);
    const elsewhere = conversations.some((c) => c.channelConfigId !== undefined && c.channelConfigId !== channel._id);
    if (elsewhere) continue;
    await ctx.db.patch(lead._id, { channelConfigId: channel._id });
    return { isolate: true, leadId: lead._id };
  }
  return { isolate: true, leadId: null };
}

/** Campo do insert de um lead novo escolhido por `resolveLeadForChannel` (`isolate: true`). */
export function leadChannelInsertFields(
  resolved: LeadForChannel,
  channel: PortfolioChannel | undefined,
): { channelConfigId?: Id<"channelConfigs"> } {
  return resolved.isolate && channel ? { channelConfigId: channel._id } : {};
}

/**
 * Carimba o número num lead ainda sem número (lead do site/manual que ganhou conversa num número).
 * Só com o módulo ligado; nunca troca um número já gravado. Devolve se escreveu.
 */
export async function stampLeadChannelIfUnset(
  ctx: MutationCtx,
  lead: Pick<Doc<"leads">, "_id" | "organizationId" | "channelConfigId">,
  channelConfigId: Id<"channelConfigs">,
  org?: Pick<Doc<"organizations">, "settings"> | null,
): Promise<boolean> {
  if (lead.channelConfigId !== undefined) return false;
  const orgDoc = org !== undefined ? org : await ctx.db.get(lead.organizationId);
  if (!modulesOf(orgDoc).memberScope) return false;
  await ctx.db.patch(lead._id, { channelConfigId });
  return true;
}

/** O módulo está ligado nesta org? (para quem precisa decidir fora das funções acima) */
export async function memberScopeOn(ctx: { db: QueryCtx["db"] }, organizationId: Id<"organizations">): Promise<boolean> {
  return modulesOf(await ctx.db.get(organizationId)).memberScope;
}
