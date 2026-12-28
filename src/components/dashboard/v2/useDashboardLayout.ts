import { useMemo } from "react";
import { useLayoutQuery, type LayoutResult } from "@/components/customize/useLayoutQuery";
import type { Id } from "../../../../convex/_generated/dataModel";
import { LAYOUT_TEMPLATES, type CardConfig, type CardSize } from "../../../../convex/lib/widgetCatalog";

export interface DashboardItem {
  key: string;
  widgetId: string;
  size: CardSize;
  hidden?: boolean;
  config?: CardConfig;
}

export interface DashboardLayout {
  items: DashboardItem[];
  /** O que `dashboardLayouts.get` devolveu; `null` = falhou, e sem ele não há o que personalizar. */
  saved: LayoutResult | null;
}

/**
 * Cartões do Painel, na ordem de `dashboardLayouts.get`. A leitura não lança: se falhar, vale o modelo de
 * partida do papel. `undefined` = carregando.
 */
export function useDashboardLayout(organizationId: Id<"organizations">, canSeeTeam: boolean): DashboardLayout | undefined {
  const result = useLayoutQuery(organizationId, "painel");
  return useMemo(() => {
    if (result === undefined) return undefined;
    if (result instanceof Error || !result.pages[0]) {
      const items = LAYOUT_TEMPLATES.servicos[canSeeTeam ? "gestor" : "atendente"].painel.map((item) => ({ ...item, key: item.widgetId }));
      return { items, saved: null };
    }
    return { items: result.pages[0].items.map(({ config, ...item }) => ({ ...item, config: config as CardConfig | undefined })), saved: result };
  }, [result, canSeeTeam]);
}
