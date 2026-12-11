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
 * Nenhum gancho lança: métrica nunca derruba mensagem, lead ou repasse.
 * O dia do `dayStamp` é UTC: o doc da conta (fuso) não está carregado em nenhuma porta de
 * mensagem, e lê-lo só para isso custaria uma leitura por mensagem (docs/architecture/dashboard.md).
 */
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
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
  }
): Promise<ConversationMetricsPatch> {
  const { conversation, at } = args;
  const organizationId = conversation.organizationId;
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
    const since = conversation.awaitingReplySince;
    if (since !== undefined) {
      // Toda resposta fecha a espera. O tempo só é contado quando o relógio fecha: a resposta do
      // aparelho usa a hora do WhatsApp, que pode ser anterior à hora do servidor que abriu a espera.
      if (at >= since) {
        await bumpMetric(ctx, { organizationId, metric: "reply_time", dim: replyTimeDim(dim, at - since), at });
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

/**
 * Mudança de etapa (só `moveLeadToStageCore`). `lead` é o doc de ANTES do patch (etapa antiga e
 * `stageEnteredAt`). Ganho/perda contam pelo evento de fechamento, uma vez por fechamento.
 */
export async function bumpStageMove(
  ctx: MutationCtx,
  args: {
    lead: Pick<Doc<"leads">, "organizationId" | "stageId" | "stageEnteredAt" | "currency">;
    newStageId: Id<"stages">;
    closureEvent: "won" | "lost" | null;
    value: number;
    at: number;
  }
): Promise<void> {
  const { lead, at } = args;
  const organizationId = lead.organizationId;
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
