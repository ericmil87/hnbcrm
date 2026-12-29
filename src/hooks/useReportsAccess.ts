import { useMemo } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

export type ReportsAccessResult = FunctionReturnType<typeof api.reports.getAccess>;

/**
 * Porta única de `reports.getAccess` no front, numa leitura que não lança: com um backend sem a
 * função (preview apontando para o DEV, rollback) `useQuery` derrubaria a tela no render.
 * `undefined` = carregando (ou sem `organizationId`); `null` = a consulta falhou, tratar como desligado.
 */
export function useReportsAccess(organizationId: Id<"organizations"> | null | undefined): ReportsAccessResult | null | undefined {
  const queries = useMemo(
    (): Parameters<typeof useQueries>[0] =>
      organizationId ? { access: { query: api.reports.getAccess, args: { organizationId } } } : {},
    [organizationId]
  );
  const result: ReportsAccessResult | Error | undefined = useQueries(queries).access;
  return result instanceof Error ? null : result;
}
