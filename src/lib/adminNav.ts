// Navigation model of the /admin panel (single list for the desktop side nav and the mobile strip).
// A new section = one line here plus its route in src/appRoutes.tsx.
import { Activity, Building2, CreditCard, Hourglass, LayoutDashboard, LifeBuoy, Package, Radio, Users, type LucideIcon } from "lucide-react";

export const ADMIN_BASE = "/admin";

export interface AdminNavItem {
  id: string;
  label: string;
  /** Absolute path; also the prefix that marks the item active for sub-routes. */
  to: string;
  icon: LucideIcon;
}

export const ADMIN_NAV_ITEMS: ReadonlyArray<AdminNavItem> = [
  { id: "visao-geral", label: "Visão geral", to: `${ADMIN_BASE}/visao-geral`, icon: LayoutDashboard },
  { id: "online", label: "Online agora", to: `${ADMIN_BASE}/online`, icon: Radio },
  { id: "empresas", label: "Empresas", to: `${ADMIN_BASE}/empresas`, icon: Building2 },
  { id: "testes", label: "Testes e renovações", to: `${ADMIN_BASE}/testes`, icon: Hourglass },
  { id: "usuarios", label: "Usuários", to: `${ADMIN_BASE}/usuarios`, icon: Users },
  { id: "uso", label: "Uso", to: `${ADMIN_BASE}/uso`, icon: Activity },
  { id: "pagamentos", label: "Pagamentos", to: `${ADMIN_BASE}/pagamentos`, icon: CreditCard },
  { id: "modulos", label: "Módulos", to: `${ADMIN_BASE}/modulos`, icon: Package },
  // Slot of the support inbox (follow-up task): /admin/suporte and /admin/suporte/:ticketId.
  { id: "suporte", label: "Suporte", to: `${ADMIN_BASE}/suporte`, icon: LifeBuoy },
];

/** Item active for `pathname` (exact or sub-route), or `undefined`. */
export function activeAdminItem(pathname: string): AdminNavItem | undefined {
  return ADMIN_NAV_ITEMS.find((i) => pathname === i.to || pathname.startsWith(`${i.to}/`));
}
