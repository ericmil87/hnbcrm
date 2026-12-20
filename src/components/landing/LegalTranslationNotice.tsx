import { Trans } from "@lingui/react/macro";
import { activeLocale } from "@/i18n";
import { SOURCE_UI_LOCALE } from "@/i18n/locale";

/**
 * Aviso discreto nas páginas legais: só aparece quando a interface não está em português, e aponta
 * para a versão em português, que é a que vale. O link é um `<a>` cru de propósito: dentro de `/es` ou
 * `/en` o roteador tem `basename`, e um `<Link to="/termos">` levaria de volta à própria tradução.
 */
export function LegalTranslationNotice({ portugueseHref }: { portugueseHref: string }) {
  if (activeLocale() === SOURCE_UI_LOCALE) return null;
  return (
    <p className="text-sm text-text-muted leading-relaxed">
      <Trans>
        Esta é uma tradução de cortesia. Em caso de divergência, vale{" "}
        <a href={portugueseHref} hrefLang="pt-BR" className="text-brand-400 hover:text-brand-300 transition-colors">
          a versão em português
        </a>
        .
      </Trans>
    </p>
  );
}
