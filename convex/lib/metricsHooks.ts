/**
 * Painel v2: ganchos das portas que alimentam `metricsDaily`. Cada porta ganha UMA linha de
 * chamada; a regra toda mora aqui (e, a parte pura, em `lib/metricsRules.ts`).
 *
 * - `metricsInboundPatch` / `metricsOutboundPatch`: chamados DENTRO do patch de conversa que a
 *   porta já faz (`...(await metricsXPatch(...))`). Incrementam os contadores e devolvem os campos
 *   `awaitingReplySince`/`dayStamp` para entrar nesse mesmo patch: nenhuma escrita a mais na conversa.
 * - `bumpLeadCreated`, `bumpStageMove`, `bumpHandoffCreated`: depois do insert/patch do evento.
 *
 * Env `METRICS_ROLLUP` desligada = nenhuma leitura, nenhuma escrita, patch vazio (as conversas não
 * ganham os campos novos). Se a env foi ligada e depois desligada, a primeira mensagem de cada
 * conversa limpa os dois campos no patch que já existe, para não sobrar espera antiga.
 *
 * Por pessoa (`metricsMemberDaily`, env própria `METRICS_MEMBER_ROLLUP`): `metricsOutboundPatch` (pelo `author`
 * obrigatório) e `bumpStageMove` só AGENDAM `memberMetrics:internalBumpMemberDaily`, no máximo uma vez por evento;
 * nada é lido nem escrito na transação da mensagem. As duas envs são independentes, mas o tempo de resposta por
 * pessoa sai de `awaitingReplySince`, que só `METRICS_ROLLUP` grava: sem ela contam as mensagens, não os tempos.
 *
 * Nenhum gancho lança: métrica nunca derruba mensagem, lead ou repasse.
 * O dia do `dayStamp` é UTC: o doc da conta (fuso) não está carregado em nenhuma porta de
 * mensagem, e lê-lo só para isso custaria uma leitura por mensagem (docs/architecture/dashboard.md).
 */
import { v, type Infer } from "convex/values";
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { bumpMetric, metricsRollupEnabled } from "./metricsRollup";
import { advanceDayStamp, countsForMetrics, isReplyDim, outboundDim, utcDay } from "./metricsRules";
import {
  DIM_NONE,
  HANDOFF_DIM_UNKNOWN,
  LEAD_DIM_IMPORT,
  leadSourceDim,
  replyTimeDim,
  stageDaysDim,
  stageMoveDim,
} from "./metricsCatalog";
import { isOffBusiness } from "./contactRelation";
import { agentActorOf, type ApiKeyActsAs } from "./agentActor";
import { countsAsMemberMessage, memberRollupEnabled } from "./memberMetrics";
import type { TeamCredit } from "./teamCredit";

type ConversationMetricsPatch = Partial<Pick<Doc<"conversations">, "awaitingReplySince" | "dayStamp">>;
type MetricsConversation = Pick<
  Doc<"conversations">,
  "_id" | "organizationId" | "kind" | "channel" | "contactRelation" | "awaitingReplySince" | "dayStamp"
>;
type Meta = Record<string, unknown> | undefined;

function logFailure(where: string, error: unknown): void {
  console.error(`[metrics] ${where}: ${error instanceof Error ? error.name : "erro"}`);
}

/** Env desligada: limpa o que uma fase ligada deixou (sem escrita extra; `{}` no caso comum). */
function disabledPatch(conversation: MetricsConversation): ConversationMetricsPatch {
  if (conversation.awaitingReplySince === undefined && conversation.dayStamp === undefined) return {};
  return { awaitingReplySince: undefined, dayStamp: undefined };
}

/**
 * Mensagem RECEBIDA (1 a 1 ou grupo). Conta `messages_in` por canal (grupo: `group_messages_in`),
 * `media_in` para áudio/imagem e, na primeira mensagem do cliente no dia, `conv_active`.
 * Abre a espera (`awaitingReplySince`) se ainda não havia uma.
 */
export async function metricsInboundPatch(
  ctx: MutationCtx,
  args: { conversation: MetricsConversation; contentType?: string; metadata?: Meta; at: number }
): Promise<ConversationMetricsPatch> {
  const { conversation, at } = args;
  const organizationId = conversation.organizationId;
  if (!metricsRollupEnabled(organizationId)) return disabledPatch(conversation);
  try {
    if (!countsForMetrics({ metadata: args.metadata })) return {};
    if (conversation.kind === "group") {
      await bumpMetric(ctx, { organizationId, metric: "group_messages_in", dim: conversation.channel, at });
      return {};
    }
    await bumpMetric(ctx, { organizationId, metric: "messages_in", dim: conversation.channel, at });
    if (args.contentType === "audio" || args.contentType === "image") {
      await bumpMetric(ctx, { organizationId, metric: "media_in", dim: args.contentType, at });
    }
    // "Não é cliente": a mensagem conta, a conversa não entra em ativas nem em espera.
    if (isOffBusiness(conversation.contactRelation)) return disabledPatch(conversation);

    const patch: ConversationMetricsPatch = {};
    const { stamp, bumps } = advanceDayStamp(conversation.dayStamp, utcDay(at), "customer");
    if (stamp) patch.dayStamp = stamp;
    for (const metric of bumps) await bumpMetric(ctx, { organizationId, metric, dim: DIM_NONE, at });
    if (conversation.awaitingReplySince === undefined) patch.awaitingReplySince = at;
    return patch;
  } catch (error) {
    logFailure("inbound", error);
    return {};
  }
}

/**
 * A PESSOA que falou numa saída, para o crédito em `metricsMemberDaily`; `null` = ninguém da equipe (IA, agente
 * pela API, automática, grupo).
 */
export type OutboundAuthor =
  | { via: "app"; memberId: Id<"teamMembers"> }
  | { via: "device"; channelConfigId?: Id<"channelConfigs"> }
  | null;

/**
 * Autor de uma saída feita por um membro (tela, REST, MCP, Copiloto, modelo, agendada). Mesmo critério do carimbo de
 * contato do lead (`agentActorOf`, `contactAs`), não o `type` do membro: texto da IA confirmado por uma pessoa e chave
 * de API que age como agente não contam para ela; `systemIngest` é texto do próprio lead.
 */
export function outboundAuthor(
  member: Pick<Doc<"teamMembers">, "_id" | "type">,
  opts: { apiKeyActsAs?: ApiKeyActsAs; contactAs?: "human" | "ai"; systemIngest?: boolean } = {}
): OutboundAuthor {
  if (opts.systemIngest || member.type === "ai") return null;
  const by = opts.contactAs ?? (agentActorOf(member, opts.apiKeyActsAs) ? "ai" : "human");
  return by === "human" ? { via: "app", memberId: member._id } : null;
}

/** Tempo da espera que esta resposta fecha; `undefined` = não havia espera ou o relógio não fecha. */
function waitedMs(conversation: Pick<MetricsConversation, "awaitingReplySince">, at: number): number | undefined {
  const since = conversation.awaitingReplySince;
  return since !== undefined && at >= since ? at - since : undefined;
}

/** Agenda o crédito por pessoa de uma mensagem individual ao cliente (contato fora do comercial não entra). */
async function scheduleMemberMessage(
  ctx: MutationCtx,
  args: { conversation: MetricsConversation; at: number; isInternal?: boolean; metadata?: Meta; author: OutboundAuthor }
): Promise<void> {
  const { conversation, author, at, metadata } = args;
  if (!author || args.isInternal === true || conversation.kind === "group") return;
  const organizationId = conversation.organizationId;
  if (!memberRollupEnabled(organizationId)) return;
  try {
    const senderId = author.via === "app" ? author.memberId : undefined;
    const message = { contactRelation: conversation.contactRelation, senderId, metadata };
    if (!countsAsMemberMessage(message)) return;
    const replyMs = waitedMs(conversation, at);
    const reply = replyMs !== undefined ? { replyMs } : {};
    await ctx.scheduler.runAfter(0, internal.memberMetrics.internalBumpMemberDaily, {
      organizationId,
      at,
      event:
        author.via === "app"
          ? { kind: "app_message", memberId: author.memberId, ...reply }
          : { kind: "device_message", ...(author.channelConfigId ? { channelConfigId: author.channelConfigId } : {}), ...reply },
    });
  } catch (error) {
    logFailure("member_message", error);
  }
}

/**
 * Mensagem ENVIADA (app, IA, agendada, template, aparelho; 1 a 1 ou grupo). Conta `messages_out`
 * por quem falou (grupo: `group_messages_out`). Só resposta de IA ou pessoa fecha a espera
 * (`reply_time` na faixa) e marca o dia (`conv_ai`/`conv_human`/`conv_both`): automática do
 * aparelho, eco de outro app, boas-vindas e campanha contam à parte e não respondem a ninguém.
 *
 * `messageId`: para as portas que não têm o `metadata` em mãos (a mensagem acabou de ser
 * inserida na mesma mutation). Custa uma leitura por id, só com a env ligada. Com `metadata`
 * informado, ele vale e nada é lido.
 */
export async function metricsOutboundPatch(
  ctx: MutationCtx,
  args: {
    conversation: MetricsConversation;
    senderType: "ai" | "human";
    at: number;
    isInternal?: boolean;
    metadata?: Meta;
    messageId?: Id<"messages">;
    /** OBRIGATÓRIO: a pessoa que falou (`outboundAuthor`), ou `null`. */
    author: OutboundAuthor;
  }
): Promise<ConversationMetricsPatch> {
  const { conversation, at } = args;
  const organizationId = conversation.organizationId;
  await scheduleMemberMessage(ctx, args);
  if (!metricsRollupEnabled(organizationId)) {
    // Nota interna não é mensagem ao cliente: não mexe em nada, nem para limpar.
    return args.isInternal === true ? {} : disabledPatch(conversation);
  }
  try {
    if (args.isInternal === true) return {};
    let metadata = args.metadata;
    let isInternal = false;
    if (args.messageId && metadata === undefined) {
      const message = await ctx.db.get(args.messageId);
      if (!message) return {};
      metadata = message.metadata as Meta;
      isInternal = message.isInternal;
    }
    if (!countsForMetrics({ isInternal, metadata })) return {};
    const dim = outboundDim(args.senderType, metadata);
    if (conversation.kind === "group") {
      await bumpMetric(ctx, { organizationId, metric: "group_messages_out", dim, at });
      return {};
    }
    await bumpMetric(ctx, { organizationId, metric: "messages_out", dim, at });
    if (!isReplyDim(dim)) return {};
    if (isOffBusiness(conversation.contactRelation)) return disabledPatch(conversation);

    const patch: ConversationMetricsPatch = {};
    if (conversation.awaitingReplySince !== undefined) {
      // Toda resposta fecha a espera. O tempo só é contado quando o relógio fecha: a resposta do
      // aparelho usa a hora do WhatsApp, que pode ser anterior à hora do servidor que abriu a espera.
      const elapsed = waitedMs(conversation, at);
      if (elapsed !== undefined) {
        await bumpMetric(ctx, { organizationId, metric: "reply_time", dim: replyTimeDim(dim, elapsed), at });
      }
      patch.awaitingReplySince = undefined;
    }
    const { stamp, bumps } = advanceDayStamp(conversation.dayStamp, utcDay(at), dim);
    if (stamp) patch.dayStamp = stamp;
    for (const metric of bumps) await bumpMetric(ctx, { organizationId, metric, dim: DIM_NONE, at });
    return patch;
  } catch (error) {
    logFailure("outbound", error);
    return {};
  }
}

/** Lead criado (todo ponto que chama `leadCreationStagePatch`). Importação = dimensão própria. */
export async function bumpLeadCreated(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; sourceId?: Id<"leadSources"> | null; at: number; imported?: boolean }
): Promise<void> {
  if (!metricsRollupEnabled(args.organizationId)) return;
  try {
    const dim = args.imported ? LEAD_DIM_IMPORT : leadSourceDim(args.sourceId);
    await bumpMetric(ctx, { organizationId: args.organizationId, metric: "leads_created", dim, at: args.at });
  } catch (error) {
    logFailure("lead", error);
  }
}

/** Um fechamento a creditar: o responsável e o número do lead no momento em que ele fechou. */
export const memberClosureValidator = v.object({
  closedType: v.union(v.literal("won"), v.literal("lost")),
  /** Responsável e número do lead no momento do fechamento. */
  assignedTo: v.optional(v.id("teamMembers")),
  channelConfigId: v.optional(v.id("channelConfigs")),
  value: v.number(),
  currency: v.string(),
  /** De quem é, já resolvido pelo registro de atribuição (`leads.closedOwnerId`). Ausente = a tarefa resolve. */
  creditOverride: v.optional(v.union(v.id("teamMembers"), v.literal("shared"), v.literal("none"))),
});
export type MemberClosure = Infer<typeof memberClosureValidator>;
/** Fechamentos por tarefa. Um lote maior vira várias tarefas, espaçadas para não disputarem a mesma linha. */
export const CLOSURES_PER_TASK = 200;
const CLOSURE_TASK_SPACING_MS = 250;

/**
 * Agenda o ganho/perda por pessoa. Conta o EVENTO, como `metricsDaily`: reabrir não desconta, e fechar de novo conta
 * outra vez, para a pessoa do novo fechamento. Quem move vários leads na mesma mutation passa `memberClosures` a
 * `moveLeadToStageCore` e chama isto UMA vez, no fim: uma tarefa por lead disputaria a mesma linha do dia.
 */
export async function scheduleMemberClosures(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; closures: readonly MemberClosure[]; at: number }
): Promise<void> {
  const { organizationId, closures, at } = args;
  if (closures.length === 0 || !memberRollupEnabled(organizationId)) return;
  try {
    for (let i = 0; i * CLOSURES_PER_TASK < closures.length; i++) {
      await ctx.scheduler.runAfter(i * CLOSURE_TASK_SPACING_MS, internal.memberMetrics.internalBumpMemberDaily, {
        organizationId,
        at,
        event: { kind: "closures", items: closures.slice(i * CLOSURES_PER_TASK, (i + 1) * CLOSURES_PER_TASK) },
      });
    }
  } catch (error) {
    logFailure("member_closure", error);
  }
}

/**
 * Mudança de etapa (só `moveLeadToStageCore`). `lead` é o doc de ANTES do patch (etapa antiga e
 * `stageEnteredAt`). Ganho/perda contam pelo evento de fechamento, uma vez por fechamento.
 */
export async function bumpStageMove(
  ctx: MutationCtx,
  args: {
    lead: Pick<Doc<"leads">, "organizationId" | "stageId" | "stageEnteredAt" | "currency" | "assignedTo" | "channelConfigId" | "archivedAt">;
    newStageId: Id<"stages">;
    closureEvent: "won" | "lost" | null;
    value: number;
    at: number;
    /** Lote: acumula o fechamento aqui em vez de agendar; quem chama agenda no fim (`scheduleMemberClosures`). */
    memberClosures?: MemberClosure[];
    /** `closedOwnerId` deste fechamento, com `LEAD_ASSIGNMENT_LEDGER` ligada: os dois nunca discordam. */
    creditOverride?: TeamCredit;
  }
): Promise<void> {
  const { lead, at } = args;
  const organizationId = lead.organizationId;
  // Lead arquivado não entra (regra das métricas por pessoa).
  if (args.closureEvent && lead.archivedAt === undefined && memberRollupEnabled(organizationId)) {
    const closure: MemberClosure = {
      closedType: args.closureEvent,
      ...(lead.assignedTo ? { assignedTo: lead.assignedTo } : {}),
      ...(lead.channelConfigId ? { channelConfigId: lead.channelConfigId } : {}),
      value: args.value,
      currency: lead.currency,
      ...(args.creditOverride ? { creditOverride: args.creditOverride } : {}),
    };
    if (args.memberClosures) args.memberClosures.push(closure);
    else await scheduleMemberClosures(ctx, { organizationId, closures: [closure], at });
  }
  if (!metricsRollupEnabled(organizationId)) return;
  try {
    await bumpMetric(ctx, { organizationId, metric: "stage_moves", dim: stageMoveDim(lead.stageId, args.newStageId), at });
    if (lead.stageEnteredAt !== undefined && at > lead.stageEnteredAt) {
      const days = Math.round(((at - lead.stageEnteredAt) / 86_400_000) * 1000) / 1000;
      await bumpMetric(ctx, { organizationId, metric: "stage_days", dim: stageDaysDim(lead.stageId), at, by: days });
    }
    if (args.closureEvent === "won") {
      await bumpMetric(ctx, { organizationId, metric: "leads_won", dim: DIM_NONE, at });
      if (args.value > 0) {
        await bumpMetric(ctx, { organizationId, metric: "won_value", dim: lead.currency, at, by: args.value });
      }
    } else if (args.closureEvent === "lost") {
      await bumpMetric(ctx, { organizationId, metric: "leads_lost", dim: DIM_NONE, at });
    }
  } catch (error) {
    logFailure("stage", error);
  }
}

/** Repasse criado (só `createHandoffCore`), por origem. */
export async function bumpHandoffCreated(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; origin?: string; at: number }
): Promise<void> {
  if (!metricsRollupEnabled(args.organizationId)) return;
  try {
    await bumpMetric(ctx, {
      organizationId: args.organizationId,
      metric: "handoffs",
      dim: args.origin ?? HANDOFF_DIM_UNKNOWN,
      at: args.at,
    });
  } catch (error) {
    logFailure("handoff", error);
  }
}
