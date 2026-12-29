/**
 * Registro dos cartões no front: `widgetId` → componente. A lista fechada, os tamanhos e os
 * requisitos vêm de `convex/lib/widgetCatalog.ts`; os textos, de `cardCopy.ts`.
 *
 * Cartão sem componente aqui é pulado na renderização (`CardGrid`), nunca quebra a página: um layout
 * salvo pode citar cartão que esta versão do app ainda (ou já) não tem. Cartão novo entra com
 * `lazyCard()`, um por linha:
 *   new_leads: lazyCard(() => import("./NewLeadsCard").then((m) => ({ default: m.NewLeadsCard }))),
 */
import { createElement, lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { DashboardPeriod } from "@/lib/dashboardV2";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import { isWidgetId, type CardConfig, type CardSize, type WidgetId } from "../../../convex/lib/widgetCatalog";

/** Período da página (o cartão não tem período próprio). Dias `AAAA-MM-DD` no fuso da conta. */
export interface CardPeriodRange {
  from: string;
  to: string;
  /** Atalho escolhido no Painel. As datas não dizem qual foi: no dia 1º, "Hoje" e "Este mês" são o mesmo dia. */
  preset?: DashboardPeriod;
}

/** Filtros da página; ausente = sem filtro. Cartão que não aceita um filtro diz isso no subtítulo. */
export interface CardFilters {
  boardId?: Id<"boards">;
  memberId?: Id<"teamMembers">;
  sourceId?: Id<"leadSources">;
  unitId?: Id<"units">;
  /** Número conectado. */
  channelConfigId?: Id<"channelConfigs">;
}

/** O que o cartão mostra no lugar do conteúdo. Cortado e "medido desde" convivem com `ready`. */
export type CardStatus = "ready" | "loading" | "empty" | "forbidden" | "error";

/** Estado que o cartão repassa ao `CardFrame`. */
export interface CardDataState {
  status: CardStatus;
  /** A leitura bateu no teto: os números são uma parte. */
  truncated?: boolean;
  /** Dia `AAAA-MM-DD` (fuso da conta) a partir do qual há medição, quando o período começa antes. */
  measuredSince?: string;
}

/** Props que todo cartão recebe de quem monta a página. */
export interface CardProps {
  widgetId: WidgetId;
  /** Chave do item na página (`gridItemKey`). */
  itemKey?: string;
  organizationId: Id<"organizations">;
  size: CardSize;
  period: CardPeriodRange;
  filters: CardFilters;
  /** Palavras da conta: título e definição vêm de `cardCopy(widgetId, labels)`. */
  labels: ResolvedLabels;
  /** Só no cartão criado em 3 passos; o `title` é o nome que a pessoa deu. */
  config?: CardConfig & { title?: string };
  /** Ficha: de quem são os números. */
  memberId?: Id<"teamMembers">;
  /** Quem olha vê a equipe (`reports.getAccess().canSeeTeam`); ausente = só os próprios números. */
  canSeeTeam?: boolean;
  /** Quem olha, onde `memberId` não diz (Relatórios). */
  viewerId?: Id<"teamMembers">;
}

export type CardComponent = ComponentType<CardProps> | LazyExoticComponent<ComponentType<CardProps>>;
export type CardComponents = Partial<Record<WidgetId, CardComponent>>;

export type LazyCardComponent = ComponentType<CardProps> & {
  /** Depois de uma falha, a próxima montagem busca o arquivo de novo. Chamado no "Tentar de novo". */
  reset: () => void;
  /** Busca o arquivo do cartão sem montar nada (os testes de página inteira chamam antes de desenhar). */
  preload: () => Promise<unknown>;
};

/**
 * `lazy()` que pode tentar de novo: o React guarda a falha do carregamento para sempre, então o
 * `reset` troca o componente. A troca não é automática: trocar na hora da falha faria o React
 * buscar o arquivo em laço enquanto ele continuasse falhando.
 */
export function lazyCard(load: () => Promise<{ default: ComponentType<CardProps> }>): LazyCardComponent {
  let failed = false;
  const create = (): LazyExoticComponent<ComponentType<CardProps>> =>
    lazy(() =>
      load().catch((error: unknown) => {
        failed = true;
        throw error;
      })
    );
  let current = create();
  return Object.assign(
    function LazyCard(props: CardProps) {
      return createElement(current, props);
    },
    {
      reset() {
        if (!failed) return;
        failed = false;
        current = create();
      },
      preload: () => load(),
    }
  );
}

export const CARD_COMPONENTS: CardComponents = {
  // Painel em três camadas
  day_summary: lazyCard(() => import("@/components/dashboard/v2/cards/DaySummaryCard").then((m) => ({ default: m.DaySummaryCard }))),
  needs_you: lazyCard(() => import("@/components/dashboard/v2/cards/NeedsYouCard").then((m) => ({ default: m.NeedsYouCard }))),
  today_so_far: lazyCard(() => import("@/components/dashboard/v2/cards/TodaySoFarCard").then((m) => ({ default: m.TodaySoFarCard }))),
  team_response_time: lazyCard(() => import("@/components/dashboard/v2/cards/TeamResponseTimeCard").then((m) => ({ default: m.TeamResponseTimeCard }))),
  team_received_closed: lazyCard(() => import("@/components/dashboard/v2/cards/TeamReceivedClosedCard").then((m) => ({ default: m.TeamReceivedClosedCard }))),
  my_day_summary: lazyCard(() => import("@/components/dashboard/v2/cards/MyDaySummaryCard").then((m) => ({ default: m.MyDaySummaryCard }))),
  my_waiting: lazyCard(() => import("@/components/dashboard/v2/cards/MyWaitingCard").then((m) => ({ default: m.MyWaitingCard }))),
  my_also_pending: lazyCard(() => import("@/components/dashboard/v2/cards/MyAlsoPendingCard").then((m) => ({ default: m.MyAlsoPendingCard }))),
  my_leads_by_stage: lazyCard(() => import("@/components/dashboard/v2/cards/MyLeadsByStageCard").then((m) => ({ default: m.MyLeadsByStageCard }))),
  my_month: lazyCard(() => import("@/components/dashboard/v2/cards/MyMonthCard").then((m) => ({ default: m.MyMonthCard }))),
  agenda_today: lazyCard(() => import("@/components/dashboard/v2/cards/AgendaTodayPanelCard").then((m) => ({ default: m.AgendaTodayPanelCard }))),
  agenda_upcoming: lazyCard(() => import("@/components/dashboard/v2/cards/UpcomingEventsCard").then((m) => ({ default: m.UpcomingEventsCard }))),
  recent_activity: lazyCard(() => import("@/components/dashboard/v2/cards/RecentActivityCard").then((m) => ({ default: m.RecentActivityCard }))),
  // Só com o módulo do catálogo: `requires` no registro. O arquivo é do módulo e baixa sob demanda.
  catalog_sales: lazyCard(() => import("@/components/catalog/orders/CatalogSalesCard").then((m) => ({ default: m.CatalogSalesCard }))),
  team_now: lazyCard(() => import("./TeamNowCard").then((m) => ({ default: m.TeamNowCard }))),
  // Tarefas
  tasks_mine: lazyCard(() => import("./tasks/MyTasksCard").then((m) => ({ default: m.MyTasksCard }))),
  tasks_team: lazyCard(() => import("./tasks/TeamTasksCard").then((m) => ({ default: m.TeamTasksCard }))),
  tasks_period: lazyCard(() => import("./tasks/TasksPeriodCard").then((m) => ({ default: m.TasksPeriodCard }))),
  // Relatórios
  what_changed: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.WhatChangedCard }))),
  lead_outcome: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.LeadOutcomeCard }))),
  new_leads: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.NewLeadsCard }))),
  sales: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.SalesCard }))),
  sales_value: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.SalesValueCard }))),
  avg_sale_value: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.AvgSaleValueCard }))),
  response_time: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.ResponseTimeCard }))),
  daily_movement: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.DailyMovementCard }))),
  daily_sales_value: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.DailySalesValueCard }))),
  loss_reasons: lazyCard(() => import("@/components/reports/cards/ResultCards").then((m) => ({ default: m.LossReasonsCard }))),
  funnel_now: lazyCard(() => import("@/components/reports/cards/FunnelNowCard").then((m) => ({ default: m.FunnelNowCard }))),
  conversations: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.ConversationsCard }))),
  open_conversations: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.OpenConversationsCard }))),
  contact_kinds: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.ContactKindsCard }))),
  waiting_time: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.WaitingTimeCard }))),
  ai_only: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.AiOnlyCard }))),
  ai_team_split: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.AiTeamSplitCard }))),
  ai_help_requests: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.AiHelpRequestsCard }))),
  peak_hours: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.PeakHoursCard }))),
  off_hours: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.OffHoursCard }))),
  by_department: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.ByDepartmentCard }))),
  attendance: lazyCard(() => import("@/components/reports/cards/ServiceCards").then((m) => ({ default: m.AttendanceCard }))),
  sales_by_member: lazyCard(() => import("@/components/reports/cards/TeamCards").then((m) => ({ default: m.SalesByMemberCard }))),
  lost_by_member: lazyCard(() => import("@/components/reports/cards/TeamCards").then((m) => ({ default: m.LostByMemberCard }))),
  service_by_member: lazyCard(() => import("@/components/reports/cards/TeamCards").then((m) => ({ default: m.ServiceByMemberCard }))),
  leads_by_source: lazyCard(() => import("@/components/reports/cards/SourceCards").then((m) => ({ default: m.LeadsBySourceCard }))),
  source_performance: lazyCard(() => import("@/components/reports/cards/SourceCards").then((m) => ({ default: m.SourcePerformanceCard }))),
  ad_spend: lazyCard(() => import("@/components/reports/cards/SourceCards").then((m) => ({ default: m.AdSpendCard }))),
  cost_per_sale: lazyCard(() => import("@/components/reports/cards/SourceCards").then((m) => ({ default: m.CostPerSaleCard }))),
  ad_return: lazyCard(() => import("@/components/reports/cards/SourceCards").then((m) => ({ default: m.AdReturnCard }))),
  by_custom_field: lazyCard(() => import("@/components/reports/cards/SourceCards").then((m) => ({ default: m.ByCustomFieldCard }))),
  unit_sales: lazyCard(() => import("@/components/reports/cards/UnitCards").then((m) => ({ default: m.UnitSalesCard }))),
  unit_performance: lazyCard(() => import("@/components/reports/cards/UnitCards").then((m) => ({ default: m.UnitPerformanceCard }))),
  custom_card: lazyCard(() => import("@/components/reports/cards/CustomCard").then((m) => ({ default: m.CustomCard }))),
};

export function getCardComponent(widgetId: string, components: CardComponents = CARD_COMPONENTS): CardComponent | null {
  return isWidgetId(widgetId) ? (components[widgetId] ?? null) : null;
}
