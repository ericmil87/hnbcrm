import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Helmet } from "react-helmet-async";
import { SEO } from "@/components/SEO";
import { Button } from "@/components/ui/Button";
import { Footer } from "@/components/landing/Footer";
import { PricingSection } from "@/components/landing/pricing/PricingSection";
import { seoDescription, SEO_TITLE } from "@/components/landing/pricing/pricingCopy";
import { formatMoney } from "@/lib/format";
import { buildPricingJsonLd } from "@/lib/pricingJsonLd";
import { PLANS } from "../../convex/lib/plans";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { PublicLanguageButton } from "@/components/landing/LanguageSwitcher";
import { HomeLogoLink } from "@/components/landing/HomeLogoLink";

const SITE_URL = import.meta.env.VITE_SITE_URL || "https://hnbcrm.com";

export function PricingPage() {
  const from = formatMoney(PLANS.essencial.monthlyBrl, "BRL", { fractionDigits: 0 });
  return (
    <div className="min-h-screen bg-surface-base text-text-primary">
      <SEO
        title={SEO_TITLE(from)}
        description={seoDescription()}
        canonical={`${SITE_URL}/precos`}
      />
      <Helmet>
        <script type="application/ld+json">{JSON.stringify(buildPricingJsonLd(SITE_URL))}</script>
      </Helmet>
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
      <main>
        <PricingSection variant="page" />
      </main>
      <Footer />
    </div>
  );
}
