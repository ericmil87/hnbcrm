import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Check, Eye, EyeOff, Flag, Package, Pencil, User, X } from "lucide-react";
import type { CatalogAvailability } from "../../../convex/lib/catalog";
import { parsePriceCents } from "../../../convex/lib/catalogImport";
import { effectivePrice, withEffectivePrice } from "../../../convex/lib/catalogPrice";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { AVAILABILITY_LABELS, catalogPriceLabel, centsToText } from "@/lib/catalogForm";
import { AVAILABILITY_TONES } from "@/lib/catalogItemAvailability";
import { openFlagsLabel, type CatalogListRow } from "@/lib/catalogList";
import { formatCount, formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ManagementBadge } from "./ManagementBadge";
import { QuantityStepper } from "./QuantityStepper";

/** 44 px of touch area around the 18 px box; the negative margin keeps the row where it was. */
export const ROW_CHECKBOX_TARGET = "items-center coarse:-mx-2 coarse:min-h-11 coarse:min-w-11 coarse:justify-center";

export const AVAILABILITY_OPTIONS = defineCopy(() => Object.entries(AVAILABILITY_LABELS).map(([value, label]) => ({ value, label })));

/** Reinforces the written label; never the only sign. */
const TONE_BORDER = {
  success: "border-l-4 border-l-semantic-success",
  warning: "border-l-4 border-l-semantic-warning",
  error: "border-l-4 border-l-semantic-error",
  info: "border-l-4 border-l-semantic-info",
} as const;

export function AvailabilitySelect({ name, value, onChange }: { name: string; value: CatalogAvailability; onChange: (value: CatalogAvailability) => void }) {
  return (
    <Select
      aria-label={t`Disponibilidade de ${name}`}
      value={value}
      onValueChange={(v) => onChange(v as CatalogAvailability)}
      options={AVAILABILITY_OPTIONS}
      // Tight side padding: the longest label ("Sob encomenda") has to fit in the row.
      className={cn("pl-2.5 pr-8", TONE_BORDER[AVAILABILITY_TONES[value]])}
    />
  );
}

/**
 * Opens with the current value selected, so typing replaces it. iOS drops a selection made during the focus event:
 * it is made again on the next frame, unless the person already typed.
 */
function selectAll(input: HTMLInputElement) {
  const { value } = input;
  input.select();
  requestAnimationFrame(() => {
    if (input.value === value && document.activeElement === input) input.setSelectionRange(0, value.length);
  });
}

export interface CatalogRowItemProps {
  row: CatalogListRow;
  currency: string;
  /** For the price in force. */
  now: number;
  timeZone?: string;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  onOpen: () => void;
  onPrice: (priceCents: number) => void;
  onAvailability: (availability: CatalogAvailability) => void;
  onQuantity: (quantity: number) => void;
  onVisible: (visible: boolean) => void;
}

/** One item of the list. Each control follows the permission that came with the row (`canEdit`, `canSetAvailability`). */
export function CatalogRowItem(props: CatalogRowItemProps) {
  const { row, currency, now, timeZone } = props;
  const flags = openFlagsLabel(row.openFlags);
  const { name, variantCount, canEdit, canSetAvailability, ownerName, quantity } = row;
  const [broken, setBroken] = useState(false);
  const [price, setPrice] = useState<string | null>(null);
  const money = (cents: number) => formatMoney(cents / 100, currency, { fractionDigits: 2 });
  const cents = price === null ? null : parsePriceCents(price);
  const shown = withEffectivePrice(row, now);
  const current = effectivePrice(row, now);
  // The range ends BEFORE this instant: one that ends at midnight is good until the day before.
  const until = current.endsAt === undefined ? null : formatDate(current.endsAt - 1, { timeZone });
  const counted = quantity === undefined ? "" : formatCount(quantity);

  const savePrice = (event: React.FormEvent) => {
    event.preventDefault();
    if (cents === null) return;
    setPrice(null);
    if (cents !== row.priceCents) props.onPrice(cents);
  };

  return (
    <div className="flex flex-col gap-2 p-3 lg:flex-row lg:items-center lg:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {canEdit && (
          <Checkbox
            checked={props.selected}
            onChange={(e) => props.onSelect(e.target.checked)}
            aria-label={t`Selecionar ${name}`}
            containerClassName={ROW_CHECKBOX_TARGET}
          />
        )}
        <button
          type="button"
          onClick={props.onOpen}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-field text-left hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-sunken text-text-muted">
            {row.image && !broken ? (
              <img src={row.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="h-full w-full object-cover" />
            ) : (
              <Package size={20} aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 break-words text-sm font-medium text-text-primary">{name}</span>
            <span className="block truncate text-xs text-text-muted">
              {[row.brand, row.category, variantCount > 0 ? t`${variantCount} variações` : null].filter(Boolean).join(" · ") ||
                t`Sem marca ou categoria`}
            </span>
            <span className="mt-1 flex flex-wrap gap-1 empty:hidden">
              {row.itemType === "service" && <Badge variant="info"><Trans>Serviço</Trans></Badge>}
              {row.visibility !== "team" && <ManagementBadge />}
              {ownerName && (
                <Badge className="max-w-full gap-1">
                  <User size={12} aria-hidden="true" className="shrink-0" />
                  <span className="truncate">{ownerName}</span>
                </Badge>
              )}
              {flags !== null && (
                <Badge variant="error" className="gap-1">
                  <Flag size={12} aria-hidden="true" />
                  <Trans>Sinalizações: {flags}</Trans>
                </Badge>
              )}
              {!canSetAvailability && <Badge variant={AVAILABILITY_TONES[row.availability]}>{AVAILABILITY_LABELS[row.availability]}</Badge>}
              {!canSetAvailability && quantity !== undefined && <Badge className="tabular-nums"><Trans>Quantidade: {counted}</Trans></Badge>}
              {!canEdit && !row.visible && <Badge><Trans>Fora do atendimento</Trans></Badge>}
            </span>
            {row.availabilityNote && <span className="mt-0.5 line-clamp-2 break-words text-xs text-text-secondary">{row.availabilityNote}</span>}
          </span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 tabular-nums">
        {price !== null ? (
          <form onSubmit={savePrice} className="flex items-center gap-1">
            <Input
              aria-label={t`Preço de ${name}`}
              inputMode="decimal"
              autoFocus
              onFocus={(e) => selectAll(e.currentTarget)}
              value={price}
              error={cents === null ? t`Preço inválido` : undefined}
              onChange={(e) => setPrice(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setPrice(null);
              }}
              className="w-28"
            />
            <Button type="submit" size="sm" iconOnly aria-label={t`Salvar preço`} disabled={cents === null}>
              <Check size={16} aria-hidden="true" />
            </Button>
            <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Cancelar`} onClick={() => setPrice(null)}>
              <X size={16} aria-hidden="true" />
            </Button>
          </form>
        ) : (
          <span className="flex items-center gap-2">
            <span className="text-right">
              {shown.compareAtPriceCents !== undefined && (
                <span className="block text-xs text-text-muted line-through">{money(shown.compareAtPriceCents)}</span>
              )}
              <span className="block text-sm font-semibold text-text-primary">{catalogPriceLabel(shown, money)}</span>
              {current.source === "scheduled" && (
                <span className="block max-w-40 truncate text-xs text-text-secondary">
                  {current.label ?? t`Preço agendado`}
                  {until !== null && ` · ${t`até ${until}`}`}
                </span>
              )}
            </span>
            {/* On request there is no value to edit here; with a scheduled price in force, the field would change another price. */}
            {canEdit && row.priceMode !== "on_quote" && current.source === "base" && (
              <Button size="sm" variant="ghost" iconOnly aria-label={t`Alterar preço de ${name}`} onClick={() => setPrice(centsToText(row.priceCents))}>
                <Pencil size={16} aria-hidden="true" />
              </Button>
            )}
          </span>
        )}
        {canSetAvailability && quantity !== undefined && <QuantityStepper name={name} value={quantity} onCommit={props.onQuantity} />}
        {canSetAvailability && (
          <div className="w-44">
            <AvailabilitySelect name={name} value={row.availability} onChange={props.onAvailability} />
          </div>
        )}
        {/* The AI never uses a management item, so there is nothing to show or hide. */}
        {canEdit && row.visibility === "team" && (
          <Button
            size="sm"
            variant="secondary"
            iconOnly
            aria-label={row.visible ? t`Ocultar ${name} do atendimento` : t`Mostrar ${name} no atendimento`}
            aria-pressed={row.visible}
            onClick={() => props.onVisible(!row.visible)}
          >
            {row.visible ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" className="text-text-muted" />}
          </Button>
        )}
      </div>
    </div>
  );
}
