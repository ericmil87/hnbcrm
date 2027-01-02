/**
 * Registry ESTÁTICO de tools de IA — a superfície completa que os modelos podem
 * chamar. Nada de resolução dinâmica por nome: os executores (copilot.ts /
 * attendant.ts) fazem switch explícito sobre estes nomes e injetam os IDs de
 * escopo (organizationId, teamMemberId, conversationId…) — o modelo NUNCA
 * fornece esses IDs (por isso eles não aparecem em `parameters`).
 *
 * Segurança validada em build (agentToolSecurity.test.ts):
 *  - nenhum nome do TOOL_DENYLIST pode aparecer aqui;
 *  - toda tool declara `resultFields` (whitelist de campos de saída) e nenhum
 *    campo casa SECRET_FIELD_PATTERN — executores DEVEM projetar o retorno via
 *    projectToolResult() antes de devolvê-lo ao modelo;
 *  - `parameters` não pode conter campos de escopo injetados pelo runtime.
 */
import type { LostReasonKey } from "./lostReasons";
import type { PermissionCategory } from "./permissions";
import { SCHED_ATTENDANT_TOOLS } from "./schedAttendantTools";
import { SCHED_COPILOT_READ_TOOLS, SCHED_COPILOT_WRITE_TOOLS } from "./schedCopilotTools";
import { TEAM_REPORT_TOOL_SPEC } from "./teamCopilotTool";

export interface AgentToolSpec {
  name: string;
  description: string;
  /** JSON Schema dos parâmetros VISÍVEIS ao modelo (sem IDs de escopo). */
  parameters: Record<string, unknown>;
  /** Gate RBAC aplicado server-side via assertAgentCan no executor. */
  permission: { category: PermissionCategory; level: string };
  /** "groupAgent" = a IA que responde DENTRO de um grupo (F4), sem tools de lead. */
  audience: "copilot" | "attendant" | "both" | "groupAgent";
  effect: "read" | "write" | "destructive";
  /** Whitelist de campos que o executor pode devolver ao modelo. */
  resultFields: string[];
}

/**
 * Campos que o runtime injeta e o modelo jamais controla.
 *
 * `groupChatId`/`groupPostId` entraram na lista pelo review de segurança nº 11:
 * hoje nenhuma tool do agente DE GRUPO aceita id (o par sala/conversa vem do
 * CLAIM), mas nada quebrava se uma futura aceitasse — e aí o modelo passaria a
 * escolher em qual sala publicar. As tools do COPILOTO continuam recebendo os
 * dois do modelo, pelo mesmo mecanismo que já isenta `leadId`/`contactId`: o
 * copiloto navega a org com o RBAC do usuário e o executor revalida a org.
 */
export const INJECTED_PARAM_NAMES = [
  "organizationId",
  "teamMemberId",
  "agentMemberId",
  "conversationId",
  "leadId",
  "contactId",
  "groupChatId",
  "groupPostId",
  // v0.60 — follow-up da IA. `taskId` estava fora da lista por descuido: o
  // teste de build passaria em silêncio com uma tool que o expusesse, e aí o
  // modelo escolheria QUAL tarefa concluir (o "own" de `tasks: edit_own` não é
  // imposto em lugar nenhum hoje). `resolveFollowUp` recebe um ÍNDICE ORDINAL,
  // resolvido no servidor contra a lista da conversa — o modelo nunca vê ids.
  "taskId",
  "followUpId",
  // Agenda v2 (D1): as tools de horário do atendente não recebem id nenhum do modelo — o serviço vai por NOME, a data
  // por token relativo e o horário por CÓDIGO DE OFERTA (`h4`) emitido nesta conversa. Ids de agendamento, serviço,
  // recurso e oferta (com `appointmentId` a remarcação/cancelamento do D1b) nunca são parâmetro.
  "appointmentId",
  "serviceId",
  "resourceId",
  "offerId",
  // B3: remarcar/cancelar apontam o horário pela ref curta do envelope (`a1`) ou pelo código emitido (`h…`/`c…`), nunca pelo id do alvo.
  "rescheduleOfId",
] as const;

function schema(properties: Record<string, unknown>, required: string[]): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}

// ── Tools do ATENDENTE: escopadas ao registro do atendimento em curso. ──
// Zero tools de listagem org-wide, zero destrutivas, zero settings/equipe/canais.
// O contexto (histórico, lead, contato) é INJETADO pelo runtime — o atendente
// não "busca", ele já recebe o que precisa.
export const ATTENDANT_TOOLS: AgentToolSpec[] = [
  {
    name: "replyToCustomer",
    description:
      "Envia (ou, em modo sugestão, rascunha) a resposta ao cliente desta conversa. Use uma única vez por turno, ao final.",
    parameters: schema(
      {
        text: { type: "string", description: "Texto da resposta em português (curto e direto)" },
        imageUrl: {
          type: "string",
          description:
            "URL do flyer/imagem do evento, SOMENTE copiada do campo `image` de um resultado de consultarAgenda deste turno. Envia a imagem com `text` como legenda.",
        },
      },
      ["text"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status", "messageId", "mode", "imageUrl"],
  },
  {
    // v0.64 — agenda externa (fonte de verdade fora do CRM). LEITURA pura,
    // executada na action com `fetch`; só é oferecida quando a org configurou
    // `agentProfile.externalAgenda`. O resultado é dado de terceiro: vai pelo
    // envelope de tool result e passa por normalizeAgendaEvents (whitelist).
    name: "consultarAgenda",
    description:
      "Consulta as próximas datas REAIS da casa (fonte de verdade). Use SEMPRE antes de falar de data, valor, vaga, local ou inscrição de qualquer evento/curso. Nunca cite data ou valor de memória. Chame SOZINHA e espere o resultado antes de responder.",
    parameters: schema(
      {
        categoria: {
          type: "string",
          description:
            "Opcional: uma palavra do nome ou da categoria do evento, como a casa a chama (a resposta traz em categoriasDisponiveis as categorias que existem). Na dúvida, NÃO filtre: sem filtro vêm todos os eventos abertos.",
        },
      },
      []
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "attendant",
    effect: "read",
    resultFields: ["status", "eventos", "total", "categoriasDisponiveis", "filtroSemResultado", "erro"],
  },
  {
    // Catálogo de produtos (módulo `catalog`): LEITURA. Só é oferecida com o
    // módulo ligado. Devolve produtos SEM valores (marcadores): lib/catalogAi.
    name: "consultarCatalogo",
    description:
      "Procura produtos no catálogo da empresa (fonte de verdade). Use SEMPRE antes de falar de um produto, preço ou disponibilidade que não esteja em catalogo_encontrado. Chame SOZINHA e espere o resultado antes de responder.",
    parameters: schema(
      {
        busca: {
          type: "string",
          description: "Nome, marca, categoria ou código do produto, em poucas palavras",
        },
      },
      ["busca"]
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "attendant",
    effect: "read",
    resultFields: ["status", "produtos", "total", "mais_opcoes", "combina_com", "categorias", "orientacao", "erro"],
  },
  {
    // Recomendação pelo perfil (lib/catalogProfile): LEITURA. Só existe com o
    // catálogo ligado E vocabulário criado. O servidor filtra e escreve o motivo.
    name: "recomendarProdutos",
    description:
      "Recomenda produtos do catálogo pelo que o cliente quer (ocasião, gosto, uso, necessidade), usando as características da empresa. Use quando ele não pedir um produto pelo nome. Chame SOZINHA e espere o resultado.",
    parameters: schema(
      {
        perfil: {
          type: "array",
          description: "Características pedidas, com os valores escritos como na lista da empresa",
          items: {
            type: "object",
            properties: {
              caracteristica: { type: "string", description: "Nome da característica, ex.: Ocasião" },
              valores: { type: "array", items: { type: "string" }, description: "Valores pedidos, ex.: [\"noite\"]" },
            },
            required: ["caracteristica", "valores"],
          },
        },
        tipo: { type: "string", description: "Tipo de produto, se o cliente disse (ex.: perfume, hidratante)" },
      },
      ["perfil"]
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "attendant",
    effect: "read",
    resultFields: ["status", "produtos", "ignorados", "parcial", "orientacao", "erro"],
  },
  {
    // Pedido do catálogo: o servidor busca os preços, soma e escreve o resumo (lib/catalogOrder).
    name: "montarPedido",
    description:
      "Guarda e calcula o pedido do cliente com os preços do catálogo. Use quando ele escolher, tirar ou trocar produtos, perguntar quanto deu ou for fechar. Chame SOZINHA e espere o resultado; para mostrar o pedido escreva {{pedido}} na resposta.",
    parameters: schema(
      {
        acao: {
          type: "string",
          enum: ["adicionar", "remover", "definir", "ver", "limpar"],
          description: "adicionar = só os itens novos; remover = itens a tirar; definir = lista inteira; ver = mostrar o total; limpar = cancelar",
        },
        itens: {
          type: "array",
          description: "Itens da ação (não envie em ver e limpar)",
          items: {
            type: "object",
            properties: {
              produto: { type: "string", description: "Nome exato do produto, como foi mostrado ao cliente (ou o código ref, ex.: p1)" },
              variacao: { type: "string", description: "Cor, tamanho ou outra variação escolhida, se houver" },
              quantidade: { type: "integer", description: "Quantidade pedida (sem ela vale 1; em remover, sai tudo)" },
            },
            required: ["produto"],
          },
        },
        entrega: { type: "boolean", description: "true se o cliente quer entrega (o frete não entra na soma)" },
      },
      ["acao"]
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "attendant",
    effect: "read",
    resultFields: ["status", "problemas", "produtos", "pedido_atual", "orientacao", "erro"],
  },
  {
    name: "moveThisLead",
    description:
      "Move o lead deste atendimento para outro estágio do funil (use o nome exato de um estágio listado no contexto). Para um estágio de PERDA (lead perdido) o campo reason é obrigatório.",
    parameters: schema(
      {
        stageName: { type: "string", description: "Nome exato do estágio de destino" },
        reason: {
          type: "string",
          description:
            "Motivo curto do fechamento (até 200 caracteres). OBRIGATÓRIO ao mover para um estágio de perda (ex.: 'achou caro', 'comprou com outro'); opcional nos demais. Nunca inclua telefone, link ou documento.",
        },
      },
      ["stageName"]
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status", "stageName"],
  },
  {
    name: "scheduleFollowUp",
    description:
      "Agenda um follow-up para esta conversa: no dia e hora marcados VOCÊ MESMA relê o histórico e decide se manda mensagem. Use sempre que combinar um retorno ('te chamo amanhã de manhã', 'confirmo o pagamento até sexta'). Informe dueAtLocal com a data da régua 'Próximos dias'. A ferramenta devolve a HORA EFETIVA em 'quando' — diga ao cliente exatamente essa hora, porque fora do horário de atendimento o sistema empurra para a próxima abertura.",
    parameters: schema(
      {
        title: { type: "string", description: "Título curto do follow-up (o que você vai fazer)" },
        dueAtLocal: {
          type: "string",
          description:
            'Data e hora LOCAIS no formato "AAAA-MM-DDTHH:mm" (preferido — use a régua de datas do seu contexto)',
        },
        dueInHours: {
          type: "number",
          description: 'Alternativa a dueAtLocal: prazo em horas a partir de agora (ex.: 2 = "daqui a duas horas")',
        },
        note: {
          type: "string",
          description:
            "Lembrete PARA VOCÊ do que verificar no dia (ex.: 'conferir se o comprovante chegou'). Máx. 200 caracteres. Nunca escreva aqui preço, link ou chave Pix que o cliente tenha dito.",
        },
        executor: {
          type: "string",
          enum: ["ai", "team"],
          description:
            'Quem faz: "ai" (você mesma, default) ou "team" (vira tarefa para um humano, quando exige uma pessoa)',
        },
      },
      ["title"]
    ),
    permission: { category: "tasks", level: "edit_own" },
    audience: "attendant",
    effect: "write",
    // Sem `taskId`: o modelo não precisa de id nenhum (resolveFollowUp usa
    // índice ordinal) e devolvê-lo só ampliaria a superfície.
    resultFields: ["status", "quando", "dueAt", "aviso", "executor"],
  },
  {
    name: "resolveFollowUp",
    description:
      "Encerra ou remarca um follow-up SEU desta conversa. Use 'not_needed' quando o assunto já se resolveu (o cliente mandou o comprovante, já comprou, já respondeu) — assim você não cobra à toa. Use 'reschedule' quando a pessoa pedir outro dia. No turno de follow-up, sem 'index', a ferramenta age sobre o follow-up do momento.",
    parameters: schema(
      {
        outcome: {
          type: "string",
          enum: ["not_needed", "reschedule"],
          description: "not_needed = não precisa mais; reschedule = remarcar",
        },
        index: {
          type: "number",
          description:
            'Número do item na lista "SEUS FOLLOW-UPS PENDENTES NESTA CONVERSA" (1, 2, 3…). Omita durante um turno de follow-up.',
        },
        dueAtLocal: {
          type: "string",
          description: 'reschedule: nova data e hora locais "AAAA-MM-DDTHH:mm"',
        },
        dueInHours: { type: "number", description: "reschedule: alternativa em horas" },
        reason: { type: "string", description: "Motivo curto, para a equipe ler na tarefa" },
      },
      ["outcome"]
    ),
    permission: { category: "tasks", level: "edit_own" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status", "quando", "aviso"],
  },
  {
    name: "qualifyThisLead",
    description:
      "Atualiza a qualificação BANT do lead deste atendimento com o que a conversa revelou.",
    parameters: schema(
      {
        budget: { type: "boolean", description: "Tem orçamento?" },
        authority: { type: "boolean", description: "Fala com quem decide?" },
        need: { type: "boolean", description: "Tem necessidade real?" },
        timeline: { type: "boolean", description: "Tem prazo definido?" },
      },
      []
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status", "score", "movedTo"],
  },
  {
    name: "updateThisContact",
    description:
      "Salva nome e/ou e-mail do contato deste atendimento assim que a pessoa se apresentar (ex.: 'meu nome é Maria').",
    parameters: schema(
      {
        firstName: { type: "string", description: "Primeiro nome do contato" },
        lastName: { type: "string", description: "Sobrenome (se informado)" },
        email: { type: "string", description: "E-mail (apenas se a pessoa informar)" },
      },
      []
    ),
    permission: { category: "contacts", level: "edit" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status"],
  },
  {
    name: "updateThisLeadInfo",
    description:
      "Atualiza dados do lead deste atendimento conforme a conversa revela: título, valor estimado, temperatura e os CAMPOS A CAPTURAR listados no contexto (use exatamente as chaves e opções listadas).",
    parameters: schema(
      {
        title: { type: "string", description: "Título curto do lead (ex.: nome + interesse)" },
        value: { type: "number", description: "Valor estimado do negócio (número, se souber)" },
        temperature: {
          type: "string",
          enum: ["cold", "warm", "hot"],
          description: "Temperatura do lead",
        },
        fields: {
          type: "object",
          description:
            "Campos a capturar: objeto {chave: valor} usando SOMENTE as chaves/opções listadas no contexto",
          additionalProperties: true,
        },
      },
      []
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status", "updated"],
  },
  {
    name: "requestHandoff",
    description:
      "Escala este atendimento para um humano AGORA (cliente pediu, assunto sensível, fora do escopo, ou baixa confiança). Inclua um resumo útil — o humano que assumir vê seu contexto. Num follow-up, a equipe é avisada por tarefa e você continua atendendo.",
    parameters: schema(
      {
        reason: { type: "string", description: "Motivo curto do repasse" },
        summary: { type: "string", description: "Resumo do atendimento até aqui" },
        suggestedActions: {
          type: "array",
          items: { type: "string" },
          description: "Próximos passos sugeridos ao humano",
        },
      },
      ["reason", "summary"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status", "handoffId"],
  },
  // Guardrail anti-bot (v0.65): a camada do MODELO. A heurística determinística
  // (lib/botGuard.ts) pega o ping-pong depois de algumas rodadas; esta tool
  // deixa o próprio atendente parar na PRIMEIRA mensagem claramente automática.
  // Executa nos DOIS modos (como requestHandoff) e DESCARTA o replyToCustomer
  // do mesmo turno — responder a um robô é exatamente o loop que ela evita. Só
  // é oferecida com o guard ligado no perfil (`agentProfile.botGuard`).
  {
    name: "flagAutomatedSender",
    description:
      "Use quando a mensagem do outro lado for claramente de um sistema automático (auto-resposta, confirmação de ticket/protocolo, boletim/propaganda em massa, outro assistente virtual). NÃO responda ao cliente nesse turno — chame só esta ferramenta: o atendimento vai para verificação humana.",
    parameters: schema(
      {
        reason: {
          type: "string",
          description: "Por que parece automático (curto, ex.: 'auto-resposta com número de ticket')",
        },
      },
      ["reason"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "attendant",
    effect: "write",
    resultFields: ["status"],
  },
  // Agenda v2 (D1): consultar horários e propor agendamento. Só entram na run com o módulo `scheduling` ligado, IA
  // ativa, política `schedSettings.ai` e ao menos um serviço e um recurso (`schedulingAi.internalContextBlock`).
  ...SCHED_ATTENDANT_TOOLS,
];

// ── Tools do AGENTE DE GRUPO (F4, D6): a superfície mais estreita do produto. ──
// Três tools e nada mais. Sem tools de LEAD/CONTATO de propósito: numa sala de
// grupo não existe lead (a conversa não tem `leadId`), e dar a elas um id
// qualquer seria escrever no CRM por causa de uma frase de um desconhecido.
// Tudo o que o agente sabe chega INJETADO no contexto do turno.
export const GROUP_AGENT_TOOLS: AgentToolSpec[] = [
  {
    name: "replyToGroup",
    description:
      "Publica (ou, em modo sugestão, rascunha) a sua resposta NO GRUPO — todos os membros leem. Use uma única vez por turno.",
    parameters: schema(
      {
        text: {
          type: "string",
          description: "Texto curto da resposta em português (até 3 linhas)",
        },
        mentionKeys: {
          type: "array",
          items: { type: "string" },
          description:
            "Opcional: chaves de participantes a mencionar, EXATAMENTE como aparecem em participantes[].chave no contexto",
        },
      },
      ["text"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "groupAgent",
    effect: "write",
    resultFields: ["status", "messageId", "mode"],
  },
  {
    // Nome próprio (não `requestHandoff`): os nomes de tool são únicos no
    // registry inteiro, e o repasse de grupo cria um handoff SEM lead.
    name: "requestGroupHandoff",
    description:
      "Chama um humano do time para esta conversa de grupo (assunto sensível, reclamação grave, pedido explícito de atendente). Depois avise no grupo, em uma linha, que já acionou a equipe.",
    parameters: schema(
      {
        reason: { type: "string", description: "Motivo curto do repasse" },
        summary: {
          type: "string",
          description: "Resumo do que está acontecendo no grupo, para quem assumir",
        },
      },
      ["reason"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "groupAgent",
    effect: "write",
    resultFields: ["status", "handoffId"],
  },
  {
    name: "flagOpportunity",
    description:
      "Avisa a equipe de que um membro do grupo demonstrou intenção de compra ou pediu orçamento. NÃO cria lead nem manda mensagem privada — só notifica uma pessoa do time, que decide.",
    parameters: schema(
      {
        participantKey: {
          type: "string",
          description: "A chave do participante, como aparece em participantes[].chave no contexto",
        },
        summary: { type: "string", description: "O que a pessoa quer, em até 140 caracteres" },
      },
      ["participantKey", "summary"]
    ),
    permission: { category: "leads", level: "view_own" },
    audience: "groupAgent",
    effect: "write",
    resultFields: ["status"],
  },
];

/** `leadId` das ferramentas de atendimento. Vale nas duas superfícies: o bloco de foco só existe no Telegram, e citar o canal aqui fazia o modelo falar dele no painel web. */
const CONVERSATION_LEAD_ID = {
  type: "string",
  description: "ID do lead da conversa (de um resultado que você viu). Omita só se houver um bloco CONVERSA EM FOCO.",
};

// ── Tools de LEITURA do copiloto: age como o usuário (RBAC dele, enforçado
// server-side). Sem nenhuma rota que retorne credencial — configs só mascaradas. ──
export const COPILOT_READ_TOOLS: AgentToolSpec[] = [
  {
    name: "getPipelineOverview",
    description:
      "Visão geral do funil: boards, estágios e contagem/valor de leads por estágio.",
    parameters: schema(
      { boardName: { type: "string", description: "Opcional: nome do board específico" } },
      []
    ),
    permission: { category: "leads", level: "view_all" },
    audience: "copilot",
    effect: "read",
    resultFields: ["boards"],
  },
  {
    name: "listLeads",
    description:
      "Lista leads com filtros (estágio, responsável, temperatura, prioridade, período de criação). " +
      "Devolve também count (quantos batem com os filtros), totalValue e currency — use para 'quantos leads chegaram hoje e qual o valor'. " +
      "Cada lead traz createdAt/updatedAt/lastActivityAt/closedAt como {iso, label} no fuso da organização, origem, etapa, funil, responsável e telefone do contato.",
    parameters: schema(
      {
        stageName: { type: "string" },
        assigneeName: { type: "string" },
        temperature: { type: "string", enum: ["cold", "warm", "hot"] },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        createdAfter: {
          type: "string",
          description: "Criados a partir de: 'hoje', 'ontem', 'esta_semana', 'este_mes' ou data ISO (AAAA-MM-DD) / data-hora ISO. Fuso da organização.",
        },
        createdBefore: {
          type: "string",
          description: "Criados antes do FIM de: 'hoje', 'ontem', 'esta_semana', 'este_mes' ou data ISO (exclusivo).",
        },
        orderBy: { type: "string", enum: ["createdAt", "updatedAt", "lastActivityAt"], description: "Ordem decrescente (padrão createdAt)" },
        limit: { type: "number" },
      },
      []
    ),
    permission: { category: "leads", level: "view_all" },
    audience: "copilot",
    effect: "read",
    resultFields: ["leads", "totalShown", "count", "totalValue", "currency", "capped", "period", "ignoredFilters"],
  },
  {
    name: "getLeadDetail",
    description: "Detalhes de um lead (contato, estágio, valor, qualificação, timeline recente).",
    parameters: schema({ leadId: { type: "string", description: "ID do lead" } }, ["leadId"]),
    permission: { category: "leads", level: "view_all" },
    audience: "copilot",
    effect: "read",
    resultFields: ["lead", "timeline"],
  },
  {
    name: "searchContacts",
    description: "Busca contatos por nome, e-mail, telefone ou empresa.",
    parameters: schema(
      {
        query: { type: "string", description: "Termo de busca" },
        limit: { type: "number" },
      },
      ["query"]
    ),
    permission: { category: "contacts", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["contacts"],
  },
  {
    name: "getDashboardStats",
    description: "Métricas do painel: leads novos, conversões, valor em aberto, atividade recente.",
    parameters: schema({}, []),
    permission: { category: "reports", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["stats"],
  },
  // Só entra no turno com `REPORTS_V2` ligada (`teamReportOffered`).
  TEAM_REPORT_TOOL_SPEC,
  {
    name: "listTeamMembers",
    description: "Lista os membros da equipe (nome, papel, status) — sem dados sensíveis.",
    parameters: schema({}, []),
    permission: { category: "team", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["members"],
  },
  {
    name: "listBoardsAndStages",
    description: "Lista boards (pipelines) e seus estágios na ordem.",
    parameters: schema({}, []),
    permission: { category: "leads", level: "view_own" },
    audience: "copilot",
    effect: "read",
    resultFields: ["boards"],
  },
  {
    name: "listQuickReplies",
    description: "Lista as respostas rápidas configuradas (atalho + conteúdo).",
    parameters: schema({}, []),
    permission: { category: "inbox", level: "view_own" },
    audience: "copilot",
    effect: "read",
    resultFields: ["quickReplies"],
  },
  {
    name: "listTasks",
    description:
      "Lista tarefas e lembretes (filtro de status e de vencimento). Datas (dueDate, createdAt, completedAt) vêm como {iso, label} no fuso da organização, com o lead ligado (leadTitle).",
    parameters: schema(
      {
        status: { type: "string", enum: ["pending", "in_progress", "completed", "cancelled"] },
        dueAfter: { type: "string", description: "Vencimento a partir de: 'hoje', 'ontem', 'esta_semana', 'este_mes' ou data ISO." },
        dueBefore: { type: "string", description: "Vencimento antes do FIM de: 'hoje', 'esta_semana', 'este_mes' ou data ISO (exclusivo)." },
        limit: { type: "number" },
      },
      []
    ),
    permission: { category: "tasks", level: "view_all" },
    audience: "copilot",
    effect: "read",
    resultFields: ["tasks", "period"],
  },
  {
    name: "listCampaigns",
    description:
      "Lista as campanhas de WhatsApp (disparo em massa) da organização com status, canal e contadores (enviadas, entregues, lidas, respondidas, falhas, opt-out).",
    parameters: schema(
      {
        status: {
          type: "string",
          enum: ["draft", "scheduled", "running", "paused", "completed", "canceled", "failed"],
        },
      },
      []
    ),
    permission: { category: "campaigns", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["campaigns"],
  },
  {
    name: "getCampaignReport",
    description:
      "Relatório de uma campanha: contadores, taxas (entrega, leitura, resposta, falha, opt-out), motivos de falha, custo estimado, progresso e linha do tempo.",
    parameters: schema({ campaignId: { type: "string", description: "ID da campanha" } }, ["campaignId"]),
    permission: { category: "campaigns", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["report"],
  },
  {
    name: "previewCampaignAudience",
    description:
      "Conta quantos destinatários uma campanha alcançaria e mostra uma amostra — sem criar nada. Três públicos: leads do CRM (segment, default), as SALAS de grupos monitorados (groups) ou os MEMBROS dessas salas, 1 a 1 (group_members).",
    parameters: schema(
      {
        source: {
          type: "string",
          enum: ["segment", "groups", "group_members"],
          description: "Default: segment (leads do CRM)",
        },
        boardName: { type: "string", description: "Nome do board (funil)" },
        stageNames: { type: "array", items: { type: "string" }, description: "Nomes dos estágios" },
        tags: { type: "array", items: { type: "string" } },
        temperature: { type: "string", enum: ["cold", "warm", "hot"] },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        lastActivityBeforeDays: { type: "number", description: "Só leads sem atividade há mais de N dias" },
        lastActivityAfterDays: { type: "number", description: "Só leads com atividade nos últimos N dias" },
        onlyOpenWindow: { type: "boolean", description: "Só quem tem a janela de 24h do WhatsApp aberta" },
        excludeCampaignedWithinDays: { type: "number", description: "Excluir quem recebeu campanha nos últimos N dias" },
        groupNames: {
          type: "array",
          items: { type: "string" },
          description: "groups/group_members: nomes dos grupos monitorados (use listGroups para descobrir)",
        },
        memberFilters: {
          type: "object",
          description: "group_members: filtros sobre os participantes",
          properties: {
            excludeAdmins: { type: "boolean" },
            excludeExistingContacts: { type: "boolean", description: "Fora quem já é contato da org" },
            excludeCampaignedWithinDays: { type: "number" },
            activeInGroupWithinDays: { type: "number", description: "Só quem falou no grupo nos últimos N dias" },
            excludeGroupNames: {
              type: "array",
              items: { type: "string" },
              description: "Fora quem também está nestes grupos",
            },
            includeKeys: {
              type: "array",
              items: { type: "string" },
              description:
                "Só estas pessoas (chave do membro = campo `key` da lista `members` da prévia). Vazio = todos os elegíveis.",
            },
          },
          additionalProperties: false,
        },
      },
      []
    ),
    permission: { category: "campaigns", level: "manage" },
    audience: "copilot",
    effect: "read",
    resultFields: ["count", "excluded", "sample", "truncated", "funnel", "perGroup", "estimatedDays", "reach"],
  },
  // ── Grupos de WhatsApp (F4) ──
  // Nenhuma destas tocará o doc de `channelConfigs`: o retorno é montado campo
  // a campo a partir de `groupChats`/`groupPosts` (o token do gateway mora no
  // canal, e `SECRET_FIELD_PATTERN` é a segunda linha de defesa).
  {
    name: "listGroups",
    description:
      "Lista os grupos de WhatsApp conhecidos pelo CRM (nome, nº de membros, se está sendo acompanhado, política de IA e última atividade).",
    parameters: schema(
      {
        onlyMonitored: { type: "boolean", description: "Só os grupos acompanhados" },
        query: { type: "string", description: "Filtro pelo nome do grupo" },
      },
      []
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "copilot",
    effect: "read",
    resultFields: ["groups", "total"],
  },
  {
    name: "getGroupDetail",
    description:
      "Detalhe de um grupo: assunto, membros (nome e se é admin), atividade recente e política de IA. Use o groupChatId que veio de listGroups.",
    parameters: schema({ groupChatId: { type: "string" } }, ["groupChatId"]),
    permission: { category: "inbox", level: "view_own" },
    audience: "copilot",
    effect: "read",
    resultFields: ["group", "members", "membersTotal"],
  },
  {
    name: "listGroupPosts",
    description: "Lista as publicações programadas em grupos (nome, status, agenda e destinos).",
    parameters: schema(
      {
        status: { type: "string", enum: ["draft", "active", "paused", "ended"] },
      },
      []
    ),
    permission: { category: "campaigns", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["posts", "total"],
  },
  {
    name: "getGroupPostHistory",
    description: "Histórico de disparos de uma publicação programada (enviados, pulados, falhas).",
    parameters: schema(
      { groupPostId: { type: "string" }, limit: { type: "number" } },
      ["groupPostId"]
    ),
    permission: { category: "campaigns", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["post", "history"],
  },
  // ── D18 (Telegram F3): atendimento. Endereçam a CONVERSA pelo lead (ou pelo
  // foco do Telegram, injetado pelo servidor) e tarefas por NÚMERO da lista de
  // listMyOpenTasks — o modelo nunca passa conversationId/taskId. Executores em
  // `lib/copilotAttendantTools.ts`. ──
  {
    name: "getConversationHistory",
    description:
      "Lê as últimas 20 mensagens de uma conversa (quem falou, quando, texto curto; mídia como [imagem: …]/[áudio: …]/[📎 …]), o modo do Atendente de IA, o rascunho pendente e o repasse em aberto.",
    parameters: schema(
      {
        leadId: CONVERSATION_LEAD_ID,
      },
      []
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "copilot",
    effect: "read",
    resultFields: ["status", "message", "lead", "channel", "attendantMode", "pendingDraft", "handoff", "messages"],
  },
  {
    name: "listMyOpenTasks",
    description:
      "Lista as suas tarefas abertas (até 20, mais as criadas agora), numeradas, com prazo e lead. Use o número em completeTask/snoozeTask/updateTask.",
    parameters: schema({}, []),
    permission: { category: "tasks", level: "view_own" },
    audience: "copilot",
    effect: "read",
    resultFields: ["tasks"],
  },
  // ── fv2-16: configuração do Atendente IA pelo Copiloto. Leitura: sem ids (o
  // atendente é endereçado por NOME, canais por apelido). Executores em
  // `lib/copilotConfigTools.ts`. ──
  {
    name: "getAttendantConfig",
    description:
      "Lê a configuração do Atendente IA: jeito de atender (persona), conhecimento, horário, palavras de repasse, follow-up, canais, leitura de imagens e transcrição de áudio. Aceites aparecem só como sim/não. Persona e conhecimento vêm inteiros até 20 000 caracteres; acima disso vêm só o começo e o fim. O campo warning avisa quando o texto está cortado ou é longo demais para reescrever inteiro.",
    parameters: schema({ attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" } }, []),
    permission: { category: "settings", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: [
      "name", "mode", "language", "persona", "knowledge", "handoffKeywords", "schedule", "followUps",
      "channels", "visionEnabled", "transcription", "bridgeAiAckDone", "autopilotEligible", "attendants",
      "aiActive", "warning", "status", "instruction", "url", "error",
    ],
  },
  {
    name: "getAttendantSetupGuide",
    description:
      "Guia para montar o Atendente IA: modelo do segmento (persona, perguntas frequentes e palavras de repasse sugeridas), o perfil do negócio já informado e os passos que faltam. Use para redigir e depois proponha com updateAttendantPersona/updateAttendantKnowledge.",
    parameters: schema(
      { segment: { type: "string", description: "Segmento (imobiliaria, saas, servicos, saude, ecommerce, educacao, outro). Omita para usar o da organização." } },
      []
    ),
    permission: { category: "settings", level: "view" },
    audience: "copilot",
    effect: "read",
    resultFields: ["segment", "businessSummary", "personaSeed", "faqSeed", "handoffSeed", "missingSteps", "status", "instruction", "url", "error"],
  },
  // Agenda v2 (E1): só entram no turno com o módulo ligado e conforme a permissão `agenda` do membro (`schedSpecAllowed`).
  ...SCHED_COPILOT_READ_TOOLS,
];

// ── Tools de ESCRITA do copiloto (F2): gated + confirmação por reversibilidade.
// Destrutivas passam por pendingActions (two-phase, disparo humano). ──
export const COPILOT_WRITE_TOOLS: AgentToolSpec[] = [
  {
    name: "createLead",
    description: "Cria um lead num board/estágio.",
    parameters: schema(
      {
        title: { type: "string" },
        boardName: { type: "string", description: "Nome do board (default: board padrão)" },
        stageName: { type: "string", description: "Nome do estágio (default: primeiro)" },
        value: { type: "number" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        temperature: { type: "string", enum: ["cold", "warm", "hot"] },
        contactId: { type: "string", description: "Opcional: ID de contato existente" },
        tags: { type: "array", items: { type: "string" } },
      },
      ["title"]
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "leadId", "title"],
  },
  {
    name: "updateLead",
    description: "Atualiza campos de um lead (título, valor, prioridade, temperatura, tags).",
    parameters: schema(
      {
        leadId: { type: "string" },
        title: { type: "string" },
        value: { type: "number" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        temperature: { type: "string", enum: ["cold", "warm", "hot"] },
        tags: { type: "array", items: { type: "string" } },
      },
      ["leadId"]
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "leadId", "message"],
  },
  {
    name: "moveLead",
    description:
      "Move um lead para outro estágio (mais de 5 leads: moveLeadsBatch). Para um estágio de PERDA o campo reason é obrigatório (pergunte ao usuário o motivo se ele não disse).",
    parameters: schema(
      {
        leadId: { type: "string" },
        stageName: { type: "string" },
        reason: { type: "string", description: "Motivo curto do ganho/perda (obrigatório em estágio de perda)" },
      },
      ["leadId", "stageName"]
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "leadId", "stageName", "message"],
  },
  {
    name: "moveLeadsBatch",
    description:
      "PROPÕE mover vários leads (até 50) para um estágio, num cartão único com a lista. NÃO move agora: gera uma confirmação que o usuário precisa aprovar. Passe os ids que você viu em listLeads (use limit 50). Se count for maior que totalShown em listLeads, diga à pessoa quantos ficaram fora deste cartão. Para um estágio de PERDA, reason é obrigatório e vale para todos (pergunte se o usuário não disse).",
    parameters: schema(
      {
        leadIds: { type: "array", items: { type: "string" }, description: "Todos os leads a mover, numa chamada só" },
        stageName: { type: "string" },
        reason: { type: "string", description: "Motivo curto do ganho/perda, o mesmo para todos (obrigatório em estágio de perda)" },
      },
      ["leadIds", "stageName"]
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "pendingActionId", "preview", "message"],
  },
  {
    name: "assignLead",
    description: "Atribui um lead a um membro da equipe (pelo nome).",
    parameters: schema(
      { leadId: { type: "string" }, memberName: { type: "string" } },
      ["leadId", "memberName"]
    ),
    permission: { category: "leads", level: "edit_all" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "leadId", "memberName", "message"],
  },
  {
    name: "createContact",
    description: "Cria um contato.",
    parameters: schema(
      {
        firstName: { type: "string" },
        lastName: { type: "string" },
        email: { type: "string" },
        phone: { type: "string" },
        company: { type: "string" },
      },
      []
    ),
    permission: { category: "contacts", level: "edit" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "contactId"],
  },
  {
    name: "createTask",
    description:
      'Cria uma tarefa ou um lembrete para você (opcionalmente ligado a um lead). Para "me lembre de X em N minutos/horas", use reminder: true com dueInHours: o lembrete avisa você na hora marcada no sino do app e, se você ativou esses avisos, no celular e no Telegram (pausa e horário de silêncio seguram esses dois). Tarefa comum (reminder ausente) não avisa na hora. Para mudar uma tarefa que já existe, use updateTask: não crie outra.',
    parameters: schema(
      {
        title: { type: "string" },
        description: { type: "string", description: "Detalhes da tarefa (opcional)." },
        dueInHours: {
          type: "number",
          description:
            "Prazo em horas a partir de agora; aceita fração (0.5 = 30 minutos, 0.25 = 15 minutos). Obrigatório quando reminder é true.",
        },
        reminder: { type: "boolean", description: "true = lembrete: avisa você na hora do prazo." },
        allowDuplicate: { type: "boolean", description: "Só true quando a pessoa pediu claramente uma segunda tarefa igual." },
        leadId: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
      },
      ["title"]
    ),
    permission: { category: "tasks", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "taskId", "type", "dueDate", "instruction", "avisosDeData", "message"],
  },
  {
    name: "createBoard",
    description:
      "Cria um novo board (pipeline) com estágios — usado no onboarding conversacional. Mostre um preview e confirme antes.",
    parameters: schema(
      {
        name: { type: "string" },
        stages: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              isClosedWon: { type: "boolean" },
              isClosedLost: { type: "boolean" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
      },
      ["name", "stages"]
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "boardId", "stageCount"],
  },
  {
    name: "createFieldDefinition",
    description: "Cria um campo personalizado de lead ou contato (onboarding).",
    parameters: schema(
      {
        name: { type: "string" },
        key: { type: "string" },
        fieldType: {
          type: "string",
          enum: ["text", "number", "boolean", "date", "select", "multiselect"],
        },
        entityType: { type: "string", enum: ["lead", "contact"] },
        options: { type: "array", items: { type: "string" } },
      },
      ["name", "key", "fieldType", "entityType"]
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "fieldDefinitionId"],
  },
  {
    name: "createQuickReply",
    description: "Cria uma resposta rápida ('/atalho') para o inbox.",
    parameters: schema(
      { shortcut: { type: "string" }, content: { type: "string" } },
      ["shortcut", "content"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "quickReplyId", "instruction", "avisosDeData", "message"],
  },
  {
    name: "deleteLead",
    description:
      "PROPÕE a exclusão de um lead. A exclusão NÃO acontece agora: gera uma confirmação que o usuário precisa aprovar. Conversas, mensagens e documentos do lead saem junto; tarefas ligadas a ele continuam, sem o vínculo.",
    parameters: schema({ leadId: { type: "string" } }, ["leadId"]),
    permission: { category: "leads", level: "full" },
    audience: "copilot",
    effect: "destructive",
    resultFields: ["status", "pendingActionId", "preview"],
  },
  {
    name: "createCampaignDraft",
    description:
      "Cria um RASCUNHO de campanha de WhatsApp (disparo em massa) com mensagem e público. NUNCA lança: o lançamento exige aceites (consentimento LGPD, risco do bridge e, no público group_members, o aceite de mandar privado para quem não iniciou conversa) feitos por um humano na tela de Campanhas. É o caminho para falar com mais de 3 clientes ou mais de um grupo: manual com os telefones dos leads que você listou, segment por filtro, groups para publicar em vários grupos. Prefira 2+ variantes de texto e {{nome}} para personalizar.",
    parameters: schema(
      {
        name: { type: "string" },
        description: { type: "string" },
        channelName: { type: "string", description: "Nome do canal WhatsApp (default: o único canal ativo)" },
        variants: {
          type: "array",
          items: { type: "string" },
          description: "Textos da mensagem (variantes rotacionadas; aceita {{nome}} e spintax {a|b})",
        },
        audience: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["segment", "manual", "groups", "group_members"] },
            boardName: { type: "string" },
            stageNames: { type: "array", items: { type: "string" } },
            tags: { type: "array", items: { type: "string" } },
            temperature: { type: "string", enum: ["cold", "warm", "hot"] },
            priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
            onlyOpenWindow: { type: "boolean" },
            excludeCampaignedWithinDays: { type: "number" },
            phones: { type: "array", items: { type: "string" }, description: "manual: telefones com DDD, ex. o contactPhone de cada lead de listLeads (até 500)" },
            groupNames: {
              type: "array",
              items: { type: "string" },
              description: "groups/group_members: nomes dos grupos monitorados (mesmo canal)",
            },
            memberFilters: {
              type: "object",
              description: "group_members: filtros sobre os participantes",
              properties: {
                excludeAdmins: { type: "boolean" },
                excludeExistingContacts: { type: "boolean" },
                excludeCampaignedWithinDays: { type: "number" },
                activeInGroupWithinDays: { type: "number" },
                excludeGroupNames: { type: "array", items: { type: "string" } },
                includeKeys: { type: "array", items: { type: "string" } },
              },
              additionalProperties: false,
            },
          },
          required: ["kind"],
          additionalProperties: false,
        },
        targetBoardName: { type: "string", description: "Board onde números novos viram lead" },
        targetStageName: { type: "string" },
      },
      ["name", "variants", "audience"]
    ),
    permission: { category: "campaigns", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "campaignId", "name", "recipientsAdded", "invalid", "url", "next"],
  },
  {
    name: "pauseCampaign",
    description: "Pausa uma campanha em andamento (os envios param na hora; pode ser retomada depois).",
    parameters: schema(
      { campaignId: { type: "string" }, reason: { type: "string" } },
      ["campaignId"]
    ),
    permission: { category: "campaigns", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "campaignId"],
  },
  {
    name: "resumeCampaign",
    description: "Retoma uma campanha pausada.",
    parameters: schema({ campaignId: { type: "string" } }, ["campaignId"]),
    permission: { category: "campaigns", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "campaignId"],
  },
  {
    name: "launchCampaign",
    description:
      "NÃO lança a campanha: explica ao usuário como lançar pela tela (o lançamento exige aceites humanos e não pode ser feito pelo copiloto). Use para orientar quando pedirem para disparar.",
    parameters: schema({ campaignId: { type: "string" } }, ["campaignId"]),
    permission: { category: "campaigns", level: "full" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "campaignId", "url", "instruction"],
  },
  {
    name: "cancelCampaign",
    description:
      "PROPÕE o cancelamento de uma campanha em andamento/pausada. Não cancela agora: gera uma confirmação que o usuário precisa aprovar.",
    parameters: schema({ campaignId: { type: "string" } }, ["campaignId"]),
    permission: { category: "campaigns", level: "full" },
    audience: "copilot",
    effect: "destructive",
    resultFields: ["status", "pendingActionId", "preview"],
  },
  // ── Grupos de WhatsApp (F4) ──
  {
    name: "getGroupSummary",
    description:
      "Resumo por IA do que aconteceu num grupo. Devolve o resumo salvo quando ele é recente; senão MANDA GERAR um novo (leva alguns segundos — avise que é para perguntar de novo em seguida).",
    parameters: schema(
      {
        groupChatId: { type: "string" },
        hours: { type: "number", enum: [24, 168], description: "Janela: 24 (1 dia) ou 168 (7 dias)" },
      },
      ["groupChatId"]
    ),
    permission: { category: "inbox", level: "view_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "summary", "at", "hours", "ageMinutes"],
  },
  {
    name: "createGroupPostDraft",
    description:
      "Cria o RASCUNHO de uma publicação programada em grupos com mensagens prontas (biblioteca). Não ativa: quem ativa é uma pessoa.",
    parameters: schema(
      {
        name: { type: "string", description: "Nome da rotina (ex.: 'Bom dia do Guia')" },
        groupChatIds: { type: "array", items: { type: "string" }, description: "Grupos de destino (do MESMO número)" },
        times: { type: "array", items: { type: "string" }, description: 'Horários "HH:MM" (ex.: ["12:00"])' },
        days: { type: "array", items: { type: "number" }, description: "Dias da semana 1=seg … 7=dom; vazio = todos" },
        timezone: { type: "string", description: 'Fuso (default: o da organização, ex. "America/Sao_Paulo")' },
        messages: { type: "array", items: { type: "string" }, description: "Textos da biblioteca, em ordem" },
        order: { type: "string", enum: ["sequential", "random"] },
      },
      ["name", "groupChatIds", "times", "messages"]
    ),
    permission: { category: "campaigns", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "groupPostId", "name", "schedule", "groups", "next"],
  },
  {
    name: "pauseGroupPost",
    description: "Pausa uma publicação programada ativa.",
    parameters: schema(
      { groupPostId: { type: "string" }, reason: { type: "string" } },
      ["groupPostId"]
    ),
    permission: { category: "campaigns", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "groupPostId"],
  },
  {
    name: "activateGroupPost",
    description:
      "PROPÕE ativar uma publicação programada. Não ativa agora: gera uma confirmação que o usuário precisa aprovar (a partir da ativação o CRM escreve sozinho no grupo). Uma ativação ou publicação em grupo por pedido.",
    parameters: schema({ groupPostId: { type: "string" } }, ["groupPostId"]),
    permission: { category: "campaigns", level: "full" },
    audience: "copilot",
    effect: "destructive",
    resultFields: ["status", "message", "pendingActionId", "preview"],
  },
  {
    name: "sendGroupMessage",
    description:
      "PROPÕE publicar uma mensagem num grupo agora. Não envia: gera uma confirmação que o usuário precisa aprovar. Uma publicação por pedido; para vários grupos, createCampaignDraft com público groups.",
    parameters: schema(
      { groupChatId: { type: "string" }, text: { type: "string" } },
      ["groupChatId", "text"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "copilot",
    effect: "destructive",
    resultFields: ["status", "message", "pendingActionId", "preview"],
  },
  {
    name: "createLeadFromGroupMember",
    description:
      "Cria contato + lead + conversa privada a partir de um membro de grupo (o membro precisa expor o telefone).",
    parameters: schema(
      {
        groupChatId: { type: "string" },
        participantKey: { type: "string", description: "A chave do membro, como aparece em getGroupDetail" },
      },
      ["groupChatId", "participantKey"]
    ),
    permission: { category: "leads", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "leadId", "contactId", "conversationId", "created"],
  },
  // ── D18 (Telegram F3): agir no atendimento como o usuário (portas do domínio). ──
  {
    name: "instructAttendant",
    description:
      "Devolve a conversa ao Atendente de IA com uma instrução clara (ex.: 'ofereça 10% até sexta e pergunte boleto ou Pix'). Prefira isto a responder você mesmo ao cliente. Com o Atendente em autopilot pede confirmação (a resposta sai direto). Até 3 clientes diferentes por pedido, somando sendCustomerReply e regenerateAiReply; acima disso, createCampaignDraft.",
    parameters: schema(
      {
        instruction: { type: "string", description: "O que a IA deve fazer/dizer (até 2000 caracteres)" },
        leadId: CONVERSATION_LEAD_ID,
      },
      ["instruction"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "leadId", "pendingActionId", "preview"],
  },
  {
    name: "regenerateAiReply",
    description:
      "Pede ao Atendente de IA uma nova versão do rascunho (ou um rascunho novo) com o motivo dado (ex.: 'muito formal', 'não repita o valor').",
    parameters: schema(
      {
        reason: { type: "string", description: "Motivo/instrução para a nova versão" },
        leadId: CONVERSATION_LEAD_ID,
      },
      ["reason"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "leadId"],
  },
  {
    name: "acceptHandoff",
    description:
      "Aceita o repasse pendente de UMA conversa: a pessoa logada passa a atender e a IA pausa nela. Chame só se ela disser que ELA vai atender, ou pedir para aceitar o repasse, e indicar de quem; ordem vaga ('assuma', 'cuide das conversas') não basta, pergunte antes quem atende. Nos modos automático e sugestão, siga a instrução do modo.",
    parameters: schema(
      {
        leadId: CONVERSATION_LEAD_ID,
      },
      []
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message"],
  },
  {
    name: "completeTask",
    description: "Conclui uma das suas tarefas abertas pelo número e título mostrados em listMyOpenTasks.",
    parameters: schema(
      {
        taskNumber: { type: "number", description: "Número da tarefa na lista de listMyOpenTasks (1 = primeira)" },
        currentTitle: {
          type: "string",
          description: "Título atual da tarefa, como aparece em listMyOpenTasks; confere se o número ainda aponta para a tarefa certa.",
        },
      },
      ["taskNumber", "currentTitle"]
    ),
    permission: { category: "tasks", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "title", "taskNumber", "tasks"],
  },
  {
    name: "snoozeTask",
    description: "Adia uma das suas tarefas abertas (número e título de listMyOpenTasks) por 1 hora ou para amanhã às 9h.",
    parameters: schema(
      {
        taskNumber: { type: "number", description: "Número da tarefa na lista de listMyOpenTasks" },
        currentTitle: {
          type: "string",
          description: "Título atual da tarefa, como aparece em listMyOpenTasks; confere se o número ainda aponta para a tarefa certa.",
        },
        until: { type: "string", enum: ["1h", "amanha_9h"] },
      },
      ["taskNumber", "currentTitle", "until"]
    ),
    permission: { category: "tasks", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "title", "snoozedUntil", "taskNumber", "tasks"],
  },
  {
    name: "updateTask",
    description:
      "Altera uma das suas tarefas abertas pelo número e título mostrados em listMyOpenTasks: título, descrição, prioridade, prazo, lembrete na hora ou lembrete antecipado. Passe só o que muda. Use esta ferramenta quando a pessoa pedir para mudar uma tarefa que já existe; nunca crie outra igual. Não troca o responsável.",
    parameters: schema(
      {
        taskNumber: { type: "number", description: "Número da tarefa na lista de listMyOpenTasks" },
        currentTitle: {
          type: "string",
          description: "Título atual da tarefa, como aparece em listMyOpenTasks; confere se o número ainda aponta para a tarefa certa.",
        },
        title: { type: "string", description: "Novo título (só para renomear)." },
        description: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        dueInHours: { type: "number", description: "Novo prazo em horas a partir de agora; aceita fração (0.25 = 15 minutos)." },
        reminder: { type: "boolean", description: "true = vira lembrete e avisa você na hora do prazo; false = volta a ser tarefa comum." },
        reminderMinutesBefore: {
          type: "number",
          description: "Lembrete antecipado, em minutos antes do prazo (10, 30, 60, 180, 1440 ou 2880); 0 desliga.",
        },
      },
      ["taskNumber", "currentTitle"]
    ),
    permission: { category: "tasks", level: "edit_own" },
    audience: "copilot",
    effect: "write",
    resultFields: [
      "status", "message", "taskNumber", "title", "type", "priority", "dueDate", "reminderMinutesBefore",
      "instruction", "avisosDeData", "error", "tasks",
    ],
  },
  {
    name: "sendCustomerReply",
    description:
      "Propõe uma mensagem do USUÁRIO para o cliente da conversa. SEMPRE pede confirmação (mostra a prévia) — nada sai sem o toque do usuário. Até 3 clientes diferentes por pedido, somando instructAttendant e regenerateAiReply; acima disso, createCampaignDraft.",
    parameters: schema(
      {
        text: { type: "string", description: "Texto exato a enviar ao cliente" },
        optOutAck: {
          type: "boolean",
          description:
            "Só para contato que pediu para não receber mensagens: true apenas depois que o usuário, avisado disso, respondeu que quer enviar mesmo assim. Nunca por conta própria.",
        },
        leadId: CONVERSATION_LEAD_ID,
      },
      ["text"]
    ),
    permission: { category: "inbox", level: "reply" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "pendingActionId", "preview"],
  },
  // ── fv2-16: configuração do Atendente IA (two-phase). Nunca ligam a IA, nunca
  // gravam aceites, nunca mexem em modelo/teto/canais: isso é `requer_acao_humana`.
  // `effect:"write"` (não "destructive") de propósito; o executor não escreve na fase 1. ──
  {
    name: "updateAttendantPersona",
    description:
      "PROPÕE mudar o jeito de atender do Atendente IA (nome, persona, idioma; saudação e boas-vindas ficam dentro da persona). Não aplica agora: gera um cartão de confirmação que o usuário precisa conferir e aprovar. A persona nova precisa ter até 5000 caracteres para caber na sua resposta; para mudar só uma parte de uma persona maior que isso, indique a tela Configurações → IA.",
    parameters: schema(
      {
        attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" },
        newName: { type: "string", maxLength: 60, description: "Novo nome do atendente" },
        persona: { type: "string", maxLength: 20000, description: "Texto completo da nova persona (substitui a atual)" },
        language: { type: "string", description: "Idioma, ex.: pt-BR" },
      },
      []
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "attendants", "pendingActionId", "preview", "instruction", "url"],
  },
  {
    name: "updateAttendantKnowledge",
    description:
      "PROPÕE mudar o que o Atendente IA sabe (conhecimento: preços, perguntas frequentes, políticas). 'append' acrescenta ao texto atual (prefira; mande só o trecho novo); 'replace' substitui tudo, e o texto novo precisa ter até 5000 caracteres para caber na sua resposta. Para mudar só uma parte de um texto maior que isso, 'append' ou a tela Configurações → IA. Gera um cartão de confirmação que o usuário confere antes de aprovar.",
    parameters: schema(
      {
        attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" },
        text: { type: "string", maxLength: 20000 },
        mode: { type: "string", enum: ["append", "replace"] },
      },
      ["text", "mode"]
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "attendants", "pendingActionId", "preview", "instruction", "url"],
  },
  {
    name: "setAttendantMode",
    description:
      "PROPÕE trocar o modo do Atendente IA: 'suggest' (prepara rascunhos, a equipe aprova), 'autopilot' (responde sozinho) ou 'classify' (\"Só classificar\": a IA só acompanha, atualiza o lead e move de etapa; nunca responde nem deixa rascunho). Autopilot só é proposto se as métricas de aceitação permitem; antes disso o usuário precisa fazer na tela.",
    parameters: schema(
      {
        attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" },
        mode: { type: "string", enum: ["suggest", "autopilot", "classify"] },
      },
      ["mode"]
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "attendants", "pendingActionId", "preview", "instruction", "url"],
  },
  {
    name: "setAttendantHours",
    description:
      "PROPÕE o horário de atendimento da IA (no fuso da organização). always=true deixa 24 h. days: seg, ter, qua, qui, sex, sab, dom.",
    parameters: schema(
      {
        attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" },
        always: { type: "boolean" },
        startHour: { type: "number", description: "Hora de início, 0 a 23" },
        endHour: { type: "number", description: "Hora de fim, 1 a 24" },
        days: { type: "array", items: { type: "string" }, description: "Dias: seg, ter, qua, qui, sex, sab, dom" },
      },
      []
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "attendants", "pendingActionId", "preview", "instruction", "url"],
  },
  {
    name: "setHandoffRules",
    description:
      "PROPÕE as palavras/frases com que o cliente chama a equipe (repasse para humano). As frases padrão continuam valendo; 'append' soma às atuais, 'replace' troca as suas.",
    parameters: schema(
      {
        attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" },
        keywords: { type: "array", items: { type: "string", maxLength: 40 }, maxItems: 30 },
        mode: { type: "string", enum: ["append", "replace"] },
      },
      ["mode"]
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "attendants", "pendingActionId", "preview", "instruction", "url"],
  },
  {
    name: "setFollowUpSettings",
    description:
      "PROPÕE os ajustes de follow-up automático da IA: modo (off, draft = prepara rascunho, send = envia sozinha), máximo de follow-ups seguidos sem resposta, janela de envio (horas) e teto diário. Só os campos informados mudam.",
    parameters: schema(
      {
        attendantName: { type: "string", description: "Nome do Atendente IA (omita se a organização tem só um)" },
        mode: { type: "string", enum: ["off", "draft", "send"] },
        maxChain: { type: "number" },
        quietStartHour: { type: "number" },
        quietEndHour: { type: "number" },
        dailyCap: { type: "number", description: "0 = sem teto" },
      },
      []
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "attendants", "pendingActionId", "preview", "instruction", "url"],
  },
  {
    name: "setAiFeatures",
    description:
      "PROPÕE ligar/desligar a leitura de imagens (precisa da IA ativa) e/ou a transcrição automática de áudio de um canal de WhatsApp (por apelido) ou de todos.",
    parameters: schema(
      {
        vision: { type: "boolean" },
        transcription: {
          type: "object",
          properties: {
            channelLabel: { type: "string", description: "Apelido do canal" },
            all: { type: "boolean", description: "Todos os canais de WhatsApp" },
            enabled: { type: "boolean" },
          },
          required: ["enabled"],
          additionalProperties: false,
        },
      },
      []
    ),
    permission: { category: "settings", level: "manage" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "channels", "pendingActionId", "preview", "warnings", "instruction", "url"],
  },
  {
    name: "withdrawProposal",
    description:
      "RETIRA proposta sua que ainda aguarda confirmação nesta conversa (o cartão deixa de valer). Só cancela, nunca executa. Use quando o usuário desistir ou quando uma proposta nova corrigir a anterior: a nova não substitui a antiga.",
    parameters: schema(
      {
        tool: { type: "string", description: "Nome da ferramenta que gerou a proposta, ex.: updateAttendantKnowledge" },
        which: {
          type: "string",
          enum: ["latest", "previous", "all"],
          description: "latest = só a mais recente; previous = a anterior à mais recente, quando você já propôs a correção (só em propostas de configuração do Atendente, com uma única anterior do mesmo Atendente e tipo; nas outras, use contains com all); all = todas as que casam com contains, ou todas da ferramenta se contains for omitido",
        },
        contains: { type: "string", description: "Opcional: frase curta que só o cartão errado tem. Com várias abertas, use com which all" },
      },
      ["tool", "which"]
    ),
    // "none" = qualquer membro ativo, como o botão Cancelar: quem perdeu a permissão da ação ainda pode desistir dela.
    // O alcance vem da posse (org, membro e conversa), conferida em `withdrawOwnProposals`.
    permission: { category: "leads", level: "none" },
    audience: "copilot",
    effect: "write",
    resultFields: ["status", "message", "error", "retiradas", "abertas_naquele_momento"],
  },
  ...SCHED_COPILOT_WRITE_TOOLS,
];

export const ALL_AGENT_TOOLS: AgentToolSpec[] = [
  ...ATTENDANT_TOOLS,
  ...GROUP_AGENT_TOOLS,
  ...COPILOT_READ_TOOLS,
  ...COPILOT_WRITE_TOOLS,
];

/** Converte specs para o formato `tools` do Chat Completions. */
export function toChatTools(specs: AgentToolSpec[]): {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}[] {
  return specs.map((s) => ({
    type: "function" as const,
    function: { name: s.name, description: s.description, parameters: s.parameters },
  }));
}

/**
 * Projeta o resultado de uma tool pela whitelist do spec — OBRIGATÓRIO em todo
 * executor antes de devolver ao modelo. Campos fora da whitelist (inclusive
 * qualquer *Encrypted/token/secret) simplesmente não passam.
 */
export function projectToolResult(
  spec: AgentToolSpec,
  result: Record<string, unknown>
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const field of spec.resultFields) {
    if (field in result) projected[field] = result[field];
  }
  return projected;
}

export function toolSpecByName(name: string): AgentToolSpec | undefined {
  return ALL_AGENT_TOOLS.find((t) => t.name === name);
}

/** Textos do motivo de perda quando a chave é oferecida, por tool. Sem a chave, os do registro ficam como estão. */
const LOSS_KEY_TEXTS: Record<string, { from: string; to: string; reason: string }> = {
  moveThisLead: {
    from: "o campo reason é obrigatório.",
    to: "informe o motivo: reason, lossReasonKey ou, melhor, os dois.",
    reason:
      "Motivo curto do fechamento (até 200 caracteres). Em estágio de perda, OBRIGATÓRIO se não houver lossReasonKey (ex.: 'achou caro', 'comprou com outro'); opcional nos demais. Nunca inclua telefone, link ou documento.",
  },
  moveLead: {
    from: "o campo reason é obrigatório (pergunte ao usuário o motivo se ele não disse).",
    to: "informe o motivo: reason, lossReasonKey ou, melhor, os dois (pergunte ao usuário se ele não disse).",
    reason: "Motivo curto do ganho/perda (em estágio de perda, obrigatório se não houver lossReasonKey)",
  },
  moveLeadsBatch: {
    from: "reason é obrigatório e vale para todos (pergunte se o usuário não disse).",
    to: "informe o motivo, que vale para todos: reason, lossReasonKey ou, melhor, os dois (pergunte se o usuário não disse).",
    reason: "Motivo curto do ganho/perda, o mesmo para todos (em estágio de perda, obrigatório se não houver lossReasonKey)",
  },
};

/**
 * `lossReasonKey` nas tools que fecham lead (atendente e Copiloto), só para a conta com `REPORTS_V2` ligada
 * (`reportsAccess.lossReasonsOffered`): sem `keys`, a MESMA lista, e o corpo da requisição ao modelo não muda.
 * O executor aceita a chave de qualquer jeito.
 */
export function withLossReasonKey(tools: AgentToolSpec[], keys: readonly LostReasonKey[] | undefined): AgentToolSpec[] {
  if (!keys) return tools;
  return tools.map((tool) => {
    const texts = LOSS_KEY_TEXTS[tool.name];
    if (!texts) return tool;
    const properties = tool.parameters.properties as Record<string, unknown>;
    return {
      ...tool,
      description: tool.description.replace(texts.from, texts.to),
      parameters: {
        ...tool.parameters,
        properties: {
          ...properties,
          reason: { type: "string", description: texts.reason },
          lossReasonKey: {
            type: "string",
            enum: [...keys],
            description: `Chave do motivo de perda (só em estágio de perda; agrupa o relatório). Use a que melhor descreve: ${keys.join(", ")}. Nenhuma serve: other, com o detalhe em reason.`,
          },
        },
      },
    };
  });
}
