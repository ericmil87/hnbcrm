import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { CircleHelp, LogOut, Palette, ShieldCheck, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePermissions } from "@/hooks/usePermissions";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNavBadges } from "@/hooks/useNavBadges";
import { useOrgNews } from "@/hooks/useOrgNews";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useShowAdminEntry } from "@/hooks/useIsPlatformAdmin";
import { Id } from "../../../convex/_generated/dataModel";
import { TAB_ROUTES, activeTabForPath, type Tab } from "@/lib/routes";
import {
  badgeA11yText,
  formatBadgeCount,
  groupNavItems,
  visibleNavItems,
  type NavBadgeSource,
  type NavItemDef,
} from "@/lib/nav";
import { OrgSwitcherTrigger } from "@/components/org/OrgSwitcher";
import { Tooltip } from "@/components/ui/Tooltip";
import { HelpMenu } from "./HelpMenu";
import { useSupportUnread } from "@/hooks/useSupportUnread";
import { unreadAriaLabel, unreadBadgeText } from "@/lib/supportUi";
import { ThemePickerModal } from "@/components/settings/ThemePickerModal";
import type { UiTheme } from "@/lib/theme";
import { VOCAB } from "@/lib/vocab";
import { copilotAriaShortcut, detectIsMac } from "@/lib/copilotShortcut";
import { BrandLogo } from "@/components/ui/BrandLogo";

type NavGroups = ReturnType<typeof groupNavItems>;

interface SidebarViewProps {
  items: ReadonlyArray<NavItemDef>;
  groups: NavGroups;
  activeTab: Tab | undefined;
  badges: Record<NavBadgeSource, number>;
  /** Barra estreita (só ícones): botões ganham `Tooltip`. */
  collapsed: boolean;
  orgName: string;
  onNavigate: (tab: Tab) => void;
  onSignOut: () => void;
  onOpenOrgSwitcher: () => void;
  /** Avisos novos em outras organizações (ponto no seletor de org). */
  orgNewsTotal?: number;
  onOpenAppearance: () => void;
  /** Abre o menu "Ajuda" (tutorial e comunidade). Sem ele o item não aparece. */
  onOpenHelp?: () => void;
  /** Chamados com resposta do suporte não lida: selo no item Ajuda. */
  helpBadge?: number;
  /** Só com o Copiloto ativo na organização; sem ele o item não aparece. */
  onOpenCopilot?: () => void;
  /** Só para administradores da plataforma (`platformAdmin.me`): link "Administração" para /admin. */
  showAdmin?: boolean;
  /** `aria-keyshortcuts` do atalho do Copiloto na plataforma (padrão: Ctrl+K). */
  copilotKeys?: string;
}

/** Sidebar pura: recebe o modelo já filtrado e as contagens. */
export function SidebarView({
  groups,
  activeTab,
  badges,
  collapsed,
  orgName,
  onNavigate,
  onSignOut,
  onOpenOrgSwitcher,
  orgNewsTotal,
  onOpenAppearance,
  onOpenHelp,
  helpBadge = 0,
  onOpenCopilot,
  showAdmin = false,
  copilotKeys = copilotAriaShortcut(false),
}: SidebarViewProps) {
  const unreadLabel = unreadAriaLabel(helpBadge);
  const withTip = (label: string, node: React.ReactElement<{ "aria-describedby"?: string }>) =>
    collapsed ? (
      <Tooltip content={label} wrapperClassName="flex w-full">
        {node}
      </Tooltip>
    ) : (
      node
    );

  return (
    <aside className="hidden md:flex fixed left-0 top-0 bottom-0 z-20 flex-col bg-surface-raised border-r border-border w-16 lg:w-56 transition-all duration-200">
      {/* Logo */}
      <div className="flex items-center gap-3 px-4 h-16 border-b border-border shrink-0">
        <BrandLogo variant="responsive" breakpoint="lg" size="md" />
      </div>

      {/* Itens por grupo */}
      <nav aria-label={t`Menu principal`} className="flex-1 py-3 px-2 overflow-y-auto">
        {groups.map((group, index) => (
          <div
            key={group.id}
            role="group"
            aria-label={group.label ?? undefined}
            className={cn("space-y-1", index > 0 && "mt-3 pt-3 border-t border-border")}
          >
            {group.label && (
              <p className="hidden lg:block px-3 pb-1 text-caption font-medium text-text-muted">
                {group.label}
              </p>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const count = item.badge ? badges[item.badge] : 0;
              const badgeLabel = formatBadgeCount(count);
              const a11y = badgeA11yText(item.badge, count);
              return (
                <div key={item.id}>
                  {withTip(
                    item.label,
                    <button
                      type="button"
                      onClick={() => onNavigate(item.id)}
                      className={cn(
                        "relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
                        "min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                        isActive
                          ? "bg-brand-500/10 text-brand-500"
                          : "text-text-secondary hover:text-text-primary hover:bg-surface-overlay"
                      )}
                      aria-current={isActive ? "page" : undefined}
                      aria-label={a11y ? `${item.label}, ${a11y}` : item.label}
                    >
                      <Icon size={20} className="shrink-0" aria-hidden="true" />
                      <span className="hidden lg:block truncate">{item.label}</span>
                      {badgeLabel && (
                        <>
                          {/* Sidebar expandida: pill no fim da linha */}
                          <span
                            className="hidden lg:flex ml-auto min-w-[18px] h-[18px] px-1 items-center justify-center rounded-full bg-badge-unread text-badge-unread-fg text-micro font-semibold leading-none tabular-nums"
                            aria-hidden="true"
                          >
                            {badgeLabel}
                          </span>
                          {/* Sidebar colapsada (só ícones): pill sobre o ícone */}
                          <span
                            className="lg:hidden absolute top-1 right-1 min-w-[16px] h-4 px-1 flex items-center justify-center rounded-full bg-badge-unread text-badge-unread-fg text-micro font-semibold leading-none tabular-nums"
                            aria-hidden="true"
                          >
                            {badgeLabel}
                          </span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Bottom section */}
      <div className="border-t border-border p-2 space-y-1 shrink-0">
        {onOpenCopilot &&
          withTip(
            VOCAB.copilot.name,
            <button
              type="button"
              onClick={onOpenCopilot}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-overlay transition-colors min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              aria-label={VOCAB.copilot.name}
              aria-haspopup="dialog"
              aria-keyshortcuts={copilotKeys}
            >
              <Sparkles size={20} className="shrink-0" aria-hidden="true" />
              <span className="hidden lg:block">{VOCAB.copilot.name}</span>
            </button>
          )}
        {withTip(
          t`Organização: ${orgName}`,
          <OrgSwitcherTrigger orgName={orgName} onClick={onOpenOrgSwitcher} news={orgNewsTotal} />
        )}
        {withTip(
          t`Aparência`,
          <button
            type="button"
            onClick={onOpenAppearance}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-overlay transition-colors min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            aria-label={t`Aparência`}
            aria-haspopup="dialog"
          >
            <Palette size={20} className="shrink-0" aria-hidden="true" />
            <span className="hidden lg:block"><Trans>Aparência</Trans></span>
          </button>
        )}
        {onOpenHelp &&
          withTip(
            t`Ajuda`,
            <button
              type="button"
              onClick={onOpenHelp}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-overlay transition-colors min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              aria-label={helpBadge > 0 ? t`Ajuda, ${unreadLabel}` : t`Ajuda`}
              aria-haspopup="dialog"
            >
              <span className="relative shrink-0">
                <CircleHelp size={20} aria-hidden="true" />
                {helpBadge > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-badge-unread px-1 text-micro font-semibold leading-none text-badge-unread-fg tabular-nums"
                  >
                    {unreadBadgeText(helpBadge)}
                  </span>
                )}
              </span>
              <span className="hidden lg:block"><Trans>Ajuda</Trans></span>
            </button>
          )}
        {showAdmin &&
          withTip(
            t`Administração`,
            <Link
              to="/admin"
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-overlay transition-colors min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              aria-label={t`Administração`}
            >
              <ShieldCheck size={20} className="shrink-0" aria-hidden="true" />
              <span className="hidden lg:block"><Trans>Administração</Trans></span>
            </Link>
          )}
        {withTip(
          t`Sair`,
          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-text-muted hover:text-semantic-error hover:bg-semantic-error/10 transition-colors min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            aria-label={t`Sair`}
          >
            <LogOut size={20} className="shrink-0" aria-hidden="true" />
            <span className="hidden lg:block"><Trans>Sair</Trans></span>
          </button>
        )}
      </div>
    </aside>
  );
}

interface SidebarProps {
  onSignOut: () => void;
  organizationId: Id<"organizations">;
  orgName: string;
  onOpenOrgSwitcher: () => void;
  theme: UiTheme;
  setTheme: (theme: UiTheme) => void;
  onOpenCopilot?: () => void;
}

export function Sidebar({ onSignOut, organizationId, orgName, onOpenOrgSwitcher, theme, setTheme, onOpenCopilot }: SidebarProps) {
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const activeTab = activeTabForPath(location.pathname);
  const { can } = usePermissions(organizationId);
  const { modules } = useOrgModules(organizationId);
  const expanded = useMediaQuery("(min-width: 1024px)");

  const items = useMemo(() => visibleNavItems(can, modules), [can, modules]);
  const groups = useMemo(() => groupNavItems(items), [items]);
  const badges = useNavBadges(organizationId, items);
  const orgNews = useOrgNews(organizationId);
  const supportUnread = useSupportUnread(organizationId);
  const showAdminEntry = useShowAdminEntry();

  return (
    <>
    <SidebarView
      items={items}
      groups={groups}
      activeTab={activeTab}
      badges={badges}
      collapsed={!expanded}
      orgName={orgName}
      onNavigate={(tab) => navigate(TAB_ROUTES[tab])}
      onSignOut={onSignOut}
      onOpenOrgSwitcher={onOpenOrgSwitcher}
      orgNewsTotal={orgNews.total}
      onOpenAppearance={() => setAppearanceOpen(true)}
      onOpenHelp={() => setHelpOpen(true)}
      helpBadge={supportUnread}
      onOpenCopilot={onOpenCopilot}
      showAdmin={showAdminEntry}
      copilotKeys={copilotAriaShortcut(detectIsMac())}
    />
    <HelpMenu open={helpOpen} onClose={() => setHelpOpen(false)} organizationId={organizationId} />
    <ThemePickerModal open={appearanceOpen} organizationId={organizationId} onClose={() => setAppearanceOpen(false)} theme={theme} setTheme={setTheme} />
    </>
  );
}
