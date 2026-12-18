import { t } from "@lingui/core/macro";
import { isAnalyticsConfigured, openConsentPreferences } from "@/lib/analytics";
import { cn } from "@/lib/utils";

interface CookiePreferencesLinkProps {
  className?: string;
  children?: React.ReactNode;
}

/**
 * "Preferências de cookies": reabre o aviso. Some sem `VITE_POSTHOG_KEY` (valor de build, então o HTML
 * pré-renderizado e o do navegador são iguais).
 */
export function CookiePreferencesLink({ className, children = t`Preferências de cookies` }: CookiePreferencesLinkProps) {
  if (!isAnalyticsConfigured()) return null;
  return (
    <button
      type="button"
      onClick={openConsentPreferences}
      className={cn(
        "text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
        className,
      )}
    >
      {children}
    </button>
  );
}
