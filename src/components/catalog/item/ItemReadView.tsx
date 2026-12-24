import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { ExternalLink } from "lucide-react";
import type { api } from "../../../../convex/_generated/api";
import { CATALOG_TEXT_LIMITS } from "../../../../convex/lib/catalogTypes";
import { effectivePrice, withEffectivePrice } from "../../../../convex/lib/catalogPrice";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AVAILABILITY_LABELS, catalogPriceLabel } from "@/lib/catalogForm";
import { AVAILABILITY_TONES } from "@/lib/catalogItemAvailability";
import { linkError } from "@/lib/catalogItemExtras";
import { visibilityLabel } from "@/lib/catalogItemScope";
import { formatCount, formatDate } from "@/lib/format";
import { AvailabilitySelect } from "../CatalogRowItem";
import { QuantityStepper } from "../QuantityStepper";
import { useItemAvailability } from "../useItemAvailability";
import { ConfirmAvailability } from "./ConfirmAvailability";
import { AttachmentList } from "./ItemAttachments";
import { ScheduledPriceList } from "./ItemScheduledPrices";

export type ItemDetail = NonNullable<FunctionReturnType<typeof api.catalog.getItemDetail>>;

interface ItemReadViewProps {
  detail: ItemDetail;
  now: number;
  timeZone: string;
  money: (cents: number) => string;
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-medium text-text-muted">{title}</h3>
      {children}
    </section>
  );
}

/** The item for who sees it but does not edit it. Availability stays one touch away when the person may change it. */
export function ItemReadView({ detail, now, timeZone, money }: ItemReadViewProps) {
  const { item, attachments } = detail;
  const price = effectivePrice(item, now);
  const shown = withEffectivePrice(item, now);
  const until = price.endsAt === undefined ? null : formatDate(price.endsAt - 1, { timeZone });
  const fields = detail.fields.filter((field) => field.text !== undefined);
  const ranges = item.priceMode === "on_quote" ? [] : (item.scheduledPrices ?? []);

  return (
    <div className="space-y-5">
      {item.imageUrls.length > 0 && (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {item.imageUrls.map((url, index) => {
            const position = index + 1;
            return (
              <li key={url}>
                <img src={url} alt={t`Foto ${position}`} loading="lazy" referrerPolicy="no-referrer" className="aspect-square w-full rounded-lg bg-surface-sunken object-contain" />
              </li>
            );
          })}
        </ul>
      )}
      <div className="space-y-1">
        <p className="text-xs text-text-muted">{[item.brand, item.category, item.code].filter(Boolean).join(" · ")}</p>
        {shown.compareAtPriceCents !== undefined && <p className="text-sm tabular-nums text-text-muted line-through">{money(shown.compareAtPriceCents)}</p>}
        <p className="text-xl font-semibold tabular-nums text-text-primary">{catalogPriceLabel(shown, money)}</p>
        {price.source === "scheduled" && (
          <p className="text-sm text-text-secondary">
            {price.label ?? t`Preço agendado`}
            {until !== null && ` · ${t`até ${until}`}`}
          </p>
        )}
      </div>
      <Block title={t`Disponibilidade`}>
        <ItemAvailability item={item} now={now} />
      </Block>
      {fields.length > 0 && (
        <dl className="grid grid-cols-2 gap-3">
          {fields.map((field) => (
            <div key={field.key} className="min-w-0">
              <dt className="text-xs font-medium text-text-muted">{field.label}</dt>
              <dd className="break-words text-sm text-text-primary">{field.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.description && (
        <Block title={t`Descrição`}>
          <p className="whitespace-pre-wrap break-words text-sm text-text-primary">{item.description}</p>
        </Block>
      )}
      {item.variants.length > 0 && (
        <Block title={t`Variações`}>
          <ul className="space-y-1 text-sm text-text-primary">
            {item.variants.map((variant) => (
              <li key={variant.name} className="flex justify-between gap-2">
                <span className="min-w-0 break-words">{variant.name}</span>
                <span className="shrink-0 tabular-nums text-text-secondary">
                  {[variant.priceCents === undefined ? null : money(variant.priceCents), variant.quantity === undefined ? null : formatCount(variant.quantity)].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}
      {item.attributes.length > 0 && (
        <Block title={t`Atributos`}>
          <ul className="space-y-1 text-sm text-text-primary">
            {item.attributes.map((attribute, index) => (
              <li key={index} className="break-words">{attribute.name}: {attribute.value}</li>
            ))}
          </ul>
        </Block>
      )}
      {item.link && linkError(item.link) === null && (
        <a
          href={item.link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-field text-sm text-text-primary underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <ExternalLink size={16} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{item.link}</span>
        </a>
      )}
      {attachments.length > 0 && (
        <Block title={t`Anexos`}>
          <AttachmentList files={attachments} />
        </Block>
      )}
      {ranges.length > 0 && (
        <Block title={t`Preço agendado`}>
          <ScheduledPriceList ranges={ranges} now={now} timeZone={timeZone} money={money} />
        </Block>
      )}
      <dl className="grid grid-cols-2 gap-3 text-sm text-text-primary">
        <div className="min-w-0">
          <dt className="text-xs font-medium text-text-muted"><Trans>Responsável</Trans></dt>
          <dd className="break-words">{item.ownerName ?? t({ message: "Empresa", context: "dono do item do catálogo" })}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-text-muted"><Trans>Quem vê</Trans></dt>
          <dd>{visibilityLabel(item.visibility)}</dd>
        </div>
      </dl>
    </div>
  );
}

function ItemAvailability({ item: stored, now }: { item: ItemDetail["item"]; now: number }) {
  const { shown, change, setAvailability, setQuantity } = useItemAvailability();
  const item = shown(stored);
  const { name, quantity } = item;
  const [note, setNote] = useState(item.availabilityNote ?? "");
  const counted = quantity === undefined ? "" : formatCount(quantity);

  if (!item.canSetAvailability) {
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1">
          <Badge variant={AVAILABILITY_TONES[item.availability]}>{AVAILABILITY_LABELS[item.availability]}</Badge>
          {quantity !== undefined && <Badge className="tabular-nums"><Trans>Quantidade: {counted}</Trans></Badge>}
        </div>
        {item.availabilityNote && <p className="break-words text-sm text-text-secondary">{item.availabilityNote}</p>}
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-card border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-40 flex-1">
          <AvailabilitySelect name={name} value={item.availability} onChange={(value) => void setAvailability(item, value)} />
        </div>
        {quantity !== undefined && <QuantityStepper name={name} value={quantity} onCommit={(value) => void setQuantity(item, value)} />}
      </div>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void change(item, { note });
        }}
      >
        <Input label={t`Observação`} placeholder={t`Ex.: reservado até sexta`} maxLength={CATALOG_TEXT_LIMITS.availabilityNote} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={note.trim() === (item.availabilityNote ?? "")}>
          <Trans>Salvar</Trans>
        </Button>
      </form>
      <ConfirmAvailability itemId={item._id} checkedAt={stored.availabilityCheckedAt} now={now} />
    </div>
  );
}
