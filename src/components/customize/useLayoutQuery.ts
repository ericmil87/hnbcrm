import { useMemo } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { DashboardSurface, LayoutItem } from "@/lib/layoutDraft";
import type { TemplateRole } from "../../../convex/lib/widgetCatalog";

export type LayoutResult = FunctionReturnType<typeof api.dashboardLayouts.get>;
export type LayoutPage = Omit<LayoutResult["pages"][number], "items"> & { items: LayoutItem[] };

/** `dashboardLayouts.get` sem lançar no render. `role` = de qual papel trazer o padrão da conta; `null` = não lê. */
export function useLayoutQuery(
  organizationId: Id<"organizations">,
  surface: DashboardSurface,
  role?: TemplateRole | null
): LayoutResult | Error | undefined {
  const queries = useMemo(
    (): Parameters<typeof useQueries>[0] =>
      role === null ? {} : { layout: { query: api.dashboardLayouts.get, args: { organizationId, surface, ...(role ? { role } : {}) } } },
    [organizationId, surface, role]
  );
  return useQueries(queries).layout as LayoutResult | Error | undefined;
}
