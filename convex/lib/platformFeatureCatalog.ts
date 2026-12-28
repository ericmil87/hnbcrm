// Catálogo de "Uso por funcionalidade" do painel /admin (adoção por org). Módulo PURO, sem
// imports do Convex: o front importa daqui as CHAVES, a ORDEM e os GRUPOS (rótulos PT-BR são do
// front). Cada chave é estável (snake_case); a regra de "em uso" de cada uma está em `definition`
// e é implementada em `evaluateOrgFeatures` (`lib/platformFeatureUsage.ts`, paridade testada).
// Decisões e custo: docs/architecture/platform-admin.md ("Uso por funcionalidade").

export const FEATURE_GROUPS = ["channels", "ai", "messaging", "agenda", "work", "integrations", "workspace"] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number];

export interface FeatureSpec {
  key: string;
  group: FeatureGroup;
  /** O que significa "em uso" (documentação; o front usa só `key`/`group`). */
  definition: string;
  /** Unidade do volume por org (`null` = a funcionalidade não tem volume). */
  volumeUnit: "attendances_month" | "campaign_sends_month" | "items" | null;
  /** O volume por org é exato (medidor) e por isso SOMA na frota. Contagens com teto ("n+") não somam. */
  fleetVolume: boolean;
}

const f = (
  key: string,
  group: FeatureGroup,
  definition: string,
  volumeUnit: FeatureSpec["volumeUnit"] = null,
  fleetVolume = false,
): FeatureSpec => ({ key, group, definition, volumeUnit, fleetVolume });

export const FEATURES: readonly FeatureSpec[] = [
  // channels
  f("whatsapp_connected", "channels", "ao menos um número de WhatsApp conectado agora (bridge: sessão conectada; Meta: ativo)", "items"),
  f("whatsapp_bridge", "channels", "ao menos um WhatsApp por bridge (não oficial) conectado agora", "items"),
  f("whatsapp_official_api", "channels", "ao menos um WhatsApp pela API oficial (Meta) ativo", "items"),
  f("instagram_connected", "channels", "ao menos uma conta de Instagram ativa", "items"),
  f("messenger_connected", "channels", "ao menos uma página de Messenger ativa", "items"),
  // ai
  f("ai_attendant", "ai", "IA ativa (ligada + aceite LGPD + atendente não desligado) e ao menos um atendente IA configurado; volume = atendentes", "items"),
  f("ai_mode_autopilot", "ai", "atendente IA ativo com ao menos um atendente em piloto automático", "items"),
  f("ai_mode_suggest", "ai", "atendente IA ativo com ao menos um atendente em rascunho (sugere, humano envia)", "items"),
  f("ai_mode_classify", "ai", "atendente IA ativo com ao menos um atendente só classificando", "items"),
  f("ai_attendances_month", "ai", "atendimentos de IA no mês corrente OU no anterior (UTC) > 0, para o dia 1 não zerar a frota (volume = mês corrente; medidores orgUsageMonthly + aiUsageMonthly)", "attendances_month", true),
  f("ai_followups", "ai", "a IA já executou ou tem armado ao menos um follow-up; volume = concluídos (com teto)", "items"),
  f("ai_vision", "ai", "IA ativa com leitura de imagens ligada; último uso = última chamada de visão", null),
  f("ai_voice_reply", "ai", "IA ativa com atendente configurado e resposta em áudio ligada", null),
  f("ai_group_agent", "ai", "IA ativa com agente de grupo ligado", null),
  f("ai_copilot", "ai", "o copiloto já rodou ao menos uma vez (agentRuns kind copilot); último uso = última run", null),
  // messaging
  f("campaigns", "messaging", "ao menos uma campanha criada ou envio de campanha no mês corrente ou no anterior; volume = envios no mês corrente", "campaign_sends_month", true),
  f("whatsapp_groups", "messaging", "ao menos um grupo de WhatsApp monitorado (só existência: documentos grandes, sem volume)", null),
  f("group_posts", "messaging", "ao menos uma publicação programada em grupo ativa (só existência: documentos grandes, sem volume)", null),
  // agenda
  f("agenda_module", "agenda", "módulo Agenda (scheduling) ligado", null),
  f("agenda_appointments", "agenda", "ao menos um agendamento existe (só existência: documentos grandes, sem volume)", null),
  f("agenda_ai_booking_on", "agenda", "Agenda ligada + atendente IA ativo (com membro) + marcação pela IA não desligada (padrão: propõe)", null),
  f("agenda_ai_booked", "agenda", "existe agendamento criado pela IA (origin ai); último uso = o mais recente", null),
  // work
  f("tasks", "work", "ao menos uma tarefa/lembrete (inclui as criadas por automação) (só existência: documentos grandes, sem volume)", null),
  f("task_projects", "work", "ao menos um projeto de tarefas (só existência: documentos grandes, sem volume)", null),
  f("forms_published", "work", "ao menos um formulário publicado (só existência: documentos grandes, sem volume)", null),
  f("forms_submissions", "work", "ao menos uma resposta de formulário recebida; último uso = a mais recente", null),
  f("import_used", "work", "ao menos uma importação concluída; último uso = a mais recente", null),
  // integrations
  f("api_keys", "integrations", "ao menos uma chave de API ativa; volume = chaves ativas (com teto)", "items"),
  f("api_used", "integrations", "alguma chave de API já foi usada (REST e MCP usam as mesmas chaves, sem distinção); último uso = lastUsed", null),
  f("webhooks_outgoing", "integrations", "ao menos um webhook de saída ativo; último uso = último disparo", "items"),
  f("telegram_linked", "integrations", "ao menos um membro com o Telegram vinculado (ativo); volume = vínculos (com teto)", "items"),
  f("push_subscribed", "integrations", "ao menos um aparelho com notificação push; volume = aparelhos (com teto)", "items"),
  // workspace
  f("translation", "workspace", "módulo de tradução automática ligado", null),
  f("member_scope", "workspace", "carteira por responsável (memberScope) ligada", null),
  f("units", "workspace", "módulo Unidades ligado", null),
  f("departments", "workspace", "módulo Setores ligado", null),
  f("attribution", "workspace", "módulo Atribuição (origem de anúncio/ROAS) ligado", null),
  f("central", "workspace", "módulo Relatórios (`central`) ligado", null),
  f("team_multi", "workspace", "mais de uma pessoa ativa na equipe; volume = pessoas (com teto)", "items"),
  f("catalog_module", "workspace", "módulo Catálogo ligado", null),
];

export const FEATURE_KEYS: readonly string[] = FEATURES.map((x) => x.key);
export const FEATURE_BY_KEY: Readonly<Record<string, FeatureSpec>> = Object.fromEntries(FEATURES.map((x) => [x.key, x]));
