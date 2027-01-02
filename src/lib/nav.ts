import {
  BarChart3,
  BellRing,
  CalendarDays,
  CheckSquare,
  Contact2,
  FileText,
  Kanban,
  LayoutDashboard,
  Megaphone,
  MessageSquare,
  Package,
  ScrollText,
  Settings,
  Users,
  Users2,
  type LucideIcon,
} from "lucide-react";
import { canSeeDashboard, type PermissionCategory } from "../../convex/lib/permissions";
import type { OrgModuleKey } from "@/hooks/useOrgModules";
import { VOCAB } from "./vocab";
import { ONBOARDING_ROUTE, activeTabForPath, type Tab } from "./routes";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export type NavGroupId = "atendimento" | "organizacao" | "divulgacao" | "gestao";
export type NavBadgeSource = "inboxUnread" | "pendingAttention" | "pausedCampaigns";

export interface NavItemDef {
  id: Tab;
  label: string;
  /** Título da aba do navegador (o mesmo que a página usa em `usePageTitle`). */
  title: string;
  icon: LucideIcon;
  /** `null` = item solto no topo, sem grupo nem rótulo (Painel). */
  group: NavGroupId | null;
  /** Categoria + nível mínimo para o item aparecer. */
  permission?: { category: PermissionCategory; level: string };
  /** Módulo da org que precisa estar ligado. */
  module?: OrgModuleKey;
  badge?: NavBadgeSource;
  mobile: "primary" | "more";
  /** Prefixos extras que ativam o item (sub-rotas). O próprio `TAB_ROUTES[id]` já conta. */
  matchPrefixes?: string[];
}

/** Grupos na ordem de exibição. `label: null` = sem rótulo (Painel). */
export const NAV_GROUPS: ReadonlyArray<{ id: NavGroupId | "topo"; label: string | null }> = defineCopy(() => [
  { id: "topo", label: null },
  { id: "atendimento", label: t`Atendimento` },
  { id: "organizacao", label: t`Organização` },
  { id: "divulgacao", label: t`Divulgação` },
  { id: "gestao", label: t`Gestão` },
]);

/** Item novo no menu = uma linha aqui (mais a rota em `TAB_ROUTES`). */
export const NAV_ITEMS: ReadonlyArray<NavItemDef> = defineCopy(() => [
  { id: "dashboard", label: VOCAB.dashboard.nav, title: VOCAB.dashboard.title, icon: LayoutDashboard, group: null, mobile: "primary" },
  { id: "inbox", label: VOCAB.conversations.nav, title: VOCAB.conversations.title, icon: MessageSquare, group: "atendimento", permission: { category: "inbox", level: "view_own" }, badge: "inboxUnread", mobile: "primary" },
  { id: "handoffs", label: VOCAB.attention.nav, title: VOCAB.attention.title, icon: BellRing, group: "atendimento", permission: { category: "inbox", level: "view_own" }, badge: "pendingAttention", mobile: "primary" },
  { id: "board", label: VOCAB.funnel.nav, title: VOCAB.funnel.title, icon: Kanban, group: "atendimento", permission: { category: "leads", level: "view_own" }, mobile: "primary" },
  { id: "contacts", label: VOCAB.contact.nav, title: VOCAB.contact.nav, icon: Contact2, group: "atendimento", permission: { category: "contacts", level: "view" }, mobile: "more" },
  { id: "tasks", label: VOCAB.tasks.nav, title: VOCAB.tasks.title, icon: CheckSquare, group: "organizacao", permission: { category: "tasks", level: "view_own" }, mobile: "more" },
  { id: "calendar", label: VOCAB.agenda.nav, title: VOCAB.agenda.title, icon: CalendarDays, group: "organizacao", permission: { category: "agenda", level: "view_own" }, mobile: "more" },
  { id: "catalog", label: VOCAB.catalog.nav, title: VOCAB.catalog.title, icon: Package, group: "organizacao", permission: { category: "catalog", level: "view" }, module: "catalog", mobile: "more" },
  { id: "campaigns", label: VOCAB.campaigns.nav, title: VOCAB.campaigns.title, icon: Megaphone, group: "divulgacao", permission: { category: "campaigns", level: "view" }, badge: "pausedCampaigns", mobile: "more" },
  { id: "groups", label: VOCAB.groups.nav, title: VOCAB.groups.title, icon: Users2, group: "divulgacao", permission: { category: "inbox", level: "view_own" }, mobile: "more" },
  { id: "forms", label: VOCAB.forms.nav, title: VOCAB.forms.title, icon: FileText, group: "divulgacao", permission: { category: "settings", level: "manage" }, mobile: "more" },
  { id: "central", label: VOCAB.reports.nav, title: VOCAB.reports.title, icon: BarChart3, group: "gestao", permission: { category: "reports", level: "view" }, module: "central", mobile: "more" },
  { id: "team", label: VOCAB.team.nav, title: VOCAB.team.title, icon: Users, group: "gestao", permission: { category: "team", level: "view" }, mobile: "more" },
  { id: "audit", label: VOCAB.audit.nav, title: VOCAB.audit.title, icon: ScrollText, group: "gestao", permission: { category: "auditLogs", level: "view" }, mobile: "more" },
  { id: "settings", label: VOCAB.settings.nav, title: VOCAB.settings.title, icon: Settings, group: "gestao", permission: { category: "settings", level: "view" }, mobile: "more" },
]);

/** Filtra por permissão e módulo. Pura: recebe `can` e `modules`. */
export function visibleNavItems(
  can: (category: PermissionCategory, level: string) => boolean,
  modules: Partial<Record<OrgModuleKey, boolean>>
): NavItemDef[] {
  return NAV_ITEMS.filter((item) => {
    if (item.module && !modules[item.module]) return false;
    // Painel: Relatórios OU Leads (não cabe em `permission`, que é uma categoria só).
    if (item.id === "dashboard") return canSeeDashboard(can);
    if (!item.permission) return true;
    return can(item.permission.category, item.permission.level);
  });
}

/** Para onde vai quem não vê o Painel: a Agenda, se puder; senão o primeiro item do menu. `null` = nenhum. */
export function homeWithoutDashboard(
  can: (category: PermissionCategory, level: string) => boolean,
  modules: Partial<Record<OrgModuleKey, boolean>>
): Tab | null {
  const items = visibleNavItems(can, modules);
  return (items.find((i) => i.id === "calendar") ?? items[0])?.id ?? null;
}

export const MAX_MOBILE_PRIMARY = 4;

/**
 * Quem ocupa as vagas que sobram na barra, nesta ordem. Só telas de uso diário: configuração e gestão (Formulários, Equipe,
 * Auditoria, Configurações...) ficam sempre em "Mais", assim como rótulo que não cabe em 375 px ("Produtos e serviços").
 */
const MOBILE_FILL_ORDER: readonly Tab[] = ["calendar", "contacts", "tasks"];

/** Divide os visíveis em barra inferior (máx. 4) e "Mais". Os primários vêm primeiro; as vagas livres seguem `MOBILE_FILL_ORDER`. */
export function splitMobile(items: ReadonlyArray<NavItemDef>): { primary: NavItemDef[]; more: NavItemDef[] } {
  const wanted = items.filter((i) => i.mobile === "primary");
  const fill = MOBILE_FILL_ORDER.flatMap((id) => items.filter((i) => i.id === id && i.mobile !== "primary"));
  const primary = [...wanted, ...fill].slice(0, MAX_MOBILE_PRIMARY);
  const more = items.filter((i) => !primary.includes(i));
  return { primary, more };
}

/** Itens agrupados na ordem de `NAV_GROUPS`; grupos vazios somem. */
export function groupNavItems(
  items: ReadonlyArray<NavItemDef>
): Array<{ id: NavGroupId | "topo"; label: string | null; items: NavItemDef[] }> {
  return NAV_GROUPS.map((g) => ({
    ...g,
    items: items.filter((i) => (i.group ?? "topo") === g.id),
  })).filter((g) => g.items.length > 0);
}

/** Item de `NAV_ITEMS` por id de aba. */
export function navItemFor(tab: Tab | undefined): NavItemDef | undefined {
  return tab ? NAV_ITEMS.find((i) => i.id === tab) : undefined;
}

/**
 * Título da aba definido pelo AppShell: `null` quando a página define o seu
 * (Configurações); "HNBCRM" para rota sem item de menu.
 */
export function shellPageTitle(pathname: string): string | null {
  const tab = activeTabForPath(pathname);
  // Configurações e o assistente de configuração inicial definem o próprio título.
  if (tab === "settings" || pathname === ONBOARDING_ROUTE || pathname.startsWith(ONBOARDING_ROUTE + "/")) return null;
  return navItemFor(tab)?.title ?? "HNBCRM";
}

/** Texto do badge: "99+" acima de 99; `null` sem contagem. */
export function formatBadgeCount(count: number | undefined): string | null {
  return count && count > 0 ? (count > 99 ? "99+" : String(count)) : null;
}

/** Texto acessível do badge: "1 não lida", "3 não lidas", "5 pendentes". */
export function badgeA11yText(source: NavBadgeSource | undefined, count: number | undefined): string | null {
  if (!count || count <= 0) return null;
  if (count > 99) {
    if (source === "pendingAttention") return t`mais de 99 pedidos de ajuda`;
    if (source === "pausedCampaigns") return t`mais de 99 pausadas`;
    return t`mais de 99 não lidas`;
  }
  if (source === "pendingAttention") return count === 1 ? t`${count} pedido de ajuda` : t`${count} pedidos de ajuda`;
  if (source === "pausedCampaigns") return count === 1 ? t`${count} pausada` : t`${count} pausadas`;
  return count === 1 ? t`${count} não lida` : t`${count} não lidas`;
}

/**
 * Seções da folha "Mais" (mobile): os grupos dos itens escondidos, com o resto
 * de Atendimento (Contatos) fundido a Organização para que Contatos, Tarefas e
 * Agenda abram a folha na primeira linha.
 */
export function moreSheetSections(
  more: ReadonlyArray<NavItemDef>
): Array<{ id: string; label: string | null; items: NavItemDef[] }> {
  const groups = groupNavItems(more);
  const [first, second, ...rest] = groups;
  if (first?.id === "atendimento" && second?.id === "organizacao") {
    return [
      { id: "atendimento-organizacao", label: t`Atendimento e organização`, items: [...first.items, ...second.items] },
      ...rest,
    ];
  }
  return groups;
}
