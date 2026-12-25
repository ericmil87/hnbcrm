import { useEffect, useRef, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { cn } from "@/lib/utils";
import { ADMIN_NAV_ITEMS } from "@/lib/adminNav";

const FOCUS =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base";

interface AdminShellProps {
  children: ReactNode;
  /** Rendered inside the "Suporte" nav item (its own component, query and error boundary). */
  supportBadge?: ReactNode;
}

/** Count pill of a nav item (visual + screen reader text). Nothing for 0. */
export function AdminNavBadge({ count, label }: { count: number | undefined; label: string }) {
  if (!count || count <= 0) return null;
  return (
    <>
      <span
        aria-hidden="true"
        className="ml-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-badge-unread px-1 text-micro font-semibold leading-none text-badge-unread-fg tabular-nums"
      >
        {count > 99 ? "99+" : count}
      </span>
      <span className="sr-only">{`, ${count} ${label}`}</span>
    </>
  );
}

/**
 * Chrome of the /admin panel: desktop side nav (md+), mobile top bar with a scrollable section strip.
 * Presentational (no Convex), so it renders in tests without a provider.
 */
export function AdminShell({ children, supportBadge }: AdminShellProps) {
  const { pathname } = useLocation();
  const stripRef = useRef<HTMLElement>(null);
  // On phones the section strip scrolls sideways: keep the current section in view.
  useEffect(() => {
    stripRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [pathname]);
  return (
    <div className="min-h-screen supports-[height:100dvh]:min-h-[100dvh] bg-surface-base">
      {/* Desktop side nav */}
      <aside className="fixed bottom-0 left-0 top-0 z-20 hidden w-16 flex-col border-r border-border bg-surface-raised md:flex lg:w-56">
        <div className="flex h-16 shrink-0 items-center gap-3 border-b border-border px-4">
          <BrandLogo variant="responsive" breakpoint="lg" size="md" />
        </div>
        <nav aria-label="Administração" className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
          <p className="hidden px-3 pb-1 text-caption font-medium text-text-muted lg:block">Administração</p>
          {ADMIN_NAV_ITEMS.map((item) => (
            <NavLink
              key={item.id}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  "flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                  FOCUS,
                  isActive ? "bg-brand-500/10 text-brand-500" : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                )
              }
            >
              <item.icon size={20} className="shrink-0" aria-hidden="true" />
              <span className="sr-only truncate lg:not-sr-only lg:block">{item.label}</span>
              {item.id === "suporte" && supportBadge}
            </NavLink>
          ))}
        </nav>
        <div className="shrink-0 border-t border-border p-2">
          <Link
            to="/app"
            aria-label="Voltar ao app"
            className={cn(
              "flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary",
              FOCUS,
            )}
          >
            <ArrowLeft size={20} className="shrink-0" aria-hidden="true" />
            <span className="hidden lg:block">Voltar ao app</span>
          </Link>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-20 border-b border-border bg-surface-raised md:hidden">
        <div className="flex h-14 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <BrandLogo variant="icon" size="md" />
            <span className="truncate text-sm font-semibold text-text-primary">Administração</span>
          </div>
          <Link
            to="/app"
            className={cn(
              "inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-sm font-medium text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
              FOCUS,
            )}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            Voltar ao app
          </Link>
        </div>
        <nav ref={stripRef} aria-label="Seções da administração" className="flex gap-1 overflow-x-auto px-2 pb-2">
          {ADMIN_NAV_ITEMS.map((item) => (
            <NavLink
              key={item.id}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  "inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors",
                  FOCUS,
                  isActive ? "bg-brand-500/10 text-brand-500" : "text-text-secondary hover:bg-surface-overlay",
                )
              }
            >
              <item.icon size={16} aria-hidden="true" />
              {item.label}
              {item.id === "suporte" && supportBadge}
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="px-4 py-4 pb-safe md:py-6 md:pl-[calc(4rem+1.5rem)] md:pr-6 lg:pl-[calc(14rem+2rem)] lg:pr-8">
        <div className="mx-auto max-w-[87.5rem]">{children}</div>
      </main>
    </div>
  );
}
