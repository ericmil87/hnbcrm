/**
 * Porta única de agendamento de webhooks (perf Convex I/O, onda 2).
 *
 * Antes, toda mutation com side effect agendava
 * `internal.nodeActions.triggerWebhooks` incondicionalmente — e na maioria das
 * orgs (sem webhook nenhum) isso custava 1 job em `_scheduled_functions`, 1
 * execução de action Node e 1 runQuery por evento, para nada.
 *
 * Agora o gate acontece NA MUTATION, com uma consulta indexada direta (sem
 * flag/contador denormalizado — nada a manter em sincronia): org sem webhook
 * lê 0 documentos e não agenda nada. Quem casa agenda a MUTATION
 * `webhookTrigger.internalEnqueueEvent`, que refiltra com o MESMO predicado
 * (`webhookMatches`) — o webhook pode ser desativado entre o agendamento e a
 * execução — e grava as entregas na fila. `nodeActions.triggerWebhooks`
 * continua existindo só como shim para jobs antigos já agendados.
 *
 * Teste de build `webhookDispatchPort.test.ts` quebra se alguém agendar
 * `triggerWebhooks` ou `internalEnqueueEvent` fora desta porta.
 */
import type { GenericDatabaseReader, GenericDatabaseWriter, Scheduler } from "convex/server";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { isFeedEvent, isOptInEvent, newEventId, redactEventPayload, type WebhookEventName } from "./webhookEvents";

/**
 * Teto de webhooks lidos por org — o MESMO do enfileiramento, para o gate nunca
 * descartar um evento que o enfileiramento entregaria (org com mais webhooks que
 * isso já era truncada antes).
 */
export const WEBHOOK_SCAN_LIMIT = 100;

/**
 * Predicado único: webhook ativo inscrito no evento pelo nome, ou em `"*"` quando o evento NÃO é opt-in
 * (`message.status_updated` só chega a quem o lista pelo nome: volume alto).
 */
export function webhookMatches(
  w: Pick<Doc<"webhooks">, "isActive" | "events">,
  event: string
): boolean {
  return w.isActive && (w.events.includes(event) || (w.events.includes("*") && !isOptInEvent(event)));
}

/**
 * Memo POR TRANSAÇÃO da lista de webhooks da org: uma mutation que emite N
 * eventos na mesma org (ex.: mensagem + lead + conversa) lê `webhooks` uma vez
 * só. A chave é o objeto `ctx.db` — único por execução de função, então o memo
 * morre com a transação (WeakMap) e nunca vaza entre transações. Seguro porque
 * nenhum caminho de emissão de evento escreve em `webhooks` na mesma transação
 * (o CRUD de `webhooks.ts` não emite eventos pela porta); se um dia escrever,
 * o memo serviria uma lista velha dentro daquela transação.
 */
const webhooksByDb = new WeakMap<object, Map<string, Doc<"webhooks">[]>>();

async function orgWebhooks(
  db: GenericDatabaseReader<DataModel>,
  organizationId: Id<"organizations">
): Promise<Doc<"webhooks">[]> {
  let perOrg = webhooksByDb.get(db);
  if (!perOrg) {
    perOrg = new Map();
    webhooksByDb.set(db, perOrg);
  }
  const cached = perOrg.get(organizationId);
  if (cached) return cached;
  const rows = await db
    .query("webhooks")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(WEBHOOK_SCAN_LIMIT);
  perOrg.set(organizationId, rows);
  return rows;
}

/**
 * Feed de eventos ligado na org? (`eventFeedSettings`, 1 linha por org; ausente = desligado). Mesmo memo por
 * transação dos webhooks: custo do feed desligado = UMA leitura de índice por transação (0 documentos), não importa
 * quantos eventos ela emita, e nenhuma escrita. Eventos só de webhook (`feed: false`) nem fazem essa leitura.
 */
const feedByDb = new WeakMap<object, Map<string, boolean>>();

async function orgFeedEnabled(
  db: GenericDatabaseReader<DataModel>,
  organizationId: Id<"organizations">
): Promise<boolean> {
  let perOrg = feedByDb.get(db);
  if (!perOrg) {
    perOrg = new Map();
    feedByDb.set(db, perOrg);
  }
  const cached = perOrg.get(organizationId);
  if (cached !== undefined) return cached;
  const row = await db
    .query("eventFeedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
  const enabled = row?.enabled === true;
  perOrg.set(organizationId, enabled);
  return enabled;
}

/**
 * Porta ÚNICA de eventos. Decide, numa transação, os dois destinos do evento:
 *  - webhook: agenda `webhookTrigger.internalEnqueueEvent` SÓ se a org tiver ao menos um webhook ativo que case com ele;
 *  - feed: grava a linha em `eventFeed` SÓ se a org ligou o feed (e o evento não é de volume alto).
 * Custo por transação, com memo por `ctx.db`: no máximo uma leitura de índice em `webhooks` e uma em
 * `eventFeedSettings` (esta só para eventos que vão ao feed), não importa quantos eventos ela emita. Org sem webhook e
 * sem feed: nada agendado, nada gravado.
 *
 * O id do evento (`newEventId`) nasce AQUI, uma vez, e vai aos dois destinos: a linha do feed (`eventId`) e o
 * argumento `eventId` do enfileiramento (campo `id` do corpo e cabeçalho `X-HNBCRM-Event-Id`). A porta NÃO lê
 * `webhookDeliveryState` (ficaria no conjunto de leitura de toda mutation que emite): isso é do enfileiramento.
 *
 * `event` é `WebhookEventName`: nome fora do catálogo (`lib/webhookEvents.ts`) não compila.
 * Devolve `true` quando agendou a entrega de webhook (o feed não conta).
 */
export async function scheduleWebhookEvent(
  ctx: { db: GenericDatabaseWriter<DataModel>; scheduler: Scheduler },
  args: { organizationId: Id<"organizations">; event: WebhookEventName; payload: unknown }
): Promise<boolean> {
  const webhooks = await orgWebhooks(ctx.db, args.organizationId);
  const deliver = webhooks.some((w) => webhookMatches(w, args.event));
  const feed = isFeedEvent(args.event) && (await orgFeedEnabled(ctx.db, args.organizationId));
  if (!deliver && !feed) return false;
  const now = Date.now();
  const eventId = newEventId(now);
  if (feed) {
    await ctx.db.insert("eventFeed", {
      organizationId: args.organizationId,
      eventId,
      event: args.event,
      // Política do feed: sempre `redactEventPayload` (sem texto livre, sem e-mail, telefone mascarado).
      payload: redactEventPayload(args.event, args.payload),
      createdAt: now,
    });
  }
  if (!deliver) return false;
  // Enfileira por MUTATION (não por action): a fila é transacional. `internalEnqueueEvent` refiltra com o mesmo
  // `webhookMatches`, separa mascarados/completos (`redactPii`) e grava o corpo com ESTE `eventId`.
  await ctx.scheduler.runAfter(0, internal.webhookTrigger.internalEnqueueEvent, {
    organizationId: args.organizationId,
    event: args.event,
    payload: args.payload,
    eventId,
  });
  return true;
}
