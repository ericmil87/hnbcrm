import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import type { CardQueryClient } from "@/components/cards/CardDataProvider";
import { stableStringify } from "@/lib/queryKey";
import { api } from "../../convex/_generated/api";
import type { CardMetric } from "../../convex/lib/widgetCatalog";

/**
 * Leitura em lote dos recortes de Relatórios. Cada cartão continua pedindo o SEU recorte (`reports.getLeadSplit`);
 * os pedidos feitos quase juntos (`SPLIT_BATCH_WAIT_MS`), com a mesma conta, o mesmo `now` e os mesmos filtros, viajam juntos em
 * `reports.getLeadSplits`, que lê os leads do período uma vez. O número de cada cartão é o da consulta individual.
 *
 * Um lote = UMA leitura de leads: os recortes do mesmo período que leem os leads criados vão juntos, os que leem os
 * fechados em outro lote, e os contadores diários em outro. Assim cada execução lê o período com o orçamento inteiro, como
 * a consulta individual lia, e os recortes que dividem a mesma leitura (os únicos que o lote barateia) continuam juntos.
 */
type SplitArgs = FunctionArgs<typeof api.reports.getLeadSplit>;
type Split = FunctionReturnType<typeof api.reports.getLeadSplit>;
type Pending = { args: SplitArgs; resolve: (data: Split) => void; reject: (error: unknown) => void };

/**
 * O lote sai quando passa este tempo sem pedido novo (os cartões são carregados aos poucos e pedem em ondas), e
 * nunca depois de `SPLIT_BATCH_MAX_WAIT_MS` do primeiro. É atraso puro para o cartão que pediu sozinho: por isso curto.
 */
export const SPLIT_BATCH_WAIT_MS = 40;
export const SPLIT_BATCH_MAX_WAIT_MS = 200;
/** O mesmo teto do servidor (`SPLIT_BATCH_MAX`). */
export const SPLIT_BATCH_MAX = 24;

const LEAD_METRICS: readonly CardMetric[] = ["new_leads", "sales", "sales_value", "sales_conversion", "lost_leads"];
/** Conta leads (e não os contadores diários da conta). */
export const isLeadMetric = (metric: CardMetric) => LEAD_METRICS.includes(metric);

type Queue = { groups: Map<string, Pending[]>; since: number; timer: ReturnType<typeof setTimeout> | undefined };
/** O que o recorte lê no servidor (`readsCreated` de `convex/lib/leadSplit.ts`). */
const readOf = (metric: CardMetric) => (!isLeadMetric(metric) ? "counters" : metric === "new_leads" || metric === "sales_conversion" ? "created" : "closed");

const queues = new WeakMap<CardQueryClient, Queue>();

/** Servidor publicado antes do lote: vale a consulta de sempre. */
const batchMissing = (error: unknown) => error instanceof Error && /Could not find public function/i.test(error.message);

function sendOne(client: CardQueryClient, { args, resolve, reject }: Pending) {
  client.query(api.reports.getLeadSplit, args).then(resolve, reject);
}

async function send(client: CardQueryClient, group: Pending[]) {
  if (group.length === 1) return sendOne(client, group[0]);
  const { organizationId, now, boardId, memberId, sourceId } = group[0].args;
  const requests = group.map(({ args: { metric, splitBy, fromDay, toDay, fieldKey, asOf } }) => ({
    fromDay,
    toDay,
    metric,
    splitBy,
    ...(fieldKey === undefined ? {} : { fieldKey }),
    ...(asOf === undefined ? {} : { asOf }),
  }));
  const filters = { ...(boardId ? { boardId } : {}), ...(memberId ? { memberId } : {}), ...(sourceId ? { sourceId } : {}) };
  try {
    const results = await client.query(api.reports.getLeadSplits, { organizationId, now, ...filters, requests });
    group.forEach((pending, i) => {
      const result = results[i];
      if (result?.ok) pending.resolve(result.data);
      // A recusa de um recorte chega como a da consulta individual.
      else pending.reject(new ConvexError(result?.error ?? ""));
    });
  } catch (error) {
    if (batchMissing(error)) group.forEach((pending) => sendOne(client, pending));
    else group.forEach((pending) => pending.reject(error));
  }
}

function flush(client: CardQueryClient, queue: Queue) {
  if (queues.get(client) === queue) queues.delete(client);
  for (const group of queue.groups.values()) {
    for (let i = 0; i < group.length; i += SPLIT_BATCH_MAX) void send(client, group.slice(i, i + SPLIT_BATCH_MAX));
  }
}

/** `reports.getLeadSplit`, junto com os outros recortes pedidos agora. */
export function loadLeadSplit(client: CardQueryClient, args: SplitArgs): Promise<Split> {
  return new Promise<Split>((resolve, reject) => {
    const queue: Queue = queues.get(client) ?? { groups: new Map(), since: Date.now(), timer: undefined };
    queues.set(client, queue);
    const { organizationId, now, boardId, memberId, sourceId, metric, fromDay, toDay } = args;
    const key = stableStringify({ organizationId, now, boardId, memberId, sourceId, fromDay, toDay, reads: readOf(metric) });
    queue.groups.set(key, [...(queue.groups.get(key) ?? []), { args, resolve, reject }]);
    clearTimeout(queue.timer);
    const wait = Math.min(SPLIT_BATCH_WAIT_MS, Math.max(0, queue.since + SPLIT_BATCH_MAX_WAIT_MS - Date.now()));
    queue.timer = setTimeout(() => flush(client, queue), wait);
  });
}
