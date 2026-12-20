import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { buttonClassName } from "@/components/ui/Button";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { PublicLanguageButton } from "@/components/landing/LanguageSwitcher";
import { startHref } from "@/lib/onboardingEntry";
import { cn } from "@/lib/utils";
import { track } from "@/lib/analytics";
import { LANDING_ANCHORS, primaryCtaLabel } from "./sections/landingCopy";
import { HomeLogoLink } from "@/components/landing/HomeLogoLink";
import { useSessionHint } from "@/hooks/useSessionHint";

interface NavLink {
  href: string;
  label: string;
}

/** Links da navegação (copy aprovada). */
export function landingNavLinks(): NavLink[] {
  return [
    { href: `#${LANDING_ANCHORS.machine}`, label: t`Como funciona` },
    { href: `#${LANDING_ANCHORS.features}`, label: t`Funcionalidades` },
    { href: `#${LANDING_ANCHORS.price}`, label: t`Preços` },
    { href: `#${LANDING_ANCHORS.services}`, label: t`Feito com você` },
    { href: `#${LANDING_ANCHORS.community}`, label: t`Comunidade` },
  ];
}

const linkClass = cn(
  "inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
);

/**
 * Cabeçalho fixo da landing: logo, navegação por âncoras (segunda linha com
 * rolagem horizontal no celular), idioma (só com mais de um habilitado), botão de tema, Entrar e Testar grátis.
 * "Testar grátis" vai para `/comecar` (`startHref`). Com sessão neste
 * navegador (marca local, lida depois da hidratação), os dois viram
 * "Abrir o meu CRM".
 */
export function LandingHeader() {
  const links = landingNavLinks();
  const signedIn = useSessionHint();
  return (
    <header className="sticky top-0 z-40 border-b border-border-subtle bg-surface-base/95 backdrop-blur supports-[backdrop-filter]:bg-surface-base/80">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-2 px-4 pt-2 md:flex-nowrap md:py-2">
        <HomeLogoLink>
          <BrandLogo variant="responsive" size="md" decorative />
        </HomeLogoLink>
        <nav
          aria-label={t`Seções da página`}
          className="order-last -mx-4 flex w-[calc(100%+2rem)] gap-1 overflow-x-auto px-3 pb-1 [scrollbar-width:none] md:order-none md:mx-0 md:w-auto md:flex-1 md:justify-center md:overflow-visible md:px-0 md:pb-0 [&::-webkit-scrollbar]:hidden"
        >
          {links.map((link) => (
            <a key={link.href} href={link.href} className={linkClass}>
              {link.label}
            </a>
          ))}
        </nav>
        {/* gap-0 no celular: com o seletor de idioma, "Iniciar sesión" + "Probar gratis" (es) cabem em 375 px numa linha. */}
        <div className="ml-auto flex shrink-0 items-center gap-0 sm:gap-2">
          <PublicLanguageButton />
          <PublicThemeButton />
          {signedIn ? (
            <Link to="/app" className={buttonClassName("primary", "sm")} onClick={() => track("cta_clicked", { location: "header", target: "app" })}>
              <Trans>Abrir o meu CRM</Trans>
            </Link>
          ) : (
            <>
              <Link to="/entrar" className={buttonClassName("ghost", "sm")} onClick={() => track("cta_clicked", { location: "header", target: "login" })}>
                <Trans>Entrar</Trans>
              </Link>
              <Link to={startHref()} className={buttonClassName("primary", "sm")} onClick={() => track("cta_clicked", { location: "header", target: "signup" })}>
                {primaryCtaLabel()}
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
