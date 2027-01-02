import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { authTables } from "@convex-dev/auth/server";
import { uiThemeValidator } from "./lib/uiTheme";
import { uiLocaleValidator } from "./lib/uiLocale";
import { orgLabelsValidator } from "./lib/orgLabels";
import { onboardingDraftValidator } from "./lib/onboardingDraft";
import { onboardingBlockValidator } from "./lib/onboardingBlocks";
import { contactRelationMetaValidator, contactRelationValidator } from "./lib/contactRelation";
import { customerNoticeEventValidator, customerNoticeSkipReasonValidator } from "./lib/schedCustomerNotice";
import {
  catalogAttachmentValidator,
  catalogAvailabilityValidator,
  catalogCountedAsValidator,
  catalogFacetValueValidator,
  catalogFieldTypeValidator,
  catalogFieldsValidator,
  catalogFlagReasonValidator,
  catalogFlagResolutionValidator,
  catalogFlagStatusValidator,
  catalogScheduledPriceValidator,
  catalogTemplateValidator,
  catalogVisibilityValidator,
  catalogWordScopeValidator,
  orgCatalogSettingsValidator,
  catalogViewValidator,
  catalogFieldFilterValidator,
} from "./lib/catalogTypes";
import { platformTables } from "./schemaPlatform";
import { supportTables } from "./schemaSupport";

// Shared saved-view filters validator — single source of truth, reused by
// convex/savedViews.ts arg validators (never duplicate this shape inline).
// Lead/contact fields and task fields live in the same flat optional object;
// entityType decides which subset a view actually uses.
export const savedViewFiltersValidator = v.object({
  boardId: v.optional(v.id("boards")),
  stageIds: v.optional(v.array(v.id("stages"))),
  assignedTo: v.optional(v.id("teamMembers")),
  priority: v.optional(v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"))),
  temperature: v.optional(v.union(v.literal("cold"), v.literal("warm"), v.literal("hot"))),
  tags: v.optional(v.array(v.string())),
  hasContact: v.optional(v.boolean()),
  company: v.optional(v.string()),
  minValue: v.optional(v.number()),
  maxValue: v.optional(v.number()),
  channel: v.optional(v.union(
    v.literal("whatsapp"),
    v.literal("telegram"),
    v.literal("email"),
    v.literal("webchat"),
    v.literal("internal"),
    v.literal("instagram"),
    v.literal("messenger")
  )),
  // P1 — filtros de tarefas (entityType "tasks"); todos opcionais para
  // não afetar views de leads existentes
  statuses: v.optional(v.array(v.union(
    v.literal("pending"), v.literal("in_progress"),
    v.literal("completed"), v.literal("cancelled")
  ))),
  priorities: v.optional(v.array(v.union(
    v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent")
  ))),
  taskType: v.optional(v.union(v.literal("task"), v.literal("reminder"))),
  activityType: v.optional(v.union(
    v.literal("todo"), v.literal("call"), v.literal("email"),
    v.literal("follow_up"), v.literal("meeting"), v.literal("research")
  )),
  projectId: v.optional(v.id("taskProjects")),
  labelIds: v.optional(v.array(v.id("taskLabels"))),
  assigneeIds: v.optional(v.array(v.id("teamMembers"))),
  dueFilter: v.optional(v.union(
    v.literal("overdue"), v.literal("today"), v.literal("week"),
    v.literal("month"), v.literal("none")
  )),
});


// Shared permissions validator — used by teamMembers and apiKeys
// Estado de um passo da configuração inicial que não dá para derivar de dados.
const onboardingStepStateValidator = v.object({
  status: v.union(v.literal("done"), v.literal("skipped")),
  at: v.number(),
});

const permissionsValidator = v.object({
  leads: v.union(v.literal("none"), v.literal("view_own"), v.literal("view_all"), v.literal("edit_own"), v.literal("edit_all"), v.literal("full")),
  contacts: v.union(v.literal("none"), v.literal("view"), v.literal("edit"), v.literal("full")),
  inbox: v.union(v.literal("none"), v.literal("view_own"), v.literal("view_all"), v.literal("reply"), v.literal("full")),
  tasks: v.union(v.literal("none"), v.literal("view_own"), v.literal("view_all"), v.literal("edit_own"), v.literal("edit_all"), v.literal("full")),
  reports: v.union(v.literal("none"), v.literal("view"), v.literal("full")),
  team: v.union(v.literal("none"), v.literal("view"), v.literal("manage")),
  settings: v.union(v.literal("none"), v.literal("view"), v.literal("manage")),
  auditLogs: v.union(v.literal("none"), v.literal("view")),
  apiKeys: v.union(v.literal("none"), v.literal("view"), v.literal("manage")),
  // Campanhas (disparo em massa de WhatsApp). Opcional: membros com permissões
  // explícitas gravadas antes da categoria existir continuam válidos —
  // resolvePermissions completa com o default do role.
  campaigns: v.optional(
    v.union(v.literal("none"), v.literal("view"), v.literal("manage"), v.literal("full"))
  ),
  // Agenda (compromissos e agendamentos). Opcional pelo mesmo motivo de campaigns.
  agenda: v.optional(
    v.union(v.literal("none"), v.literal("view_own"), v.literal("view_all"), v.literal("edit"), v.literal("manage"))
  ),
  // Catálogo. Opcional pelo mesmo motivo; ausente = `deriveCatalogLevel` (lib/permissions.ts).
  catalog: v.optional(
    v.union(v.literal("none"), v.literal("view"), v.literal("edit_own"), v.literal("edit_all"), v.literal("manage"))
  ),
});

export { permissionsValidator };

// ── AI Agent Config (opt-in total: enabled default false, nada roda sem ativação) ──

// IDs de modelo CANÔNICOS — o adapter em lib/llm mapeia para o id de cada provider.
const aiModelsValidator = v.object({
  copilot: v.string(), // default "deepseek-flash-latest"
  attendant: v.string(), // default "deepseek-flash-latest"
  classify: v.string(), // default "deepseek-flash-latest"
  complex: v.optional(v.string()), // default "deepseek-v4-pro"
});

// Config de provider por-org. mode "platform" (default) usa as keys da plataforma
// (OpenCode Go → fallback OpenRouter); "byo" usa a key da org em orgSecrets.
// Ordem da cadeia da plataforma. Reusado no override por produto.
const platformOrderValidator = v.union(
  v.literal("auto"),
  v.literal("openrouter-first"),
  v.literal("opencode-only"),
  v.literal("openrouter-only")
);

// Override de rota POR PRODUTO de IA. Ausente = herda o `platformOrder` da org.
// A chave própria (BYO) continua sendo decisão da organização inteira: ela não
// tem fallback, e deixar UM produto sozinho numa rota caída é o tipo de coisa
// que ninguém percebe até o cliente reclamar.
//
// `model` só existe para a VISÃO, e por um motivo: nos outros produtos o modelo
// já mora em `models.{copilot,attendant}`. Na visão, ausente significa
// "Automático" — a cadeia inteira com fallover — e não "use o default".
const productRoutingValidator = v.object({
  order: v.optional(platformOrderValidator),
  model: v.optional(v.string()),
});

// ── Billing (B1): retrato do plano que os gates leem. Fora de `settings` para que
// `updateOrganization`/`completeWizard` (MERGE de settings) nunca o sobrescrevam.
// Ausente = legacy implícito, sem gate nenhum. Só `lib/entitlementsOps` e
// `opsBilling` escrevem (entitlementsPort.test.ts). Sem notas internas aqui:
// o doc da org é devolvido aos membros. Docs: temp/ plano 01 §1.1.
// Motivo estruturado da pausa automatica de campanha por plano (billing B6/B7).
// `snapshot_failed`: a montagem da lista de destinatários (snapshot) falhou ou parou;
// retomar volta a campanha para `scheduled` e continua do `snapshotCursor`.
export const campaignPauseCodeValidator = v.union(
  v.literal("plan_quota"),
  v.literal("plan_read_only"),
  v.literal("snapshot_failed")
);
export type CampaignPauseCode = "plan_quota" | "plan_read_only" | "snapshot_failed";

// Classe de cobrança de um atendimento IA (livro `aiAttendances` e `agentRuns.billingClass`).
export const attendanceBillingValidator = v.union(
  v.literal("included"),
  v.literal("credit"),
  v.literal("overage"),
  v.literal("suggest_only"),
  v.literal("legacy")
);

// Endereço de cobrança do tomador (T3, 09/12/2026): pré-preenche a página de pagamento do cartão.
// Cidade, UF e código IBGE vêm SEMPRE da busca de CEP no servidor; rua/bairro da busca ou digitados
// (CEP geral). `addressNumber` só dígitos; ausente = sem número. PII: nunca em log, audit ou visão.
export const billingAddressValidator = v.object({
  postalCode: v.string(),
  street: v.string(),
  addressNumber: v.optional(v.string()),
  complement: v.optional(v.string()),
  province: v.string(),
  city: v.string(),
  state: v.string(),
  cityCode: v.optional(v.string()),
});

export const orgBillingValidator = v.object({
  // Opcional: `legacy` não tem plano. Os demais status exigem plano (validado pela porta).
  plan: v.optional(v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa"))),
  status: v.union(
    v.literal("trial"),
    v.literal("active"),
    v.literal("past_due"),
    v.literal("read_only"),
    v.literal("canceled"),
    v.literal("legacy")
  ),
  trialEndsAt: v.optional(v.number()),
  periodStart: v.optional(v.number()),
  // Soma dos baldes cobraveis do mes de `periodStart` naquele instante (ativacao/troca de plano
  // ou inicio do teste). O uso do periodo no mes da ativacao = baldes - baseline (sem varrer o livro).
  periodBaseline: v.optional(v.object({ month: v.string(), total: v.number() })),
  units: v.optional(v.number()),
  extraChannels: v.optional(v.number()),
  addons: v.optional(v.object({ groups: v.optional(v.boolean()) })),
  overage: v.optional(
    v.object({
      enabled: v.boolean(),
      capBrl: v.number(),
      updatedAt: v.number(),
      updatedBy: v.optional(v.id("teamMembers")),
    })
  ),
  overrides: v.optional(
    v.object({
      aiAttendances: v.optional(v.number()),
      channels: v.optional(v.number()),
      campaignSends: v.optional(v.number()),
      groupsWithAi: v.optional(v.number()),
    })
  ),
  priceLock: v.optional(
    v.object({
      kind: v.union(v.literal("founder"), v.literal("frozen")),
      monthlyBrl: v.optional(v.number()),
      discountPct: v.optional(v.number()),
      until: v.optional(v.number()),
    })
  ),
  legacyNoticeAt: v.optional(v.number()),
  legacyUntil: v.optional(v.number()),
  // Silencio de avisos de plano (decisao do dono): true = `notifyBillingAdmins` nao faz nada e
  // `usageAlert` nao e gravado, mesmo se a org sair de legacy. So ops liga/desliga.
  quiet: v.optional(v.boolean()),
  // B4: nivel de uso do mes (so nos cruzamentos de 80%/100%); `month` "AAAA-MM" UTC. O front
  // compara com o mes corrente (a query nao le o relogio).
  usageAlert: v.optional(
    v.object({
      month: v.string(),
      ai: v.optional(v.union(v.literal("warn80"), v.literal("limit100"))),
      campaign: v.optional(v.union(v.literal("warn80"), v.literal("limit100"))),
    })
  ),
  trialUsedByUserId: v.optional(v.id("users")),
  // Avisos de fim de teste já enviados, em dias restantes (7, 3, 1): carimbo idempotente do
  // cron `internalBillingTick` (cada limiar sai no máximo 1 vez).
  trialNotices: v.optional(v.array(v.number())),
  // Prorrogações do teste concedidas pelo painel /admin (`platformAdmin.extendTrial`, via `source:"ops"`
  // da porta). Só contabilidade do teto (60 dias no total); o fim vale em `trialEndsAt`.
  trialExtensions: v.optional(v.object({ count: v.number(), totalDays: v.number(), lastAt: v.number() })),
  // Cartão recorrente: campo legado, sem escritor desde 08/12 (cobrança imediata). Documentos antigos
  // podem tê-lo: o teste vale até `max(trialEndsAt, cardGraceUntil)`; não voltar a gravar.
  cardGraceUntil: v.optional(v.number()),
  updatedAt: v.number(),
});

const providerConfigValidator = v.object({
  mode: v.union(v.literal("platform"), v.literal("byo")),
  byo: v.optional(
    v.object({
      provider: v.union(
        v.literal("opencode-go"),
        v.literal("openrouter"),
        v.literal("openai"),
        v.literal("anthropic"),
        v.literal("custom")
      ),
      baseUrl: v.optional(v.string()), // só para "custom"
      apiKeyRef: v.object({ kind: v.literal("orgSecret"), id: v.id("orgSecrets") }),
    })
  ),
  // ZDR é transparência + aviso, não bloqueio (a org é a controladora). O caminho
  // padrão da plataforma já é zero-retention; o aviso só aparece ao sair do padrão.
  zdr: v.boolean(), // default true
  strictZdr: v.optional(v.boolean()), // modo estrito opcional: backend RECUSA rotas não-ZDR
  // Ordem PADRÃO da cadeia no modo "platform": auto (OpenCode Go → OpenRouter),
  // openrouter-first inverte o primário, *-only remove o fallback. Cada produto
  // pode sobrescrever em `products` abaixo.
  platformOrder: v.optional(platformOrderValidator),
  // Aceite explícito registrado quando o admin escolhe uma rota não-ZDR sob zdr:true.
  nonZdrAck: v.optional(
    v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers"), route: v.string() })
  ),
  models: aiModelsValidator,
  // Config por produto de IA (Configurações → IA → "Produtos de IA"). Cada
  // produto herda o padrão da org quando o campo está ausente.
  products: v.optional(
    v.object({
      copilot: v.optional(productRoutingValidator),
      attendant: v.optional(productRoutingValidator),
      vision: v.optional(productRoutingValidator),
      // Publicações programadas em grupos (F3). Ausente = herda a rota da org.
      groupPosts: v.optional(productRoutingValidator),
      // Agente que RESPONDE dentro do grupo (F4) — outro produto, outra rota.
      groupAgent: v.optional(productRoutingValidator),
      // Copiloto no Telegram (D16): rota e modelo próprios; ausente = padrão.
      telegramCopilot: v.optional(productRoutingValidator),
      // Tradução automática (F1): rota e modelo próprios; ausente = padrão.
      translation: v.optional(productRoutingValidator),
    })
  ),
});

const aiConfigValidator = v.object({
  // Kill-switch global. DEFAULT FALSE — nenhuma inferência dispara sem o admin
  // ativar E registrar o aceite LGPD (o runtime exige ambos).
  enabled: v.boolean(),
  autoAssign: v.boolean(),
  handoffThreshold: v.number(),
  // Gate de reconhecimento LGPD ("minha política divulga uso de IA + transferência
  // internacional"). Obrigatório para o runtime rodar — orgs legadas com
  // enabled:true mas sem lgpdAck continuam com a IA desligada.
  lgpdAck: v.optional(v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers") })),
  // Toggles por produto sob o mestre. undefined = ligado (compat com orgs que
  // ativaram antes de existirem os toggles).
  copilotEnabled: v.optional(v.boolean()),
  attendantEnabled: v.optional(v.boolean()),
  // Aceite org-level de risco do canal bridge (API não-oficial, banimento
  // permanente possível). Sem ele o atendente NUNCA atende canal bridge — é
  // condição de elegibilidade re-checada no commit (revogação vale já para runs
  // em voo). Revogar remove o objeto; o histórico fica no auditLog.
  bridgeAiAck: v.optional(
    v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers") })
  ),
  // "A IA espera quando a equipe responde" (`lib/humanHold.ts`). AUSENTE = como
  // sempre: resposta humana não pausa nada. `replyHoldMinutes` é o quanto a IA
  // espera depois de cada resposta humana; `assumeIdleMinutes` é quanto tempo o
  // cliente pode ficar sem resposta numa conversa ASSUMIDA antes de ela voltar à IA
  // (`lib/assumeIdle.ts`), e `assumeIdleSince` é quando isso foi ligado (só conta
  // mensagem posterior). Valores permitidos são validados no core
  // (`setHumanHoldCore`), não aqui, para a lista mudar sem migração.
  humanHold: v.optional(
    v.object({
      replyHoldMinutes: v.optional(v.union(v.number(), v.literal("until_returned"))),
      assumeIdleMinutes: v.optional(v.number()),
      assumeIdleSince: v.optional(v.number()),
    })
  ),
  // Passe de visão: descrever imagens recebidas (comprovante, documento, foto)
  // para que o atendente responda ao que a pessoa mandou em vez de "[imagem]".
  // DEFAULT FALSE de propósito — diferente de copilotEnabled/attendantEnabled,
  // aqui `undefined` significa DESLIGADO: a imagem do cliente (que pode ser
  // RG/CNH) sai para um provider externo e cada imagem custa dinheiro. Opt-in
  // explícito por org.
  visionEnabled: v.optional(v.boolean()),
  // Agente de grupo (v0.57, F4). DEFAULT FALSE como `visionEnabled`: responder
  // dentro de um grupo alcança gente que nunca falou com a empresa. A F1 só
  // declara o campo; quem o lê é a F4.
  groupAgentEnabled: v.optional(v.boolean()),
  // Resposta em áudio (onboarding v2, seção 5). DEFAULT FALSE como
  // `visionEnabled`: ausente = desligada (orgs existentes não mudam, sem
  // migração). Só o campo: quem lê é a porta de TTS (outro pacote). Ligada pelo
  // pacote recomendado do onboarding SÓ com a IA ativa e o aceite LGPD.
  voiceReplyEnabled: v.optional(v.boolean()),
  // Voz escolhida (id do provedor de TTS, decidido no spike D6). Ausente = padrão da porta.
  voiceReplyVoice: v.optional(v.string()),
  // P4.1: aviso de voz sintética, falado no INÍCIO do primeiro áudio de cada
  // conversa (`conversations.aiVoiceNoticeAt`). Ausente = sem aviso (padrão).
  voiceReplyNotice: v.optional(v.string()),
  // Aceite PRÓPRIO do autopilot em GRUPO (review de segurança nº 5). O
  // `autopilotEarlyAck` do atendente 1 a 1 foi assinado para outro risco:
  // responder sozinho a UMA pessoa que escreveu para a empresa. Publicar sozinho
  // numa sala de dezenas de terceiros é um risco maior e pede aceite próprio.
  // Sem ele (e com o atendente fora de `autopilot`), a política do grupo cai
  // para `suggest` — avisar, não travar: o operador escolhe, com o aviso na
  // frente e o audit `high` no rastro.
  groupAutopilotAck: v.optional(
    v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers") })
  ),
  providerConfig: v.optional(providerConfigValidator),
  // Teto amigável de uso mensal (nº de conversas atendidas). Kill-switch de custo.
  // Estourado, o atendente 1 a 1 abre repasse `ai_budget` (v0.69) em vez de
  // ficar mudo.
  monthlyConversationBudget: v.optional(v.number()),
  // Teto de GASTO mensal em R$ (v0.69, T04). Ausente = `warn` sem valor (nada
  // acontece até o admin definir `monthlyBrl`). `warn` só avisa (in-app +
  // e-mail aos admins em `warnPct`% e a 100%, 1×/mês cada); `block` a 100%
  // passa o atendente 1 a 1 para RASCUNHO + repasse `ai_budget` e suspende os
  // demais produtos de IA (motivo `teto_de_gastos`) até virar o mês (UTC).
  // Regras/faixas em lib/aiSpend.ts (`resolveSpendCap`/`validateSpendCapInput`).
  spendCap: v.optional(
    v.object({
      mode: v.union(v.literal("off"), v.literal("warn"), v.literal("block")),
      monthlyBrl: v.optional(v.number()),
      usdBrlRate: v.optional(v.number()), // default 5,5
      warnPct: v.optional(v.number()), // default 80
    })
  ),
});

export { aiConfigValidator };

// Perfil de agente em teamMembers (só para type:"ai" ou config do copiloto).
const agentProfileValidator = v.object({
  kind: v.union(v.literal("copilot"), v.literal("attendant")),
  // Todo atendente começa em "suggest" (gera rascunho, não auto-envia).
  // "classify" ("Só classificar"): o corretor humano conversa, a IA só acompanha,
  // qualifica e move de etapa — nunca responde nem grava rascunho (lib/attendantClassify.ts).
  mode: v.union(v.literal("suggest"), v.literal("autopilot"), v.literal("classify")),
  // LEGADO (perf Convex I/O, onda 2): o texto grande mora em `agentProfileTexts`
  // depois da migração; aqui só enquanto `textsMigratedAt` está ausente. Ler e
  // gravar SÓ por `lib/agentProfileTexts.ts` (teste agentTextsPort.test.ts).
  systemPrompt: v.optional(v.string()),
  knowledge: v.optional(v.string()),
  // Instante em que systemPrompt/knowledge saíram do doc para `agentProfileTexts`.
  // Ausente = texto ainda no doc (dual-read por membro).
  textsMigratedAt: v.optional(v.number()),
  language: v.optional(v.string()), // default "pt-BR"
  // Escopo de atuação: canais (só Meta até HMAC por-tenant no bridge) e boards.
  channelConfigIds: v.optional(v.array(v.id("channelConfigs"))),
  boardIds: v.optional(v.array(v.id("boards"))),
  schedule: v.optional(
    v.object({
      timezone: v.string(), // default "America/Sao_Paulo"
      startHour: v.number(),
      endHour: v.number(),
      days: v.optional(v.array(v.number())), // 0=Dom … 6=Sáb; ausente = todos
    })
  ),
  // Carimbo de data/hora no FIM do system prompt (sem ele o modelo chuta a data
  // do treino e não aplica regra do conhecimento que dependa de dia).
  // ATENÇÃO à semântica: ausente/undefined = LIGADO, só `false` desliga —
  // o INVERSO de `aiConfig.visionEnabled`, que é opt-in (undefined = off).
  includeCurrentDateTime: v.optional(v.boolean()),
  // Guardrail anti-bot (v0.65): detecta quando "o cliente" é outro robô
  // (auto-resposta, boletim, outro assistente virtual) e PARA o atendente antes
  // do loop infinito — abre repasse para verificação + etiqueta o lead.
  // Ausente/undefined = LIGADO (opt-out, como includeCurrentDateTime); só
  // `enabled:false` desliga. `tag` default "bot-suspeito".
  botGuard: v.optional(
    v.object({
      enabled: v.optional(v.boolean()),
      tag: v.optional(v.string()),
    })
  ),
  handoffKeywords: v.optional(v.array(v.string())), // ex.: ["humano", "atendente"]
  maxRepliesPerConversation: v.optional(v.number()), // default 20
  maxRepliesPerHour: v.optional(v.number()), // teto por janela (cliente-que-é-bot)
  // Silêncio que fecha a rajada de inbounds antes da IA responder (default 5s).
  // Quem digita fragmentado ("Oi" / "tudo" / "bem?") pede valores maiores.
  messageDebounceSeconds: v.optional(v.number()),
  maxToolCallsPerRun: v.optional(v.number()), // default 6
  model: v.optional(v.string()), // override do id canônico da org
  temperature: v.optional(v.number()),
  disclosure: v.optional(v.string()), // divulgação LGPD na 1ª resposta ao cliente
  // v0.71: "first_reply" (default/ausente) prepende a divulgação na 1ª resposta;
  // "on_demand" só se identifica quando perguntarem ou ao abrir repasse (lib/disclosure.ts).
  disclosureMode: v.optional(v.union(v.literal("first_reply"), v.literal("on_demand"))),
  // Regras de pipeline do atendente (P4 v4.1). Tudo opcional = comportamento atual.
  pipelineConfig: v.optional(
    v.object({
      boardId: v.optional(v.id("boards")), // board p/ novos leads dos canais do atendente
      initialStageId: v.optional(v.id("stages")), // deve pertencer a boardId
      advanceRules: v.optional(v.string()), // linguagem natural → seção "REGRAS DO FUNIL" do prompt
      qualifiedStageId: v.optional(v.id("stages")), // movimento DETERMINÍSTICO pós-qualificação
      qualifyThreshold: v.optional(v.number()), // score BANT mínimo p/ mover (default 3)
      allowMoveStages: v.optional(v.boolean()), // default true; false remove moveThisLead da run E recusa no executor
      // v4.2: whitelist de custom fields (keys de fieldDefinitions, entity lead)
      // que a IA pode preencher via updateThisLeadInfo. O executor valida chave
      // E opção server-side — o modelo nunca escreve fora desta lista.
      captureFields: v.optional(v.array(v.string())),
    })
  ),
  // Autopilot ANTECIPADO: quem ligou o autopilot sem passar pelo gate de
  // métricas (10 sugestões revisadas / 60% de aceitação) aceitando o risco
  // explicitamente. Fica no perfil (não só no auditLog) para a UI mostrar que o
  // gate foi pulado e por quem. Voltar ao modo sugestão NÃO apaga (histórico).
  autopilotEarlyAck: v.optional(
    v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers") })
  ),
  /**
   * Follow-ups que o PRÓPRIO atendente executa no vencimento (v0.60).
   *
   * Ausente = `mode:"draft"` (D1 da aprovação): a tarefa deixa de ser cosmética
   * em toda org, mas nada sai sozinho. Os números são todos configuráveis pela
   * UI de propósito — `lib/followUpSettings.ts` resolve os efetivos e é a fonte
   * ÚNICA compartilhada por backend e frontend.
   *
   * `quietStartHour`/`quietEndHour` (default 8–20) valem SEMPRE, INTERSECTADOS
   * com o `schedule` acima: um atendente 24h não pode cobrar Pix às 3h da
   * manhã. `dailyCap` é por NÚMERO (canal), com 0 = sem teto.
   */
  followUps: v.optional(
    v.object({
      mode: v.union(v.literal("off"), v.literal("draft"), v.literal("send")),
      maxChain: v.optional(v.number()),
      quietStartHour: v.optional(v.number()),
      quietEndHour: v.optional(v.number()),
      dailyCap: v.optional(v.number()),
      // v0.64: chave de custom field (entity lead, tipo date) com a data do
      // evento alvo do lead. Com ela, o `fire` cancela follow-up de evento que
      // já passou (`evento_passado`) e `scheduleFollowUp`/`resolveFollowUp`
      // recusam prazo posterior ao evento. Ausente = sem a guarda.
      eventDateField: v.optional(v.string()),
    })
  ),
  /**
   * Agenda externa (v0.64): fonte de verdade de datas/valores/vagas fora do
   * CRM (ex.: endpoint do site da org). Configurada = o atendente ganha a tool
   * de LEITURA `consultarAgenda`, executada na action com `fetch`, e o bloco
   * AGENDA do prompt manda consultar antes de falar de data/valor/vaga. A chave
   * fica cifrada em `orgSecrets` (purpose "external-agenda-api-key"), nunca em
   * env — é configuração da ORG, não do deployment.
   */
  externalAgenda: v.optional(
    v.object({
      enabled: v.boolean(),
      url: v.string(),
      apiKeyRef: v.optional(v.object({ kind: v.literal("orgSecret"), id: v.id("orgSecrets") })),
      headerName: v.optional(v.string()), // default "X-API-Key"
    })
  ),
});

// ── Campanhas de WhatsApp (disparo em massa) ──
// Tetos de envio de uma campanha. TODOS os números são estimativas de
// engenharia calibráveis (ver docs/AI-WHATSAPP-LIMITS.md) — o teto DURO vive em
// lib/campaignPacing.ts e nunca é ultrapassado, nem com override.
const campaignPacingValidator = v.object({
  minDelaySec: v.number(),
  maxDelaySec: v.number(),
  batchSize: v.number(), // envios entre pausas de lote (0 = sem lote)
  batchPauseMin: v.number(),
  maxPerHour: v.number(),
  maxPerDay: v.number(),
  maxNewContactsPerDay: v.optional(v.number()),
  respectWarmup: v.optional(v.boolean()), // bridge: aplica a rampa por idade do número
});

const campaignScheduleValidator = v.object({
  startAt: v.optional(v.number()), // ausente = ao lançar
  timezone: v.string(),
  windowStartHour: v.number(), // 0-23
  windowEndHour: v.number(), // 1-24 (exclusivo)
  days: v.array(v.number()), // 0=Dom … 6=Sáb
});

const campaignAckValidator = v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers") });

const campaignVariantValidator = v.object({
  text: v.string(),
  attachmentFileIds: v.optional(v.array(v.id("files"))),
});

const campaignTemplateParamValidator = v.object({
  // "field" = campo do destinatário (vars/nome), "const" = texto fixo
  source: v.union(v.literal("field"), v.literal("const")),
  value: v.string(),
});

const campaignAudienceFiltersValidator = v.object({
  boardId: v.optional(v.id("boards")),
  stageIds: v.optional(v.array(v.id("stages"))),
  tags: v.optional(v.array(v.string())),
  assignedTo: v.optional(v.id("teamMembers")),
  temperature: v.optional(v.union(v.literal("cold"), v.literal("warm"), v.literal("hot"))),
  priority: v.optional(
    v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"))
  ),
  lastActivityBefore: v.optional(v.number()),
  lastActivityAfter: v.optional(v.number()),
  noContactForDays: v.optional(v.number()), // 1..365 inteiro, validado nas mutations; último contato em qualquer direção
  onlyOpenWindow: v.optional(v.boolean()), // só quem tem janela de 24h aberta (Meta)
  excludeCampaignedWithinDays: v.optional(v.number()),
  excludeRepliedToCampaigns: v.optional(v.boolean()),
});

// Filtros do público "membros de grupos" (v0.57 / F5, D15). Não se misturam com
// os de segmento: ali a origem é um LEAD do CRM, aqui é um participante de uma
// sala de WhatsApp que pode nunca ter falado com a empresa.
const campaignMemberFiltersValidator = v.object({
  excludeAdmins: v.optional(v.boolean()),
  excludeExistingContacts: v.optional(v.boolean()),
  excludeCampaignedWithinDays: v.optional(v.number()),
  activeInGroupWithinDays: v.optional(v.number()), // falou no grupo nos últimos N dias
  excludeGroupChatIds: v.optional(v.array(v.id("groupChats"))), // quem também está nestes grupos sai
  /**
   * Seleção explícita de pessoas (chave do participante = `lid ?? phone`).
   *
   * Ausente ou vazio = TODOS os elegíveis, o comportamento de sempre. Presente,
   * só estas pessoas entram — e os demais filtros continuam valendo por cima
   * (um admin escolhido some se "não mandar para administradores" estiver
   * ligado). Chave que não existe nos grupos escolhidos é ignorada: a lista é
   * um recorte do público, não uma fonte de destinatário.
   *
   * Teto 1024 = o teto de participantes de um grupo do WhatsApp.
   */
  includeKeys: v.optional(v.array(v.string())),
});

const campaignStatusValidator = v.union(
  v.literal("draft"),
  v.literal("scheduled"),
  v.literal("running"),
  v.literal("paused"),
  v.literal("completed"),
  v.literal("canceled"),
  v.literal("failed")
);

const campaignRecipientStatusValidator = v.union(
  v.literal("pending"),
  v.literal("queued"),
  v.literal("sent"),
  v.literal("delivered"),
  v.literal("read"),
  v.literal("replied"),
  v.literal("failed"),
  v.literal("skipped"),
  v.literal("opted_out")
);

export {
  campaignPacingValidator,
  campaignScheduleValidator,
  campaignAckValidator,
  campaignVariantValidator,
  campaignTemplateParamValidator,
  campaignAudienceFiltersValidator,
  campaignMemberFiltersValidator,
  campaignStatusValidator,
  campaignRecipientStatusValidator,
};

// ── Publicações programadas em grupos de WhatsApp (v0.57 / F3, D7 e D8) ──
//
// "Todo dia às 12h o Guia posta no grupo XYZ". Uma publicação = destinos +
// agenda + fonte de conteúdo + política de aprovação. O worker é um job
// auto-reagendado POR publicação (molde do `campaignWorker.tick`), não um cron
// global: pausar uma publicação não pode depender de filtrar um cron.

// Agenda com granularidade de MINUTO e dias 1..7 (1 = segunda). É outra coisa
// que `campaignScheduleValidator` (janela de hora cheia, dias 0..6 domingo-
// primeiro): a campanha pergunta "posso enviar AGORA?", a publicação pergunta
// "QUANDO é o próximo disparo?". O helper puro é `lib/groupPostSchedule.ts`.
const groupPostScheduleValidator = v.object({
  timezone: v.string(), // IANA
  times: v.array(v.string()), // "HH:MM" locais, 1..10
  days: v.array(v.number()), // 1..7 (1 = segunda … 7 = domingo)
  startAt: v.optional(v.number()),
  endAt: v.optional(v.number()),
  jitterMinutes: v.optional(v.number()), // 0..30, determinístico por slot
});

const groupPostLibraryItemValidator = v.object({
  text: v.string(), // aceita spintax {a|b} e {{grupo}}/{{data}}/{{dia_semana}}
  attachmentFileIds: v.optional(v.array(v.id("files"))), // no máx. 1 (limite do bridge)
  contentType: v.optional(
    v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))
  ),
});

const groupPostContentValidator = v.object({
  kind: v.union(v.literal("library"), v.literal("ai")),
  library: v.optional(
    v.object({
      items: v.array(groupPostLibraryItemValidator),
      order: v.union(v.literal("sequential"), v.literal("random")),
      noRepeatWindow: v.optional(v.number()), // aleatório: não repete os últimos N
      cursor: v.optional(v.number()), // sequencial: próximo índice (circular)
      // Últimos índices sorteados, só o tanto que `noRepeatWindow` pede. Não é
      // histórico — é o estado mínimo da regra "não repita os últimos N".
      recentIndexes: v.optional(v.array(v.number())),
    })
  ),
  ai: v.optional(
    v.object({
      prompt: v.string(),
      persona: v.optional(v.union(v.literal("attendant"), v.literal("custom"))),
      customPersona: v.optional(v.string()), // usado quando persona === "custom"
      useKnowledge: v.boolean(), // injeta o `knowledge` do atendente
      maxChars: v.optional(v.number()),
      generateMinutesBefore: v.number(), // 5..1440 (default de produto: 60)
      requiresApproval: v.boolean(), // false exige `campaigns:full` para configurar
      onMissedApproval: v.union(v.literal("skip"), v.literal("send")),
    })
  ),
});

// Texto gerado pela IA esperando decisão humana. Vive no doc (é um por vez) em
// vez de tabela própria: a publicação só tem UM pendente, o do próximo slot.
const groupPostPendingValidator = v.object({
  text: v.string(),
  attachmentFileIds: v.optional(v.array(v.id("files"))),
  generatedAt: v.number(),
  dueAt: v.number(), // instante do slot a que este texto pertence
  slotKey: v.string(), // idempotência: texto de um slot não serve para outro
  status: v.union(v.literal("pendingApproval"), v.literal("approved"), v.literal("rejected")),
  approvedBy: v.optional(v.id("teamMembers")),
  editedText: v.optional(v.string()), // o humano corrigiu antes de aprovar
  model: v.optional(v.string()),
  provider: v.optional(v.string()),
});

const groupPostTimelineValidator = v.object({
  at: v.number(),
  kind: v.string(), // created | activated | paused | resumed | ended | sent | skipped | failed | pending | approved | rejected | caps
  detail: v.optional(v.string()),
  actorId: v.optional(v.id("teamMembers")),
  slotKey: v.optional(v.string()),
  // Só nas entradas `kind: "sent"` — é o que a aba "Histórico" liga ao inbox.
  sends: v.optional(
    v.array(
      v.object({
        groupChatId: v.id("groupChats"),
        conversationId: v.optional(v.id("conversations")),
        messageId: v.optional(v.id("messages")),
        error: v.optional(v.string()),
      })
    )
  ),
});

export {
  groupPostScheduleValidator,
  groupPostLibraryItemValidator,
  groupPostContentValidator,
  groupPostPendingValidator,
  groupPostTimelineValidator,
};

// Política de download de mídia em grupo (v0.62, `lib/groupMediaPolicy.ts`).
// Exportados: as mutations de `groupChats.ts` validam com os MESMOS validators.
export const groupMediaModeValidator = v.union(
  v.literal("all"),
  v.literal("mentions"),
  v.literal("off")
);
export const groupMediaOverrideModeValidator = v.union(
  v.literal("inherit"),
  v.literal("all"),
  v.literal("mentions"),
  v.literal("off")
);

// ── Agenda v2 (módulo `scheduling`): validadores compartilhados das tabelas `sched*` ──
// Docs: docs/architecture/agenda.md. Tudo aditivo; org sem o módulo ligado nunca grava aqui.
export const minuteInterval = v.object({ startMin: v.number(), endMin: v.number() }); // 0..1440, hora local

export const schedOrigin = v.union(
  v.literal("staff"), v.literal("ai"), v.literal("public"), v.literal("api"),
  v.literal("human_message"), v.literal("waitlist"), v.literal("import")
);

export const schedStatus = v.union(
  v.literal("pending_approval"), v.literal("scheduled"), v.literal("confirmed"),
  v.literal("checked_in"), v.literal("completed"), v.literal("no_show"),
  v.literal("cancelled"), v.literal("rescheduled")
);

export const smartMode = v.union(v.literal("off"), v.literal("rank"), v.literal("restrict"));

// ── MVP "Central" (unidades, setores, conversão, atribuição, painel) ──
// Tudo opcional e desligado por padrão: só age numa org com
// `settings.modules.<x> === true` (lib/orgModules.ts).
export const orgModulesValidator = v.object({
  units: v.optional(v.boolean()), // Unidades (hotéis/filiais)
  departments: v.optional(v.boolean()), // Setores + transferência + filas
  attribution: v.optional(v.boolean()), // Origem de anúncio, investimento, ROAS/CAC
  central: v.optional(v.boolean()), // Painel da Central (/app/central)
  // Instagram + Facebook Messenger (Meta Messaging). NÃO é da Central: fora de assertAnyModule.
  metaMessaging: v.optional(v.boolean()),
  // Telegram da equipe (Copiloto no Telegram, F0). NÃO é da Central: fora de assertAnyModule.
  telegram: v.optional(v.boolean()),
  // Tradução automática no inbox (F1). NÃO é da Central: fora de assertAnyModule.
  translation: v.optional(v.boolean()),
  // Agendamento (agenda por recurso, Agenda v2). NÃO é da Central: fora de assertAnyModule. Gate de plano.
  scheduling: v.optional(v.boolean()),
  // Carteira por responsável: membro `agent` só vê as conversas dos números de que é responsável
  // (lib/memberScope.ts). NÃO é da Central: fora de assertAnyModule. Gate de plano igual ao de Setores.
  memberScope: v.optional(v.boolean()),
  // Catálogo de produtos. NÃO é da Central: fora de assertAnyModule. Sem gate de plano.
  catalog: v.optional(v.boolean()),
  // Contatos fora do CRM (lib/ignoredChats.ts): o par (número conectado, telefone) marcado é descartado
  // na entrada. NÃO é da Central: fora de assertAnyModule. Gate de plano igual ao da Carteira.
  privateContacts: v.optional(v.boolean()),
});

// Contatos fora do CRM: política da org. Ausente = { whoCan: "owner", adminSees: "countAndLast4" }.
export const orgPrivateContactsSettingsValidator = v.object({
  whoCan: v.optional(v.union(v.literal("owner"), v.literal("anyAgent"), v.literal("managers"))),
  adminSees: v.optional(v.union(v.literal("countAndLast4"), v.literal("countOnly"))),
});

// ── Catálogo de produtos (lib/catalog.ts) ─────────────────────────────────
// Os validadores do catálogo modular (campos do ramo, visibilidade, sinalizações, configurações) moram em lib/catalogTypes.ts.
export { catalogAvailabilityValidator, orgCatalogSettingsValidator };
// Produto ou serviço; preço fixo, "a partir de" ou sob consulta (lib/catalog.ts). Ausentes = produto, fixo.
export const catalogItemTypeValidator = v.union(v.literal("product"), v.literal("service"));
export const catalogPriceModeValidator = v.union(v.literal("fixed"), v.literal("from"), v.literal("on_quote"));
export const catalogUsageValidator = v.object({
  code: v.string(),
  name: v.string(),
  variant: v.optional(v.string()),
  priceCents: v.number(),
  /** Ausente = fixo. "A partir de" e sob consulta não entram em soma. */
  priceMode: v.optional(catalogPriceModeValidator),
  compareAtPriceCents: v.optional(v.number()),
  availability: catalogAvailabilityValidator,
});
export const catalogVariantValidator = v.object({
  name: v.string(),
  code: v.optional(v.string()),
  priceCents: v.optional(v.number()),
  availability: v.optional(catalogAvailabilityValidator),
  quantity: v.optional(v.number()),
});
export const catalogAttributeValidator = v.object({ name: v.string(), value: v.string() });
// Item do pedido. `name` e `unitPriceCents` são a "foto" do momento do cálculo
// (para relatório e separação); ausentes em pedidos antigos e em item indisponível.
export const catalogOrderItemValidator = v.object({
  code: v.string(),
  variant: v.optional(v.string()),
  quantity: v.number(),
  name: v.optional(v.string()),
  unitPriceCents: v.optional(v.number()),
  /** Item sem preço fixo ("a partir de", sob consulta): sem `unitPriceCents`, fica fora do total; a equipe combina. */
  priceMode: v.optional(v.union(v.literal("from"), v.literal("on_quote"))),
  /** Entrou depois de oferecido pela recomendação, por uma combinação ou por envio da equipe (medição). */
  origin: v.optional(v.union(v.literal("recommendation"), v.literal("pairing"), v.literal("team"))),
});
export const catalogOfferOriginValidator = v.union(v.literal("recommendation"), v.literal("pairing"));
export const catalogOrderStateValidator = v.object({
  items: v.array(catalogOrderItemValidator),
  delivery: v.boolean(),
  /** Resumo escrito pelo sistema, com os valores do momento do cálculo. */
  summaryText: v.string(),
  totalCents: v.number(),
});
export const catalogOrderStatusValidator = v.union(
  v.literal("open"),
  v.literal("sent"),
  v.literal("closed"),
  v.literal("discarded"),
);
// Filtro da exportação do catálogo (lib/catalogExport.ts): tudo o que vier precisa valer.
export const catalogExportFilterValidator = v.object({
  search: v.optional(v.string()),
  category: v.optional(v.string()),
  brand: v.optional(v.string()),
  availability: v.optional(catalogAvailabilityValidator),
  visibility: v.optional(v.union(v.literal("visiveis"), v.literal("ocultos"))),
  missing: v.optional(v.union(v.literal("foto"), v.literal("categoria"), v.literal("marca"))),
  tag: v.optional(v.string()),
  itemType: v.optional(catalogItemTypeValidator),
  minPriceCents: v.optional(v.number()),
  maxPriceCents: v.optional(v.number()),
  productIds: v.optional(v.array(v.id("catalogItems"))),
  // Os mesmos de `catalog.listItems`, aplicados no servidor pelas faixas de quem pediu.
  view: v.optional(catalogViewValidator),
  fieldFilters: v.optional(v.array(catalogFieldFilterValidator)),
});
export const catalogPairingSuggestionValidator = v.union(
  v.object({ kind: v.literal("search"), term: v.string() }),
  v.object({ kind: v.literal("product"), code: v.string() }),
);

// Tradução automática (F1): opções da org. Ausente = padrões (lib/translationGate.ts).
export const orgTranslationSettingsValidator = v.object({
  provider: v.optional(v.union(v.literal("auto"), v.literal("libretranslate"), v.literal("llm"))), // ausente = auto
  teamLanguage: v.optional(v.string()), // ausente = "pt-BR"
  inboundMode: v.optional(v.union(v.literal("auto"), v.literal("ask"))), // ausente = auto
  outboundMode: v.optional(
    v.union(v.literal("direct"), v.literal("quick_review"), v.literal("strict_review"))
  ), // ausente = quick_review
  skipWhenSameLanguage: v.optional(v.boolean()), // ausente = true
  tone: v.optional(v.union(v.literal("neutral"), v.literal("formal"), v.literal("informal"))), // ausente = neutral
  glossary: v.optional(v.array(v.string())), // ≤ 100 termos que NÃO se traduzem
});

// Idioma efetivo da conversa (tradução automática). Não é "quente": muda raramente.
export const conversationTranslationValidator = v.object({
  lang: v.optional(v.string()),
  source: v.optional(v.union(v.literal("auto"), v.literal("manual"), v.literal("contact"))),
  mode: v.optional(v.union(v.literal("auto"), v.literal("manual"), v.literal("off"))),
  detectedAt: v.optional(v.number()),
  divergentStreak: v.optional(v.number()),
  candidateLang: v.optional(v.string()),
});

// C1 — preferências de aviso (por canal, pausa, silêncio) e padrões da org.
export const notifPresetValidator = v.union(v.literal("all"), v.literal("mine"), v.literal("none"));
// Mapa flag → bool por canal externo (o sino não entra: tipos acionáveis nunca desligam).
// As chaves são os mesmos flags de `PREFERENCE_FLAG`, validadas na mutation.
export const notifChannelFlagsValidator = v.object({
  email: v.optional(v.record(v.string(), v.boolean())),
  telegram: v.optional(v.record(v.string(), v.boolean())),
  push: v.optional(v.record(v.string(), v.boolean())),
});
export const notifQuietHoursValidator = v.object({
  enabled: v.boolean(),
  start: v.string(), // "HH:MM"
  end: v.string(), // "HH:MM"
  timeZone: v.string(), // IANA
});
export const orgNotificationDefaultsValidator = v.object({
  preset: notifPresetValidator,
  hidePreviewOnLockScreen: v.optional(v.boolean()),
});

// Telegram da equipe (F0+): opções da org. Ausente = padrões (ver docs/architecture/telegram.md).
export const orgTelegramSettingsValidator = v.object({
  protectContent: v.optional(v.boolean()), // protect_content nas mensagens do bot (D12)
  discreet: v.optional(v.boolean()), // modo discreto (D15, F1)
  allowAutoMode: v.optional(v.boolean()), // modo automático da assistente (D22, F3); ausente = permitido
});

// Tipo de contato da conversa/lead. Ausente = "lead" — só lead entra em
// conversão, ROAS e CAC (hóspede, fornecedor e agência não são venda nova).
export const contactKindValidator = v.union(
  v.literal("lead"),
  v.literal("guest"),
  v.literal("supplier"),
  v.literal("agency"),
  v.literal("other")
);

// Origem do lead (anúncio, UTM, indicação). Gravada UMA vez (primeiro toque):
// o ingest Meta só preenche quando ainda não existe.
export const leadAttributionValidator = v.object({
  source: v.string(), // "meta_ads" | "google_ads" | "instagram" | "site" | "booking" | "indicacao" | "organico" | "retorno"
  campaignName: v.optional(v.string()),
  campaignKey: v.optional(v.string()),
  adId: v.optional(v.string()),
  adHeadline: v.optional(v.string()),
  adSourceUrl: v.optional(v.string()),
  ctwaClid: v.optional(v.string()),
  gclid: v.optional(v.string()),
  utmSource: v.optional(v.string()),
  utmMedium: v.optional(v.string()),
  utmCampaign: v.optional(v.string()),
  utmContent: v.optional(v.string()),
  utmTerm: v.optional(v.string()),
  trackingCode: v.optional(v.string()),
  fbclid: v.optional(v.string()),
  fbc: v.optional(v.string()),
  landingUrl: v.optional(v.string()),
  referrer: v.optional(v.string()),
  capturedAt: v.number(),
});

export const unitFields = {
  organizationId: v.id("organizations"),
  name: v.string(),
  shortName: v.optional(v.string()),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
  kind: v.optional(v.string()), // "Pousada" | "Hotel boutique" ...
  color: v.string(), // hex
  status: v.union(v.literal("active"), v.literal("onboarding"), v.literal("inactive")),
  roomsCount: v.optional(v.number()),
  bookingUrl: v.optional(v.string()),
  whatsappLabel: v.optional(v.string()),
  channelConfigIds: v.optional(v.array(v.id("channelConfigs"))),
  boardId: v.optional(v.id("boards")),
  description: v.optional(v.string()),
  order: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
};

export const departmentFields = {
  organizationId: v.id("organizations"),
  name: v.string(),
  description: v.optional(v.string()),
  color: v.string(),
  icon: v.optional(v.string()), // nome do ícone lucide
  memberIds: v.array(v.id("teamMembers")),
  unitIds: v.optional(v.array(v.id("units"))), // vazio/ausente = todas
  isEntry: v.optional(v.boolean()), // fila de entrada
  order: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
};

export const adSpendFields = {
  organizationId: v.id("organizations"),
  date: v.string(), // YYYY-MM-DD
  platform: v.union(v.literal("meta"), v.literal("google"), v.literal("other")),
  campaignName: v.string(),
  campaignKey: v.string(), // normalizado: minúsculo, sem acento, espaços→-
  unitId: v.optional(v.id("units")),
  amount: v.number(),
  currency: v.string(),
  impressions: v.optional(v.number()),
  clicks: v.optional(v.number()),
  createdAt: v.number(),
};

const applicationTables = {
  // Organizations
  organizations: defineTable({
    name: v.string(),
    slug: v.string(),
    // Membro que criou a org pelo cadastro (`createOrganization`). Só ele recebe o
    // assistente de configuração inicial sozinho. Ausente (org antiga ou criada
    // por script) = ninguém.
    createdByMemberId: v.optional(v.id("teamMembers")),
    settings: v.object({
      timezone: v.string(),
      currency: v.string(),
      // v0.67: DDI (código de discagem, só dígitos — "55", "1", "61") assumido
      // quando um telefone é digitado/importado SEM código de país. Ausente =
      // "55" (Brasil). Fonte única de resolução: `lib/orgPhone.ts`.
      defaultCountryCode: v.optional(v.string()),
      aiConfig: v.optional(aiConfigValidator),
      // Campanhas: palavras-chave inbound que colocam o remetente na lista de
      // supressão (optOuts). Ausente = ["SAIR","PARAR","STOP","CANCELAR"].
      optOutKeywords: v.optional(v.array(v.string())),
      // Campanhas: tetos default da org (sobrepõem a tabela segura de
      // lib/campaignPacing, nunca o teto duro). Ausente = tabela.
      campaignDefaults: v.optional(campaignPacingValidator),
      // MVP Central — módulos opcionais (ausente = todos desligados).
      modules: v.optional(orgModulesValidator),
      // Telegram da equipe (F0): protect_content / discreto / automático.
      telegram: v.optional(orgTelegramSettingsValidator),
      // C1: padrões de aviso da org (preset de quem não escolheu + ocultar prévia). Ausente = "all".
      notificationDefaults: v.optional(orgNotificationDefaultsValidator),
      // Tradução automática (F1): só age com `modules.translation === true`.
      translation: v.optional(orgTranslationSettingsValidator),
      // Contatos fora do CRM: só age com `modules.privateContacts === true`.
      privateContacts: v.optional(orgPrivateContactsSettingsValidator),
      // Catálogo modular: liberação, nome do item, regras da equipe e extensões (`catalogSettingsOf`).
      catalog: v.optional(orgCatalogSettingsValidator),
      // Vocabulário da conta (`lib/orgLabels.ts`). Ausente = padrão do ramo ou geral.
      labels: v.optional(orgLabelsValidator),
      // Org de demonstração: habilita `demoSim` e BLOQUEIA todo envio real
      // (o dispatch do WhatsApp marca `delivered` sem chamar rede).
      demoMode: v.optional(v.boolean()),
      // v0.64: roteamento do lead que entra por `POST /api/v1/inbound/lead`
      // (formulários do site): tag → board/estágio. Primeira regra que casa
      // vence; sem regra = 1º estágio do board padrão (comportamento antigo).
      inboundLeadRouting: v.optional(
        v.object({
          rules: v.array(
            v.object({ tag: v.string(), boardId: v.id("boards"), stageId: v.id("stages") })
          ),
        })
      ),
      // v0.64: boas-vindas automáticas pelo WhatsApp ao lead que entra por
      // `POST /api/v1/inbound/lead` com telefone E pelo menos uma tag de
      // `requireAnyTag` (ex.: "optin:whatsapp" = consentimento de marketing,
      // "contato:inscricao" = execução do pedido). `messages`: primeira entrada
      // cuja `matchTag` está nas tags do lead vence; `"*"` = texto padrão.
      // Variáveis: {primeiroNome}, {nome}, {titulo}, {tag:<prefixo>} (valor da
      // tag `<prefixo>:<valor>`). UMA mensagem por lead; opt-out é respeitado;
      // falha de entrega abre repasse humano.
      inboundLeadWelcome: v.optional(
        v.object({
          enabled: v.boolean(),
          channelConfigId: v.id("channelConfigs"),
          requireAnyTag: v.array(v.string()),
          messages: v.array(v.object({ matchTag: v.string(), text: v.string() })),
        })
      ),
    }),
    // Billing (B1): plano gravado na org. Ausente = legacy, sem gate. Ver orgBillingValidator.
    billing: v.optional(orgBillingValidator),
    // Painel /admin: instante em que a org ficou "ativada" (1º canal conectado). Carimbo único, fora de
    // `billing` (a porta de plano não o toca). Escrito só por `lib/platformActivation.ts` e pelo backfill.
    activatedAt: v.optional(v.number()),
    // Painel /admin: 1º atendimento da IA a um cliente de verdade (resposta ou rascunho; o mesmo commit que
    // grava `aiAttendances`). Carimbo único, escrito só por `lib/platformActivation.ts:noteFirstAiAttendance`.
    firstAiAttendanceAt: v.optional(v.number()),
    // Migração para Relatórios (`opsReportsMigration.ts`): a op ligou o módulo; alguém da conta ligou ou desligou
    // depois (só `setOrgModulesCore` grava); a conta usava a Central antes (nota de primeira abertura).
    reportsEnabledByMigrationAt: v.optional(v.number()),
    reportsModuleChangedByOrgAt: v.optional(v.number()),
    reportsCohortNoteFrom: v.optional(v.number()),
    // A migração já tratou o padrão de página desta conta (não regrava depois de "restaurar padrão").
    reportsDefaultsAppliedAt: v.optional(v.number()),
    // C1: carimbo "AAAA-MM-DD" (data local da org) do último resumo diário enviado.
    lastDailyDigestDate: v.optional(v.string()),
    onboardingMeta: v.optional(v.object({
      industry: v.optional(v.string()),
      companySize: v.optional(v.string()),
      mainGoal: v.optional(v.string()),
      wizardCompletedAt: v.optional(v.number()),
      // ── v2 (aditivo; docs/architecture/leads-pipeline.md › Configuração inicial) ──
      wizardVersion: v.optional(v.number()), // 2 = entrou no fluxo novo
      business: v.optional(v.object({
        displayName: v.optional(v.string()), // ≤ 80
        offer: v.optional(v.string()), // ≤ 600
        audience: v.optional(v.string()), // ≤ 400
        tone: v.optional(v.union(v.literal("formal"), v.literal("amigavel"), v.literal("descontraido"))),
        region: v.optional(v.string()), // ≤ 80
      })),
      aiAssisted: v.optional(v.boolean()),
      // Só o que NÃO dá para derivar de dados reais (pulou, testou, revisou).
      steps: v.optional(v.object({
        business: v.optional(onboardingStepStateValidator),
        funnel: v.optional(onboardingStepStateValidator),
        whatsapp: v.optional(onboardingStepStateValidator),
        attendant: v.optional(onboardingStepStateValidator),
        test: v.optional(onboardingStepStateValidator),
        extras: v.optional(onboardingStepStateValidator),
        team: v.optional(onboardingStepStateValidator),
      })),
      wizardDeferredAt: v.optional(v.number()), // "Continuar depois"
    })),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_billing_status", ["billing.status"]) // painel /admin: lista de orgs por status do plano
    .index("by_billing_status_and_quiet", ["billing.status", "billing.quiet"]) // painel /admin: VIP = legacy + quiet
    .index("by_billing_status_and_trial_end", ["billing.status", "billing.trialEndsAt"]) // painel /admin: testes por fim
    // Agenda v2 (A4): o job horário lê só as orgs com o módulo ligado (campo aninhado; zero orgs = zero leituras).
    .index("by_scheduling_module", ["settings.modules.scheduling"])
    // painel /admin: empresas ativadas (por data de ativação) / ainda não ativadas (`activatedAt` ausente)
    .index("by_activated_at", ["activatedAt"])
    .index("by_first_ai_attendance_at", ["firstAiAttendanceAt"]) // painel /admin: recontagem de `orgsFirstAiAttendance`
    // painel /admin: busca de empresa por nome
    .searchIndex("search_name", { searchField: "name" }),

  // Team Members (humans and AI agents)
  teamMembers: defineTable({
    organizationId: v.id("organizations"),
    userId: v.optional(v.id("users")), // null for AI agents
    name: v.string(),
    email: v.optional(v.string()),
    role: v.union(v.literal("admin"), v.literal("manager"), v.literal("agent"), v.literal("ai")),
    type: v.union(v.literal("human"), v.literal("ai")),
    status: v.union(v.literal("active"), v.literal("inactive"), v.literal("busy")),
    avatarFileId: v.optional(v.id("files")),
    capabilities: v.optional(v.array(v.string())),
    permissions: v.optional(permissionsValidator),
    // Perfil do agente IA (persona, modo suggest/autopilot, escopo, guardrails).
    agentProfile: v.optional(agentProfileValidator),
    mustChangePassword: v.optional(v.boolean()),
    // Tema de interface da pessoa (fv2-14); replicado nas associações humanas.
    uiTheme: v.optional(uiThemeValidator),
    uiLocale: v.optional(uiLocaleValidator),
    invitedBy: v.optional(v.id("teamMembers")),
    // Vínculo com a org. `status` é PRESENÇA (active/busy); a remoção grava
    // `removedAt` e corta o acesso (lib/auth.ts → isMembershipRevoked). O
    // `status: "inactive"` antigo segue valendo como "removido" (legado:
    // era o único caminho que gravava inactive).
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.id("teamMembers")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_user", ["userId"])
    .index("by_email", ["email"])
    .index("by_organization_and_type", ["organizationId", "type"])
    .index("by_organization_and_user", ["organizationId", "userId"]),

  // Textos grandes do agente IA (persona + conhecimento, 30–40 KB), fora do doc
  // do membro para que os leitores de metadados (assignee de Inbox/Kanban,
  // roteamento, elegibilidade, commit) não paguem por eles. Uma linha por membro.
  // Acesso SÓ por lib/agentProfileTexts.ts.
  agentProfileTexts: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    systemPrompt: v.optional(v.string()),
    knowledge: v.optional(v.string()),
    // Conhecimento gerado pela conversa de configuração (`/comecar`): a montagem
    // do prompt o põe no envelope `<crm_data untrusted>` (`lib/agentKnowledge.ts`).
    // Ausente = conhecimento escrito pela empresa, vai ao prompt como sempre foi.
    knowledgeEnvelope: v.optional(v.boolean()),
    updatedAt: v.number(),
  })
    .index("by_member", ["teamMemberId"])
    .index("by_organization", ["organizationId"]),

  // API Keys for AI agents
  apiKeys: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    name: v.string(),
    keyHash: v.string(),
    lastUsed: v.optional(v.number()),
    rateWindowStart: v.optional(v.number()), // fixed-window rate limit state
    rateWindowCount: v.optional(v.number()),
    isActive: v.boolean(),
    // Permissões PRÓPRIAS da chave (preset ou subconjunto): as efetivas são a interseção com as do membro
    // (`lib/apiKeyModel.ts`). Ausente = as do membro.
    permissions: v.optional(permissionsValidator),
    // Agente (robô) × pessoa nos aceites "só de pessoa" (`lib/agentActor.ts`). Ausente = chave antiga: decide o
    // tipo do membro. Chave nova: membro IA = `agent`; humano = `agent` salvo aceite explícito e auditado.
    actsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    // Membro que criou a chave. Criador removido (e diferente do dono) = a chave para de valer
    // (`getByKeyHash`). Ausente = chave antiga: segue como antes.
    createdBy: v.optional(v.id("teamMembers")),
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_team_member", ["teamMemberId"])
    .index("by_key_hash", ["keyHash"])
    .index("by_key_hash_and_active", ["keyHash", "isActive"]),

  // Boards (pipelines)
  boards: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    description: v.optional(v.string()),
    color: v.string(),
    isDefault: v.boolean(),
    order: v.number(),
    // Soft-delete timestamp: undefined = active, set = archived
    archivedAt: v.optional(v.number()),
    // Exclusão definitiva em andamento (cascata batched): o board fica arquivado
    // até o job terminar, mas não pode ser restaurado nem re-excluído.
    deletionStartedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_order", ["organizationId", "order"]),

  // Stages within boards
  stages: defineTable({
    organizationId: v.id("organizations"),
    boardId: v.id("boards"),
    name: v.string(),
    color: v.string(),
    order: v.number(),
    isClosedWon: v.boolean(),
    isClosedLost: v.boolean(),
    // Aviso "sem contato nosso há X dias" (Requer atenção › Sem contato): inteiro 1..365, ausente =
    // desligado. Etapas de ganho/perda nunca entram, mesmo com o campo. Leitor: `attentionNoContact.ts`.
    attentionAfterDays: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_board", ["boardId"])
    .index("by_board_and_order", ["boardId", "order"]),

  // Lead Sources
  leadSources: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    type: v.union(
      v.literal("website"),
      v.literal("social"),
      v.literal("email"),
      v.literal("phone"),
      v.literal("referral"),
      v.literal("api"),
      v.literal("campaign"),
      v.literal("other")
    ),
    isActive: v.boolean(),
    createdAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Custom Field Definitions
  fieldDefinitions: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    key: v.string(),
    type: v.union(
      v.literal("text"),
      v.literal("number"),
      v.literal("boolean"),
      v.literal("date"),
      v.literal("select"),
      v.literal("multiselect")
    ),
    entityType: v.optional(v.union(v.literal("lead"), v.literal("contact"))),
    options: v.optional(v.array(v.string())),
    isRequired: v.boolean(),
    order: v.number(),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_key", ["organizationId", "key"])
    .index("by_organization_and_entity", ["organizationId", "entityType"])
    .index("by_organization_and_entity_and_key", ["organizationId", "entityType", "key"]),

  // Contacts
  contacts: defineTable({
    organizationId: v.id("organizations"),
    // Carteira por responsável: membro que criou o contato à mão (para ele enxergar o próprio
    // contato antes de existir lead). Ausente em contatos criados pelo ingest/importação.
    createdByMemberId: v.optional(v.id("teamMembers")),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    company: v.optional(v.string()),
    title: v.optional(v.string()),
    whatsappNumber: v.optional(v.string()),
    // Última checagem do número no WhatsApp (gateway bridge). Só vale enquanto o
    // número ATUAL do contato (`whatsappNumber ?? phone`, só dígitos) for igual a
    // `phone`; editar o número ou uma mensagem recebida do contato invalida.
    // `not_on_whatsapp` trava envio automático (lib/whatsappCheck.ts).
    whatsappCheck: v.optional(v.object({
      phone: v.string(),
      status: v.union(v.literal("not_on_whatsapp"), v.literal("verified")),
      checkedAt: v.number(),
    })),
    // Orçamento de CONSULTAS ao gateway por contato/número (lib/whatsappCheck.ts
    // `reserveWhatsappLookup`): espaçamento mínimo + teto diário, compartilhado por
    // self-heal, boas-vindas e "Tentar novamente" (mensagens diferentes do mesmo
    // contato disputam o mesmo documento, então o OCC as serializa).
    whatsappLookup: v.optional(v.object({
      phone: v.string(),
      at: v.number(),
      day: v.string(),
      count: v.number(),
      // Nova conversa: "conferir" e "iniciar" são UMA interação (duas consultas
      // seguidas). A 1ª reserva abre UMA consulta grátis por 2 min.
      burst: v.optional(v.object({ until: v.number() })),
    })),
    // `recipient_not_found` SEGUIDOS para o número atual quando nada pôde ser
    // marcado (checagem indisponível/inconclusiva): a partir de 2 o envio automático
    // para (lib/whatsappCheck.ts `isAutomatedSendBlocked`). Zera com número diferente,
    // mensagem recebida ou envio aceito pelo gateway.
    whatsappFails: v.optional(v.object({
      phone: v.string(),
      count: v.number(),
      at: v.number(),
    })),
    telegramUsername: v.optional(v.string()),
    instagramUsername: v.optional(v.string()), // Meta Messaging: @ do IG (sem phone)
    tags: v.array(v.string()),
    searchText: v.optional(v.string()),

    // Identity
    photoFileId: v.optional(v.id("files")),
    // Foto exibida (derivada, NUNCA vem do cliente nem entra em backup/CSV): URL do
    // storage DESTE deployment (`ctx.storage.getUrl`, estável enquanto o arquivo
    // existir). Foto manual (`photoFileId`) vence a do WhatsApp (`contactAvatars`).
    // Só é escrita quando o valor exibido muda (lib/contactAvatar.ts).
    avatarUrl: v.optional(v.string()),
    bio: v.optional(v.string()),

    // Social Profiles
    linkedinUrl: v.optional(v.string()),
    instagramUrl: v.optional(v.string()),
    facebookUrl: v.optional(v.string()),
    twitterUrl: v.optional(v.string()),

    // Location
    city: v.optional(v.string()),
    state: v.optional(v.string()),
    country: v.optional(v.string()),

    // Professional
    industry: v.optional(v.string()),
    companySize: v.optional(v.string()),
    cnpj: v.optional(v.string()),
    companyWebsite: v.optional(v.string()),

    // Behavioral
    preferredContactTime: v.optional(v.union(
      v.literal("morning"), v.literal("afternoon"), v.literal("evening")
    )),
    deviceType: v.optional(v.union(
      v.literal("android"), v.literal("iphone"), v.literal("desktop"), v.literal("unknown")
    )),
    utmSource: v.optional(v.string()),
    acquisitionChannel: v.optional(v.string()),

    // Social Metrics
    instagramFollowers: v.optional(v.number()),
    linkedinConnections: v.optional(v.number()),
    socialInfluenceScore: v.optional(v.number()),

    // Custom Fields
    customFields: v.optional(v.record(v.string(), v.any())),

    // Enrichment provenance
    enrichmentMeta: v.optional(v.record(v.string(), v.object({
      source: v.string(),
      updatedAt: v.number(),
      confidence: v.optional(v.number()),
    }))),

    // Flexible overflow for future AI-discovered data
    enrichmentExtra: v.optional(v.record(v.string(), v.any())),

    // Opt-out de IA (LGPD art. 18): 9ª condição de elegibilidade do atendente —
    // contato com aiOptOut nunca recebe resposta automática (escala p/ humano).
    aiOptOut: v.optional(v.boolean()),

    // Tipo de contato (PR1 "Não é cliente / Virar lead", lib/contactRelation.ts).
    // Ausente = não classificado (comporta-se como cliente, como antes).
    // Pessoal/Equipe/Fornecedor/Parceiro/Robô = fora do comercial: a IA nunca
    // responde nem processa, leads fora do funil. Escrita SÓ pela porta única
    // `setContactRelationCore` (lib/contactRelationOps.ts).
    relation: v.optional(contactRelationValidator),
    relationMeta: v.optional(contactRelationMetaValidator),
    // Cliente da casa (Agenda, `schedSettings.deposit`): já foi atendido antes, não paga sinal. `ai` = o cliente disse na conversa
    // (`deposit.trustClientWord`); `staff` = a equipe marcou. Escrita só por `lib/houseClientOps.ts`. Ausente = não sabemos.
    houseClient: v.optional(v.object({
      source: v.union(v.literal("ai"), v.literal("staff")),
      by: v.optional(v.id("teamMembers")),
      at: v.number(),
    })),
    houseClientDeniedAt: v.optional(v.number()), // a equipe TIROU a marca: a palavra do cliente não a devolve (só a equipe)

    // Tradução automática (F1): idioma preferido (BCP-47 curto, lib/languages.ts).
    preferredLanguage: v.optional(v.string()),
    languageSource: v.optional(v.union(v.literal("manual"), v.literal("auto"))),

    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_email", ["email"])
    .index("by_phone", ["phone"])
    .index("by_organization_and_email", ["organizationId", "email"])
    .index("by_organization_and_phone", ["organizationId", "phone"])
    .index("by_organization_and_whatsapp_number", ["organizationId", "whatsappNumber"])
    .index("by_organization_and_company", ["organizationId", "company"])
    .index("by_organization_and_city", ["organizationId", "city"])
    // PR2: filtro por tipo de contato (Contatos, campanhas, Central) por range.
    .index("by_organization_and_relation", ["organizationId", "relation"])
    // Sincronização incremental (`GET /contacts?updatedSince=`, frente M).
    .index("by_organization_and_updated", ["organizationId", "updatedAt"])
    .searchIndex("search_contacts", { searchField: "searchText", filterFields: ["organizationId"] }),

  // Leads
  leads: defineTable({
    organizationId: v.id("organizations"),
    title: v.string(),
    contactId: v.optional(v.id("contacts")),
    boardId: v.id("boards"),
    stageId: v.id("stages"),
    assignedTo: v.optional(v.id("teamMembers")),
    // Carteira por responsável (módulo `memberScope`): número pelo qual o lead é atendido. Decide a
    // carteira SEM tocar em `assignedTo` (que é o interruptor da IA: `lead_de_humano`). Só é gravado
    // com o módulo ligado, pela porta `lib/leadChannel.ts`; ausente = lead sem número (manual, site).
    channelConfigId: v.optional(v.id("channelConfigs")),
    value: v.number(),
    currency: v.string(),
    priority: v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent")),
    temperature: v.union(v.literal("cold"), v.literal("warm"), v.literal("hot")),
    sourceId: v.optional(v.id("leadSources")),
    tags: v.array(v.string()),
    customFields: v.record(v.string(), v.any()),
    qualification: v.optional(v.object({
      budget: v.optional(v.boolean()),
      authority: v.optional(v.boolean()),
      need: v.optional(v.boolean()),
      timeline: v.optional(v.boolean()),
      score: v.optional(v.number()),
    })),
    conversationStatus: v.union(
      v.literal("new"),
      v.literal("active"),
      v.literal("waiting"),
      v.literal("closed")
    ),
    handoffState: v.optional(v.object({
      status: v.union(v.literal("requested"), v.literal("pending"), v.literal("completed")),
      fromMemberId: v.id("teamMembers"),
      toMemberId: v.optional(v.id("teamMembers")),
      reason: v.string(),
      summary: v.optional(v.string()),
      suggestedActions: v.optional(v.array(v.string())),
      requestedAt: v.number(),
      completedAt: v.optional(v.number()),
    })),
    closedAt: v.optional(v.number()),
    closedReason: v.optional(v.string()),
    closedType: v.optional(v.union(v.literal("won"), v.literal("lost"))),
    // Registro de atribuição (env `LEAD_ASSIGNMENT_LEDGER`), escritos SÓ por `lib/leadAssign.ts`:
    assignedAt: v.optional(v.number()), // com a pessoa desde; ausente = sem pessoa, ou atribuído antes do registro
    pendingAssignmentId: v.optional(v.id("leadAssignments")), // existe só enquanto falta a 1ª resposta da equipe
    // De quem é o ganho/perda, fixado ao fechar; sai ao reabrir. "shared"/"none" = fechou sem uma pessoa a creditar (número
    // compartilhado, admin escolhido por falta de opção, sem dono). AUSENTE num lead fechado = o registro não viu o fechamento.
    closedOwnerId: v.optional(v.union(v.id("teamMembers"), v.literal("shared"), v.literal("none"))),
    // T03 (porta única de etapa): instante em que o lead ENTROU na etapa
    // atual — gravado na criação e em toda mudança por
    // lib/leadStageMove.moveLeadToStageCore. Ausente = legado (backfill em
    // leads:internalBackfillClosedAt).
    stageEnteredAt: v.optional(v.number()),
    // Espaço tipado para a T16 (motivos de perda estruturados): gravados pelo
    // núcleo SÓ quando vêm no fechamento como perdido; limpos ao reabrir/ganhar.
    lossReasonKey: v.optional(v.string()),
    lostFromStageId: v.optional(v.id("stages")),
    // Soft-delete timestamp: undefined = active, set = archived
    archivedAt: v.optional(v.number()),
    importedAt: v.optional(v.number()), // criado por importação (`insertImportedLead`): não é "contato novo" nos relatórios
    // MVP Central — unidade (hotel/filial), tipo de contato e origem.
    unitId: v.optional(v.id("units")),
    contactKind: v.optional(contactKindValidator),
    attribution: v.optional(leadAttributionValidator),
    lastActivityAt: v.number(),
    // Carimbos de contato (PR-B, 12/2026). Escritos SÓ por `lib/leadContact.ts` (`leadContactPatch`/
    // `stampLeadContact`, guard `leadContactPort.test.ts`), sempre com Math.max (nunca andam para trás).
    // `lastActivityAt` continua com seus ~35 escritores e NÃO é "último contato".
    lastCustomerMessageAt: v.optional(v.number()), // última mensagem do cliente
    lastHumanMessageAt: v.optional(v.number()), // última mensagem de uma pessoa da equipe (app, API, celular)
    lastAiMessageAt: v.optional(v.number()), // última mensagem escrita pela IA e enviada (rascunho aprovado conta aqui)
    lastTeamContactAt: v.optional(v.number()), // max(humano, IA): o campo indexado do alerta "sem contato nosso"
    lastAutomatedMessageAt: v.optional(v.number()), // campanha, boas-vindas, agenda: só dado, fora de qualquer conta de contato
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_board", ["organizationId", "boardId"])
    .index("by_organization_and_unit", ["organizationId", "unitId"])
    // Painel da Central: leads criados/fechados no período sem varrer a org.
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    .index("by_organization_and_imported_and_created", ["organizationId", "importedAt", "createdAt"]) // relatórios: criados, sem ler os importados
    // Sincronização incremental (`GET /leads?updatedSince=`, frente M).
    .index("by_organization_and_updated", ["organizationId", "updatedAt"])
    .index("by_organization_and_closed", ["organizationId", "closedAt"])
    .index("by_board", ["boardId"])
    .index("by_stage", ["stageId"])
    .index("by_assigned_to", ["assignedTo"])
    .index("by_contact", ["contactId"])
    .index("by_organization_and_stage", ["organizationId", "stageId"])
    .index("by_organization_and_assigned", ["organizationId", "assignedTo"])
    // Carteira por responsável: leads atribuídos ao membro, do mais ativo para o menos (lista de conversas).
    .index("by_organization_and_assigned_and_last_activity", ["organizationId", "assignedTo", "lastActivityAt"])
    .index("by_organization_and_archived", ["organizationId", "archivedAt"])
    .index("by_organization_and_archived_and_closed", ["organizationId", "archivedAt", "closedAt"])
    .index("by_organization_and_assigned_and_archived_and_closed", ["organizationId", "assignedTo", "archivedAt", "closedAt"])
    .index("by_organization_and_channel_config_and_archived_and_closed", ["organizationId", "channelConfigId", "archivedAt", "closedAt"])
    .index("by_handoff_status", ["handoffState.status"])
    .index("by_last_activity", ["lastActivityAt"])
    // Contagem de leads ATIVOS por board (seletor do Kanban) sem ler arquivados.
    // Carteira por responsável: leads do número (lista do membro restrito por índice).
    .index("by_organization_and_channel_config_and_board_and_archived", ["organizationId", "channelConfigId", "boardId", "archivedAt"])
    // Carteira por responsável: leads do número sem recorte de funil (seletores, painel).
    .index("by_organization_and_channel_config_and_archived", ["organizationId", "channelConfigId", "archivedAt"])
    .index("by_organization_and_board_and_archived", ["organizationId", "boardId", "archivedAt"])
    // "Sem contato nosso há N dias" por etapa (PR-D/E): ativos (`archivedAt` ausente) com contato da equipe
    // antes do corte, ou nunca respondidos (`lastTeamContactAt` ausente) com mensagem do cliente antes do corte.
    // SEM `staged`, como os outros índices de `leads` (precedente do projeto; a tabela tem milhares de linhas por
    // conta, não milhões, e o índice fica pronto no próprio deploy). Ninguém lê este índice antes do backfill
    // `opsLeadContact:internalBackfillLeadContact` rodar em PROD: a leitura não tem fallback.
    // Nome com `org` (não `organization`): o Convex recusa identificador acima de 64 caracteres (schemaIndexNames.test.ts).
    .index("by_org_and_stage_and_archived_and_team_contact_and_customer", [
      "organizationId",
      "stageId",
      "archivedAt",
      "lastTeamContactAt",
      "lastCustomerMessageAt",
    ]),

  // Channel configurations (per-org connections to external messaging providers)
  channelConfigs: defineTable({
    organizationId: v.id("organizations"),
    channel: v.union(v.literal("whatsapp"), v.literal("instagram"), v.literal("messenger")),
    // Which WhatsApp transport this config uses. Optional for backward compat:
    // legacy rows predate the field — read paths normalize undefined → "meta"
    // (see configProvider() in channelConfigs.ts). "meta" = Cloud API (Graph),
    // "bridge" = unofficial gateway (whatsmeow/wuzapi over REST + webhook).
    provider: v.optional(v.union(v.literal("meta"), v.literal("bridge"))),
    displayName: v.string(),
    // ── Meta Cloud API fields (present when provider === "meta") ──
    phoneNumberId: v.optional(v.string()), // Meta Cloud API phone number id (webhook routing key)
    wabaId: v.optional(v.string()), // WhatsApp Business Account id
    displayPhoneNumber: v.optional(v.string()), // human-readable, filled by health check
    verifyToken: v.optional(v.string()), // webhook GET handshake token
    // Secrets encrypted at rest (AES-256-GCM via lib/secretCrypto); never sent to clients
    appSecretEncrypted: v.optional(v.string()),
    accessTokenEncrypted: v.optional(v.string()),
    // Plaintext last-4 for masked display without decryption
    appSecretLast4: v.optional(v.string()),
    accessTokenLast4: v.optional(v.string()),
    // ── Bridge (whatsmeow/wuzapi) fields (present when provider === "bridge") ──
    bridgeBaseUrl: v.optional(v.string()), // REST base URL of the wuzapi gateway
    bridgeInstanceId: v.optional(v.string()), // instance/user id in the gateway (ingress routing key)
    bridgeTokenEncrypted: v.optional(v.string()), // per-instance token, AES-encrypted at rest
    bridgeTokenLast4: v.optional(v.string()),
    // Bridge pairing state from the last health check / QR fetch (whatsmeow session).
    // Drives the Channels card badge; absent on Meta configs. The coarse status
    // field (active/error) still mirrors "connected vs not" as the Meta path does.
    bridgeSessionState: v.optional(
      v.union(
        v.literal("connected"),
        v.literal("connecting"),
        v.literal("qr"),
        v.literal("disconnected"),
        v.literal("banned"),
        // T02 — sinais graves do webhook do bridge.
        v.literal("logged_out"),
        v.literal("temporarily_banned"),
        v.literal("outdated")
      )
    ),
    // T02: texto curto do último sinal grave + quando o banimento temporário expira.
    bridgeSessionDetail: v.optional(v.string()),
    bridgeSessionExpiresAt: v.optional(v.number()),
    // T02 (cron de saúde): 1ª vez que o canal foi visto fora do ar (limpo ao
    // reconectar) e quando o alerta de perda de sessão já foi emitido (dedupe).
    bridgeUnhealthySince: v.optional(v.number()),
    bridgeSessionAlertedAt: v.optional(v.number()),
    status: v.union(v.literal("active"), v.literal("disabled"), v.literal("error")),
    lastHealthCheckAt: v.optional(v.number()),
    healthDetail: v.optional(v.string()),
    // Auto-transcribe inbound voice notes with the local Whisper service
    // (convex/transcription.ts). Applies to both providers; absent/false = off.
    autoTranscribeAudio: v.optional(v.boolean()),
    // Bridge only: o celular do cliente continua tocando notificações? Ausente
    // ou true = sim (o CRM anuncia presença global "unavailable" no gateway);
    // false = legado (anuncia "available" e o WhatsApp silencia o celular).
    // Reafirmado pelo cron de saúde (channelHealth.applyBridgePresence).
    bridgePhoneNotifications: v.optional(v.boolean()),
    // LEGADO (v0.51 → v0.52): existiu por uma versão como segundo interruptor da
    // leitura de imagens, num AND com aiConfig.visionEnabled. Dois interruptores
    // em telas diferentes para ligar UMA coisa era confuso e não valia a
    // flexibilidade — hoje quem manda é só `aiConfig.visionEnabled`. O campo
    // fica aqui porque o Convex valida os documentos existentes no push; nada
    // lê nem escreve nele.
    autoDescribeImages: v.optional(v.boolean()),
    // Quando a sessão bridge ficou "connected" pela primeira vez — idade do
    // número para o warm-up de campanhas (ausente = usa createdAt).
    bridgeConnectedAt: v.optional(v.number()),
    // Painel /admin: 1ª vez que ESTE canal ficou conectado (qualquer tipo). Carimbo único: reconectar não
    // conta de novo. Escrito só por `lib/platformActivation.ts` e pelo backfill.
    firstConnectedAt: v.optional(v.number()),
    // Telefone pareado, SÓ DÍGITOS (E.164 sem '+'), preenchido quando a sessão
    // fica "connected". É a chave de EXCLUSIVIDADE: um número do WhatsApp só
    // pode estar ativo em UM canal do deployment inteiro. Sem isso o mesmo
    // número pareado em duas orgs faz cada mensagem do contato ser ingerida nas
    // duas — vazamento entre inquilinos, não só ruído. `displayPhoneNumber` é
    // para exibição (tem '+', e o caminho Meta também usa), então não serve de
    // chave.
    bridgePhone: v.optional(v.string()),
    // ── Histórico do aparelho (bridge, POR NÚMERO) ──
    // Rede de recuperação para o que o webhook não trouxe (janela de queda,
    // evento perdido, mensagem digitada no celular antes desta versão): o
    // gateway wuzapi guarda as mensagens numa tabela própria e devolve em
    // `GET /chat/history`. Opt-in explícito — ausente/false = DESLIGADO, e com
    // ele desligado o CRM nunca chama esses endpoints. A config é por canal
    // porque cada número tem sua instância (e seu volume) no gateway.
    bridgeHistoryEnabled: v.optional(v.boolean()),
    // Teto de mensagens por conversa, na ida (o `count` do pedido de sync) e na
    // volta (o `limit` da leitura). Ausente = BRIDGE_HISTORY_DEFAULT_LIMIT.
    bridgeHistoryLimit: v.optional(v.number()),
    // Janela em dias: nada mais velho que isso é importado, mesmo que o gateway
    // devolva. Ausente = BRIDGE_HISTORY_DEFAULT_DAYS.
    bridgeHistoryDays: v.optional(v.number()),
    // Resultado da última sincronização (para a UI não mentir sobre o estado).
    bridgeHistoryLastSyncAt: v.optional(v.number()),
    bridgeHistoryLastResult: v.optional(v.string()),
    // ── Grupos de WhatsApp (bridge, POR NÚMERO) — v0.57 ──
    // Opt-in explícito: ausente/false = o CRM não lista nem ingere grupo nenhum
    // deste número. Ligar exige o aceite de risco abaixo (D12).
    bridgeGroupsEnabled: v.optional(v.boolean()),
    bridgeGroupsAck: v.optional(
      v.object({ acceptedAt: v.number(), acceptedBy: v.id("teamMembers") })
    ),
    // NOSSO LID nesta instância (`GET /user/lid/{bridgePhone}` → data.lid).
    // É o que permite saber se somos admin do grupo e se fomos mencionados —
    // `GET /session/status` devolve `jid: ""` mesmo logado (medido).
    bridgeLid: v.optional(v.string()),
    bridgeGroupsLastSyncAt: v.optional(v.number()),
    // Padrão do NÚMERO para baixar mídia de grupo (v0.62), por tipo. Campo
    // ausente = "mentions" (só o que é com a gente). Grupo pode sobrescrever
    // em `groupChats.mediaPolicy`.
    bridgeGroupMedia: v.optional(
      v.object({
        image: v.optional(groupMediaModeValidator),
        audio: v.optional(groupMediaModeValidator),
        video: v.optional(groupMediaModeValidator),
        document: v.optional(groupMediaModeValidator),
      })
    ),
    // ── Meta Messaging (channel "instagram" | "messenger"); token NUNCA aqui, só em metaConnections ──
    metaConnectionId: v.optional(v.id("metaConnections")),
    messengerPageId: v.optional(v.string()), // só channel "messenger"; = entry.id de object "page"
    instagramAccountId: v.optional(v.string()), // só channel "instagram"; = entry.id de object "instagram"
    metaAccountLabel: v.optional(v.string()), // nome da Página / nome do perfil IG
    metaAccountHandle: v.optional(v.string()), // @username (IG)
    metaAccountAvatarFileId: v.optional(v.id("files")), // foto do NEGÓCIO (F4)
    disabledByModuleAt: v.optional(v.number()), // desativado por desligar o módulo metaMessaging
    // Carteira por responsável (módulo `memberScope`): membros responsáveis por este número.
    // Ausente/vazio = sem responsável (com o módulo ligado, só quem vê tudo enxerga as conversas).
    // Escrita só por `channelConfigs.setChannelOwners` (teto `MAX_CHANNEL_OWNERS`).
    ownerMemberIds: v.optional(v.array(v.id("teamMembers"))),
    // Contatos fora do CRM: quantas linhas de `ignoredChats` este número tem. Ausente/0 = o portão de
    // entrada NÃO lê o banco (conta sem o recurso não paga I/O). Mantido só pela porta de marcar/voltar.
    ignoredCount: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_phone_number_id", ["phoneNumberId"])
    .index("by_verify_token", ["verifyToken"])
    .index("by_bridge_instance", ["bridgeInstanceId"])
    // Deployment-wide de propósito (sem organizationId): a pergunta que ele
    // responde é "este número já está em ALGUMA conta?".
    .index("by_bridge_phone", ["bridgePhone"])
    // Meta Messaging: roteamento do webhook (deployment-wide, entry.id é único na Meta).
    .index("by_messenger_page_id", ["messengerPageId"])
    .index("by_instagram_account_id", ["instagramAccountId"])
    .index("by_meta_connection", ["metaConnectionId"]),

  // Contatos fora do CRM: o par (número conectado, telefone) — ou (número da Meta, identidade) — que NÃO entra no CRM. A mensagem é
  // descartada na entrada e nada dela é gravado. `phone` = só dígitos (digitsOnly), como `contacts.phone`;
  // a leitura tenta também a outra grafia do 9º dígito (lib/ignoredChats.ts → ignoredPhoneCandidates).
  ignoredChats: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    phone: v.string(),
    // Instagram/Messenger (PR3): a chave é a IDENTIDADE (PSID/IGSID = `contactChannelIdentities.externalId`)
    // daquele número da Meta, e `phone` fica "" (continua obrigatório: o mesmo schema vale nos dois
    // deployments). Linha de WhatsApp: ausente. Só o mínimo para reconhecer e descartar: nenhum nome,
    // @usuário nem foto é guardado.
    identity: v.optional(v.string()),
    setBy: v.id("teamMembers"),
    setAt: v.number(),
  })
    .index("by_channel_config_and_phone", ["channelConfigId", "phone"])
    .index("by_channel_config_and_identity", ["channelConfigId", "identity"])
    .index("by_organization_and_channel_config", ["organizationId", "channelConfigId"]),

  // Meta Messaging: credencial (1 por Página na forma #1). Token só aqui, cifrado.
  metaConnections: defineTable({
    organizationId: v.id("organizations"),
    authMethod: v.union(v.literal("facebook_login"), v.literal("instagram_login")),
    tokenKind: v.union(v.literal("page"), v.literal("ig_user")),
    tokenEncrypted: v.string(),
    tokenLast4: v.string(),
    tokenExpiresAt: v.optional(v.number()), // ausente = não expira (page)
    dataAccessExpiresAt: v.optional(v.number()),
    pageId: v.optional(v.string()),
    pageName: v.optional(v.string()),
    igAccountId: v.optional(v.string()),
    igUsername: v.optional(v.string()),
    scopes: v.array(v.string()),
    authState: v.union(v.literal("ok"), v.literal("reauth_required"), v.literal("revoked")),
    authDetail: v.optional(v.string()),
    authAlertedAt: v.optional(v.number()),
    // Quem marcou `reauth_required`: só o que o cron de saúde marcou se recupera sozinho.
    authSource: v.optional(
      v.union(
        v.literal("health"),
        v.literal("send"),
        v.literal("test"),
        v.literal("subscribe"),
        v.literal("deauthorize")
      )
    ),
    // `user_id` da Meta (debug_token) de quem autorizou: casa os callbacks de desautorização/exclusão.
    metaUserId: v.optional(v.string()),
    subscribedAt: v.optional(v.number()),
    subscribedFields: v.optional(v.array(v.string())),
    lastHealthAt: v.optional(v.number()),
    connectedByMemberId: v.id("teamMembers"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    // Deployment-wide de propósito: exclusividade de Página/IG entre organizações.
    .index("by_page_id", ["pageId"])
    .index("by_ig_account_id", ["igAccountId"])
    .index("by_meta_user_id", ["metaUserId"]),

  // Meta Messaging: pedidos de exclusão de dados (callback da Meta). Só hash do user_id.
  metaDeletionRequests: defineTable({
    metaUserIdHash: v.string(),
    confirmationCode: v.string(),
    status: v.union(v.literal("received"), v.literal("done")),
    connectionsRevoked: v.number(),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index("by_confirmation_code", ["confirmationCode"]),

  // Meta Messaging: identidade do cliente por canal (PSID/IGSID), nunca em contacts.phone.
  contactChannelIdentities: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("contacts"),
    channelConfigId: v.id("channelConfigs"),
    kind: v.union(v.literal("instagram"), v.literal("messenger")),
    externalId: v.string(),
    username: v.optional(v.string()),
    displayName: v.optional(v.string()),
    profileFetchedAt: v.optional(v.number()),
    optedOutAt: v.optional(v.number()),
    optOutSource: v.optional(v.union(v.literal("keyword"), v.literal("manual"))),
    createdAt: v.number(),
  })
    .index("by_channel_config_and_external_id", ["channelConfigId", "externalId"])
    .index("by_contact", ["contactId"])
    .index("by_organization", ["organizationId"]),

  // Meta Messaging: mids enviados por nós (eco do IG sem app_id; usado na F1).
  metaSentMids: defineTable({
    organizationId: v.id("organizations"),
    mid: v.string(),
    messageId: v.id("messages"),
    createdAt: v.number(),
  })
    .index("by_organization_and_mid", ["organizationId", "mid"])
    .index("by_created", ["createdAt"]),

  // OAuth: state single-use (TTL 10 min), hash do nonce no banco.
  oauthStates: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    provider: v.literal("meta"),
    nonceHash: v.string(),
    connectionId: v.optional(v.id("metaConnections")), // reconectar
    returnPath: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    // F6: o callback só guarda o `code` (cifrado, `encryptSecret`) e troca o `nonceHash` por um
    // nonce novo que só o navegador do callback recebe; a action autenticada finaliza e apaga.
    codeEncrypted: v.optional(v.string()),
    codeReceivedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_nonce_hash", ["nonceHash"])
    .index("by_expires", ["expiresAt"]),

  // Seleção de Páginas quando o login devolve mais de uma (TTL 15 min, apagada ao finalizar).
  metaOAuthPending: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    stateId: v.id("oauthStates"),
    // `GET /me?fields=id` do token de usuário (callbacks de desautorização); nunca logar.
    metaUserId: v.optional(v.string()),
    pages: v.array(
      v.object({
        pageId: v.string(),
        pageName: v.string(),
        tokenEncrypted: v.string(),
        igAccountId: v.optional(v.string()),
        igUsername: v.optional(v.string()),
        tasksOk: v.boolean(),
      })
    ),
    scopes: v.array(v.string()),
    expiresAt: v.number(),
    createdAt: v.number(),
  }).index("by_expires", ["expiresAt"]),

  // Conversations
  conversations: defineTable({
    organizationId: v.id("organizations"),
    // OPCIONAL desde a v0.57 (grupos de WhatsApp): uma conversa `kind:"group"`
    // é uma SALA, não um lead — forçar um lead sintético poluiria funil,
    // dashboard e métricas. Toda conversa `kind:"direct"` (= ausente) continua
    // tendo lead, e o ingest 1:1 nunca cria conversa sem ele.
    leadId: v.optional(v.id("leads")),
    // Ausente = "direct" (todo o histórico anterior a grupos).
    kind: v.optional(v.union(v.literal("direct"), v.literal("group"))),
    // JID do chat no provedor quando não há contato/lead para resolvê-lo:
    // "1203…@g.us" numa conversa de grupo. É o destino do dispatch.
    externalChatId: v.optional(v.string()),
    groupChatId: v.optional(v.id("groupChats")),
    channel: v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    ),
    channelConfigId: v.optional(v.id("channelConfigs")), // which connected number this conversation belongs to
    status: v.union(v.literal("active"), v.literal("closed")),
    lastMessageAt: v.optional(v.number()),
    lastInboundAt: v.optional(v.number()), // set by ingress — drives the 24h customer-service window
    // Última mensagem do cliente vinda de um canal REAL (bridge, Meta, webhook do provedor), nunca da REST
    // `/conversations/receive`. Só existe depois que a REST gravou uma entrada nesta conversa (congela ali o valor
    // anterior de `lastInboundAt`); ausente = `lastInboundAt` inteiro é verificado. Lido por `verifiedInboundAt`
    // (`lib/restSendGuard.ts`): opt-out, janela de 24 h e teto do agente não destravam com entrada pela REST.
    lastVerifiedInboundAt: v.optional(v.number()),
    // Instagram/Messenger: 1ª inbound veio de anúncio (referral.source "ADS") →
    // janela de 7 dias a partir daqui (Meta Messaging F1). Ausente = 24 h.
    windowOpenedByAdAt: v.optional(v.number()),
    // Presença, lock do turno de IA e cursor de pacing por conversa vivem em
    // `conversationRuntime` (fase 4b) — fora deste doc de propósito.
    archivedAt: v.optional(v.number()), // conversa arquivada (fora da lista padrão)
    labelIds: v.optional(v.array(v.id("conversationLabels"))),
    // Não lidas pela EQUIPE (compartilhado, não por membro): ingress incrementa,
    // markConversationRead zera. Ausente = 0 (conversas antigas nascem "lidas").
    unreadCount: v.optional(v.number()),
    // Espelho de `unreadCount > 0` (`true` ou AUSENTE, nunca false), mantido só
    // por `lib/unreadFields.unreadFields`. Alimenta o índice por TEMPO do chip
    // "Não lidas"; sem backfill das lidas (ausente = lida).
    hasUnread: v.optional(v.literal(true)),
    lastReadAt: v.optional(v.number()),
    // "Assumir conversa"/"Pausar IA" explícito: IA não responde até este timestamp
    // (Number.MAX_SAFE_INTEGER = pausa indefinida até reativar).
    aiPausedUntil: v.optional(v.number()),
    // Quem pausou, quando foi um AGENTE pela REST/MCP (`setAiPausedCore`); qualquer outra pausa limpa. O agente só
    // retoma a pausa que um agente fez (`lib/restAgentOwnership.ts`); ausente = pausa de pessoa ou de outro caminho.
    aiPausedByAgentId: v.optional(v.id("teamMembers")),
    // Por que há pausa, quando ela veio de uma RESPOSTA humana (`lib/humanHold.ts`).
    // Qualquer outra escrita de `aiPausedUntil` limpa (`aiPauseFields`); ausente =
    // pausa de outro caminho. Vencida a pausa, o campo pode ficar: só vale com
    // `aiPausedUntil > now` (`isHumanReplyHeld`).
    aiPauseInfo: v.optional(
      v.object({
        source: v.literal("human_reply"),
        via: v.union(v.literal("device"), v.literal("app")),
        at: v.number(),
        byMemberId: v.optional(v.id("teamMembers")),
        // Prazo da resposta humana quando ele é SEPARADO de `aiPausedUntil`: a pessoa
        // respondeu com a pausa de um AGENTE viva (indefinida). Ausente = vale
        // `aiPausedUntil`. Vencido, sobra só a pausa do agente, como era antes.
        heldUntil: v.optional(v.number()),
      })
    ),
    // "Volta para a IA às HH:MM se ninguém responder" (`lib/assumeIdle.ts`): só para a tela.
    // Toda escrita de pausa limpa (`aiPauseFields`); a lista só o devolve com a opção ligada.
    aiAutoReturnAt: v.optional(v.number()),
    // Instante em que um humano devolveu a conversa à IA ("Devolver para IA",
    // rejeitar repasse, turno instruído); itens skipped/failed da fila
    // anteriores a ele não descrevem mais o estado (o chip "IA em espera" some).
    aiResumedAt: v.optional(v.number()),
    // P4.1: quando o aviso de voz sintética (`aiConfig.voiceReplyNotice`) já foi
    // falado nesta conversa. Ausente = ainda não (o próximo áudio da IA o leva).
    aiVoiceNoticeAt: v.optional(v.number()),
    // Informações passadas pela equipe humana à IA ("Devolver para IA" /
    // rejeitar repasse com instrução): persistem na conversa e entram como
    // fonte oficial em TODOS os turnos seguintes do atendente (cap 20, FIFO).
    aiTeamNotes: v.optional(
      v.array(
        v.object({
          text: v.string(),
          byMemberId: v.optional(v.id("teamMembers")),
          at: v.number(),
        })
      )
    ),
    // Guardrail anti-bot (v0.65): a conversa foi marcada como "o outro lado
    // parece um robô" — por heurística determinística (`heuristic`) ou pela
    // própria IA (`model`, tool flagAutomatedSender). Enquanto não houver
    // `clearedAt`, o atendente NÃO responde (condição de elegibilidade
    // `suspeita_de_bot`). "Devolver para IA"/rejeitar o repasse limpa.
    botSuspicion: v.optional(
      v.object({
        at: v.number(),
        source: v.union(v.literal("heuristic"), v.literal("model")),
        reason: v.string(),
        score: v.optional(v.number()),
        signals: v.optional(v.array(v.string())),
        clearedAt: v.optional(v.number()),
        clearedBy: v.optional(v.id("teamMembers")),
      })
    ),
    // ── MVP Central (opcionais; só gravados com o módulo ligado) ──
    unitId: v.optional(v.id("units")),
    departmentId: v.optional(v.id("departments")),
    // Responsável pela CONVERSA (setor/fila). Independe de `leads.assignedTo`.
    assignedTo: v.optional(v.id("teamMembers")),
    contactKind: v.optional(contactKindValidator), // ausente = "lead"
    // Espelho de `contacts.relation` do contato do lead (selo/filtro da lista e
    // portões que só têm a conversa). Gravado na criação da conversa, pela porta
    // única `setContactRelationCore` e quando o lead troca de contato.
    contactRelation: v.optional(contactRelationValidator),
    // Tempo de primeira resposta: carimbados uma vez, pelo ingest (inbound) e
    // pelos pontos comuns de saída (outbound). Aditivos para toda org.
    firstInboundAt: v.optional(v.number()),
    firstResponseAt: v.optional(v.number()),
    firstResponderType: v.optional(v.union(v.literal("ai"), v.literal("human"))),
    // Painel v2 (só `lib/metricsHooks.ts`, com `METRICS_ROLLUP` ligada): cliente esperando desde / quem já falou no dia UTC.
    awaitingReplySince: v.optional(v.number()), dayStamp: v.optional(v.object({ day: v.string(), flags: v.string() })),
    // Desnormalização para a LISTA do inbox (perf Convex I/O, fase 4c): a
    // lista deixa de ler a última mensagem, o doc do grupo (com `participants`)
    // e o channelConfig por conversa. Gravados por `lib/conversationListFields.ts`
    // na MESMA transação do insert da mensagem; ausentes = conversa ainda não
    // backfilled, a leitura cai no caminho antigo só para ela.
    // `lastMessagePreviewAt` = createdAt da mensagem que gerou a prévia (regra
    // "não anda para trás": mensagem mais antiga não sobrescreve).
    lastMessageId: v.optional(v.id("messages")),
    lastMessagePreview: v.optional(v.string()),
    lastMessageContentType: v.optional(
      v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))
    ),
    lastMessageDirection: v.optional(
      v.union(v.literal("inbound"), v.literal("outbound"), v.literal("internal"))
    ),
    lastMessageBridgeType: v.optional(v.string()),
    lastMessageRevoked: v.optional(v.boolean()),
    lastMessagePreviewAt: v.optional(v.number()),
    // Grupo: nome da sala e membros ativos (espelho de `groupChats`).
    groupSubject: v.optional(v.string()),
    groupParticipantsCount: v.optional(v.number()),
    // Foto da sala (URL do storage; derivado de `groupAvatars`, só escrito quando a foto muda de verdade).
    groupAvatarUrl: v.optional(v.string()),
    // Provider do `channelConfigId` (janela de 24 h só existe no meta).
    channelProvider: v.optional(
      v.union(v.literal("meta"), v.literal("bridge"), v.literal("instagram"), v.literal("messenger"))
    ),
    // Tradução automática (F1): idioma efetivo + override manual da conversa.
    translation: v.optional(conversationTranslationValidator),
    messageCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_department", ["organizationId", "departmentId"])
    .index("by_organization_and_unit", ["organizationId", "unitId"])
    // Painel da Central: conversas criadas no período.
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    .index("by_lead", ["leadId"])
    .index("by_lead_and_channel", ["leadId", "channel"])
    .index("by_organization_and_status", ["organizationId", "status"])
    // Lista do inbox ordenada por última mensagem (desc) sem collect() da org.
    .index("by_organization_and_last_message", ["organizationId", "lastMessageAt"])
    // Lista do inbox: ativas = archivedAt ausente (eq undefined), arquivadas =
    // gt undefined — o filtro sai do índice, não do take (perf Convex I/O, fase 2).
    .index("by_organization_and_archived_and_last_message", ["organizationId", "archivedAt", "lastMessageAt"])
    // Badge da sidebar: range unreadCount > 0 direto no índice.
    .index("by_organization_and_unread", ["organizationId", "unreadCount"])
    // Conversa de grupo pelo JID, dentro de um canal (idempotência do ingest).
    .index("by_channel_config_and_external_chat", ["channelConfigId", "externalChatId"])
    // Badge da sidebar só das ATIVAS (archivedAt ausente) com unreadCount > 0:
    // arquivadas não ocupam o teto de `getInboxUnreadCount` (perf Convex I/O, fase 2).
    .index("by_organization_and_archived_and_unread", ["organizationId", "archivedAt", "unreadCount"])
    // Chip "Não lidas" por TEMPO da última mensagem (flag `hasUnread`, ver lib/unreadFields.ts).
    .index("by_organization_and_archived_and_has_unread_and_last_message", ["organizationId", "archivedAt", "hasUnread", "lastMessageAt"])
    // Filas da Central (setor/unidade) por última mensagem, com o filtro de
    // arquivadas no índice — sem take(200) + filtro depois (perf Convex I/O, onda 2).
    .index("by_organization_and_department_and_archived_and_last_message", ["organizationId", "departmentId", "archivedAt", "lastMessageAt"])
    .index("by_organization_and_unit_and_archived_and_last_message", ["organizationId", "unitId", "archivedAt", "lastMessageAt"])
    // Meta Messaging (D11): filtro por conta no inbox. O arg de getConversations entra na F1.
    .index("by_organization_and_channel_config_and_archived_and_last_message", ["organizationId", "channelConfigId", "archivedAt", "lastMessageAt"])
    // REST (F5): `GET /conversations?channelConfigId=` e `?channel=` paginam por `_creationTime`
    // sem pós-filtro (o cursor da rota é por criação; os índices acima ordenam por última mensagem).
    .index("by_organization_and_channel_config", ["organizationId", "channelConfigId"])
    .index("by_organization_and_channel", ["organizationId", "channel"])
    // D1: badge do inbox de quem só vê as próprias (responsável da conversa).
    .index("by_organization_and_assigned_and_archived_and_unread", ["organizationId", "assignedTo", "archivedAt", "unreadCount"])
    // Carteira por responsável: lista do membro restrito pelas conversas atribuídas a ele, por última mensagem.
    .index("by_organization_and_assigned_and_archived_and_last_message", ["organizationId", "assignedTo", "archivedAt", "lastMessageAt"])
    .index("by_organization_and_awaiting_reply_since", ["organizationId", "awaitingReplySince"])
    // PR2 "Ver e filtrar": chips por tipo de contato (espelho `contactRelation`)
    // no inbox. Um range por (valor, kind ∈ {ausente, "direct"}) — grupo não tem
    // tipo e fica fora do range sem precisar de pós-filtro —, mesclados por
    // última mensagem em `getConversations` (lib/contactRelationFilter.ts).
    .index("by_org_and_contact_relation_and_kind_and_archived_and_last_msg", ["organizationId", "contactRelation", "kind", "archivedAt", "lastMessageAt"])
    // Sincronização incremental (`GET /conversations?updatedSince=`, frente M).
    .index("by_organization_and_updated", ["organizationId", "updatedAt"]),

  // Estado EFÊMERO e quente da conversa, fora do doc `conversations` (perf
  // Convex I/O, fase 4b): cada patch na conversa reexecuta toda query reativa
  // que a leu (lista do inbox, thread aberto, chip da IA…), e estes três campos
  // mudam muito sem que nenhuma dessas telas precise deles. 1 linha por
  // conversa, criada sob demanda. Acesso SEMPRE via `lib/conversationRuntime.ts`.
  conversationRuntime: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    // Presença do contato (ChatPresence do bridge) — "digitando..." no header.
    // `at` permite expirar no cliente (evento "paused" pode nunca chegar).
    contactPresence: v.optional(
      v.object({
        state: v.union(v.literal("composing"), v.literal("paused")),
        at: v.number(),
      })
    ),
    // Lock/lease OCC do turno de IA — evita resposta dupla de dois inbounds
    // concorrentes. O claim lê a linha (ou a ausência dela, pelo índice) e
    // escreve na MESMA transação → dois claims concorrentes colidem e só um commita.
    aiTurnLock: v.optional(v.object({ runId: v.string(), leaseUntil: v.number() })),
    // Cursor de pacing do dispatch por destinatário (~1 msg/6,5 s).
    // NÃO confundir com `channelPacing.nextDispatchAt` (cursor por número).
    nextDispatchAt: v.optional(v.number()),
    // Meta Messaging F2: último `typing_on` enviado ao Instagram/Messenger
    // (throttle de 5 s por conversa; ausente = nada em andamento).
    metaTypingAt: v.optional(v.number()),
    // "Só classificar": instante do SNAPSHOT (início da run) da última classificação concluída.
    // Sem inbound do cliente depois dele o claim pula (`sem_novidade`).
    lastClassifiedAt: v.optional(v.number()),
    // "Só classificar": última fala da EQUIPE que armou o turno (instante do enqueue + id da mensagem).
    // Gravada SÓ quando o atendente da conversa está em classify (outros perfis nunca escrevem aqui).
    // Fonte de "novidade" do claim e marca que o pós-turno relê (fala que chegou durante a run).
    lastTeamMessageAt: v.optional(v.number()),
    lastTeamMessageId: v.optional(v.id("messages")),
    // Instante do despertar armado para o cliente que escreveu durante a espera por resposta humana
    // (`lib/humanHold.armHumanHoldWake`). O job só age se o valor ainda for o dele. Ausente = nenhum.
    humanHoldWakeAt: v.optional(v.number()),
    // Volta à IA de conversa assumida (`lib/assumeIdle.ts`): `wakeAt` = despertar armado (o job só age se o valor
    // ainda for o dele); `takeoverAt`/`takeoverBy` = último "Assumir"/"Pausar" de pessoa, onde a contagem recomeça.
    assumeIdle: v.optional(
      v.object({
        wakeAt: v.optional(v.number()),
        takeoverAt: v.optional(v.number()),
        takeoverBy: v.optional(v.id("teamMembers")),
      })
    ),
    updatedAt: v.number(),
  })
    .index("by_conversation", ["conversationId"])
    .index("by_organization", ["organizationId"])
    // "digitando…" na lista do inbox: `getTypingConversations` lê só as linhas da org
    // com presença recente (range em `contactPresence.at`), nunca a org inteira.
    // Sem `staged`: a tabela tinha 197 linhas em PROD em 13/11/2026 (backfill imediato)
    // e a query que usa o índice entra no mesmo deploy.
    .index("by_organization_and_presence_at", ["organizationId", "contactPresence.at"]),

  // Messages
  messages: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    // OPCIONAL desde a v0.57: mensagem de conversa de grupo não tem lead.
    leadId: v.optional(v.id("leads")),
    direction: v.union(v.literal("inbound"), v.literal("outbound"), v.literal("internal")),
    senderId: v.optional(v.id("teamMembers")), // null for inbound from contact
    senderType: v.union(v.literal("contact"), v.literal("human"), v.literal("ai")),
    // ── Grupo: quem, dentro da sala, mandou esta mensagem ──
    // `senderLid` é o JID de privacidade ("…@lid"), a chave estável do membro;
    // `senderPhone` é o MSISDN quando o evento o expõe (`Info.SenderAlt`).
    // `senderName` vem do PushName — única fonte de nome no WhatsApp de grupo.
    senderLid: v.optional(v.string()),
    senderPhone: v.optional(v.string()),
    senderName: v.optional(v.string()),
    // Preenchido só quando o telefone do membro JÁ é um contato da org (D3:
    // membro de grupo NÃO vira contato automaticamente).
    senderContactId: v.optional(v.id("contacts")),
    // JIDs mencionados (ContextInfo.MentionedJID) — LID ou telefone.
    mentions: v.optional(v.array(v.string())),
    // Em grupo o quote precisa do JID do AUTOR da mensagem citada.
    quotedParticipantJid: v.optional(v.string()),
    // Quem leu esta mensagem no grupo (Receipt.MessageSender), cap 50.
    readBy: v.optional(v.array(v.object({ jid: v.string(), at: v.number() }))),
    content: v.string(),
    contentType: v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio")),
    attachments: v.optional(v.array(v.id("files"))),
    deliveryStatus: v.optional(v.union(
      v.literal("sent"),
      v.literal("delivered"),
      v.literal("read"),
      v.literal("failed")
    )),
    isInternal: v.boolean(),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
    externalId: v.optional(v.string()), // provider message id (e.g. WhatsApp wamid) for dedupe + status updates
    metadata: v.optional(v.record(v.string(), v.any())),
    // Cópia rasa de metadata.transcription.text — search index só indexa campo
    // de topo, então a transcrição pesquisável vive aqui (setada ao transcrever).
    transcriptText: v.optional(v.string()),
    // Idem para o passe de visão: cópia rasa de metadata.vision.text, para o
    // search index encontrar o que estava escrito na imagem (convex/vision.ts).
    imageDescription: v.optional(v.string()),
    // Tradução automática (F1): SEMPRE a versão na língua da equipe (inbound:
    // tradução; outbound: o que o humano digitou; display: a resposta da IA na
    // língua da equipe). `content` continua sendo o texto que trafegou no canal.
    // Estado/metadados em `metadata.translation` (nunca o texto).
    translatedText: v.optional(v.string()),
    // Busca sem acento (07/11/2026): dobra (minúsculas, sem acento) de content +
    // transcriptText + imageDescription, até 8k caracteres. Escrito SÓ por
    // `lib/messageSearch.ts` (`withMessageSearch`/`withMessageSearchPatch`);
    // mensagem antiga sem o campo continua achável pelos índices de cima com o
    // termo digitado (backfill: `opsSearchFold.internalBackfillMessageSearchText`).
    searchNorm: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_conversation", ["conversationId"])
    .index("by_lead", ["leadId"])
    .index("by_organization", ["organizationId"])
    .index("by_conversation_and_created", ["conversationId", "createdAt"])
    .index("by_organization_and_external_id", ["organizationId", "externalId"])
    .searchIndex("search_content", {
      searchField: "content",
      filterFields: ["organizationId", "conversationId"],
    })
    .searchIndex("search_transcript", {
      searchField: "transcriptText",
      filterFields: ["organizationId", "conversationId"],
    })
    .searchIndex("search_image", {
      searchField: "imageDescription",
      filterFields: ["organizationId", "conversationId"],
    })
    // Busca sem acento: nasceu `staged` no deploy A; ativo desde o deploy B.
    .searchIndex("search_norm", {
      searchField: "searchNorm",
      filterFields: ["organizationId", "conversationId"],
    }),

  // ── MVP Central ──
  // Unidades (hotéis/filiais) — módulo `units`.
  units: defineTable(unitFields).index("by_organization", ["organizationId"]),

  // Setores (filas de atendimento) — módulo `departments`.
  departments: defineTable(departmentFields).index("by_organization", ["organizationId"]),

  // Histórico de transferências de conversa entre setores/membros.
  conversationTransfers: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    fromDepartmentId: v.optional(v.id("departments")),
    toDepartmentId: v.optional(v.id("departments")),
    fromMemberId: v.optional(v.id("teamMembers")),
    toMemberId: v.optional(v.id("teamMembers")),
    byMemberId: v.optional(v.id("teamMembers")),
    byType: v.union(v.literal("human"), v.literal("ai"), v.literal("system")),
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_conversation", ["conversationId"])
    .index("by_organization_and_created", ["organizationId", "createdAt"]),

  // Investimento em mídia por dia/campanha — módulo `attribution`.
  adSpend: defineTable(adSpendFields).index("by_organization_and_date", ["organizationId", "date"]),

  // Etiquetas de conversa (org-scoped), atribuídas via conversations.labelIds.
  conversationLabels: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    color: v.string(), // hex da paleta fixa do frontend
    createdAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  /**
   * Grupos de WhatsApp conhecidos por um canal bridge (v0.57).
   *
   * Um grupo é uma SALA, não um lead: os metadados vivem aqui e a troca de
   * mensagens reusa `conversations`/`messages` com `kind:"group"`. Acompanhar é
   * OPT-IN por grupo (`monitored`, default false) — o número do cliente está em
   * grupo de família/escola, e ingerir tudo seria vazamento (D4).
   *
   * Escopo: org + canal. O MESMO grupo pareado em dois números da mesma org
   * gera duas linhas (uma por canal) — aceito e documentado na v1.
   */
  groupChats: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    // Conversa `kind:"group"` — criada só quando o grupo passa a ser monitorado.
    conversationId: v.optional(v.id("conversations")),
    jid: v.string(), // "1203…@g.us"
    subject: v.string(),
    topic: v.optional(v.string()),
    ownerJid: v.optional(v.string()),
    pictureUrl: v.optional(v.string()),
    // Próxima conferência da foto da sala (carimbo que o ingest lê SEM abrir `groupAvatars`).
    avatarNextCheckAt: v.optional(v.number()),
    createdAtWa: v.optional(v.number()),
    isAnnounce: v.optional(v.boolean()),
    isLocked: v.optional(v.boolean()),
    isEphemeral: v.optional(v.boolean()),
    disappearingTimer: v.optional(v.number()),
    isCommunityParent: v.optional(v.boolean()),
    linkedParentJid: v.optional(v.string()),
    weAreAdmin: v.optional(v.boolean()),
    weAreSuperAdmin: v.optional(v.boolean()),
    // "lid" = Participants[].JID vem como @lid e o telefone em PhoneNumber.
    addressingMode: v.optional(v.union(v.literal("lid"), v.literal("pn"))),
    // SEMPRE Participants.length: o /group/list devolve ParticipantCount 0.
    participantsCount: v.optional(v.number()),
    // Chave do participante = `lid ?? phone`. Nome só existe via PushName das
    // mensagens (cache oportunista) — o gateway devolve DisplayName vazio.
    participants: v.optional(
      v.array(
        v.object({
          lid: v.optional(v.string()),
          phone: v.optional(v.string()),
          name: v.optional(v.string()),
          isAdmin: v.boolean(),
          isSuperAdmin: v.boolean(),
          contactId: v.optional(v.id("contacts")),
          joinedAt: v.optional(v.number()),
          leftAt: v.optional(v.number()),
        })
      )
    ),
    monitored: v.boolean(),
    monitoredSince: v.optional(v.number()),
    monitoredBy: v.optional(v.id("teamMembers")),
    // Política da IA no grupo (D6). A F1 gravou; a F4 lê e acrescentou os
    // campos de gatilho por palavra-chave, alerta, radar e digest.
    ai: v.optional(
      v.object({
        mode: v.union(v.literal("off"), v.literal("mention")),
        replyMode: v.union(
          v.literal("inherit"),
          v.literal("suggest"),
          v.literal("autopilot")
        ),
        maxPerHour: v.optional(v.number()),
        maxPerDay: v.optional(v.number()),
        extraInstructions: v.optional(v.string()),
        // F4 — gatilho EXTRA do agente (além de menção/citação): a mensagem que
        // contiver uma destas palavras chama a IA. Vazio/ausente = só menção.
        keywords: v.optional(v.array(v.string())),
        // F4 — alerta SEM LLM: palavra que gera notificação `group_mention`
        // para o time (ex.: "reclamação", "cancelar"). Não aciona a IA.
        alertKeywords: v.optional(v.array(v.string())),
        // F4 — radar de oportunidade (§9.3). Default OFF: classifica mensagem
        // de membro em lote de 15 min e sugere criar lead.
        opportunityRadar: v.optional(v.boolean()),
        // F4 — digest diário "HH:MM" no fuso da org. Ausente = sem digest.
        dailyDigestAt: v.optional(v.string()),
        // Quando o ÚLTIMO digest saiu. Campo próprio de propósito: a
        // idempotência do cron horário olhava `summary.at`, o mesmo campo que
        // o "Resumo por IA" manual grava — pedir um resumo à tarde cancelava o
        // digest daquele dia (achado menor do review de correção).
        lastDigestAt: v.optional(v.number()),
      })
    ),
    summary: v.optional(
      v.object({
        text: v.string(),
        at: v.number(),
        model: v.optional(v.string()),
        // Janela resumida (24 = 1 dia, 168 = 7 dias) — a UI mostra "das últimas
        // 24 h" sem precisar guardar a escolha em outro lugar.
        hours: v.optional(v.number()),
      })
    ),
    // F4 — estado do radar de oportunidade. `scheduledFor` é o coalescing: com
    // um lote já agendado, mensagem nova não agenda outro (uma chamada por
    // janela de 15 min por grupo, não uma por mensagem).
    radar: v.optional(
      v.object({
        scheduledFor: v.optional(v.number()),
        lastRunAt: v.optional(v.number()),
      })
    ),
    // Override POR GRUPO da política de mídia do número (v0.62). Campo ausente
    // = "inherit". Gravamos só o que difere de "inherit".
    mediaPolicy: v.optional(
      v.object({
        image: v.optional(groupMediaOverrideModeValidator),
        audio: v.optional(groupMediaOverrideModeValidator),
        video: v.optional(groupMediaOverrideModeValidator),
        document: v.optional(groupMediaOverrideModeValidator),
      })
    ),
    leftAt: v.optional(v.number()),
    removedAt: v.optional(v.number()), // sumiu do /group/list
    lastSyncAt: v.optional(v.number()),
    lastMessageAt: v.optional(v.number()),
    // Eventos do grupo (join/leave/promote/rename) — `activities` exige leadId,
    // então a linha do tempo da sala mora aqui (cap 100, FIFO).
    timeline: v.optional(
      v.array(
        v.object({
          at: v.number(),
          type: v.string(),
          actorJid: v.optional(v.string()),
          data: v.optional(v.string()),
        })
      )
    ),
    // Fase 4d (perf Convex I/O): quando definido, `participants`/`timeline`
    // moram SÓ em `groupParticipants`/`groupTimeline` e os arrays acima viram
    // legado (ausentes). Ausente = arrays legados ainda são a fonte de leitura
    // (e os escritores gravam nos dois lugares).
    participantsMigratedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_channel_config", ["channelConfigId"])
    .index("by_channel_config_and_jid", ["channelConfigId", "jid"])
    .index("by_organization_and_monitored", ["organizationId", "monitored"])
    .index("by_conversation", ["conversationId"])
    // Cron horário do digest: só salas acompanhadas COM horário de digest
    // (perf Convex I/O, fase 1 — antes lia toda a tabela sem índice).
    .index("by_monitored_and_digest_at", ["monitored", "ai.dailyDigestAt"]),

  /**
   * Participantes de uma sala de grupo (perf Convex I/O, fase 4d). Antes
   * moravam em `groupChats.participants` (até 1.024 itens, 60–90 KB), lido
   * inteiro a cada mensagem de grupo. Uma linha por membro; chave estável
   * `key = lid ?? phone`. Mesma regra de LGPD do array: só sala ACOMPANHADA
   * guarda participantes (`participantsForStorage`).
   */
  groupParticipants: defineTable({
    organizationId: v.id("organizations"),
    groupChatId: v.id("groupChats"),
    key: v.string(),
    lid: v.optional(v.string()),
    phone: v.optional(v.string()),
    name: v.optional(v.string()),
    isAdmin: v.boolean(),
    isSuperAdmin: v.boolean(),
    contactId: v.optional(v.id("contacts")),
    joinedAt: v.optional(v.number()),
    leftAt: v.optional(v.number()),
    updatedAt: v.number(),
    // `name` normalizado (NFD sem acento, minúsculas — `lib/groupMemberSearch.ts`)
    // para a busca do painel/"@": o search index do Convex não ignora acento.
    // Gravado pelo store em todo upsert; linhas antigas ganham pelo backfill
    // `groupChats:internalBackfillParticipantSearchName` (até lá, a linha sem o
    // campo não aparece na busca por NOME — telefone e listagem não dependem dele).
    searchName: v.optional(v.string()),
  })
    .index("by_group", ["groupChatId"])
    .index("by_group_and_key", ["groupChatId", "key"])
    .index("by_group_and_phone", ["groupChatId", "phone"])
    // Aba "Grupos" do contato (`listGroupsForContact`): casa por `contactId`,
    // a mesma regra do array legado.
    .index("by_organization_and_contact", ["organizationId", "contactId"])
    .index("by_organization", ["organizationId"])
    // Painel de membros paginado (`listGroupMembers`, perf I/O onda 2): só os
    // ATIVOS (`leftAt` ausente), sem ler quem saiu.
    .index("by_group_and_left", ["groupChatId", "leftAt"])
    // Busca por nome no painel e no autocomplete de "@" (telefone usa o
    // `by_group_and_phone` por prefixo).
    .searchIndex("search_name", { searchField: "searchName", filterFields: ["groupChatId"] }),

  /** Linha do tempo da sala (fase 4d; ex-`groupChats.timeline`, cap 100 FIFO). */
  groupTimeline: defineTable({
    organizationId: v.id("organizations"),
    groupChatId: v.id("groupChats"),
    at: v.number(),
    type: v.string(),
    actorJid: v.optional(v.string()),
    data: v.optional(v.string()),
  })
    .index("by_group_and_at", ["groupChatId", "at"])
    .index("by_organization", ["organizationId"]),

  /**
   * Publicações programadas em grupos (v0.57, F3 — D7/D8 do plano).
   *
   * Uma linha = uma rotina de postagem ("seg/qua/sex às 09h, uma dica da
   * biblioteca em sequência", "todo dia 12h a mensagem do dia pela IA, com
   * aprovação"). O worker (`groupPostWorker.tick`) é um job auto-reagendado
   * por publicação com `tickToken` anti-zumbi.
   *
   * `channelConfigId` é DENORMALIZADO dos targets porque todos os grupos de uma
   * publicação são do mesmo canal (v1) e porque o worker consulta canal, sessão
   * e tetos antes de olhar grupo nenhum.
   */
  groupPosts: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    status: v.union(
      v.literal("draft"),
      v.literal("active"),
      v.literal("paused"),
      v.literal("ended")
    ),
    channelConfigId: v.id("channelConfigs"),
    targets: v.array(
      v.object({
        groupChatId: v.id("groupChats"),
        /**
         * Desde quando este destino aparece inválido (grupo desmonitorado,
         * saímos dele, apagado). O destino só SAI da publicação depois de
         * `TARGET_GRACE_MS` assim — remover na primeira ocorrência apagava a
         * escolha do operador por um blip, e restaurar o grupo não a trazia
         * de volta.
         */
        missingSince: v.optional(v.number()),
      })
    ),
    schedule: groupPostScheduleValidator,
    content: groupPostContentValidator,
    pending: v.optional(groupPostPendingValidator),
    stats: v.object({
      sent: v.number(), // slots disparados com sucesso em pelo menos um grupo
      skipped: v.number(),
      failed: v.number(),
      lastSentAt: v.optional(v.number()),
      lastError: v.optional(v.string()),
    }),
    timeline: v.optional(v.array(groupPostTimelineValidator)), // cap 100 (FIFO)
    /**
     * Último slot JÁ resolvido (`lib/groupPostSchedule.slotKey`). É a
     * idempotência do disparo: dois ticks para o mesmo horário (retry, zumbi,
     * watchdog) só postam uma vez.
     */
    lastSlotKey: v.optional(v.string()),
    // Estado do worker (mesmo trio das campanhas)
    schedulerFnId: v.optional(v.string()),
    tickToken: v.optional(v.string()),
    nextRunAt: v.optional(v.number()), // instante do PRÓXIMO disparo (com jitter)
    /**
     * Chave do slot-BASE que originou o `nextRunAt` acima, gravada por quem
     * agenda (`nextRun`). Deduzir a chave do instante jitterado dava a chave
     * errada quando dois horários ficam a menos de `jitterMinutes` um do
     * outro, e a idempotência engolia o segundo disparo do dia.
     */
    nextSlotKey: v.optional(v.string()),
    /**
     * Ticks seguidos que encontraram o canal em estado TRANSITÓRIO (sessão
     * "disconnected", que uma única checagem de saúde com timeout já grava).
     * O tick adia com backoff e só pausa depois de esgotar as tentativas —
     * antes disso um blip de 1 minuto matava uma agenda que vive meses.
     * Zerado assim que o canal responde.
     */
    channelRetries: v.optional(v.number()),
    pausedReason: v.optional(v.string()),
    pausedBy: v.optional(v.id("teamMembers")),
    // Frente F (F2): alguém SEM `campaigns:full` mudou grupos, agenda ou conteúdo de uma publicação
    // já iniciada (pausada). Com o carimbo, retomar exige `full` como a 1ª ativação; ativar limpa.
    reactivationRequired: v.optional(v.boolean()),
    createdBy: v.id("teamMembers"),
    startedAt: v.optional(v.number()),
    endedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_channel_config", ["channelConfigId"])
    // Watchdog (cron horário), DEPLOYMENT-WIDE de propósito: a pergunta é
    // "alguma publicação ativa perdeu o agendamento?", que não é de uma org.
    .index("by_status_and_next_run", ["status", "nextRunAt"]),

  // Mensagens agendadas do inbox — entregues via ctx.scheduler.runAt.
  scheduledMessages: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    content: v.string(),
    scheduledAt: v.number(),
    // Sala de GRUPO: JIDs mencionados, guardados junto do texto. Sem isto, o
    // "@fulano" escrito no compositor sobrevivia como texto mas não notificava
    // ninguém na entrega (achado menor do review de correção).
    mentions: v.optional(v.array(v.string())),
    // Tradução automática (F3, D9): traduz AO AGENDAR. Com `translation`,
    // `content` já é o texto traduzido (o que sai no canal) e a entrega insere
    // a mensagem `done`, sem desvio. `language` = mesmo arg do sendMessage.
    language: v.optional(v.string()),
    translation: v.optional(
      v.object({
        authoredText: v.string(),
        sourceLang: v.string(),
        targetLang: v.string(),
        edited: v.optional(v.boolean()),
      })
    ),
    status: v.union(
      v.literal("pending"),
      v.literal("sent"),
      v.literal("canceled"),
      v.literal("failed")
    ),
    createdBy: v.id("teamMembers"),
    scheduledFunctionId: v.optional(v.string()), // id do runAt, para cancelar
    sentMessageId: v.optional(v.id("messages")),
    error: v.optional(v.string()),
    // B7: desde quando a agendada está retida pelo modo leitura (teto de 30 dias; depois expira).
    heldSince: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_conversation_and_status", ["conversationId", "status"])
    .index("by_organization", ["organizationId"]),

  // Respostas rápidas do inbox — inseridas digitando "/" no composer.
  quickReplies: defineTable({
    organizationId: v.id("organizations"),
    shortcut: v.string(), // sem a barra, ex. "saudacao"
    content: v.string(),
    createdBy: v.id("teamMembers"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_shortcut", ["organizationId", "shortcut"]),

  // Catálogo de produtos (módulo opcional `catalog`). Preço em centavos.
  catalogItems: defineTable({
    organizationId: v.id("organizations"),
    code: v.string(), // único por org; `auto:…` quando derivado de nome + marca
    // Código no sistema externo (ERP, loja virtual) para sincronizar; único por org quando preenchido.
    externalCode: v.optional(v.string()),
    name: v.string(),
    aliases: v.array(v.string()),
    brand: v.optional(v.string()),
    category: v.optional(v.string()),
    description: v.optional(v.string()),
    // Ausente = produto; gravado só quando é serviço.
    itemType: v.optional(catalogItemTypeValidator),
    // Ausente = preço fixo; `on_quote` guarda `priceCents: 0`, que nunca é mostrado.
    priceMode: v.optional(catalogPriceModeValidator),
    priceCents: v.number(),
    compareAtPriceCents: v.optional(v.number()),
    availability: catalogAvailabilityValidator,
    visible: v.boolean(),
    imageUrls: v.array(v.string()),
    // Fotos enviadas pela tela: endereço de `imageUrls` ↔ arquivo guardado no sistema.
    imageFiles: v.optional(v.array(v.object({ url: v.string(), fileId: v.id("files") }))),
    tags: v.array(v.string()),
    attributes: v.array(catalogAttributeValidator),
    variants: v.array(catalogVariantValidator),
    sortName: v.string(),
    searchText: v.string(),
    // Dono; ausente = item da empresa.
    ownerMemberId: v.optional(v.id("teamMembers")),
    // Quem enxerga. Ausente = `team`. `private` (Entrega 2) é recusado por toda mutation.
    visibility: v.optional(catalogVisibilityValidator),
    // Derivado de `visibility` + `ownerMemberId` (`scopeKeyFor`, lib/catalogScope.ts): `team`, `admins` ou `p:<dono>`.
    // Toda escrita grava; ausente = `team`, mas não aparece em faixa por escopo até o backfill
    // (opsCatalog:internalBackfillCatalogScope).
    scopeKey: v.optional(v.string()),
    // Valores dos campos do ramo (chave = `catalogFieldDefs.key`); formato por tipo em lib/catalogTypes.ts.
    fields: v.optional(catalogFieldsValidator),
    // Quantidade do item (inteiro ≥ 0). Ausente = não controlada.
    quantity: v.optional(v.number()),
    availabilityNote: v.optional(v.string()),
    // Última mudança de disponibilidade ou quantidade, e a última vez que alguém só confirmou.
    availabilityUpdatedAt: v.optional(v.number()),
    availabilityUpdatedBy: v.optional(v.id("teamMembers")),
    availabilityCheckedAt: v.optional(v.number()),
    link: v.optional(v.string()),
    attachments: v.optional(v.array(catalogAttachmentValidator)), // ≤ 5
    scheduledPrices: v.optional(v.array(catalogScheduledPriceValidator)), // ≤ 5, sem sobreposição
    createdAt: v.number(),
    // Como o item foi contado no vocabulário e no total (`countedAsFor`, lib/catalogWords.ts). Ausente = ainda não contado
    // (opsCatalog:internalBackfillCatalogWords). Só `lib/catalogItemStore.ts` grava.
    countedAs: v.optional(catalogCountedAsValidator),
    // Sobe em toda EDIÇÃO do item (inclusive disponibilidade e escopo): é por ele que o desfazer da importação sabe que alguém editou depois.
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_code", ["organizationId", "code"])
    .index("by_organization_and_external_code", ["organizationId", "externalCode"])
    .index("by_organization_and_sort_name", ["organizationId", "sortName"])
    // Listar por escopo e por dono: as faixas saem de `visibleScopeRanges` (lib/catalogAccess.ts).
    .index("by_organization_and_scope_and_sort_name", ["organizationId", "scopeKey", "sortName"])
    .index("by_organization_and_owner_and_scope_and_sort_name", ["organizationId", "ownerMemberId", "scopeKey", "sortName"])
    // Filtros da lista dentro do escopo (`listVisibleItems`).
    .index("by_organization_and_scope_and_category_and_sort_name", ["organizationId", "scopeKey", "category", "sortName"])
    .index("by_organization_and_scope_and_availability_and_sort_name", ["organizationId", "scopeKey", "availability", "sortName"])
    .index("by_organization_and_scope_and_visible_and_sort_name", ["organizationId", "scopeKey", "visible", "sortName"])
    .searchIndex("search_catalog", {
      searchField: "searchText",
      filterFields: ["organizationId", "visible", "scopeKey", "ownerMemberId"],
    }),

  // Palavras dos itens da EQUIPE, para corrigir erro de digitação na busca sem ler os itens (lib/catalogWords.ts). Uma
  // linha por escopo e comprimento da palavra; `counts[i]` = itens com `words[i]`. Item de gestão NUNCA entra aqui.
  // Derivada de `catalogItems`: fora do backup.
  catalogWords: defineTable({
    organizationId: v.id("organizations"),
    scope: catalogWordScopeValidator,
    length: v.number(),
    words: v.array(v.string()), // ≤ MAX_WORDS_PER_BUCKET, em ordem alfabética
    counts: v.array(v.number()),
  }).index("by_organization_and_scope_and_length", ["organizationId", "scope", "length"]),

  // Itens contados por organização, para o teto do cadastro sem ler o catálogo. Uma linha por org; derivada, fora do backup.
  catalogTotals: defineTable({
    organizationId: v.id("organizations"),
    items: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Categorias, marcas e etiquetas em uso, para as opções de filtro (lib/catalogFacets.ts). Uma linha por escopo e dono: cada
  // pessoa só lê as faixas que vê. Derivada de `catalogItems`: fora do backup.
  catalogFacets: defineTable({
    organizationId: v.id("organizations"),
    scopeKey: v.string(),
    ownerMemberId: v.optional(v.id("teamMembers")), // ausente = itens da empresa
    categories: v.array(catalogFacetValueValidator), // ≤ FACET_LIMITS
    brands: v.array(catalogFacetValueValidator),
    tags: v.array(catalogFacetValueValidator),
    full: v.optional(v.boolean()), // algum valor novo já não coube
  }).index("by_organization_and_scope_and_owner", ["organizationId", "scopeKey", "ownerMemberId"]),

  // Campos do ramo que a organização define para os itens (quartos, duração, capacidade…). Próprios do catálogo:
  // não são os `fieldDefinitions` de lead e contato. Os valores ficam em `catalogItems.fields`.
  catalogFieldDefs: defineTable({
    organizationId: v.id("organizations"),
    key: v.string(), // `CATALOG_FIELD_KEY`; único por org e nunca muda
    label: v.string(),
    type: catalogFieldTypeValidator,
    options: v.optional(v.array(v.string())), // só select e multiselect
    unit: v.optional(v.string()), // "m²", "min"
    filterable: v.optional(v.boolean()),
    aiVisible: v.optional(v.boolean()), // o atendente de IA recebe o valor
    required: v.optional(v.boolean()),
    order: v.number(),
    archivedAt: v.optional(v.number()), // removido da tela; os valores nos itens ficam
    template: v.optional(catalogTemplateValidator), // modelo de ramo que criou o campo
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_order", ["organizationId", "order"])
    .index("by_organization_and_key", ["organizationId", "key"]),

  // Aviso de quem vê o item mas não edita: "o preço está errado". Sai junto com o item.
  catalogItemFlags: defineTable({
    organizationId: v.id("organizations"),
    itemId: v.id("catalogItems"),
    reason: catalogFlagReasonValidator,
    note: v.optional(v.string()),
    createdBy: v.id("teamMembers"),
    assignedTo: v.optional(v.id("teamMembers")), // dono do item; ausente = quem edita todos os itens
    // `scopeKey` do item, copiado para a fila de quem não é da gestão sair de índice. Acompanha o item
    // (`reassignItemFlags`); ausente = sinalização antiga, só a gestão a vê na fila.
    itemScopeKey: v.optional(v.string()),
    // Quem recebeu o aviso e ainda pode tê-lo no sino (≤ 10): resolver ou excluir limpa o de cada um pelo índice por
    // membro. Ausente = sinalização antiga.
    notifiedMemberIds: v.optional(v.array(v.id("teamMembers"))),
    status: catalogFlagStatusValidator,
    resolution: v.optional(catalogFlagResolutionValidator),
    resolvedBy: v.optional(v.id("teamMembers")),
    resolvedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_item_and_status", ["itemId", "status"])
    .index("by_organization_and_assigned_and_status", ["organizationId", "assignedTo", "status"])
    .index("by_organization_and_assigned_and_status_and_scope", ["organizationId", "assignedTo", "status", "itemScopeKey"]),

  // Importação do catálogo: cada gravação por planilha é uma "rodada"; o que ela mudou fica em
  // `catalogImportChanges` (antes de cada produto) para poder desfazer. Dados de trabalho: ficam de fora
  // do backup e as últimas 10 rodadas por organização são mantidas.
  catalogImportRuns: defineTable({
    organizationId: v.id("organizations"),
    requestedBy: v.id("teamMembers"),
    fileName: v.optional(v.string()),
    status: v.union(v.literal("running"), v.literal("completed"), v.literal("undoing"), v.literal("undone")),
    created: v.number(),
    updated: v.number(),
    /** Produtos escondidos ou marcados indisponíveis por estarem fora da planilha. */
    missingChanged: v.number(),
    undoReverted: v.optional(v.number()),
    /** Não voltaram porque foram editados depois da importação. */
    undoSkipped: v.optional(v.number()),
    /** Tentativa de desfazer (1, 2…): separa o que esta já pulou por falta de acesso do que ainda não olhou. */
    undoAttempt: v.optional(v.number()),
    /** O último desfazer deixou mudança por falta de acesso: a rodada voltou a `completed` e pode ser desfeita de novo. */
    undoPartial: v.optional(v.boolean()),
    undoneAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    // Fora da gestão, cada um só vê as próprias rodadas.
    .index("by_organization_and_requester_and_created", ["organizationId", "requestedBy", "createdAt"]),

  catalogImportChanges: defineTable({
    organizationId: v.id("organizations"),
    runId: v.id("catalogImportRuns"),
    productId: v.id("catalogItems"),
    kind: v.union(v.literal("created"), v.literal("updated")),
    /** Produto como era (sem `_id` e `_creationTime`); só em `updated`. */
    before: v.optional(v.any()),
    /** `updatedAt` que a importação deixou: se mudou, alguém editou depois e o desfazer não toca. */
    afterUpdatedAt: v.number(),
    undone: v.boolean(),
    /** Tentativa de desfazer que pulou esta mudança por falta de acesso ao item (segue `undone: false`). */
    undoAttempt: v.optional(v.number()),
  })
    .index("by_run", ["runId"])
    .index("by_run_and_undone_and_attempt", ["runId", "undone", "undoAttempt"]),

  // Produtos que combinam: quando o produto contém `trigger`, oferecer `suggestions`.
  catalogPairings: defineTable({
    organizationId: v.id("organizations"),
    trigger: v.string(),
    suggestions: v.array(catalogPairingSuggestionValidator),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Vocabulário de perfil do catálogo: características que a empresa define
  // (ex.: "Ocasião": dia, noite). O produto guarda os valores em `attributes`.
  catalogProfileTraits: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    key: v.string(),
    values: v.array(v.object({ value: v.string(), synonyms: v.array(v.string()) })),
    multi: v.boolean(),
    order: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_key", ["organizationId", "key"]),

  // Produtos oferecidos pela recomendação ou por combinação numa conversa (um por código):
  // marca a origem do item quando entra no pedido num turno seguinte. Fora do backup.
  catalogOffers: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    code: v.string(),
    origin: catalogOfferOriginValidator,
    at: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_conversation_and_code", ["conversationId", "code"]),

  // Produtos que a equipe enviou pelo chat (um registro por produto e envio): na conclusão
  // do pedido, item sem origem enviado nos 7 dias anteriores conta como "envio da equipe". Fora do backup.
  catalogProductSends: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    leadId: v.optional(v.id("leads")),
    messageId: v.id("messages"),
    code: v.string(),
    variant: v.optional(v.string()),
    memberId: v.id("teamMembers"),
    sentAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_conversation_and_code", ["conversationId", "code"]),

  // Pedido montado pelo atendente, um em aberto por conversa.
  catalogOrders: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    leadId: v.optional(v.id("leads")),
    ...catalogOrderStateValidator.fields,
    status: catalogOrderStatusValidator,
    closedBy: v.optional(v.id("teamMembers")),
    // Separação: itens já separados (`key` = `code|variant`), quem e quando.
    picking: v.optional(v.array(v.object({ key: v.string(), by: v.id("teamMembers"), at: v.number() }))),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_conversation", ["conversationId"])
    .index("by_organization_and_status_and_updated", ["organizationId", "status", "updatedAt"])
    .index("by_lead", ["leadId"]),

  // Handoffs
  handoffs: defineTable({
    organizationId: v.id("organizations"),
    // OPCIONAL desde a v0.57: repasse vindo de uma conversa de grupo não tem
    // lead (a sala não é um lead). O card mostra o nome do grupo.
    leadId: v.optional(v.id("leads")),
    // Conversa de origem do repasse — resolvida na criação (fallback: conversa
    // mais recente não arquivada do lead). Repasses antigos não têm o campo.
    conversationId: v.optional(v.id("conversations")),
    // Título do card quando NÃO há lead (repasse de grupo): o nome da sala,
    // congelado na criação. Sem isto o card de /app/repasses sai anônimo — o
    // nome está em `groupChats.subject`, a dois saltos de `enrichHandoffs`.
    subjectLabel: v.optional(v.string()),
    fromMemberId: v.id("teamMembers"),
    toMemberId: v.optional(v.id("teamMembers")),
    reason: v.string(),
    summary: v.optional(v.string()),
    suggestedActions: v.array(v.string()),
    // De onde veio o repasse (v0.65, aditivo — repasses antigos não têm). Até
    // aqui só ia para audit/activity/webhook; passou a ser gravado porque
    // rejeitar um repasse `bot_suspect` limpa a suspeita de robô, e só ELE.
    origin: v.optional(
      v.union(
        v.literal("human"),
        v.literal("ai_keyword"),
        v.literal("ai_tool"),
        v.literal("ai_failure"),
        v.literal("bot_suspect"),
        // v0.69 — teto de IA do mês estourado (conversas ou gasto em R$): a IA
        // não pode atender sozinha e chamou uma pessoa. Só o core rotula.
        v.literal("ai_budget")
      )
    ),
    // Pedido por uma PESSOA que podia mudar o responsável do lead, com o responsável daquele momento (aditivo). O
    // aceite do membro IA destinatário usa isto: vale se o responsável ainda é o mesmo. Ausente = agente ou antigo.
    personRequest: v.optional(v.object({ leadAssignedTo: v.optional(v.id("teamMembers")) })),
    status: v.union(
      v.literal("pending"),
      v.literal("accepted"),
      v.literal("rejected"),
      v.literal("canceled")
    ),
    acceptedBy: v.optional(v.id("teamMembers")),
    resolvedBy: v.optional(v.id("teamMembers")),
    notes: v.optional(v.string()),
    // Por que o repasse foi encerrado quando o status sozinho não diz (aditivo).
    // `reason:"non_customer"` = cancelado porque o contato foi marcado como
    // não-cliente (lib/contactRelationOps.ts) — sem literal novo de status.
    metadata: v.optional(v.object({ reason: v.optional(v.string()) })),
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_organization", ["organizationId"])
    .index("by_lead", ["leadId"])
    .index("by_status", ["status"])
    .index("by_organization_and_status", ["organizationId", "status"])
    // Repasse SEM lead (grupo) não tem `lead.handoffState` para segurar a
    // duplicata, e a elegibilidade do agente de grupo precisa saber se a sala
    // já foi escalada. Os dois faziam `.take(100)` no índice por org — numa org
    // com mais de 100 pendentes, o repasse da sala ficava fora da varredura.
    .index("by_conversation_and_status", ["conversationId", "status"])
    .index("by_status_and_created", ["status", "createdAt"])
    // Painel da Central: repasses abertos no período.
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    // `GET /handoffs?since=`: repasses resolvidos (aceitos/recusados/cancelados) desde um instante (frente M).
    .index("by_organization_and_resolved", ["organizationId", "resolvedAt"]),

  // Activities (timeline events on leads)
  activities: defineTable({
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    type: v.union(
      v.literal("note"), v.literal("call"), v.literal("email_sent"),
      v.literal("stage_change"), v.literal("assignment"),
      v.literal("handoff"), v.literal("qualification_update"),
      v.literal("created"), v.literal("message_sent"),
      v.literal("message_received"),
      v.literal("task_created"), v.literal("task_completed"),
      v.literal("event_created"), v.literal("event_completed"),
      // Agenda v2: marcar / mudar de estado, remarcar, cancelar, desfazer / concluir.
      v.literal("appointment_booked"), v.literal("appointment_changed"), v.literal("appointment_completed")
    ),
    actorId: v.optional(v.id("teamMembers")),
    actorType: v.union(v.literal("human"), v.literal("ai"), v.literal("system"), v.literal("api")),
    content: v.optional(v.string()),
    metadata: v.optional(v.record(v.string(), v.any())),
    createdAt: v.number(),
  })
    .index("by_lead", ["leadId"])
    .index("by_organization", ["organizationId"])
    .index("by_lead_and_created", ["leadId", "createdAt"])
    .index("by_organization_and_created", ["organizationId", "createdAt"]),

  // Audit Logs
  auditLogs: defineTable({
    organizationId: v.id("organizations"),
    entityType: v.string(),
    entityId: v.string(),
    action: v.union(
      v.literal("create"),
      v.literal("update"),
      v.literal("delete"),
      v.literal("move"),
      v.literal("assign"),
      v.literal("handoff")
    ),
    actorId: v.optional(v.id("teamMembers")),
    actorType: v.union(v.literal("human"), v.literal("ai"), v.literal("system"), v.literal("api")),
    changes: v.optional(v.object({
      before: v.optional(v.record(v.string(), v.any())),
      after: v.optional(v.record(v.string(), v.any())),
    })),
    metadata: v.optional(v.record(v.string(), v.any())),
    description: v.optional(v.string()),
    severity: v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("critical")),
    ipAddress: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_entity", ["entityType", "entityId"])
    .index("by_actor", ["actorId"])
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    .index("by_severity", ["severity"])
    .index("by_organization_and_actor", ["organizationId", "actorId"])
    .index("by_organization_and_entity_type_and_created", ["organizationId", "entityType", "createdAt"])
    .index("by_organization_and_action_and_created", ["organizationId", "action", "createdAt"])
    .index("by_organization_and_severity_and_created", ["organizationId", "severity", "createdAt"])
    .index("by_organization_and_actor_and_created", ["organizationId", "actorId", "createdAt"])
    // Retenção (fase 4a): severidade baixa por ação (a retenção pula "delete").
    .index("by_severity_and_action_and_created", ["severity", "action", "createdAt"]),

  // Tasks & Reminders
  tasks: defineTable({
    organizationId: v.id("organizations"),

    // Core
    title: v.string(),
    description: v.optional(v.string()),
    type: v.union(v.literal("task"), v.literal("reminder")),
    status: v.union(v.literal("pending"), v.literal("in_progress"), v.literal("completed"), v.literal("cancelled")),
    priority: v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent")),

    // Activity type (CRM context)
    activityType: v.optional(v.union(
      v.literal("todo"), v.literal("call"), v.literal("email"),
      v.literal("follow_up"), v.literal("meeting"), v.literal("research")
    )),

    // Time
    dueDate: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    snoozedUntil: v.optional(v.number()),

    // Relations (all optional — tasks work standalone or CRM-connected)
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    assignedTo: v.optional(v.id("teamMembers")),
    createdBy: v.id("teamMembers"),

    // Recurrence
    recurrence: v.optional(v.object({
      pattern: v.union(v.literal("daily"), v.literal("weekly"), v.literal("biweekly"), v.literal("monthly")),
      endDate: v.optional(v.number()),
      lastGeneratedAt: v.optional(v.number()),
    })),
    // Subtask hierarchy (parent of THIS task). Historically this held recurrence
    // lineage; that moved to recurrenceSourceId (see migrateTasksP1).
    parentTaskId: v.optional(v.id("tasks")),
    // Previous instance in a recurrence chain (lineage only, not hierarchy)
    recurrenceSourceId: v.optional(v.id("tasks")),

    // Projects & Kanban (P1)
    projectId: v.optional(v.id("taskProjects")),
    columnId: v.optional(v.id("taskColumns")),
    order: v.optional(v.number()),

    // Labels with color (P1) — legacy free-form `tags` kept below
    labelIds: v.optional(v.array(v.id("taskLabels"))),

    // Multi-assignee (P1). `assignedTo` stays as the primary assignee mirror
    // (= assigneeIds[0]) so existing indexes/API/MCP keep working.
    assigneeIds: v.optional(v.array(v.id("teamMembers"))),

    // Dependencies (P1) — informational, completion is not blocked server-side
    blockedBy: v.optional(v.array(v.id("tasks"))),

    // Relative reminder (P1): fire N minutes before dueDate
    reminderMinutesBefore: v.optional(v.number()),
    preDueReminderSentAt: v.optional(v.number()),

    // Checklist (embedded subtasks)
    checklist: v.optional(v.array(v.object({
      id: v.string(),
      title: v.string(),
      completed: v.boolean(),
    }))),

    // Reminder engine
    reminderTriggered: v.optional(v.boolean()),

    // Metadata
    tags: v.optional(v.array(v.string())),
    searchText: v.optional(v.string()),

    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_organization_and_assigned", ["organizationId", "assignedTo"])
    .index("by_organization_and_due_date", ["organizationId", "dueDate"])
    .index("by_organization_and_type", ["organizationId", "type"])
    // Cron de resgate de lembretes (deployment-wide): só vencidos e não disparados.
    .index("by_type_and_status_and_reminder_and_due", ["type", "status", "reminderTriggered", "dueDate"])
    // Cron de resgate da recorrência: concluídas recorrentes que nunca geraram sucessor.
    .index("by_status_and_recurrence_pattern_and_generated", ["status", "recurrence.pattern", "recurrence.lastGeneratedAt"])
    .index("by_organization_and_assigned_and_status", ["organizationId", "assignedTo", "status"])
    // `GET /tasks/overdue` do membro restrito (frente F, F4): atrasadas do responsável por prazo.
    .index("by_organization_and_assigned_and_status_and_due_date", ["organizationId", "assignedTo", "status", "dueDate"])
    .index("by_lead", ["leadId"])
    .index("by_contact", ["contactId"])
    .index("by_assigned_to", ["assignedTo"])
    .index("by_parent_task", ["parentTaskId"])
    .index("by_recurrence_source", ["recurrenceSourceId"])
    .index("by_organization_and_project", ["organizationId", "projectId"])
    .index("by_column", ["columnId"])
    .index("by_column_and_order", ["columnId", "order"])
    .index("by_project_and_status", ["projectId", "status"])
    // Digest diário (email.sendDailyDigest): atrasadas e concluídas por range.
    .index("by_organization_and_status_and_due_date", ["organizationId", "status", "dueDate"])
    .index("by_organization_and_completed_at", ["organizationId", "completedAt"])
    // Sincronização incremental (`GET /tasks?updatedSince=`, frente M).
    .index("by_organization_and_updated", ["organizationId", "updatedAt"])
    .searchIndex("search_tasks", { searchField: "searchText", filterFields: ["organizationId"] }),

  // Task Comments
  taskComments: defineTable({
    organizationId: v.id("organizations"),
    taskId: v.id("tasks"),
    authorId: v.id("teamMembers"),
    authorType: v.union(v.literal("human"), v.literal("ai")),
    content: v.string(),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_task_and_created", ["taskId", "createdAt"])
    .index("by_organization", ["organizationId"]),

  // Task Projects (P1) — listas/projetos de tarefas, um nível, sem hierarquia
  taskProjects: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    order: v.number(),
    archivedAt: v.optional(v.number()),
    createdBy: v.id("teamMembers"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Task Columns (P1) — colunas do kanban, por projeto
  taskColumns: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("taskProjects"),
    name: v.string(),
    order: v.number(),
    color: v.optional(v.string()),
    isDoneColumn: v.optional(v.boolean()),
    wipLimit: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_project_and_order", ["projectId", "order"])
    .index("by_organization", ["organizationId"]),

  // Task Labels (P1) — labels org-wide com cor (tasks.labelIds)
  taskLabels: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    color: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // In-app Notifications (P1) — sino no AppShell
  notifications: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    type: v.union(
      v.literal("task_assigned"),
      v.literal("task_comment_mention"),
      v.literal("task_due_soon"),
      v.literal("task_overdue"),
      v.literal("handoff_requested"),
      v.literal("handoff_resolved"),
      v.literal("ai_draft_pending"),
      v.literal("campaign_completed"),
      v.literal("campaign_paused"),
      // Grupos (v0.57): entramos/fomos adicionados a um grupo (cadastrado com
      // monitored:false — quem decide acompanhar é uma pessoa).
      v.literal("group_joined"),
      // Alguém mencionou o NOSSO número numa conversa de grupo monitorada.
      v.literal("group_mention"),
      // Publicações programadas (F3): texto da IA esperando aprovação / a
      // publicação parou sozinha (canal caído, grupo perdido, LLM falhou).
      v.literal("group_post_pending"),
      v.literal("group_post_failed"),
      // F4 — o radar classificou a mensagem de um membro como oportunidade.
      // Carrega `groupChatId` + `data.participantKey`/`data.suggestedDm`: o
      // botão do sino cria o lead e abre a conversa 1:1 com um rascunho. A IA
      // NUNCA manda a DM sozinha (D3 + risco de ban).
      v.literal("group_opportunity"),
      // F4 — digest diário do grupo (resumo + perguntas sem resposta).
      v.literal("group_digest"),
      // v0.60 — a IA não conseguiu fazer o follow-up que ela mesma agendou
      // (humano assumiu, teto, janela do Meta fechada, número caiu). A tarefa
      // volta a ser de gente, e esta é a notificação que impede o P0.2 —
      // "tarefa da IA vence e nada acontece, em silêncio".
      v.literal("ai_followup_needs_human"),
      // MVP Central — conversa transferida para um setor/membro.
      v.literal("conversation_transferred"),
      v.literal("conversation_returned_to_ai"),
      // T02 — o número do bridge perdeu a sessão (logout/ban/desatualizado/queda persistente).
      v.literal("channel_session_lost"),
      // v0.69 — gasto de IA do mês cruzou o aviso (default 80%) / atingiu o
      // teto em R$. Vão aos admins (settings:manage), 1×/mês cada.
      v.literal("ai_spend_warning"),
      v.literal("ai_spend_reached"),
      // Telegram F1 (D20) — relay agrupado (20 s) das mensagens do cliente para
      // quem está atendendo com a IA fora do comando. `data.messageIds`.
      v.literal("new_message"),
      // B2 — lead atribuído a você (antes só e-mail). `data.leadId`.
      v.literal("lead_assigned"),
      // Billing B4 — avisos de plano (admins, 1x por limiar/mes): 80% e 100% da franquia
      // (IA ou envios de campanha), teto do excedente, fim do teste e modo so leitura.
      v.literal("plan_usage_warning"),
      v.literal("plan_usage_reached"),
      v.literal("plan_overage_cap_reached"),
      v.literal("trial_ending"),
      v.literal("plan_read_only"),
      // Cobrança (Asaas): fatura vencida sem pagamento (a conta segue funcionando: past_due).
      v.literal("plan_payment_overdue"),
      // Ciclo de vida self-service (Asaas): recibo, troca, agendamentos, cancelamento e reembolso.
      v.literal("plan_payment_received"),
      v.literal("plan_charge_upcoming"),
      v.literal("plan_changed"),
      v.literal("plan_change_scheduled"),
      v.literal("plan_cancel_scheduled"),
      v.literal("plan_canceled"),
      v.literal("plan_refunded"),
      // Agenda v2 (A3c) — agendamento ficou sem recurso (fechamento/remoção): fila de conflitos. `data.closureKey`.
      v.literal("appointment_conflict"),
      // Agenda v2 (A4) — resumo diário: atendimentos de ontem ainda sem desfecho (equipe com `agenda:edit`+).
      v.literal("appointment_no_outcome"),
      // Agenda v2 (D1) — a IA (ou o link público) registrou uma proposta `pending_approval`; `data.appointmentId`.
      v.literal("appointment_pending_approval"),
      // Agenda v2 (C1) — criação automática pela mensagem do humano / proposta de 1 toque.
      v.literal("appointment_created"),
      v.literal("appointment_suggestion"),
      // Agenda v2 — a IA marcou SOZINHA (`ai.book: "auto"` + aceite, nasceu `scheduled`); `data.appointmentId`.
      v.literal("appointment_ai_booked"),
      // Agenda v2 — outra pessoa (equipe, Copiloto, API, IA) marcou, remarcou ou cancelou um horário DO profissional; `data.appointmentId`.
      v.literal("appointment_changed_by_other"),
      // Suporte — o suporte respondeu (ou resolveu) o chamado que o membro abriu. `data.ticketId`.
      v.literal("support_reply"),
      // Webhook de saída desativado sozinho depois de falhas seguidas (admins, settings:manage). `data.webhookId`.
      v.literal("webhook_auto_disabled"),
      // REST/MCP — um agente pediu a um humano um ato que só pessoa faz (lançar campanha, ativar
      // publicação, remover opt-out, outro). `data.kind`, `data.path` (link no app), `data.note`.
      v.literal("approval_requested"),
      // Contatos fora do CRM: um membro tirou do CRM um contato que tinha negócio aberto (só admin/gerente).
      // `channelConfigId` = o número; `data.phoneLast4`. Nunca nome nem telefone inteiro.
      v.literal("private_contact_removed"),
      // Catálogo: alguém sinalizou um item (ao responsável; sem ele, a quem tem `catalog: edit_all`+). `data.itemId`/`flagId`.
      v.literal("catalog_flag")
    ),
    title: v.string(),
    body: v.optional(v.string()),
    // Ponteiros opcionais para a entidade de origem — a UI usa o que existir
    // para montar o deep-link do item do sino.
    taskId: v.optional(v.id("tasks")),
    handoffId: v.optional(v.id("handoffs")),
    conversationId: v.optional(v.id("conversations")),
    campaignId: v.optional(v.id("campaigns")),
    groupPostId: v.optional(v.id("groupPosts")),
    groupChatId: v.optional(v.id("groupChats")),
    // B1 (aditivo): canal de origem do aviso de sessão perdida, para a porta
    // `resolveEntityNotifications` achar por índice. Avisos antigos só têm o id
    // em `data.channelConfigId` / `data.metaConnectionId` (sem índice).
    channelConfigId: v.optional(v.id("channelConfigs")),
    metaConnectionId: v.optional(v.id("metaConnections")),
    // Carga extra do item do sino (F4): `participantKey` e `suggestedDm` da
    // oportunidade, `hours` do digest. Nunca é instrução — é só o que o botão
    // da notificação precisa para agir.
    data: v.optional(v.record(v.string(), v.any())),
    actorId: v.optional(v.id("teamMembers")),
    readAt: v.optional(v.number()),
    createdAt: v.number(),
    // B2 (aditivo): chave de agrupamento (`new_message:{conversationId}`,
    // `group_mention:{chatId}`, `ai_draft_pending:{conversationId}`). Uma NÃO
    // lida do membro com a mesma chave é atualizada (`data.count`, corpo,
    // `createdAt`) em vez de nascer outra.
    coalesceKey: v.optional(v.string()),
  })
    .index("by_member_and_created", ["memberId", "createdAt"])
    .index("by_member_and_read", ["memberId", "readAt"])
    // D1: não lidas do membro da mais NOVA para a mais antiga pelo `createdAt`
    // (que o agrupamento do B2 renova), para o badge/aba "Não lidas".
    .index("by_member_and_read_and_created", ["memberId", "readAt", "createdAt"])
    .index("by_organization", ["organizationId"])
    // Retenção (perf Convex I/O, fase 4a): lidas há mais de N dias, deployment-wide.
    // B1: um índice só para as duas pontas — lidas (`readAt` > 0, ordem por `readAt`) e
    // NÃO lidas velhas (`readAt` ausente + `createdAt` antigo). Substitui `by_read_at`.
    .index("by_read_at_and_created", ["readAt", "createdAt"])
    // B1: porta "resolvido" — não lidas por entidade (readAt ausente = não lida).
    .index("by_conversation_and_read", ["conversationId", "readAt"])
    .index("by_handoff_and_read", ["handoffId", "readAt"])
    .index("by_task_and_read", ["taskId", "readAt"])
    .index("by_channel_config_and_read", ["channelConfigId", "readAt"])
    .index("by_meta_connection_and_read", ["metaConnectionId", "readAt"])
    // B2: a não lida do membro com a chave de agrupamento (readAt ausente),
    // uma leitura indexada por `createNotification` com `coalesce`.
    .index("by_member_and_coalesce_and_read", ["memberId", "coalesceKey", "readAt"])
    // Resolução por conversa DE UM membro (abrir a conversa): lê só as dele.
    .index("by_conversation_and_member_and_read", ["conversationId", "memberId", "readAt"]),

  // D1 — "visto" do sino por membro (visto != lido): o badge conta o que chegou
  // depois de `seenAt`. Tabela própria para não regravar o doc quente do
  // teamMember. Uma linha por membro (upsert em `notifications.markSeen`).
  notificationSeen: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    seenAt: v.number(),
  })
    .index("by_member", ["memberId"])
    .index("by_organization", ["organizationId"]),

  // E1 — Web Push. Assinatura = APARELHO (navegador) de um usuário; o opt-in é
  // por membership (`pushSubscriptionMembers`), então um aparelho recebe avisos
  // de várias orgs. Endpoint/chaves só são lidos pela entrega (`push.ts` →
  // `pushNode.ts`); nada disso entra em backup (`EXCLUDED_BACKUP_TABLES`).
  pushSubscriptions: defineTable({
    userId: v.id("users"),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
    platform: v.union(v.literal("android"), v.literal("ios"), v.literal("desktop"), v.literal("other")),
    userAgentLabel: v.optional(v.string()),
    createdAt: v.number(),
    // Re-sync do app (subscribe) ou entrega aceita, gravado no máximo 1×/dia.
    // A retenção apaga a assinatura (e os vínculos) parada há mais de 60 dias.
    lastSeenAt: v.optional(v.number()),
  })
    .index("by_endpoint", ["endpoint"])
    .index("by_user", ["userId"])
    .index("by_last_seen", ["lastSeenAt"]),

  // E1 — opt-in de um aparelho numa membership (org). Sem vínculo, sem push.
  pushSubscriptionMembers: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    subscriptionId: v.id("pushSubscriptions"),
    createdAt: v.number(),
  })
    .index("by_member", ["teamMemberId"])
    .index("by_subscription", ["subscriptionId"])
    .index("by_organization", ["organizationId"]),

  // E1 — contadores leves de entrega do push (por org/dia/tipo/resultado),
  // fragmentados em `shard` (0–7) para não disputar um doc quente por envio.
  // Leitura no painel do G1 soma os fragmentos.
  pushDeliveryStats: defineTable({
    organizationId: v.id("organizations"),
    day: v.string(), // YYYY-MM-DD (UTC)
    type: v.string(),
    outcome: v.string(),
    shard: v.number(),
    count: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    // Prefixo (organizationId, day) serve ao painel e ao purge da org.
    .index("by_organization_and_day_and_type_and_outcome_and_shard", ["organizationId", "day", "type", "outcome", "shard"])
    .index("by_created_at", ["createdAt"]),

  // Calendar Events
  calendarEvents: defineTable({
    organizationId: v.id("organizations"),
    title: v.string(),
    description: v.optional(v.string()),
    eventType: v.union(
      v.literal("call"), v.literal("meeting"), v.literal("follow_up"),
      v.literal("demo"), v.literal("task"), v.literal("reminder"), v.literal("other")
    ),
    startTime: v.number(),
    endTime: v.number(),
    allDay: v.boolean(),
    status: v.union(v.literal("scheduled"), v.literal("completed"), v.literal("cancelled")),
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    taskId: v.optional(v.id("tasks")),
    attendees: v.optional(v.array(v.id("teamMembers"))),
    createdBy: v.id("teamMembers"),
    assignedTo: v.optional(v.id("teamMembers")),
    location: v.optional(v.string()),
    meetingUrl: v.optional(v.string()),
    color: v.optional(v.string()),
    recurrence: v.optional(v.object({
      pattern: v.union(v.literal("daily"), v.literal("weekly"), v.literal("biweekly"), v.literal("monthly")),
      endDate: v.optional(v.number()),
      lastGeneratedAt: v.optional(v.number()),
      // Dia do mês da série mensal (31 → fev/28, mar/31). Só o servidor grava.
      anchorDay: v.optional(v.number()),
    })),
    // = startTime, só quando a duração passa de 1 dia (lib/calendarRules.longStartFor).
    // Alimenta by_organization_and_long_start; legado sem o campo: opsCalendar.
    longStart: v.optional(v.number()),
    parentEventId: v.optional(v.id("calendarEvents")),
    notes: v.optional(v.string()),
    searchText: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_start", ["organizationId", "startTime"])
    .index("by_organization_and_long_start", ["organizationId", "longStart"])
    .index("by_organization_and_assigned", ["organizationId", "assignedTo"])
    // Agenda v2 (A3a): compromissos internos de um membro por faixa de tempo (lib/schedRead.loadWindow).
    .index("by_organization_and_assigned_and_start", ["organizationId", "assignedTo", "startTime"])
    .index("by_organization_and_type", ["organizationId", "eventType"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_lead", ["leadId"])
    .index("by_contact", ["contactId"])
    .index("by_task", ["taskId"])
    .index("by_parent_event", ["parentEventId"])
    .searchIndex("search_events", { searchField: "searchText", filterFields: ["organizationId"] }),

  // Saved Views
  savedViews: defineTable({
    organizationId: v.id("organizations"),
    createdBy: v.id("teamMembers"),
    name: v.string(),
    entityType: v.union(v.literal("leads"), v.literal("contacts"), v.literal("tasks")),
    isShared: v.boolean(),
    filters: savedViewFiltersValidator,
    sortBy: v.optional(v.string()),
    sortOrder: v.optional(v.union(v.literal("asc"), v.literal("desc"))),
    columns: v.optional(v.array(v.string())),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_entity", ["organizationId", "entityType"]),

  // Onboarding Progress
  onboardingProgress: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    wizardCompleted: v.boolean(),
    wizardCurrentStep: v.number(),
    wizardData: v.optional(v.any()),
    checklistDismissed: v.boolean(),
    seenSpotlights: v.array(v.string()),
    celebratedMilestones: v.array(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_member", ["organizationId", "teamMemberId"]),

  // Notification Preferences (opt-out model: no row = all enabled)
  notificationPreferences: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    invite: v.boolean(),
    handoffRequested: v.boolean(),
    handoffResolved: v.boolean(),
    taskOverdue: v.boolean(),
    taskAssigned: v.boolean(),
    leadAssigned: v.boolean(),
    newMessage: v.boolean(),
    dailyDigest: v.boolean(),
    // P1 — opcionais (linhas existentes continuam válidas; ausente = habilitado)
    taskCommentMention: v.optional(v.boolean()),
    taskDueSoon: v.optional(v.boolean()),
    // P2 — rascunho da IA aguardando revisão (sino)
    aiDraftPending: v.optional(v.boolean()),
    // Campanhas — concluída / pausada por kill switch
    campaignCompleted: v.optional(v.boolean()),
    campaignPaused: v.optional(v.boolean()),
    // Grupos (v0.57) — entrada em grupo novo / menção ao nosso número
    groupJoined: v.optional(v.boolean()),
    groupMention: v.optional(v.boolean()),
    // Publicações programadas (F3) — aprovação pendente / publicação parada
    groupPostPending: v.optional(v.boolean()),
    groupPostFailed: v.optional(v.boolean()),
    // IA em grupos (F4) — oportunidade detectada / digest diário
    groupOpportunity: v.optional(v.boolean()),
    groupDigest: v.optional(v.boolean()),
    // Follow-up da IA que precisou virar tarefa de gente (v0.60). Só sino —
    // não existe template de e-mail para este evento (ver `emailTemplates.ts`,
    // que é fail-closed), e `dispatchNotification` nunca é chamado com ele.
    aiFollowupNeedsHuman: v.optional(v.boolean()),
    // MVP Central — conversa transferida para mim/meu setor (só sino).
    conversationTransferred: v.optional(v.boolean()),
    // T02 — número do WhatsApp perdeu a sessão (só sino).
    channelSessionLost: v.optional(v.boolean()),
    // v0.69 — aviso/teto de gasto de IA do mês (sino + e-mail `aiSpendAlert`).
    aiSpendAlert: v.optional(v.boolean()),
    // Billing B4 — avisos de plano (franquia, excedente, teste); sino + e-mail `planAlert`.
    planAlert: v.optional(v.boolean()),
    // Agenda v2 (A3c) — conflito de agenda (sino + Telegram + push).
    agendaConflict: v.optional(v.boolean()),
    // Agenda v2 (A4) — resumo diário "sem desfecho" (sino; sem e-mail).
    agendaActivity: v.optional(v.boolean()),
    // Agenda v2 — `agendaApproval` cobre DOIS usos: proposta da IA aguardando aprovação (`appointment_pending_approval`, D1)
    // e sugestão de 1 toque da confirmação do humano pelo WhatsApp (`appointment_suggestion`, C1). Sino + push + Telegram.
    agendaApproval: v.optional(v.boolean()),
    // Agenda v2 — horário que a IA marcou SOZINHA (`appointment_ai_booked`). Sino + push + Telegram; ausente = ligado.
    agendaAiBooked: v.optional(v.boolean()),
    // Agenda v2 — outra pessoa marcou/remarcou/cancelou um horário MEU (`appointment_changed_by_other`). Sino + push + Telegram; ausente = ligado.
    agendaChanged: v.optional(v.boolean()),
    // Cobranca desativavel (recibo, cobranca a caminho, trocas); ausente = ligado. O critico nao tem coluna.
    billingNotices: v.optional(v.boolean()),
    // Catálogo — item sinalizado (`catalog_flag`). Sino + Telegram; ausente = ligado.
    catalogFlag: v.optional(v.boolean()),
    // C1 — todos opcionais; ausente = comportamento de antes (flags valem para todos os canais).
    channels: v.optional(notifChannelFlagsValidator),
    preset: v.optional(notifPresetValidator),
    pausedUntil: v.optional(v.number()), // fonte única da pausa (app e /pausar do Telegram)
    quietHours: v.optional(notifQuietHoursValidator),
    urgentBypass: v.optional(v.boolean()), // ausente = true
    showPreview: v.optional(v.boolean()), // ausente = true
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_member", ["organizationId", "teamMemberId"])
    .index("by_member", ["teamMemberId"]),

  // Supressão de e-mail — DEPLOYMENT-WIDE de propósito (sem organizationId):
  // endereço que deu hard bounce ou marcou como spam queima a reputação do
  // domínio remetente, que é um só para todas as orgs. Alimentada pelo webhook
  // do Resend (`email.handleEmailEvent`); nenhum envio transacional sai para
  // quem está aqui.
  emailSuppressions: defineTable({
    email: v.string(), // normalizado (trim + minúsculas)
    reason: v.union(v.literal("bounced"), v.literal("complained")),
    detail: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_email", ["email"]),

  // Onboarding v2 (P2.4): rate limit de janela fixa por chave (`user|org|ip:<id>:<janela>`).
  onboardingRateLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_windowStart", ["windowStart"]),

  // Onboarding v2 (P2.4): gasto de IA do onboarding por dia UTC, todas as orgs
  // (corte global). `alertedAt` garante 1 alerta por dia; é o ÚNICO registro do
  // alerta numa org cliente (o audit só vai para a org interna, se configurada).
  onboardingSpendDaily: defineTable({
    day: v.string(), // "AAAA-MM-DD" UTC
    costUsdMicros: v.number(),
    runs: v.number(),
    alertedAt: v.optional(v.number()),
    alertedByOrgId: v.optional(v.id("organizations")),
  }).index("by_day", ["day"]),

  // Estado de PLATAFORMA da transcrição de áudio (18/11/2026), sem org de
  // propósito (o orçamento da Groq e a fila do Whisper local são um só para o
  // deployment). Uma linha por `key`: "groq:<modelo>" (orçamento da janela,
  // cooldown), "groq" (falhas seguidas + carimbo de alerta por tipo) e "local"
  // (fila estimada do Whisper da VPS). Escrito só por convex/transcriptionRouting.ts.
  transcriptionProviderState: defineTable({
    key: v.string(),
    minuteStart: v.optional(v.number()),
    minuteRequests: v.optional(v.number()),
    hourStart: v.optional(v.number()),
    hourAudioSec: v.optional(v.number()),
    dayStart: v.optional(v.number()),
    dayAudioSec: v.optional(v.number()),
    dayRequests: v.optional(v.number()),
    cooldownUntil: v.optional(v.number()),
    consecutiveFailures: v.optional(v.number()),
    lastErrorKind: v.optional(v.string()),
    lastErrorAt: v.optional(v.number()),
    localInFlight: v.optional(
      v.array(v.object({ messageId: v.id("messages"), startedAt: v.number(), estMs: v.number() }))
    ),
    // Key `local`: média móvel do custo fixo por áudio do Whisper local (ms).
    localOverheadEwmaMs: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Dedupe dos alertas de PLATAFORMA por e-mail (`lib/platformAlert.ts`): uma
  // linha por `kind` ("groq_auth", "openrouter_no_credit"…), sem org de
  // propósito. `suppressedCount` = ocorrências engolidas desde o último envio.
  platformAlerts: defineTable({
    kind: v.string(),
    lastSentAt: v.optional(v.number()),
    suppressedCount: v.optional(v.number()),
    lastSeverity: v.optional(v.union(v.literal("critical"), v.literal("warning"))),
    // Condições observadas pela sentinela (`platformCondition`): falhas
    // seguidas, desde quando o problema está ATIVO (alertado) e a última
    // observação. Ausentes nos alertas pontuais (sem estado de "resolvido").
    failStreak: v.optional(v.number()),
    // Observações boas seguidas com o problema ativo (histerese do "resolvido").
    okStreak: v.optional(v.number()),
    activeSince: v.optional(v.number()),
    lastObservedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_kind", ["kind"]),

  // Teto de e-mails de autenticação por endereço (janela fixa). O flow "reset"
  // é PÚBLICO e o Convex Auth só limita tentativas de código, não pedidos —
  // sem isto, qualquer um bombardeia uma caixa alheia usando o nosso domínio.
  authEmailThrottle: defineTable({
    email: v.string(), // normalizado
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_window_start", ["windowStart"]),

  // Código de 6 dígitos para confirmar o e-mail da conta (onboarding v2: materiais
  // só liberam depois disso). Guarda só o HASH (HMAC-SHA256, userId como sal e
  // pepper opcional por env, ligado ao e-mail normalizado); um código ativo por usuário (o pedido novo apaga o
  // anterior). Vencidos saem pelo cron diário `internalPruneEmailVerificationCodes`.
  emailVerificationCodes: defineTable({
    userId: v.id("users"),
    codeHash: v.string(),
    expiresAt: v.number(),
    attempts: v.number(),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_expires_at", ["expiresAt"]),

  // Forms (embeddable lead capture)
  forms: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    slug: v.string(),
    description: v.optional(v.string()),
    status: v.union(v.literal("draft"), v.literal("published"), v.literal("archived")),
    publishedAt: v.optional(v.number()),

    // Fields — embedded array (atomic reorder via single patch)
    fields: v.array(v.object({
      id: v.string(),
      type: v.union(
        v.literal("text"), v.literal("email"), v.literal("phone"),
        v.literal("number"), v.literal("select"), v.literal("textarea"),
        v.literal("checkbox"), v.literal("date"),
        // Phase 2 field types
        v.literal("radio"), v.literal("url"), v.literal("hidden"),
        v.literal("heading"), v.literal("divider"), v.literal("rating")
      ),
      label: v.string(),
      placeholder: v.optional(v.string()),
      helpText: v.optional(v.string()),
      isRequired: v.boolean(),
      validation: v.optional(v.object({
        minLength: v.optional(v.number()),
        maxLength: v.optional(v.number()),
        min: v.optional(v.number()),
        max: v.optional(v.number()),
        pattern: v.optional(v.string()),
      })),
      options: v.optional(v.array(v.string())),
      defaultValue: v.optional(v.string()),
      width: v.optional(v.union(v.literal("full"), v.literal("half"))),
      crmMapping: v.optional(v.object({
        entity: v.union(v.literal("lead"), v.literal("contact")),
        field: v.string(),
      })),
      // Phase 3: Conditional logic
      conditionalLogic: v.optional(v.object({
        action: v.union(v.literal("show"), v.literal("hide")),
        logic: v.union(v.literal("all"), v.literal("any")),
        conditions: v.array(v.object({
          fieldId: v.string(),
          operator: v.union(
            v.literal("equals"), v.literal("not_equals"),
            v.literal("contains"), v.literal("not_contains"),
            v.literal("is_empty"), v.literal("is_not_empty"),
            v.literal("greater_than"), v.literal("less_than")
          ),
          value: v.optional(v.string()),
        })),
      })),
    })),

    // Theme
    theme: v.object({
      primaryColor: v.string(),
      backgroundColor: v.string(),
      textColor: v.string(),
      borderRadius: v.union(v.literal("none"), v.literal("sm"), v.literal("md"), v.literal("lg"), v.literal("full")),
      showBranding: v.boolean(),
    }),

    // Phase 4: Multi-step form grouping
    steps: v.optional(v.array(v.object({
      id: v.string(),
      title: v.string(),
      description: v.optional(v.string()),
      fieldIds: v.array(v.string()),
    }))),

    // Settings
    settings: v.object({
      submitButtonText: v.string(),
      successMessage: v.string(),
      redirectUrl: v.optional(v.string()),
      notifyOnSubmission: v.boolean(),
      notifyMemberIds: v.optional(v.array(v.id("teamMembers"))),
      leadTitle: v.string(),
      boardId: v.optional(v.id("boards")),
      stageId: v.optional(v.id("stages")),
      sourceId: v.optional(v.id("leadSources")),
      assignedTo: v.optional(v.id("teamMembers")),
      assignmentMode: v.union(v.literal("specific"), v.literal("round_robin"), v.literal("none")),
      defaultPriority: v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent")),
      defaultTemperature: v.union(v.literal("cold"), v.literal("warm"), v.literal("hot")),
      tags: v.array(v.string()),
      honeypotEnabled: v.boolean(),
      submissionLimit: v.optional(v.number()),
      // Phase 7: Custom thank you page
      successTitle: v.optional(v.string()),
      successSubtitle: v.optional(v.string()),
      successCta: v.optional(v.object({
        label: v.string(),
        url: v.string(),
      })),
      // Phase 7: Confirmation email
      confirmationEmail: v.optional(v.object({
        enabled: v.boolean(),
        subject: v.optional(v.string()),
        body: v.optional(v.string()),
        replyTo: v.optional(v.string()),
      })),
      // Partial submission capture
      partialCaptureEnabled: v.optional(v.boolean()),
    }),

    // Metadata
    createdBy: v.id("teamMembers"),
    submissionCount: v.number(),
    lastSubmissionAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_slug", ["slug"])
    .index("by_organization_and_slug", ["organizationId", "slug"]),

  // Form Submissions
  formSubmissions: defineTable({
    organizationId: v.id("organizations"),
    formId: v.id("forms"),
    data: v.record(v.string(), v.any()),
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    ipAddress: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    referrer: v.optional(v.string()),
    utmSource: v.optional(v.string()),
    utmMedium: v.optional(v.string()),
    utmCampaign: v.optional(v.string()),
    utmContent: v.optional(v.string()),
    utmTerm: v.optional(v.string()),
    honeypotTriggered: v.boolean(),
    processingStatus: v.union(v.literal("processed"), v.literal("spam"), v.literal("error")),
    errorMessage: v.optional(v.string()),
    sessionId: v.optional(v.string()),
    experimentId: v.optional(v.id("formExperiments")),
    variantId: v.optional(v.id("formExperimentVariants")),
    visitorId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_form", ["formId"])
    .index("by_form_and_created", ["formId", "createdAt"])
    .index("by_form_and_status", ["formId", "processingStatus"])
    .index("by_organization_and_created", ["organizationId", "createdAt"]),

  // Form Partials (partial submission recovery)
  formPartials: defineTable({
    organizationId: v.id("organizations"),
    formId: v.id("forms"),
    sessionId: v.string(),
    status: v.union(v.literal("in_progress"), v.literal("abandoned"), v.literal("converted")),
    data: v.record(v.string(), v.any()),
    currentStep: v.optional(v.number()),
    completedFieldIds: v.array(v.string()),
    totalFields: v.number(),
    completionPercent: v.number(),
    ipAddress: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    referrer: v.optional(v.string()),
    utmSource: v.optional(v.string()),
    utmMedium: v.optional(v.string()),
    utmCampaign: v.optional(v.string()),
    utmContent: v.optional(v.string()),
    utmTerm: v.optional(v.string()),
    experimentId: v.optional(v.id("formExperiments")),
    variantId: v.optional(v.id("formExperimentVariants")),
    visitorId: v.optional(v.string()),
    firstInteractionAt: v.number(),
    lastActivityAt: v.number(),
    convertedAt: v.optional(v.number()),
    submissionId: v.optional(v.id("formSubmissions")),
    createdAt: v.number(),
  })
    .index("by_form", ["formId"])
    .index("by_form_and_session", ["formId", "sessionId"])
    .index("by_form_and_status", ["formId", "status"])
    .index("by_status_and_activity", ["status", "lastActivityAt"])
    .index("by_organization_and_created", ["organizationId", "createdAt"]),

  // Form A/B Testing Experiments
  formExperiments: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    formId: v.id("forms"),
    hypothesis: v.optional(v.string()),
    status: v.union(v.literal("draft"), v.literal("running"), v.literal("paused"), v.literal("concluded")),
    winnerVariantId: v.optional(v.string()),
    concludedAt: v.optional(v.number()),
    concludedBy: v.optional(v.id("teamMembers")),
    createdBy: v.id("teamMembers"),
    startedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_form", ["formId"])
    .index("by_organization_and_status", ["organizationId", "status"]),

  // Form Experiment Variants
  formExperimentVariants: defineTable({
    organizationId: v.id("organizations"),
    experimentId: v.id("formExperiments"),
    formId: v.id("forms"),
    name: v.string(),
    variantKey: v.string(),
    trafficWeight: v.number(),
    views: v.number(),
    conversions: v.number(),
    isControl: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_experiment", ["experimentId"])
    .index("by_form", ["formId"])
    .index("by_organization", ["organizationId"]),

  // Webhooks
  webhooks: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    url: v.string(),
    events: v.array(v.string()),
    // Segredo LEGADO em texto (webhooks criados antes da rodada de segurança, 12/2026).
    // Novos e rotacionados usam `secretEncrypted` (AES-256-GCM, `lib/secretCrypto`);
    // a entrega lê `secretEncrypted` primeiro. Nunca volta ao cliente.
    secret: v.optional(v.string()),
    secretEncrypted: v.optional(v.string()),
    secretLast4: v.optional(v.string()),
    secretRotatedAt: v.optional(v.number()),
    // Rotação: o segredo anterior continua assinando (2ª assinatura `v1=`) até `previousSecretExpiresAt`.
    previousSecretEncrypted: v.optional(v.string()),
    previousSecretExpiresAt: v.optional(v.number()),
    isActive: v.boolean(),
    // Desativação automática por falhas seguidas (`lib/webhookDelivery.shouldAutoDisable`); reativar limpa.
    autoDisabledAt: v.optional(v.number()),
    autoDisabledReason: v.optional(v.string()),
    lastTriggered: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
    // Mascara telefone/e-mail dos eventos que os carregam (`piiFields` em `lib/webhookEvents.ts`) antes da
    // assinatura. Ausente = como sempre foi (dado completo); webhooks criados pela tela nascem com `true`.
    redactPii: v.optional(v.boolean()),
  }).index("by_organization", ["organizationId"]),

  // Feed de eventos para PUXAR (`GET /api/v1/events`, frente M): uma linha por evento emitido pela porta
  // `scheduleWebhookEvent`, SÓ nas orgs que ligaram o recurso (`eventFeedSettings`). `payload` já mascarado
  // (telefone/e-mail). Retenção de `EVENT_FEED_RETENTION_DAYS` com limpeza por cron em lotes. Fora do backup
  // (registro técnico), dentro da purga da org.
  eventFeed: defineTable({
    organizationId: v.id("organizations"),
    /** Mesmo id da entrega do webhook (`X-HNBCRM-Event-Id`). */
    eventId: v.string(),
    event: v.string(),
    payload: v.any(),
    createdAt: v.number(),
  })
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    .index("by_created", ["createdAt"]),

  // Liga/desliga o feed de eventos por org (1 linha, criada ao ligar pela tela; ausente = desligado). Tabela à parte
  // (não `organizations`): a porta de eventos lê isto em toda mutation que emite, e o doc da org é muito escrito.
  eventFeedSettings: defineTable({
    organizationId: v.id("organizations"),
    enabled: v.boolean(),
    updatedAt: v.number(),
    updatedBy: v.optional(v.id("teamMembers")),
  }).index("by_organization", ["organizationId"]),

  // Arrendamento da limpeza do feed (plataforma, sem org): 1 linha, `key` = "cleanup". Só a cadeia com o `token` atual
  // continua; o cron de hora em hora não abre uma segunda cadeia enquanto `leaseUntil` não vence.
  eventFeedMaintenance: defineTable({
    key: v.string(),
    token: v.string(),
    leaseUntil: v.number(),
  }).index("by_key", ["key"]),

  // Fila/histórico de entregas de webhook: uma linha por (evento, webhook) e por
  // reenvio/teste. Guarda só o resultado (status HTTP, duração, erro curto) —
  // nunca o corpo da resposta. Retenção 7 dias (cron). Fora do backup.
  webhookDeliveries: defineTable({
    organizationId: v.id("organizations"),
    webhookId: v.id("webhooks"),
    eventId: v.string(),
    event: v.string(),
    payloadId: v.id("webhookPayloads"),
    status: v.union(v.literal("pending"), v.literal("succeeded"), v.literal("failed"), v.literal("canceled")),
    attempt: v.number(),
    nextAttemptAt: v.number(),
    lastAttemptAt: v.optional(v.number()),
    httpStatus: v.optional(v.number()),
    durationMs: v.optional(v.number()),
    error: v.optional(v.string()),
    isTest: v.optional(v.boolean()),
    manual: v.optional(v.boolean()),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_webhook", ["webhookId"])
    .index("by_webhook_and_status_and_next_attempt", ["webhookId", "status", "nextAttemptAt"])
    .index("by_payload_and_status", ["payloadId", "status"])
    .index("by_organization", ["organizationId"]),

  // Corpo JSON de um evento (`{id, event, timestamp, data}`), compartilhado pelas
  // entregas do mesmo evento: é o que se reenvia nas tentativas e no "Reenviar".
  // Retenção 7 dias (cron). Fora do backup.
  webhookPayloads: defineTable({
    organizationId: v.id("organizations"),
    eventId: v.string(),
    event: v.string(),
    body: v.string(),
    // Corpo gravado com dados pessoais mascarados (`redactPii`). Ausente = completo (ou anterior a este campo): o
    // "Reenviar" recusa mandar corpo completo a webhook que hoje mascara.
    redacted: v.optional(v.boolean()),
    createdAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Agendamento do worker de entrega por webhook. É o que o ENFILEIRAMENTO lê, então
  // só é gravado quando o agendamento muda (nunca a cada lote). Tabela à parte: o doc
  // `webhooks` está no read set de toda mutation que emite evento.
  webhookDeliveryState: defineTable({
    organizationId: v.id("organizations"),
    webhookId: v.id("webhooks"),
    // Worker único por webhook: só o de `workerSeq` atual trabalha; `workerRunAt` = quando roda.
    workerSeq: v.number(),
    workerRunAt: v.optional(v.number()),
    // Job agendado do worker (cancelado ao reagendar para mais cedo).
    workerJobId: v.optional(v.id("_scheduled_functions")),
  })
    .index("by_webhook", ["webhookId"])
    .index("by_worker_run_at", ["workerRunAt"])
    .index("by_organization", ["organizationId"]),

  // Saúde da entrega por webhook: contadores gravados pelo worker a cada lote (o
  // enfileiramento NÃO lê esta tabela, então a escrita frequente não disputa com ele).
  webhookDeliveryHealth: defineTable({
    organizationId: v.id("organizations"),
    webhookId: v.id("webhooks"),
    consecutiveFailures: v.number(),
    failingSince: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastFailureAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    // A URL redireciona (307/308) para outra origem: aviso "atualize a URL" (só a origin).
    redirectOrigin: v.optional(v.string()),
  })
    .index("by_webhook", ["webhookId"])
    .index("by_organization", ["organizationId"]),

  // File Storage
  files: defineTable({
    organizationId: v.id("organizations"),
    storageId: v.string(),
    name: v.string(),
    mimeType: v.string(),
    size: v.number(),
    fileType: v.union(
      v.literal("message_attachment"),
      v.literal("contact_photo"),
      v.literal("member_avatar"),
      v.literal("lead_document"),
      v.literal("import_file"),
      v.literal("other"),
      // Anexo de chamado de suporte (`support.saveAttachment` / `supportAdmin.saveAttachment`).
      v.literal("support_attachment")
    ),

    // Relations (all optional, at most one set)
    messageId: v.optional(v.id("messages")),
    contactId: v.optional(v.id("contacts")),
    leadId: v.optional(v.id("leads")),
    teamMemberId: v.optional(v.id("teamMembers")),

    uploadedBy: v.optional(v.id("teamMembers")), // absent for inbound media sent by contacts
    metadata: v.optional(v.record(v.string(), v.any())),
    // v0.64: URL de origem de um arquivo baixado pela plataforma (ex.: flyer
    // que a IA envia a partir da agenda externa). Dedupe por org+URL: o mesmo
    // flyer vira UM blob, reaproveitado em cada envio.
    sourceUrl: v.optional(v.string()),
    // Dimensões em pixels (só imagens; já com a orientação EXIF aplicada):
    // a bolha do thread reserva o espaço antes de a imagem carregar
    // (`lib/imageSize.ts`). Ausente = imagem antiga ou formato não lido.
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_type", ["organizationId", "fileType"])
    .index("by_message", ["messageId"])
    .index("by_contact", ["contactId"])
    .index("by_lead", ["leadId"])
    .index("by_storage_id", ["storageId"])
    .index("by_organization_and_source_url", ["organizationId", "sourceUrl"])
    // Teto diário de uploads da quota: range createdAt > agora-24h, com take
    // limitado ao teto (perf Convex I/O, onda 2).
    .index("by_organization_and_created", ["organizationId", "createdAt"]),

  /**
   * Contador agregado de armazenamento por org (perf Convex I/O, onda 2): soma
   * de `files.size` e nº de linhas, mantido por `lib/storageUsage.ts` em todo
   * insert/delete de `files`. A quota lê 1 doc em vez de `.collect()` da org.
   * Ausente = não inicializado (a 1ª checagem de quota calcula e grava).
   * Recomputável: fora do backup; `files:internalRebuildStorageUsage` corrige.
   */
  orgStorageUsage: defineTable({
    organizationId: v.id("organizations"),
    bytes: v.number(),
    count: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  /**
   * Mídia de grupo que a política NÃO baixou (v0.62) — o suficiente para baixar
   * sob demanda depois. É SEGREDO: o descriptor do whatsmeow carrega o
   * `MediaKey` que decifra o blob na CDN, por isso fica CIFRADO
   * (`lib/secretCrypto`) numa tabela isolada — nunca em `messages` (v0.53) e
   * nunca no backup JSON (`EXCLUDED_BACKUP_TABLES`). Vive 14 dias: o cron
   * diário apaga a linha vencida e marca `mediaDeferred.expired` na mensagem;
   * o download bem-sucedido também apaga.
   */
  deferredGroupMedia: defineTable({
    organizationId: v.id("organizations"),
    messageId: v.id("messages"),
    channelConfigId: v.id("channelConfigs"),
    descriptorEncrypted: v.string(),
    kind: v.string(), // image | audio | video | document | sticker
    mimeType: v.optional(v.string()),
    filename: v.optional(v.string()),
    fileLength: v.optional(v.number()),
    expiresAt: v.number(),
    // Trava do download sob demanda: dois cliques simultâneos não podem gerar
    // dois arquivos. Vencida (action morreu no meio), o próximo clique reassume.
    claimedUntil: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_message", ["messageId"])
    .index("by_expires_at", ["expiresAt"]),

  // ── AI Agent Config: tabelas do runtime ──

  // Registro de operações de IA (LGPD art. 37) SEM transcrições/PII — só
  // tokens, custo, nomes de tools e ponteiros. A conversa em si já vive em
  // messages/copilotMessages; não duplicamos conteúdo aqui.
  agentRuns: defineTable({
    organizationId: v.id("organizations"),
    // Billing (B2): classe decidida no CLAIM (o commit usa esta, não reavalia). B2 grava só
    // "legacy" (org sem gate) ou "included" (gated); a classificação real vem no B6.
    billingClass: v.optional(attendanceBillingValidator),
    unitPriceBrlCents: v.optional(v.number()),
    // Atendente: o teamMember IA. Copiloto: o teamMember HUMANO que comandou.
    // Opcional desde a tradução automática (D7): a run de `kind:"translation"`
    // de uma inbound não tem dono (org sem atendente IA) — fica a conversa.
    memberId: v.optional(v.id("teamMembers")),
    kind: v.union(
      v.literal("copilot"),
      // Copiloto no Telegram (F3): mesmo loop, superfície e produto próprios.
      v.literal("telegram_copilot"),
      v.literal("attendant"),
      v.literal("simulator"),
      // Passe de visão (convex/vision.ts): 1 chamada por IMAGEM, não por turno.
      v.literal("vision"),
      // Geração da "mensagem do dia" de uma publicação programada em grupo.
      v.literal("group_post"),
      // F4 — turno do agente DENTRO de um grupo (respondeu a uma menção).
      v.literal("group_reply"),
      // F4 — classificação barata de oportunidade num lote de mensagens.
      v.literal("group_radar"),
      // F4 — resumo/digest de um grupo (sob demanda ou diário).
      v.literal("group_summary"),
      // Rascunho de Atendente IA gerado no onboarding (fv2-18): não persiste nada.
      v.literal("attendant_draft"),
      // Tradução automática (F1): 1 chamada ao LLM por mensagem traduzida.
      v.literal("translation"),
      // Onboarding conversacional v2 (P2.4): custo de aquisição medido à parte.
      v.literal("onboarding"),
      // P4.1: síntese de voz da resposta em áudio do atendente (1 por áudio).
      v.literal("tts"),
      // Agenda v2 (C1): segunda leitura (classificador) da confirmação que o humano mandou.
      v.literal("sched_interpret"),
      // Agenda v2 (D3): juiz de afirmação (segunda camada do guard; extrai o que a resposta da IA afirma).
      v.literal("sched_claim_judge"),
      // Catálogo: sugestão de perfil dos produtos ("Gerar perfil com IA"); não grava nada.
      v.literal("catalog_profile")
    ),
    status: v.union(
      v.literal("running"),
      v.literal("done"),
      v.literal("error"),
      v.literal("aborted")
    ),
    conversationId: v.optional(v.id("conversations")),
    leadId: v.optional(v.id("leads")),
    triggerMessageId: v.optional(v.id("messages")),
    threadId: v.optional(v.id("copilotThreads")),
    // Run iniciada por humano (coach/return_to_ai): fica FORA das métricas de
    // aceitação — rascunho ditado pelo time não mede "a IA sozinha acerta?".
    humanInitiated: v.optional(v.boolean()),
    // Turno PROATIVO (follow-up agendado pela própria IA): também fica fora do
    // gate do autopilot. Um rascunho de follow-up descartado ("não era para
    // mandar nada") não é rejeição do atendente — contá-lo derrubaria a taxa.
    proactive: v.optional(v.boolean()),
    // Turno de "Só classificar" (`agentProfile.mode:"classify"`): sem resposta, sem rascunho,
    // só tools de classificação. Fora das métricas de aceitação do autopilot.
    classify: v.optional(v.boolean()),
    // Telemetria da espera de mídia (11/12/2026): nº de mensagens do cliente dos
    // últimos 15 min que entraram no snapshot sem leitura (áudio sem transcrição,
    // imagem sem descrição com visão ligada). Gravado só quando > 0; nunca texto.
    mediaMissing: v.optional(v.number()),
    provider: v.optional(v.string()), // provider efetivo (ex. "opencode-go")
    model: v.optional(v.string()), // id canônico do modelo
    requestCount: v.number(), // nº de chamadas /chat/completions na run
    toolCallNames: v.optional(v.array(v.string())), // só NOMES — nunca argumentos
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    cachedPromptTokens: v.optional(v.number()),
    costUsdEstimate: v.optional(v.number()),
    // v0.69: parte do custo saiu do preço CONSERVADOR (modelo sem preço na
    // tabela e sem `usage.cost` do provedor) — superestimado de propósito.
    costEstimated: v.optional(v.boolean()),
    confidence: v.optional(v.number()),
    // Erro SANITIZADO (lib/llm/sanitize) — nunca contém keys/headers.
    error: v.optional(v.string()),
    resultMessageId: v.optional(v.id("messages")),
    // Catálogo: valores que o servidor escreveu na resposta, ou por que ela foi barrada.
    catalogUsed: v.optional(v.array(catalogUsageValidator)),
    catalogBlocked: v.optional(v.string()),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_organization_and_started", ["organizationId", "startedAt"])
    .index("by_conversation", ["conversationId"])
    .index("by_organization_and_kind_and_started", ["organizationId", "kind", "startedAt"])
    // Retenção (fase 4a): runs terminais antigas, deployment-wide.
    .index("by_status_and_started", ["status", "startedAt"]),

  // Contador MENSAL de uso de IA por org (v0.69, T04). Incrementado na MESMA
  // transação de `agentRuns.internalFinishRun` (custo/runs/tokens, por kind) e
  // do claim do atendente (`conversations` distintas). O gate do teto e o
  // painel de uso leem 1 documento em vez de varrer `agentRuns` do mês.
  // `warnedAt`/`reachedAt` garantem os avisos 1×/mês. Mês = "AAAA-MM" em UTC.
  aiUsageMonthly: defineTable({
    organizationId: v.id("organizations"),
    month: v.string(),
    costUsdMicros: v.number(),
    runs: v.number(),
    // Runs com custo pelo preço conservador (modelo sem preço conhecido).
    estimatedRuns: v.optional(v.number()),
    // Conversas DISTINTAS atendidas pelo atendente 1 a 1 no mês
    // (`monthlyConversationBudget`).
    conversations: v.optional(v.number()),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    cachedPromptTokens: v.optional(v.number()),
    byKind: v.record(v.string(), v.object({ runs: v.number(), costUsdMicros: v.number() })),
    warnedAt: v.optional(v.number()),
    reachedAt: v.optional(v.number()),
    // Billing (B2): `conversations` fica CONGELADO com o que o código antigo contou (claim);
    // os atendimentos novos (por contato) e as classes vivem em `orgUsageMonthly`, doc que
    // `recordRunUsage` não toca (os commits do atendente não disputam o OCC com `finishRun`).
    updatedAt: v.number(),
  }).index("by_organization_and_month", ["organizationId", "month"]),

  // Billing (B1): dados comerciais (1 por org). PII (documento, e-mail) e ids de
  // provedor NUNCA vão para `organizations`. Só o servidor lê; só a porta
  // `applySubscriptionChange` escreve. Valores em centavos inteiros.
  orgSubscriptions: defineTable({
    organizationId: v.id("organizations"),
    billingCycle: v.optional(v.union(v.literal("monthly"), v.literal("yearly"), v.literal("quarterly"))),
    basePriceCents: v.optional(v.number()),
    priceLockedUntil: v.optional(v.number()),
    discount: v.optional(
      v.object({
        kind: v.union(v.literal("founder"), v.literal("ambassador_referral"), v.literal("commercial")),
        pct: v.number(),
        until: v.optional(v.number()),
      })
    ),
    addons: v.optional(
      v.object({
        extraChannels: v.optional(v.number()),
        groupsAddon: v.optional(v.boolean()),
        units: v.optional(v.number()),
      })
    ),
    overageUnitPriceCents: v.optional(v.number()),
    paymentStatus: v.optional(v.union(v.literal("ok"), v.literal("pending"), v.literal("overdue"))),
    graceUntil: v.optional(v.number()),
    billingProvider: v.optional(v.union(v.literal("manual"), v.literal("asaas"))),
    providerCustomerId: v.optional(v.string()),
    providerSubscriptionId: v.optional(v.string()),
    pendingPlanChange: v.optional(
      v.object({
        plan: v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa")),
        at: v.number(),
      })
    ),
    billingEmail: v.optional(v.string()),
    billingDocument: v.optional(v.string()),
    legacyNoticeAt: v.optional(v.number()),
    legacyUntil: v.optional(v.number()),
    trialUsedByUserId: v.optional(v.id("users")),
    currentPeriodStart: v.optional(v.number()),
    currentPeriodEnd: v.optional(v.number()),
    // Checkout (Asaas): razão social do tomador da NFS-e e carimbo anti duplo clique (60 s).
    billingName: v.optional(v.string()),
    checkoutStartedAt: v.optional(v.number()),
    // Ciclo de vida self-service: valor de CADA cobrança da assinatura atual (centavos), fim do
    // cancelamento agendado, troca (downgrade) agendada, reembolso já feito e a assinatura nova de
    // um upgrade aguardando o 1º pagamento (a antiga só cai quando ele confirmar).
    chargeCents: v.optional(v.number()),
    cancelAt: v.optional(v.number()),
    scheduledChange: v.optional(
      v.object({
        plan: v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa")),
        cycle: v.union(v.literal("monthly"), v.literal("yearly")),
        effectiveAt: v.number(),
        chargeCents: v.number(),
        groupsAddon: v.optional(v.boolean()),
        // Canais extras (C1): redução vale no próximo ciclo, como o downgrade (ausente = mantém).
        extraChannels: v.optional(v.number()),
      })
    ),
    refundedAt: v.optional(v.number()),
    // Aviso "cobranca a caminho" ja enviado para este `currentPeriodEnd` (carimbo do cron, 1x por ciclo).
    chargeNoticeFor: v.optional(v.number()),
    // Assinatura apagada no Asaas (cancelamento/reembolso): o id sai de `providerSubscriptionId` e fica
    // aqui só para casar um webhook tardio (ex.: PAYMENT_REFUNDED).
    lastProviderSubscriptionId: v.optional(v.string()),
    // Painel /admin: instante em que `platformAdmin.setVip` DESVINCULOU a assinatura viva do gateway sem
    // cancelá-la no Asaas (o id foi para `lastProviderSubscriptionId`). A purga recusa enquanto existir.
    detachedByVipAt: v.optional(v.number()),
    pendingUpgrade: v.optional(
      v.object({
        subscriptionId: v.string(),
        plan: v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa")),
        cycle: v.union(v.literal("monthly"), v.literal("yearly")),
        groupsAddon: v.boolean(),
        monthlyCents: v.number(),
        chargeCents: v.number(),
        at: v.number(),
        // Cartão recorrente (PR 3): `switch` = fatura -> cartão ou troca de cartão (mesmo plano); ausente =
        // upgrade por fatura (como antes). `customerId` = cliente que o Asaas criou no checkout.
        kind: v.optional(v.union(v.literal("upgrade"), v.literal("switch"))),
        customerId: v.optional(v.string()),
        cardBrand: v.optional(v.string()),
        cardLast4: v.optional(v.string()),
      })
    ),
    // Cartão recorrente (PR 3): espelho de `pendingUpgrade.subscriptionId` para o índice (o webhook da
    // assinatura nova do cartão pode não trazer `externalReference`). Sempre conferido contra `pendingUpgrade`.
    pendingUpgradeSubscriptionId: v.optional(v.string()),
    // Cartão recorrente (PR 2, checkout hospedado do Asaas). `paymentMethod` ausente = fatura; gravado
    // no vínculo a partir da RELEITURA da assinatura. `pendingCheckout` existe só entre criar o checkout
    // e vincular/expirar (a URL nunca é gravada); `pendingCheckoutId` espelha o id para o índice.
    // `cardIssue`: cobrança recusada (só o webhook escreve). Bandeira e final só para exibir.
    paymentMethod: v.optional(v.union(v.literal("card"), v.literal("invoice"))),
    pendingCheckout: v.optional(
      v.object({
        checkoutId: v.string(),
        kind: v.union(v.literal("new"), v.literal("switch"), v.literal("upgrade"), v.literal("reactivate")),
        plan: v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa")),
        cycle: v.union(v.literal("monthly"), v.literal("yearly")),
        groupsAddon: v.boolean(),
        monthlyCents: v.number(),
        valueCents: v.number(),
        nextDueDate: v.string(),
        nonce: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
        lastConfirmAt: v.optional(v.number()),
      })
    ),
    pendingCheckoutId: v.optional(v.string()),
    cardIssue: v.optional(v.object({ paymentId: v.string(), at: v.number() })),
    cardBrand: v.optional(v.string()),
    cardLast4: v.optional(v.string()),
    // Celular do tomador (P1, checkout pré-preenchido). PII: nunca em log, audit, visão ou relatório.
    billingPhone: v.optional(v.string()),
    // Upgrade justo (U1/U2/C1): cobrança avulsa do pró-rata na MESMA assinatura. Gravada ANTES de chamar o
    // Asaas (idempotência: `ref` = `externalReference` `upg:<org>:<nonce>`). O plano só troca com o
    // pagamento relido CONFIRMED/RECEIVED; depois o PUT de valor (`updatePendingPayments: true`).
    // `pendingAdjustmentRef` espelha `ref` para o índice (o webhook da cobrança avulsa não tem assinatura).
    pendingAdjustment: v.optional(
      v.object({
        ref: v.string(),
        method: v.union(v.literal("card"), v.literal("invoice")),
        plan: v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa")),
        cycle: v.union(v.literal("monthly"), v.literal("yearly")),
        groupsAddon: v.boolean(),
        extraChannels: v.number(),
        monthlyCents: v.number(),
        chargeCents: v.number(),
        amountCents: v.number(),
        daysLeft: v.number(),
        cycleDays: v.number(),
        createdAt: v.number(),
        paymentId: v.optional(v.string()),
        paidAt: v.optional(v.number()),
      })
    ),
    pendingAdjustmentRef: v.optional(v.string()),
    /**
     * Reembolso dos 7 dias abortado porque o estorno de uma cobrança do ajuste falhou (nada foi cancelado).
     * Só ids do Asaas; aparece no `internalBillingReport` até um reembolso concluir.
     */
    adjustmentRefundIssue: v.optional(v.object({ at: v.number(), paymentIds: v.array(v.string()) })),
    // Endereço de cobrança (T3): gravado pelo checkout de cartão; troca de cartão e reativação reusam.
    billingAddress: v.optional(billingAddressValidator),
    // "Pago até" manual: plano pago POR FORA da assinatura do Asaas (`lib/manualPaid.ts`). Só avisa o dono,
    // nunca muda status/acesso nem aparece para o cliente. Escritor: `opsBilling.internalSetManualPaidUntil`
    // (o cron só carimba `notified`). `endedSubscriptionId`: a assinatura que a op releu como apagada.
    manualPaid: v.optional(
      v.object({
        until: v.number(),
        amountCents: v.optional(v.number()),
        note: v.optional(v.string()),
        setAt: v.number(),
        endedSubscriptionId: v.optional(v.string()),
        notified: v.optional(
          v.object({ mark: v.union(v.literal("d30"), v.literal("d7"), v.literal("due"), v.literal("overdue")), at: v.number() })
        ),
      })
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_provider_subscription", ["providerSubscriptionId"])
    // webhook tardio de assinatura apagada (cancelamento do app ou desvinculada pelo VIP): `viaLast`
    .index("by_last_provider_subscription", ["lastProviderSubscriptionId"])
    .index("by_payment_status", ["paymentStatus"])
    .index("by_pending_checkout_id", ["pendingCheckoutId"])
    .index("by_pending_upgrade_subscription", ["pendingUpgradeSubscriptionId"])
    .index("by_pending_adjustment_ref", ["pendingAdjustmentRef"])
    .index("by_manual_paid_until", ["manualPaid.until"]),

  // Cobrança (Asaas): uma linha por fatura, manual ou do gateway. Valores em centavos inteiros;
  // `dueDate` em ms (meia-noite UTC do dia de vencimento). Sem PII: o link da fatura é do Asaas.
  // Escrita só por `billingAsaas.ts` (webhook/checkout) e pelas ops de `opsBilling.ts`.
  billingInvoices: defineTable({
    organizationId: v.id("organizations"),
    source: v.union(v.literal("manual"), v.literal("asaas")),
    kind: v.union(
      v.literal("subscription"),
      v.literal("overage"),
      v.literal("credit_pack"),
      v.literal("setup"),
      v.literal("addon_proration"),
      v.literal("other")
    ),
    periodKey: v.optional(v.string()),
    description: v.string(),
    amountCents: v.number(),
    discountCents: v.optional(v.number()),
    dueDate: v.number(),
    status: v.union(
      v.literal("pending"),
      v.literal("paid"),
      v.literal("overdue"),
      v.literal("canceled"),
      v.literal("refunded")
    ),
    paidAt: v.optional(v.number()),
    // 1º instante em que a fatura foi vista `refunded` (painel /admin: o estorno conta uma vez só).
    refundedAt: v.optional(v.number()),
    paymentMethod: v.optional(v.union(v.literal("pix"), v.literal("boleto"), v.literal("card"), v.literal("transfer"))),
    providerPaymentId: v.optional(v.string()),
    // Assinatura do provedor que gerou a fatura: cancelar a assinatura cancela as faturas abertas dela.
    providerSubscriptionId: v.optional(v.string()),
    invoiceUrl: v.optional(v.string()),
    nfseNumber: v.optional(v.string()),
    nfseUrl: v.optional(v.string()),
    createdBy: v.union(v.literal("ops"), v.literal("system")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization_and_due_date", ["organizationId", "dueDate"])
    .index("by_provider_payment_id", ["providerPaymentId"])
    .index("by_status", ["status"]) // painel /admin: pagamentos de todas as orgs por status, mais novos primeiro
    // painel /admin: filtro por forma de pagamento (com ou sem status) e "pagos mais recentemente"
    .index("by_payment_method", ["paymentMethod"])
    .index("by_status_and_payment_method", ["status", "paymentMethod"])
    .index("by_status_and_paid_at", ["status", "paidAt"]),

  // Cobrança (Asaas): eventos de webhook recebidos, dedupe por `eventId`. Nasce SEM org (é
  // ingestão da plataforma, como `metaDeletionRequests`): `organizationId` é preenchido ao
  // resolver o pagamento. Nenhuma query pública lê esta tabela. Sem corpo do evento (tem PII).
  billingWebhookEvents: defineTable({
    provider: v.literal("asaas"),
    eventId: v.string(),
    event: v.string(),
    providerPaymentId: v.optional(v.string()),
    providerSubscriptionId: v.optional(v.string()),
    organizationId: v.optional(v.id("organizations")),
    receivedAt: v.number(),
    processedAt: v.optional(v.number()),
    status: v.union(v.literal("pending"), v.literal("processed"), v.literal("ignored"), v.literal("failed")),
    attempts: v.number(),
    error: v.optional(v.string()),
    // Cartão recorrente (PR 2): `checkout.id` dos eventos CHECKOUT_* ou `checkoutSession` do pagamento/
    // assinatura. Só chave de busca: o vínculo sempre relê a assinatura na API.
    providerCheckoutId: v.optional(v.string()),
  })
    .index("by_event_id", ["eventId"])
    .index("by_status_and_received_at", ["status", "receivedAt"])
    .index("by_provider_checkout", ["providerCheckoutId"]),

  // 7b: aceite dos Termos de Uso. APPEND-ONLY (só insert, nenhuma função atualiza ou apaga):
  // é a prova do consentimento. `organizationId` só quando o aceite aconteceu ao criar a org.
  termsAcceptances: defineTable({
    userId: v.id("users"),
    organizationId: v.optional(v.id("organizations")),
    version: v.string(), // `TERMS_VERSION` (convex/lib/terms.ts)
    acceptedAt: v.number(),
    userAgent: v.optional(v.string()),
  })
    .index("by_user", ["userId"])
    .index("by_user_and_version", ["userId", "version"]),

  // B7a: 1 teste por usuário. Uma linha por criação de org em teste; a 2ª org do mesmo usuário
  // herda o `endsAt` do 1º grant (não ganha 30 dias novos). Não é purgada com a org (é o
  // registro anti-abuso); não entra no backup (userId).
  trialGrants: defineTable({
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    startedAt: v.number(),
    endsAt: v.number(),
  }).index("by_user", ["userId"]),

  // Billing (B1): pacotes pré-pagos (R$ 390 = 1.000 atendimentos, 12 meses), FIFO por
  // `expiresAt`. B1 só tem o writer de ops (`internalGrantCredits`); consumo vem no B6.
  usageCredits: defineTable({
    organizationId: v.id("organizations"),
    kind: v.literal("ai_attendances"),
    granted: v.number(),
    consumed: v.number(),
    expiresAt: v.number(),
    source: v.union(v.literal("pack"), v.literal("courtesy"), v.literal("migration")),
    createdAt: v.number(),
    createdBy: v.optional(v.string()),
  }).index("by_organization_and_expires", ["organizationId", "expiresAt"]),

  // Billing (B2): livro de atendimentos IA, 1 linha por (org, mês, contato). Dedupe exata
  // de "contato distinto" e extrato da fatura. Só `lib/attendanceLedger.recordAttendance` insere.
  aiAttendances: defineTable({
    organizationId: v.id("organizations"),
    month: v.string(), // "AAAA-MM" UTC (mesma régua do aiUsageMonthly)
    contactKey: v.string(), // String(lead.contactId ?? lead._id)
    conversationId: v.id("conversations"), // a 1ª conversa que gerou o atendimento
    firstAt: v.number(),
    billing: attendanceBillingValidator,
    // Quem pediu o turno que gerou o atendimento: `ai` (cliente escreveu / follow-up) ou
    // `human_request` (coach, devolver à IA, "pedir rascunho"). Alimenta a regra D14 (B6).
    origin: v.optional(v.union(v.literal("ai"), v.literal("human_request"))),
    creditId: v.optional(v.id("usageCredits")),
    unitPriceBrlCents: v.optional(v.number()),
  })
    .index("by_organization_and_month_and_contact", ["organizationId", "month", "contactKey"])
    .index("by_organization_and_month_and_billing", ["organizationId", "month", "billing"])
    // Extrato em ordem cronológica (sem filtro de classe).
    .index("by_organization_and_month_and_firstAt", ["organizationId", "month", "firstAt"]),

  // Billing (B2): medidores que não são de IA (separado de `aiUsageMonthly`, patchado por
  // run: o tick de campanha não disputa o mesmo doc no OCC). Só `lib/usageMeter` escreve.
  orgUsageMonthly: defineTable({
    organizationId: v.id("organizations"),
    month: v.string(),
    campaignSends: v.number(),
    campaignWarnedAt: v.optional(v.number()),
    campaignReachedAt: v.optional(v.number()),
    // Atendimentos IA do mês (contatos distintos, `recordAttendance` live) e classes. O total
    // que o teto `monthlyConversationBudget` e o painel usam é
    // `aiUsageMonthly.conversations + aiAttendances` (o primeiro está congelado).
    aiAttendances: v.optional(v.number()),
    attendancesIncluded: v.optional(v.number()),
    attendancesCredit: v.optional(v.number()),
    attendancesOverage: v.optional(v.number()),
    attendancesSuggestOnly: v.optional(v.number()),
    overageBrlCents: v.optional(v.number()),
    // Avisos de FRANQUIA (separados de warnedAt/reachedAt do spendCap em aiUsageMonthly).
    planWarnedAt: v.optional(v.number()),
    planReachedAt: v.optional(v.number()),
    overageCapReachedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_organization_and_month", ["organizationId", "month"]),

  // Fila de respostas do atendente. O gatilho de ingest ENFILEIRA aqui (nunca
  // runAfter(0) direto na inferência) — pacing por-org + debounce + backoff.
  aiReplyQueue: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    triggerMessageId: v.id("messages"),
    agentMemberId: v.id("teamMembers"),
    status: v.union(
      v.literal("pending"),
      v.literal("processing"),
      v.literal("done"),
      v.literal("skipped"),
      v.literal("failed")
    ),
    attempts: v.number(),
    nextAttemptAt: v.number(), // slot de pacing/backoff (debounce incluído)
    // Teto da espera por ENRIQUECIMENTO DE MÍDIA (transcrição de áudio, passe
    // de visão, download em voo): setado no 1º requeue; estourado, a run
    // acontece com o marcador de indisponível. Desde 11/12/2026 o claim do 1:1
    // usa prazo por mensagem (`mediaWaitDeadline`) e não lê nem grava este
    // campo; só o agente de grupo ainda o usa.
    mediaWaitUntil: v.optional(v.number()),
    // LEGADO — teto da espera só de áudio, anterior ao mediaWaitUntil acima.
    // Nenhum código lê mais; fica no schema porque há documentos com ele.
    transcriptWaitUntil: v.optional(v.number()),
    // Uma única mensagem de fallback por item em instabilidade (flag anti-spam).
    fallbackSentAt: v.optional(v.number()),
    // ── Loop de coaching (P2): itens INICIADOS POR HUMANO ──
    // `origin` ausente = fluxo normal (inbound do cliente). "coach" = humano
    // pediu/regenerou um rascunho (commit SEMPRE como sugestão); "return_to_ai"
    // = devolução da conversa à IA (respeita o modo do perfil). A instrução vive
    // no ITEM (contrato da run) e é copiada ao metadata do rascunho no commit.
    // "group_mention" (F4) = turno do AGENTE DE GRUPO: outro produto, outro
    // prompt, outras tools e tetos próprios do grupo. Compartilha a fila só
    // pelo que ela já resolve (debounce, coalescing, backoff).
    // "follow_up" (v0.60) = turno PROATIVO no vencimento de um follow-up que a
    // própria IA agendou: nenhum inbound novo o disparou, e por isso ele PERDE
    // para qualquer turno reativo/instruído (o coalescing devolve o follow-up
    // para `scheduled`).
    origin: v.optional(
      v.union(
        v.literal("coach"),
        v.literal("return_to_ai"),
        v.literal("group_mention"),
        v.literal("follow_up")
      )
    ),
    // Follow-up que originou este item (só com origin "follow_up").
    followUpId: v.optional(v.id("aiFollowUps")),
    instruction: v.optional(v.string()),
    instructedBy: v.optional(v.id("teamMembers")),
    // F3 (D23): pedido feito pelo bot do Telegram (instruir/regenerar). Copiado
    // para `metadata.aiDraft.requestedVia`; só rascunhos assim podem ter a
    // contagem regressiva do modo automático.
    requestedVia: v.optional(v.union(v.literal("telegram"), v.literal("telegram_auto"))),
    // Rascunho que esta run substitui (regeneração) — vira status "revised".
    sourceDraftId: v.optional(v.id("messages")),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_conversation_and_status", ["conversationId", "status"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_status_and_next_attempt", ["status", "nextAttemptAt"])
    // Retenção (fase 4a): itens terminais sem movimento há N dias.
    .index("by_status_and_updated", ["status", "updatedAt"]),

  /**
   * Follow-ups que o ATENDENTE executa sozinho no vencimento (v0.60).
   *
   * O estado de EXECUÇÃO mora aqui; a TAREFA (`tasks`) continua sendo a vitrine
   * — é o que o humano vê, edita e remarca. Não virou campo em `tasks` porque
   * `tasks.ts` tem oito escritores de prazo/estado, `processRecurringTasks`
   * copia campos explicitamente (um campo novo não iria para a próxima
   * ocorrência), o watchdog precisa de um índice por status+prazo que `tasks`
   * não tem, e a NOTA da IA é texto influenciado pelo cliente — não pode se
   * misturar a `tasks.description`, que é confiável por ser escrita por humano.
   *
   * `tasks.dueDate` é a fonte do "quando"; `dueAt` o espelha, e
   * `syncFollowUpForTask` (lib/followUpOps.ts) mantém os dois casados.
   */
  aiFollowUps: defineTable({
    organizationId: v.id("organizations"),
    taskId: v.id("tasks"),
    conversationId: v.id("conversations"),
    leadId: v.id("leads"),
    contactId: v.optional(v.id("contacts")),
    agentMemberId: v.id("teamMembers"),
    status: v.union(
      v.literal("scheduled"), // armado, esperando o prazo
      v.literal("queued"), // turno na fila do atendente
      v.literal("drafted"), // rascunho no inbox aguardando um humano
      v.literal("done"), // mensagem entregue (ou rascunho aceito)
      v.literal("not_needed"), // a IA releu a conversa e concluiu que não precisa
      v.literal("needs_human"), // não deu — a tarefa volta a ser de gente
      v.literal("canceled")
    ),
    dueAt: v.number(),
    /** Nota da IA para o "eu do futuro" — saneada (lib/followUpNote.ts). */
    note: v.optional(v.string()),
    /** Follow-ups SEGUIDOS sem nenhum inbound do cliente (anti-insistência). */
    chainIndex: v.number(),
    /** Adiamentos por fila ocupada / sessão instável (teto 3). */
    deferrals: v.number(),
    /** Agendamento em voo do `fire`, para cancelar ao remarcar. */
    schedulerFnId: v.optional(v.string()),
    /**
     * Instante para o qual o follow-up está armado AGORA (já com jitter).
     *
     * Existe por causa do job ZUMBI: "Executar agora" consome o follow-up sem
     * cancelar o `runAt` do prazo original, e se o turno abortar e a IA
     * remarcar para depois, aquele job acordaria ANTES da nova data e mandaria
     * a mensagem dias antes do combinado. `dueAt` não serve de referência
     * porque os re-armes por adiamento (fila ocupada, janela, teto diário) não
     * movem o prazo da tarefa — só este campo.
     */
    nextFireAt: v.optional(v.number()),
    firedAt: v.optional(v.number()),
    resultMessageId: v.optional(v.id("messages")),
    draftMessageId: v.optional(v.id("messages")),
    queueItemId: v.optional(v.id("aiReplyQueue")),
    /** Motivo legível do desfecho (aparece na tarefa e na notificação). */
    reason: v.optional(v.string()),
    /**
     * Código ESTÁVEL do motivo (`FOLLOW_UP_REASON_CODES` em lib/followUpOps).
     * A UI tem o mapa dela; `reason` continua sendo a frase pronta para quem
     * lê o doc cru (comentário na tarefa, REST). Ausente quando o motivo foi
     * escrito à mão (ex.: "execução automática desligada por Fulano").
     */
    reasonCode: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    // Watchdog: DEPLOYMENT-WIDE de propósito (como `groupPosts.by_status_and_next_run`)
    // — a pergunta é "que follow-up perdeu o agendamento?", sem org.
    .index("by_status_and_due", ["status", "dueAt"])
    .index("by_conversation_and_status", ["conversationId", "status"])
    .index("by_task", ["taskId"])
    .index("by_organization_and_status", ["organizationId", "status"]),

  // Cursor de pacing de inferência por org (espelha o nextDispatchAt do WhatsApp,
  // mas em doc próprio para não contender no doc da organização).
  aiPacing: defineTable({
    organizationId: v.id("organizations"),
    nextInferenceAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Cursor de pacing de envio por NÚMERO WhatsApp (anti-burst, P2 v4.1). Doc
  // próprio (não um campo em channelConfigs) de propósito: um cursor quente no
  // doc do config re-executaria as queries da UI de Canais a cada envio e
  // ampliaria o conflito OCC de todo sendMessage.
  // ── Campanhas de WhatsApp (disparo em massa) — docs/CAMPANHAS-WHATSAPP-PLAN.md ──
  campaigns: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    description: v.optional(v.string()),
    status: campaignStatusValidator,
    channelConfigId: v.id("channelConfigs"),
    provider: v.union(v.literal("meta"), v.literal("bridge")), // denormalizado do canal
    content: v.object({
      kind: v.union(v.literal("text"), v.literal("template")),
      // texto/mídia (bridge, ou Meta dentro da janela de 24h). Várias variantes
      // = rotação anti-repetição; spintax {a|b} e {{vars}} dentro do texto.
      variants: v.array(campaignVariantValidator),
      contentType: v.optional(
        v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio"))
      ),
      template: v.optional(
        v.object({
          name: v.string(),
          language: v.string(),
          category: v.optional(v.string()),
          headerFileId: v.optional(v.id("files")),
          headerFormat: v.optional(v.string()), // IMAGE | VIDEO | DOCUMENT | TEXT
          bodyParams: v.optional(v.array(campaignTemplateParamValidator)),
          headerParams: v.optional(v.array(campaignTemplateParamValidator)),
          buttonParams: v.optional(v.array(campaignTemplateParamValidator)),
          bodyText: v.optional(v.string()), // cópia do body p/ preview e histórico
        })
      ),
    }),
    audience: v.object({
      // v0.57 (F5): "groups" = o destinatário é a SALA (1 por JID); "group_members"
      // = disparo 1 a 1 para os participantes das salas escolhidas (D15).
      source: v.union(
        v.literal("segment"),
        v.literal("import"),
        v.literal("manual"),
        v.literal("groups"),
        v.literal("group_members")
      ),
      filters: v.optional(campaignAudienceFiltersValidator),
      // Grupos escolhidos (groups/group_members). No público `manual` vindo da
      // seleção de membros carrega SÓ a origem, para o relatório por grupo.
      groupChatIds: v.optional(v.array(v.id("groupChats"))),
      memberFilters: v.optional(campaignMemberFiltersValidator),
      importFileId: v.optional(v.id("files")),
      // Onde criar o lead de um número NOVO (ausente = board default, 1º estágio)
      targetBoardId: v.optional(v.id("boards")),
      targetStageId: v.optional(v.id("stages")),
      targetTags: v.optional(v.array(v.string())),
      snapshotAt: v.optional(v.number()),
      total: v.optional(v.number()),
    }),
    schedule: campaignScheduleValidator,
    pacing: campaignPacingValidator,
    safeMode: v.boolean(), // false = override até o teto duro (exige "ENTENDO")
    overrideAck: v.optional(campaignAckValidator),
    safety: v.object({
      consentAck: v.optional(campaignAckValidator), // base legal para contatar a lista
      bridgeRiskAck: v.optional(campaignAckValidator), // API não-oficial pode banir
      newNumberRiskAck: v.optional(campaignAckValidator), // bridge lançado com número de < 3 dias (aviso, não trava)
      // D15: mensagem privada a quem não iniciou a conversa (membros de grupo)
      groupMembersDmAck: v.optional(campaignAckValidator),
      checkNumbersFirst: v.boolean(), // bridge: /user/check antes de enviar
      allowLinks: v.optional(v.boolean()), // bridge: permite link no 1º contato (default false)
      stopOnReplyRateBelow: v.optional(v.number()), // 0-1; ausente = desligado
      stopOnDeliveryRateBelow: v.optional(v.number()),
      minSampleForKillSwitch: v.optional(v.number()),
      maxConsecutiveFailures: v.optional(v.number()),
    }),
    stats: v.object({
      total: v.number(),
      pending: v.number(),
      queued: v.number(),
      sent: v.number(),
      delivered: v.number(),
      read: v.number(),
      replied: v.number(),
      failed: v.number(),
      skipped: v.number(),
      optedOut: v.number(),
      consecutiveFailures: v.number(),
      estimatedCostUsd: v.optional(v.number()),
      // Contador POR GRUPO DE ORIGEM (F5): é o teto de N membros/dia por grupo,
      // que o `capsExceeded` do canal não enxerga. Chave = Id<"groupChats">.
      // A quebra completa do relatório (entregues/lidas/respostas por grupo) é
      // calculada varrendo `campaignRecipients` — aqui fica só o que o worker
      // precisa ler a cada envio.
      byGroup: v.optional(
        v.record(
          v.string(),
          v.object({
            sent: v.number(),
            sentToday: v.number(),
            sentTodayKey: v.string(), // dia UTC, mesma convenção de channelPacing
          })
        )
      ),
    }),
    // Timeline de eventos da campanha (lançada, pausada, retomada…). Cap 100.
    timeline: v.optional(
      v.array(
        v.object({
          at: v.number(),
          kind: v.string(),
          detail: v.optional(v.string()),
          actorId: v.optional(v.id("teamMembers")),
        })
      )
    ),
    pausedReason: v.optional(v.string()),
    // Billing B6: motivo estruturado da pausa automatica ("plan_quota" = franquia de envios;
    // a retomada do dia 1 so mexe neste codigo).
    pauseCode: v.optional(campaignPauseCodeValidator),
    // Quando a pausa atual comecou (a retomada de `plan_quota` compara com o mes; `updatedAt`
    // muda a cada tick/edicao e nao serve).
    pausedAt: v.optional(v.number()),
    pausedBy: v.optional(v.id("teamMembers")),
    lastError: v.optional(v.string()),
    tierAtLaunch: v.optional(v.string()),
    templateQualityAtLaunch: v.optional(v.string()),
    // Estado do worker
    schedulerFnId: v.optional(v.string()),
    nextTickAt: v.optional(v.number()),
    tickToken: v.optional(v.string()), // idempotência: tick com token diferente sai
    batchSentSinceLastPause: v.optional(v.number()),
    // Legado (deslocamento): não é mais escrito com valor; fica no schema porque
    // DEV e PROD precisam aceitar os documentos antigos.
    snapshotOffset: v.optional(v.number()),
    // Snapshot do segmento em lotes: cursor do `.paginate()` no índice de leads.
    snapshotCursor: v.optional(v.string()),
    createdBy: v.id("teamMembers"),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_status_and_pause_code", ["status", "pauseCode"])
    .index("by_channel_config", ["channelConfigId"]),

  // Destinatários materializados no lançamento (snapshot). Um por telefone.
  campaignRecipients: defineTable({
    organizationId: v.id("organizations"),
    campaignId: v.id("campaigns"),
    // E.164 sem "+" (lib/phone.ts) para uma pessoa. Quando o destinatário é uma
    // SALA (`groupChatId` preenchido) guarda o JID INTEIRO ("120…@g.us"): com o
    // "@" ele nunca colide com um telefone real na supressão nem no índice
    // `by_organization_and_phone`, e é literalmente o que vai no `Phone` do envio.
    phone: v.string(),
    displayName: v.optional(v.string()),
    // Destinatário = a sala (public "groups").
    groupChatId: v.optional(v.id("groupChats")),
    // Destinatário = pessoa, mas veio da lista de membros desta sala
    // (public "group_members", ou seleção manual no painel de membros).
    sourceGroupChatId: v.optional(v.id("groupChats")),
    memberName: v.optional(v.string()), // PushName do membro; vira {{nome}} sem contato
    vars: v.optional(v.record(v.string(), v.string())), // {{placeholders}}
    contactId: v.optional(v.id("contacts")),
    leadId: v.optional(v.id("leads")),
    conversationId: v.optional(v.id("conversations")),
    messageId: v.optional(v.id("messages")),
    status: campaignRecipientStatusValidator,
    variantIndex: v.optional(v.number()),
    attempts: v.number(),
    scheduledFor: v.optional(v.number()), // retry 131049 (+24h)
    // Billing (B2): mês ("AAAA-MM") em que este destinatário já entrou no medidor de
    // envios. O retry 131049 regride para `pending` e reenvia; sem isto contaria 2×.
    meteredMonth: v.optional(v.string()),
    errorCode: v.optional(v.number()),
    lastError: v.optional(v.string()),
    skipReason: v.optional(v.string()),
    isNewContact: v.optional(v.boolean()), // número sem conversa prévia no envio
    sentAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    repliedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"]) // backup JSON pagina por aqui
    .index("by_campaign", ["campaignId"])
    .index("by_campaign_and_status", ["campaignId", "status"])
    // O worker escolhe o próximo pendente numa janela finita. Sem `scheduledFor`
    // no índice, a janela pegava os 50 PRIMEIROS por criação — e as linhas
    // futuras do primeiro grupo escondiam as linhas prontas de todos os outros.
    // (`undefined` ordena antes de qualquer número: quem não tem agendamento
    // é justamente quem está pronto agora.)
    .index("by_campaign_and_status_and_scheduled", ["campaignId", "status", "scheduledFor"])
    .index("by_campaign_and_phone", ["campaignId", "phone"])
    .index("by_message", ["messageId"])
    .index("by_conversation", ["conversationId"])
    .index("by_lead", ["leadId"])
    .index("by_organization_and_phone", ["organizationId", "phone"]),

  // Lista de supressão org-wide: NENHUMA campanha envia para quem está aqui.
  optOuts: defineTable({
    organizationId: v.id("organizations"),
    phone: v.string(),
    source: v.union(
      v.literal("keyword"),
      v.literal("meta_131050"),
      v.literal("manual"),
      v.literal("import")
    ),
    campaignId: v.optional(v.id("campaigns")),
    contactId: v.optional(v.id("contacts")),
    reason: v.optional(v.string()),
    createdBy: v.optional(v.id("teamMembers")),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_phone", ["organizationId", "phone"]),

  // Idempotência das escritas REST com efeito externo que não têm doc próprio para guardar a chave
  // (hoje: POST /conversations/send-template). Uma linha por (org, escopo, ator, chave), válida por
  // 24 h (`lib/restIdempotency.ts`); linhas vencidas são apagadas aos poucos pelo próprio gravador.
  // O ator (membro da API key) entra na chave: dois agentes da mesma org não colidem.
  // Registro técnico: fora do backup (EXCLUDED_BACKUP_TABLES), apagado no purge da org.
  restIdempotencyKeys: defineTable({
    organizationId: v.id("organizations"),
    // `send_template` (envio de template); `send_message` (POST /conversations/send) e `group_send`
    // (POST /groups/send): frente J da rodada de segurança. As criações da REST com `Idempotency-Key`
    // (frente N): uma linha por criação, com a resposta guardada em `resultJson` para a repetição.
    scope: v.union(
      v.literal("send_template"),
      v.literal("send_message"),
      v.literal("group_send"),
      v.literal("lead_create"),
      v.literal("inbound_lead"),
      v.literal("contact_create"),
      v.literal("task_create"),
      v.literal("campaign_create"),
      v.literal("activity_create"),
      v.literal("calendar_event_create"),
      v.literal("catalog_item_create"),
      v.literal("catalog_items_upsert")
    ),
    // Opcional só por linhas antigas (24 h) gravadas antes do ator entrar no escopo; toda gravação
    // nova leva o ator, e a consulta sempre filtra por ele (linha sem ator nunca é casada).
    actorMemberId: v.optional(v.id("teamMembers")),
    key: v.string(),
    // Hash dos dados da 1ª chamada: mesma chave com outros dados = recusa (409).
    fingerprint: v.string(),
    conversationId: v.optional(v.id("conversations")),
    messageId: v.optional(v.id("messages")),
    // Criações da REST: `pending` enquanto a 1ª chamada roda (outra com a mesma chave recebe 409
    // "em andamento"); depois, o status e o corpo JSON da resposta de sucesso, devolvidos na repetição.
    pending: v.optional(v.boolean()),
    resultStatus: v.optional(v.number()),
    resultJson: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_organization_and_scope_and_actor_and_key", ["organizationId", "scope", "actorMemberId", "key"])
    .index("by_organization_and_created_at", ["organizationId", "createdAt"])
    // Retenção global (`retention.ts`): a limpeza na gravação só roda na org que continua usando a API.
    .index("by_created_at", ["createdAt"]),

  // Teto de envio de AGENTE pela REST (`lib/restSendGuard.ts`): janelas fixas de 1 min e 1 h por membro agente (todas
  // as chaves dele somadas). Um doc por membro que já enviou; a contagem por conversa sai das mensagens, não daqui.
  agentSendCounters: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    minuteStart: v.number(),
    minuteCount: v.number(),
    hourStart: v.number(),
    hourCount: v.number(),
    updatedAt: v.number(),
  }).index("by_organization_and_member", ["organizationId", "memberId"]),

  // Textos que a regra de resposta automática do aparelho já reconheceu (saudação/ausência do WhatsApp Business): o
  // mesmo texto digitado "sozinho" nunca pausa a IA (`lib/humanHold.ts`). Só o hash; o texto não é guardado aqui.
  deviceAutoTexts: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    hash: v.string(),
    // Última vez que a regra forte marcou este texto; mais velho que a validade, é ignorado.
    lastSeenAt: v.number(),
    // Quantas vezes a regra forte marcou (ausente = 1). Só confia a partir de 2.
    occurrences: v.optional(v.number()),
  })
    .index("by_organization", ["organizationId"])
    .index("by_channel_config_and_hash", ["channelConfigId", "hash"]),

  // Cache dos templates da Meta por canal (sync sob demanda).
  whatsappTemplates: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    metaId: v.string(),
    name: v.string(),
    language: v.string(),
    category: v.string(), // MARKETING | UTILITY | AUTHENTICATION
    status: v.string(), // APPROVED | PENDING | REJECTED | PAUSED | DISABLED
    qualityScore: v.optional(v.string()), // GREEN | YELLOW | RED | UNKNOWN
    components: v.any(),
    syncedAt: v.number(),
  })
    .index("by_channel_config", ["channelConfigId"])
    .index("by_channel_config_and_name", ["channelConfigId", "name"])
    .index("by_organization", ["organizationId"]),

  channelPacing: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    nextDispatchAt: v.number(),
    // Métrica-only (SEM enforcement): envios do dia UTC, p/ calibrar um futuro
    // warm-up/cap de canal bridge com dados reais.
    dailyCount: v.optional(v.object({ day: v.string(), sent: v.number() })),
    // Campanhas (COM enforcement, ao contrário de dailyCount): contadores de
    // envios de campanha por dia UTC / por hora, e novos contatos (número sem
    // conversa prévia) por dia — base dos tetos de lib/campaignPacing.
    campaignDaily: v.optional(v.object({ day: v.string(), sent: v.number(), newContacts: v.number() })),
    campaignHourly: v.optional(v.object({ hour: v.string(), sent: v.number() })),
    // Congelamento do canal para CAMPANHAS (131048 / sessão bridge caída):
    // campanhas não disparam antes disto; o atendimento reativo segue. As
    // publicações programadas em grupo respeitam o MESMO congelamento.
    campaignFrozenUntil: v.optional(v.number()),
    // Reincidência do `rate_limited` do bridge (lib/bridgeRateFreeze): ocorrências
    // seguidas e quando foi a última; decide a duração CRESCENTE do congelamento
    // acima. Zera sozinho depois de um período limpo (calculado na leitura).
    bridgeRateLimit: v.optional(v.object({ strikes: v.number(), lastAt: v.number() })),
    // Publicações programadas em grupo (F3): SLOTS disparados no dia UTC, COM
    // enforcement (teto em lib/groupPostCore.MAX_POSTS_PER_CHANNEL_PER_DAY).
    // Um slot que posta em 5 grupos conta 1 — quem espaça as 5 mensagens é o
    // pacing normal do canal.
    groupPostDaily: v.optional(v.object({ day: v.string(), sent: v.number() })),
    // Follow-ups do atendente disparados no dia UTC, COM enforcement (teto em
    // `agentProfile.followUps.dailyCap`; default 30 no bridge / 100 no Meta).
    // Follow-up é envio FRIO: 300 conversas com "te chamo amanhã às 9h"
    // saturariam o cursor do canal por mais de uma hora, e atrás dele ficam as
    // respostas REATIVAS de quem está falando com a empresa agora.
    followUpDaily: v.optional(v.object({ day: v.string(), sent: v.number() })),
  }).index("by_channel_config", ["channelConfigId"]),

  /**
   * Foto de perfil do WhatsApp por contato (bridge, só 1 a 1). Tabela LATERAL:
   * `getConversations` nunca a lê; o que a lista mostra é `contacts.avatarUrl`
   * (desnormalizado). Uma linha por contato. `url` é a URL do STORAGE do Convex
   * (nunca `pps.whatsapp.net`, que expira em ~10 dias). `pendingSince` evita
   * agendar duas buscas do mesmo contato. Fora do backup (derivada).
   * Ver lib/contactAvatar.ts e docs/architecture/whatsapp-bridge.md.
   */
  contactAvatars: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("contacts"),
    channelConfigId: v.id("channelConfigs"),
    status: v.union(
      v.literal("ok"),
      v.literal("hidden"),
      v.literal("none"),
      v.literal("error")
    ),
    pictureId: v.optional(v.string()),
    fileId: v.optional(v.id("files")),
    storageId: v.optional(v.id("_storage")),
    url: v.optional(v.string()),
    checkedAt: v.number(),
    nextCheckAt: v.number(),
    failures: v.optional(v.number()),
    pendingSince: v.optional(v.number()),
    // Quem obteve a foto guardada. Ausente = WhatsApp (linhas anteriores à foto do Instagram/Messenger).
    source: v.optional(
      v.union(v.literal("whatsapp"), v.literal("instagram"), v.literal("messenger"))
    ),
  })
    .index("by_contact", ["contactId"])
    .index("by_organization", ["organizationId"]),

  /**
   * Foto de perfil do GRUPO do WhatsApp (bridge). Irmã de `contactAvatars` (que tem
   * `contactId` obrigatório): uma linha por sala. A lista de conversas NÃO a lê:
   * mostra `conversations.groupAvatarUrl`. Mesmo vencimento/ritmo/teto do contato.
   * Fora do backup (derivada). Ver lib/groupAvatarOps.ts.
   */
  groupAvatars: defineTable({
    organizationId: v.id("organizations"),
    groupChatId: v.id("groupChats"),
    channelConfigId: v.id("channelConfigs"),
    status: v.union(
      v.literal("ok"),
      v.literal("hidden"),
      v.literal("none"),
      v.literal("error")
    ),
    pictureId: v.optional(v.string()),
    fileId: v.optional(v.id("files")),
    storageId: v.optional(v.id("_storage")),
    url: v.optional(v.string()),
    checkedAt: v.number(),
    nextCheckAt: v.number(),
    failures: v.optional(v.number()),
    pendingSince: v.optional(v.number()),
  })
    .index("by_group_chat", ["groupChatId"])
    .index("by_organization", ["organizationId"]),

  /**
   * Ritmo das buscas de foto por canal, SEPARADO de `channelPacing` (o cursor de
   * ENVIO): uma busca de foto nunca atrasa nem conflita com mensagem enviada.
   * `nextFetchAt` = próximo horário livre; `pausedUntil`/`strikes` = pausa por 429.
   */
  channelAvatarPacing: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    nextFetchAt: v.number(),
    pausedUntil: v.optional(v.number()),
    strikes: v.optional(v.number()),
    // Teto diário (dia UTC) de buscas do número e `error` seguidos (disjuntor).
    day: v.optional(v.string()),
    dayCount: v.optional(v.number()),
    errorStreak: v.optional(v.number()),
  })
    .index("by_channel_config", ["channelConfigId"])
    .index("by_organization", ["organizationId"]),

  // Segredos por-org (BYO API key de LLM), cifrados via lib/secretCrypto.
  // NUNCA retornar encryptedValue a clientes — masking via last4.
  orgSecrets: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(), // rótulo dado pelo admin
    purpose: v.union(v.literal("llm-api-key"), v.literal("external-agenda-api-key")),
    provider: v.optional(v.string()),
    encryptedValue: v.string(),
    last4: v.string(),
    createdBy: v.id("teamMembers"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Onboarding conversacional v2 (P2.1): sessão por org com o Rascunho de
  // Operação. Gravar o rascunho NUNCA aplica configuração: a única escrita é
  // `onboardingSessions.applyOnboardingDraft` (clique do usuário). Mensagens da
  // conversa NÃO moram aqui (doc limitado a 1 MiB e regravado a cada turno):
  // só `summary` (resumo curto) e `messageCount`; o histórico completo, se o
  // P2.3 precisar, vai para uma tabela filha com `sessionId`.
  onboardingSessions: defineTable({
    organizationId: v.id("organizations"),
    createdBy: v.id("teamMembers"), // membro humano que abriu a sessão
    stage: v.union(
      v.literal("interview"),
      v.literal("materials"),
      v.literal("draft"),
      v.literal("applied"),
      v.literal("test"),
      v.literal("next_steps"),
    ),
    draft: v.optional(onboardingDraftValidator), // validado + filtrado no servidor
    draftHash: v.optional(v.string()), // sha256 do rascunho normalizado
    draftVersion: v.number(), // +1 a cada gravação
    draftUpdatedBy: v.optional(v.union(v.literal("user"), v.literal("ai"))),
    summary: v.optional(v.string()), // resumo da conversa (≤ 2.000)
    messageCount: v.number(),
    // Gasto de IA da sessão em micro-US$ (mesma unidade de `aiUsageMonthly.costUsdMicros`).
    spentUsdMicros: v.number(),
    // P2.4: saldo retido por reservas em andamento (somado ao gasto no teste do
    // orçamento). `reservedAt` = última reserva; reserva com mais de 10 min é órfã e ignorada.
    reservedUsdMicros: v.optional(v.number()),
    reservedAt: v.optional(v.number()),
    // Estimativa da última reserva: padrão do que o registro solta quando não informa a sua.
    lastEstimateUsdMicros: v.optional(v.number()),
    // P2.4: ids de registro de gasto já aplicados (idempotência), os últimos 20.
    recordedRequestIds: v.optional(v.array(v.string())),
    appliedAt: v.optional(v.number()),
    appliedDraftHash: v.optional(v.string()),
    appliedBy: v.optional(v.id("teamMembers")),
    // Atendente criado POR ESTA sessão: só ele tem persona/conhecimento
    // regerados ao reaplicar. Atendente pré-existente nunca é sobrescrito sem
    // `overwriteExistingAttendant` explícito no clique.
    attendantId: v.optional(v.id("teamMembers")),
    // Pendências de aceite da última aplicação: com elas, reaplicar o MESMO
    // rascunho depois do aceite de IA completa o que ficou de fora.
    appliedPendingConsent: v.optional(
      v.array(
        v.union(
          v.literal("vision"),
          v.literal("transcription"),
          v.literal("dateTime"),
          v.literal("translation"),
          v.literal("voice"),
        ),
      ),
    ),
    appliedAttendantPending: v.optional(v.boolean()),
    // A última aplicação manteve um atendente que já existia (`skipped_existing`):
    // com o MESMO rascunho, o pedido explícito de sobrescrever não cai no atalho `alreadyApplied`.
    appliedAttendantSkipped: v.optional(v.boolean()),
    // P2.3: ciência do aviso de materiais (LGPD / IA de provedores fora do
    // Brasil), gravada só pelo clique em `onboardingChat.ackMaterialsNotice`.
    // Ausente = o 1º material da sessão é recusado (`notice_required`).
    materialsNoticeAckAt: v.optional(v.number()),
    materialsNoticeAckBy: v.optional(v.id("teamMembers")),
    // Roteiro determinístico (`lib/onboardingRoadmap.ts`), todos aditivos.
    // Assinatura aprovada por seção ("Está bom, seguir"); mudou o conteúdo = pendente de novo.
    approvals: v.optional(
      v.object({ funnel: v.optional(v.string()), persona: v.optional(v.string()), knowledge: v.optional(v.string()) }),
    ),
    // Última assinatura mostrada por tipo de cartão (cartão idêntico não reaparece).
    shownCards: v.optional(v.record(v.string(), v.string())),
    // Etapa mais avançada já alcançada (0–5): a barra nunca regride.
    reachedStep: v.optional(v.number()),
    testedAt: v.optional(v.number()),
    channelStepAt: v.optional(v.number()),
    channelStepKind: v.optional(v.union(v.literal("connected"), v.literal("skipped"))),
    // Links recebidos antes da confirmação do e-mail (máx. 3); lidos depois por `process_pending`.
    pendingMaterials: v.optional(
      v.array(v.object({ kind: v.literal("url"), url: v.string(), label: v.string(), createdAt: v.number() })),
    ),
    // Envio automático do código de e-mail (uma vez por sessão, mesmo se recusado).
    emailCodeAutoSentAt: v.optional(v.number()),
    // "Recomeçar a conversa" (`onboardingSessions.restartConversation`): a sessão antiga é
    // ARQUIVADA (fica fora da vista, o texto continua até a purga da org) e nasce uma nova que
    // herda só o que não pode zerar (gasto da sessão, ciência do aviso, envio do código).
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.id("teamMembers")),
    // Na sessão NOVA: de qual sessão ela recomeçou e quando a operação já tinha sido montada
    // antes (a conversa recomeça, o que foi criado no CRM continua).
    restartedFrom: v.optional(v.id("onboardingSessions")),
    priorAppliedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Onboarding conversacional v2 (P2.3): histórico da conversa (tabela filha da
  // sessão; o doc da sessão guarda só resumo e contagem). Texto do usuário até
  // 4.000, resposta do assistente já saneada (guard de saída, sem link/imagem
  // do modelo). Blocos montados pelo SERVIDOR a partir do rascunho (snapshot do
  // turno). Material: só a referência (tipo, rótulo, storageId) — o texto
  // extraído de terceiros NÃO é persistido (retenção só durante o turno).
  onboardingMessages: defineTable({
    organizationId: v.id("organizations"),
    sessionId: v.id("onboardingSessions"),
    role: v.union(v.literal("user"), v.literal("assistant")),
    text: v.string(),
    blocks: v.optional(v.array(onboardingBlockValidator)),
    chips: v.optional(v.array(v.string())),
    attachment: v.optional(
      v.object({
        kind: v.union(v.literal("site"), v.literal("pdf"), v.literal("imagem"), v.literal("audio")),
        label: v.string(),
        storageId: v.optional(v.id("_storage")),
      }),
    ),
    /** O texto do usuário veio da transcrição de um áudio. */
    transcribed: v.optional(v.boolean()),
    draftVersion: v.optional(v.number()),
    // P4.2b: resposta do assistente em áudio (o usuário mandou áudio). WAV no
    // storage da org com linha em `files` (`metadata.kind:"onboarding_voice_reply"`);
    // a URL é gerada na leitura, com o RBAC da sessão. Some (blob + linha + campo)
    // em `audioExpiresAt` pelo cron `onboardingChat.internalExpireOnboardingAudio`.
    audio: v.optional(
      v.object({
        fileId: v.id("files"),
        storageId: v.id("_storage"),
        durationSec: v.number(),
        mimeType: v.string(),
      }),
    ),
    audioExpiresAt: v.optional(v.number()),
    /** Motivo de a resposta NÃO ter saído em áudio quando o usuário mandou áudio (diagnóstico; fora da view). */
    audioSkipReason: v.optional(v.string()),
    /** Chave do evento determinístico que gerou esta mensagem (idempotência; sem texto livre). */
    event: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_session", ["sessionId"])
    .index("by_organization", ["organizationId"])
    .index("by_audio_expires_at", ["audioExpiresAt"]),

  // Onboarding v2 (P2.3): páginas lidas por site numa sessão (teto de 5 por
  // site, contado NO SERVIDOR e reservado antes da busca; nunca vem do LLM).
  onboardingSiteReads: defineTable({
    organizationId: v.id("organizations"),
    sessionId: v.id("onboardingSessions"),
    siteKey: v.string(),
    pages: v.number(),
    updatedAt: v.number(),
  })
    .index("by_session_and_site", ["sessionId", "siteKey"])
    .index("by_organization", ["organizationId"]),

  // Ações destrutivas propostas pelo copiloto — two-phase server-side: a tool
  // grava a proposta; a execução real é uma mutation disparada por humano.
  pendingActions: defineTable({
    organizationId: v.id("organizations"),
    requestedBy: v.id("teamMembers"), // o humano dono da sessão do copiloto
    threadId: v.optional(v.id("copilotThreads")),
    tool: v.string(), // nome da tool destrutiva (ex. "deleteLead")
    args: v.record(v.string(), v.any()),
    preview: v.string(), // efeito em PT-BR ("Vou excluir o lead 'X'")
    status: v.union(
      v.literal("pending"),
      v.literal("executed"),
      v.literal("canceled"),
      v.literal("expired")
    ),
    expiresAt: v.number(), // TTL
    createdAt: v.number(),
    executedAt: v.optional(v.number()),
    // O que a pessoa leu ao confirmar ("18 leads movidos… Ficaram de fora: …"). Ausente = confirmada antes do campo.
    resultMessage: v.optional(v.string()),
    // Quando deixou de estar aberta: confirmação, cancelamento/retirada ou, na vencida, o próprio `expiresAt`.
    // Ausente = aberta, ou resolvida antes do campo.
    resolvedAt: v.optional(v.number()),
  })
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_organization_and_status_and_requestedBy", ["organizationId", "status", "requestedBy"])
    .index("by_thread", ["threadId"]),

  // Threads do copiloto (chat in-app por membro humano).
  copilotThreads: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"), // dono humano — só ele lê/escreve
    title: v.optional(v.string()),
    // Continuação de run longa: estado serializado para re-scheduling (>8 min).
    pendingContinuation: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization_and_member", ["organizationId", "memberId"]),

  // Mensagens do copiloto — histórico OpenAI-compatible re-hidratável.
  copilotMessages: defineTable({
    organizationId: v.id("organizations"),
    threadId: v.id("copilotThreads"),
    role: v.union(
      v.literal("user"),
      v.literal("assistant"),
      v.literal("tool")
    ),
    content: v.string(),
    // tool_calls emitidas pelo assistant (arguments como JSON string, formato OpenAI).
    toolCalls: v.optional(
      v.array(v.object({ id: v.string(), name: v.string(), arguments: v.string() }))
    ),
    toolCallId: v.optional(v.string()), // para role:"tool"
    // Panel attachment sent with a user message: only the kind (no file, no storageId).
    attachment: v.optional(v.object({ kind: v.literal("image") })),
    status: v.optional(
      v.union(v.literal("streaming"), v.literal("done"), v.literal("error"))
    ),
    agentRunId: v.optional(v.id("agentRuns")),
    createdAt: v.number(),
  }).index("by_thread_and_created", ["threadId", "createdAt"]),

  // Owner of a panel Copilot upload (Convex storage has none); written by the
  // upload route BEFORE the bytes are stored (`sha256`+`size` find the blob if the
  // action dies before `storageId` is filled), removed once the blob is gone.
  copilotUploads: defineTable({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    storageId: v.optional(v.id("_storage")),
    sha256: v.optional(v.string()), // hex
    kind: v.union(v.literal("audio"), v.literal("image")),
    mimeType: v.string(),
    size: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_organization_and_member", ["organizationId", "memberId"])
    .index("by_storage_id", ["storageId"]),

  // Golden conversations para regressão de persona (F5).
  agentEvals: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    transcript: v.array(
      v.object({
        role: v.union(v.literal("customer"), v.literal("agent")),
        content: v.string(),
        // Turno que chegou como nota de voz: o content é a transcrição.
        audio: v.optional(v.boolean()),
        // Turno que chegou como imagem: o content é a descrição que a leitura
        // de imagens produziria.
        image: v.optional(v.boolean()),
        // Turno que chegou como arquivo (PDF/planilha): o content é o NOME —
        // é tudo o que a IA recebe de verdade.
        file: v.optional(v.boolean()),
      })
    ),
    expectation: v.string(),
    tags: v.optional(v.array(v.string())),
    // Golden de FOLLOW-UP (v0.60): o replay roda o turno PROATIVO (outro user
    // message, outras tools) em vez do turno reativo.
    followUp: v.optional(v.object({ title: v.string(), note: v.optional(v.string()) })),
    // "E se hoje fosse 07/10?" — congela o relógio do carimbo de data/hora no
    // replay. Sem isto, golden com regra de data deriva com o dia real
    // (pendência conhecida da v0.58).
    simulatedNow: v.optional(v.number()),
    createdBy: v.id("teamMembers"),
    createdAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Lead Documents (join table for lead ↔ document relationships)
  leadDocuments: defineTable({
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    fileId: v.id("files"),
    title: v.optional(v.string()),
    category: v.optional(v.union(
      v.literal("contract"),
      v.literal("proposal"),
      v.literal("invoice"),
      v.literal("other")
    )),
    uploadedBy: v.id("teamMembers"),
    createdAt: v.number(),
  })
    .index("by_lead", ["leadId"])
    .index("by_organization", ["organizationId"]),

  // ===== Export / Import de dados =====

  exportJobs: defineTable({
    organizationId: v.id("organizations"),
    requestedBy: v.id("teamMembers"),
    // "expired" = completed cujo blob o cron já apagou (sai do range do cron).
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("completed"), v.literal("failed"), v.literal("expired")),
    format: v.union(v.literal("csv"), v.literal("json"), v.literal("xlsx")), // xlsx só para `products`
    scope: v.union(v.literal("entity"), v.literal("full_backup")),
    entity: v.optional(v.union(v.literal("contacts"), v.literal("leads"), v.literal("tasks"), v.literal("products"))), // obrigatório quando scope=entity
    columns: v.optional(v.array(v.string())),        // subconjunto de colunas p/ CSV (precedente: savedViews.columns)
    filters: v.optional(catalogExportFilterValidator), // só `products`
    // Só `products`, gravado ao concluir: o arquivo saiu com a visão da gestão. Ausente = de antes do campo (tratado como sim).
    managementView: v.optional(v.boolean()),
    progress: v.object({ processed: v.number(), total: v.optional(v.number()), currentEntity: v.optional(v.string()) }),
    resultStorageId: v.optional(v.id("_storage")),
    resultFileName: v.optional(v.string()),
    resultSize: v.optional(v.number()),
    rowCount: v.optional(v.number()),
    error: v.optional(v.string()),
    expiresAt: v.number(),                            // createdAt + 7 dias; cron limpa o blob
    createdAt: v.number(), startedAt: v.optional(v.number()), finishedAt: v.optional(v.number()),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_status_and_expires", ["status", "expiresAt"]),

  importJobs: defineTable({
    organizationId: v.id("organizations"),
    requestedBy: v.id("teamMembers"),
    status: v.union(
      v.literal("mapping"),        // arquivo carregado, headers detectados, aguardando mapeamento
      v.literal("previewing"),     // dry-run rodando
      v.literal("preview_ready"),  // dry-run pronto, aguardando confirmação
      v.literal("running"),
      v.literal("completed"), v.literal("completed_with_errors"),
      v.literal("failed"), v.literal("rolled_back"), v.literal("canceled"),
      v.literal("rolling_back"),    // "Desfazer" pedido; o rollback está rodando
    ),
    entity: v.union(v.literal("contacts"), v.literal("leads")),
    // fileType: "import_file". Ausente na importação de contatos do celular
    // (`source: "phone_vcf"`, PR6): o .vcf nunca sai do navegador, só as linhas escolhidas.
    fileId: v.optional(v.id("files")),
    fileName: v.string(),
    source: v.optional(v.literal("phone_vcf")),
    // PR6: "criar lead no funil" marcado na triagem (padrão desligado).
    createLeads: v.optional(v.boolean()),
    detectedHeaders: v.optional(v.array(v.string())),
    suggestedMapping: v.optional(v.record(v.string(), v.string())),
    mapping: v.optional(v.record(v.string(), v.string())), // header → campo | "cf:<key>" | "__ignore__"
    duplicateStrategy: v.union(v.literal("skip"), v.literal("update"), v.literal("create")),
    matchFields: v.optional(v.array(v.string())),     // default contatos: ["email","phone"]
    dryRun: v.optional(v.object({
      totalRows: v.number(), validRows: v.number(), errorRows: v.number(),
      newRows: v.number(), updateRows: v.number(), skipRows: v.number(),
      sampleErrors: v.array(v.object({ row: v.number(), field: v.optional(v.string()), message: v.string() })), // cap 50
      preview: v.array(v.record(v.string(), v.any())), // 10 primeiras linhas já mapeadas
    })),
    progress: v.object({
      processed: v.number(), total: v.number(),
      created: v.number(), updated: v.number(), skipped: v.number(), failed: v.number(),
    }),
    error: v.optional(v.string()),
    createdAt: v.number(), startedAt: v.optional(v.number()), finishedAt: v.optional(v.number()),
    // Batimento gravado a cada lote; `running` sem batimento há 15 min = travado
    // (lib/importJobOps.ts `releaseStaleImports`).
    heartbeatAt: v.optional(v.number()),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_status", ["organizationId", "status"]),

  importJobBatches: defineTable({
    organizationId: v.id("organizations"),
    jobId: v.id("importJobs"),
    batchIndex: v.number(),
    createdIds: v.array(v.string()),                  // ids de contacts/leads criados neste lote
    updated: v.array(v.object({ id: v.string(), before: v.record(v.string(), v.any()) })), // só campos alterados
    errors: v.array(v.object({ row: v.number(), message: v.string() })),
    createdAt: v.number(),
  })
    .index("by_job", ["jobId"])
    .index("by_organization", ["organizationId"]),

  // PR6: linhas escolhidas na triagem da importação de contatos do celular,
  // esperando o lote (50 por doc). Cada lote apaga o seu doc ao processar; o
  // .vcf inteiro nunca chega ao servidor.
  importStagedRows: defineTable({
    organizationId: v.id("organizations"),
    jobId: v.id("importJobs"),
    chunkIndex: v.number(),
    rows: v.array(v.object({
      row: v.number(),
      firstName: v.optional(v.string()),
      lastName: v.optional(v.string()),
      phones: v.array(v.string()),
      emails: v.array(v.string()),
      company: v.optional(v.string()),
      title: v.optional(v.string()),
      choice: v.union(
        v.literal("lead"), v.literal("personal"), v.literal("team"),
        v.literal("supplier"), v.literal("partner"),
      ),
    })),
    createdAt: v.number(),
  })
    .index("by_job_and_chunk", ["jobId", "chunkIndex"])
    .index("by_organization", ["organizationId"]),

  // ── Copiloto no Telegram (F0, v0.73) — docs/architecture/telegram.md ──
  // Campos que as fases seguintes preenchem são opcionais (schema aditivo).

  // Vínculo membership ↔ chat privado (D3). Uma linha por vínculo: revogar
  // mantém a linha (`revoked`) como histórico; vincular de novo cria outra.
  telegramLinks: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    userId: v.id("users"),
    chatId: v.number(),
    telegramUserId: v.number(),
    username: v.optional(v.string()),
    firstName: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("blocked"), v.literal("revoked")),
    mutedUntil: v.optional(v.number()),
    prefs: v.object({
      relayAssignedConversations: v.boolean(), // D20, padrão true
      mediaInbound: v.boolean(), // D21, padrão true
    }),
    assistant: v.object({
      mode: v.union(v.literal("suggest"), v.literal("auto")), // D22
      suggestOnEvents: v.boolean(),
      autoSendDelaySeconds: v.number(), // D23, 5–120
      autoAllowed: v.object({
        instructAi: v.boolean(),
        createTask: v.boolean(),
        moveStage: v.boolean(),
        acceptHandoff: v.boolean(),
        replyCustomer: v.boolean(),
      }),
      autoActionsThisHour: v.optional(v.number()),
      autoHourStart: v.optional(v.number()),
      autoPausedAt: v.optional(v.number()),
    }),
    reports: v.object({
      enabled: v.boolean(),
      morningHour: v.number(),
      eveningHour: v.number(),
      // F2: também sábado e domingo (hora local da org). Ausente = não.
      weekends: v.optional(v.boolean()),
    }), // hora local da org (F2)
    lastMorningReportDate: v.optional(v.string()), // "AAAA-MM-DD" local
    // F2: último `/hoje` (relatório sob demanda), teto de 1 por minuto.
    lastCommandReportAt: v.optional(v.number()),
    lastEveningReportDate: v.optional(v.string()),
    copilotThreadId: v.optional(v.id("copilotThreads")),
    // F3: one Copilot turn at a time per link (OCC lock; TTL 9 min > 8 min turn cap).
    turnLock: v.optional(v.object({ token: v.string(), expiresAt: v.number() })),
    // F3 (review #8): automatic/suggestion event turns run in their OWN thread
    // ("Assistente"), never in the member's free-text thread; own lock too.
    assistantThreadId: v.optional(v.id("copilotThreads")),
    assistantTurnLock: v.optional(v.object({ token: v.string(), expiresAt: v.number() })),
    onboarding: v.optional(v.object({ step: v.number(), doneAt: v.optional(v.number()) })), // D24
    tipsShown: v.optional(v.array(v.string())),
    quota: v.optional(
      v.object({ hourStart: v.number(), filesThisHour: v.number(), dayKey: v.string(), bytesToday: v.number() })
    ), // D25
    linkedAt: v.number(),
    lastSeenAt: v.number(),
    revokedAt: v.optional(v.number()),
    revokedReason: v.optional(v.string()), // "unlink" | "sair" | "member_removed" | "relinked" | "moved"
  })
    .index("by_member_and_status", ["teamMemberId", "status"])
    .index("by_chat_id_and_status", ["chatId", "status"])
    .index("by_organization", ["organizationId"])
    .index("by_user", ["userId"])
    .index("by_status", ["status"]),

  // Estado POR CHAT (D3), sem organizationId DE PROPÓSITO: um chat privado é
  // de uma pessoa e pode ter vínculos com várias orgs; a org "ativa" é um
  // campo. Plataforma, não tenant (allowlist no guard de tenancy, se houver).
  telegramChats: defineTable({
    chatId: v.number(),
    telegramUserId: v.number(),
    activeOrganizationId: v.optional(v.id("organizations")),
    activeTeamMemberId: v.optional(v.id("teamMembers")),
    focus: v.optional(
      v.object({
        conversationId: v.id("conversations"),
        leadId: v.optional(v.id("leads")),
        handoffId: v.optional(v.id("handoffs")),
        setAt: v.number(),
        source: v.union(v.literal("notification"), v.literal("reply"), v.literal("command")),
      })
    ), // D17 (F3)
    pendingPrompt: v.optional(
      v.object({
        kind: v.union(
          v.literal("instruct_ai"),
          v.literal("regenerate"),
          v.literal("reply_customer"),
          v.literal("copilot_confirm")
        ),
        conversationId: v.optional(v.id("conversations")),
        refId: v.optional(v.string()),
        promptMessageId: v.number(),
        expiresAt: v.number(),
        // F1: o cartão que abriu o prompt (vira registro depois) e a org dele.
        cardMessageId: v.optional(v.number()),
        organizationId: v.optional(v.id("organizations")),
        // F1 "Responder": texto pendente que só sai no toque em Enviar.
        draftText: v.optional(v.string()),
        // F4 (D25): arquivo que o membro mandou no "Responder" — já no storage
        // (porta do inbound) e com a cota reservada; sai junto no Enviar.
        draftAttachments: v.optional(
          v.array(
            v.object({
              fileId: v.id("files"),
              name: v.string(),
              size: v.number(),
              kind: v.union(v.literal("photo"), v.literal("voice"), v.literal("audio"), v.literal("document")),
              quota: v.object({ linkId: v.id("telegramLinks"), dayKey: v.string(), hourStart: v.optional(v.number()) }),
            })
          )
        ),
      })
    ), // F1
    keyboardShown: v.optional(v.boolean()),
    pacingAt: v.optional(v.number()), // D25 (F4)
    // F3 (D10): `stopped_message_generation` — o turno do Copiloto em curso encerra.
    cancelRequestedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_chat_id", ["chatId"])
    // F1 (D17/D20): relay da resposta da IA para os chats com esta conversa em foco.
    .index("by_focus_conversation", ["focus.conversationId"]),

  // Código de uso único do deep link `/start <code>` (D2). Só o HASH SHA-256
  // fica no banco; o código cru existe apenas no link devolvido ao cliente.
  telegramLinkCodes: defineTable({
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    userId: v.id("users"),
    codeHash: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_code_hash", ["codeHash"])
    .index("by_member", ["teamMemberId"])
    .index("by_created_at", ["createdAt"]),

  // Registro de updates recebidos (D5): dedupe por `update_id` e trilha de
  // processamento. Plataforma (sem organizationId): o update chega antes de se
  // saber a org, e um chat sem vínculo não tem org nenhuma. `parsed` é o
  // recorte mínimo do update (sem a carga crua) e é APAGADO ao terminar.
  telegramUpdates: defineTable({
    botKey: v.string(), // "platform"; F6: id do bot da org
    updateId: v.number(),
    kind: v.string(),
    chatId: v.optional(v.number()),
    receivedAt: v.number(),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("error")),
    error: v.optional(v.string()),
    parsed: v.optional(
      v.object({
        kind: v.union(
          v.literal("message"),
          v.literal("callback_query"),
          v.literal("my_chat_member"),
          v.literal("stopped_message_generation"),
          v.literal("other")
        ),
        chatId: v.optional(v.number()),
        chatType: v.optional(v.string()),
        fromId: v.optional(v.number()),
        username: v.optional(v.string()),
        firstName: v.optional(v.string()),
        text: v.optional(v.string()),
        messageId: v.optional(v.number()),
        callbackQueryId: v.optional(v.string()),
        callbackData: v.optional(v.string()),
        memberStatus: v.optional(v.string()),
        // F3 (D21): mídia recebida (voz/áudio → transcrição; foto → visão; vídeo → aviso).
        media: v.optional(
          v.object({
            kind: v.union(
              v.literal("voice"),
              v.literal("audio"),
              v.literal("photo"),
              v.literal("video"),
              v.literal("video_note"),
              v.literal("document")
            ),
            fileId: v.string(),
            fileSize: v.optional(v.number()),
            mimeType: v.optional(v.string()),
            fileName: v.optional(v.string()), // F4: documento/áudio
          })
        ),
      })
    ),
  })
    .index("by_bot_and_update_id", ["botKey", "updateId"])
    .index("by_received_at", ["receivedAt"]),

  // Mensagens que o bot enviou (F1+): base do `deleteMessage` ≤ 48 h na
  // revogação, de "mensagem vira registro" e do dedupe do relay.
  telegramDeliveries: defineTable({
    organizationId: v.id("organizations"),
    linkId: v.id("telegramLinks"),
    chatId: v.number(),
    messageId: v.number(),
    kind: v.union(
      v.literal("notification"),
      v.literal("relay"),
      v.literal("report"),
      v.literal("copilot"),
      v.literal("prompt"),
      v.literal("auto_record"),
      v.literal("draft"),
      // F4 (D21): foto/voz/documento enviados logo depois de um cartão.
      v.literal("media")
    ),
    draft: v.optional(
      v.object({
        // Ausente = a resposta do PRÓPRIO membro (texto no pendingPrompt), F3.
        messageId: v.optional(v.id("messages")),
        sendAt: v.optional(v.number()),
        vetoedAt: v.optional(v.number()),
        sentAt: v.optional(v.number()),
      })
    ), // D23
    undo: v.optional(
      v.object({
        steps: v.array(v.object({ kind: v.string(), refId: v.string(), before: v.optional(v.any()), after: v.optional(v.any()) })),
        expiresAt: v.number(),
        undoneAt: v.optional(v.number()),
      })
    ), // D22
    notificationId: v.optional(v.id("notifications")),
    handoffId: v.optional(v.id("handoffs")),
    conversationId: v.optional(v.id("conversations")),
    taskId: v.optional(v.id("tasks")),
    // F1: mensagem do CRM espelhada (relay da IA) — dedupe "um relay por mensagem".
    crmMessageId: v.optional(v.id("messages")),
    // F4: mensagem do CRM ENVIADA a partir deste cartão (Responder/rascunho) —
    // a falha do dispatch edita o cartão para "✗ Falhou" e devolve a cota.
    sentCrmMessageId: v.optional(v.id("messages")),
    // F4: o blob que esta mensagem de mídia levou ("Ver tudo" não reenvia o mesmo arquivo).
    mediaStorageId: v.optional(v.string()),
    fileQuota: v.optional(v.object({ bytes: v.number(), dayKey: v.string(), hourStart: v.optional(v.number()) })),
    sentAt: v.number(),
  })
    .index("by_notification", ["notificationId"])
    .index("by_sent_crm_message", ["sentCrmMessageId"])
    // F1: o callback acha o cartão tocado (chat + message_id do Telegram).
    .index("by_chat_and_message", ["chatId", "messageId"])
    .index("by_handoff", ["handoffId"])
    .index("by_conversation_and_sent", ["conversationId", "sentAt"])
    .index("by_link_and_sent", ["linkId", "sentAt"])
    .index("by_sent_at", ["sentAt"]),

  // Cursor global de envio do deployment (D25, F4), mesmo padrão OCC de
  // `channelPacing`. Plataforma (sem organizationId): o teto de ~30 msg/s é
  // do bot, não de uma org.
  telegramPacing: defineTable({
    key: v.string(), // "platform"
    windowStart: v.number(),
    sentInWindow: v.number(),
  }).index("by_key", ["key"]),

  // Relay das mensagens do cliente (D20, F1): agrupa 20 s por conversa e
  // vínculo antes de virar UMA notificação `new_message`.
  // B2: o buffer é POR MEMBRO (destinatário de `resolveRelayRecipient`),
  // independente de Telegram; `linkId` só existe em docs anteriores ao B2
  // (drenam normalmente pelo flush agendado).
  telegramRelayBuffer: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    memberId: v.optional(v.id("teamMembers")),
    linkId: v.optional(v.id("telegramLinks")),
    messageIds: v.array(v.id("messages")), // teto 50 por janela
    // Mensagens além do teto: viram "… e mais N mensagens (abrir no CRM)".
    droppedCount: v.optional(v.number()),
    flushAt: v.number(),
  })
    .index("by_conversation_and_member", ["conversationId", "memberId"])
    .index("by_flush_at", ["flushAt"]),

  // Modo automático (D22, F3): cada escrita que a assistente fez num turno
  // automático, com o estado ANTERIOR, para o "Desfazer" do cartão-registro.
  telegramAutoSteps: defineTable({
    organizationId: v.id("organizations"),
    threadId: v.id("copilotThreads"),
    kind: v.string(), // "instruct" | "accept_handoff" | "create_task" | "move_stage" | "complete_task" | "snooze_task" | "regenerate"
    refId: v.string(),
    before: v.optional(v.any()),
    // State right after the step: undo skips it when something changed since (review F3 #6).
    after: v.optional(v.any()),
    // `agentRuns` id of the automatic turn that made the step (undo is per turn).
    runId: v.optional(v.id("agentRuns")),
    createdAt: v.number(),
  })
    .index("by_thread_and_created", ["threadId", "createdAt"])
    .index("by_run_id", ["runId"])
    .index("by_created_at", ["createdAt"]),

  // v0.78: reconexão do WhatsApp (bridge) pelo Telegram — UMA linha por canal.
  // Teto de 3 tentativas por hora (`hourStart`/`attempts`) e a tentativa em
  // curso: `token` anti-zumbi (o watcher para quando muda), chat/cartão/foto
  // do QR. O QR e o código NUNCA ficam aqui (só o hash do QR, para editar a
  // foto só quando ele muda).
  telegramReconnects: defineTable({
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    hourStart: v.number(),
    attempts: v.number(),
    token: v.optional(v.string()),
    linkId: v.optional(v.id("telegramLinks")),
    chatId: v.optional(v.number()),
    cardMessageId: v.optional(v.number()),
    qrMessageId: v.optional(v.number()),
    qrHash: v.optional(v.string()),
    mode: v.optional(v.union(v.literal("code"), v.literal("qr"))),
    // Review v0.78 #1: code → QR only once per attempt (and never extends the window).
    qrSwitched: v.optional(v.boolean()),
    startedAt: v.optional(v.number()),
    until: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_channel_config", ["channelConfigId"])
    .index("by_updated_at", ["updatedAt"]),

  // F3 (review #11): one "💡 Sugiro" LLM call per handoff, shared by every
  // member it was broadcast to for 10 min. `status:"pending"` = a turn is
  // computing it (the others wait); `suggestion` absent on "done" = no proposal.
  telegramSuggestions: defineTable({
    organizationId: v.id("organizations"),
    handoffId: v.id("handoffs"),
    status: v.union(v.literal("pending"), v.literal("done")),
    suggestion: v.optional(
      v.object({
        tool: v.union(v.literal("instructAttendant"), v.literal("acceptHandoff"), v.literal("regenerateAiReply")),
        args: v.record(v.string(), v.string()),
        resumo: v.string(),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_handoff_and_created", ["handoffId", "createdAt"])
    .index("by_created_at", ["createdAt"]),

  // Cota diária de arquivos por org (D25, F4).
  telegramOrgQuota: defineTable({
    organizationId: v.id("organizations"),
    dayKey: v.string(),
    files: v.number(),
    bytes: v.number(),
  }).index("by_organization_and_day", ["organizationId", "dayKey"]),
  // ── Agenda v2 ─────────────────────────────────────────────────────────────
  // 1 doc por org. AUSENTE = padrões de resolveSchedSettings() (ligar o módulo não exige o doc).
  schedSettings: defineTable({
    organizationId: v.id("organizations"),
    gridMinutes: v.optional(v.number()),          // 5|10|15|20|30|60; ausente = 30
    minNoticeMin: v.optional(v.number()),         // IA e link público; ausente = 120. Equipe = 0
    maxAdvanceDays: v.optional(v.number()),       // ausente = 60
    smart: v.optional(v.object({
      mode: v.optional(smartMode),                // ausente = "rank"
      weights: v.optional(v.object({
        adjacency: v.number(), deadGap: v.number(), openNewResource: v.number(),
        earlyFirst: v.number(), balance: v.number(), preference: v.number(),
      })),                                        // ausente = 40/50/20/10/0/30
      minUsefulGapMin: v.optional(v.number()),    // ausente = menor serviço ativo
      minOffer: v.optional(v.number()),           // fallback do "restrict"; ausente = 3
    })),
    ai: v.optional(v.object({
      consult: v.optional(v.boolean()),           // ausente = true
      book: v.optional(v.union(v.literal("off"), v.literal("propose"), v.literal("auto"))),       // ausente = "propose"
      reschedule: v.optional(v.union(v.literal("off"), v.literal("propose"), v.literal("auto"))), // ausente = "propose"
      cancel: v.optional(v.union(v.literal("handoff"), v.literal("auto"))),                       // ausente = "handoff"
      firstVisitNeedsApproval: v.optional(v.boolean()), // ausente = true (vale mesmo em "auto")
      maxAiBookingsPerContactPerDay: v.optional(v.number()), // ausente = 2
      maxAiBookingsPerOrgPerDay: v.optional(v.number()), // teto do que a IA marca SOZINHA no dia local; ausente = 20, 0 = sem teto, faixa 0..200; acima vira pending_approval
      autoAck: v.optional(v.object({ by: v.id("teamMembers"), at: v.number() })), // aceite do "marca sozinha"
      claimJudge: v.optional(v.boolean()),        // juiz de afirmação (D3); ausente = true (com a IA na agenda ligada)
      changeToolsEnabled: v.optional(v.boolean()), // B3: tools de remarcar/cancelar/desistir do Atendente; ausente = false (desligado = repasse, comportamento anterior)
      cancelMinNoticeHours: v.optional(v.number()), // B3: antecedência mínima para a IA cancelar (h); ausente = 24, 0 = sem mínimo, faixa 0..720
    })),
    humanConfirm: v.optional(v.object({
      mode: v.optional(v.union(v.literal("auto"), v.literal("suggest"), v.literal("off"))), // ausente = "auto"
      defaultServiceId: v.optional(v.id("schedServices")),
    })),
    funnel: v.optional(v.object({                 // tudo opcional; ausente = não move
      onScheduledStageId: v.optional(v.id("stages")),
      onCompletedStageId: v.optional(v.id("stages")),
      onNoShowStageId: v.optional(v.id("stages")),
    })),
    reminders: v.optional(v.object({              // fase F
      enabled: v.optional(v.boolean()),           // ausente = false; só vale com o aceite (`ack`)
      ack: v.optional(v.object({ by: v.id("teamMembers"), at: v.number() })), // aceite do lembrete (melhorias B2, item 9)
      dayBeforeFrom: v.optional(v.number()),      // carimbo da transição desligado->ligado da véspera: nada retroativo
      hoursBeforeFrom: v.optional(v.number()),    // idem para o "N horas antes"
      dayBefore: v.optional(v.boolean()),         // lembrete da véspera; ausente = ligado (com `enabled`)
      dayBeforeAtMin: v.optional(v.number()),     // hora local do envio D-1; ausente = 600 (10:00)
      hoursBefore: v.optional(v.number()),        // N horas antes (2..12; valor maior vira 12); ausente = desligado
      mentionService: v.optional(v.boolean()),    // ausente = false (privacidade)
      template: v.optional(v.string()),
      // Bloco 3: o cliente confirma presença respondendo SIM ao lembrete. Ausente = DESLIGADO; só vale com o lembrete ligado.
      // Fora do `updateSettings` público: só a operação liga (`opsSchedPresenceConfirm`).
      confirmByReply: v.optional(v.boolean()),
    })),
    templateKey: v.optional(v.string()),          // modelo aplicado no onboarding do módulo
    outcome: v.optional(v.object({                // pendência "sem desfecho" (A4)
      graceMin: v.optional(v.number()),           // folga após o fim antes de marcar; ausente = 120
      noticeHour: v.optional(v.number()),         // hora local (0..23) do aviso diário; ausente = 8
    })),
    // Aviso ao CLIENTE quando a equipe remarca/cancela/aprova/recusa (item 8). Ausente = NADA sai: só liga com o
    // aceite (`ack`) gravado por alguém com `agenda: manage` na tela (auditado). Eventos ausentes = pré-marcados.
    customerNotices: v.optional(v.object({
      enabled: v.optional(v.boolean()),           // false = desligado depois do aceite (o aceite fica)
      ack: v.optional(v.object({ by: v.id("teamMembers"), at: v.number() })),
      rescheduled: v.optional(v.boolean()),
      cancelled: v.optional(v.boolean()),
      approved: v.optional(v.boolean()),
      declined: v.optional(v.boolean()),
      // Acertos: pedido que VENCEU pelo prazo (`approval.holdHours`) sem resposta. Ausente = DESLIGADO (único evento opcional).
      expired: v.optional(v.boolean()),
    })),
    approval: v.optional(v.object({               // pedido aguardando aprovação (melhorias B2)
      holdHours: v.optional(v.number()),          // horas até vencer e soltar a vaga (1..168); ausente = só vence quando o horário passa
      holdFrom: v.optional(v.number()),           // carimbo da transição desligado->ligado do prazo: o prazo conta de max(pedido, holdFrom), nada retroativo
      notifyMemberIds: v.optional(v.array(v.id("teamMembers"))), // quem recebe os pedidos para aprovar (≤ 25); ausente = todos com `agenda: edit`
    })),
    deposit: v.optional(v.object({                // prazo do sinal: pedido da IA com pessoa nova solta a vaga sem comprovante
      holdMin: v.optional(v.number()),            // minutos (5..720); ausente = desligado
      remindMin: v.optional(v.number()),          // lembrar o cliente N minutos depois do pedido (< holdMin); ausente = sem lembrete
      trustClientWord: v.optional(v.boolean()),   // true = "já vim aqui" dito pelo cliente vale (não paga e ganha a marca `ai`)
      from: v.optional(v.number()),               // carimbo da transição desligado->ligado: pedido anterior nunca vence por isto
    })),
    quickBooking: v.optional(v.boolean()),        // marcação rápida a partir do horário vazio da grade (nome sem contato, sinal pago); ausente = desligada
    updatedBy: v.optional(v.id("teamMembers")),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  schedResources: defineTable({
    organizationId: v.id("organizations"),
    kind: v.union(v.literal("person"), v.literal("room"), v.literal("equipment")),
    name: v.string(),                             // ≤ 60
    capacity: v.number(),                         // inteiro 1..50; pessoa = 1
    sharedOnlyWithinParty: v.optional(v.boolean()), // true = só pessoas do MESMO grupo (`partyKey`) dividem; ausente = qualquer um
    teamMemberId: v.optional(v.id("teamMembers")),// pessoa ligada a membro (assertAssignableMember)
    weekly: v.array(v.object({ weekday: v.number(), startMin: v.number(), endMin: v.number() })), // ≤ 28 itens; 0 = domingo
    tags: v.optional(v.array(v.string())),        // ≤ 10; filtro de requisito
    sortOrder: v.number(),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_team_member", ["teamMemberId"]),

  schedServices: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),                             // ≤ 60; único por org sem acento/caixa (a IA cita pelo nome)
    durationMin: v.number(),                      // 5..480; duração (inclusive variantes) + folgas ≤ MAX_BLOCK_MIN (a escrita recusa mais)
    variants: v.optional(v.array(v.object({ key: v.string(), name: v.string(), durationMin: v.number() }))), // ≤ 6
    bufferBeforeMin: v.number(),                  // 0..120 (vale a soma com durationMin e bufferAfterMin ≤ MAX_BLOCK_MIN)
    bufferAfterMin: v.number(),
    requirements: v.array(v.object({              // 1..4; ex.: 1 sala qualquer + 1 terapeuta
      role: v.string(),                           // rótulo: "Sala", "Terapeuta"
      kind: v.union(v.literal("person"), v.literal("room"), v.literal("equipment")),
      resourceIds: v.optional(v.array(v.id("schedResources"))), // ausente/vazio = qualquer ativo do kind (e da tag)
      tag: v.optional(v.string()),
      units: v.optional(v.number()),              // ausente = 1
      exclusive: v.optional(v.boolean()),         // true = ocupa a capacidade inteira do recurso
    })),
    slotIntervalMin: v.optional(v.number()),      // ausente = gridMinutes da org
    minNoticeMin: v.optional(v.number()),         // sobrepõe o da org (IA e link)
    maxAdvanceDays: v.optional(v.number()),
    maxActivePerContact: v.optional(v.number()),  // ausente = sem teto para equipe; IA e link assumem 1
    clientCanCancel: v.optional(v.boolean()),     // ausente = true
    clientCanReschedule: v.optional(v.boolean()), // ausente = true
    minRescheduleNoticeMin: v.optional(v.number()), // ausente = 0
    lateCancelWindowMin: v.optional(v.number()),  // só marca lateCancel; nunca impede
    splitParty: v.optional(v.boolean()),          // true = grupo que não cabe junto pode ir para salas diferentes; ausente = não
    smartMode: v.optional(smartMode),             // override da org
    aiBookable: v.optional(v.boolean()),          // ausente = true
    publicBookable: v.optional(v.boolean()),      // ausente = false (fase H)
    priceCents: v.optional(v.number()),           // só exibição
    sortOrder: v.number(),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Fechamento, horário especial, horário extra e bloqueio, sempre por DATA LOCAL.
  // Dia inteiro fechado é linha aqui (mode "closed"), nunca alocação.
  schedExceptions: defineTable({
    organizationId: v.id("organizations"),
    resourceId: v.optional(v.id("schedResources")), // ausente = org inteira
    resourceKind: v.optional(v.union(v.literal("person"), v.literal("room"), v.literal("equipment"))), // com resourceId ausente: só esse kind
    localDate: v.string(),                        // "YYYY-MM-DD" no fuso da org
    mode: v.union(v.literal("closed"), v.literal("custom"), v.literal("extra"), v.literal("block")),
    intervals: v.optional(v.array(minuteInterval)), // obrigatório em custom/extra/block; ≤ 6
    reasonCode: v.optional(v.union(v.literal("no_staff"), v.literal("maintenance"), v.literal("day_off"), v.literal("holiday"), v.literal("other"))),
    reason: v.optional(v.string()),               // ≤ 120
    source: v.union(v.literal("manual"), v.literal("system"), v.literal("external")),
    createdBy: v.optional(v.id("teamMembers")),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"]) // backup/purga
    .index("by_organization_and_date", ["organizationId", "localDate"])
    .index("by_resource_and_date", ["resourceId", "localDate"]),

  schedAppointments: defineTable({
    organizationId: v.id("organizations"),
    serviceId: v.id("schedServices"),
    serviceName: v.string(),                      // retrato no momento da marcação
    variantKey: v.optional(v.string()),
    kind: v.union(v.literal("normal"), v.literal("fit_in"), v.literal("untimed")), // untimed reservado
    startTime: v.number(), endTime: v.number(),   // serviço, UTC ms
    blockStart: v.number(), blockEnd: v.number(), // com folgas
    localDate: v.string(),                        // data local do início
    status: schedStatus,
    origin: schedOrigin,
    contactId: v.optional(v.id("contacts")),
    leadId: v.optional(v.id("leads")),
    conversationId: v.optional(v.id("conversations")),
    contactName: v.optional(v.string()),          // denormalizado para a grade
    guestName: v.optional(v.string()),            // acompanhante sem contato
    partyKey: v.optional(v.string()),             // agendamentos marcados juntos (casal)
    resources: v.array(v.object({                 // ≤ 4; retrato para a grade (não é a ocupação)
      resourceId: v.id("schedResources"), role: v.string(), name: v.string(),
      allocated: v.boolean(),                     // false = em conflito, sem linha em schedAllocations
    })),
    notes: v.optional(v.string()),                // ≤ 500, interno, sanitizado
    forcedRules: v.optional(v.array(v.string())), // avisos aceitos por quem marcou
    needsAttention: v.optional(v.object({ code: v.string(), at: v.number() })),
    outcomePendingSince: v.optional(v.number()),  // job "sem desfecho"
    idempotencyKey: v.optional(v.string()),
    sourceMessageId: v.optional(v.id("messages")),// origem human_message
    rescheduledFromId: v.optional(v.id("schedAppointments")),
    rescheduledToId: v.optional(v.id("schedAppointments")),
    rescheduleOfId: v.optional(v.id("schedAppointments")), // proposta de remarcação aguardando aprovação
    createdBy: v.optional(v.id("teamMembers")),   // membro humano ou IA; ausente = mensagem do aparelho/link
    approvedBy: v.optional(v.id("teamMembers")), approvedAt: v.optional(v.number()),
    clientConfirmedAt: v.optional(v.number()), checkedInAt: v.optional(v.number()),
    completedAt: v.optional(v.number()), noShowAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    cancelledByClass: v.optional(v.union(v.literal("staff"), v.literal("client"), v.literal("ai"), v.literal("system"))),
    cancelReason: v.optional(v.string()),
    cancelledFromStatus: v.optional(schedStatus),  // status de que o cancelamento SAIU (pending_approval + staff = recusado); ausente = desconhecido
    lateCancel: v.optional(v.boolean()),
    reminder: v.optional(v.object({               // fase F
      token: v.string(), nextAt: v.optional(v.number()),
      schedulerFnId: v.optional(v.string()), sentAt: v.optional(v.array(v.number())),
    })),
    icalUid: v.optional(v.string()), icalSequence: v.optional(v.number()),
    // Marcado SOZINHO pela IA (`ai.book: "auto"`: nasceu `scheduled` pela política, sem aprovação humana). Carimbo de
    // nascimento, nunca muda; é o que o teto diário da IA conta (`ai.maxAiBookingsPerOrgPerDay`). Ausente = não.
    aiAutoBooked: v.optional(v.boolean()),
    // B3: mudança feita pelas tools da IA NA CONVERSA (ator `ai`), gravada pela porta: `rescheduled` (no novo da troca),
    // `proposed` (pedido de troca), `cancelled` (cancelamento/desistência confirmados pelo cliente). É o ÚNICO lastro do guard
    // para "remarquei/cancelei" (a equipe registrar "o cliente cancelou" também grava `cancelledByClass: client`) e o que o teto
    // diário de mudanças por contato conta. Ausente = não foi a IA.
    aiChange: v.optional(v.object({
      kind: v.union(v.literal("rescheduled"), v.literal("proposed"), v.literal("cancelled")),
      conversationId: v.id("conversations"),
      at: v.number(),
    })),
    // Sinal exigido na criação (pedido da IA com pessoa nova; em grupo, só na linha principal). Escrita só pela porta.
    deposit: v.optional(v.object({
      newPeople: v.number(),                      // quantas pessoas pagam
      dueAt: v.number(),                          // sem comprovante até aqui, a vaga é solta (congelado na criação)
      remindAt: v.optional(v.number()),
      remindedAt: v.optional(v.number()),
      receiptAt: v.optional(v.number()),          // chegou imagem/arquivo do cliente: "comprovante a conferir" (não prova pagamento)
      receiptMessageId: v.optional(v.id("messages")),
      expiredAt: v.optional(v.number()),          // vaga solta por falta de comprovante
      lateReceiptAt: v.optional(v.number()),      // comprovante chegou depois de solta: a equipe responde e marca de novo
      lateReceiptMessageId: v.optional(v.id("messages")),
    })),
    // Sinal PAGO, registrado por uma pessoa da equipe (não confundir com `deposit`, o prazo do pedido da IA). Em grupo, só na linha principal.
    depositPaid: v.optional(v.object({ cents: v.number(), at: v.number(), by: v.optional(v.id("teamMembers")) })),
    statusChangedAt: v.number(),
    createdAt: v.number(), updatedAt: v.number(),
  })
    // `by_organization` serve ao backup (internalCollectPage pagina por _creationTime) e à purga.
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_start", ["organizationId", "startTime"])
    .index("by_organization_and_status_and_start", ["organizationId", "status", "startTime"])
    .index("by_contact_and_start", ["contactId", "startTime"])
    .index("by_lead_and_start", ["leadId", "startTime"])
    .index("by_organization_and_idempotency", ["organizationId", "idempotencyKey"])
    // Teto diário do que a IA marca sozinha (`ai.maxAiBookingsPerOrgPerDay`): faixa `[início do dia local, ∞)` lida na porta.
    .index("by_organization_and_origin_and_createdAt", ["organizationId", "origin", "createdAt"])
    // Irmãos do grupo (`partyKey` opcional: NUNCA consultar com `undefined`). Remarcar um membro sozinho muda o início dele,
    // então o grupo não se acha pelo horário (cascata do contato excluído).
    .index("by_organization_and_partyKey", ["organizationId", "partyKey"]),

  // Tabela quente. Só agendamento ATIVO tem linha (cancelar/remarcar/faltar apaga).
  schedAllocations: defineTable({
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    resourceId: v.id("schedResources"),
    role: v.string(),
    blockStart: v.number(), blockEnd: v.number(), // chave do índice; com folgas
    coreStart: v.number(), coreEnd: v.number(),   // sem folgas (capacidade dura)
    units: v.number(),
    exclusive: v.optional(v.boolean()),           // true = ocupa o recurso inteiro mesmo se a capacidade subir depois
    partyKey: v.optional(v.string()),             // grupo do agendamento (cópia); recurso `sharedOnlyWithinParty`: outro grupo ocupa tudo
    // A3e: gravada só pela porta quando a capacidade do recurso foi REDUZIDA com esta linha já em andamento (núcleo começou
    // antes da mudança) e ela não foi solta: o excesso de quem já começou é tolerado até acabar (o verificador a isenta).
    capacityGrandfatheredAt: v.optional(v.number()),
  })
    .index("by_resource_and_start", ["resourceId", "blockStart"])
    .index("by_appointment", ["appointmentId"]),

  // Estado pequeno dos jobs da agenda, 1 linha por org (fora do doc da org para não invalidar as
  // queries reativas que a leem). Derivado/efêmero: fora do backup, apagado na purga.
  schedJobState: defineTable({
    organizationId: v.id("organizations"),
    lastOutcomeNoticeDate: v.optional(v.string()), // data local ("AAAA-MM-DD") do último aviso "sem desfecho", mesmo com N = 0
    lastAiCapNoticeDate: v.optional(v.string()),   // data local do último aviso "a IA atingiu o teto do dia" (um por dia por org)
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  // Mensagem da agenda ao CLIENTE (item 8): uma linha por aviso decidido (enviado ou não, com o motivo). Idempotência por
  // `dedupeKey` (mesmo ato = um aviso; grupo = um aviso), registro sem texto de mensagem nem telefone. Entrada única:
  // `lib/schedCustomerNoticeOps.ts`. Fora do backup (registro técnico; o rastro fica em `auditLogs` e na mensagem).
  schedCustomerNotices: defineTable({
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),     // alvo do ato (o NOVO na remarcação; o proposto na proposta)
    event: customerNoticeEventValidator,
    dedupeKey: v.string(),
    groupKey: v.optional(v.string()),             // `partyKey` do grupo: uma mensagem para o titular
    proposal: v.optional(v.boolean()),
    fromPending: v.optional(v.boolean()),
    previousAppointmentId: v.optional(v.id("schedAppointments")),
    startTime: v.number(),                        // início do alvo no momento do ato (envio confere que não mudou)
    previousStartTime: v.optional(v.number()),
    // RECONCILIAÇÃO (linha que não é proposta): UMA linha `pending` por cadeia de remarcação. Todo ato da equipe na janela
    // só atualiza esta linha e reagenda UMA entrega (`version`); a entrega compara o que o cliente CONHECE
    // (`knownStatus` + `knownStartTime`) com o estado atual do agendamento vivo da cadeia (`chainIds`) e manda no máximo
    // uma mensagem com a diferença. Linha antiga sem `chainKey` (ou proposta) segue a conferência por ato.
    knownStartTime: v.optional(v.number()),
    knownStatus: v.optional(v.union(v.literal("pending"), v.literal("booked"), v.literal("cancelled"))),
    chainKey: v.optional(v.string()),             // id do primeiro agendamento da cadeia de remarcação
    chainIds: v.optional(v.array(v.id("schedAppointments"))),
    // Escolha do ÚLTIMO ato (desfazer não muda): avisar, "não avisar desta vez", já dito no chat, API sem opt-in.
    choice: v.optional(
      v.union(v.literal("notify"), v.literal("skipped_by_actor"), v.literal("already_told_in_chat"), v.literal("api_not_requested"))
    ),
    // Escolha do ato ANTERIOR ao último: o desfazer do último volta a ela.
    prevChoice: v.optional(
      v.union(v.literal("notify"), v.literal("skipped_by_actor"), v.literal("already_told_in_chat"), v.literal("api_not_requested"))
    ),
    version: v.optional(v.number()),              // carimbo da entrega agendada (entrega antiga = no-op)
    lastActAt: v.optional(v.number()),
    // O que o cliente passou a conhecer quando esta linha fechou (enviada ou já dita no chat): base da próxima linha.
    toldStatus: v.optional(v.union(v.literal("pending"), v.literal("booked"), v.literal("cancelled"))),
    toldStartTime: v.optional(v.number()),
    // O cliente mudou o horário por conta própria (IA, link, "o cliente cancelou") depois que esta linha fechou: a
    // próxima não herda `known`/`told` dela.
    knownResetAt: v.optional(v.number()),
    // Ato da IA (a pedido do cliente) nesta linha, ainda sem saber se a resposta da IA saiu: conversa, relógio do ato e o
    // estado em que ele deixou o horário. Na entrega: resposta da IA gravada depois do ato = o cliente sabe esse estado
    // (`customer_changed` se nada mudou depois); sem resposta = avisa como ato da equipe.
    aiAct: v.optional(
      v.object({
        conversationId: v.id("conversations"),
        at: v.number(),
        status: v.union(v.literal("pending"), v.literal("booked"), v.literal("cancelled")),
        startTime: v.number(),
      })
    ),
    actorMemberId: v.optional(v.id("teamMembers")),
    actorVia: v.string(),                         // app | copilot | telegram | rest | mcp | attendant
    status: v.union(v.literal("pending"), v.literal("sent"), v.literal("skipped")),
    reason: v.optional(customerNoticeSkipReasonValidator),
    conversationId: v.optional(v.id("conversations")),
    messageId: v.optional(v.id("messages")),
    channel: v.optional(v.string()),              // WhatsApp | Instagram | Messenger (rótulo)
    createdAt: v.number(),                        // = relógio do ato
    decidedAt: v.optional(v.number()),
  })
    .index("by_organization_and_dedupe_key", ["organizationId", "dedupeKey"])
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    .index("by_appointment", ["appointmentId"])
    .index("by_organization_and_group_key", ["organizationId", "groupKey"])
    .index("by_organization_and_chain_key", ["organizationId", "chainKey"]),

  // Lembrete ao cliente antes do horário (melhorias B2, item 9). UMA linha por (agendamento ou grupo, tipo): a `dedupeKey` é
  // a idempotência (a linha nasce na MESMA transação que grava a mensagem). Sem texto nem telefone.
  schedReminders: defineTable({
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),     // o titular (quem tem contato) do grupo
    kind: v.union(v.literal("day_before"), v.literal("hours_before")),
    dedupeKey: v.string(),
    groupKey: v.optional(v.string()),
    startTime: v.number(),
    status: v.union(v.literal("sent"), v.literal("skipped")),
    reason: v.optional(v.string()),               // lista fechada em `lib/schedReminder.ts`
    conversationId: v.optional(v.id("conversations")),
    messageId: v.optional(v.id("messages")),
    channel: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_organization_and_dedupe_key", ["organizationId", "dedupeKey"])
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    .index("by_appointment", ["appointmentId"])
    .index("by_organization_and_group_key", ["organizationId", "groupKey"]),

  schedConflicts: defineTable({
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    kind: v.union(v.literal("resource_closed"), v.literal("capacity"), v.literal("human_confirm"), v.literal("resource_removed")),
    status: v.union(v.literal("open"), v.literal("resolved"), v.literal("dismissed")),
    resourceId: v.optional(v.id("schedResources")),
    // A3c: todos os recursos que saíram do agendamento (fechar a org/um tipo pode tirar sala E profissional: 1 linha por agendamento).
    resourceIds: v.optional(v.array(v.id("schedResources"))),
    localDate: v.optional(v.string()),
    suggestions: v.optional(v.array(v.object({ startTime: v.number(), resourceIds: v.array(v.id("schedResources")) }))), // ≤ 3
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()), resolvedBy: v.optional(v.id("teamMembers")),
    // A3d: COMO foi encerrado (rescheduled, cancelled, approved, no_show, resource_changed, restored, undone, manual, dismissed_no_appointment).
    resolution: v.optional(v.string()),
  })
    .index("by_organization_and_status_and_created", ["organizationId", "status", "createdAt"])
    // A3c: conflitos abertos de um intervalo de datas (reabrir recurso reavalia só estes). `localDate` sempre definido nas linhas do fechamento.
    .index("by_organization_and_status_and_date", ["organizationId", "status", "localDate"])
    .index("by_appointment", ["appointmentId"]),

  // A3c: resumo de cada fechamento/remoção de recurso (progresso dos lotes e resultado final). 1 linha pequena por
  // fechamento; derivado/efêmero: fora do backup, apagado na purga.
  schedClosureRuns: defineTable({
    organizationId: v.id("organizations"),
    kind: v.union(v.literal("resource_closed"), v.literal("resource_removed"), v.literal("capacity")), // A3e: `capacity` = excedente solto ao reduzir a capacidade
    resourceId: v.optional(v.id("schedResources")),
    resourceKind: v.optional(v.union(v.literal("person"), v.literal("room"), v.literal("equipment"))),
    fromLocalDate: v.string(),
    toLocalDate: v.string(),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    // `failed`: a varredura lançou ou o limite de lotes estourou: parte dos agendamentos pode NÃO ter sido tratada (`failure` diz por quê).
    failure: v.optional(v.string()),
    truncated: v.optional(v.boolean()),
    total: v.number(),                 // agendamentos conhecidos (ao concluir = processed)
    totalIsPartial: v.boolean(),       // true = ainda há mais por achar (total é "pelo menos")
    processed: v.number(),
    reallocated: v.number(),
    conflicts: v.number(),
    failed: v.number(),                // itens cujo tratamento lançou erro (viraram conflito)
    exceptionIds: v.optional(v.array(v.id("schedExceptions"))),
    createdBy: v.optional(v.id("teamMembers")),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index("by_organization_and_created", ["organizationId", "createdAt"]),

  // Estado da agenda POR CONVERSA (fora do doc quente `conversations`).
  schedConversationState: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    offerSeq: v.number(),                         // último número emitido (h{n})
    offers: v.array(v.object({                    // ≤ 9
      code: v.string(), batch: v.number(),
      serviceId: v.id("schedServices"), variantKey: v.optional(v.string()),
      startTime: v.number(), resourceIds: v.array(v.id("schedResources")),
      rescheduleOfId: v.optional(v.id("schedAppointments")),
      issuedAt: v.number(), expiresAt: v.number(),
      people: v.optional(v.number()),             // D1: busca para 2–4 pessoas; a reserva carrega o tamanho do grupo da OFERTA (D2: bookPartyCore, sempre aguardando a equipe)
      placement: v.optional(v.union(v.literal("together"), v.literal("split"))), // grupo em serviço com `splitParty`: o que a oferta disse ao cliente
      professional: v.optional(v.string()),       // D2: nome do profissional/sala que o CLIENTE pediu e a busca honrou (filtro + reserva sem troca); ausente = a oferta não nomeia ninguém
      shownAt: v.optional(v.number()),            // D1: instante em que a mensagem com este horário FOI ENVIADA (sem isso a oferta não vale)
    })),
    slotTakenCount: v.optional(v.number()),       // repasse automático no 2º
    findCalls: v.optional(v.object({ windowStart: v.number(), count: v.number() })), // D1: teto de consultas por hora
    // B3: intenção de cancelar/desistir aguardando a confirmação do cliente (uma por conversa; `code` c{n}, vale 30 min e só com `shownAt` < última mensagem dele)
    pendingCancel: v.optional(v.object({
      appointmentId: v.id("schedAppointments"), at: v.number(),
      code: v.optional(v.string()),
      kind: v.optional(v.union(v.literal("cancel"), v.literal("withdraw"))),
      startTime: v.optional(v.number()),
      expiresAt: v.optional(v.number()),
      prompt: v.optional(v.string()),             // B3 (re-revisão do PR #231): a pergunta canônica do servidor; só a mensagem com este texto (e a marca do código) ganha `shownAt`
      shownAt: v.optional(v.number()),
    })),
    cancelSeq: v.optional(v.number()),            // B3: último número de intenção emitido (c{n}); nunca recua
    proposal: v.optional(v.object({               // horário proposto pelo humano, aguardando o cliente
      localDate: v.optional(v.string()), timeMin: v.optional(v.number()),
      serviceId: v.optional(v.id("schedServices")),
      fromMessageId: v.id("messages"), at: v.number(), expiresAt: v.number(), // 48 h
    })),
    groupAskedAt: v.optional(v.number()),         // a recusa `pedido_de_grupo` foi emitida (a IA perguntou quantas pessoas): a busca seguinte vale como vier (6 h)
    updatedAt: v.number(),
  }).index("by_conversation", ["conversationId"]),

  // Uma linha por mensagem do humano que passou no pré-filtro. Nunca guarda o texto.
  schedInterpretations: defineTable({
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    messageId: v.id("messages"),
    act: v.string(),                              // confirmou|propos|remarcou|cancelou|informativo|nenhum
    parsed: v.object({ localDate: v.optional(v.string()), timeMin: v.optional(v.number()), serviceId: v.optional(v.id("schedServices")) }),
    checks: v.object({
      parser: v.boolean(), llm: v.optional(v.boolean()), agree: v.optional(v.boolean()),
      // C1: demais condições do §8.1 (proposta coincidente; serviço inequívoco).
      proposal: v.optional(v.boolean()), service: v.optional(v.boolean()),
    }),
    // C1: `pending` = aguardando a segunda leitura (LLM); nunca aparece na fila da equipe.
    decision: v.union(v.literal("created"), v.literal("approved_existing"), v.literal("confirmed_existing"),
                      v.literal("proposed"), v.literal("proposal_saved"), v.literal("ignored"), v.literal("pending")),
    status: v.union(v.literal("open"), v.literal("accepted"), v.literal("dismissed"), v.literal("expired"), v.literal("done"), v.literal("pending")),
    // Criado: o agendamento novo. Proposta de remarcar/cancelar: o agendamento-alvo (quando único).
    appointmentId: v.optional(v.id("schedAppointments")),
    outcome: v.optional(v.union(v.literal("kept"), v.literal("edited"), v.literal("undone"), v.literal("accepted"), v.literal("dismissed"))),
    // C1: por que NÃO criou sozinho (código curto, sem texto de mensagem).
    reason: v.optional(v.string()),
    answeredBy: v.optional(v.id("teamMembers")),
    answeredAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_message", ["messageId"])
    .index("by_conversation_and_status", ["conversationId", "status"])
    .index("by_organization_and_created", ["organizationId", "createdAt"])
    // C1: a lista geral de sugestões abertas não pode se perder entre as linhas `ignored`/`done` (a org com muita conversa).
    .index("by_organization_and_status_and_created", ["organizationId", "status", "createdAt"]),

  // ── Painel v2 ──
  // Contadores do painel por (conta, dia UTC, métrica, dimensão), com 24 casas de hora UTC (o fuso
  // entra na leitura, `lib/metricsRead.ts`). Escrita SÓ por `lib/metricsRollup.ts` (guard
  // `metricsRollupPort.test.ts`), e só com a env `METRICS_ROLLUP` ligada. Derivada: reconstruível por
  // `opsMetrics:internalBackfillMetrics`. Ver docs/architecture/dashboard.md.
  metricsDaily: defineTable({
    organizationId: v.id("organizations"),
    day: v.string(), // AAAA-MM-DD (UTC)
    metric: v.string(), // chave de `lib/metricsCatalog.ts`
    dim: v.string(), // "" = sem dimensão
    hours: v.array(v.number()), // 24 casas: contagem ou soma por hora UTC
    total: v.number(), // soma de `hours`
    updatedAt: v.number(),
    // Reservado para fragmentar a linha sob contenção sem migração (ausente = linha única).
    shard: v.optional(v.number()),
  }).index("by_organization_and_metric_and_day_and_dim", ["organizationId", "metric", "day", "dim"]),

  // ── Equipe, Relatórios e Painel ──
  // Contadores por (conta, dia LOCAL da conta, pessoa). O dia segue o fuso da conta na hora da escrita, ao
  // contrário de `metricsDaily` (UTC): não some as duas. Escrita SÓ por `lib/memberMetrics.ts` (guard
  // `memberMetricsPort.test.ts`), numa tarefa agendada e só com a env `METRICS_MEMBER_ROLLUP` ligada.
  // Derivada. Ver docs/architecture/dashboard.md.
  metricsMemberDaily: defineTable({
    organizationId: v.id("organizations"),
    day: v.string(), // AAAA-MM-DD no fuso da conta
    memberKey: v.string(), // id do membro | "device" (celular de número sem dono efetivo) | "shared" | "none"
    msgsApp: v.number(),
    msgsDevice: v.number(),
    replyCount: v.number(),
    replySumMs: v.number(),
    replyBuckets: v.array(v.number()), // 7 faixas, na ordem de `REPLY_TIME_BUCKETS`
    won: v.number(),
    lost: v.number(),
    wonValue: v.optional(v.record(v.string(), v.number())), // por moeda
    approx: v.optional(v.boolean()), // refeita pelo backfill
    updatedAt: v.number(),
  })
    .index("by_organization_and_day_and_member", ["organizationId", "day", "memberKey"])
    .index("by_organization_and_member_and_day", ["organizationId", "memberKey", "day"]),

  // Ordem e tamanho dos cartões do Painel e de Relatórios, e as páginas próprias (documento com `title`).
  // `scope: "org"` sem `memberId` = padrão da conta; `"member"` = da pessoa. `pageKey` ausente = página
  // padrão da superfície. `widgetId`/`config` são strings: o catálogo (`lib/widgetCatalog.ts`) cresce e a
  // conferência mora em `lib/dashboardLayout.ts`. É configuração: entra no backup.
  dashboardLayouts: defineTable({
    organizationId: v.id("organizations"),
    surface: v.union(v.literal("painel"), v.literal("relatorios")),
    scope: v.union(v.literal("org"), v.literal("member")),
    memberId: v.optional(v.id("teamMembers")),
    // Só no padrão da conta do Painel (um por papel). Ausente nele = documento antigo, do gestor.
    role: v.optional(v.union(v.literal("gestor"), v.literal("atendente"))),
    pageKey: v.optional(v.string()),
    title: v.optional(v.string()),
    schemaVersion: v.number(),
    baseTemplate: v.optional(v.string()),
    items: v.array(v.object({
      key: v.string(),
      widgetId: v.string(),
      size: v.union(v.literal("P"), v.literal("M"), v.literal("G")),
      hidden: v.optional(v.boolean()),
      config: v.optional(v.object({
        metric: v.string(),
        splitBy: v.optional(v.string()),
        period: v.string(),
        view: v.string(),
        fieldKey: v.optional(v.string()),
        title: v.optional(v.string()),
      })),
    })),
    updatedAt: v.number(),
    updatedBy: v.id("teamMembers"),
  })
    .index("by_organization", ["organizationId"]) // paginação do backup e purgas
    .index("by_organization_and_surface_and_member", ["organizationId", "surface", "memberId"]),

  // Registro de atribuição: uma linha por atribuição do lead a uma PESSOA (IA não tem linha). Escrita SÓ por
  // `lib/leadAssign.ts` (guard `leadAssignmentsPort.test.ts`) e só com a env `LEAD_ASSIGNMENT_LEDGER` ligada. Não é
  // derivada: entra no backup. Como ler cada caso: docs/architecture/leads-pipeline.md.
  leadAssignments: defineTable({
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    memberId: v.id("teamMembers"),
    assignedAt: v.number(),
    assignedBy: v.optional(v.id("teamMembers")), // ausente = sistema
    // `LeadAssignVia` + `LeadInitialAssignVia` (lib/leadAssign.ts) + "backfill".
    via: v.union(
      v.literal("app"), v.literal("rest"), v.literal("bulk"), v.literal("copilot"), v.literal("assume"),
      v.literal("handoff"), v.literal("handoff_reply"), v.literal("return_to_ai"), v.literal("undo"),
      v.literal("create"), v.literal("form"), v.literal("start"), v.literal("inbound"), v.literal("backfill")
    ),
    handoffId: v.optional(v.id("handoffs")),
    requestedAt: v.optional(v.number()), // criação do repasse
    firstReplyAt: v.optional(v.number()),
    firstReplyBy: v.optional(v.id("teamMembers")), // ausente com `firstReplyAt` = celular de número sem dono efetivo
    firstReplyVia: v.optional(v.union(v.literal("app"), v.literal("device"))),
    creditFallback: v.optional(v.literal("admin")), // escolhido por falta de opção: não conta como recebido; fechamento "shared", salvo se a pessoa respondeu ou fechou
    endedAt: v.optional(v.number()),
    endReason: v.optional(
      v.union(v.literal("reassigned"), v.literal("unassigned"), v.literal("returned_to_ai"), v.literal("undone"), v.literal("lead_closed"))
    ),
    approx: v.optional(v.boolean()), // veio do backfill, ou da op em massa de repasses (`assignedAt` = hora da op)
  })
    .index("by_organization", ["organizationId"]) // paginação do backup (`exports.internalCollectPage`)
    .index("by_organization_and_assigned_at", ["organizationId", "assignedAt"])
    .index("by_organization_and_member_and_assigned_at", ["organizationId", "memberId", "assignedAt"])
    .index("by_organization_and_via_and_assigned_at", ["organizationId", "via", "assignedAt"]) // primeira linha ao vivo (`loadMeasuredSince`)
    .index("by_lead", ["leadId"]),
};

export default defineSchema({
  ...authTables,
  // `users` é do Convex Auth; só acrescentamos busca de texto para o painel /admin (additivo).
  users: authTables.users
    .searchIndex("search_name", { searchField: "name" })
    .searchIndex("search_email", { searchField: "email" }),
  ...applicationTables,
  ...platformTables,
  ...supportTables,
});
