import { Suspense, useState } from "react";
import { t } from "@lingui/core/macro";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useCardSheet } from "@/components/reports/reportsContext";
import { Skeleton } from "@/components/ui/Skeleton";
import { orgLabels } from "@/lib/orgLabels";
import { stableStringify } from "@/lib/queryKey";
import { cn } from "@/lib/utils";
import {
  isAllowedSize,
  WIDGET_CATALOG,
  widgetNeedsTeamAccess,
  type CardSize,
  type WidgetId,
} from "../../../convex/lib/widgetCatalog";
import { cardCopy } from "./cardCopy";
import { CardFrame } from "./CardFrame";
import { loneMediumIndex } from "./layout";
import {
  CARD_COMPONENTS,
  getCardComponent,
  type CardComponent,
  type CardComponents,
  type CardProps,
  type LazyCardComponent,
} from "./registry";

/** Item como vem de um layout ou de um modelo: pode citar cartão que esta versão não conhece. */
export interface CardGridItem {
  key?: string;
  widgetId: string;
  size: CardSize;
  config?: CardProps["config"];
}

export interface CardGridProps extends Pick<CardProps, "organizationId" | "period" | "filters" | "memberId" | "viewerId"> {
  items: readonly CardGridItem[];
  /** `reports.getAccess().canSeeTeam`: sem isto o cartão de equipe nem é montado. */
  canSeeTeam: boolean;
  /** `orgLabels(org)`; ausente = palavras gerais. */
  labels?: CardProps["labels"];
  components?: CardComponents;
}

/** Celular: 2 colunas (P é meia linha). `md`: P meia linha. `lg`: P um quarto, M metade. */
export const SIZE_CLASS: Record<CardSize, string> = {
  P: "col-span-1 md:col-span-2 lg:col-span-1",
  M: "col-span-2 md:col-span-4 lg:col-span-2",
  G: "col-span-2 md:col-span-4",
};

/** Chave de um item na página: a do layout, ou o cartão e a posição. */
export const gridItemKey = (item: Pick<CardGridItem, "key" | "widgetId">, index: number) => item.key ?? `${item.widgetId}:${index}`;

/** Grade dos cartões. Quem não tem componente é pulado (e continua no documento de layout). */
export function CardGrid({ items, components = CARD_COMPONENTS, canSeeTeam, labels = orgLabels(null), ...shared }: CardGridProps) {
  const visible = items.flatMap((item, index) => {
    const Card = getCardComponent(item.widgetId, components);
    if (!Card) return [];
    const widgetId = item.widgetId as WidgetId;
    if (!canSeeTeam && widgetNeedsTeamAccess(widgetId, item.config)) return [];
    const size = isAllowedSize(widgetId, item.size) ? item.size : WIDGET_CATALOG[widgetId].defaultSize;
    return [{ Card, widgetId, size, config: item.config, itemKey: gridItemKey(item, index) }];
  });
  const lone = loneMediumIndex(visible.map((v) => v.size));
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
      {visible.map(({ size, ...slot }, i) => (
        <div key={slot.itemKey} data-size={size} className={cn("min-w-0", SIZE_CLASS[size], i === lone && "lg:col-span-4")}>
          <CardSlot {...shared} {...slot} canSeeTeam={canSeeTeam} size={size} labels={labels} />
        </div>
      ))}
    </div>
  );
}

/** Um cartão isolado: o que falhar (consulta, render ou `lazy()`) não derruba os vizinhos. */
export function CardSlot({ Card, ...props }: CardProps & { Card: CardComponent }) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    if ("reset" in Card) (Card as LazyCardComponent).reset();
    setAttempt((n) => n + 1);
  };
  return (
    <ErrorBoundary
      resetKey={`${attempt}:${stableStringify([props.period, props.filters, props.memberId])}`}
      fallback={<BrokenCard {...props} onRetry={retry} />}
    >
      <Suspense fallback={<Skeleton variant="card" />}>
        <Card {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}

/** O cartão que quebrou entra na planilha com o aviso: sem isso a página esperaria por ele para sempre. */
function BrokenCard({ onRetry, ...props }: CardProps & { onRetry: () => void }) {
  const { title, definition } = cardCopy(props.widgetId, props.labels);
  useCardSheet(props, title, { rows: [], notes: [t`Não foi possível carregar este cartão.`], loading: false });
  return <CardFrame title={title} definition={definition} status="error" onRetry={onRetry} />;
}
