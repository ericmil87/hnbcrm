import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { CookiePreferencesLink } from "@/components/analytics/CookiePreferencesLink";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { LEGAL_ENTITY, legalIdentification } from "@/lib/legalEntity";
import { APP_BUILD } from "@/lib/pwa/appBuild";
import { versionFromBuild } from "@/lib/pwa/buildVersion";
import { LANDING_ANCHORS } from "./landingCopy";

const CHANGELOG_URL = "https://github.com/ericmil87/hnbcrm/blob/main/CHANGELOG.md";

const linkClass =
  "inline-flex min-h-11 items-center text-sm text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 md:min-h-0";

interface LandingFooterProps {
  /** Versão a exibir (padrão: a do build). Só para teste. */
  version?: string | null;
}

/**
 * Rodapé da landing (copy aprovada): marca e frase, colunas Produto e Mais,
 * linha de código aberto e desenvolvedores, identificação legal (fonte única
 * `legalEntity.ts`), Termos, Privacidade e versão com link para o CHANGELOG.
 * "Comunidade" aparece sempre (a seção existe por causa da newsletter).
 */
export function LandingFooter({ version }: LandingFooterProps) {
  const legal = legalIdentification();
  const vendedor = legal.name;
  const documento = legal.document;
  const endereco = legal.address;
  const ehCnpj = documento.replace(/\D/g, "").length === 14;
  const appVersion = version === undefined ? versionFromBuild(APP_BUILD) : version;
  return (
    <footer className="border-t border-border bg-surface-base px-4 py-12">
      <div className="mx-auto max-w-6xl">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
          <div className="col-span-2 space-y-3">
            <BrandLogo variant="wordmark" size="md" />
            <p className="max-w-xs text-sm text-text-secondary">
              <Trans>Humanos e IAs no mesmo time, atendendo no WhatsApp.</Trans>
            </p>
          </div>
          <nav aria-label={t`Produto`} className="space-y-1">
            <h2 className="text-sm font-semibold text-text-primary">
              <Trans>Produto</Trans>
            </h2>
            <ul>
              <li>
                <a href={`#${LANDING_ANCHORS.machine}`} className={linkClass}>
                  <Trans>Como funciona</Trans>
                </a>
              </li>
              <li>
                <Link to="/funcionalidades" className={linkClass}>
                  <Trans>Funcionalidades</Trans>
                </Link>
              </li>
              <li>
                <Link to="/precos" className={linkClass}>
                  <Trans>Preços</Trans>
                </Link>
              </li>
              <li>
                <a href={`#${LANDING_ANCHORS.services}`} className={linkClass}>
                  <Trans>Feito com você</Trans>
                </a>
              </li>
            </ul>
          </nav>
          <nav aria-label={t`Mais`} className="space-y-1">
            <h2 className="text-sm font-semibold text-text-primary">
              <Trans>Mais</Trans>
            </h2>
            <ul>
              <li>
                <a href={`#${LANDING_ANCHORS.community}`} className={linkClass}>
                  <Trans>Comunidade</Trans>
                </a>
              </li>
              <li>
                <Link to="/manifesto" className={linkClass}>
                  <Trans>Manifesto</Trans>
                </Link>
              </li>
              <li>
                <a href={`#${LANDING_ANCHORS.author}`} className={linkClass}>
                  <Trans>Quem faz</Trans>
                </a>
              </li>
              <li>
                <a href={`#${LANDING_ANCHORS.faq}`} className={linkClass}>
                  <Trans>Perguntas</Trans>
                </a>
              </li>
              <li>
                <Link to="/developers" className={linkClass}>
                  <Trans>Para desenvolvedores</Trans>
                </Link>
              </li>
            </ul>
          </nav>
        </div>

        <p className="mt-8 text-sm text-text-secondary">
          <Trans>Código aberto, com API, webhooks e servidor MCP.</Trans>{" "}
          <Link to="/developers" className="underline underline-offset-2 hover:text-text-primary">
            <Trans>Ver a documentação</Trans>
          </Link>
        </p>

        <address className="mt-6 text-caption not-italic text-text-muted">
          <Trans>Vendido por {vendedor}</Trans>
          {" · "}
          {legal.incomplete ? (
            t`CNPJ e endereço em atualização`
          ) : ehCnpj ? (
            <Trans>CNPJ {documento} · {endereco}</Trans>
          ) : (
            <Trans>CPF {documento} · {endereco}</Trans>
          )}
          {" · "}
          <a href={`mailto:${LEGAL_ENTITY.email}`} className="underline underline-offset-2 hover:text-text-primary">
            {LEGAL_ENTITY.email}
          </a>
        </address>

        <div className="mt-6 flex flex-col gap-2 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-5">
            <Link to="/termos" className={linkClass}>
              <Trans>Termos</Trans>
            </Link>
            <Link to="/privacidade" className={linkClass}>
              <Trans>Privacidade</Trans>
            </Link>
            <CookiePreferencesLink className={linkClass} />
          </div>
          {appVersion && (
            <a
              href={CHANGELOG_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center text-sm tabular-nums text-text-muted hover:text-text-primary md:min-h-0"
            >
              <Trans>Versão {appVersion}</Trans>
            </a>
          )}
        </div>
      </div>
    </footer>
  );
}
