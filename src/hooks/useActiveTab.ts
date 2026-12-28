import { useLocation } from "react-router";
import type { Id } from "../../convex/_generated/dataModel";
import { usePermissions } from "@/hooks/usePermissions";
import { activeTabFor, type Tab } from "@/lib/routes";

/** Item aceso no menu. Depende de quem olha: a própria ficha do atendente fica sob Painel. */
export function useActiveTab(organizationId: Id<"organizations">): Tab | undefined {
  const { pathname } = useLocation();
  const { role, can } = usePermissions(organizationId);
  const seesTeam = role === null || ((role === "admin" || role === "manager") && can("reports", "view"));
  return activeTabFor(pathname, seesTeam);
}
