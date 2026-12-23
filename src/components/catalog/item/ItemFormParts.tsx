import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { CatalogItemType, CatalogPriceMode } from "../../../../convex/lib/catalog";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { ITEM_TYPE_LABELS, PRICE_MODE_LABELS, type CatalogFormErrors, type CatalogFormState } from "@/lib/catalogForm";

export interface FormPartProps {
  form: CatalogFormState;
  errors: CatalogFormErrors;
  set: <K extends keyof CatalogFormState>(key: K, value: CatalogFormState[K]) => void;
}

/** What identifies and sells the item. */
export function ItemBasics({ form, errors, set, typeLabel, categories, brands, priceNotice }: FormPartProps & {
  /** See `itemTypeLabel`. */
  typeLabel: string;
  categories: string[];
  brands: string[];
  /** Scheduled price in force: the field below is not what the customer sees now. */
  priceNotice: string | null;
}) {
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="text-[13px] font-medium text-text-secondary">{typeLabel}</p>
        <SegmentedControl
          ariaLabel={typeLabel}
          value={form.itemType}
          onValueChange={(v) => set("itemType", v as CatalogItemType)}
          options={Object.entries(ITEM_TYPE_LABELS).map(([value, label]) => ({ value, label }))}
        />
      </div>
      <Input label={t`Nome`} value={form.name} error={errors.name} onChange={(e) => set("name", e.target.value)} />
      <div className="space-y-1">
        <p className="text-[13px] font-medium text-text-secondary"><Trans>Preço</Trans></p>
        <SegmentedControl
          ariaLabel={t`Forma de preço`}
          value={form.priceMode}
          onValueChange={(v) => set("priceMode", v as CatalogPriceMode)}
          options={Object.entries(PRICE_MODE_LABELS).map(([value, label]) => ({ value, label }))}
        />
        {form.priceMode === "on_quote" && (
          <p className="text-caption text-text-muted">
            <Trans>O cliente vê "Valor sob consulta". A IA não fala em valor: pergunta o necessário e passa para a equipe.</Trans>
          </p>
        )}
        {form.priceMode === "from" && (
          <p className="text-caption text-text-muted"><Trans>O cliente vê "A partir de" e o valor. O total do pedido fica para a equipe.</Trans></p>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {form.priceMode !== "on_quote" && (
          <Input
            label={form.priceMode === "from" ? t`Valor inicial` : t`Preço`}
            inputMode="decimal"
            value={form.price}
            error={errors.price}
            onChange={(e) => set("price", e.target.value)}
          />
        )}
        {form.priceMode === "fixed" && (
          <Input
            label={t`Preço original (opcional)`}
            inputMode="decimal"
            value={form.compareAtPrice}
            error={errors.compareAtPrice}
            onChange={(e) => set("compareAtPrice", e.target.value)}
          />
        )}
        {priceNotice && form.priceMode !== "on_quote" && <p className="text-xs text-text-secondary sm:col-span-2">{priceNotice}</p>}
        <Input label={t`Categoria`} list="catalogo-categorias" value={form.category} onChange={(e) => set("category", e.target.value)} />
        <Input label={t`Marca`} list="catalogo-marcas" value={form.brand} onChange={(e) => set("brand", e.target.value)} />
        <datalist id="catalogo-marcas">
          {brands.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <datalist id="catalogo-categorias">
          {categories.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      <Textarea label={t`Descrição`} rows={4} value={form.description} onChange={(e) => set("description", e.target.value)} />
      <Switch
        label={t`Visível para atendimento`}
        description={t`Se desligado, aparece só nesta tela: a IA não usa.`}
        checked={form.visible}
        onCheckedChange={(v) => set("visible", v)}
      />
    </div>
  );
}

/** Codes, variations and words for the search: what most people leave blank. */
export function ItemMoreFields({ form, errors, set }: FormPartProps) {
  return (
    <div className="space-y-3">
      <Textarea
        label={t`Variações`}
        hint={t`Uma por linha. Quantidade opcional: Cor 1: 5`}
        rows={3}
        value={form.variants}
        onChange={(e) => set("variants", e.target.value)}
      />
      <Textarea
        label={t`Atributos`}
        hint={t`Um por linha, como Material: madeira`}
        rows={3}
        value={form.attributes}
        error={errors.attributes}
        onChange={(e) => set("attributes", e.target.value)}
      />
      <Input label={t`Apelidos`} value={form.aliases} onChange={(e) => set("aliases", e.target.value)} placeholder={t`Outros nomes, separados por vírgula`} />
      <Input label={t`Etiquetas`} value={form.tags} onChange={(e) => set("tags", e.target.value)} placeholder={t`Separadas por vírgula`} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label={t`Código`} value={form.code} onChange={(e) => set("code", e.target.value)} placeholder={t`Gerado se ficar vazio`} />
        <Input
          label={t`Código no sistema externo (opcional)`}
          value={form.externalCode}
          onChange={(e) => set("externalCode", e.target.value)}
          placeholder={t`Ex.: o código no seu ERP`}
        />
      </div>
    </div>
  );
}
