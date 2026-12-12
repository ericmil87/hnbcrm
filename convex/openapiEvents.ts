// OpenAPI do feed de eventos e da sincronização incremental (frente M), mesclado em `openapiSpec.ts`. Montado como OBJETO
// a partir do catálogo único (`lib/webhookEvents.ts`): os `webhooks` da spec são os nomes do catálogo (os `appointment.*`
// da porta da agenda já vêm de `openapiScheduling.ts`, com o payload detalhado) e `updatedSince`/`since` entram nas listas existentes.
import {
  EVENT_FEED_DEFAULT_LIMIT,
  EVENT_FEED_MAX_LIMIT,
  EVENT_FEED_RETENTION_DAYS,
  WEBHOOK_EVENT_AREAS,
  WEBHOOK_EVENTS,
  type WebhookEventDef,
} from "./lib/webhookEvents";
import { SCHEDULING_WEBHOOK_EVENTS } from "./openapiScheduling";

type Json = Record<string, unknown>;

const resp = (name: "BadRequest" | "Unauthorized" | "Forbidden" | "InternalError") => ({ $ref: `#/components/responses/${name}` });
const q = (name: string, description: string, schema: Json = { type: "string" }) => ({ name, in: "query", required: false, description, schema });

export const EVENTS_TAG = {
  name: "Eventos",
  description:
    "Feed de eventos para puxar (os mesmos dos webhooks) e catálogo de nomes. O feed é desligado por padrão: um administrador liga em Configurações → Feed de eventos.",
};

const FEED_EVENT = {
  type: "object",
  properties: {
    id: { type: "string", description: "Id único do evento; o mesmo do cabeçalho X-HNBCRM-Event-Id da entrega por webhook" },
    type: { type: "string", description: "Nome do evento (catálogo)" },
    createdAt: { type: "number", description: "Instante do evento (ms)" },
    data: { type: "object", description: "O mesmo data do webhook, com telefone/e-mail mascarados" },
  },
};

export const EVENTS_PATHS: Record<string, Json> = {
  "/api/v1/events": {
    get: {
      tags: ["Eventos"],
      summary: "Puxar eventos",
      operationId: "pollEvents",
      description: `Eventos da organização em ordem crescente, a partir de um cursor. Guarde SEMPRE o nextCursor (ele avança mesmo sem eventos do seu tipo) e passe em after na próxima chamada; hasMore = chame de novo já, senão consulte a cada 15–30 s. after=now começa do momento atual. O cursor nunca pula nem repete evento, mesmo com vários no mesmo milissegundo. Os eventos aparecem ~5 s depois de acontecer e ficam ${EVENT_FEED_RETENTION_DAYS} dias. Desligado na organização = 409 event_feed_disabled. Só API key válida na rota; cada evento exige a permissão da ÁREA dele (filtrado no servidor; tipo pedido sem permissão = 403). Chave de membro restrito à própria carteira = 403 (use updatedSince nas listas). message.status_updated e group.message.received são só webhook. O data nunca traz textos livres, nomes de quem escreveu nem e-mails; telefone vem com 4 dígitos e edições só com changedFields: busque o detalhe pela API com o id.`,
      parameters: [
        q("after", "nextCursor da resposta anterior, ou now. Ausente = desde o evento mais antigo guardado"),
        q("types", "Nomes separados por vírgula (GET /api/v1/events/types). Nome desconhecido = 400 com sugestão"),
        q("limit", `Eventos por chamada (padrão ${EVENT_FEED_DEFAULT_LIMIT}, máximo ${EVENT_FEED_MAX_LIMIT})`, { type: "integer", default: EVENT_FEED_DEFAULT_LIMIT, maximum: EVENT_FEED_MAX_LIMIT }),
      ],
      responses: {
        "200": {
          description: "Página de eventos",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  events: { type: "array", items: FEED_EVENT },
                  nextCursor: { type: "string", description: "Cursor opaco: passe em after na próxima chamada" },
                  hasMore: { type: "boolean" },
                },
              },
            },
          },
        },
        "400": resp("BadRequest"),
        "401": resp("Unauthorized"),
        "403": resp("Forbidden"),
        "409": {
          description: "Feed desligado nesta organização (code event_feed_disabled)",
          content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, code: { type: "string", example: "event_feed_disabled" } } } } },
        },
        "500": resp("InternalError"),
      },
    },
  },
  "/api/v1/events/types": {
    get: {
      tags: ["Eventos"],
      summary: "Catálogo de eventos",
      operationId: "listEventTypes",
      description: "Todos os nomes de evento (webhooks e feed) com área, descrição, piiFields, feed (false = só webhook), optIn (true = só chega ao webhook que lista o nome; \"*\" não inclui) e readable (a chave lê no feed). Só API key válida.",
      responses: {
        "200": {
          description: "Catálogo",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  events: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        name: { type: "string" },
                        area: { type: "string", enum: Object.keys(WEBHOOK_EVENT_AREAS) },
                        areaLabel: { type: "string" },
                        description: { type: "string" },
                        descriptionEn: { type: "string" },
                        piiFields: { type: "array", items: { type: "string" } },
                        feed: { type: "boolean" },
                        optIn: { type: "boolean" },
                        readable: { type: "boolean" },
                        note: { type: "string" },
                      },
                    },
                  },
                  total: { type: "integer" },
                  retentionDays: { type: "integer" },
                },
              },
            },
          },
        },
        "401": resp("Unauthorized"),
        "500": resp("InternalError"),
      },
    },
  },
};

/** `webhooks` da spec para todo o catálogo, exceto os da porta da agenda (já em `openapiScheduling.ts`, com o payload). */
export const CATALOG_WEBHOOKS: Record<string, Json> = Object.fromEntries(
  WEBHOOK_EVENTS.filter((e) => !SCHEDULING_WEBHOOK_EVENTS.includes(e.name)).map((e) => {
    const def = e as WebhookEventDef;
    const pii = def.piiFields.length > 0 ? ` Telefone completo em ${def.piiFields.join(", ")} (mascarado com redactPii e no feed).` : "";
    const subscribe = def.optIn
      ? `Opt-in (alto volume): só chega ao webhook que lista "${def.name}" pelo nome; "*" não inclui.`
      : `Assine em Configurações > Webhooks com este nome em events, ou com "*".`;
    return [
      def.name,
      {
        post: {
          tags: [WEBHOOK_EVENT_AREAS[def.area].label],
          summary: `${def.name}: ${def.description}`,
          description: `${def.descriptionEn}.${pii} ${subscribe} Corpo { id, event, timestamp, data } (id = X-HNBCRM-Event-Id = id no feed). Cabeçalhos: X-HNBCRM-Event, X-HNBCRM-Event-Id, X-HNBCRM-Delivery-Id, X-HNBCRM-Timestamp, X-HNBCRM-Signature (v1= HMAC-SHA256 de "timestamp.corpo"); legados X-Webhook-Event e X-Webhook-Signature. Com "Mascarar dados pessoais" (redactPii): sem textos livres, nomes e e-mails, telefone com 4 dígitos, changedFields no lugar de changes/previous.`,
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { id: { type: "string" }, event: { type: "string", const: def.name }, timestamp: { type: "number" }, data: { type: "object" } } },
              },
            },
          },
          responses: { "200": { description: "Recebido" } },
        },
      },
    ];
  })
);

const UPDATED_SINCE = q(
  "updatedSince",
  "Sincronização incremental: só os registros alterados desde este instante (ms ou ISO 8601; ISO sem fuso = fuso da organização; data sozinha = 00:00 do dia no fuso da organização), em ordem crescente de updatedAt, crus (sem junções), com nextCursor/hasMore e syncedUntil (hora do servidor menos 10 s). Use syncedUntil como o próximo updatedSince quando hasMore for false. Não combina com os outros filtros (400). Entrega ao menos uma vez: deduplique por _id."
);

/** Acrescenta os parâmetros da sincronização às listas existentes (sem reescrever o texto da spec base). */
export function addSyncParams(paths: Record<string, any>): void {
  for (const p of ["/api/v1/leads", "/api/v1/contacts", "/api/v1/conversations", "/api/v1/tasks"]) {
    const op = paths[p]?.get;
    if (op) op.parameters = [...(op.parameters ?? []), UPDATED_SINCE];
  }
  const handoffs = paths["/api/v1/handoffs"]?.get;
  if (handoffs) {
    handoffs.parameters = [
      ...(handoffs.parameters ?? []),
      q("conversationId", "Só os repasses desta conversa"),
      q("leadId", "Só os repasses deste lead"),
      q("since", "Repasses criados OU resolvidos desde este instante (ms ou ISO 8601; data sozinha = 00:00), em ordem crescente da mudança; a resposta traz syncedUntil para a próxima chamada. conversationId/leadId malformado = 400"),
    ];
  }
}
