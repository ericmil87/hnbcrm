import { useState } from "react";
import { useMutation } from "convex/react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { ENABLED_LOCALES, activeLocale } from "@/i18n";
import { LOCALE_LABEL, type UiLocale } from "@/i18n/locale";
import { reloadIntoLocale, writeDeviceLocale } from "@/i18n/deviceLocale";

interface LanguagePickerProps {
  organizationId: Id<"organizations">;
  /** Languages offered; defaults to the ones enabled in this build. With a single one nothing renders. */
  locales?: readonly UiLocale[];
}

/** Interface language of the signed-in person. Saves to the account, then reloads the page into it. */
export function LanguagePicker({ organizationId, locales = ENABLED_LOCALES }: LanguagePickerProps) {
  if (locales.length <= 1) return null;
  return <LanguageOptions organizationId={organizationId} locales={locales} />;
}

function LanguageOptions({ organizationId, locales }: Required<LanguagePickerProps>) {
  const setMyUiLocale = useMutation(api.teamMembers.setMyUiLocale);
  const [saving, setSaving] = useState<UiLocale | null>(null);
  const current = activeLocale();

  const choose = async (next: UiLocale) => {
    if (next === current || saving) return;
    setSaving(next);
    try {
      await setMyUiLocale({ organizationId, locale: next });
      writeDeviceLocale(next);
      reloadIntoLocale(next, { force: true });
    } catch {
      toast.error(t`Não foi possível salvar o idioma. Tente de novo.`);
      setSaving(null);
    }
  };

  return (
    <div className="space-y-2">
      <div>
        <h3 id="language-picker-label" className="text-sm font-medium text-text-primary">
          <Trans>Idioma</Trans>
        </h3>
        <p className="mt-1 text-caption text-text-secondary">
          <Trans>Vale só para você e acompanha sua conta em qualquer aparelho. A página recarrega ao trocar.</Trans>
        </p>
      </div>
      <div role="group" aria-labelledby="language-picker-label" className="flex flex-col gap-2 sm:flex-row">
        {locales.map((locale) => {
          const selected = locale === current;
          return (
            <button
              key={locale}
              type="button"
              aria-pressed={selected}
              lang={locale}
              disabled={saving !== null}
              onClick={() => void choose(locale)}
              className={cn(
                "flex min-h-[44px] flex-1 items-center gap-2 rounded-lg border border-border bg-surface-raised px-3 text-left text-sm text-text-primary transition-colors",
                "hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50",
                selected && "ring-2 ring-brand-500",
              )}
            >
              <span className="font-medium">{LOCALE_LABEL[locale]}</span>
              {selected && <Check size={16} className="ml-auto shrink-0 text-brand-500" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
