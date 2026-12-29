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
 * Lead atendido vence o mais recente: num contato com 2 ou mais leads, se um deles está com uma pessoa (assumido ou
 * com repasse esperando pessoa, `lib/personHold.ts`), é ele que recebe a entrada, a "Nova conversa" e a campanha,
 * mesmo havendo um lead mais novo (`stickyHeldLead`: assumido antes de repasse; lead ganho, perdido ou arquivado e
 * pausa feita por agente não contam). Vale para todos os atores. Com a carteira ligada, só lead DO número. Contato com
 * um lead: nenhuma leitura a mais.
 *
 * Só no ROTEAMENTO (as guardas de agente seguem mais estritas), o lead atendido NÃO puxa quando: a conversa dele no
 * canal da entrada está arquivada (a mensagem sumiria da lista, sem aviso); há repasse pendente e todas as conversas
 * 1:1 do lead estão arquivadas; ou o repasse pendente passou de `STICKY_HANDOFF_MAX_AGE_MS`. "Assumir" e repasse
 * aceito não têm prazo.
 *
 * Única porta que escreve `leads.channelConfigId` (guard `leadChannelPort.test.ts`).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { modulesOf } from "./orgModules";
import type { MemberScope } from "./memberScope";
import {
  isLeadInPlay,
  mayBeHeld,
  PERSON_HOLD_CONVERSATIONS_CAP,
  personHoldOnLead,
  personHoldOnNumber,
  type MemberCache,
  type PersonHold,
} from "./personHold";

/** Canal (tipo) da conversa que a entrada vai usar. */
export type InboundChannel = Doc<"conversations">["channel"];

/** Repasse pendente só segura o roteamento se foi pedido há no máximo isto (assumido não tem prazo). */
export const STICKY_HANDOFF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** O que a porta precisa do número (cabe no snapshot do ingest, sem reler `channelConfigs`). */
export type PortfolioChannel = {
  _id: Id<"channelConfigs">;
  ownerMemberIds?: Id<"teamMembers">[];
};

const LEAD_CONVERSATIONS_CAP = 10;
/** Leads do contato examinados na escolha (do mais recente para o mais antigo). */
const PICK_LEADS_CAP = 10;

/** Há sinal de carteira que justifique ler o doc da org? (puro) */
export function hasPortfolioSignal(
  channel: PortfolioChannel,
  contactLeads: ReadonlyArray<Pick<Doc<"leads">, "channelConfigId">>,
): boolean {
  if ((channel.ownerMemberIds?.length ?? 0) > 0) return true;
  return contactLeads.some((l) => l.channelConfigId !== undefined);
}

export type LeadForChannel =
  /** Módulo desligado (ou sem número): o lead atendido por uma pessoa; sem ele, o mais recente do contato. */
  | { isolate: false; leadId: Id<"leads"> | null }
  /** Módulo ligado: o lead DESTE número, ou `null` = criar um novo, carimbado. */
  | { isolate: true; leadId: Id<"leads"> | null };

/**
 * O lead do contato que está com uma pessoa, ou null. Primeiro o mais novo ASSUMIDO; só sem ele, o mais novo com
 * repasse esperando pessoa (um repasse pedido num lead novo não tira a conversa de quem assumiu). Ficam de fora o lead
 * ganho, perdido ou arquivado e a pausa feita por agente (ela não é posse de pessoa). `onlyChannel` = carteira ligada:
 * só lead do número (`personHoldOnNumber`). Menos de 2 leads: sem leitura.
 * `inboundChannel` = canal da conversa que vai receber (os cortes de arquivada e de idade: ver o topo).
 */
async function stickyHeldLead(
  ctx: { db: QueryCtx["db"] },
  contactLeads: Doc<"leads">[],
  inboundChannel: InboundChannel | undefined,
  now: number | undefined,
  onlyChannel?: PortfolioChannel,
): Promise<Doc<"leads"> | null> {
  if (contactLeads.length < 2) return null;
  // Sem corte por posição: valem TODOS os leads já lidos (os 50 mais recentes) que podem estar com uma pessoa, para
  // que leads novos não empurrem o atendido para fora.
  const candidates = contactLeads.filter(
    (l) =>
      isLeadInPlay(l) &&
      mayBeHeld(l) &&
      (!onlyChannel || l.channelConfigId === undefined || l.channelConfigId === onlyChannel._id),
  );
  const opts = {
    conversationFilter: (c: Doc<"conversations">) => c.aiPausedByAgentId === undefined,
    memberCache: new Map() as MemberCache,
  };
  let pending: Doc<"leads"> | null = null;
  for (const lead of candidates) {
    const hold = onlyChannel
      ? await personHoldOnNumber(ctx, lead, onlyChannel._id, opts)
      : await personHoldOnLead(ctx, lead, opts);
    if (!hold || !(await canRouteTo(ctx, hold, inboundChannel, now))) continue;
    if (hold.kind === "held") return lead;
    pending ??= lead;
  }
  return pending;
}

/** A entrada pode grudar neste lead atendido? (cortes só do roteamento) */
async function canRouteTo(
  ctx: { db: QueryCtx["db"] },
  hold: PersonHold,
  inboundChannel: InboundChannel | undefined,
  now: number | undefined,
): Promise<boolean> {
  // `now` ausente = prévia em query (sem relógio): o corte de idade não se aplica ali; quem decide é a mutation.
  if (hold.kind === "handoff_pending" && now !== undefined) {
    const requestedAt = hold.lead.handoffState!.requestedAt;
    if (now - requestedAt > STICKY_HANDOFF_MAX_AGE_MS) return false;
  }
  if (inboundChannel) {
    // A mesma leitura de `getOrCreateConversation`: é ESTA a conversa que receberia a mensagem.
    const target = await ctx.db
      .query("conversations")
      .withIndex("by_lead_and_channel", (q) => q.eq("leadId", hold.lead._id).eq("channel", inboundChannel))
      .first();
    if (target) return target.archivedAt === undefined;
  }
  if (hold.kind === "held") return true;
  const direct = (
    await ctx.db
      .query("conversations")
      .withIndex("by_lead", (q) => q.eq("leadId", hold.lead._id))
      .take(PERSON_HOLD_CONVERSATIONS_CAP)
  ).filter((c) => c.kind !== "group");
  return direct.length === 0 || direct.some((c) => c.archivedAt === undefined);
}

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
    /** Canal da conversa que vai receber (não puxa lead com a conversa deste canal arquivada). */
    inboundChannel?: InboundChannel;
    /** Doc da org, quando quem chama já o leu. */
    org?: Pick<Doc<"organizations">, "settings"> | null;
  },
): Promise<LeadForChannel> {
  const { contactLeads, channel, inboundChannel } = args;
  const now = Date.now();
  const shared = async (): Promise<LeadForChannel> => ({
    isolate: false,
    leadId: (await stickyHeldLead(ctx, contactLeads, inboundChannel, now))?._id ?? contactLeads[0]?._id ?? null,
  });
  if (!channel || !hasPortfolioSignal(channel, contactLeads)) return await shared();
  const org = args.org !== undefined ? args.org : await ctx.db.get(args.organizationId);
  if (!modulesOf(org).memberScope) return await shared();

  const picked =
    (await stickyHeldLead(ctx, contactLeads, inboundChannel, now, channel)) ??
    (await pickLeadForChannel(ctx, contactLeads, channel));
  if (picked && picked.channelConfigId === undefined) {
    await ctx.db.patch(picked._id, { channelConfigId: channel._id });
  }
  return { isolate: true, leadId: picked?._id ?? null };
}

/**
 * Leitura pura da escolha (módulo já sabido LIGADO): o lead deste número; senão o primeiro lead
 * que já tem conversa neste número; senão o primeiro lead legado sem número que pode ser ADOTADO;
 * senão `null` (criar um novo). Não é adotado o lead que
 *  - já tem conversa em outro número (o histórico é de lá), ou
 *  - está atribuído a um HUMANO que não é responsável por este número (é da carteira dele:
 *    adotá-lo entregaria o lead ao responsável deste número).
 */
async function pickLeadForChannel(
  ctx: { db: QueryCtx["db"] },
  contactLeads: Doc<"leads">[],
  channel: PortfolioChannel,
): Promise<Doc<"leads"> | null> {
  const own = contactLeads.find((l) => l.channelConfigId === channel._id);
  if (own) return own;
  // Lead (com ou sem número) que JÁ tem conversa neste número: é o lead daqui. Sem isto, um lead
  // com WhatsApp neste número e Instagram em outro seria pulado e nasceria uma segunda conversa
  // de WhatsApp no mesmo número, com o histórico partido.
  const candidates = contactLeads.slice(0, PICK_LEADS_CAP);
  const conversationsOf = await Promise.all(
    candidates.map((lead) =>
      ctx.db
        .query("conversations")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .take(LEAD_CONVERSATIONS_CAP),
    ),
  );
  const here = candidates.findIndex((_, i) => conversationsOf[i].some((c) => c.channelConfigId === channel._id));
  if (here >= 0) return candidates[here];
  for (let i = 0; i < candidates.length; i++) {
    const lead = candidates[i];
    if (lead.channelConfigId !== undefined) continue;
    if (lead.assignedTo !== undefined && !(channel.ownerMemberIds ?? []).includes(lead.assignedTo)) {
      const assignee = await ctx.db.get(lead.assignedTo);
      if (assignee && assignee.type !== "ai") continue;
    }
    if (conversationsOf[i].some((c) => c.channelConfigId !== undefined)) continue;
    return lead;
  }
  return null;
}

/**
 * Prévia SEM escrita (queries): o lead que `resolveLeadForChannel` vai usar. `channel` ausente
 * (cliente antigo sem o número na prévia) ou módulo desligado = o atendido por uma pessoa, senão o mais recente.
 * `null` = a mutation cria um lead novo. Query não lê relógio: o corte de 7 dias do repasse pendente não entra na
 * prévia (com repasse mais velho que isso e um lead mais novo, a prévia mostra o lead do repasse e a mutation usa o novo).
 */
export async function peekLeadForChannel(
  ctx: { db: QueryCtx["db"] },
  contactLeads: Doc<"leads">[],
  channel: PortfolioChannel | null | undefined,
  moduleOn: boolean,
  inboundChannel?: InboundChannel,
): Promise<Doc<"leads"> | null> {
  if (!channel || !moduleOn || !hasPortfolioSignal(channel, contactLeads)) {
    return (await stickyHeldLead(ctx, contactLeads, inboundChannel, undefined)) ?? contactLeads[0] ?? null;
  }
  return (
    (await stickyHeldLead(ctx, contactLeads, inboundChannel, undefined, channel)) ??
    (await pickLeadForChannel(ctx, contactLeads, channel))
  );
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

/**
 * Lead criado À MÃO por um membro restrito: nasce no primeiro número de que ele é responsável
 * (assim entra na carteira sem `assignedTo`, e a IA continua podendo atender). Sem número = `{}`
 * (quem chama atribui o lead a ele). Quem vê tudo = `{}` (nada muda).
 */
export function leadChannelForNewLead(scope: MemberScope): { channelConfigId?: Id<"channelConfigs"> } {
  if (scope.all) return {};
  const first = [...scope.ownedChannelIds][0] as Id<"channelConfigs"> | undefined;
  return first ? { channelConfigId: first } : {};
}
