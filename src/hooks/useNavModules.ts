import { useMemo } from "react";
import type { Id } from "../../convex/_generated/dataModel";
import { reportsNavVisible } from "@/lib/reportsScreen";
import { useOrgModules, type OrgModules } from "./useOrgModules";
import { useReportsAccess } from "./useReportsAccess";

/**
 * Módulos para o menu. Só Relatórios muda: com `REPORTS_V2` ligado, o item também aparece para quem pode
 * ligar o módulo ou subir de plano. Desligado (ou carregando), é o módulo, como sempre.
 */
export function useNavModules(organizationId: Id<"organizations"> | undefined | null): OrgModules {
  const { modules } = useOrgModules(organizationId);
  const access = useReportsAccess(organizationId);
  const central = reportsNavVisible(access, modules.central);
  return useMemo(() => (central === modules.central ? modules : { ...modules, central }), [modules, central]);
}
