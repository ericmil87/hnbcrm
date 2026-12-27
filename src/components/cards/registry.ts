/**
 * Registro dos cartões no front: `widgetId` → componente. A lista fechada, os tamanhos e os
 * requisitos vêm de `convex/lib/widgetCatalog.ts`; os textos, de `cardCopy.ts`.
 *
 * Cartão sem componente aqui é pulado na renderização (`CardGrid`), nunca quebra a página: um layout
 * salvo pode citar cartão que esta versão do app ainda (ou já) não tem. Cartão novo entra com
 * `lazy()`, um por linha:
 *   new_leads: lazy(() => import("./NewLeadsCard").then((m) => ({ default: m.NewLeadsCard }))),
 */
import type { ComponentType, LazyExoticComponent } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import { isWidgetId, type CardConfig, type CardSize, type WidgetId } from "../../../convex/lib/widgetCatalog";

/** Período da página (o cartão não tem período próprio). Dias `AAAA-MM-DD` no fuso da conta. */
export interface CardPeriodRange {
  from: string;
  to: string;
}

/** Filtros da página; ausente = sem filtro. Cartão que não aceita um filtro diz isso no subtítulo. */
export interface CardFilters {
  boardId?: Id<"boards">;
  memberId?: Id<"teamMembers">;
  sourceId?: Id<"leadSources">;
  unitId?: Id<"units">;
}

/** O que o cartão mostra no lugar do conteúdo. Cortado e "medido desde" convivem com `ready`. */
export type CardStatus = "ready" | "loading" | "empty" | "forbidden";

/** Estado que o cartão repassa ao `CardFrame`. */
export interface CardDataState {
  status: CardStatus;
  /** A leitura bateu no teto: os números são uma parte. */
  truncated?: boolean;
  /** Instante a partir do qual há medição, quando o período começa antes. */
  measuredSince?: number;
}

/** Props que todo cartão recebe de quem monta a página. */
export interface CardProps {
  widgetId: WidgetId;
  organizationId: Id<"organizations">;
  size: CardSize;
  period: CardPeriodRange;
  filters: CardFilters;
  /** Só no cartão criado em 3 passos. */
  config?: CardConfig;
  /** Ficha: de quem são os números. */
  memberId?: Id<"teamMembers">;
}

export type CardComponent = ComponentType<CardProps> | LazyExoticComponent<ComponentType<CardProps>>;
export type CardComponents = Partial<Record<WidgetId, CardComponent>>;

/** Vazio até as telas chegarem. */
export const CARD_COMPONENTS: CardComponents = {};

export function getCardComponent(widgetId: string, components: CardComponents = CARD_COMPONENTS): CardComponent | null {
  return isWidgetId(widgetId) ? (components[widgetId] ?? null) : null;
}
