import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import {
  Package,
  Bell,
  Bot,
  Instagram,
  Languages,
  CalendarClock,
  Gauge,
  LifeBuoy,
  MessageSquareText,
  ShieldCheck,
  UserRound,
  Wand2,
  BookA,
  Building2,
  CalendarOff,
  CalendarRange,
  DoorOpen,
  KeyRound,
  ListChecks,
  Megaphone,
  MonitorSmartphone,
  Network,
  Palette,
  Receipt,
  Scissors,
  Smartphone,
  Sparkles,
  Users,
  Database,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import type { PermissionCategory } from "../../../convex/lib/permissions";
import { computeAnyEnabled, type OrgModules } from "@/hooks/useOrgModules";
import { VOCAB } from "@/lib/vocab";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { PRIVATE_CONTACTS_COPY, PRIVATE_CONTACTS_PANEL_ID, isPersonalPanelVisible } from "@/lib/privateContactsUi";
import { canConfigureScheduling } from "@/lib/agendaAccess";
import { isBillingPanelVisible, type BillingMode } from "@/lib/billingPanel";
import type { Id } from "../../../convex/_generated/dataModel";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export type SettingsGroupId = "conta" | "whatsapp" | "atendente" | "agenda" | "equipe" | "dados" | "avancado";

export interface SettingsPanelProps {
  organizationId: Id<"organizations">;
}

export interface SettingsPanelDef {
  /** Valor de `?secao=`. Ids existentes são estáveis (links do backend e de e-mails). */
  id: string;
  group: SettingsGroupId;
  /** Sentence case; da `VOCAB` quando o termo existe lá. */
  label: string;
  /** Uma linha. */
  description: string;
  /** Troca a `description` quando os relatórios novos estão ligados na conta (`reportsEnabled`). */
  newReportsDescription?: string;
  icon: LucideIcon;
  /** Busca: sinônimos e o que o usuário digitaria ("transcrição", "QR code"). */
  keywords?: string[];
  permission?: { category: PermissionCategory; level: string };
  visible?: (ctx: {
    can: (category: PermissionCategory, level: string) => boolean;
    modules: OrgModules;
    billingMode?: BillingMode | null;
    /** `listMyIgnoredChats` devolveu linhas (Contatos fora do CRM com o módulo desligado: ainda dá para devolver). */
    hasPrivateContacts?: boolean;
    /** A plataforma liberou o catálogo (`getModuleReleases`); só é lido com o módulo desligado. */
    catalogReleased?: boolean;
    /** `false` = a migração para Relatórios ligou `central` e a conta nunca teve a tela de antes. */
    hotelReports?: boolean;
  }) => boolean;
  /**
   * Painel atrás de um interruptor: enquanto `false` ele NÃO EXISTE (sem item, sem busca e, num link
   * `?secao=`, o mesmo tratamento de um id desconhecido, sem aviso de permissão).
   */
  feature?: (ctx: { reportsEnabled?: boolean }) => boolean;
  /** Painel renderizado; lazy para não carregar o que não foi aberto. */
  Component?: LazyExoticComponent<ComponentType<SettingsPanelProps>>;
  /** Alternativa a `Component`: o painel é um atalho para outra rota. */
  href?: string;
}

export const SETTINGS_GROUPS: ReadonlyArray<{ id: SettingsGroupId; label: string }> = defineCopy(() => [
  { id: "conta", label: t`Conta` },
  { id: "whatsapp", label: t`WhatsApp e canais` },
  { id: "atendente", label: VOCAB.attendant.name },
  { id: "agenda", label: VOCAB.scheduling.settings.group },
  { id: "equipe", label: t`Equipe` },
  { id: "dados", label: t`Dados` },
  { id: "avancado", label: t`Avançado` },
]);

export const VOCABULARY_PANEL_ID = "vocabulary";

/** Painel aberto por padrão no desktop quando `?secao=` falta ou é desconhecido. */
export const DEFAULT_SETTINGS_PANEL_ID = "general";

/**
 * Painéis previstos que ainda não existem (viram entradas em PRs seguintes).
 * Reservados para a busca e para links futuros; não registrar sem componente.
 */
export const PLANNED_PANEL_IDS: readonly string[] = [];

const view = { category: "settings", level: "view" } as const;
const manage = (category: PermissionCategory) => ({ category, level: "manage" }) as const;

/** Painel da Agenda v2 que só existe com o módulo `scheduling` ligado (`agenda:manage` vem da `permission`). */
const schedulingOn: NonNullable<SettingsPanelDef["visible"]> = ({ can, modules }) => canConfigureScheduling(modules, can);

/** Painel novo = uma entrada aqui (mais o componente). */
export const SETTINGS_PANELS: ReadonlyArray<SettingsPanelDef> = defineCopy(() => [
  {
    id: "general",
    group: "conta",
    label: t`Dados da empresa`,
    description: t`Nome, fuso horário, moeda e país padrão`,
    icon: Building2,
    keywords: ["organização", "empresa", "nome", "fuso", "moeda", "país", "telefone", "ddi"],
    permission: view,
    Component: lazy(() => import("./OrgProfilePanel").then((m) => ({ default: m.OrgProfilePanel }))),
  },
  {
    // Só com os relatórios novos ligados na conta (`reports.getAccess().enabled`): são eles que usam as palavras.
    id: VOCABULARY_PANEL_ID,
    group: "conta",
    label: t`Palavras do seu negócio`,
    description: t`Como a sua equipe chama a venda, o contato e quem atende`,
    icon: BookA,
    keywords: [t`vocabulário`, t`palavras`, t`venda`, t`reserva`, t`corretor`, t`vendedor`, t`paciente`],
    permission: manage("settings"),
    feature: ({ reportsEnabled }) => !!reportsEnabled,
    Component: lazy(() => import("./vocabulary/VocabularyPanel").then((m) => ({ default: m.VocabularyPanel }))),
  },
  {
    id: "appearance",
    group: "conta",
    label: t`Aparência`,
    description: t`Tema e cores da interface`,
    icon: Palette,
    keywords: ["tema", "escuro", "claro", "whatsapp", "cores", "aparência"],
    // Preferência pessoal: sem permissão (agentes sem settings:view usam a sidebar / "Mais").
    Component: lazy(() => import("./AppearancePanel").then((m) => ({ default: m.AppearancePanel }))),
  },
  {
    // Lista pessoal: sem permissão (quem atende nem sempre vê Configurações); visível com o módulo ligado ou com linhas.
    id: PRIVATE_CONTACTS_PANEL_ID,
    group: "conta",
    label: PRIVATE_CONTACTS_COPY.name,
    description: PRIVATE_CONTACTS_COPY.panelDescription,
    icon: OutOfCrmIcon,
    keywords: ["pessoal", "privado", "privacidade", "família", "amigos", "tirar do crm", "esconder", "apagar conversa", "número"],
    visible: ({ modules, hasPrivateContacts }) => isPersonalPanelVisible(modules.privateContacts, !!hasPrivateContacts),
    Component: lazy(() => import("./PrivateContactsPanel").then((m) => ({ default: m.PrivateContactsPanel }))),
  },
  {
    // Só para org com plano gravado: org legada (sem plano) não vê nada novo.
    id: "billing",
    group: "conta",
    label: VOCAB.billing.name,
    description: t`Plano atual, uso do mês, estimativa da fatura e excedente`,
    icon: Receipt,
    keywords: ["plano", "fatura", "uso", "excedente", "atendimentos", "cobrança", "teto", "limite", "teste", "assinatura", "créditos"],
    permission: view,
    visible: ({ billingMode }) => isBillingPanelVisible(billingMode),
    Component: lazy(() => import("./billing/BillingPanel").then((m) => ({ default: m.BillingPanel }))),
  },
  {
    id: "notifications",
    group: "conta",
    label: t`Notificações`,
    description: t`Avisos no sino, no aparelho (push), por e-mail e no Telegram`,
    icon: Bell,
    keywords: ["avisos", "sino", "telegram", "copiloto", "alertas"],
    permission: view,
    Component: lazy(() =>
      import("@/components/notifications/NotificationPreferences").then((m) => ({ default: m.NotificationsSection }))
    ),
  },
  {
    id: "device",
    group: "conta",
    label: t`Este aparelho`,
    description: t`Instalar o app e receber avisos neste celular ou computador`,
    icon: MonitorSmartphone,
    keywords: ["instalar", "app", "aplicativo", "tela inicial", "iphone", "android", "pwa", "celular", "push", "avisos no aparelho", "notificações"],
    // Preferência do aparelho: sem permissão.
    Component: lazy(() => import("./ThisDevicePanel").then((m) => ({ default: m.ThisDevicePanel }))),
  },
  {
    id: "channels",
    group: "whatsapp",
    label: t`Números conectados`,
    description: t`Números de WhatsApp: conectar, saúde e histórico`,
    icon: Smartphone,
    keywords: ["whatsapp", "número", "qr code", "código de conexão", "transcrição", "saúde", "histórico", "áudio", "conectar", "canal", "carteira", "responsável", "responsáveis"],
    permission: view,
    Component: lazy(() => import("./channels/ChannelsPanel").then((m) => ({ default: m.ChannelsPanel }))),
  },
  {
    id: "instagram",
    group: "whatsapp",
    label: t`Instagram e Messenger`,
    description: t`Receber e responder mensagens do Instagram e do Messenger`,
    icon: Instagram,
    keywords: ["instagram", "messenger", "facebook", "meta", "direct", "página"],
    permission: view,
    visible: ({ can, modules }) => modules.metaMessaging || can("settings", "manage"),
    Component: lazy(() => import("./channels/InstagramPanel").then((m) => ({ default: m.InstagramPanel }))),
  },
  {
    id: "translation",
    group: "whatsapp",
    label: VOCAB.translation.name,
    description: VOCAB.translation.hint,
    icon: Languages,
    keywords: ["tradução", "traduzir", "idioma", "espanhol", "inglês", "língua", "multilíngue", "glossário"],
    permission: view,
    Component: lazy(() => import("./TranslationPanel").then((m) => ({ default: m.TranslationPanel }))),
  },
  {
    id: "ai",
    group: "atendente",
    label: t`Visão geral`,
    description: t`Ligar a IA, modo de atendimento e ajustes do atendente`,
    icon: Bot,
    keywords: ["ia", "atendente", "inteligência artificial", "modo", "lgpd", "testar"],
    permission: view,
    Component: lazy(() => import("./ai/AiOverviewPanel").then((m) => ({ default: m.AiOverviewPanel }))),
  },
  {
    id: "ai-attendant",
    group: "atendente",
    label: t`Jeito de atender`,
    description: t`Como a IA conversa, o que ela sabe do seu negócio e o horário de atendimento`,
    icon: UserRound,
    keywords: ["persona", "tom", "conhecimento", "horário", "atendimento", "apresentação", "preços"],
    permission: view,
    Component: lazy(() => import("./attendant/AttendantProfilePanel").then((m) => ({ default: m.AttendantProfilePanel }))),
  },
  {
    id: "ai-conversation",
    group: "atendente",
    label: t`Comportamento na conversa`,
    description: t`Agrupar mensagens, limite de respostas seguidas e funil dos leads`,
    icon: MessageSquareText,
    keywords: ["agrupar", "limite", "robô", "funil", "etapa", "qualificar", "data e hora"],
    permission: view,
    Component: lazy(() => import("./attendant/ConversationPanel").then((m) => ({ default: m.ConversationPanel }))),
  },
  {
    id: "ai-handoff",
    group: "atendente",
    label: t`Quando chamar a equipe`,
    description: t`Palavras que fazem a IA parar e chamar alguém do time`,
    icon: LifeBuoy,
    keywords: ["palavras", "humano", "pedido de ajuda", "equipe"],
    permission: view,
    Component: lazy(() => import("./attendant/HandoffPanel").then((m) => ({ default: m.HandoffPanel }))),
  },
  {
    id: "ai-followup",
    group: "atendente",
    label: VOCAB.followUp.many,
    description: t`O que a IA faz quando chega a hora de um follow-up que ela marcou`,
    icon: CalendarClock,
    keywords: ["retorno", "lembrete", "janela de envio", "encadeamento"],
    permission: view,
    Component: lazy(() => import("./attendant/FollowUpPanel").then((m) => ({ default: m.FollowUpPanel }))),
  },
  {
    id: "ai-features",
    group: "atendente",
    label: t`Recursos da IA`,
    description: t`Ouvir áudios, ler imagens, grupos, Copiloto e agenda externa`,
    icon: Wand2,
    keywords: ["transcrição", "áudio", "imagem", "visão", "grupos", "telegram", "copiloto", "qr code", "agenda"],
    permission: view,
    Component: lazy(() => import("./ai/AiFeaturesPanel").then((m) => ({ default: m.AiFeaturesPanel }))),
  },
  {
    id: "ai-usage",
    group: "atendente",
    label: t`Uso e limites de gasto`,
    description: t`Quanto a IA usou no mês e o teto de gastos`,
    icon: Gauge,
    keywords: ["custo", "gasto", "teto", "orçamento", "consumo", "dólar", "reais"],
    permission: view,
    Component: lazy(() => import("./ai/UsagePanel").then((m) => ({ default: m.UsagePanel }))),
  },
  // Agenda v2 (módulo `scheduling`). Os cinco painéis ficam atrás de `agenda:manage`. Só o primeiro aparece com
  // o módulo desligado (é onde se liga); os outros quatro só com o módulo ligado.
  {
    id: "agenda",
    group: "agenda",
    label: VOCAB.scheduling.settings.general.label,
    description: VOCAB.scheduling.settings.general.description,
    icon: CalendarRange,
    keywords: ["agenda", "agendamento", "hora marcada", "marcar horário", "ativar", "clínica", "salão", "barbearia", "consultório", "fuso", "fuso horário", "funil", "etapa do funil", "modelo", "assistente", "configurar em 3 passos", "antecedência", "grade de horários", "serviço padrão"],
    permission: manage("agenda"),
    Component: lazy(() => import("./agenda/AgendaGeneralPanel").then((m) => ({ default: m.AgendaGeneralPanel }))),
  },
  {
    id: "agenda-services",
    group: "agenda",
    label: VOCAB.scheduling.settings.services.label,
    description: VOCAB.scheduling.settings.services.description,
    icon: Scissors,
    keywords: ["serviço", "serviços", "duração", "sessão", "consulta", "corte", "intervalo", "preço", "variação"],
    permission: manage("agenda"),
    visible: schedulingOn,
    Component: lazy(() => import("./agenda/AgendaServicesPanel").then((m) => ({ default: m.AgendaServicesPanel }))),
  },
  {
    id: "agenda-resources",
    group: "agenda",
    label: VOCAB.scheduling.settings.resources.label,
    description: VOCAB.scheduling.settings.resources.description,
    icon: DoorOpen,
    keywords: ["recurso", "recursos", "sala", "salas", "profissional", "profissionais", "capacidade", "horário semanal", "horários"],
    permission: manage("agenda"),
    visible: schedulingOn,
    Component: lazy(() => import("./agenda/AgendaResourcesPanel").then((m) => ({ default: m.AgendaResourcesPanel }))),
  },
  {
    id: "agenda-closures",
    group: "agenda",
    label: VOCAB.scheduling.settings.closures.label,
    description: VOCAB.scheduling.settings.closures.description,
    icon: CalendarOff,
    keywords: ["feriado", "fechamento", "exceção", "exceções", "folga", "férias", "horário especial", "dia extra", "bloqueio", "horários e exceções", "nova exceção"],
    permission: manage("agenda"),
    visible: schedulingOn,
    Component: lazy(() => import("./agenda/AgendaClosuresPanel").then((m) => ({ default: m.AgendaClosuresPanel }))),
  },
  {
    id: "agenda-automation",
    group: "agenda",
    label: VOCAB.scheduling.settings.automation.label,
    description: VOCAB.scheduling.settings.automation.description,
    icon: Sparkles,
    keywords: ["sugestão", "sugestões", "regras de sugestão", "encostar", "buracos", "política da ia", "ia", "automação", "marca sozinha", "confirmação", "lembrete", "antecedência"],
    permission: manage("agenda"),
    visible: schedulingOn,
    Component: lazy(() => import("./agenda/AgendaAutomationPanel").then((m) => ({ default: m.AgendaAutomationPanel }))),
  },
  {
    id: "team",
    group: "equipe",
    label: t`Membros e permissões`,
    description: t`Quem usa o sistema e o que cada pessoa pode fazer`,
    icon: Users,
    keywords: ["equipe", "membros", "convidar", "papéis", "permissões", "usuários"],
    permission: { category: "team", level: "view" },
    href: "/app/equipe",
  },
  {
    id: "data",
    group: "dados",
    label: t`Importar e exportar`,
    description: t`Trazer contatos e leads ou baixar seus dados`,
    icon: Database,
    keywords: ["importar", "exportar", "planilha", "csv", "backup", "baixar"],
    permission: view,
    Component: lazy(() => import("./DataSection").then((m) => ({ default: m.DataSection }))),
  },
  {
    id: "catalog",
    group: "dados",
    label: t`Produtos e serviços`,
    description: t`Catálogo: ligar, modelo do ramo, campos e regras`,
    icon: Package,
    keywords: [t`catálogo`, t`produto`, t`serviço`, t`preço`, t`módulo`, t`estoque`],
    permission: view,
    // Ligado: aparece. Desligado: só para quem pode ligar E com o catálogo liberado pela plataforma.
    visible: ({ can, modules, catalogReleased }) => modules.catalog || (can("settings", "manage") && !!catalogReleased),
    Component: lazy(() => import("./CatalogSettingsPanel").then((m) => ({ default: m.CatalogSettingsPanel }))),
  },
  {
    id: "fields",
    group: "dados",
    label: t`Campos personalizados`,
    description: t`Campos extras em leads e contatos`,
    icon: ListChecks,
    keywords: ["campo", "lead", "contato", "formulário"],
    permission: view,
    Component: lazy(() => import("./CustomFieldsPanel").then((m) => ({ default: m.CustomFieldsPanel }))),
  },
  {
    id: "sources",
    group: "dados",
    label: VOCAB.origin.leadSources,
    description: t`De onde vêm seus leads`,
    icon: Megaphone,
    keywords: ["origem", "fonte", "anúncio", "site", "indicação"],
    permission: view,
    Component: lazy(() => import("./LeadSourcesPanel").then((m) => ({ default: m.LeadSourcesPanel }))),
  },
  {
    // Quem pode ligar vê sempre; os demais só com algum módulo ligado. `central` não conta para eles quando foi a migração
    // para Relatórios que o ligou (`hotelReports: false`): essa conta nunca teve esta seção.
    id: "central",
    group: "avancado",
    label: VOCAB.unitsAndDepartments,
    description: t`Módulos opcionais, unidades, departamentos e anúncios`,
    newReportsDescription: t`Módulos opcionais: relatórios, unidades, departamentos e anúncios`,
    icon: Network,
    keywords: ["módulos", "relatórios", "unidade", "departamento", "investimento", "anúncios", "central"],
    permission: view,
    visible: ({ can, modules, hotelReports }) =>
      can("settings", "manage") || computeAnyEnabled({ ...modules, central: modules.central && hotelReports !== false }),
    Component: lazy(() => import("./CentralSection").then((m) => ({ default: m.CentralSection }))),
  },
  {
    id: "ai-models",
    group: "avancado",
    label: t`Modelo de IA e privacidade`,
    description: t`Escolha do modelo, privacidade dos dados e uso de chave própria`,
    icon: ShieldCheck,
    keywords: ["modelo", "privacidade", "zdr", "zero-retention", "byo", "openrouter", "rota", "provedor", "lgpd"],
    permission: { category: "settings", level: "manage" },
    Component: lazy(() => import("./advanced/AiModelsPanel").then((m) => ({ default: m.AiModelsPanel }))),
  },
  {
    id: "apikeys",
    group: "avancado",
    label: VOCAB.apiKeys,
    description: t`Chaves para outros sistemas falarem com o seu`,
    icon: KeyRound,
    keywords: ["api", "token", "integração", "chave"],
    permission: view,
    Component: lazy(() => import("./advanced/ApiKeysPanel").then((m) => ({ default: m.ApiKeysPanel }))),
  },
  {
    id: "webhooks",
    group: "avancado",
    label: VOCAB.webhooks.name,
    description: t`Avisos automáticos para outros sistemas`,
    icon: Webhook,
    keywords: ["webhook", "evento", "integração", "url"],
    permission: view,
    Component: lazy(() => import("./advanced/WebhooksPanel").then((m) => ({ default: m.WebhooksPanel }))),
  },
  {
    id: "event-feed",
    group: "avancado",
    label: t`Feed de eventos`,
    description: t`Eventos do CRM para a API buscar, sem webhook`,
    icon: Webhook,
    keywords: ["eventos", "feed", "api", "integração", "polling", "mcp", "sincronizar"],
    permission: view,
    Component: lazy(() => import("./advanced/EventFeedPanel").then((m) => ({ default: m.EventFeedPanel }))),
  },
]);
