import { Trans } from "@lingui/react/macro";
import type { Profile, Trait } from "../../../../convex/lib/catalogProfile";
import { toggleValue } from "@/lib/catalogProfileForm";
import { cn } from "@/lib/utils";

interface ProfileChipsProps {
  traits: Trait[];
  value: Profile;
  onChange: (key: string, values: string[]) => void;
  disabled?: boolean;
}

/** Uma fileira de chips por característica; tocar liga ou desliga o valor. */
export function ProfileChips({ traits, value, onChange, disabled }: ProfileChipsProps) {
  return (
    <div className="space-y-3">
      {traits.map((trait) => {
        const current = value[trait.key] ?? [];
        return (
          <fieldset key={trait.key} className="space-y-1.5">
            <legend className="text-sm font-medium text-text-primary">
              {trait.name}
              {!trait.multi && <span className="ml-1 text-caption font-normal text-text-muted"><Trans>(um valor)</Trans></span>}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {trait.values.map(({ value: option }) => {
                const on = current.includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={on}
                    disabled={disabled}
                    onClick={() => onChange(trait.key, toggleValue(current, option, trait.multi))}
                    className={cn(
                      "inline-flex h-8 coarse:h-11 items-center rounded-full px-3 text-sm transition-colors",
                      "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base",
                      "disabled:opacity-60",
                      on
                        ? "bg-brand-500/20 font-medium text-text-primary ring-1 ring-inset ring-brand-500/40"
                        : "bg-surface-sunken text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
