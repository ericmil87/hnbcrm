import { Helmet } from 'react-helmet-async';
import { useHref } from 'react-router';
import { t } from '@lingui/core/macro';
import { ENABLED_LOCALES, activeLocale } from '@/i18n';
import { SOURCE_UI_LOCALE, type UiLocale } from '@/i18n/locale';
import { hreflangAlternates, localizedSiteUrl } from '@/lib/prerender/routes';
import { usePublicPage } from '@/hooks/usePublicPage';

/** Both share cards are 1200x630 (scripts/generate-brand-assets.mjs). */
const KNOWN_CARDS = new Set(['/og-neutral.png', '/og-image.png']);

/** Open Graph locale of each interface language (language_TERRITORY, as og:locale requires). */
const OG_LOCALE: Record<UiLocale, string> = { 'pt-BR': 'pt_BR', es: 'es_ES', en: 'en_US' };

interface SEOProps {
  title?: string;
  description?: string;
  ogImage?: string;
  /** Preload the display font (Plus Jakarta Sans) for pages whose h1 uses it above the fold (avoids layout shift). */
  preloadDisplayFont?: boolean;
  ogType?: 'website' | 'article';
  canonical?: string;
  noindex?: boolean;
}

export function SEO({
  // Product name and tagline (English on purpose, in every language).
  // eslint-disable-next-line lingui/no-unlocalized-strings -- brand name
  title = 'HNBCRM — Humans & Bots CRM',
  description = t`CRM multi-tenancy com colaboração humano-IA. Gerencie leads, pipeline, contatos e conversas com agentes de IA integrados.`,
  // Neutral wordmark-only card: index.html is served for every route (client forms included), so the
  // default must never carry marketing copy. Pages that want the marketing image pass it explicitly.
  ogImage = '/og-neutral.png',
  ogType = 'website',
  canonical,
  noindex = false,
  preloadDisplayFont = false,
}: SEOProps) {
  const siteUrl = import.meta.env.VITE_SITE_URL || 'https://hnbcrm.com';
  const fullTitle = title.includes('HNBCRM') ? title : `${title} | HNBCRM`;
  const ogImageUrl = ogImage.startsWith('http') ? ogImage : `${siteUrl}${ogImage}`;
  // Router location instead of `window`: the same component renders at build time (prerender).
  // Under a language prefix the router has a basename (/es): `pathname` comes without it and `useHref`
  // puts it back, so the default canonical is the URL of this language version.
  const { locale: pageLocale, path: pathname } = usePublicPage();
  const href = useHref(pathname);
  const canonicalUrl = canonical ? localizedSiteUrl(canonical, siteUrl, pageLocale) : `${siteUrl}${href}`;
  // hreflang only on the prerendered public pages, and only when the build has more than one language.
  const alternates = noindex ? [] : hreflangAlternates(pathname, ENABLED_LOCALES, siteUrl);
  // Language of the text on screen (= the prefix on public pages; the device/account one on /entrar).
  const ogLocale = OG_LOCALE[activeLocale()] ?? OG_LOCALE[SOURCE_UI_LOCALE];

  return (
    <Helmet>
      {/* Basic meta */}
      <title>{fullTitle}</title>
      <meta name="description" content={description} />
      <meta name="author" content="HNBCRM Team" />
      {noindex && <meta name="robots" content="noindex, nofollow" />}
      <link rel="canonical" href={canonicalUrl} />
      {alternates.map((alt) => (
        <link key={alt.hreflang} rel="alternate" hrefLang={alt.hreflang} href={alt.href} />
      ))}

      {/* Open Graph */}
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={ogImageUrl} />
      <meta property="og:url" content={canonicalUrl} />
      <meta property="og:type" content={ogType} />
      <meta property="og:site_name" content="HNBCRM" />
      <meta property="og:locale" content={ogLocale} />
      {alternates
        .filter((alt) => alt.hreflang !== 'x-default' && OG_LOCALE[alt.hreflang as UiLocale] !== ogLocale)
        .map((alt) => (
          <meta key={alt.hreflang} property="og:locale:alternate" content={OG_LOCALE[alt.hreflang as UiLocale]} />
        ))}
      {KNOWN_CARDS.has(ogImage) && <meta property="og:image:width" content="1200" />}
      {KNOWN_CARDS.has(ogImage) && <meta property="og:image:height" content="630" />}

      {/* Twitter Card */}
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={ogImageUrl} />

      {preloadDisplayFont && (
        <link rel="preload" href="/fonts/plus-jakarta-sans-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      )}
    </Helmet>
  );
}
