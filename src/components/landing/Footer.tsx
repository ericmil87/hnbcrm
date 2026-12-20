import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { CookiePreferencesLink } from "@/components/analytics/CookiePreferencesLink";
import { ExternalLink } from "lucide-react";
import { LegalIdentification } from "./LegalIdentification";
import { PublicLanguageLinks } from "./LanguageSwitcher";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { APP_BUILD } from "@/lib/pwa/appBuild";
import { versionFromBuild } from "@/lib/pwa/buildVersion";

const GITHUB_URL = "https://github.com/ericmil87/hnbcrm";
const NPM_URL = "https://www.npmjs.com/package/hnbcrm-mcp";
const CHANGELOG_URL = `${GITHUB_URL}/blob/main/CHANGELOG.md`;
const APP_VERSION = versionFromBuild(APP_BUILD);

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-sm text-text-secondary hover:text-text-primary transition-colors inline-flex items-center gap-1"
    >
      {children}
      <ExternalLink size={10} className="opacity-50" />
    </a>
  );
}

function InternalLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link
      to={to}
      className="text-sm text-text-secondary hover:text-text-primary transition-colors"
    >
      {children}
    </Link>
  );
}

export function Footer() {
  return (
    <footer className="py-12 border-t border-border">
      <div className="max-w-6xl mx-auto px-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 mb-10">
          {/* Col 1 — Brand */}
          <div className="col-span-2 md:col-span-1 space-y-3">
            <div className="flex items-center gap-2">
              <BrandLogo variant="wordmark" size="md" />
            </div>
            <p className="text-sm text-text-secondary">
              <Trans>O CRM onde humanos e IA trabalham juntos.</Trans>
            </p>
            {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
            <ExtLink href={GITHUB_URL}>GitHub</ExtLink>
          </div>

          {/* Col 2 — Produto */}
          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-text-primary"><Trans>Produto</Trans></h4>
            <div className="flex flex-col gap-2">
              <InternalLink to="/#como-funciona"><Trans>Como funciona</Trans></InternalLink>
              <InternalLink to="/precos"><Trans>Preços</Trans></InternalLink>
              <InternalLink to="/funcionalidades"><Trans>Funcionalidades</Trans></InternalLink>
              <InternalLink to="/manifesto"><Trans>Manifesto</Trans></InternalLink>
              <ExtLink href={CHANGELOG_URL}><Trans>Novidades</Trans></ExtLink>
              <InternalLink to="/entrar"><Trans>Entrar</Trans></InternalLink>
            </div>
          </div>

          {/* Col 3 — Desenvolvedores */}
          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-text-primary"><Trans>Desenvolvedores</Trans></h4>
            <div className="flex flex-col gap-2">
              <InternalLink to="/developers"><Trans>Documentação</Trans></InternalLink>
              <InternalLink to="/developers/playground"><Trans>Playground</Trans></InternalLink>
              <InternalLink to="/developers#mcp"><Trans>Servidor MCP</Trans></InternalLink>
              <InternalLink to="/developers#agent-skills"><Trans>Agent Skills</Trans></InternalLink>
            </div>
          </div>

          {/* Col 4 — Comunidade */}
          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-text-primary"><Trans>Comunidade</Trans></h4>
            <div className="flex flex-col gap-2">
              {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
              <ExtLink href={GITHUB_URL}>GitHub</ExtLink>
              {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
              <ExtLink href={NPM_URL}>npm</ExtLink>
              <ExtLink href={`${GITHUB_URL}/blob/main/CONTRIBUTING.md`}><Trans>Contribuir</Trans></ExtLink>
              <ExtLink href={`${GITHUB_URL}/security`}><Trans>Segurança</Trans></ExtLink>
            </div>
          </div>
        </div>

        <div className="mb-6">
          <LegalIdentification />
        </div>

        <PublicLanguageLinks className="mb-4 -ml-2" />

        {/* Bottom bar */}
        <div className="pt-6 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3">
          <p className="text-sm text-text-muted">
            &copy; <Trans>2026 HNBCRM. Todos os direitos reservados.</Trans>
            {APP_VERSION && (
              <>
                {" · "}
                <a
                  href={CHANGELOG_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tabular-nums hover:text-text-primary transition-colors"
                >
                  {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação) */}
                  v{APP_VERSION}
                </a>
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
            <InternalLink to="/termos"><Trans>Termos</Trans></InternalLink>
            <InternalLink to="/privacidade"><Trans>Privacidade</Trans></InternalLink>
            <CookiePreferencesLink className="text-sm text-text-secondary hover:text-text-primary transition-colors coarse:min-h-11" />
            <InternalLink to="/precos"><Trans>Preços</Trans></InternalLink>
            {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
            <ExtLink href={`${GITHUB_URL}/blob/main/LICENSE`}>MIT License</ExtLink>
          </div>
        </div>
      </div>
    </footer>
  );
}
