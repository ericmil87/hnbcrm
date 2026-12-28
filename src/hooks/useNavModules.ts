import { useMemo } from "react";
import type { Id } from "../../convex/_generated/dataModel";
import { reportsNavVisible } from "@/lib/reportsScreen";
import { useHotelReports } from "./useHospitalityInbox";
import { useOrgModules, type OrgModules } from "./useOrgModules";
import { useReportsAccess } from "./useReportsAccess";

/**
 * Módulos para o menu. Só Relatórios muda: com `REPORTS_V2` ligado, o item também aparece para quem pode
 * ligar o módulo ou subir de plano. Desligado (ou carregando), é o módulo, como sempre, menos para a conta que não é de
 * hotelaria (a tela de antes é).
 */
export function useNavModules(organizationId: Id<"organizations"> | undefined | null): OrgModules {
  const { modules } = useOrgModules(organizationId);
  const access = useReportsAccess(organizationId);
  const hotel = useHotelReports(organizationId, modules.central);
  const central = reportsNavVisible(access, modules.central, hotel);
  return useMemo(() => (central === modules.central ? modules : { ...modules, central }), [modules, central]);
}
