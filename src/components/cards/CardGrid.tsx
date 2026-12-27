import { Suspense } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";
import { isAllowedSize, WIDGET_CATALOG, type CardConfig, type CardSize, type WidgetId } from "../../../convex/lib/widgetCatalog";
import { CARD_COMPONENTS, getCardComponent, type CardComponents, type CardProps } from "./registry";

/** Item como vem de um layout ou de um modelo: pode citar cartão que esta versão não conhece. */
export interface CardGridItem {
  key?: string;
  widgetId: string;
  size: CardSize;
  config?: CardConfig;
}

export interface CardGridProps extends Pick<CardProps, "organizationId" | "period" | "filters" | "memberId"> {
  items: readonly CardGridItem[];
  components?: CardComponents;
}

/** 1 coluna em 375 px; a partir de `md`, P ocupa meia linha e, em `lg`, um quarto. */
const SIZE_CLASS: Record<CardSize, string> = {
  P: "md:col-span-2 lg:col-span-1",
  M: "md:col-span-4 lg:col-span-2",
  G: "md:col-span-4",
};

/** Grade dos cartões. Quem não tem componente é pulado (e continua no documento de layout). */
export function CardGrid({ items, components = CARD_COMPONENTS, ...shared }: CardGridProps) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-4 md:gap-4">
      {items.map((item, index) => {
        const Card = getCardComponent(item.widgetId, components);
        if (!Card) return null;
        const widgetId = item.widgetId as WidgetId;
        const size = isAllowedSize(widgetId, item.size) ? item.size : WIDGET_CATALOG[widgetId].defaultSize;
        return (
          <div key={item.key ?? `${widgetId}:${index}`} data-size={size} className={cn("min-w-0", SIZE_CLASS[size])}>
            <Suspense fallback={<Skeleton variant="card" />}>
              <Card {...shared} widgetId={widgetId} size={size} config={item.config} />
            </Suspense>
          </div>
        );
      })}
    </div>
  );
}
