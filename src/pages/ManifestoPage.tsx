import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { SEO } from "@/components/SEO";
import { Button, buttonClassName } from "@/components/ui/Button";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { AuthorCard } from "@/components/landing/AuthorCard";
import { Footer } from "@/components/landing/Footer";
import { NewsletterForm } from "@/components/landing/NewsletterForm";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { PublicLanguageButton } from "@/components/landing/LanguageSwitcher";
import {
  MANIFESTO_CHAPTERS,
  manifestoClosing,
  manifestoEyebrow,
  manifestoLead,
  MANIFESTO_SEO,
  manifestoSignature,
  manifestoTitle,
} from "@/components/landing/manifestoCopy";
import { primaryCtaLabel, trustLine } from "@/components/landing/sections/landingCopy";
import { startHref } from "@/lib/onboardingEntry";
import { track } from "@/lib/analytics";
import { HomeLogoLink } from "@/components/landing/HomeLogoLink";

const SITE_URL = import.meta.env.VITE_SITE_URL || "https://hnbcrm.com";

/** `/manifesto`: texto longo para ler, assinado pelo autor. Página pública, sem Convex. */
export function ManifestoPage() {
  return (
    <div className="min-h-screen bg-surface-base text-text-primary">
      <SEO
        title={MANIFESTO_SEO.title}
        description={MANIFESTO_SEO.description}
        canonical={`${SITE_URL}/manifesto`}
        ogType="article"
        preloadDisplayFont
      />
      <header className="px-4 pt-6">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <HomeLogoLink>
            <BrandLogo variant="wordmark" size="md" />
          </HomeLogoLink>
          <div className="flex items-center gap-1 sm:gap-2">
            {/* Celular: o seletor fica no rodapé (o cabeçalho não tem largura para mais um botão em 375 px). */}
            <PublicLanguageButton className="hidden sm:inline-flex" />
            <PublicThemeButton />
            <Link to="/">
              <Button variant="ghost" size="sm">
                <ArrowLeft size={16} />
                <span className="sm:hidden"><Trans>Voltar</Trans></span>
                <span className="hidden sm:inline"><Trans>Voltar ao início</Trans></span>
              </Button>
            </Link>
            <Link to="/entrar">
              <Button variant="ghost" size="sm">
                <Trans>Entrar</Trans>
              </Button>
            </Link>
          </div>
        </div>
      </header>
      <main className="px-4 pb-20 pt-12 md:pt-16">
        <article className="mx-auto max-w-2xl">
          <header>
            <p className="text-caption font-semibold uppercase tracking-wide text-brand-600">{manifestoEyebrow()}</p>
            <h1 className="mt-2 font-display text-3xl font-bold leading-tight text-text-primary md:text-5xl">
              {manifestoTitle()}
            </h1>
            <p className="mt-6 text-lg leading-relaxed text-text-secondary md:text-xl">{manifestoLead()}</p>
          </header>

          {MANIFESTO_CHAPTERS.map((chapter) => (
            <section key={chapter.id} aria-labelledby={chapter.id} className="mt-14 md:mt-20">
              <h2
                id={chapter.id}
                className="scroll-mt-24 font-display text-2xl font-bold leading-snug text-text-primary md:text-3xl"
              >
                {chapter.title}
              </h2>
              <div className="mt-5 space-y-5 text-base leading-relaxed text-text-primary md:text-lg">
                {chapter.paragraphs.map((p) => (
                  <p key={p}>{p}</p>
                ))}
              </div>
            </section>
          ))}

          <div className="mt-16 border-t border-border pt-12 md:mt-24 md:pt-16">
            <p className="font-display text-2xl font-bold leading-snug text-text-primary md:text-4xl">
              {manifestoClosing()}
            </p>
            <p className="mt-6 text-base text-text-secondary md:text-lg">{manifestoSignature()}</p>
          </div>
        </article>

        <div className="mx-auto mt-16 max-w-2xl space-y-12 md:mt-20">
          <AuthorCard className="bg-surface-raised" />

          <section aria-labelledby="manifesto-novidades" className="rounded-card border border-border bg-surface-raised p-5 md:p-6">
            <h2 id="manifesto-novidades" className="font-display text-xl font-bold text-text-primary md:text-2xl">
              <Trans>Receba as novidades</Trans>
            </h2>
            <div className="mt-4">
              <NewsletterForm source="manifesto" />
            </div>
          </section>

          <section aria-label={t`Experimente o HNBCRM`} className="text-center">
            <Link
              to={startHref()}
              className={buttonClassName("primary", "lg", "w-full sm:w-auto")}
              onClick={() => track("cta_clicked", { location: "manifesto", target: "signup" })}
            >
              {primaryCtaLabel()}
            </Link>
            <p className="mt-3 text-sm text-text-muted">{trustLine()}</p>
            <Link
              to="/funcionalidades"
              className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-brand-400 underline-offset-4 hover:underline"
            >
              <Trans>Ver todas as funcionalidades</Trans>
            </Link>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
