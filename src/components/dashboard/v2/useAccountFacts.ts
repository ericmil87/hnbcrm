import { useMemo } from "react";
import { useQueries } from "convex/react";
import { selectFields } from "@/components/reports/cards/data";
import type { AccountFacts, LayoutPageItem } from "@/lib/reportsScreen";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { isWidgetId, WIDGET_CATALOG } from "../../../../convex/lib/widgetCatalog";

const EVERY_MODULE = { units: true, departments: true, attribution: true, scheduling: true };
const NO_MODULE = { units: false, departments: false, attribution: false, scheduling: false };

/**
 * O que a conta tem, para `shownItems`, sem as pessoas (a foto da equipe diz). Só assina o que algum cartão do
 * layout exige: o modelo de partida não pede nada. Carregando, o cartão espera; com falha na leitura ele aparece
 * e mostra o próprio estado.
 */
export function useAccountFacts(organizationId: Id<"organizations">, items: readonly Pick<LayoutPageItem, "widgetId" | "hidden">[] | undefined): Omit<AccountFacts, "members"> {
  const needs = (items ?? []).flatMap(({ widgetId, hidden }) => (!hidden && isWidgetId(widgetId) ? [WIDGET_CATALOG[widgetId].requires ?? {}] : []));
  const sources = needs.some((n) => n.minSources);
  const modules = sources || needs.some((n) => n.module);
  const ai = needs.some((n) => n.ai);
  const fields = needs.some((n) => n.customField);
  const queries = useMemo((): Parameters<typeof useQueries>[0] => {
    const args = { organizationId };
    return {
      ...(modules && { modules: { query: api.orgModules.getOrgModules, args } }),
      ...(ai && { ai: { query: api.aiSettings.getAiStatus, args } }),
      ...(sources && { sources: { query: api.leadSources.getLeadSources, args } }),
      ...(fields && { fields: { query: api.fieldDefinitions.getFieldDefinitions, args } }),
    };
  }, [organizationId, modules, ai, sources, fields]);
  const read = useQueries(queries);
  const failed = (value: unknown) => value instanceof Error;
  return {
    modules: failed(read.modules) ? EVERY_MODULE : (read.modules ?? NO_MODULE),
    ai: failed(read.ai) || read.ai?.active === true,
    sources: failed(read.sources) ? Infinity : (read.sources?.length ?? 0),
    // Como em Relatórios: nenhum cartão por número tem leitura ainda.
    numbers: 0,
    selectField: failed(read.fields) || selectFields(read.fields ?? []).length > 0,
  };
}
