/**
 * Painel v2: recontagem de UM (conta, dia UTC) direto nas tabelas de origem. Só LEITURA: quem
 * grava é `replaceMetricsDay` (porta). Serve o backfill e a conferência (`convex/opsMetrics.ts`)
 * e usa as mesmas regras puras do incremento ao vivo (`lib/metricsRules.ts`).
 *
 * Famílias (uma leitura da origem recalcula todas as métricas da família):
 *  - `leads_created`: `leads` pelo índice de criação. Importação antiga não é distinguível no
 *    lead: cai na origem do lead (ou "none"), não em "import".
 *  - `leads_closed`: `leads` pelo índice de fechamento (`closedAt` + `closedType`). É o ESTADO de
 *    hoje: lead reaberto ou apagado depois some daqui (o incremento ao vivo contou o evento).
 *  - `handoffs`: `handoffs` pelo índice de criação.
 *  - `messages`: `messages` da conta por `_creationTime` na faixa do dia (+ folga de atraso), com
 *    o carimbo `createdAt` decidindo o dia. Reconstrói conversas ativas, quem respondeu e o tempo
 *    de resposta por conversa; a espera herdada do dia anterior é procurada nas últimas
 *    `LOOKBACK_MESSAGES` mensagens da conversa.
 *
 * `stage_moves` e `stage_days` não têm origem barata: só o incremento ao vivo.
 */
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import {
  DIM_NONE,
  HANDOFF_DIM_UNKNOWN,
  leadSourceDim,
  replyTimeDim,
  type MetricFamily,
  type MetricKey,
} from "./metricsCatalog";
import type { MetricDayRow } from "./metricsRollup";
import { advanceDayStamp, countsForMetrics, isReplyDim, outboundDim, utcDayStart, utcHour, type DayStamp } from "./metricsRules";
import { isOffBusiness } from "./contactRelation";

const DAY_MS = 86_400_000;
/** Mensagem do aparelho pode ser gravada depois de enviada: quanto depois do fim do dia ainda procuramos. */
export const LATE_ARRIVAL_MS = 6 * 60 * 60_000;
/** Quantas mensagens anteriores ao dia olhamos para achar a espera herdada. */
export const LOOKBACK_MESSAGES = 20;

type Reader = { db: QueryCtx["db"] };

class DayAccumulator {
  private rows = new Map<string, MetricDayRow>();
  add(metric: MetricKey, dim: string, at: number, by = 1): void {
    const key = `${metric}\u0000${dim}`;
    let row = this.rows.get(key);
    if (!row) {
      row = { metric, dim, hours: new Array<number>(24).fill(0) };
      this.rows.set(key, row);
    }
    row.hours[utcHour(at)] += by;
  }
  list(): MetricDayRow[] {
    return [...this.rows.values()];
  }
}

export type SourceDayResult = {
  rows: MetricDayRow[];
  /** Documentos lidos na origem (leads, repasses, mensagens, conversas). */
  sourceDocs: number;
  /** A origem do dia passou de `maxDocs`: `rows` está vazio e NÃO deve ser gravado. */
  truncated: boolean;
};

const TRUNCATED = (sourceDocs: number): SourceDayResult => ({ rows: [], sourceDocs, truncated: true });

export async function computeDayFromSource(
  ctx: Reader,
  args: { organizationId: Id<"organizations">; day: string; family: MetricFamily; maxDocs: number }
): Promise<SourceDayResult> {
  const start = utcDayStart(args.day);
  if (start === null) throw new Error("Dia inválido (use AAAA-MM-DD)");
  const end = start + DAY_MS;
  const { organizationId, maxDocs } = args;
  const acc = new DayAccumulator();

  if (args.family === "leads_created") {
    const leads = await ctx.db
      .query("leads")
      .withIndex("by_organization_and_created", (q) =>
        q.eq("organizationId", organizationId).gte("createdAt", start).lt("createdAt", end)
      )
      .take(maxDocs + 1);
    if (leads.length > maxDocs) return TRUNCATED(leads.length);
    for (const lead of leads) acc.add("leads_created", leadSourceDim(lead.sourceId), lead.createdAt);
    return { rows: acc.list(), sourceDocs: leads.length, truncated: false };
  }

  if (args.family === "leads_closed") {
    const leads = await ctx.db
      .query("leads")
      .withIndex("by_organization_and_closed", (q) =>
        q.eq("organizationId", organizationId).gte("closedAt", start).lt("closedAt", end)
      )
      .take(maxDocs + 1);
    if (leads.length > maxDocs) return TRUNCATED(leads.length);
    for (const lead of leads) {
      const at = lead.closedAt!;
      if (lead.closedType === "won") {
        acc.add("leads_won", DIM_NONE, at);
        if (lead.value > 0) acc.add("won_value", lead.currency, at, lead.value);
      } else if (lead.closedType === "lost") {
        acc.add("leads_lost", DIM_NONE, at);
      }
    }
    return { rows: acc.list(), sourceDocs: leads.length, truncated: false };
  }

  if (args.family === "handoffs") {
    const handoffs = await ctx.db
      .query("handoffs")
      .withIndex("by_organization_and_created", (q) =>
        q.eq("organizationId", organizationId).gte("createdAt", start).lt("createdAt", end)
      )
      .take(maxDocs + 1);
    if (handoffs.length > maxDocs) return TRUNCATED(handoffs.length);
    for (const handoff of handoffs) acc.add("handoffs", handoff.origin ?? HANDOFF_DIM_UNKNOWN, handoff.createdAt);
    return { rows: acc.list(), sourceDocs: handoffs.length, truncated: false };
  }

  // ── messages ──
  const scanned = await ctx.db
    .query("messages")
    .withIndex("by_organization", (q) =>
      q.eq("organizationId", organizationId).gte("_creationTime", start).lt("_creationTime", end + LATE_ARRIVAL_MS)
    )
    .take(maxDocs + 1);
  if (scanned.length > maxDocs) return TRUNCATED(scanned.length);
  let sourceDocs = scanned.length;

  const byConversation = new Map<Id<"conversations">, Doc<"messages">[]>();
  for (const message of scanned) {
    if (message.createdAt < start || message.createdAt >= end) continue;
    if (!countsForMetrics(message)) continue;
    if (message.direction !== "inbound" && message.direction !== "outbound") continue;
    const list = byConversation.get(message.conversationId);
    if (list) list.push(message);
    else byConversation.set(message.conversationId, [message]);
  }

  for (const [conversationId, messages] of byConversation) {
    if (sourceDocs >= maxDocs) return TRUNCATED(sourceDocs);
    const conversation = await ctx.db.get(conversationId);
    sourceDocs++;
    if (!conversation || conversation.organizationId !== organizationId) continue;
    // Ordem de CHEGADA (como o incremento ao vivo processou), não a hora de envio: a resposta do
    // aparelho pode trazer hora do WhatsApp anterior à da mensagem do cliente que ela responde.
    messages.sort((a, b) => a._creationTime - b._creationTime);
    const channel = conversation.channel;

    if (conversation.kind === "group") {
      for (const message of messages) {
        if (message.direction === "inbound") acc.add("group_messages_in", channel, message.createdAt);
        else acc.add("group_messages_out", outboundDim(message.senderType, message.metadata), message.createdAt);
      }
      continue;
    }

    const offBusiness = isOffBusiness(conversation.contactRelation);
    const hasReply = messages.some(
      (m) => m.direction === "outbound" && isReplyDim(outboundDim(m.senderType, m.metadata))
    );
    let awaiting: number | undefined;
    if (!offBusiness && hasReply) {
      const before = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).lt("createdAt", start))
        .order("desc")
        .take(LOOKBACK_MESSAGES);
      sourceDocs += before.length;
      awaiting = awaitingFromHistory([...before].sort((a, b) => b._creationTime - a._creationTime));
    }

    let stamp: DayStamp | undefined;
    for (const message of messages) {
      const at = message.createdAt;
      if (message.direction === "inbound") {
        acc.add("messages_in", channel, at);
        if (message.contentType === "audio" || message.contentType === "image") acc.add("media_in", message.contentType, at);
        if (offBusiness) continue;
        const next = advanceDayStamp(stamp, args.day, "customer");
        if (next.stamp) stamp = next.stamp;
        for (const metric of next.bumps) acc.add(metric, DIM_NONE, at);
        if (awaiting === undefined) awaiting = at;
        continue;
      }
      const dim = outboundDim(message.senderType, message.metadata);
      acc.add("messages_out", dim, at);
      if (!isReplyDim(dim) || offBusiness) continue;
      if (awaiting !== undefined) {
        if (at >= awaiting) acc.add("reply_time", replyTimeDim(dim, at - awaiting), at);
        awaiting = undefined;
      }
      const next = advanceDayStamp(stamp, args.day, dim);
      if (next.stamp) stamp = next.stamp;
      for (const metric of next.bumps) acc.add(metric, DIM_NONE, at);
    }
  }
  return { rows: acc.list(), sourceDocs, truncated: false };
}

/**
 * Espera herdada: das mensagens ANTERIORES ao dia (da última a chegar para a primeira), o início da
 * sequência final de mensagens do cliente ainda sem resposta. Resposta de IA/pessoa encerra a busca.
 */
export function awaitingFromHistory(
  newestFirst: ReadonlyArray<Pick<Doc<"messages">, "direction" | "senderType" | "isInternal" | "metadata" | "createdAt">>
): number | undefined {
  let awaiting: number | undefined;
  for (const message of newestFirst) {
    if (!countsForMetrics(message)) continue;
    if (message.direction === "inbound") {
      awaiting = message.createdAt;
      continue;
    }
    if (message.direction === "outbound" && isReplyDim(outboundDim(message.senderType, message.metadata))) break;
  }
  return awaiting;
}
