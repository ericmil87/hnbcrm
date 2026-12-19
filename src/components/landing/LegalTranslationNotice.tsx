import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { activeLocale } from "@/i18n";
import { SOURCE_UI_LOCALE } from "@/i18n/locale";

/**
 * Aviso discreto nas páginas legais: só aparece quando a interface não está em português, e aponta
 * para a versão em português, que é a que vale.
 */
export function LegalTranslationNotice({ portugueseHref }: { portugueseHref: string }) {
  if (activeLocale() === SOURCE_UI_LOCALE) return null;
  return (
    <p className="text-sm text-text-muted leading-relaxed">
      <Trans>
        Esta é uma tradução de cortesia. Em caso de divergência, vale{" "}
        <Link to={portugueseHref} className="text-brand-400 hover:text-brand-300 transition-colors">
          a versão em português
        </Link>
        .
      </Trans>
    </p>
  );
}
