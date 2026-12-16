/**
 * Item ZUMBI da `aiReplyQueue`: ficou `processing` (ou `pending`) sem ninguém
 * para terminá-lo.
 *
 * Como nasce: a action do turno (`attendant.internalProcessQueueItem`,
 * `groupAgent.internalProcessGroupTurn`) marca o item `processing` no claim e só
 * o fecha numa mutation posterior. Se a action morre no meio (limite de 10 min,
 * falta de memória, queda da infraestrutura, deploy/restore durante a run, ou
 * uma falha dentro do próprio `catch`), nada mais toca o item. O lock da
 * conversa vence sozinho pelo lease; o item não tinha prazo. O `pending` órfão
 * nasce do mesmo jeito: a mutation regrava `nextAttemptAt` e a action morre
 * antes do `scheduler.runAfter` (ou um restore de backup, que não traz funções
 * agendadas).
 *
 * Efeito (medido em PROD, 14/12/2026): um item `processing` de 81 dias fazia o
 * enqueue devolver "em processamento" para TODO inbound seguinte da conversa:
 * sem item, sem motivo, sem resposta. O mesmo item fazia "pedir sugestão"
 * lançar "A IA já está preparando uma resposta" e o follow-up adiar por
 * `fila_ocupada`.
 *
 * Regra única de "morto" (este arquivo é a fonte): quem pergunta "há item em
 * voo?" passa por `findLiveQueueItem`, que fecha o zumbi e segue.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { releaseFollowUpFromQueue } from "./followUpOps";

/**
 * `processing` sem movimento há mais que isto = tratado como morto. O claim é a
 * ÚLTIMA escrita no item antes do fechamento e um turno normal dura segundos
 * (o lease do lock é de 3 min). O prazo NÃO depende do limite de execução da
 * plataforma (hoje 10 min em action Node, 30 min no runtime Convex): se uma run
 * lenta ainda estiver viva depois dele, o fechamento dela é recusado por
 * `queueItemClaimLost` e nada sai em dobro.
 */
export const QUEUE_PROCESSING_DEAD_MS = 12 * 60 * 1000;
/**
 * `pending` cujo `nextAttemptAt` passou há mais que isto = perdeu o
 * agendamento. As esperas legítimas (debounce, mídia até 11 min, pacing, lock,
 * backoff de 2 min) sempre regravam `nextAttemptAt` para o futuro.
 */
export const QUEUE_PENDING_LOST_MS = 30 * 60 * 1000;
/** Motivo gravado no item fechado (chip "IA em espera"; `AI_STATE_REASON_CODES`). */
export const QUEUE_ZOMBIE_REASON = "execucao_interrompida";
/**
 * Motivo entregue ao follow-up preso ao item: código que o follow-up JÁ conhece
 * (vira `needs_human`, tarefa de gente). Nada foi enviado: o commit que envia é
 * o mesmo que tira o item de `processing`.
 */
const FOLLOW_UP_RELEASE_REASON = "falha_tecnica";

type QueueItem = Doc<"aiReplyQueue">;

/** Desde quando o item está parado (para idade e relatórios). */
export function queueItemStuckSince(item: Pick<QueueItem, "status" | "updatedAt" | "nextAttemptAt">): number {
  return item.status === "pending" ? item.nextAttemptAt : item.updatedAt;
}

/** O item está morto? Só `processing`/`pending` podem estar. */
export function isDeadQueueItem(
  item: Pick<QueueItem, "status" | "updatedAt" | "nextAttemptAt">,
  now: number
): boolean {
  if (item.status === "processing") return now - item.updatedAt > QUEUE_PROCESSING_DEAD_MS;
  if (item.status === "pending") return now - item.nextAttemptAt > QUEUE_PENDING_LOST_MS;
  return false;
}

/**
 * A run perdeu o item? Todo fechamento feito pela action do turno (os commits
 * que enviam ou gravam rascunho e o registro de falha) confere isto ANTES de
 * escrever: um item que já saiu de `processing` foi fechado por outro caminho
 * (zumbi fechado pelo enqueue ou pelo watchdog, cascata do lead), e o cliente
 * pode já ter sido reenfileirado. Sem a conferência, a run antiga que
 * terminasse depois enviaria a resposta dela e a run nova, outra.
 */
export function queueItemClaimLost(item: Pick<QueueItem, "status"> | null): boolean {
  return item?.status !== "processing";
}

/**
 * Fecha um zumbi: `skipped` + motivo, solta o follow-up preso a ele e encerra
 * a `agentRuns` órfã. Não reenfileira nada. NÃO toca o lock da conversa, nem o
 * vencido: `ownsAiTurnLock` só compara o `runId`, então o lock vencido pode ser
 * de uma run VIVA de outro item (coach/devolução que passou do lease), e
 * apagá-lo faria o commit dela cair em `lock_perdido`. O lock do zumbi já não
 * segura ninguém: o claim ignora lock vencido. Idempotente: relê o item.
 */
export async function closeDeadQueueItem(ctx: MutationCtx, itemId: Id<"aiReplyQueue">, now: number): Promise<boolean> {
  const item = await ctx.db.get(itemId);
  if (!item || !isDeadQueueItem(item, now)) return false;
  await ctx.db.patch(item._id, { status: "skipped", error: QUEUE_ZOMBIE_REASON, updatedAt: now });
  await releaseFollowUpFromQueue(ctx, item, FOLLOW_UP_RELEASE_REASON);
  if (item.status === "processing") {
    // A run da action morta ficou `running` (a retenção nunca apaga `running`):
    // encerra a que o claim deste item abriu (mesma transação = mesmo instante).
    const runs = await ctx.db
      .query("agentRuns")
      .withIndex("by_conversation", (q) => q.eq("conversationId", item.conversationId))
      .order("desc")
      .take(20);
    const orphan = runs.find((r) => r.status === "running" && r.startedAt === item.updatedAt);
    if (orphan) {
      await ctx.db.patch(orphan._id, { status: "error", error: QUEUE_ZOMBIE_REASON, finishedAt: now });
    }
  }
  return true;
}

/**
 * Item VIVO da conversa naquele status, fechando os mortos que encontrar no
 * caminho. É a única forma de perguntar "há turno em voo?" antes de recusar um
 * pedido ou descartar um inbound. Limitado a 5 itens por chamada (uma conversa
 * tem no máximo um item em voo; mais que isso só com zumbis acumulados, e o
 * watchdog cuida do resto).
 */
export async function findLiveQueueItem(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  status: "pending" | "processing",
  now: number
): Promise<QueueItem | null> {
  const items = await ctx.db
    .query("aiReplyQueue")
    .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId).eq("status", status))
    .take(5);
  for (const item of items) {
    if (!isDeadQueueItem(item, now)) return item;
    await closeDeadQueueItem(ctx, item._id, now);
  }
  return null;
}
