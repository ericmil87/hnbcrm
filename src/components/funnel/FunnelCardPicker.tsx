import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Popover } from "@/components/ui/Popover";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  FUNNEL_CARD_FIELDS,
  FUNNEL_CARD_FIELD_LABELS,
  isFieldVisible,
  toggleFunnelCardField,
  type FunnelCardDensity,
  type FunnelCardPrefs,
} from "@/lib/funnelCardPrefs";

export interface FunnelCardPickerProps {
  prefs: FunnelCardPrefs;
  onChange: (next: FunnelCardPrefs) => void;
}

const DENSITY_OPTIONS = defineCopy(() => [
  { value: "compact", label: t`Compacto` },
  { value: "comfortable", label: t`Confortável` },
]);

/** Botão "Exibição dos cards": densidade e campos visíveis; as mudanças valem na hora. */
export function FunnelCardPicker({ prefs, onChange }: FunnelCardPickerProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const isMobile = useMediaQuery("(max-width: 767px)");

  return (
    <>
      <Tooltip content={t`Exibição dos cards`}>
        <Button
          ref={anchor}
          type="button"
          variant="secondary"
          iconOnly
          aria-label={t`Exibição dos cards`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </Button>
      </Tooltip>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchor={anchor}
        align="end"
        sheet={isMobile}
        role="dialog"
        aria-label={t`Exibição dos cards`}
        className="w-72 p-4 pb-safe"
      >
        <FunnelCardPrefsFields prefs={prefs} onChange={onChange} />
      </Popover>
    </>
  );
}

/**
 * Campos da "Exibição dos cards" (densidade + campos visíveis). Usado pelo
 * popover do desktop e pela folha aberta pelo ⋯ do cabeçalho no celular.
 */
export function FunnelCardPrefsFields({ prefs, onChange }: FunnelCardPickerProps) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-sm font-medium text-text-primary"><Trans>Densidade</Trans></p>
        <SegmentedControl
          ariaLabel={t`Densidade dos cards`}
          value={prefs.density}
          onValueChange={(density) => onChange({ ...prefs, density: density as FunnelCardDensity })}
          options={DENSITY_OPTIONS}
        />
      </div>

      <fieldset className="space-y-1">
        <legend className="mb-1 text-sm font-medium text-text-primary"><Trans>Campos no card</Trans></legend>
        {FUNNEL_CARD_FIELDS.map((field) => (
          <Checkbox
            key={field}
            id={`funnel-card-field-${field}`}
            label={FUNNEL_CARD_FIELD_LABELS[field]}
            checked={isFieldVisible(prefs, field)}
            onChange={(e) => onChange(toggleFunnelCardField(prefs, field, e.target.checked))}
            containerClassName="flex w-full items-center py-2.5 coarse:min-h-11"
          />
        ))}
      </fieldset>
    </div>
  );
}
