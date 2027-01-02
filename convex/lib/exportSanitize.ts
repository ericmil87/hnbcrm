/**
 * Denylist central de segredos do export (plano de export/import, seções 7 e 8).
 *
 * Puro (sem deps Convex, sem deps npm) para ser testável isoladamente. Todo
 * documento que sai da organização — hoje o backup completo JSON — passa por
 * `sanitizeDocument()` antes de ser serializado, e o teste de build
 * `convex/exportSecurity.test.ts` re-escaneia o resultado com
 * `findSecretPaths()`: se um campo proibido escapar, o build quebra (mesmo
 * espírito do `convex/secretScan.test.ts`).
 *
 * Duas camadas:
 *  1. **Padrão de nome** — qualquer chave que contenha `secret`, `token`,
 *     `keyHash`, `apiKey`, `password`, `credential`, `privateKey` ou
 *     `encrypted` (sem caixa/pontuação) é removida, em qualquer profundidade.
 *  2. **Caminho explícito** — `<tabela>.<campo>[.<campo>…]` da DENY_PATHS, para
 *     o que não casa por nome (ex.: `teamMembers.userId`, que liga o backup à
 *     tabela de auth).
 */

/** Tabelas que NUNCA entram no backup completo (seção 7 do plano). */
export const EXCLUDED_BACKUP_TABLES: readonly string[] = [
  // Agenda v2: ocupação (derivada dos agendamentos), conflitos abertos, ofertas por conversa (30 min)
  // e registro de interpretação de mensagem (sem texto). Recomputáveis ou efêmeros.
  "schedAllocations",
  "schedConflicts",
  "schedConversationState",
  "schedInterpretations",
  // Carimbo do aviso diário "sem desfecho" (1 linha por org): estado de job, recomputável.
  "schedJobState",
  // A3c: resumo de cada fechamento de recurso (progresso dos lotes): estado de job, recomputável.
  "schedClosureRuns",
  // Item 8: registro técnico dos avisos ao cliente (idempotência e motivo de não envio; sem texto nem telefone). O rastro
  // auditável fica em `auditLogs` e na própria mensagem; restaurar linhas não reenviaria nada, mas também não serve.
  "schedCustomerNotices",
  // Melhorias B2 (item 9): registro técnico dos lembretes ao cliente (idempotência e motivo); mesmo critério dos avisos.
  "schedReminders",
  // Catálogo: rodadas de importação e o "antes" de cada produto (para desfazer): dado de trabalho.
  "catalogImportRuns",
  "catalogImportChanges",
  // Catálogo: produtos oferecidos por conversa (medição da recomendação): efêmero.
  "catalogOffers",
  // Catálogo: produtos que a equipe enviou pelo chat (medição do envio da equipe): efêmero.
  "catalogProductSends",
  // Catálogo: avisos da equipe sobre um item ("preço errado"): fila de trabalho interna, sem valor num restore.
  "catalogItemFlags",
  // Catálogo: vocabulário da busca, total de itens e opções de filtro: derivados de `catalogItems`, refeitos pela escrita ou pelo backfill.
  "catalogWords",
  "catalogTotals",
  "catalogFacets",
  // Chaves de idempotência da REST (send-template): registro técnico de 24 h, sem valor num restore.
  "restIdempotencyKeys",
  // Feed de eventos para puxar (frente M): cópia técnica dos eventos (7 dias) e o interruptor; restaurar não serve.
  "eventFeed",
  "eventFeedSettings",
  "eventFeedMaintenance",
  // Dono de um anexo do Copiloto do painel (15 min): aponta para o storage deste deployment.
  "copilotUploads",
  // Textos automáticos do aparelho já reconhecidos (só hash): aprendido de novo pelo uso.
  "deviceAutoTexts",
  // Contadores do teto de envio de agente pela REST (janelas de 1 min/1 h): estado técnico, sem valor num restore.
  "agentSendCounters",
  "apiKeys",
  "orgSecrets",
  // Descriptor CIFRADO da mídia de grupo não baixada (carrega o `MediaKey`).
  "deferredGroupMedia",
  "channelConfigs",
  "aiReplyQueue",
  "aiPacing",
  // Estado efêmero da conversa (presença/lock da IA/pacing — fase 4b), recomputável.
  "conversationRuntime",
  "channelPacing",
  // Foto de perfil do WhatsApp (derivada, aponta para o storage DESTE deployment) e
  // o ritmo das buscas por canal.
  "contactAvatars",
  "groupAvatars",
  "channelAvatarPacing",
  "agentRuns",
  // Contador mensal de uso/custo de IA (v0.69) — derivado de `agentRuns`.
  "aiUsageMonthly",
  // Billing (B1): dados comerciais da assinatura (CPF/CNPJ, e-mail de cobrança, ids do
  // provedor) e pacotes pré-pagos. Não são dados de negócio da org para restaurar.
  "orgSubscriptions",
  // 7b: aceites dos Termos (userId, userAgent): prova de consentimento, não dado de negócio.
  "termsAcceptances",
  // Cobrança (Asaas): ingestão de webhook da plataforma e faturas (derivadas do gateway).
  "billingWebhookEvents",
  "billingInvoices",
  // B7a: registro anti-abuso do teste de 30 dias (userId).
  "trialGrants",
  "usageCredits",
  // Billing (B2): extrato de atendimentos IA (derivado de `agentRuns`) e medidor de envios.
  "aiAttendances",
  "orgUsageMonthly",
  // Contador agregado de armazenamento (onda 2 de I/O) — derivado de `files`.
  "orgStorageUsage",
  // Painel v2: contadores do painel, derivados (reconstruíveis por `opsMetrics:internalBackfillMetrics`).
  "metricsDaily",
  // Equipe, Relatórios e Painel: contadores por pessoa, derivados de mensagens e fechamentos.
  "metricsMemberDaily",
  "agentEvals",
  "copilotThreads",
  "copilotMessages",
  // Onboarding v2 (P2.3): conversa da configuração inicial e contador de páginas lidas.
  "onboardingMessages",
  "onboardingSiteReads",
  "pendingActions",
  "notifications",
  "notificationSeen",
  "notificationPreferences",
  // Web Push (E1): endpoint + chaves do aparelho (capacidade de enviar para
  // ele), vínculo por membership e contadores técnicos.
  "pushSubscriptions",
  "pushSubscriptionMembers",
  "pushDeliveryStats",
  "onboardingProgress",
  "scheduledMessages",
  "forms",
  "formSubmissions",
  "formPartials",
  "formExperiments",
  "formExperimentVariants",
  "files",
  "leadDocuments",
  "auditLogs",
  "exportJobs",
  "importJobs",
  "importJobBatches",
  // PR6: fila transitória das linhas escolhidas na importação do celular.
  "importStagedRows",
  "users",
  "authAccounts",
  "authSessions",
  "authRefreshTokens",
  "authVerificationCodes",
  "authVerifiers",
  "authRateLimits",
  // Copiloto no Telegram (F0): vínculos/chat ids de terceiro, códigos de uso
  // único, registro técnico de updates/envios e contadores — nada disso é dado
  // de negócio da org, e chat ids/hashes não devem sair num arquivo.
  "telegramLinks",
  "telegramChats",
  "telegramLinkCodes",
  "telegramUpdates",
  "telegramDeliveries",
  "telegramPacing",
  "telegramOrgQuota",
  "telegramReconnects",
  "telegramRelayBuffer",
  "telegramAutoSteps",
  "telegramSuggestions",
  // Webhooks de saída: fila/histórico técnico das entregas, corpos guardados para nova
  // tentativa (7 dias) e estado do worker. Registro técnico, sem valor num restore.
  "webhookDeliveries",
  "webhookPayloads",
  "webhookDeliveryState",
  "webhookDeliveryHealth",
];

/**
 * Padrões de nome de campo proibidos (aplicados ao nome normalizado — minúsculo
 * e sem pontuação, de modo que `access_token`, `accessToken` e `Access-Token`
 * caem todos no mesmo teste).
 */
export const SECRET_KEY_PATTERNS: readonly RegExp[] = [
  /secret/,
  /token/,
  /keyhash/,
  /apikey/,
  /password/,
  /passwd/,
  /credential/,
  /privatekey/,
  /encrypted/,
];

/**
 * Caminhos removidos independentemente do nome do campo.
 * Um caminho cobre a si mesmo e tudo abaixo dele.
 */
export const DENY_PATHS: readonly string[] = [
  // Segredo de assinatura do webhook (redundante com o padrão `secret`, mantido
  // explícito porque é o caso citado no plano).
  "webhooks.secret",
  // Foto exibida: URL do storage deste deployment (derivada, nunca restaurável).
  "contacts.avatarUrl",
  // Foto da sala: URL do storage e carimbo de conferência (derivados de `groupAvatars`).
  "conversations.groupAvatarUrl",
  "groupChats.pictureUrl",
  "groupChats.avatarNextCheckAt",
  // Vínculo com a tabela de auth — o backup não expõe contas de usuário.
  "teamMembers.userId",
  // Rota BYO de LLM: aponta para a chave cifrada em `orgSecrets`.
  "organizations.settings.aiConfig.providerConfig.byo",
  // Plano gravado na org (billing): restaurar um backup não pode trazer plano/priceLock.
  "organizations.billing",
  // Estado do worker de campanha (id de scheduled function + token do tick):
  // sem valor fora do deployment e o token já cai no padrão `token`.
  "campaigns.schedulerFnId",
  "campaigns.tickToken",
  // Mesma coisa nas publicações programadas em grupo (`tickToken` já cai no
  // padrão `token`; o id da scheduled function ficou de fora na F3).
  "groupPosts.schedulerFnId",
];

const MAX_DEPTH = 24;

/** minúsculas, só letras e dígitos (`access_token` → `accesstoken`). */
export function normalizeFieldName(key: string): string {
  return String(key ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** `true` se o nome do campo casa com a denylist de padrões. */
export function isSecretKey(key: string): boolean {
  const normalized = normalizeFieldName(key);
  if (normalized === "") return false;
  return SECRET_KEY_PATTERNS.some((pattern) => pattern.test(normalized));
}

/** `true` se o caminho (ou um ancestral dele) está na DENY_PATHS. */
export function isDeniedPath(path: string): boolean {
  if (!path) return false;
  return DENY_PATHS.some((denied) => path === denied || path.startsWith(`${denied}.`));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Copia `value` removendo recursivamente tudo que casa com a denylist.
 * `path` é o caminho do valor (itens de array herdam o caminho do array, de modo
 * que `webhooks.secret` vale tanto para o doc solto quanto para a lista).
 */
export function sanitizeValue(value: unknown, path = "", depth = 0): unknown {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, path, depth + 1));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      const childPath = path ? `${path}.${key}` : key;
      if (isSecretKey(key) || isDeniedPath(childPath)) continue;
      out[key] = sanitizeValue(child, childPath, depth + 1);
    }
    return out;
  }
  return value;
}

/** Sanitiza um documento de `table` (o nome da tabela ancora os DENY_PATHS). */
export function sanitizeDocument(
  table: string,
  doc: Record<string, unknown>
): Record<string, unknown> {
  return sanitizeValue(doc, table) as Record<string, unknown>;
}

/** Sanitiza o mapa `{ tabela: [docs] }` inteiro de uma vez. */
export function sanitizeEntities(
  entities: Record<string, Array<Record<string, unknown>>>
): Record<string, Array<Record<string, unknown>>> {
  const out: Record<string, Array<Record<string, unknown>>> = {};
  for (const [table, docs] of Object.entries(entities ?? {})) {
    out[table] = (docs ?? []).map((doc) => sanitizeDocument(table, doc));
  }
  return out;
}

/**
 * Varredura de verificação: devolve os caminhos que AINDA violam a denylist.
 * Um backup sanitizado tem que devolver `[]` — é o que o teste de build cobra.
 */
export function findSecretPaths(value: unknown, path = "", depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  const hits: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) hits.push(...findSecretPaths(item, path, depth + 1));
    return hits;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (isSecretKey(key) || isDeniedPath(childPath)) {
        hits.push(childPath);
        continue;
      }
      hits.push(...findSecretPaths(child, childPath, depth + 1));
    }
  }
  return hits;
}
