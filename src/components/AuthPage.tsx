import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { useConvexAuth } from "convex/react";
import { EmailEntryCard } from "@/components/auth/EmailEntryCard";
import { Spinner } from "@/components/ui/Spinner";
import { ArrowLeft } from "lucide-react";
import { SEO } from "@/components/SEO";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { DeviceLanguageButton } from "@/components/landing/LanguageSwitcher";
import { postLoginTarget } from "@/lib/signOutFlow";
import { parseAuthFlow, parsePlanKey, storePlanIntent } from "@/lib/authEntry";

export function AuthPage() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const initialFlow = parseAuthFlow(searchParams.get("modo"));
  const planIntent = parsePlanKey(searchParams.get("plano"));

  // Preserva o plano de interesse até a criação da organização (vale para entrar e para
  // criar conta: a entrada unificada decide o caminho depois, sem sair desta tela).
  useEffect(() => {
    storePlanIntent(planIntent);
  }, [planIntent]);

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-screen bg-surface-base">
        <Spinner size="lg" />
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to={postLoginTarget(location.state)} replace />;
  }

  return (
    <>
      <SEO
        preloadDisplayFont
        title={t`Entrar`}
        description={t`Acesse sua conta HNBCRM`}
        noindex={true}
      />
      {/* Analytics: data-ph-mask-text = session replay masks every text on /entrar (inputs are always masked). */}
      <div data-ph-mask-text="" className="relative flex items-center justify-center min-h-screen supports-[height:100dvh]:min-h-[100dvh] px-4 py-8 bg-gradient-to-b from-surface-overlay to-surface-base">
        <div className="absolute right-2 top-2 flex items-center gap-1 sm:right-4 sm:top-4">
          <DeviceLanguageButton />
          <PublicThemeButton />
        </div>
        <div className="w-full max-w-md">
        <div className="text-center mb-8 animate-fade-in-up">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text-primary transition-colors mb-6"
          >
            <ArrowLeft size={16} />
            <Trans>Voltar ao início</Trans>
          </Link>
          <BrandLogo size="xl" decorative className="mx-auto mb-4" />
          <h1 className="font-display text-3xl md:text-4xl font-bold text-text-primary mb-2">
            HNBCRM
          </h1>
          <p className="text-lg md:text-xl text-text-secondary">
            <Trans>CRM multi-tenant com colaboração humano-IA</Trans>
          </p>
        </div>
        <div className="animate-fade-in-up rounded-card border border-border-subtle bg-surface-raised p-5 shadow-card sm:p-6">
          <EmailEntryCard intent={initialFlow} autoFocus />
        </div>
      </div>
    </div>
    </>
  );
}
