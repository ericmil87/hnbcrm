import { Languages } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Menu } from "@/components/ui/Menu";
import { ENABLED_LOCALES, activeLocale } from "@/i18n";
import { LOCALE_LABEL, type UiLocale } from "@/i18n/locale";
import { reloadIntoLocale, writeDeviceLocale } from "@/i18n/deviceLocale";
import { usePublicPage } from "@/hooks/usePublicPage";
import { localizedPath } from "@/lib/prerender/routes";
import { cn } from "@/lib/utils";

interface SwitcherProps {
  /** Languages offered; defaults to the ones enabled in this build. With a single one nothing renders. */
  locales?: readonly UiLocale[];
  className?: string;
}

/** "PT", "ES", "EN": a language code, not text (never translated). */
function shortCode(locale: UiLocale): string {
  return locale.slice(0, 2).toUpperCase();
}

function LanguageMenuButton({
  locales,
  current,
  onPick,
  className,
}: {
  locales: readonly UiLocale[];
  current: UiLocale;
  onPick: (locale: UiLocale) => void;
  className?: string;
}) {
  return (
    <Menu
      ariaLabel={t`Idioma`}
      items={locales.map((locale) => ({
        id: locale,
        label: LOCALE_LABEL[locale],
        checked: locale === current,
        onSelect: () => {
          if (locale !== current) onPick(locale);
        },
      }))}
      trigger={(props) => (
        <button
          type="button"
          {...props}
          aria-label={t`Escolher idioma`}
          className={cn(
            "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-full px-2 text-text-muted transition-colors hover:text-text-primary",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base",
            className,
          )}
        >
          <Languages size={20} aria-hidden="true" />
          <span className="hidden text-xs font-semibold sm:inline" aria-hidden="true">
            {shortCode(current)}
          </span>
        </button>
      )}
    />
  );
}

/**
 * Language of the public pages (headers): opens the same page in another language (`/precos` ->
 * `/es/precos`) with a full load, since each language is its own prerendered HTML. Stores nothing.
 */
export function PublicLanguageButton({ locales = ENABLED_LOCALES, className }: SwitcherProps) {
  const { locale, path } = usePublicPage();
  if (locales.length <= 1) return null;
  return (
    <LanguageMenuButton
      locales={locales}
      current={locale}
      className={className}
      onPick={(next) => window.location.assign(localizedPath(path, next))}
    />
  );
}

/**
 * The same choice as plain links (footer of the public pages): visible without JavaScript and to
 * crawlers, next to the `hreflang` alternates of the head.
 */
export function PublicLanguageLinks({ locales = ENABLED_LOCALES, className }: SwitcherProps) {
  const { locale: current, path } = usePublicPage();
  if (locales.length <= 1) return null;
  return (
    <nav aria-label={t`Idioma`} className={cn("flex flex-wrap items-center gap-x-1", className)}>
      <Languages size={16} aria-hidden="true" className="mr-1 text-text-muted" />
      {locales.map((locale) => (
        <a
          key={locale}
          href={localizedPath(path, locale)}
          hrefLang={locale}
          lang={locale}
          aria-current={locale === current ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center rounded-full px-2 text-sm transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
            locale === current ? "font-semibold text-text-primary" : "text-text-secondary hover:text-text-primary",
          )}
        >
          {LOCALE_LABEL[locale]}
        </a>
      ))}
    </nav>
  );
}

/**
 * Language of the signed-out screens (/entrar): stored on the device (`hnbcrm:locale`, no owner, so the
 * account that signs in next adopts it) and the page reloads into it, like the picker in Aparência.
 */
export function DeviceLanguageButton({ locales = ENABLED_LOCALES, className }: SwitcherProps) {
  if (locales.length <= 1) return null;
  return (
    <LanguageMenuButton
      locales={locales}
      current={activeLocale()}
      className={className}
      onPick={(next) => {
        writeDeviceLocale(next);
        reloadIntoLocale(next, { force: true });
      }}
    />
  );
}
