// OpenAPI 3.1.0 specification for the ClawCRM REST API
// Served at /api/v1/openapi.json
import { SCHEDULING_PATHS, SCHEDULING_SCHEMAS, SCHEDULING_TAG, SCHEDULING_WEBHOOKS } from "./openapiScheduling";
import { CATALOG_ITEMS_PATHS, CATALOG_ITEMS_SCHEMAS, CATALOG_ITEMS_TAG } from "./openapiCatalog";
import { CATALOG_WEBHOOKS, EVENTS_PATHS, EVENTS_TAG, addSyncParams } from "./openapiEvents";

const OPENAPI_BASE = `{
  "openapi": "3.1.0",
  "info": {
    "title": "ClawCRM API",
    "description": "API REST do ClawCRM — CRM multi-tenant com colaboração entre humanos e agentes de IA. Todos os endpoints requerem autenticação via header X-API-Key. Desde a v0.47 TODA rota também exige uma permissão mínima na chave (categoria + nível, indicados na descrição de cada operação): a chave recebe 403 com o corpo {\\\"error\\\": \\\"Permissão insuficiente\\\", \\\"code\\\": 403} quando não a tem. O nível de cada rota espelha a função equivalente do app — as permissões da chave vêm da própria chave, do membro vinculado ou do padrão do papel (admin, manager, agent, ai). Desde 12/2026 valem as EFETIVAS: interseção chave ∩ membro (a chave nunca pode mais do que o membro; sem permissões próprias = as do membro). GET /api/v1/me mostra as permissões efetivas, o actsAs da chave (agent ou person) e a política de agenda.",
    "version": "1.0.0",
    "contact": {
      "name": "ClawCRM"
    }
  },
  "servers": [
    {
      "url": "/",
      "description": "Servidor atual"
    }
  ],
  "security": [
    {
      "ApiKeyAuth": []
    }
  ],
  "tags": [
    { "name": "Leads", "description": "Gerenciamento de leads no pipeline de vendas" },
    { "name": "Contatos", "description": "Gerenciamento de contatos e enriquecimento de dados" },
    { "name": "Conversas", "description": "Conversas multicanal e mensagens" },
    { "name": "Handoffs", "description": "Transferências entre agentes IA e humanos" },
    { "name": "Referência", "description": "Dados de referência: boards, membros e campos" },
    { "name": "Atividades", "description": "Timeline de atividades nos leads" },
    { "name": "Dashboard", "description": "Estatísticas e métricas do dashboard" },
    { "name": "Tarefas", "description": "Gerenciamento de tarefas e lembretes do CRM" },
    { "name": "Fontes", "description": "Fontes de captação de leads" },
    { "name": "Auditoria", "description": "Logs de auditoria" },
    { "name": "Calendario", "description": "Eventos do calendário" },
    { "name": "Dados", "description": "Exportação e importação de dados da organização — exige permissão settings: manage na chave de API" }
  ],
  "paths": {
    "/api/v1/inbound/lead": {
      "post": {
        "tags": ["Leads"],
        "summary": "Criar lead via captura universal",
        "description": "A resposta traz phoneNotSaved: true quando o telefone enviado NÃO foi gravado no contato (ele fica numa nota no lead). Cria um novo lead com contato e mensagem opcionais. O telefone do contato é normalizado para dígitos E.164 sem o sinal de mais (números sem código do país recebem o DDI padrão da organização — Brasil +55 se não configurado; + ou 00 sempre vencem: +55 (11) 98765-4321 → 5511987654321) e gravado em phone e whatsappNumber; contato existente com o mesmo número ou e-mail é reaproveitado. sourceId precisa ser da organização da chave (senão 400). Regras de roteamento por tag da organização escolhem board/estágio (a primeira tag que casar vence; sem regra = board padrão ativo). Boas-vindas automáticas pelo WhatsApp (opt-in por organização): com telefone e uma das tags de consentimento configuradas, UMA mensagem sai do número configurado (nunca duas vezes para o mesmo contato, nunca para opt-out; falha de entrega abre repasse humano) e o lead ganha a tag contato:iniciado. Para criar lead interno sem nada disso, use POST /api/v1/leads/create. Aceita Idempotency-Key. Quando a boas-vindas se aplica ou channel = whatsapp, message vira NOTA INTERNA («Formulário do site: …») na conversa do WhatsApp — nunca é enviada ao cliente. Requer permissão leads: edit_own na chave de API.",
        "operationId": "createInboundLead",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                  "title": { "type": "string", "description": "Título do lead" },
                  "contact": {
                    "type": "object",
                    "description": "Dados do contato associado",
                    "properties": {
                      "email": { "type": "string", "format": "email", "description": "Email do contato" },
                      "phone": { "type": "string", "description": "Telefone do contato" },
                      "firstName": { "type": "string", "description": "Primeiro nome" },
                      "lastName": { "type": "string", "description": "Sobrenome" },
                      "company": { "type": "string", "description": "Empresa" }
                    }
                  },
                  "message": { "type": "string", "description": "Mensagem que a pessoa escreveu no formulário. Com boas-vindas aplicável ou channel=whatsapp vira nota interna; senão (legado) é registrada numa conversa do canal informado" },
                  "channel": { "type": "string", "enum": ["whatsapp", "telegram", "email", "webchat", "internal", "instagram", "messenger"], "default": "webchat", "description": "Canal da conversa" },
                  "value": { "type": "number", "default": 0, "description": "Valor monetário do lead" },
                  "currency": { "type": "string", "description": "Código da moeda (ex: BRL)" },
                  "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"], "default": "medium", "description": "Prioridade do lead" },
                  "temperature": { "type": "string", "enum": ["cold", "warm", "hot"], "default": "cold", "description": "Temperatura do lead" },
                  "sourceId": { "type": "string", "description": "ID da fonte de captação — precisa ser da organização da chave (senão 400)" },
                  "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags de categorização — também acionam o roteamento por tag e a boas-vindas do WhatsApp" },
                  "customFields": { "type": "object", "additionalProperties": true, "description": "Campos personalizados" },
                  "utm_source": { "type": "string", "maxLength": 200, "description": "UTM source da landing page. Gravado em leads.attribution (primeiro toque)" },
                  "utm_medium": { "type": "string", "maxLength": 200, "description": "UTM medium" },
                  "utm_campaign": { "type": "string", "maxLength": 200, "description": "UTM campaign — também vira campaignKey normalizado (mesma regra do investimento em mídia)" },
                  "utm_term": { "type": "string", "maxLength": 200, "description": "UTM term" },
                  "utm_content": { "type": "string", "maxLength": 200, "description": "UTM content" },
                  "gclid": { "type": "string", "maxLength": 200, "description": "Google Click ID" },
                  "fbclid": { "type": "string", "maxLength": 200, "description": "Facebook/Meta Click ID" },
                  "fbc": { "type": "string", "maxLength": 200, "description": "Cookie _fbc da Meta" },
                  "trackingCode": { "type": "string", "maxLength": 200, "description": "Código de rastreio livre" },
                  "landingUrl": { "type": "string", "maxLength": 2048, "description": "URL da página de entrada (guardada só como origem + caminho, sem query/hash)" },
                  "referrer": { "type": "string", "maxLength": 2048, "description": "Referrer da página de entrada (guardado só como origem + caminho)" },
                  "attribution": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Alternativa: as mesmas chaves em camelCase (utmSource, gclid, landingUrl…). Chaves planas vencem" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Lead criado com sucesso. Campos de atribuição são gravados como primeiro toque (só preenche vazios); textos > 200 caracteres são cortados e listados em attributionTruncated; a resposta traz attributionSaved",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "leadId": { "type": "string", "description": "ID do lead criado" },
                    "contactId": { "type": "string", "description": "ID do contato associado" },
                    "boardId": { "type": "string", "description": "Board onde o lead entrou" },
                    "stageId": { "type": "string", "description": "Estágio onde o lead entrou" },
                    "routedByTag": { "type": "string", "description": "Tag da regra de roteamento aplicada (ausente = board padrão)" },
                    "conversationId": { "type": "string", "description": "Conversa criada (nota do formulário e/ou boas-vindas)" },
                    "attributionSaved": { "type": "boolean", "description": "true quando UTM/click ids foram gravados em leads.attribution" },
                    "attributionTruncated": { "type": "array", "items": { "type": "string" }, "description": "Campos de atribuição cortados por tamanho (ausente = nenhum)" },
                    "welcomeQueued": { "type": "boolean", "description": "true quando a boas-vindas do WhatsApp foi enfileirada para envio" },
                    "welcomeSkippedReason": { "type": "string", "description": "Por que a boas-vindas aplicável não saiu (desligado, sem_telefone, sem_tag_exigida, opt_out, canal_inativo, canal_invalido, canal_desconectado, ja_contatado, mensagem_vazia, numero_sem_whatsapp, erro)" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads": {
      "get": {
        "tags": ["Leads"],
        "summary": "Listar leads",
        "description": "Retorna a lista de leads da organização com filtros opcionais. Requer permissão leads: view_own na chave de API.",
        "operationId": "listLeads",
        "parameters": [
          { "name": "boardId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por board (pipeline)" },
          { "name": "stageId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por estágio" },
          { "name": "assignedTo", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por membro responsável" },
          { "name": "contactId", "in": "query", "schema": { "type": "string" }, "description": "Só os leads deste contato" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200, "maximum": 500 }, "description": "Limite de resultados (inválido = 400)" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" },
          { "name": "noTeamContactForDays", "in": "query", "schema": { "type": "integer", "minimum": 1, "maximum": 365 }, "description": "Só leads ativos, em etapas abertas (ganho/perda ficam de fora), sem nenhuma mensagem da equipe (pessoa ou IA) há pelo menos N dias, incluindo clientes que escreveram e nunca foram respondidos; lead sem nenhuma mensagem não entra. Exige boardId ou stageId. Devolve uma única página com teto (50 por etapa, 200 no total): sem cursor, hasMore sempre false, e truncated: true (com truncatedStageIds) quando houve corte. Não combina com cursor, updatedSince, assignedTo nem contactId (400). N fora de 1..365 ou não inteiro = 400. A conta usa a hora cheia do servidor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de leads",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "leads": { "type": "array", "items": { "$ref": "#/components/schemas/Lead" } },
                    "nextCursor": { "type": "string", "nullable": true, "description": "Cursor para a próxima página (null se não houver mais)" },
                    "hasMore": { "type": "boolean", "description": "Indica se há mais resultados" },
                    "truncated": { "type": "boolean", "description": "Só com noTeamContactForDays: houve corte (teto por etapa/total ou janela da carteira)" },
                    "truncatedStageIds": { "type": "array", "items": { "type": "string" }, "description": "Só com noTeamContactForDays: etapas em que houve corte" },
                    "readCapped": { "type": "boolean", "description": "Só com noTeamContactForDays: a leitura em si não cobriu tudo (membro de carteira que bateu no teto de leitura, ou funil com mais de 50 etapas / 30 abertas), então pode haver lead atrasado nunca lido. Não acende com o corte de 50 por etapa nem de 200 no total (esses só acendem truncated)" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/get": {
      "get": {
        "tags": ["Leads"],
        "summary": "Obter lead",
        "description": "Retorna os dados de um lead específico pelo ID. Requer permissão leads: view_own na chave de API.",
        "operationId": "getLead",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do lead" }
        ],
        "responses": {
          "200": {
            "description": "Dados do lead",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "lead": { "$ref": "#/components/schemas/Lead" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/update": {
      "post": {
        "tags": ["Leads"],
        "summary": "Atualizar lead",
        "description": "Atualiza os campos de um lead existente. Requer permissão leads: edit_own na chave de API. Com edit_own, escreve nos PRÓPRIOS registros (lead sem responsável ou atribuído ao membro da chave); no de outro membro = 403, salvo papéis cujo padrão já é edit_own (agent, ai), que seguem editando os de colegas. edit_all escreve em todos.",
        "operationId": "updateLead",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["leadId"],
                "properties": {
                  "leadId": { "type": "string", "description": "ID do lead" },
                  "title": { "type": "string", "description": "Novo título" },
                  "value": { "type": "number", "description": "Novo valor monetário" },
                  "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"], "description": "Nova prioridade" },
                  "temperature": { "type": "string", "enum": ["cold", "warm", "hot"], "description": "Nova temperatura" },
                  "tags": { "type": "array", "items": { "type": "string" }, "description": "Novas tags" },
                  "customFields": { "type": "object", "additionalProperties": true, "description": "Campos personalizados" },
                  "sourceId": { "type": "string", "description": "ID da fonte de captação" },
                  "qualification": {
                    "type": "object",
                    "description": "Qualificação BANT (score recalculado pela contagem de verdadeiros; registrada na linha do tempo)",
                    "properties": {
                      "budget": { "type": "boolean" },
                      "authority": { "type": "boolean" },
                      "need": { "type": "boolean" },
                      "timeline": { "type": "boolean" }
                    }
                  }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/delete": {
      "post": {
        "tags": ["Leads"],
        "summary": "Excluir lead",
        "description": "Remove um lead permanentemente. Chave agente não exclui o lead que uma pessoa atende (assumiu a conversa) nem um com repasse esperando uma pessoa: 409 code human_owns_conversation. Lead só atribuído, sem conversa assumida, pode ser excluído. Requer permissão leads: full na chave de API.",
        "operationId": "deleteLead",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["leadId"],
                "properties": {
                  "leadId": { "type": "string", "description": "ID do lead a excluir" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": { "description": "Só chave agente: cliente atendido por uma pessoa (code human_owns_conversation, ownerMemberId, nextStep). Nada muda" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/move-stage": {
      "post": {
        "tags": ["Leads"],
        "summary": "Mover lead de estágio",
        "description": "Move um lead para um estágio diferente do MESMO funil. Entrar num estágio de ganho/perda fecha o lead (closedAt/closedType) e dispara o webhook lead.won/lead.lost uma única vez; voltar a um estágio aberto reabre (limpa os campos de fechamento). Chave agente não leva a ganho/perda o lead que uma pessoa atende ou com repasse esperando uma pessoa: 409 code human_owns_conversation. O lead.stage_changed traz closedType, reopened e actorType (api nesta rota). Requer permissão leads: edit_own na chave de API. Com edit_own, escreve nos PRÓPRIOS registros (lead sem responsável ou atribuído ao membro da chave); no de outro membro = 403, salvo papéis cujo padrão já é edit_own (agent, ai), que seguem editando os de colegas. edit_all escreve em todos.",
        "operationId": "moveLeadStage",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["leadId", "stageId"],
                "properties": {
                  "leadId": { "type": "string", "description": "ID do lead" },
                  "stageId": { "type": "string", "description": "ID do estágio de destino" },
                  "closedReason": { "type": "string", "maxLength": 200, "description": "Motivo do fechamento (recomendado em perda). Saneado: URL, telefone e documentos são removidos." },
                  "finalValue": { "type": "number", "minimum": 0, "description": "Valor final ao fechar (sobrescreve o valor do lead)" },
                  "lossReasonKey": { "type": "string", "enum": ["price", "no_response", "chose_competitor", "timing", "not_qualified", "financing_denied", "no_matching_option", "insurance_not_accepted", "no_available_slot", "no_vacancy", "plans_changed", "shipping", "out_of_stock", "payment_method", "schedule_mismatch", "missing_feature", "out_of_area", "other"], "description": "Chave do motivo de perda (opcional; só grava em etapa de perda). Omitido ou null = sem chave; qualquer outro valor fora da lista = 400." }
                }
              }
            }
          }
        },
        "responses": {
          "409": { "description": "Só chave agente: fechar um lead atendido por uma pessoa (code human_owns_conversation, ownerMemberId, nextStep). Nada muda" },
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/assign": {
      "post": {
        "tags": ["Leads"],
        "summary": "Atribuir lead",
        "description": "Atribui ou desatribui um lead a um membro da equipe. Omita assignedTo para desatribuir. Requer permissão leads: edit_own na chave de API. Com edit_own, escreve nos PRÓPRIOS registros (lead sem responsável ou atribuído ao membro da chave); no de outro membro = 403, salvo papéis cujo padrão já é edit_own (agent, ai), que seguem editando os de colegas. edit_all escreve em todos. Chave agente (membro de IA ou chave de pessoa que age como agente) não muda nem tira o responsável de um lead que está com outra pessoa: 409 code human_owns_conversation com ownerMemberId e nextStep; lead sem responsável, de membro de IA ou do próprio membro da chave continua liberado.",
        "operationId": "assignLead",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["leadId"],
                "properties": {
                  "leadId": { "type": "string", "description": "ID do lead" },
                  "assignedTo": { "type": "string", "description": "ID do membro da equipe (omita para desatribuir)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": {
            "description": "Lead com outra pessoa e chave agente: human_owns_conversation (ownerMemberId, nextStep). Nada muda",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "type": "string", "const": "human_owns_conversation" },
                    "ownerMemberId": { "type": "string" },
                    "nextStep": { "type": "string" }
                  }
                }
              }
            }
          },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/handoff": {
      "post": {
        "tags": ["Leads", "Handoffs"],
        "summary": "Solicitar handoff",
        "description": "Solicita uma transferência (handoff) do lead para outro membro da equipe. Chave agente: avise o cliente ANTES de pedir; enquanto o repasse espera uma pessoa, as suas mensagens ao cliente são recusadas (409 human_owns_conversation com handoffPending: true), e a nota interna continua funcionando. Requer permissão inbox: reply na chave de API.",
        "operationId": "requestHandoff",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["leadId", "reason"],
                "properties": {
                  "leadId": { "type": "string", "description": "ID do lead" },
                  "reason": { "type": "string", "description": "Motivo do handoff" },
                  "toMemberId": { "type": "string", "description": "ID do membro destino (opcional, qualquer humano se omitido)" },
                  "summary": { "type": "string", "description": "Resumo da conversa" },
                  "suggestedActions": { "type": "array", "items": { "type": "string" }, "description": "Ações sugeridas" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Handoff criado com sucesso",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "handoffId": { "type": "string", "description": "ID do handoff criado" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts": {
      "get": {
        "tags": ["Contatos"],
        "summary": "Listar contatos",
        "description": "Retorna a lista de contatos da organização. Requer permissão contacts: view na chave de API.",
        "operationId": "listContacts",
        "parameters": [
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 500, "maximum": 500 }, "description": "Limite de resultados" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" },
          { "name": "relation", "in": "query", "schema": { "type": "string", "enum": ["customer", "personal", "team", "supplier", "partner", "automated", "none", "non_customer"] }, "description": "Filtra pelo tipo de contato: um tipo, none (sem tipo) ou non_customer (qualquer tipo fora do comercial). Com filtro, a página pode vir curta com hasMore=true: siga o nextCursor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de contatos",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "contacts": { "type": "array", "items": { "$ref": "#/components/schemas/Contact" } },
                    "nextCursor": { "type": "string", "nullable": true, "description": "Cursor para a próxima página" },
                    "hasMore": { "type": "boolean", "description": "Indica se há mais resultados" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts/create": {
      "post": {
        "tags": ["Contatos"],
        "summary": "Criar contato",
        "description": "Cria um novo contato na organização. O telefone é gravado normalizado (dígitos E.164). Contato visível com o mesmo telefone ou e-mail = 409 { code: duplicate, contactId, matchedBy }; allowDuplicate: true cria mesmo assim. Aceita Idempotency-Key. Requer permissão contacts: edit na chave de API.",
        "operationId": "createContact",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "firstName": { "type": "string", "description": "Primeiro nome" },
                  "lastName": { "type": "string", "description": "Sobrenome" },
                  "email": { "type": "string", "format": "email", "description": "Email" },
                  "phone": { "type": "string", "description": "Telefone" },
                  "company": { "type": "string", "description": "Empresa" },
                  "title": { "type": "string", "description": "Cargo" },
                  "whatsappNumber": { "type": "string", "description": "Número WhatsApp" },
                  "telegramUsername": { "type": "string", "description": "Usuário Telegram" },
                  "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags" },
                  "photoUrl": { "type": "string", "format": "uri", "description": "URL da foto" },
                  "bio": { "type": "string", "description": "Biografia" },
                  "linkedinUrl": { "type": "string", "format": "uri", "description": "URL do LinkedIn" },
                  "instagramUrl": { "type": "string", "format": "uri", "description": "URL do Instagram" },
                  "facebookUrl": { "type": "string", "format": "uri", "description": "URL do Facebook" },
                  "twitterUrl": { "type": "string", "format": "uri", "description": "URL do Twitter/X" },
                  "city": { "type": "string", "description": "Cidade" },
                  "state": { "type": "string", "description": "Estado" },
                  "country": { "type": "string", "description": "País" },
                  "industry": { "type": "string", "description": "Indústria" },
                  "companySize": { "type": "string", "description": "Tamanho da empresa" },
                  "cnpj": { "type": "string", "description": "CNPJ da empresa" },
                  "companyWebsite": { "type": "string", "format": "uri", "description": "Website da empresa" },
                  "preferredLanguage": { "type": "string", "description": "Idioma do contato (módulo de tradução), ex.: es, en, pt-BR. Código inválido responde 400; string vazia limpa na atualização" },
                  "preferredContactTime": { "type": "string", "enum": ["morning", "afternoon", "evening"], "description": "Horário preferido para contato" },
                  "deviceType": { "type": "string", "enum": ["android", "iphone", "desktop", "unknown"], "description": "Tipo de dispositivo" },
                  "utmSource": { "type": "string", "description": "UTM source" },
                  "acquisitionChannel": { "type": "string", "description": "Canal de aquisição" },
                  "instagramFollowers": { "type": "number", "description": "Seguidores no Instagram" },
                  "linkedinConnections": { "type": "number", "description": "Conexões no LinkedIn" },
                  "socialInfluenceScore": { "type": "number", "minimum": 0, "maximum": 100, "description": "Score de influência social (0-100)" },
                  "customFields": { "type": "object", "additionalProperties": true, "description": "Campos personalizados" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Contato criado com sucesso",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "contactId": { "type": "string", "description": "ID do contato criado" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts/get": {
      "get": {
        "tags": ["Contatos"],
        "summary": "Obter contato",
        "description": "Retorna os dados de um contato específico pelo ID. Requer permissão contacts: view na chave de API.",
        "operationId": "getContact",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do contato" }
        ],
        "responses": {
          "200": {
            "description": "Dados do contato",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "contact": { "$ref": "#/components/schemas/Contact" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts/update": {
      "post": {
        "tags": ["Contatos"],
        "summary": "Atualizar contato",
        "description": "Atualiza os campos de um contato existente. Requer permissão contacts: edit na chave de API (era contacts: view). Mudar relation exige chave de membro humano (chave de membro IA recebe 403). Chave agente não muda phone/whatsappNumber de um cliente que uma pessoa atende, nem põe o número dele em outro contato: 409 code human_owns_conversation.",
        "operationId": "updateContact",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["contactId"],
                "properties": {
                  "contactId": { "type": "string", "description": "ID do contato" },
                  "firstName": { "type": "string", "description": "Primeiro nome" },
                  "lastName": { "type": "string", "description": "Sobrenome" },
                  "email": { "type": "string", "format": "email", "description": "Email" },
                  "phone": { "type": "string", "description": "Telefone" },
                  "company": { "type": "string", "description": "Empresa" },
                  "title": { "type": "string", "description": "Cargo" },
                  "whatsappNumber": { "type": "string", "description": "Número WhatsApp" },
                  "telegramUsername": { "type": "string", "description": "Usuário Telegram" },
                  "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags" },
                  "photoUrl": { "type": "string", "format": "uri", "description": "URL da foto" },
                  "bio": { "type": "string", "description": "Biografia" },
                  "linkedinUrl": { "type": "string", "format": "uri", "description": "URL do LinkedIn" },
                  "instagramUrl": { "type": "string", "format": "uri", "description": "URL do Instagram" },
                  "facebookUrl": { "type": "string", "format": "uri", "description": "URL do Facebook" },
                  "twitterUrl": { "type": "string", "format": "uri", "description": "URL do Twitter/X" },
                  "city": { "type": "string", "description": "Cidade" },
                  "state": { "type": "string", "description": "Estado" },
                  "country": { "type": "string", "description": "País" },
                  "industry": { "type": "string", "description": "Indústria" },
                  "companySize": { "type": "string", "description": "Tamanho da empresa" },
                  "cnpj": { "type": "string", "description": "CNPJ da empresa" },
                  "companyWebsite": { "type": "string", "format": "uri", "description": "Website da empresa" },
                  "preferredLanguage": { "type": "string", "description": "Idioma do contato (módulo de tradução), ex.: es, en, pt-BR. Código inválido responde 400; string vazia limpa na atualização" },
                  "preferredContactTime": { "type": "string", "enum": ["morning", "afternoon", "evening"], "description": "Horário preferido para contato" },
                  "deviceType": { "type": "string", "enum": ["android", "iphone", "desktop", "unknown"], "description": "Tipo de dispositivo" },
                  "utmSource": { "type": "string", "description": "UTM source" },
                  "acquisitionChannel": { "type": "string", "description": "Canal de aquisição" },
                  "instagramFollowers": { "type": "number", "description": "Seguidores no Instagram" },
                  "linkedinConnections": { "type": "number", "description": "Conexões no LinkedIn" },
                  "socialInfluenceScore": { "type": "number", "minimum": 0, "maximum": 100, "description": "Score de influência social (0-100)" },
                  "relation": { "type": "string", "nullable": true, "enum": ["customer", "personal", "team", "supplier", "partner", "automated", null], "description": "Tipo de contato. personal/team/supplier/partner/automated = não é cliente (a IA não responde nem processa, leads abertos são arquivados); customer = virar lead (restaura o lead mais recente ou cria um); null limpa" },
                  "customFields": { "type": "object", "additionalProperties": true, "description": "Campos personalizados" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": { "description": "Só chave agente: cliente atendido por uma pessoa (code human_owns_conversation, ownerMemberId, nextStep). Nada muda" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts/enrich": {
      "post": {
        "tags": ["Contatos"],
        "summary": "Enriquecer contato",
        "description": "Enriquece um contato com dados de uma fonte externa. Usado por agentes de IA para adicionar informações descobertas. Chave agente não muda phone/whatsappNumber de um cliente que uma pessoa atende, nem põe o número dele em outro contato: 409 code human_owns_conversation. Requer permissão contacts: edit na chave de API.",
        "operationId": "enrichContact",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["contactId", "fields", "source"],
                "properties": {
                  "contactId": { "type": "string", "description": "ID do contato" },
                  "fields": { "type": "object", "additionalProperties": true, "description": "Campos e valores a enriquecer" },
                  "source": { "type": "string", "description": "Nome da fonte dos dados (ex: linkedin, google)" },
                  "confidence": { "type": "number", "minimum": 0, "maximum": 1, "description": "Score de confiança dos dados (0-1)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": { "description": "Só chave agente: cliente atendido por uma pessoa (code human_owns_conversation, ownerMemberId, nextStep). Nada muda" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts/gaps": {
      "get": {
        "tags": ["Contatos"],
        "summary": "Lacunas de enriquecimento",
        "description": "Identifica campos faltantes ou enriquecíveis em um contato. Requer permissão contacts: view na chave de API.",
        "operationId": "getContactGaps",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do contato" }
        ],
        "responses": {
          "200": {
            "description": "Dados de lacunas do contato",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "contact": { "type": "object", "description": "Contato com informações de lacunas e metadados de enriquecimento" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/contacts/search": {
      "get": {
        "tags": ["Contatos"],
        "summary": "Buscar contatos",
        "description": "Busca contatos por texto (nome, email, empresa, etc). Requer permissão contacts: view na chave de API.",
        "operationId": "searchContacts",
        "parameters": [
          { "name": "q", "in": "query", "required": true, "schema": { "type": "string" }, "description": "Texto de busca" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 20, "maximum": 100 }, "description": "Limite de resultados" }
        ],
        "responses": {
          "200": {
            "description": "Contatos encontrados",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "contacts": { "type": "array", "items": { "$ref": "#/components/schemas/Contact" } }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/leads/create": {
      "post": {
        "tags": [
          "Leads"
        ],
        "summary": "Criar lead (uso interno)",
        "description": "A resposta traz phoneNotSaved: true quando o telefone enviado NÃO foi gravado no contato (ele fica numa nota no lead). Cria um lead SEM enviar nada ao cliente: sem boas-vindas, sem conversa, sem mensagem. Contato por contactId ou por contact (uma busca só, na mesma transação: reaproveita o contato com o mesmo telefone normalizado ou e-mail, sem diferenciar caixa; e-mail de um contato e telefone de OUTRO = 409 ambiguous_contact com emailContactId e phoneContactId, nada é criado; telefone de outro contato nunca é gravado no reaproveitado). Criar contato ou completar o telefone do achado exige contacts: edit nas permissões efetivas: sem ela, o contato existente é reaproveitado SEM mudança e o que precisaria ser criado = 403 contact_edit_required (nada é criado). assignedTo de outro membro segue a regra próprio × de todos (leads: edit_all). Sem boardId vale o roteamento por tag / board padrão, primeiro estágio, sem atribuição automática ao Atendente. note vira nota interna (atividade) no lead. Aceita Idempotency-Key. Requer permissão leads: edit_own na chave de API.",
        "operationId": "createLeadInternal",
        "parameters": [
          {
            "name": "Idempotency-Key",
            "in": "header",
            "schema": {
              "type": "string",
              "maxLength": 128
            },
            "description": "Opcional. Mesma chave + mesmo corpo em 24 h devolve a primeira resposta (replayed: true, cabeçalho Idempotent-Replayed); corpo diferente = 409 idempotency_key_reused; ainda em andamento = 409 idempotency_in_progress"
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "title": {
                    "type": "string"
                  },
                  "contactId": {
                    "type": "string"
                  },
                  "contact": {
                    "type": "object",
                    "properties": {
                      "firstName": {
                        "type": "string"
                      },
                      "lastName": {
                        "type": "string"
                      },
                      "email": {
                        "type": "string"
                      },
                      "phone": {
                        "type": "string"
                      },
                      "company": {
                        "type": "string"
                      }
                    }
                  },
                  "boardId": {
                    "type": "string"
                  },
                  "stageId": {
                    "type": "string"
                  },
                  "assignedTo": {
                    "type": "string"
                  },
                  "value": {
                    "type": "number"
                  },
                  "currency": {
                    "type": "string"
                  },
                  "priority": {
                    "type": "string",
                    "enum": [
                      "low",
                      "medium",
                      "high",
                      "urgent"
                    ]
                  },
                  "temperature": {
                    "type": "string",
                    "enum": [
                      "cold",
                      "warm",
                      "hot"
                    ]
                  },
                  "tags": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "customFields": {
                    "type": "object"
                  },
                  "sourceId": {
                    "type": "string"
                  },
                  "note": {
                    "type": "string",
                    "description": "Nota interna na linha do tempo do lead (nunca enviada)"
                  }
                },
                "required": [
                  "title"
                ]
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Lead criado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": {
                      "type": "boolean"
                    },
                    "leadId": {
                      "type": "string"
                    },
                    "contactId": {
                      "type": "string"
                    },
                    "contactCreated": {
                      "type": "boolean"
                    },
                    "boardId": {
                      "type": "string"
                    },
                    "stageId": {
                      "type": "string"
                    },
                    "noteActivityId": {
                      "type": "string"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "409": {
            "description": "Idempotency-Key reutilizada com outro corpo ou ainda em andamento"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/contacts/lookup": {
      "get": {
        "tags": [
          "Contatos"
        ],
        "summary": "Procurar contato por telefone/e-mail",
        "description": "Busca EXATA por telefone (qualquer formato, normalizado como o ingest do WhatsApp; celular BR com ou sem o 9) e/ou e-mail. Procure antes de criar. Só contatos visíveis à chave. Requer permissão contacts: view na chave de API.",
        "operationId": "lookupContacts",
        "parameters": [
          {
            "name": "phone",
            "in": "query",
            "schema": {
              "type": "string"
            },
            "description": "Telefone em qualquer formato"
          },
          {
            "name": "email",
            "in": "query",
            "schema": {
              "type": "string"
            },
            "description": "E-mail"
          }
        ],
        "responses": {
          "200": {
            "description": "Contatos encontrados (mais antigos primeiro, até 20)",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "found": {
                      "type": "boolean"
                    },
                    "contacts": {
                      "type": "array",
                      "items": {
                        "type": "object"
                      }
                    },
                    "normalizedPhone": {
                      "type": "string",
                      "nullable": true
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/conversations/read": {
      "post": {
        "tags": [
          "Conversas"
        ],
        "summary": "Marcar conversa como lida",
        "description": "Zera o contador de não lidas, como abrir a conversa no app. Conversa de outra organização ou fora da carteira = 404. Requer permissão inbox: view_own na chave de API.",
        "operationId": "markConversationRead",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "conversationId": {
                    "type": "string"
                  }
                },
                "required": [
                  "conversationId"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Conversa marcada como lida",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": {
                      "type": "boolean"
                    },
                    "cleared": {
                      "type": "boolean"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/conversations/archive": {
      "post": {
        "tags": [
          "Conversas"
        ],
        "summary": "Arquivar ou desarquivar conversa",
        "description": "archived (padrão true) arquiva; false desarquiva. Nada é enviado ao cliente. Chave agente não arquiva nem desarquiva conversa assumida por uma pessoa, nem desarquiva com repasse do lead esperando uma pessoa: 409 human_owns_conversation com nextStep. Registra auditoria. Requer permissão inbox: reply na chave de API.",
        "operationId": "archiveConversation",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "conversationId": {
                    "type": "string"
                  },
                  "archived": {
                    "type": "boolean"
                  }
                },
                "required": [
                  "conversationId"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Estado de arquivamento",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": {
                      "type": "boolean"
                    },
                    "archived": {
                      "type": "boolean"
                    },
                    "changed": {
                      "type": "boolean"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "409": {
            "description": "Só chave agente: conversa com uma pessoa, ou repasse esperando uma (handoffPending). Nada muda",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "type": "string", "const": "human_owns_conversation" },
                    "ownerMemberId": { "type": "string", "nullable": true },
                    "handoffPending": { "type": "boolean", "const": true },
                    "nextStep": { "type": "string" }
                  }
                }
              }
            }
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/conversations/assume": {
      "post": {
        "tags": [
          "Conversas"
        ],
        "summary": "Assumir conversa",
        "description": "Chave de membro humano: o mesmo Assumir do app (IA pausada na conversa, lead para a pessoa) → mode assumed. Chave de agente de IA: vira o responsável da conversa sem pausar o Atendente (exige o módulo de setores; sem ele 400 orientando a usar ai-pause ou repasse) → mode assigned. Agente (membro IA ou chave actsAs agent) nunca tira a conversa de uma pessoa: 409 human_owns_conversation com ownerMemberId e nextStep (leads/handoff) quando outra pessoa é a responsável da conversa, ou o lead está com uma pessoa e a IA está pausada. Requer permissão inbox: reply na chave de API.",
        "operationId": "assumeConversation",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "conversationId": {
                    "type": "string"
                  }
                },
                "required": [
                  "conversationId"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Conversa assumida",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": {
                      "type": "boolean"
                    },
                    "mode": {
                      "type": "string",
                      "enum": [
                        "assumed",
                        "assigned"
                      ]
                    },
                    "changed": {
                      "type": "boolean"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/conversations/ai-state": {
      "get": {
        "tags": [
          "Conversas"
        ],
        "summary": "Estado da IA na conversa",
        "description": "Modo do Atendente (auto, suggest, classify, off), pausa, quem detém o lead e a conversa, status do repasse e a última execução da IA. Requer permissão inbox: view_own na chave de API.",
        "operationId": "getConversationAiState",
        "parameters": [
          {
            "name": "conversationId",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "ID da conversa"
          }
        ],
        "responses": {
          "200": {
            "description": "Estado da IA",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "conversationId": {
                      "type": "string"
                    },
                    "mode": {
                      "type": "string",
                      "enum": [
                        "auto",
                        "suggest",
                        "classify",
                        "off"
                      ]
                    },
                    "paused": {
                      "type": "boolean"
                    },
                    "aiPausedUntil": {
                      "type": "number",
                      "nullable": true
                    },
                    "leadAssignedTo": {
                      "type": "string",
                      "nullable": true
                    },
                    "leadAssignedToType": {
                      "type": "string",
                      "nullable": true
                    },
                    "conversationAssignedTo": {
                      "type": "string",
                      "nullable": true
                    },
                    "pauseSource": {
                      "type": "string",
                      "enum": [
                        "human_reply"
                      ],
                      "nullable": true,
                      "description": "human_reply = a equipe respondeu e a IA está esperando; aiPausedUntil diz até quando, exceto quando há pausa de agente por baixo (fica indefinido e o prazo é o heldUntil do 409)"
                    },
                    "handoffStatus": {
                      "type": "string",
                      "nullable": true
                    },
                    "lastRun": {
                      "type": "object",
                      "nullable": true
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/conversations/ai-pause": {
      "post": {
        "tags": [
          "Conversas"
        ],
        "summary": "Pausar ou retomar a IA na conversa",
        "description": "paused (padrão true) pausa o Atendente nesta conversa; false retoma. Agente só retoma a pausa feita por agente: lead ou conversa com uma pessoa, ou pausa feita por pessoa = 409 human_owns_conversation (mesmo corpo da guarda de envio). Enquanto a IA espera por uma resposta da equipe, chave agente não pausa nem retoma, mesmo que a pausa anterior seja dela (409 com humanReplied true e heldUntil); chave de pessoa retoma, ou pausa sem prazo. Registra auditoria (medium quando é agente). Requer permissão inbox: reply na chave de API.",
        "operationId": "pauseConversationAi",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "conversationId": {
                    "type": "string"
                  },
                  "paused": {
                    "type": "boolean"
                  }
                },
                "required": [
                  "conversationId"
                ]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Estado da pausa",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": {
                      "type": "boolean"
                    },
                    "paused": {
                      "type": "boolean"
                    },
                    "changed": {
                      "type": "boolean"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/files/url": {
      "get": {
        "tags": [
          "Arquivos"
        ],
        "summary": "URL de download de arquivo",
        "description": "URL de download de um anexo de mensagem, documento de lead ou foto de contato (forma plana: o router do Convex não tem parâmetro de caminho). Outro tipo de arquivo, de outra organização ou fora da carteira = 404. Anexo de mensagem exige também inbox: view_own nas permissões efetivas (sem ela, o mesmo 404). A URL vale enquanto o arquivo existir e não pede chave: trate como segredo. Requer permissão leads: view_own na chave de API.",
        "operationId": "getFileUrlByQuery",
        "parameters": [
          {
            "name": "fileId",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            },
            "description": "ID do arquivo"
          }
        ],
        "responses": {
          "200": {
            "description": "URL do arquivo",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "fileId": {
                      "type": "string"
                    },
                    "url": {
                      "type": "string"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/files/delete": {
      "post": {
        "tags": [
          "Arquivos"
        ],
        "summary": "Apagar arquivo",
        "description": "Apaga um arquivo que a API subiu: anexo de mensagem ainda NÃO usado numa mensagem (exige também inbox: view_own), documento de lead ou foto de contato. Anexo já usado numa mensagem = 409 file_in_message (a mensagem perderia o anexo). Outro tipo, de outra organização, fora da carteira ou já apagado = 404 (apagar de novo = 404). Documento de lead de outro responsável segue o próprio × de todos (403). O blob só sai quando nenhuma outra linha o usa. Auditado com o id da chave. Requer permissão leads: edit_own na chave de API.",
        "operationId": "deleteFile",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["fileId"],
                "properties": {
                  "fileId": { "type": "string", "description": "ID do arquivo (fileId de POST /api/v1/files)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Arquivo apagado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean" },
                    "fileId": { "type": "string" },
                    "deleted": { "type": "boolean" }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "409": {
            "description": "Arquivo já usado numa mensagem da conversa ({ error, code: file_in_message })"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/approvals/request": {
      "post": {
        "tags": [
          "Aprovações"
        ],
        "summary": "Pedir aprovação humana",
        "description": "Para um ato que só pessoa faz (lançar campanha, ativar publicação em grupo, remover opt-out) ou uma decisão: avisa os membros humanos ativos com o nível do ato (campanhas: campaigns: full; custom: inbox: reply), com link para o item no app, e registra auditoria. Não executa nada nem cria fluxo de decisão. Só avisa quem também VÊ o item (carteira). O note (sem URLs) fica só no sino e na auditoria; push e Telegram levam o título fixo. Limites: 1 pedido por ator + tipo + item por hora (custom sem item: 3 por hora) e 10 por ator por hora no total → 429 approval_throttled com Retry-After. Requer permissão inbox: reply na chave de API.",
        "operationId": "requestHumanApproval",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string",
                    "enum": [
                      "campaign_launch",
                      "group_post_activate",
                      "opt_out_remove",
                      "custom"
                    ]
                  },
                  "entityId": {
                    "type": "string",
                    "description": "Obrigatório exceto para custom"
                  },
                  "note": {
                    "type": "string",
                    "maxLength": 1000
                  }
                },
                "required": [
                  "kind",
                  "note"
                ]
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Pedido registrado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": {
                      "type": "boolean"
                    },
                    "kind": {
                      "type": "string"
                    },
                    "entityType": {
                      "type": "string",
                      "nullable": true
                    },
                    "entityId": {
                      "type": "string",
                      "nullable": true
                    },
                    "path": {
                      "type": "string"
                    },
                    "notified": {
                      "type": "number"
                    },
                    "warning": {
                      "type": "string"
                    }
                  }
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "$ref": "#/components/responses/NotFound"
          },
          "429": {
            "description": "Já houve pedido para este item na última hora (approval_throttled, retryAfterSeconds)"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/conversations": {
      "get": {
        "tags": ["Conversas"],
        "summary": "Listar conversas",
        "description": "Retorna a lista de conversas da organização com filtro opcional por lead. Requer permissão inbox: view_own na chave de API.",
        "operationId": "listConversations",
        "parameters": [
          { "name": "leadId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por lead" },
          { "name": "channel", "in": "query", "schema": { "type": "string", "enum": ["whatsapp", "telegram", "email", "webchat", "internal", "instagram", "messenger"] }, "description": "Filtrar por canal" },
          { "name": "channelConfigId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por conta/número (id de GET /conversations/channels): um número de WhatsApp, uma Página do Messenger ou uma conta do Instagram" },
          { "name": "unread", "in": "query", "schema": { "type": "boolean" }, "description": "Fila: só conversas com mensagens não lidas (liga o modo fila, ordenado pela última mensagem)" },
          { "name": "assignedTo", "in": "query", "schema": { "type": "string" }, "description": "Fila: responsável da conversa — me, unassigned ou o id de um membro" },
          { "name": "archived", "in": "query", "schema": { "type": "boolean" }, "description": "Fila: arquivadas em vez das ativas" },
          { "name": "order", "in": "query", "schema": { "type": "string", "enum": ["lastMessage"] }, "description": "Fila: ordem pela última mensagem (mais recente primeiro)" },
          { "name": "view", "in": "query", "schema": { "type": "string", "enum": ["compact", "full"], "default": "full" }, "description": "compact = só os campos de fila; full = as linhas de sempre" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200, "maximum": 500 }, "description": "Limite de resultados (modo fila: padrão 50, máx. 200; inválido = 400)" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de conversas",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "conversations": { "type": "array", "items": { "$ref": "#/components/schemas/Conversation" } },
                    "nextCursor": { "type": "string", "nullable": true, "description": "Cursor para a próxima página" },
                    "hasMore": { "type": "boolean", "description": "Indica se há mais resultados" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/conversations/channels": {
      "get": {
        "tags": ["Conversas"],
        "summary": "Listar canais da organização (WhatsApp, Instagram e Messenger)",
        "description": "Retorna os números de WhatsApp ativos (canStart: true) e as contas ativas de Instagram e Messenger (canStart: false: nesses canais a pessoa precisa escrever primeiro, então POST /conversations/start e /conversations/send-template não se aplicam). Instagram e Messenger só aparecem com o módulo Meta Messaging ligado e trazem apenas rótulo e @ da conta, nunca ids de Página ou conta. Nunca expõe tokens nem URLs de gateway. Requer permissão inbox: view_own na chave de API.",
        "operationId": "listConversationChannels",
        "responses": {
          "200": {
            "description": "Números disponíveis",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "channels": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "id": { "type": "string", "description": "ID da configuração de canal (channelConfigId)" },
                          "channel": { "type": "string", "enum": ["whatsapp", "instagram", "messenger"], "description": "Canal da conta" },
                          "transport": { "type": "string", "enum": ["meta", "bridge", "instagram", "messenger"], "description": "Transporte usado para enviar" },
                          "accountLabel": { "type": "string", "description": "Rótulo da conta (nome do número, da Página ou @ do Instagram)" },
                          "handle": { "type": "string", "nullable": true, "description": "@ do Instagram ou final do telefone mascarado" },
                          "canStart": { "type": "boolean", "description": "true = a equipe pode iniciar conversa por esta conta (só WhatsApp)" },
                          "provider": { "type": "string", "enum": ["meta", "bridge"], "description": "Provedor do número (só WhatsApp)" },
                          "displayName": { "type": "string", "description": "Nome de exibição" },
                          "phoneDisplay": { "type": "string", "description": "Telefone formatado (só WhatsApp)" },
                          "connected": { "type": "boolean", "description": "Conta conectada (WhatsApp: sessão/Cloud API; Instagram e Messenger: autorização válida)" },
                          "sessionState": { "type": "string", "description": "Estado da sessão (bridge)" }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/conversations/start": {
      "post": {
        "tags": ["Conversas"],
        "summary": "Iniciar conversa pelo WhatsApp",
        "description": "Inicia uma conversa 1 a 1 pelo lado da equipe. Requer inbox: reply, mais contacts: edit quando cria contato e leads: edit_own quando cria lead. O telefone é normalizado com o país padrão da organização, a menos que venha com + ou 00. Em canal bridge o número é verificado no gateway (/user/check + /user/lid): sem WhatsApp → 400 «Este número não tem WhatsApp — confira os dígitos»; a grafia canônica do WhatsApp é adotada (phoneChanged) e verified=false indica gateway inalcançável (a conversa ainda é criada). Toda conversa 1 a 1 pende de um lead: reaproveita o lead mais recente do contato (e sua conversa de WhatsApp, desarquivada) ou cria um em boardId/stageId (padrão: board padrão, 1º estágio), atribuído ao membro da chave de API (nunca ao atendente IA), origem «Conversa iniciada pela equipe». Conversa existente é passada para o número escolhido (channelSwitched). Chave agente: com content, uma pessoa que assumiu qualquer conversa 1 a 1 não arquivada do mesmo lead (outro canal) ou um repasse esperando uma pessoa = 409 human_owns_conversation; sem content, o agente não troca o número nem desarquiva conversa assumida por uma pessoa ou com repasse do lead esperando uma pessoa (mesmo 409). content só vale em bridge; em Meta a conversa nova está fora da janela de 24 h e a 1ª mensagem deve ser um template via /conversations/send-template. Número em opt-out → 409 até reenviar com optOutAck=true (aceite humano explícito, auditado com severidade alta). Entre os leads do contato, o atendido por uma pessoa vence o mais recente (vale para todos; lead ganho, perdido ou arquivado não conta). Chave agente: 409 human_owns_conversation com heldVia: contact quando uma pessoa atende o mesmo cliente em outro lead, ou em contato com o mesmo número.",
        "operationId": "startConversation",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["channelConfigId"],
                "properties": {
                  "channelConfigId": { "type": "string", "description": "ID do número de WhatsApp (de GET /conversations/channels com canStart: true). Uma conta de Instagram ou Messenger responde 400: Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro." },
                  "phone": { "type": "string", "description": "Telefone (use + e código do país quando fora do país padrão da organização). Informe phone ou contactId" },
                  "contactId": { "type": "string", "description": "Contato existente (alternativa a phone)" },
                  "firstName": { "type": "string", "description": "Nome, ao criar contato" },
                  "lastName": { "type": "string", "description": "Sobrenome, ao criar contato" },
                  "boardId": { "type": "string", "description": "Board do lead criado" },
                  "stageId": { "type": "string", "description": "Estágio do lead criado" },
                  "content": { "type": "string", "description": "Primeira mensagem (somente bridge)" },
                  "optOutAck": { "type": "boolean", "description": "Aceite humano explícito para contatar número em opt-out. Chave agente (todo membro de IA; chave de humano criada como agente) não pode dar o aceite (403 code human_ack_required, mesma regra do notOnWhatsappAck)." }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Conversa iniciada",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "conversationId": { "type": "string" },
                    "leadId": { "type": "string" },
                    "contactId": { "type": "string" },
                    "createdContact": { "type": "boolean" },
                    "createdLead": { "type": "boolean" },
                    "createdConversation": { "type": "boolean" },
                    "unarchived": { "type": "boolean" },
                    "channelSwitched": { "type": "boolean" },
                    "messageId": { "type": "string", "description": "Presente quando content foi enviado" },
                    "verified": { "type": "boolean", "description": "false quando o gateway não pôde ser consultado" },
                    "canonicalPhone": { "type": "string", "description": "Telefone E.164 sem +, na grafia do WhatsApp" },
                    "phoneChanged": { "type": "boolean", "description": "true quando difere do enviado" },
                    "verifyReason": { "type": "string", "enum": ["meta", "bridge_offline", "gateway_error"], "description": "Só quando verified é false: por que o número não pôde ser verificado" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": {
            "description": "Número em opt-out (code 409, optOut: true): reenvie com optOutAck=true após confirmação humana. Só chave agente: non_customer, human_owns_conversation (ownerMemberId; handoffPending com repasse pendente) e native_ai_active. Para chave agente vem nextStep",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "oneOf": [{ "type": "integer", "const": 409 }, { "type": "string", "enum": ["non_customer", "human_owns_conversation", "native_ai_active"] }] },
                    "optOut": { "type": "boolean", "const": true },
                    "ownerMemberId": { "type": "string", "nullable": true },
                    "handoffPending": { "type": "boolean", "const": true },
                    "nextStep": { "type": "string" }
                  }
                }
              }
            }
          },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/conversations/messages": {
      "get": {
        "tags": ["Conversas"],
        "summary": "Listar mensagens",
        "description": "Retorna as mensagens de uma conversa, paginadas a partir das MAIS RECENTES (ordem cronológica dentro da página); nextCursor traz as anteriores. Conversa inexistente, de outra organização ou fora da carteira = 404. Com o módulo de tradução ligado, cada mensagem pode trazer translatedText (versão no idioma da equipe) e metadata.translation (status, role, sourceLang, targetLang, engine); content é sempre o texto que trafegou pelo canal. Requer permissão inbox: view_own na chave de API.",
        "operationId": "getMessages",
        "parameters": [
          { "name": "conversationId", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID da conversa" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 500, "maximum": 500 }, "description": "Mensagens por página" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "nextCursor da página anterior (mensagens mais antigas); inválido = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Página de mensagens",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "messages": { "type": "array", "items": { "$ref": "#/components/schemas/Message" } },
                    "nextCursor": { "type": "string", "nullable": true },
                    "hasMore": { "type": "boolean" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/conversations/receive": {
      "post": {
        "tags": ["Conversas"],
        "summary": "Registrar mensagem recebida (ponte externa)",
        "description": "Grava uma mensagem recebida de um contato, vinda de uma integração externa. Em Instagram e Messenger (channel: instagram ou messenger) informe contactId (não existe telefone nesses canais, contactPhone é recusado) e channelConfigId de uma conta da própria organização, do mesmo canal (de GET /conversations/channels); caso contrário 400. A mensagem fica com metadata.via = api_receive e NÃO conta como o cliente ter escrito: não reabre a janela de 24 h do WhatsApp oficial, não libera envio a número em opt-out e não zera o teto de envio do agente (só a mensagem que chega pelo canal conectado conta); também não tira a marca de sem WhatsApp. Chave agente (membro de IA ou chave de pessoa que age como agente) em whatsapp (padrão), instagram ou messenger = 403 code human_ack_required com nextStep: essas mensagens entram pelo canal conectado. Em outro canal a chave agente registra, mas não acorda o Atendente IA. Requer permissão inbox: reply na chave de API.",
        "operationId": "receiveMessage",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["content"],
                "properties": {
                  "content": { "type": "string", "description": "Texto da mensagem" },
                  "channel": { "type": "string", "enum": ["whatsapp", "telegram", "email", "webchat", "internal", "instagram", "messenger"], "default": "whatsapp", "description": "Canal de origem" },
                  "channelConfigId": { "type": "string", "description": "Conta de origem; obrigatório em instagram e messenger" },
                  "contactId": { "type": "string", "description": "Contato existente (obrigatório em instagram e messenger)" },
                  "contactPhone": { "type": "string", "description": "Telefone (cria o contato se não existir); não vale em instagram e messenger" },
                  "contactFirstName": { "type": "string" },
                  "contactLastName": { "type": "string" },
                  "contentType": { "type": "string", "enum": ["text", "image", "file", "audio"], "default": "text" },
                  "externalId": { "type": "string", "description": "ID da mensagem na origem (idempotência)" },
                  "leadTitle": { "type": "string" },
                  "metadata": { "type": "object", "additionalProperties": true }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Mensagem registrada",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "messageId": { "type": "string" },
                    "leadId": { "type": "string" },
                    "contactId": { "type": "string" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/conversations/send-template": {
      "post": {
        "tags": ["Conversas"],
        "summary": "Enviar template do WhatsApp",
        "description": "Envia um template aprovado do WhatsApp Cloud API (reengajamento fora da janela de 24 h). Só vale em conversas de WhatsApp com número oficial (Meta): em conversa de Instagram ou Messenger responde 400 «Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro.»; bridge e outros canais também 400. Opt-out: mesma regra do /conversations/start — número em opt-out (qualquer grafia) responde 409 com optOut: true até reenviar com optOutAck=true (aceite explícito, auditado com severidade alta). Idempotência opcional: cabeçalho Idempotency-Key (ou campo idempotencyKey), válida por 24 h; mesma chave com os mesmos dados devolve a 1ª mensagem (200, created: false) sem reenviar; mesma chave com outros dados = 409 code idempotency_key_reused. Erros de validação são sempre 4xx (não repita). Requer permissão inbox: reply na chave de API. Chave agente: 409 human_owns_conversation com heldVia: contact quando uma pessoa atende o mesmo cliente em outro lead, ou em contato com o mesmo número.",
        "operationId": "sendTemplate",
        "parameters": [
          { "name": "Idempotency-Key", "in": "header", "required": false, "schema": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[A-Za-z0-9._:-]+$" }, "description": "Opcional. Mesma chave + mesmos dados em 24 h = mesma mensagem, sem reenviar." }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["conversationId", "templateName", "languageCode"],
                "properties": {
                  "conversationId": { "type": "string" },
                  "templateName": { "type": "string" },
                  "languageCode": { "type": "string", "example": "pt_BR" },
                  "components": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
                  "optOutAck": { "type": "boolean", "description": "Aceite explícito para enviar a número em opt-out (sem ele: 409 optOut). Auditado com severidade alta. Chave agente (todo membro de IA; chave de humano criada como agente) não pode dar o aceite (403 code human_ack_required, mesma regra do notOnWhatsappAck)." },
                  "idempotencyKey": { "type": "string", "description": "Alternativa ao cabeçalho Idempotency-Key (o cabeçalho vence)." }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Template enviado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "messageId": { "type": "string" },
                    "created": { "type": "boolean", "const": true }
                  }
                }
              }
            }
          },
          "200": {
            "description": "Repetição idempotente: a mensagem da 1ª chamada, nada foi reenviado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "messageId": { "type": "string" },
                    "created": { "type": "boolean", "const": false }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": {
            "description": "Número em opt-out ({ error, code: 409, optOut: true }; reenvie com optOutAck=true) ou chave de idempotência reaproveitada com outros dados ({ error, code: idempotency_key_reused }). Só chave agente: non_customer, human_owns_conversation (ownerMemberId; handoffPending com repasse pendente) e native_ai_active. As recusas a chave agente trazem nextStep, menos a de idempotência",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "oneOf": [{ "type": "integer", "const": 409 }, { "type": "string", "enum": ["idempotency_key_reused", "non_customer", "human_owns_conversation", "native_ai_active"] }] },
                    "optOut": { "type": "boolean" },
                    "ownerMemberId": { "type": "string", "nullable": true },
                    "handoffPending": { "type": "boolean", "const": true },
                    "nextStep": { "type": "string" }
                  }
                }
              }
            }
          },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/conversations/send": {
      "post": {
        "tags": ["Conversas"],
        "summary": "Enviar mensagem",
        "description": "Envia uma mensagem em uma conversa existente. Guardas (só mensagem ao cliente; nota interna isInternal passa por nenhuma), sempre com corpo { error, code, nextStep, ... } e nada gravado (nextStep diz ao agente o que fazer agora): destinatário em opt-out que não escreveu depois dele = 409 code opt_out (a lista vale para iniciar contato, não para responder a quem escreveu depois; optOut: true; reenvie com optOutAck=true só depois de uma pessoa confirmar, auditado alto; chave agente (membro de IA ou chave de pessoa que age como agente) com optOutAck = 403 code human_ack_required); só para chave agente (membro de IA ou chave de pessoa que age como agente): contato marcado como não cliente = 409 non_customer, conversa assumida por uma pessoa (ou repasse aceito) = 409 human_owns_conversation com ownerMemberId, nela e em qualquer outra conversa 1 a 1 do mesmo lead enquanto a da pessoa não estiver arquivada, repasse pendente à espera de uma pessoa = o mesmo 409 human_owns_conversation com handoffPending true, ownerMemberId do destinatário (ou null) e nextStep, Atendente IA nativo respondendo sozinho na conversa = 409 native_ai_active (não vale para a chave do próprio atendente; atribua o lead a você em /leads/assign); WhatsApp oficial com a janela de 24 h fechada = 409 window_closed para qualquer chave (use /conversations/send-template); a equipe respondeu o cliente e a IA está esperando (opção da conta; conta resposta digitada no app, encaminhamento, catálogo e celular; não conta template, 1ª mensagem de Nova conversa, envio de pessoa por REST, Telegram ou Copiloto, mensagem agendada nem rascunho aprovado), nesta ou em outra conversa 1 a 1 do lead = só para chave agente, 409 human_owns_conversation com humanReplied true, heldUntil (milissegundos; null = até alguém devolver), retryAfterSeconds (só com prazo), ownerMemberId (ou null) e nextStep; teto de envio de chave agente = 429 send_cap com Retry-After (até 5 mensagens de agente seguidas sem resposta do cliente numa conversa, 30 por minuto e 600 por hora por membro agente, somando as chaves dele). Idempotência opcional: cabeçalho Idempotency-Key (ou campo idempotencyKey), 24 h por organização e membro da chave; repetição devolve a 1ª mensagem (200, created: false); mesma chave com outros dados = 409 idempotency_key_reused. Requer permissão inbox: reply na chave de API. Chave agente: 409 human_owns_conversation com heldVia: contact quando uma pessoa atende o mesmo cliente em outro lead, ou em contato com o mesmo número.",
        "operationId": "sendMessage",
        "parameters": [
          { "name": "Idempotency-Key", "in": "header", "required": false, "schema": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[A-Za-z0-9._:-]+$" }, "description": "Opcional. Mesma chave + mesmos dados em 24 h = mesma mensagem, sem reenviar." }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["conversationId", "content"],
                "properties": {
                  "conversationId": { "type": "string", "description": "ID da conversa" },
                  "content": { "type": "string", "description": "Conteúdo da mensagem" },
                  "contentType": { "type": "string", "enum": ["text", "image", "file", "audio"], "default": "text", "description": "Tipo do conteúdo" },
                  "isInternal": { "type": "boolean", "default": false, "description": "Nota interna (não visível ao contato)" },
                  "language": { "type": "string", "description": "Tradução automática (módulo opcional por organização): auto traduz para o idioma da conversa, off envia como escrito, ou um código de idioma (ex.: es, en, pt-BR) força o idioma de saída. Sem o campo vale o comportamento da conversa. Valor fora de auto/off/catálogo = 400. Ignorado em nota interna, em grupo e com o módulo desligado. O código por mensagem fica em metadata.translationTarget; se a tradução falhar (ou o texto passar de 4000 caracteres e precisar de tradução, metadata.translation.reason long_text), a mensagem fica com deliveryStatus failed e metadata.deliveryError iniciando com Tradução falhou, e nada é enviado." },
                  "notOnWhatsappAck": { "type": "boolean", "description": "Aceite humano explícito para enviar a um contato que o gateway já disse NÃO ter WhatsApp (contacts.whatsappCheck). Sem ele a chamada responde 409 com notOnWhatsapp: true. O uso do aceite é auditado com severidade alta (via api). Chave agente (membro de IA ou chave de pessoa que age como agente) não pode dar o aceite (403 human_ack_required): quem confirma é uma pessoa." },
                  "optOutAck": { "type": "boolean", "description": "Aceite explícito para enviar a número em opt-out (sem ele: 409 code opt_out). Auditado com severidade alta. Chave agente (membro de IA ou chave de pessoa que age como agente) não pode dar o aceite (403 human_ack_required)." },
                  "idempotencyKey": { "type": "string", "description": "Alternativa ao cabeçalho Idempotency-Key (o cabeçalho vence)." },
                  "translation": { "type": "object", "description": "Para clientes que já traduziram: content deve ser o texto traduzido; authoredText é o que o autor digitou. Formato inválido responde 400.", "required": ["authoredText", "sourceLang", "targetLang"], "properties": { "authoredText": { "type": "string" }, "sourceLang": { "type": "string" }, "targetLang": { "type": "string" }, "edited": { "type": "boolean" } } }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Mensagem enviada com sucesso",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "messageId": { "type": "string", "description": "ID da mensagem criada" },
                    "created": { "type": "boolean", "const": true }
                  }
                }
              }
            }
          },
          "200": {
            "description": "Repetição idempotente: a mensagem da 1ª chamada, nada foi reenviado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "messageId": { "type": "string" },
                    "created": { "type": "boolean", "const": false }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": {
            "description": "Permissão insuficiente, ou aceite que só uma pessoa pode dar ({ error, code: human_ack_required, humanRequired: true })",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "oneOf": [{ "type": "integer", "const": 403 }, { "type": "string", "const": "human_ack_required" }] },
                    "humanRequired": { "type": "boolean" }
                  }
                }
              }
            }
          },
          "409": {
            "description": "Recusa estruturada: contato sem WhatsApp (code 409, notOnWhatsapp: true; reenvie com notOnWhatsappAck=true após confirmação humana), opt_out (optOut: true), non_customer, human_owns_conversation (ownerMemberId; handoffPending quando o repasse ainda não foi aceito), native_ai_active, window_closed (windowClosedAt) ou idempotency_key_reused",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "oneOf": [{ "type": "integer", "const": 409 }, { "type": "string", "enum": ["opt_out", "non_customer", "human_owns_conversation", "native_ai_active", "window_closed", "idempotency_key_reused"] }] },
                    "notOnWhatsapp": { "type": "boolean", "const": true },
                    "optOut": { "type": "boolean", "const": true },
                    "relation": { "type": "string" },
                    "ownerMemberId": { "type": "string", "nullable": true },
                    "handoffPending": { "type": "boolean", "const": true },
                    "humanReplied": { "type": "boolean", "const": true, "description": "A equipe respondeu o cliente e a IA está esperando" },
                    "heldUntil": { "type": "integer", "nullable": true, "description": "Fim da espera (ms); null = até alguém devolver. Só com humanReplied" },
                    "retryAfterSeconds": { "type": "integer", "description": "Só com humanReplied e prazo" },
                    "nextStep": { "type": "string" },
                    "windowClosedAt": { "type": "integer", "nullable": true }
                  }
                }
              }
            }
          },
          "429": {
            "description": "Limite de requisições da chave, ou teto de envio de chave agente ({ error, code: send_cap, scope: conversation | agent_minute | agent_hour, limit, retryAfterSeconds }); respeite o cabeçalho Retry-After",
            "headers": { "Retry-After": { "schema": { "type": "integer" }, "description": "Segundos até poder enviar de novo" } },
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "oneOf": [{ "type": "integer", "const": 429 }, { "type": "string", "const": "send_cap" }] },
                    "scope": { "type": "string", "enum": ["conversation", "agent_minute", "agent_hour"] },
                    "limit": { "type": "integer" },
                    "retryAfterSeconds": { "type": "integer" }
                  }
                }
              }
            }
          },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/handoffs": {
      "get": {
        "tags": ["Handoffs"],
        "summary": "Listar handoffs",
        "description": "Retorna a lista de handoffs da organização com filtro opcional por status. Cada item traz origin (human, ai_keyword, ai_tool, ai_failure, bot_suspect, ai_budget). bot_suspect = guardrail anti-bot v0.65: a IA parou de responder porque o outro lado parece um robô. ai_budget = v0.69: o teto de IA do mês (conversas ou gasto em R$) estourou e a IA chamou uma pessoa. Só o core interno rotula bot_suspect e ai_budget — elas não podem ser declaradas ao criar um handoff. Requer permissão inbox: view_own na chave de API.",
        "operationId": "listHandoffs",
        "parameters": [
          { "name": "status", "in": "query", "schema": { "type": "string", "enum": ["pending", "accepted", "rejected", "canceled"] }, "description": "Filtrar por status" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200, "maximum": 500 }, "description": "Limite de resultados" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de handoffs",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "handoffs": { "type": "array", "items": { "$ref": "#/components/schemas/Handoff" } },
                    "nextCursor": { "type": "string", "nullable": true, "description": "Cursor para a próxima página" },
                    "hasMore": { "type": "boolean", "description": "Indica se há mais resultados" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/handoffs/pending": {
      "get": {
        "tags": ["Handoffs"],
        "summary": "Listar handoffs pendentes",
        "description": "Atalho para listar apenas handoffs com status pendente. Requer permissão inbox: view_own na chave de API.",
        "operationId": "listPendingHandoffs",
        "responses": {
          "200": {
            "description": "Lista de handoffs pendentes",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "handoffs": { "type": "array", "items": { "$ref": "#/components/schemas/Handoff" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/handoffs/accept": {
      "post": {
        "tags": ["Handoffs"],
        "summary": "Aceitar handoff",
        "description": "Aceita uma solicitação de handoff pendente. Ato de pessoa: chave agente (membro de IA ou chave de pessoa que age como agente) = 403 code human_ack_required, humanRequired true. Exceção: a chave de um membro de IA aceita o handoff que outro membro dirigiu a ele (toMemberId). Mesmo assim, 409 code human_owns_conversation (ownerMemberId, nextStep) quando o lead está com uma pessoa que não é quem pediu o handoff. Requer permissão inbox: reply na chave de API.",
        "operationId": "acceptHandoff",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["handoffId"],
                "properties": {
                  "handoffId": { "type": "string", "description": "ID do handoff" },
                  "notes": { "type": "string", "description": "Notas adicionais" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "409": {
            "description": "Lead com outra pessoa e chave agente: human_owns_conversation (ownerMemberId, nextStep). Nada muda",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "error": { "type": "string" },
                    "code": { "type": "string", "const": "human_owns_conversation" },
                    "ownerMemberId": { "type": "string" },
                    "nextStep": { "type": "string" }
                  }
                }
              }
            }
          },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/handoffs/reject": {
      "post": {
        "tags": ["Handoffs"],
        "summary": "Rejeitar handoff",
        "description": "Rejeita uma solicitação de handoff pendente. Num handoff de origem bot_suspect, rejeitar = 'é uma pessoa de verdade': a suspeita de robô é limpa, a etiqueta sai do lead e a conversa volta para o atendente IA. Ato de pessoa: chave agente = 403 code human_ack_required, com a mesma exceção do aceitar (handoff que outro membro dirigiu ao próprio membro de IA). Requer permissão inbox: reply na chave de API.",
        "operationId": "rejectHandoff",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["handoffId"],
                "properties": {
                  "handoffId": { "type": "string", "description": "ID do handoff" },
                  "notes": { "type": "string", "description": "Notas adicionais" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/boards": {
      "get": {
        "tags": ["Referência"],
        "summary": "Listar boards com estágios",
        "description": "Retorna todos os boards (pipelines) da organização com seus estágios. Requer permissão leads: view_own na chave de API.",
        "operationId": "listBoards",
        "responses": {
          "200": {
            "description": "Lista de boards com estágios",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "boards": {
                      "type": "array",
                      "items": {
                        "allOf": [
                          { "$ref": "#/components/schemas/Board" },
                          {
                            "type": "object",
                            "properties": {
                              "stages": { "type": "array", "items": { "$ref": "#/components/schemas/Stage" } }
                            }
                          }
                        ]
                      }
                    }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/me": {
      "get": {
        "tags": ["Referência"],
        "summary": "Quem sou eu (chave, membro, organização, permissões)",
        "description": "Descreve a chave que fez a chamada: organização (fuso, país padrão, módulos ligados, política de agendamento da IA), membro dono da chave (sem e-mail), a chave (actsAs, validade, readOnly), as permissões EFETIVAS (interseção chave ∩ membro) e os limites de taxa. Chame primeiro para saber o que a chave pode fazer. Nunca expõe e-mail, hash da chave nem segredos. Requer apenas API key válida.",
        "operationId": "whoAmI",
        "responses": {
          "200": {
            "description": "Identidade da chave",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "required": ["organization", "member", "key", "permissions", "limits"],
                  "properties": {
                    "organization": {
                      "type": "object",
                      "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "slug": { "type": "string" },
                        "timezone": { "type": "string", "description": "Fuso IANA" },
                        "defaultCountryCode": { "type": "string", "description": "DDI padrão (ex.: 55)" },
                        "modules": { "type": "array", "items": { "type": "string" }, "description": "Módulos ligados" },
                        "agenda": {
                          "type": "object",
                          "properties": {
                            "aiBookingMode": { "type": "string", "enum": ["off", "propose", "auto"], "description": "Política de marcação da IA, que vale também para chaves agente (off = 403, propose = pending_approval, auto = marcado)" },
                            "aiChangesEnabled": { "type": "boolean", "description": "Se a IA (e chaves agente) pode remarcar ou cancelar" }
                          }
                        }
                      }
                    },
                    "member": {
                      "type": "object",
                      "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "type": { "type": "string", "enum": ["human", "ai"] },
                        "role": { "type": "string", "enum": ["admin", "manager", "agent", "ai"] }
                      }
                    },
                    "key": {
                      "type": "object",
                      "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "actsAs": { "type": "string", "enum": ["agent", "person"], "description": "agent = a chave age como agente (aceites e atos de pessoa = recusa); person = age como o próprio humano (escolha auditada)" },
                        "expiresAt": { "type": ["number", "null"] },
                        "readOnly": { "type": "boolean", "description": "Nenhuma categoria com nível de escrita" },
                        "hasOwnPermissions": { "type": "boolean", "description": "A chave tem permissões próprias (senão herda as do membro)" }
                      }
                    },
                    "permissions": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Permissões efetivas por categoria" },
                    "limits": {
                      "type": "object",
                      "properties": {
                        "requestsPerMinute": { "type": "number" },
                        "windowSeconds": { "type": "number" }
                      }
                    },
                    "eventFeed": {
                      "type": "object",
                      "description": "Feed de eventos (GET /api/v1/events) ligado na organização; desligado = 409",
                      "properties": { "enabled": { "type": "boolean" } }
                    }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/team-members": {
      "get": {
        "tags": ["Referência"],
        "summary": "Listar membros da equipe",
        "description": "Retorna todos os membros da equipe (humanos e agentes IA). Operacoes de gerenciamento (convite, edicao, remocao) sao mutacoes Convex e nao estao disponiveis via REST. Requer apenas API key válida (qualquer membro vê a equipe), mas a projeção depende da chave: com team: view vêm todos os campos (e-mail e permissions); sem team: view (padrão de agent e ai) cada membro traz só _id, name, type, role e status — o suficiente para atribuir lead, tarefa e handoff. Pessoas embutidas em outros registros (assignee, creator, author, sender, fromMember, toMember, acceptedBy) seguem o schema MemberCard: para os demais dados, cruze pelo _id com esta rota, usando uma chave com team: view.",
        "operationId": "listTeamMembers",
        "responses": {
          "200": {
            "description": "Lista de membros",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "members": { "type": "array", "items": { "$ref": "#/components/schemas/TeamMember" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/field-definitions": {
      "get": {
        "tags": ["Referência"],
        "summary": "Listar definições de campos",
        "description": "Retorna as definições de campos personalizados da organização. Requer permissão leads: view_own na chave de API.",
        "operationId": "listFieldDefinitions",
        "responses": {
          "200": {
            "description": "Lista de definições de campos",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "fields": { "type": "array", "items": { "$ref": "#/components/schemas/FieldDefinition" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/activities": {
      "get": {
        "tags": ["Atividades"],
        "summary": "Listar atividades",
        "description": "Retorna as atividades de um lead específico. Requer permissão leads: view_own na chave de API.",
        "operationId": "listActivities",
        "parameters": [
          { "name": "leadId", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do lead" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 50, "maximum": 200 }, "description": "Limite de resultados" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de atividades",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "activities": { "type": "array", "items": { "$ref": "#/components/schemas/Activity" } },
                    "nextCursor": { "type": "string", "nullable": true, "description": "Cursor para a próxima página" },
                    "hasMore": { "type": "boolean", "description": "Indica se há mais resultados" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      },
      "post": {
        "tags": ["Atividades"],
        "summary": "Criar atividade",
        "description": "Registra uma nova atividade em um lead. Requer permissão leads: edit_own na chave de API.",
        "operationId": "createActivity",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["leadId", "type"],
                "properties": {
                  "leadId": { "type": "string", "description": "ID do lead" },
                  "type": { "type": "string", "enum": ["note", "call", "email", "meeting", "task"], "description": "Tipo da atividade" },
                  "content": { "type": "string", "description": "Conteúdo ou descrição da atividade" },
                  "metadata": { "type": "object", "additionalProperties": true, "description": "Metadados adicionais" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Atividade criada com sucesso",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "activityId": { "type": "string", "description": "ID da atividade criada" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/dashboard": {
      "get": {
        "tags": ["Dashboard"],
        "summary": "Obter estatísticas do dashboard",
        "description": "Retorna métricas agregadas da organização: total de leads, leads do mês, taxa de conversão, valor total e leads por estágio. Requer permissão reports: view na chave de API.",
        "operationId": "getDashboardStats",
        "responses": {
          "200": {
            "description": "Estatísticas do dashboard",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "totalLeads": { "type": "integer", "description": "Total de leads" },
                    "leadsThisMonth": { "type": "integer", "description": "Leads criados este mês" },
                    "conversionRate": { "type": "number", "description": "Taxa de conversão (0-1)" },
                    "totalValue": { "type": "number", "description": "Valor total do pipeline" },
                    "leadsByStage": { "type": "object", "additionalProperties": { "type": "integer" }, "description": "Contagem de leads por estágio (chave: nome do estágio)" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/reports/team": {
      "get": {
        "tags": [
          "Dashboard"
        ],
        "summary": "Obter os números da equipe",
        "description": "Os mesmos números das telas de Equipe. view=now (padrão): a foto de agora. view=period: um período de até 92 dias locais da conta (from e to). Com memberId, a ficha de uma pessoa em vez da equipe. view=tasks: as tarefas abertas agora, por pessoa e por agente de IA (abertas, atrasadas, com prazo hoje) e as sem responsável; quem só vê o próprio recebe as suas, com as próximas. view=tasks_period: tarefas criadas e concluídas por dia, concluídas no prazo e com atraso e o tempo mediano até concluir (from e to, até 92 dias). As duas visões de tarefas também exigem tasks: view_own na chave e não aceitam memberId; para a lista das atrasadas com responsável, use GET /api/v1/tasks/overdue. O acesso é o do membro dono da chave: gestão (admin ou gerente com reports: view) vê a equipe e qualquer ficha; os demais só a própria (informe o próprio memberId; GET /api/v1/me diz qual é); chave que age como agente (de membro de IA, ou de pessoa criada com actsAs agent) só vê a equipe com reports: full na própria chave; com reports: view, a da pessoa vê só a ficha do próprio membro e a do membro de IA recebe 403. A ficha num período fora de 7 ou 30 dias até hoje exige o módulo Relatórios. Não traz telefone, e-mail nem conteúdo de mensagem, com uma exceção: o motivo de perda escrito à mão (loss.reasons[].text, até 120 caracteres) vem por extenso para a gestão, quando a chave também lê leads (leads: view_own ou mais), e pode conter o que a equipe digitou; sem isso ele soma em loss.others. Requer permissão reports: view na chave de API.",
        "operationId": "getTeamReport",
        "parameters": [
          {
            "name": "view",
            "in": "query",
            "schema": {
              "type": "string",
              "enum": [
                "now",
                "period",
                "tasks",
                "tasks_period"
              ],
              "default": "now"
            },
            "description": "Foto de agora, período, tarefas agora ou tarefas no período"
          },
          {
            "name": "from",
            "in": "query",
            "schema": {
              "type": "string",
              "format": "date"
            },
            "description": "AAAA-MM-DD, dia local da conta, inclusive. Obrigatório com view=period e view=tasks_period; recusado nas outras"
          },
          {
            "name": "to",
            "in": "query",
            "schema": {
              "type": "string",
              "format": "date"
            },
            "description": "AAAA-MM-DD, inclusive. Obrigatório com view=period e view=tasks_period; no máximo 92 dias"
          },
          {
            "name": "memberId",
            "in": "query",
            "schema": {
              "type": "string"
            },
            "description": "Uma pessoa em vez da equipe (só com view=now e view=period)"
          }
        ],
        "responses": {
          "200": {
            "description": "view=now sem memberId: access, now, activePeople, rows, totals, needsYou, median, stages, truncated. view=now com memberId: access, now, isSelf, member, median, stages, truncated. view=period: access, now, current (rows e totals, ou member, weeks e loss), previous (sempre null), measuredSince. view=tasks: view (team ou mine), access, now, today, e rows (memberId, name, type human ou ai, removed, open, overdue, dueToday, noDueDate), unassigned, totals, median e truncated, ou, para quem só vê o próprio, memberId, counts, items e truncated. view=tasks_period: view (period), access, fromDay, toDay, days (day, created, completed), created, completed, onTime, late, noDueDate, medianMs (null com menos de 5 concluídas), byKind (human, ai, unassigned; null para quem só vê o próprio) e truncated. Uma tarefa com dois responsáveis conta na linha dos dois e uma vez em totals. As visões now e period trazem notMeasured. Tempos em milissegundos; valores por moeda. notMeasured lista os campos sem medição: ignore o valor deles, mesmo 0. Em view=period a medição começa em measuredSince (assignments: recebidos e conversão; assignmentsLive: tempos até responder, sem resposta e esperando; metrics: mensagens, tempo de resposta, ganhos e perdidos); antes desse dia, ou com ele null, o número é 'não medido', não zero, e num período que começa antes ele só conta dali em diante",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "access": {
                      "type": "string",
                      "enum": [
                        "team",
                        "self"
                      ]
                    },
                    "now": {
                      "type": "number",
                      "description": "Instante de referência (ms, minuto cheio, relógio do servidor)"
                    },
                    "notMeasured": {
                      "type": "array",
                      "items": { "type": "string" },
                      "description": "Campos sem medição (em view=period, no período inteiro): o valor deles não vale, nem quando é 0"
                    }
                  },
                  "additionalProperties": true
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/BadRequest"
          },
          "401": {
            "$ref": "#/components/responses/Unauthorized"
          },
          "403": {
            "$ref": "#/components/responses/Forbidden"
          },
          "404": {
            "description": "memberId não é de uma pessoa desta organização (um agente de IA não tem ficha)"
          },
          "500": {
            "$ref": "#/components/responses/InternalError"
          }
        }
      }
    },
    "/api/v1/lead-sources": {
      "get": {
        "tags": ["Fontes"],
        "summary": "Listar fontes de leads",
        "description": "Retorna todas as fontes de captação de leads da organização. Requer permissão leads: view_own na chave de API.",
        "operationId": "listLeadSources",
        "responses": {
          "200": {
            "description": "Lista de fontes",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "sources": { "type": "array", "items": { "$ref": "#/components/schemas/LeadSource" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks": {
      "get": {
        "tags": ["Tarefas"],
        "summary": "Listar tarefas",
        "description": "Retorna tarefas da organização com filtros opcionais. Requer permissão tasks: view_own na chave de API.",
        "operationId": "listTasks",
        "parameters": [
          { "name": "status", "in": "query", "schema": { "type": "string", "enum": ["pending", "in_progress", "completed", "cancelled"] }, "description": "Filtrar por status" },
          { "name": "priority", "in": "query", "schema": { "type": "string", "enum": ["low", "medium", "high", "urgent"] }, "description": "Filtrar por prioridade" },
          { "name": "assignedTo", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por responsável" },
          { "name": "leadId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por lead" },
          { "name": "contactId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por contato" },
          { "name": "type", "in": "query", "schema": { "type": "string", "enum": ["task", "reminder"] }, "description": "Filtrar por tipo" },
          { "name": "activityType", "in": "query", "schema": { "type": "string", "enum": ["todo", "call", "email", "follow_up", "meeting", "research"] }, "description": "Filtrar por tipo de atividade" },
          { "name": "dueBefore", "in": "query", "schema": { "type": "number" }, "description": "Data limite antes de (timestamp ms)" },
          { "name": "dueAfter", "in": "query", "schema": { "type": "number" }, "description": "Data limite após (timestamp ms)" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200, "maximum": 500 }, "description": "Limite de resultados" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de tarefas",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "tasks": { "type": "array", "items": { "$ref": "#/components/schemas/Task" } },
                    "nextCursor": { "type": "string", "nullable": true },
                    "hasMore": { "type": "boolean" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/get": {
      "get": {
        "tags": ["Tarefas"],
        "summary": "Obter tarefa",
        "description": "Retorna os dados de uma tarefa específica pelo ID. Requer permissão tasks: view_own na chave de API.",
        "operationId": "getTask",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID da tarefa" }
        ],
        "responses": {
          "200": {
            "description": "Dados da tarefa",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "task": { "$ref": "#/components/schemas/Task" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/my": {
      "get": {
        "tags": ["Tarefas"],
        "summary": "Minhas tarefas",
        "description": "Retorna tarefas pendentes e em andamento do agente autenticado. Requer permissão tasks: view_own na chave de API.",
        "operationId": "getMyTasks",
        "responses": {
          "200": {
            "description": "Tarefas do agente",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "tasks": { "type": "array", "items": { "$ref": "#/components/schemas/Task" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/overdue": {
      "get": {
        "tags": ["Tarefas"],
        "summary": "Tarefas atrasadas",
        "description": "Lista tarefas com data de vencimento no passado e status pendente ou em andamento, da que venceu mais recentemente para a mais antiga (prazo desc). Tarefa sem prazo não aparece. Cursor = nextCursor da página anterior; cursor fora do formato (inclusive o de antes desta ordem) responde 400: recomece sem cursor. Requer permissão tasks: view_own na chave de API.",
        "operationId": "getOverdueTasks",
        "parameters": [
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200, "maximum": 500 }, "description": "Limite de resultados" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Tarefas atrasadas",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "tasks": { "type": "array", "items": { "$ref": "#/components/schemas/Task" } },
                    "nextCursor": { "type": "string", "nullable": true },
                    "hasMore": { "type": "boolean" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/search": {
      "get": {
        "tags": ["Tarefas"],
        "summary": "Buscar tarefas",
        "description": "Busca tarefas por texto (título, descrição). Requer permissão tasks: view_own na chave de API.",
        "operationId": "searchTasks",
        "parameters": [
          { "name": "q", "in": "query", "required": true, "schema": { "type": "string" }, "description": "Texto de busca" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 50, "maximum": 100 }, "description": "Limite de resultados" }
        ],
        "responses": {
          "200": {
            "description": "Tarefas encontradas",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "tasks": { "type": "array", "items": { "$ref": "#/components/schemas/Task" } }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/create": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Criar tarefa",
        "description": "Cria uma nova tarefa ou lembrete. Requer permissão tasks: edit_own na chave de API.",
        "operationId": "createTask",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                  "title": { "type": "string", "description": "Título da tarefa" },
                  "type": { "type": "string", "enum": ["task", "reminder"], "default": "task", "description": "Tipo" },
                  "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"], "default": "medium", "description": "Prioridade" },
                  "activityType": { "type": "string", "enum": ["todo", "call", "email", "follow_up", "meeting", "research"], "description": "Tipo de atividade CRM" },
                  "description": { "type": "string", "description": "Descrição detalhada" },
                  "dueDate": { "oneOf": [{ "type": "number" }, { "type": "string", "format": "date-time" }], "description": "Data de vencimento: timestamp ms (abaixo de 1e11 = segundos = 400) ou ISO 8601: com Z/offset é o instante; SEM offset é lido no FUSO DA ORGANIZAÇÃO; só a data = 23:59 daquele dia no fuso da organização (como o app); data impossível = 400" },
                  "leadId": { "type": "string", "description": "ID do lead associado" },
                  "contactId": { "type": "string", "description": "ID do contato associado" },
                  "assignedTo": { "type": "string", "description": "ID do membro responsável" },
                  "recurrence": {
                    "type": "object",
                    "properties": {
                      "pattern": { "type": "string", "enum": ["daily", "weekly", "biweekly", "monthly"], "description": "Padrão de recorrência" },
                      "endDate": { "type": "number", "description": "Data final da recorrência (timestamp ms)" }
                    }
                  },
                  "checklist": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string" }, "title": { "type": "string" }, "completed": { "type": "boolean" } } }, "description": "Itens do checklist" },
                  "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Tarefa criada",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "taskId": { "type": "string", "description": "ID da tarefa criada" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/update": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Atualizar tarefa",
        "description": "Atualiza campos de uma tarefa existente. Requer permissão tasks: edit_own na chave de API. Com edit_own, escreve nas PRÓPRIAS tarefas (criadas pelo membro da chave ou com ele entre os responsáveis); na de outro = 403, salvo papéis cujo padrão já é edit_own (agent, ai). edit_all escreve em todas.",
        "operationId": "updateTask",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskId"],
                "properties": {
                  "taskId": { "type": "string", "description": "ID da tarefa" },
                  "title": { "type": "string", "description": "Novo título" },
                  "description": { "type": "string", "description": "Nova descrição" },
                  "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"], "description": "Nova prioridade" },
                  "activityType": { "type": "string", "enum": ["todo", "call", "email", "follow_up", "meeting", "research"], "description": "Novo tipo de atividade" },
                  "dueDate": { "oneOf": [{ "type": "number" }, { "type": "string", "format": "date-time" }], "description": "Nova data de vencimento: timestamp ms (abaixo de 1e11 = segundos = 400) ou ISO 8601: com Z/offset é o instante; SEM offset é lido no FUSO DA ORGANIZAÇÃO; só a data = 23:59 daquele dia no fuso da organização (como o app); data impossível = 400" },
                  "tags": { "type": "array", "items": { "type": "string" }, "description": "Novas tags" },
                  "checklist": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string" }, "title": { "type": "string" }, "completed": { "type": "boolean" } } }, "description": "Substitui a lista inteira" },
                  "assignedTo": { "type": "string", "nullable": true, "description": "Já é responsável = nada muda (os demais ficam); senão vira o responsável único (mesma regra de /tasks/assign); null = sem responsável; ausente = não muda; inválido = 400 citando assignedTo" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/complete": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Concluir tarefa",
        "description": "Marca uma tarefa como concluída. Requer permissão tasks: edit_own na chave de API. Com edit_own, escreve nas PRÓPRIAS tarefas (criadas pelo membro da chave ou com ele entre os responsáveis); na de outro = 403, salvo papéis cujo padrão já é edit_own (agent, ai). edit_all escreve em todas.",
        "operationId": "completeTask",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskId"],
                "properties": {
                  "taskId": { "type": "string", "description": "ID da tarefa" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/delete": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Excluir tarefa",
        "description": "Remove uma tarefa permanentemente. Requer permissão tasks: edit_own na chave de API. Com edit_own, escreve nas PRÓPRIAS tarefas (criadas pelo membro da chave ou com ele entre os responsáveis); na de outro = 403, salvo papéis cujo padrão já é edit_own (agent, ai). edit_all escreve em todas.",
        "operationId": "deleteTask",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskId"],
                "properties": {
                  "taskId": { "type": "string", "description": "ID da tarefa a excluir" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/assign": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Atribuir tarefa",
        "description": "Atribui ou desatribui uma tarefa a um membro da equipe. Requer permissão tasks: edit_own na chave de API. Com edit_own, escreve nas PRÓPRIAS tarefas (criadas pelo membro da chave ou com ele entre os responsáveis); na de outro = 403, salvo papéis cujo padrão já é edit_own (agent, ai). edit_all escreve em todas.",
        "operationId": "assignTask",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskId"],
                "properties": {
                  "taskId": { "type": "string", "description": "ID da tarefa" },
                  "assignedTo": { "type": "string", "description": "ID do membro (omita para desatribuir)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/snooze": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Definir lembrete",
        "description": "Define um lembrete para uma tarefa. Requer permissão tasks: edit_own na chave de API. Com edit_own, escreve nas PRÓPRIAS tarefas (criadas pelo membro da chave ou com ele entre os responsáveis); na de outro = 403, salvo papéis cujo padrão já é edit_own (agent, ai). edit_all escreve em todas.",
        "operationId": "snoozeTask",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskId", "snoozedUntil"],
                "properties": {
                  "taskId": { "type": "string", "description": "ID da tarefa" },
                  "snoozedUntil": { "type": "number", "description": "Data/hora do lembrete (timestamp ms)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/bulk": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Operações em lote",
        "description": "Executa operações em lote em múltiplas tarefas (completar, deletar, atribuir). Requer permissão tasks: edit_own na chave de API. Com edit_own, escreve nas PRÓPRIAS tarefas (criadas pelo membro da chave ou com ele entre os responsáveis); na de outro = 403, salvo papéis cujo padrão já é edit_own (agent, ai). edit_all escreve em todas.",
        "operationId": "bulkTaskUpdate",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskIds", "action"],
                "properties": {
                  "taskIds": { "type": "array", "items": { "type": "string" }, "description": "IDs das tarefas" },
                  "action": { "type": "string", "enum": ["complete", "delete", "assign"], "description": "Ação a executar" },
                  "assignedTo": { "type": "string", "description": "ID do membro (apenas para ação assign)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/comments": {
      "get": {
        "tags": ["Tarefas"],
        "summary": "Listar comentários de tarefa",
        "description": "Retorna comentários de uma tarefa com paginação. Requer permissão tasks: view_own na chave de API.",
        "operationId": "listTaskComments",
        "parameters": [
          { "name": "taskId", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID da tarefa" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 200, "maximum": 500 }, "description": "Limite de resultados" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" }
        ],
        "responses": {
          "200": {
            "description": "Lista de comentários",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "comments": { "type": "array", "items": { "$ref": "#/components/schemas/TaskComment" } },
                    "nextCursor": { "type": "string", "nullable": true },
                    "hasMore": { "type": "boolean" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/tasks/comments/add": {
      "post": {
        "tags": ["Tarefas"],
        "summary": "Adicionar comentário",
        "description": "Adiciona um comentário a uma tarefa. Requer permissão tasks: edit_own na chave de API.",
        "operationId": "addTaskComment",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["taskId", "content"],
                "properties": {
                  "taskId": { "type": "string", "description": "ID da tarefa" },
                  "content": { "type": "string", "description": "Conteúdo do comentário" },
                  "mentionedUserIds": { "type": "array", "items": { "type": "string" }, "description": "IDs de membros mencionados" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Comentário adicionado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "commentId": { "type": "string", "description": "ID do comentário criado" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/audit-logs": {
      "get": {
        "tags": ["Auditoria"],
        "summary": "Listar logs de auditoria",
        "description": "Retorna logs de auditoria da organização com filtros e paginação por cursor. Requer permissão auditLogs: view na chave de API.",
        "operationId": "listAuditLogs",
        "parameters": [
          { "name": "entityType", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por tipo de entidade (ex: lead, contact)" },
          { "name": "action", "in": "query", "schema": { "type": "string", "enum": ["create", "update", "delete", "move", "assign", "handoff"] }, "description": "Filtrar por ação" },
          { "name": "severity", "in": "query", "schema": { "type": "string", "enum": ["low", "medium", "high", "critical"] }, "description": "Filtrar por severidade" },
          { "name": "actorId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por ID do ator" },
          { "name": "startDate", "in": "query", "schema": { "type": "number" }, "description": "Timestamp inicial (ms)" },
          { "name": "endDate", "in": "query", "schema": { "type": "number" }, "description": "Timestamp final (ms)" },
          { "name": "cursor", "in": "query", "schema": { "type": "string" }, "description": "Cursor para paginação (o nextCursor da resposta anterior); fora do formato = 400 invalid_cursor" },
          { "name": "limit", "in": "query", "schema": { "type": "integer", "maximum": 200 }, "description": "Limite de resultados" }
        ],
        "responses": {
          "200": {
            "description": "Lista de logs de auditoria",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "logs": { "type": "array", "items": { "$ref": "#/components/schemas/AuditLog" } },
                    "nextCursor": { "type": "string", "description": "Cursor para a próxima página" },
                    "hasMore": { "type": "boolean", "description": "Indica se há mais resultados" }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events": {
      "get": {
        "tags": ["Calendario"],
        "summary": "Listar eventos do calendario",
        "description": "Retorna eventos do calendario em um intervalo de datas com filtros opcionais. Inclui eventos que sobrepoem o intervalo. Cursor ordenado por inicio; truncated=true indica que o teto de leitura foi atingido. Requer permissão agenda: view_own (view_all para ver eventos de todos).",
        "operationId": "listCalendarEvents",
        "parameters": [
          { "name": "startDate", "in": "query", "required": true, "schema": { "type": "number" }, "description": "Inicio do intervalo (timestamp ms)" },
          { "name": "endDate", "in": "query", "required": true, "schema": { "type": "number" }, "description": "Fim do intervalo (timestamp ms)" },
          { "name": "assignedTo", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por responsavel" },
          { "name": "eventType", "in": "query", "schema": { "type": "string", "enum": ["call", "meeting", "follow_up", "demo", "task", "reminder", "other"] }, "description": "Filtrar por tipo de evento" },
          { "name": "status", "in": "query", "schema": { "type": "string", "enum": ["scheduled", "completed", "cancelled"] }, "description": "Filtrar por status" },
          { "name": "leadId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por lead" },
          { "name": "contactId", "in": "query", "schema": { "type": "string" }, "description": "Filtrar por contato" },
          { "name": "includeTasks", "in": "query", "schema": { "type": "boolean", "default": true }, "description": "Incluir tarefas com dueDate no intervalo" }
        ],
        "responses": {
          "200": {
            "description": "Lista de eventos",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "events": { "type": "array", "items": { "$ref": "#/components/schemas/CalendarEvent" } }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/get": {
      "get": {
        "tags": ["Calendario"],
        "summary": "Obter evento",
        "description": "Retorna os dados de um evento especifico pelo ID. Requer permissão tasks: view_own na chave de API.",
        "operationId": "getCalendarEvent",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do evento" }
        ],
        "responses": {
          "200": {
            "description": "Dados do evento",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "event": { "$ref": "#/components/schemas/CalendarEvent" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/create": {
      "post": {
        "tags": ["Calendario"],
        "summary": "Criar evento",
        "description": "Cria um novo evento no calendario. Requer permissão agenda: edit na chave de API (altera qualquer evento da organização). Chave antiga sem a categoria agenda herda o nível de tasks (edit_own/edit_all/full viram edit).",
        "operationId": "createCalendarEvent",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["title", "eventType", "startTime", "endTime"],
                "properties": {
                  "title": { "type": "string", "description": "Titulo do evento" },
                  "eventType": { "type": "string", "enum": ["call", "meeting", "follow_up", "demo", "task", "reminder", "other"], "description": "Tipo do evento" },
                  "startTime": { "type": "number", "description": "Inicio (timestamp ms)" },
                  "endTime": { "type": "number", "description": "Fim (timestamp ms)" },
                  "allDay": { "type": "boolean", "default": false, "description": "Evento de dia inteiro" },
                  "description": { "type": "string", "description": "Descricao" },
                  "leadId": { "type": "string", "description": "ID do lead associado" },
                  "contactId": { "type": "string", "description": "ID do contato associado" },
                  "assignedTo": { "type": "string", "description": "ID do responsavel" },
                  "attendees": { "type": "array", "items": { "type": "string" }, "description": "IDs dos participantes" },
                  "location": { "type": "string", "description": "Local" },
                  "meetingUrl": { "type": "string", "description": "URL da reuniao" },
                  "recurrence": { "type": "object", "properties": { "pattern": { "type": "string", "enum": ["daily", "weekly", "biweekly", "monthly"] }, "endDate": { "type": "number" } } },
                  "notes": { "type": "string", "description": "Notas" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Evento criado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "eventId": { "type": "string", "description": "ID do evento criado" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/update": {
      "post": {
        "tags": ["Calendario"],
        "summary": "Atualizar evento",
        "description": "Atualiza campos de um evento existente. Requer permissão agenda: edit na chave de API (altera qualquer evento da organização). Chave antiga sem a categoria agenda herda o nível de tasks (edit_own/edit_all/full viram edit).",
        "operationId": "updateCalendarEvent",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["eventId"],
                "properties": {
                  "eventId": { "type": "string", "description": "ID do evento" },
                  "title": { "type": "string" },
                  "description": { "type": "string" },
                  "eventType": { "type": "string", "enum": ["call", "meeting", "follow_up", "demo", "task", "reminder", "other"] },
                  "startTime": { "type": "number" },
                  "endTime": { "type": "number" },
                  "allDay": { "type": "boolean" },
                  "location": { "type": "string" },
                  "meetingUrl": { "type": "string" },
                  "notes": { "type": "string" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/delete": {
      "post": {
        "tags": ["Calendario"],
        "summary": "Excluir evento",
        "description": "Remove um evento do calendario. Exclui tambem eventos recorrentes filhos. Requer permissão agenda: edit na chave de API (altera qualquer evento da organização). Chave antiga sem a categoria agenda herda o nível de tasks (edit_own/edit_all/full viram edit).",
        "operationId": "deleteCalendarEvent",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["eventId"],
                "properties": {
                  "eventId": { "type": "string", "description": "ID do evento" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/reschedule": {
      "post": {
        "tags": ["Calendario"],
        "summary": "Reagendar evento",
        "description": "Reagenda um evento para novo horario. Se newEndTime nao for fornecido, a duracao original e mantida. Requer permissão agenda: edit na chave de API (altera qualquer evento da organização). Chave antiga sem a categoria agenda herda o nível de tasks (edit_own/edit_all/full viram edit).",
        "operationId": "rescheduleCalendarEvent",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["eventId", "newStartTime"],
                "properties": {
                  "eventId": { "type": "string", "description": "ID do evento" },
                  "newStartTime": { "type": "number", "description": "Novo inicio (timestamp ms)" },
                  "newEndTime": { "type": "number", "description": "Novo fim (timestamp ms, opcional)" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/complete": {
      "post": {
        "tags": ["Calendario"],
        "summary": "Concluir evento",
        "description": "Marca um evento como concluido. Se o evento tiver recorrencia, gera automaticamente a proxima instancia. Requer permissão agenda: edit na chave de API (altera qualquer evento da organização). Chave antiga sem a categoria agenda herda o nível de tasks (edit_own/edit_all/full viram edit).",
        "operationId": "completeCalendarEvent",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["eventId"],
                "properties": {
                  "eventId": { "type": "string", "description": "ID do evento" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/calendar/events/cancel": {
      "post": {
        "tags": ["Calendario"],
        "summary": "Cancelar evento",
        "description": "Marca um evento agendado como cancelado. Requer permissão agenda: edit na chave de API (altera qualquer evento da organização). Chave antiga sem a categoria agenda herda o nível de tasks (edit_own/edit_all/full viram edit).",
        "operationId": "cancelCalendarEvent",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["eventId"],
                "properties": {
                  "eventId": { "type": "string", "description": "ID do evento" }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/exports": {
      "post": {
        "tags": ["Dados"],
        "summary": "Criar exportação",
        "description": "Cria um job assíncrono de exportação e o coloca na fila. Combinações válidas: scope=entity exige format=csv e entity; scope=full_backup exige format=json. Só um job de exportação ativo por organização. Requer settings: manage.",
        "operationId": "createExportJob",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["format", "scope"],
                "properties": {
                  "format": { "type": "string", "enum": ["csv", "json"], "description": "csv para exportação por entidade, json para backup completo" },
                  "scope": { "type": "string", "enum": ["entity", "full_backup"], "description": "entity = uma tabela em CSV; full_backup = backup JSON da organização" },
                  "entity": { "type": "string", "enum": ["contacts", "leads", "tasks"], "description": "Obrigatório quando scope=entity" },
                  "columns": { "type": "array", "items": { "type": "string" }, "description": "Subconjunto de colunas do CSV (opcional; padrão = todas)" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Job criado e enfileirado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "jobId": { "type": "string", "description": "ID do job de exportação" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      },
      "get": {
        "tags": ["Dados"],
        "summary": "Listar exportações",
        "description": "Últimos 20 jobs de exportação da organização, do mais recente para o mais antigo. Requer settings: manage.",
        "operationId": "listExportJobs",
        "responses": {
          "200": {
            "description": "Lista de jobs",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "jobs": { "type": "array", "items": { "$ref": "#/components/schemas/ExportJob" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/exports/get": {
      "get": {
        "tags": ["Dados"],
        "summary": "Consultar exportação",
        "description": "Estado de um job de exportação (use para acompanhar progress.processed até status=completed). Requer settings: manage.",
        "operationId": "getExportJob",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do job de exportação" }
        ],
        "responses": {
          "200": {
            "description": "Job encontrado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": { "job": { "$ref": "#/components/schemas/ExportJob" } }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/exports/download": {
      "get": {
        "tags": ["Dados"],
        "summary": "Baixar arquivo da exportação",
        "description": "Devolve o arquivo gerado como anexo (Content-Disposition: attachment). Só funciona com status=completed e antes de expiresAt (7 dias); depois disso o blob é apagado pelo cron e a rota responde 404. Requer settings: manage.",
        "operationId": "downloadExportJob",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do job de exportação" }
        ],
        "responses": {
          "200": {
            "description": "Arquivo da exportação",
            "headers": {
              "Content-Disposition": { "schema": { "type": "string" }, "description": "attachment; filename=\\"hnbcrm-contatos-2026-08-23.csv\\"" }
            },
            "content": {
              "text/csv": { "schema": { "type": "string" } },
              "application/json": { "schema": { "type": "string" } }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports": {
      "post": {
        "tags": ["Dados"],
        "summary": "Criar importação",
        "description": "Cria um job de importação de CSV e dispara a detecção de cabeçalhos (status inicial mapping). Envie o conteúdo em csv (máx. 5 MB no corpo) OU o fileId de um upload prévio via /api/v1/files (fileType import_file, máx. 10 MB). Só um job de importação ativo por organização. Requer settings: manage.",
        "operationId": "createImportJob",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["entity", "duplicateStrategy", "fileName"],
                "properties": {
                  "entity": { "type": "string", "enum": ["contacts", "leads"], "description": "Entidade de destino" },
                  "duplicateStrategy": { "type": "string", "enum": ["skip", "update", "create"], "description": "O que fazer quando o contato já existe (match por email, depois telefone)" },
                  "fileName": { "type": "string", "description": "Nome do arquivo (aparece no histórico)" },
                  "csv": { "type": "string", "description": "Conteúdo do CSV embutido (máx. 5 MB). Alternativa a fileId" },
                  "fileId": { "type": "string", "description": "ID de um arquivo já salvo via /api/v1/files. Alternativa a csv" }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Job criado; a detecção de cabeçalhos roda em segundo plano",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "success": { "type": "boolean", "const": true },
                    "jobId": { "type": "string", "description": "ID do job de importação" },
                    "fileId": { "type": "string", "description": "ID do arquivo (o criado a partir do csv embutido, ou o informado)" }
                  }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      },
      "get": {
        "tags": ["Dados"],
        "summary": "Listar importações",
        "description": "Últimos 20 jobs de importação da organização. Requer settings: manage.",
        "operationId": "listImportJobs",
        "responses": {
          "200": {
            "description": "Lista de jobs",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "jobs": { "type": "array", "items": { "$ref": "#/components/schemas/ImportJob" } }
                  }
                }
              }
            }
          },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports/get": {
      "get": {
        "tags": ["Dados"],
        "summary": "Consultar importação",
        "description": "Estado de um job de importação, incluindo detectedHeaders, suggestedMapping, mapping, dryRun e progress. Requer settings: manage.",
        "operationId": "getImportJob",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do job de importação" }
        ],
        "responses": {
          "200": {
            "description": "Job encontrado",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": { "job": { "$ref": "#/components/schemas/ImportJob" } }
                }
              }
            }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports/mapping": {
      "post": {
        "tags": ["Dados"],
        "summary": "Definir mapeamento",
        "description": "Define o mapeamento coluna do arquivo → campo do CRM. As chaves são os CABEÇALHOS CRUS do arquivo. Valores: nome do campo (firstName, email, title, boardName, ...), cf:<chave> para campo personalizado, ou __ignore__ para ignorar a coluna. Alterar o mapeamento invalida o dry-run anterior. Só antes da execução. Requer settings: manage.",
        "operationId": "updateImportMapping",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["jobId", "mapping"],
                "properties": {
                  "jobId": { "type": "string", "description": "ID do job de importação" },
                  "mapping": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Objeto { \\"Cabeçalho do arquivo\\": \\"campo\\" }", "example": { "Nome": "firstName", "E-mail": "email", "Observações": "__ignore__" } }
                }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports/preview": {
      "post": {
        "tags": ["Dados"],
        "summary": "Rodar dry-run",
        "description": "Enfileira o dry-run (status previewing). Quando terminar, o job fica em preview_ready com o resumo em dryRun — consulte por /api/v1/imports/get. Requer settings: manage.",
        "operationId": "runImportPreview",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["jobId"],
                "properties": { "jobId": { "type": "string", "description": "ID do job de importação" } }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports/confirm": {
      "post": {
        "tags": ["Dados"],
        "summary": "Confirmar importação",
        "description": "Executa a importação de verdade, em lotes de 50 linhas (status running → completed | completed_with_errors). Só a partir de preview_ready e com pelo menos uma linha válida. Requer settings: manage.",
        "operationId": "confirmImport",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["jobId"],
                "properties": { "jobId": { "type": "string", "description": "ID do job de importação" } }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports/rollback": {
      "post": {
        "tags": ["Dados"],
        "summary": "Desfazer importação",
        "description": "Apaga os registros criados e reverte os atualizados pela importação (status rolling_back e depois rolled_back). Para jobs completed, completed_with_errors ou failed que já tinham começado a gravar; leads criados saem pela exclusão normal (audit + lead.deleted). Efeitos colaterais já disparados (atividades, webhooks) não são revertidos. Requer settings: manage.",
        "operationId": "rollbackImport",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": ["jobId"],
                "properties": { "jobId": { "type": "string", "description": "ID do job de importação" } }
              }
            }
          }
        },
        "responses": {
          "200": { "$ref": "#/components/responses/Success" },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    },
    "/api/v1/imports/failed-rows": {
      "get": {
        "tags": ["Dados"],
        "summary": "Baixar linhas com erro",
        "description": "CSV com as linhas que falharam (colunas originais + coluna \\"erro\\"), para corrigir e reimportar. Devolve corpo vazio quando não há erros. Requer settings: manage.",
        "operationId": "getImportFailedRows",
        "parameters": [
          { "name": "id", "in": "query", "required": true, "schema": { "type": "string" }, "description": "ID do job de importação" }
        ],
        "responses": {
          "200": {
            "description": "CSV das linhas com erro",
            "headers": {
              "Content-Disposition": { "schema": { "type": "string" }, "description": "attachment; filename=\\"erros-contatos.csv\\"" }
            },
            "content": { "text/csv": { "schema": { "type": "string" } } }
          },
          "400": { "$ref": "#/components/responses/BadRequest" },
          "401": { "$ref": "#/components/responses/Unauthorized" },
          "403": { "$ref": "#/components/responses/Forbidden" },
          "404": { "$ref": "#/components/responses/NotFound" },
          "500": { "$ref": "#/components/responses/InternalError" }
        }
      }
    }
  },
  "components": {
    "securitySchemes": {
      "ApiKeyAuth": {
        "type": "apiKey",
        "in": "header",
        "name": "X-API-Key",
        "description": "Chave de API vinculada a um membro da equipe e organização. A chave é armazenada como hash SHA-256. As permissões efetivas são resolvidas na ordem chave > membro > padrão do papel e conferidas em toda rota /api/v1 (403 quando insuficientes). Rate limit: 300 requisições por minuto por chave (429 ao exceder)."
      }
    },
    "schemas": {
      "Lead": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do lead" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "title": { "type": "string", "description": "Título do lead" },
          "contactId": { "type": "string", "description": "ID do contato associado" },
          "boardId": { "type": "string", "description": "ID do board (pipeline)" },
          "stageId": { "type": "string", "description": "ID do estágio atual" },
          "assignedTo": { "type": "string", "description": "ID do membro responsável" },
          "assignee": { "description": "Responsável; null = sem responsável; ausente na sincronização por updatedSince", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "value": { "type": "number", "description": "Valor monetário" },
          "currency": { "type": "string", "description": "Código da moeda" },
          "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"], "description": "Prioridade" },
          "temperature": { "type": "string", "enum": ["cold", "warm", "hot"], "description": "Temperatura" },
          "sourceId": { "type": "string", "description": "ID da fonte de captação" },
          "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags" },
          "customFields": { "type": "object", "additionalProperties": true, "description": "Campos personalizados" },
          "conversationStatus": { "type": "string", "enum": ["new", "active", "waiting", "closed"], "description": "Status da conversa" },
          "closedAt": { "type": "number", "description": "Timestamp de fechamento" },
          "closedType": { "type": "string", "enum": ["won", "lost"], "description": "Tipo de fechamento" },
          "closedOwnerId": { "type": "string", "description": "De quem é o fechamento: ID do membro, shared (número compartilhado) ou none (sem responsável). Fixado ao fechar, não muda se o lead for reatribuído (num fechamento em lote grande, shared pode ser provisório por alguns segundos, até o crédito ser decidido); ausente = lead aberto ou fechamento não registrado" },
          "assignedAt": { "type": "number", "description": "Timestamp (ms) de quando o lead foi atribuído à pessoa atual; ausente = sem pessoa ou atribuição não registrada" },
          "importedAt": { "type": "number", "description": "Timestamp (ms) da importação que criou o lead; ausente = não veio de importação (ou de uma anterior a este campo)" },
          "pendingAssignmentId": { "type": "string", "description": "Presente só enquanto a equipe ainda não respondeu ao cliente depois da atribuição (ID interno do registro)" },
          "lastCustomerMessageAt": { "type": "number", "description": "Timestamp (ms) da última mensagem do cliente; ausente = nunca escreveu" },
          "lastHumanMessageAt": { "type": "number", "description": "Timestamp (ms) da última mensagem de uma pessoa da equipe (app, API, celular)" },
          "lastAiMessageAt": { "type": "number", "description": "Timestamp (ms) da última mensagem da IA enviada" },
          "lastTeamContactAt": { "type": "number", "description": "Timestamp (ms) do último contato NOSSO: o maior entre lastHumanMessageAt e lastAiMessageAt. É a medida do filtro noTeamContactForDays" },
          "lastAutomatedMessageAt": { "type": "number", "description": "Timestamp (ms) da última mensagem automática (campanha, boas-vindas, agenda); nunca conta como contato da equipe. Os cinco carimbos mudam a cada mensagem e os webhooks de lead (payload mínimo) NÃO os trazem; leia pela API" }
        }
      },
      "Contact": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do contato" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "firstName": { "type": "string", "description": "Primeiro nome" },
          "lastName": { "type": "string", "description": "Sobrenome" },
          "email": { "type": "string", "description": "Email" },
          "phone": { "type": "string", "description": "Telefone" },
          "company": { "type": "string", "description": "Empresa" },
          "title": { "type": "string", "description": "Cargo" },
          "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags" },
          "city": { "type": "string", "description": "Cidade" },
          "state": { "type": "string", "description": "Estado" },
          "country": { "type": "string", "description": "País" },
          "industry": { "type": "string", "description": "Indústria" },
          "relation": { "type": "string", "enum": ["customer", "personal", "team", "supplier", "partner", "automated"], "description": "Tipo de contato (ausente = não classificado, tratado como cliente)" },
          "customFields": { "type": "object", "additionalProperties": true, "description": "Campos personalizados" }
        }
      },
      "Conversation": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único da conversa" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "leadId": { "type": "string", "description": "ID do lead associado" },
          "channel": { "type": "string", "enum": ["whatsapp", "telegram", "email", "webchat", "internal", "instagram", "messenger"], "description": "Canal da conversa" },
          "status": { "type": "string", "enum": ["active", "closed"], "description": "Status da conversa" },
          "contactRelation": { "type": "string", "enum": ["customer", "personal", "team", "supplier", "partner", "automated"], "description": "Espelho do tipo de contato (fora do comercial = a IA não atende)" },
          "messageCount": { "type": "integer", "description": "Total de mensagens" },
          "assignee": { "description": "Responsável pelo LEAD da conversa; null = sem responsável; ausente em view=compact e na sincronização por updatedSince", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] }
        }
      },
      "Message": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único da mensagem" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "conversationId": { "type": "string", "description": "ID da conversa" },
          "leadId": { "type": "string", "description": "ID do lead" },
          "direction": { "type": "string", "enum": ["inbound", "outbound", "internal"], "description": "Direção da mensagem" },
          "senderId": { "type": "string", "description": "ID do remetente" },
          "sender": { "description": "Membro que enviou; null em mensagem do contato", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "senderType": { "type": "string", "enum": ["contact", "human", "ai"], "description": "Tipo do remetente" },
          "content": { "type": "string", "description": "Conteúdo da mensagem" },
          "contentType": { "type": "string", "enum": ["text", "image", "file", "audio"], "description": "Tipo do conteúdo" },
          "isInternal": { "type": "boolean", "description": "Nota interna" }
        }
      },
      "Handoff": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do handoff" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "leadId": { "type": "string", "description": "ID do lead" },
          "conversationId": { "type": "string", "nullable": true, "description": "ID da conversa de origem (nulo quando não pôde ser resolvida)" },
          "fromMemberId": { "type": "string", "description": "ID do membro solicitante" },
          "toMemberId": { "type": "string", "description": "ID do membro destino" },
          "fromMember": { "description": "Quem pediu o repasse", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "toMember": { "description": "Destino; null = qualquer pessoa da equipe", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "acceptedBy": { "description": "Quem aceitou; null = ainda não aceito", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "reason": { "type": "string", "description": "Motivo do handoff" },
          "summary": { "type": "string", "description": "Resumo da conversa" },
          "suggestedActions": { "type": "array", "items": { "type": "string" }, "description": "Ações sugeridas" },
          "status": { "type": "string", "enum": ["pending", "accepted", "rejected", "canceled"], "description": "Status do handoff" }
        }
      },
      "Board": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do board" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "name": { "type": "string", "description": "Nome do board" },
          "description": { "type": "string", "description": "Descrição" },
          "color": { "type": "string", "description": "Cor de exibição" },
          "isDefault": { "type": "boolean", "description": "Se é o board padrão para novos leads" },
          "order": { "type": "integer", "description": "Ordem de exibição" }
        }
      },
      "Stage": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do estágio" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "boardId": { "type": "string", "description": "ID do board pai" },
          "name": { "type": "string", "description": "Nome do estágio" },
          "color": { "type": "string", "description": "Cor de exibição" },
          "order": { "type": "integer", "description": "Ordem de exibição" },
          "isClosedWon": { "type": "boolean", "description": "Marca como estágio de ganho" },
          "isClosedLost": { "type": "boolean", "description": "Marca como estágio de perda" },
          "attentionAfterDays": { "type": "integer", "minimum": 1, "maximum": 365, "description": "Aviso 'sem contato nosso há X dias' (Requer atenção › Sem contato). Ausente = desligado. Ignorado em etapas de ganho/perda. Somente leitura pela API (configurado no app)." }
        }
      },
      "MemberCard": {
        "type": "object",
        "description": "Pessoa da equipe embutida em outro registro (assignee de lead, conversa e tarefa; creator da tarefa; author do comentário; sender da mensagem; fromMember, toMember e acceptedBy do handoff). Os demais dados do membro ficam em GET /api/v1/team-members, com chave que tenha team: view.",
        "properties": {
          "_id": { "type": "string", "description": "ID do membro" },
          "name": { "type": "string", "description": "Nome" },
          "type": { "type": "string", "enum": ["human", "ai"], "description": "Pessoa ou agente de IA" },
          "role": { "type": "string", "enum": ["admin", "manager", "agent", "ai"], "description": "Papel" },
          "status": { "type": "string", "enum": ["active", "inactive", "busy"], "description": "Situação" },
          "email": { "type": "string", "description": "Só para chave com team: view, quando o membro tem e-mail. Chaves de papel agent e ai não têm team: view por padrão" },
          "removed": { "type": "boolean", "description": "true = a pessoa saiu da equipe (mesmo sentido de GET /api/v1/team-members)" },
          "agentProfile": { "type": "object", "description": "Só em membro de IA com perfil", "properties": { "kind": { "type": "string" } } }
        },
        "required": ["_id", "name", "type", "role", "status", "removed"]
      },
      "TeamMember": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do membro" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "name": { "type": "string", "description": "Nome de exibição" },
          "email": { "type": "string", "description": "Email (humanos)" },
          "role": { "type": "string", "enum": ["admin", "manager", "agent", "ai"], "description": "Papel na equipe" },
          "type": { "type": "string", "enum": ["human", "ai"], "description": "Tipo de membro" },
          "status": { "type": "string", "enum": ["active", "inactive", "busy"], "description": "Status atual" },
          "capabilities": { "type": "array", "items": { "type": "string" }, "description": "Capacidades do membro" },
          "permissions": { "type": "object", "nullable": true, "description": "Permissões RBAC granulares (9 categorias). Null = usar padrões do papel" },
          "mustChangePassword": { "type": "boolean", "description": "Força troca de senha no próximo login" },
          "invitedBy": { "type": "string", "nullable": true, "description": "ID do membro que convidou" }
        }
      },
      "FieldDefinition": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único da definição" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "name": { "type": "string", "description": "Nome de exibição" },
          "key": { "type": "string", "description": "Chave única para armazenamento" },
          "type": { "type": "string", "enum": ["text", "number", "boolean", "date", "select", "multiselect"], "description": "Tipo do campo" },
          "entityType": { "type": "string", "enum": ["lead", "contact"], "description": "Tipo de entidade (null = ambos)" },
          "options": { "type": "array", "items": { "type": "string" }, "description": "Opções para select/multiselect" },
          "isRequired": { "type": "boolean", "description": "Se o campo é obrigatório" },
          "order": { "type": "integer", "description": "Ordem de exibição" }
        }
      },
      "Activity": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único da atividade" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "leadId": { "type": "string", "description": "ID do lead" },
          "type": { "type": "string", "description": "Tipo da atividade" },
          "actorId": { "type": "string", "description": "ID do ator" },
          "actorType": { "type": "string", "enum": ["human", "ai", "system"], "description": "Tipo do ator" },
          "content": { "type": "string", "description": "Conteúdo da atividade" },
          "metadata": { "type": "object", "additionalProperties": true, "description": "Metadados adicionais" },
          "createdAt": { "type": "number", "description": "Timestamp de criação" }
        }
      },
      "LeadSource": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único da fonte" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "name": { "type": "string", "description": "Nome da fonte" },
          "type": { "type": "string", "enum": ["website", "social", "email", "phone", "referral", "api", "other"], "description": "Tipo da fonte" },
          "isActive": { "type": "boolean", "description": "Se está ativa" }
        }
      },
      "Task": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único da tarefa" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "title": { "type": "string", "description": "Título da tarefa" },
          "description": { "type": "string", "description": "Descrição detalhada" },
          "type": { "type": "string", "enum": ["task", "reminder"], "description": "Tipo" },
          "status": { "type": "string", "enum": ["pending", "in_progress", "completed", "cancelled"], "description": "Status" },
          "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"], "description": "Prioridade" },
          "activityType": { "type": "string", "enum": ["todo", "call", "email", "follow_up", "meeting", "research"], "description": "Tipo de atividade CRM" },
          "dueDate": { "type": "number", "description": "Data de vencimento (timestamp ms)" },
          "completedAt": { "type": "number", "description": "Timestamp de conclusão" },
          "snoozedUntil": { "type": "number", "description": "Adiada até (timestamp ms)" },
          "leadId": { "type": "string", "description": "ID do lead associado" },
          "contactId": { "type": "string", "description": "ID do contato associado" },
          "assignedTo": { "type": "string", "description": "ID do membro responsável (sempre = assigneeIds[0])" },
          "assigneeIds": { "type": "array", "items": { "type": "string" }, "description": "IDs de todos os responsáveis, humanos ou IA" },
          "createdBy": { "type": "string", "description": "ID do criador" },
          "assignee": { "description": "Responsável principal; null = sem responsável; ausente em GET /tasks/my e na sincronização por updatedSince", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "creator": { "description": "Quem criou; só em GET /tasks/get", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "recurrence": {
            "type": "object",
            "properties": {
              "pattern": { "type": "string", "enum": ["daily", "weekly", "biweekly", "monthly"] },
              "endDate": { "type": "number" }
            }
          },
          "recurrenceSourceId": { "type": "string", "description": "Instância anterior na cadeia de recorrência (linhagem)" },
          "parentTaskId": { "type": "string", "description": "Tarefa pai — hierarquia de subtarefas" },
          "blockedBy": { "type": "array", "items": { "type": "string" }, "description": "IDs de tarefas bloqueadoras — apenas informativo, não bloqueia conclusão" },
          "projectId": { "type": "string", "description": "ID do projeto/lista de tarefas" },
          "columnId": { "type": "string", "description": "ID da coluna do kanban dentro do projeto" },
          "order": { "type": "number", "description": "Posição manual dentro da coluna" },
          "labelIds": { "type": "array", "items": { "type": "string" }, "description": "IDs das etiquetas com cor" },
          "reminderMinutesBefore": { "type": "number", "description": "Minutos antes do vencimento para disparar lembrete antecipado" },
          "preDueReminderSentAt": { "type": "number", "description": "Timestamp em que o lembrete antecipado foi enviado (uso interno)" },
          "checklist": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string" }, "title": { "type": "string" }, "completed": { "type": "boolean" } } } },
          "tags": { "type": "array", "items": { "type": "string" }, "description": "Tags" }
        }
      },
      "TaskComment": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do comentário" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "taskId": { "type": "string", "description": "ID da tarefa" },
          "authorId": { "type": "string", "description": "ID do autor" },
          "author": { "description": "Quem escreveu", "oneOf": [{ "$ref": "#/components/schemas/MemberCard" }, { "type": "null" }] },
          "authorType": { "type": "string", "enum": ["human", "ai"], "description": "Tipo do autor" },
          "content": { "type": "string", "description": "Conteúdo do comentário" },
          "mentionedUserIds": { "type": "array", "items": { "type": "string" }, "description": "IDs mencionados" }
        }
      },
      "CalendarEvent": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID unico do evento" },
          "_creationTime": { "type": "number", "description": "Timestamp de criacao" },
          "organizationId": { "type": "string", "description": "ID da organizacao" },
          "title": { "type": "string", "description": "Titulo do evento" },
          "description": { "type": "string", "description": "Descricao" },
          "eventType": { "type": "string", "enum": ["call", "meeting", "follow_up", "demo", "task", "reminder", "other"], "description": "Tipo do evento" },
          "startTime": { "type": "number", "description": "Inicio (timestamp ms)" },
          "endTime": { "type": "number", "description": "Fim (timestamp ms)" },
          "allDay": { "type": "boolean", "description": "Evento de dia inteiro" },
          "status": { "type": "string", "enum": ["scheduled", "completed", "cancelled"], "description": "Status do evento" },
          "leadId": { "type": "string", "description": "ID do lead associado" },
          "contactId": { "type": "string", "description": "ID do contato associado" },
          "taskId": { "type": "string", "description": "ID da tarefa vinculada" },
          "attendees": { "type": "array", "items": { "type": "string" }, "description": "IDs dos participantes" },
          "createdBy": { "type": "string", "description": "ID do criador" },
          "assignedTo": { "type": "string", "description": "ID do responsavel" },
          "location": { "type": "string", "description": "Local" },
          "meetingUrl": { "type": "string", "description": "URL da reuniao" },
          "color": { "type": "string", "description": "Cor customizada" },
          "recurrence": { "type": "object", "properties": { "pattern": { "type": "string", "enum": ["daily", "weekly", "biweekly", "monthly"] }, "endDate": { "type": "number" } } },
          "parentEventId": { "type": "string", "description": "ID do evento pai (recorrencia)" },
          "notes": { "type": "string", "description": "Notas adicionais" },
          "createdAt": { "type": "number", "description": "Timestamp de criacao" },
          "updatedAt": { "type": "number", "description": "Timestamp de atualizacao" }
        }
      },
      "AuditLog": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID único do log" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "entityType": { "type": "string", "description": "Tipo da entidade (ex: lead, contact)" },
          "entityId": { "type": "string", "description": "ID da entidade" },
          "action": { "type": "string", "enum": ["create", "update", "delete", "move", "assign", "handoff"], "description": "Ação realizada" },
          "actorId": { "type": "string", "description": "ID do ator" },
          "actorType": { "type": "string", "enum": ["human", "ai", "system"], "description": "Tipo do ator" },
          "changes": {
            "type": "object",
            "properties": {
              "before": { "type": "object", "additionalProperties": true, "description": "Estado anterior" },
              "after": { "type": "object", "additionalProperties": true, "description": "Estado posterior" }
            },
            "description": "Alterações realizadas"
          },
          "description": { "type": "string", "description": "Descrição legível da ação" },
          "severity": { "type": "string", "enum": ["low", "medium", "high", "critical"], "description": "Severidade" },
          "createdAt": { "type": "number", "description": "Timestamp de criação" }
        }
      },
      "ExportJob": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID do job" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "requestedBy": { "type": "string", "description": "Membro que solicitou" },
          "status": { "type": "string", "enum": ["queued", "running", "completed", "failed", "expired"], "description": "Estado do job (expired = concluído cujo arquivo já foi removido após 7 dias)" },
          "format": { "type": "string", "enum": ["csv", "json"], "description": "Formato do arquivo" },
          "scope": { "type": "string", "enum": ["entity", "full_backup"], "description": "Escopo da exportação" },
          "entity": { "type": "string", "enum": ["contacts", "leads", "tasks"], "description": "Entidade exportada (scope=entity)" },
          "columns": { "type": "array", "items": { "type": "string" }, "description": "Colunas escolhidas para o CSV" },
          "progress": {
            "type": "object",
            "properties": {
              "processed": { "type": "number", "description": "Registros já processados" },
              "total": { "type": "number", "description": "Total conhecido (quando disponível)" },
              "currentEntity": { "type": "string", "description": "Tabela sendo lida no momento" }
            }
          },
          "resultFileName": { "type": "string", "description": "Nome do arquivo gerado" },
          "resultSize": { "type": "number", "description": "Tamanho do arquivo em bytes" },
          "rowCount": { "type": "number", "description": "Linhas (CSV) ou documentos (backup) exportados" },
          "error": { "type": "string", "description": "Mensagem de erro quando status=failed" },
          "expiresAt": { "type": "number", "description": "Timestamp em que o arquivo é apagado (7 dias)" },
          "createdAt": { "type": "number", "description": "Timestamp de criação" },
          "startedAt": { "type": "number", "description": "Timestamp de início da execução" },
          "finishedAt": { "type": "number", "description": "Timestamp de término" }
        }
      },
      "ImportJob": {
        "type": "object",
        "properties": {
          "_id": { "type": "string", "description": "ID do job" },
          "_creationTime": { "type": "number", "description": "Timestamp de criação" },
          "organizationId": { "type": "string", "description": "ID da organização" },
          "requestedBy": { "type": "string", "description": "Membro que solicitou" },
          "status": { "type": "string", "enum": ["mapping", "previewing", "preview_ready", "running", "completed", "completed_with_errors", "failed", "rolling_back", "rolled_back", "canceled"], "description": "Estado do wizard" },
          "entity": { "type": "string", "enum": ["contacts", "leads"], "description": "Entidade de destino" },
          "fileId": { "type": "string", "description": "Arquivo CSV de origem (tabela files). Ausente na importação de contatos do celular (source phone_vcf)" },
          "source": { "type": "string", "enum": ["phone_vcf"], "description": "phone_vcf = Importar contatos do celular (só pelo app); ausente = importação de CSV" },
          "createLeads": { "type": "boolean", "description": "Importação do celular: opção Criar lead no funil estava ligada" },
          "heartbeatAt": { "type": "number", "description": "Último lote gravado; job running sem batimento há 15 min é encerrado como failed" },
          "fileName": { "type": "string", "description": "Nome do arquivo" },
          "detectedHeaders": { "type": "array", "items": { "type": "string" }, "description": "Cabeçalhos detectados no arquivo, na ordem original" },
          "suggestedMapping": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Mapeamento sugerido — chaves são os cabeçalhos crus" },
          "mapping": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Mapeamento em uso — chaves são os cabeçalhos crus" },
          "duplicateStrategy": { "type": "string", "enum": ["skip", "update", "create"], "description": "Tratamento de duplicatas" },
          "matchFields": { "type": "array", "items": { "type": "string" }, "description": "Campos usados no match de duplicata (contatos: email, phone)" },
          "dryRun": {
            "type": "object",
            "description": "Resultado da pré-visualização (status preview_ready)",
            "properties": {
              "totalRows": { "type": "number" },
              "validRows": { "type": "number" },
              "errorRows": { "type": "number" },
              "newRows": { "type": "number" },
              "updateRows": { "type": "number" },
              "skipRows": { "type": "number" },
              "sampleErrors": { "type": "array", "description": "Até 50 erros de amostra", "items": { "type": "object", "properties": { "row": { "type": "number" }, "field": { "type": "string" }, "message": { "type": "string" } } } },
              "preview": { "type": "array", "description": "Até 10 linhas já mapeadas", "items": { "type": "object", "additionalProperties": true } }
            }
          },
          "progress": {
            "type": "object",
            "properties": {
              "processed": { "type": "number" },
              "total": { "type": "number" },
              "created": { "type": "number" },
              "updated": { "type": "number" },
              "skipped": { "type": "number" },
              "failed": { "type": "number" }
            }
          },
          "error": { "type": "string", "description": "Mensagem de erro quando status=failed" },
          "createdAt": { "type": "number", "description": "Timestamp de criação" },
          "startedAt": { "type": "number", "description": "Timestamp de início da execução" },
          "finishedAt": { "type": "number", "description": "Timestamp de término" }
        }
      }
    },
    "responses": {
      "Success": {
        "description": "Operação realizada com sucesso",
        "content": {
          "application/json": {
            "schema": {
              "type": "object",
              "properties": {
                "success": { "type": "boolean", "const": true }
              }
            }
          }
        }
      },
      "BadRequest": {
        "description": "Requisição inválida — parâmetros obrigatórios ausentes ou inválidos (cursor de lista fora do formato: code invalid_cursor)",
        "content": {
          "application/json": {
            "schema": {
              "type": "object",
              "properties": {
                "error": { "type": "string", "description": "Mensagem de erro" },
                "code": { "oneOf": [{ "type": "integer", "example": 400 }, { "type": "string", "enum": ["invalid_cursor"] }] }
              }
            }
          }
        }
      },
      "Unauthorized": {
        "description": "Não autorizado — chave de API ausente ou inválida",
        "content": {
          "application/json": {
            "schema": {
              "type": "object",
              "properties": {
                "error": { "type": "string", "description": "Mensagem de erro" },
                "code": { "type": "integer", "example": 401 }
              }
            }
          }
        }
      },
      "Forbidden": {
        "description": "Permissão insuficiente — a chave de API não tem a categoria/nível exigidos pela rota (ver a descrição da operação). Corpo: {\\\"error\\\": \\\"Permissão insuficiente\\\", \\\"code\\\": 403}",
        "content": {
          "application/json": {
            "schema": {
              "type": "object",
              "properties": {
                "error": { "type": "string", "description": "Mensagem de erro" },
                "code": { "type": "integer", "example": 403 }
              }
            }
          }
        }
      },
      "NotFound": {
        "description": "Recurso não encontrado",
        "content": {
          "application/json": {
            "schema": {
              "type": "object",
              "properties": {
                "error": { "type": "string", "description": "Mensagem de erro" },
                "code": { "type": "integer", "example": 404 }
              }
            }
          }
        }
      },
      "InternalError": {
        "description": "Erro interno do servidor",
        "content": {
          "application/json": {
            "schema": {
              "type": "object",
              "properties": {
                "error": { "type": "string", "description": "Mensagem de erro" },
                "code": { "type": "integer", "example": 500 }
              }
            }
          }
        }
      }
    }
  }
}`;

/**
 * Spec servida: o texto acima + a Agenda v2 (I1), montada como objeto em `openapiScheduling.ts` (sem escape de aspas),
 * + o catálogo de itens (`openapiCatalog.ts`) + o feed de eventos e o catálogo de webhooks (`openapiEvents.ts`).
 * Serializada UMA vez no carregamento do módulo; `openapiSpec.test.ts` valida o JSON e o casamento com `ROUTE_PERMISSIONS`.
 */
function buildSpec(): string {
  const spec = JSON.parse(OPENAPI_BASE) as {
    tags: unknown[];
    paths: Record<string, unknown>;
    webhooks?: Record<string, unknown>;
    components: { schemas: Record<string, unknown> };
  };
  spec.tags.push(SCHEDULING_TAG);
  Object.assign(spec.paths, SCHEDULING_PATHS);
  Object.assign(spec.components.schemas, SCHEDULING_SCHEMAS);
  spec.webhooks = { ...(spec.webhooks ?? {}), ...SCHEDULING_WEBHOOKS };
  spec.tags.push(CATALOG_ITEMS_TAG);
  Object.assign(spec.paths, CATALOG_ITEMS_PATHS);
  Object.assign(spec.components.schemas, CATALOG_ITEMS_SCHEMAS);
  // Feed de eventos e sincronização incremental (frente M): webhooks do catálogo único, rotas /events e updatedSince.
  spec.tags.push(EVENTS_TAG);
  Object.assign(spec.paths, EVENTS_PATHS);
  addSyncParams(spec.paths);
  spec.webhooks = { ...CATALOG_WEBHOOKS, ...spec.webhooks };
  return JSON.stringify(spec, null, 2);
}

export const OPENAPI_SPEC = buildSpec();
