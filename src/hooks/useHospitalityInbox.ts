import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import type { OrgModules } from "./useOrgModules";

type HospitalityFlags = { _id: string; hospitalityInbox?: boolean; hotelReports?: boolean };

/**
 * Resultados de `convex/lib/hospitalityInbox.ts`, lidos da lista de contas que o `AppShell` já assina. Só consulta com
 * a Central ligada. Campo ausente (backend antigo, ou ainda carregando) = sim, como antes.
 */
function useOrgFlag(organizationId: Id<"organizations"> | null | undefined, centralOn: boolean, flag: "hospitalityInbox" | "hotelReports"): boolean {
  const orgs = useQuery(api.organizations.getUserOrganizations, centralOn ? {} : "skip") as HospitalityFlags[] | undefined;
  if (!centralOn || !Array.isArray(orgs)) return true;
  return orgs.find((o) => o._id === organizationId)?.[flag] !== false;
}

/** A conversa mostra tipo de contato, desfecho e estadia? Unidade, departamento e origem bastam para mostrar. */
export function useHospitalityInbox(organizationId: Id<"organizations">, modules: OrgModules): boolean {
  const other = modules.units || modules.departments || modules.attribution;
  const flag = useOrgFlag(organizationId, modules.central && !other, "hospitalityInbox");
  return other || flag;
}

/** A tela Central (a de antes de `REPORTS_V2`) serve a esta conta? */
export function useHotelReports(organizationId: Id<"organizations"> | null | undefined, centralOn: boolean): boolean {
  return useOrgFlag(organizationId, centralOn, "hotelReports");
}
