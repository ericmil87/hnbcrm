import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, Download } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { PlaygroundConfigProvider } from "@/components/developers/PlaygroundConfigProvider";
import { ApiPlayground } from "@/components/developers/ApiPlayground";
import { SEO } from "@/components/SEO";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { HomeLogoLink } from "@/components/landing/HomeLogoLink";

export function PlaygroundPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const endpointId = searchParams.get("endpoint") || undefined;

  const handleEndpointChange = (id: string | null) => {
    if (id) {
      setSearchParams({ endpoint: id });
    } else {
      setSearchParams({});
    }
  };

  return (
    <>
      <SEO
        // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
        title="API Playground"
        description={t`Teste a API REST do HNBCRM interativamente. 113 endpoints para leads, contatos, conversas, campanhas, grupos, tarefas e webhooks.`}
      />
      <PlaygroundConfigProvider>
        <div className="h-screen flex flex-col bg-surface-base text-text-primary">
          {/* Compact header */}
        <header className="flex-shrink-0 bg-surface-base border-b border-border">
          <div className="px-4 py-2.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 min-w-0">
              <HomeLogoLink>
                <BrandLogo variant="responsive" size="sm" />
              </HomeLogoLink>
              <span className="text-text-muted text-xs hidden sm:inline">/</span>
              <Link to="/developers" className="text-xs text-text-secondary hover:text-text-primary transition-colors hidden sm:inline">
                <Trans>Developers</Trans>
              </Link>
              <span className="text-text-muted text-xs">/</span>
              {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
              <span className="text-xs font-medium text-text-primary">Playground</span>
            </div>

            <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
              <PublicThemeButton />
              <a href="/api/v1/openapi.json" target="_blank" rel="noopener noreferrer">
                <Button variant="ghost" size="sm">
                  <Download size={14} />
                  {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
                  <span className="hidden sm:inline">OpenAPI Spec</span>
                </Button>
              </a>
              <Link to="/developers">
                <Button variant="ghost" size="sm">
                  <ArrowLeft size={14} />
                  <Trans>Voltar</Trans>
                </Button>
              </Link>
            </div>
          </div>
        </header>

        {/* Full-height playground */}
        <div className="flex-1 min-h-0">
          <ApiPlayground initialEndpointId={endpointId} fullPage onEndpointChange={handleEndpointChange} />
        </div>
      </div>
    </PlaygroundConfigProvider>
    </>
  );
}
