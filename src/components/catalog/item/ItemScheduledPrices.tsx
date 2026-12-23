import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Plus, Trash2 } from "lucide-react";
import type { CatalogScheduledPrice } from "../../../../convex/lib/catalogTypes";
import { CATALOG_TEXT_LIMITS, MAX_SCHEDULED_PRICES } from "../../../../convex/lib/catalogTypes";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { rangeStatus, textToInstant, type PriceRangeForm, type RangeErrors, type RangeStatus } from "@/lib/catalogItemPrices";
import { formatDateTime } from "@/lib/format";

function StatusBadge({ status }: { status: RangeStatus }) {
  if (status === "active") return <Badge variant="success"><Trans>Valendo agora</Trans></Badge>;
  return status === "upcoming" ? <Badge variant="info"><Trans>Agendado</Trans></Badge> : <Badge><Trans>Encerrado</Trans></Badge>;
}

/** Read only list of the ranges. */
export function ScheduledPriceList({ ranges, now, timeZone, money }: {
  ranges: readonly CatalogScheduledPrice[];
  now: number;
  timeZone: string;
  money: (cents: number) => string;
}) {
  return (
    <ul className="space-y-2">
      {ranges.map((range) => {
        const start = formatDateTime(range.startsAt, { timeZone });
        const end = range.endsAt === undefined ? null : formatDateTime(range.endsAt, { timeZone });
        return (
          <li key={range.startsAt} className="rounded-field border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold tabular-nums text-text-primary">{money(range.priceCents)}</span>
              <StatusBadge status={rangeStatus(range, now)} />
            </div>
            {range.label && <p className="break-words text-text-secondary">{range.label}</p>}
            <p className="text-xs tabular-nums text-text-muted">{end ? t`De ${start} até ${end}` : t`A partir de ${start}, sem data para acabar`}</p>
          </li>
        );
      })}
    </ul>
  );
}

interface ItemScheduledPricesProps {
  value: PriceRangeForm[];
  onChange: (next: PriceRangeForm[]) => void;
  errors: Readonly<Record<string, RangeErrors>>;
  /** Problem of the whole list (ranges that overlap), in the server's words. */
  message: string | null;
  now: number;
  timeZone: string;
}

/** Prices with a start and an end; the item's price is worth outside them. Saved with the form. */
export function ItemScheduledPrices({ value, onChange, errors, message, now, timeZone }: ItemScheduledPricesProps) {
  const max = MAX_SCHEDULED_PRICES;
  const set = (id: string, change: Partial<PriceRangeForm>) => onChange(value.map((range) => (range.id === id ? { ...range, ...change } : range)));
  const add = () => onChange([...value, { id: crypto.randomUUID(), price: "", startsAt: "", endsAt: "", label: "" }]);

  return (
    <div className="space-y-3">
      <p className="text-xs text-text-muted">
        <Trans>No período, este valor substitui o preço do cadastro, inclusive nas respostas da IA. Horário da organização.</Trans>
      </p>
      {value.map((range, index) => {
        const position = index + 1;
        const problems = errors[range.id] ?? {};
        const startsAt = textToInstant(range.startsAt, timeZone);
        const endsAt = range.endsAt ? textToInstant(range.endsAt, timeZone) : undefined;
        return (
          <fieldset key={range.id} className="min-w-0 space-y-3 rounded-card border border-border p-3">
            <legend className="sr-only">{t`Preço agendado ${position}`}</legend>
            <div className="flex items-center justify-between gap-2">
              {startsAt !== null && endsAt !== null ? <StatusBadge status={rangeStatus({ startsAt, endsAt }, now)} /> : <span />}
              <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Remover o preço agendado ${position}`} onClick={() => onChange(value.filter((r) => r.id !== range.id))}>
                <Trash2 size={16} aria-hidden="true" />
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label={t`Preço no período`} error={problems.price}>
                {(control) => <Input {...control} inputMode="decimal" value={range.price} onChange={(e) => set(range.id, { price: e.target.value })} />}
              </FormField>
              <FormField label={t`Nome (opcional)`}>
                {(control) => (
                  <Input {...control} maxLength={CATALOG_TEXT_LIMITS.priceLabel} placeholder={t`Ex.: Promoção de verão`} value={range.label} onChange={(e) => set(range.id, { label: e.target.value })} />
                )}
              </FormField>
              <FormField label={t`Começa em`} error={problems.startsAt}>
                {(control) => <Input {...control} type="datetime-local" value={range.startsAt} onChange={(e) => set(range.id, { startsAt: e.target.value })} className="min-h-11 min-w-0" />}
              </FormField>
              <FormField label={t`Termina em (opcional)`} error={problems.endsAt}>
                {(control) => <Input {...control} type="datetime-local" value={range.endsAt} onChange={(e) => set(range.id, { endsAt: e.target.value })} className="min-h-11 min-w-0" />}
              </FormField>
            </div>
          </fieldset>
        );
      })}
      {message && <p role="alert" className="break-words text-[13px] text-semantic-error">{message}</p>}
      <Button type="button" variant="secondary" disabled={value.length >= max} onClick={add}>
        <Plus size={16} aria-hidden="true" />
        <Trans>Agendar preço</Trans>
      </Button>
      {value.length >= max && <p className="text-xs text-text-muted"><Trans>No máximo {max}. Remova os encerrados para agendar outro.</Trans></p>}
    </div>
  );
}
