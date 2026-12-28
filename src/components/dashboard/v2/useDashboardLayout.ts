import { useMemo } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { LAYOUT_TEMPLATES, type CardConfig, type CardSize } from "../../../../convex/lib/widgetCatalog";

type LayoutResult = FunctionReturnType<typeof api.dashboardLayouts.get>;

export interface DashboardItem {
  key: string;
  widgetId: string;
  size: CardSize;
  hidden?: boolean;
  config?: CardConfig;
}

/**
 * Cartões do Painel, na ordem de `dashboardLayouts.get` (só leitura: Personalizar é do C4). A leitura
 * não lança: se falhar, vale o modelo de partida do papel. `undefined` = carregando.
 */
export function useDashboardLayout(organizationId: Id<"organizations">, canSeeTeam: boolean): DashboardItem[] | undefined {
  const queries = useMemo(
    (): Parameters<typeof useQueries>[0] => ({
      layout: { query: api.dashboardLayouts.get, args: { organizationId, surface: "painel" } },
    }),
    [organizationId],
  );
  const result: LayoutResult | Error | undefined = useQueries(queries).layout;
  return useMemo(() => {
    if (result === undefined) return undefined;
    if (result instanceof Error || !result.pages[0]) {
      return LAYOUT_TEMPLATES.servicos[canSeeTeam ? "gestor" : "atendente"].painel.map((item) => ({ ...item, key: item.widgetId }));
    }
    return result.pages[0].items.map(({ config, ...item }) => ({ ...item, config: config as CardConfig | undefined }));
  }, [result, canSeeTeam]);
}
