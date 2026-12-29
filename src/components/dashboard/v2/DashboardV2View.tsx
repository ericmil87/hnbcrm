import { useMemo, type ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LayoutDashboard, RefreshCw } from "lucide-react";
import { CardGrid, type CardGridProps } from "@/components/cards/CardGrid";
import { useCardData } from "@/components/cards/CardDataProvider";
import type { CardPeriodRange, CardProps } from "@/components/cards/registry";
import { CustomizeButton } from "@/components/customize/CustomizeButton";
import { ReportsPageProvider, type ReportsPageValue } from "@/components/reports/reportsContext";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import {
  dayPart,
  layerOf,
  layerRuns,
  periodChoiceOf,
  type DashboardLayer,
  type DashboardPeriod,
} from "@/lib/dashboardV2";
import { formatDayKeyMonth, formatRelative, formatWeekdayDate } from "@/lib/format";
import { memberSheetPath } from "@/lib/teamLinks";
import { cn } from "@/lib/utils";
import { localDayHour } from "../../../../convex/lib/metricsRead";
import { capitalizeLabel } from "../../../../convex/lib/orgLabels";
import { isWidgetId, widgetNeedsTeamAccess } from "../../../../convex/lib/widgetCatalog";
import { QuickLinks } from "./QuickLinks";
import type { DashboardItem } from "./useDashboardLayout";

export interface DashboardV2ViewProps extends Pick<CardProps, "organizationId" | "labels"> {
  memberId: CardProps["memberId"];
  canSeeTeam: boolean;
  timeZone: string;
  firstName?: string;
  clock: number;
  updatedAt: number | null;
  isRefreshing: boolean;
  onRefresh: () => void;
  /** Só os cartões que existem para a pessoa, na ordem do layout. */
  items: readonly DashboardItem[];
  /** Ainda não se sabe quantas pessoas há: guarda o lugar dos cartões de equipe. */
  pending: boolean;
  /** Celular: uma camada por vez, em abas. Senão, a página inteira na ordem do layout. */
  tabs: boolean;
  layers: readonly DashboardLayer[];
  layer: DashboardLayer;
  onLayerChange: (layer: DashboardLayer) => void;
  /** Opções do seletor. */
  periods: readonly DashboardPeriod[];
  periodKey: DashboardPeriod;
  period: CardPeriodRange;
  onPeriodChange: (period: DashboardPeriod) => void;
  /** Entra no modo Personalizar; ausente = não há layout salvo para mudar. */
  onCustomize?: () => void;
  /** Volta do modo Personalizar: o foco vai para o botão. */
  focusCustomize?: boolean;
  /** Primeiros passos, acima de tudo. */
  top?: ReactNode;
  components?: CardGridProps["components"];
}

const TAB_PREFIX = "painel";

/**
 * Painel em três camadas. A camada fora da aba escolhida não é montada: nenhum cartão dela lê nada.
 */
export function DashboardV2View(props: DashboardV2ViewProps) {
  const { organizationId, timeZone, firstName = "", clock, updatedAt, isRefreshing, onRefresh, items, pending, tabs, layers, layer, onLayerChange, onCustomize, focusCustomize, top } = props;
  const part = dayPart(localDayHour(clock, timeZone).hour);
  const greeting = !firstName
    ? null
    : part === "morning"
      ? t`Bom dia, ${firstName}`
      : part === "afternoon"
        ? t`Boa tarde, ${firstName}`
        : t`Boa noite, ${firstName}`;
  const date = capitalizeLabel(formatWeekdayDate(clock, { timeZone, short: tabs }));
  const updated = updatedAt === null ? null : formatRelative(updatedAt, clock);
  // Uma frase inteira por caso: colar pedaços com vírgula não se traduz.
  const subtitle = greeting
    ? updated
      ? t`${date}, atualizado ${updated}`
      : date
    : updated
      ? t`Atualizado ${updated}`
      : undefined;
  const asTabs = tabs && layers.length > 1;
  const inView = asTabs ? items.filter((item) => layerOf(item.widgetId) === layer) : items;

  return (
    <div className="max-w-7xl space-y-4 md:space-y-5">
      <div className="flex items-start justify-between gap-2">
        <PageHeader title={greeting ?? date} subtitle={subtitle} />
        <div className="flex shrink-0 items-center gap-1">
          <QuickLinks organizationId={organizationId} />
          <Button variant="ghost" iconOnly className="min-h-11 min-w-11 shrink-0" aria-label={t`Atualizar o Painel`} onClick={onRefresh} disabled={isRefreshing}>
            <RefreshCw size={18} className={cn(isRefreshing && "motion-safe:animate-spin")} aria-hidden="true" />
          </Button>
          {onCustomize && <CustomizeButton onClick={onCustomize} autoFocus={focusCustomize} />}
        </div>
      </div>
      {top}
      {items.length === 0 && !pending && (
        <EmptyState
          headingLevel="h2"
          icon={LayoutDashboard}
          title={t`O seu Painel está sem cartões`}
          description={onCustomize ? t`Escolha o que você quer ver aqui.` : t`Não há cartões para mostrar agora.`}
          action={onCustomize && { label: t`Escolher cartões`, onClick: onCustomize }}
        />
      )}
      {asTabs ? (
        <>
          <Tabs
            idPrefix={TAB_PREFIX}
            ariaLabel={t`Camadas do Painel`}
            value={layer}
            onValueChange={(id) => onLayerChange(layers.find((l) => l === id) ?? layers[0])}
            items={layers.map((id) => ({ id, label: layerLabel(id) }))}
          />
          <TabPanel idPrefix={TAB_PREFIX} id={layer}>
            <Runs {...props} items={inView} />
          </TabPanel>
        </>
      ) : (
        <Runs {...props} items={inView} />
      )}
      {pending && !(asTabs && layer === "needs") && <Skeleton variant="card" className="h-48" />}
    </div>
  );
}

export function layerLabel(layer: DashboardLayer): string {
  if (layer === "needs") return t`Precisa de você`;
  return layer === "today" ? t`Hoje` : t`Tendências`;
}

function periodLabel(period: DashboardPeriod): string {
  if (period === "today") return t`Hoje`;
  if (period === "month") return t`Este mês`;
  return period === "7" ? t`7 dias` : t`30 dias`;
}

function Runs({ items, canSeeTeam, labels, organizationId, memberId, timeZone, period, periods, periodKey, onPeriodChange, components }: DashboardV2ViewProps) {
  const runs = layerRuns(items);
  const firstPeriod = runs.findIndex((r) => r.period);
  // "Equipe no período" só quando há cartão de equipe ali: a conta de uma pessoa pode ter só o de tarefas.
  const teamPeriod = canSeeTeam && runs.some((r) => r.period && r.items.some((item) => isWidgetId(item.widgetId) && widgetNeedsTeamAccess(item.widgetId)));
  const from = formatDayKeyMonth(period.from);
  const to = formatDayKeyMonth(period.to);
  const { now: readAt } = useCardData();
  const page = useMemo((): ReportsPageValue => {
    const choice = periodChoiceOf(period, localDayHour(readAt, timeZone).day);
    return { compare: true, putSheet: () => {}, personHref: (id, now = readAt) => memberSheetPath(id, { now, period: choice }) };
  }, [period, readAt, timeZone]);
  return (
    <ReportsPageProvider value={page}>
      <div className="space-y-4 md:space-y-5">
        {runs.map((run, i) => (
          // Chave pela POSIÇÃO do trecho, não pelo primeiro cartão: os cartões de equipe chegam depois (com a foto) e
          // podem passar à frente; com a chave do cartão o trecho era remontado, o seletor junto, e o clique dado
          // nesse instante se perdia. Os cartões guardam a própria chave dentro do `CardGrid`.
          <div key={i} data-run={run.period ? "period" : "now"}>
            {i === firstPeriod && (
              <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 md:mt-3">
                <div>
                  <h2 className="text-lg font-semibold text-text-primary">{teamPeriod ? <Trans>Equipe no período</Trans> : <Trans>No período</Trans>}</h2>
                  <p className="text-xs text-text-muted tabular-nums">
                    {period.from === period.to ? (
                      <Trans>Só hoje, {to}, até agora</Trans>
                    ) : (
                      <Trans>
                        De {from} a {to}, hoje incluído
                      </Trans>
                    )}
                  </p>
                </div>
                <SegmentedControl
                  ariaLabel={t`Período`}
                  value={periodKey}
                  onValueChange={(v) => onPeriodChange(periods.find((p) => p === v) ?? periodKey)}
                  options={periods.map((value) => ({ value, label: periodLabel(value) }))}
                />
              </div>
            )}
            <CardGrid
              items={run.items}
              organizationId={organizationId}
              memberId={memberId}
              canSeeTeam={canSeeTeam}
              labels={labels}
              period={period}
              filters={NO_FILTERS}
              components={components}
            />
          </div>
        ))}
      </div>
    </ReportsPageProvider>
  );
}

export const NO_FILTERS = {};
