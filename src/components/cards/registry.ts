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
import type { Id } from "../../../convex/_generated/dataModel";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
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
  organizationId: Id<"organizations">;
  size: CardSize;
  period: CardPeriodRange;
  filters: CardFilters;
  /** Palavras da conta: título e definição vêm de `cardCopy(widgetId, labels)`. */
  labels: ResolvedLabels;
  /** Só no cartão criado em 3 passos. */
  config?: CardConfig;
  /** Ficha: de quem são os números. */
  memberId?: Id<"teamMembers">;
}

export type CardComponent = ComponentType<CardProps> | LazyExoticComponent<ComponentType<CardProps>>;
export type CardComponents = Partial<Record<WidgetId, CardComponent>>;

export type LazyCardComponent = ComponentType<CardProps> & {
  /** Depois de uma falha, a próxima montagem busca o arquivo de novo. Chamado no "Tentar de novo". */
  reset: () => void;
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
    }
  );
}

export const CARD_COMPONENTS: CardComponents = {
  team_now: lazyCard(() => import("./TeamNowCard").then((m) => ({ default: m.TeamNowCard }))),
};

export function getCardComponent(widgetId: string, components: CardComponents = CARD_COMPONENTS): CardComponent | null {
  return isWidgetId(widgetId) ? (components[widgetId] ?? null) : null;
}
