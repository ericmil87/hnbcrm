import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { NONE_VALUE, type CatalogFilters, type CatalogGroup } from "@/lib/catalogFilters";
import { AVAILABILITY_LABELS } from "@/lib/catalogForm";
import {
  fieldFilterError, filterableFields, itemTypeLabel, withFieldFilter,
  type CatalogFieldDef, type FieldFilterValue, type FieldFilterValues,
} from "@/lib/catalogListFields";

interface CatalogListFiltersProps {
  open: boolean;
  onClose: () => void;
  filters: CatalogFilters;
  onChange: <K extends "category" | "brand" | "tag" | "itemType" | "availability" | "visibility" | "missing">(key: K, value: CatalogFilters[K]) => void;
  options: { categories: CatalogGroup[]; brands: CatalogGroup[]; tags: CatalogGroup[]; partial: boolean };
  defs: readonly CatalogFieldDef[];
  fields: FieldFilterValues;
  onFieldsChange: (next: FieldFilterValues) => void;
  /** Shop extension: only with it an item has a profile. */
  shop: boolean;
  activeCount: number;
  onClear: () => void;
}

const groupOptions = (groups: CatalogGroup[], chosen: string | null, all: string, none: string) => [
  { value: "", label: all },
  { value: NONE_VALUE, label: none },
  // A value that is on but not in the list (last item changed, or list cut short) still shows what is filtering.
  ...(chosen && chosen !== NONE_VALUE && !groups.some((g) => g.value === chosen) ? [{ value: chosen, label: chosen }] : []),
  ...groups.map((g) => ({ value: g.value, label: `${g.value} (${g.count})` })),
];

/** Filters of the list: a panel under the search on wide screens, a bottom sheet on the phone. */
export function CatalogListFilters(props: CatalogListFiltersProps) {
  const isPhone = useMediaQuery("(max-width: 767px)");
  const { open, onClose, activeCount, onClear } = props;
  if (!open) return null;
  if (!isPhone) {
    return (
      <div className="grid gap-3 rounded-card border border-border bg-surface-raised p-3 md:grid-cols-2 lg:grid-cols-3">
        <FilterControls {...props} />
        {activeCount > 0 && (
          <Button variant="ghost" onClick={onClear} className="self-end">
            <Trans>Limpar filtros</Trans>
          </Button>
        )}
      </div>
    );
  }
  return (
    <Modal open onClose={onClose} title={t`Filtros`}>
      <div className="grid gap-3">
        <FilterControls {...props} />
        <div className="flex gap-2 pt-2">
          {activeCount > 0 && (
            <Button variant="secondary" className="flex-1" onClick={onClear}>
              <Trans>Limpar filtros</Trans>
            </Button>
          )}
          <Button className="flex-1" onClick={onClose}>
            <Trans>Ver resultado</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function FilterControls({ filters, onChange, options, defs, fields, onFieldsChange, shop }: CatalogListFiltersProps) {
  return (
    <>
      <Select
        label={t`Categoria`}
        value={filters.category ?? ""}
        onValueChange={(v) => onChange("category", v || null)}
        options={groupOptions(options.categories, filters.category, t`Todas`, t`Sem categoria`)}
      />
      <Select
        label={t`Marca`}
        value={filters.brand ?? ""}
        onValueChange={(v) => onChange("brand", v || null)}
        options={groupOptions(options.brands, filters.brand, t`Todas`, t`Sem marca`)}
      />
      <Select
        label={t`Etiqueta`}
        value={filters.tag ?? ""}
        onValueChange={(v) => onChange("tag", v || null)}
        options={groupOptions(options.tags, filters.tag, t`Todas`, t`Sem etiqueta`)}
      />
      <Select
        label={t`Disponibilidade`}
        value={filters.availability}
        onValueChange={(v) => onChange("availability", v as CatalogFilters["availability"])}
        options={[{ value: "todas", label: t`Todas` }, ...Object.entries(AVAILABILITY_LABELS).map(([value, label]) => ({ value, label }))]}
      />
      <Select
        label={t`No atendimento`}
        value={filters.visibility}
        onValueChange={(v) => onChange("visibility", v as CatalogFilters["visibility"])}
        options={[
          { value: "todos", label: t`Tudo` },
          { value: "visiveis", label: t`Aparece` },
          { value: "ocultos", label: t`Não aparece` },
        ]}
      />
      <Select
        label={t`Cadastro incompleto`}
        value={filters.missing}
        onValueChange={(v) => onChange("missing", v as CatalogFilters["missing"])}
        options={[
          { value: "nada", label: t`Não filtrar` },
          { value: "foto", label: t`Sem foto` },
          { value: "categoria", label: t`Sem categoria` },
          { value: "marca", label: t`Sem marca` },
          ...(shop ? [{ value: "perfil", label: t`Sem perfil` }] : []),
        ]}
      />
      <Select
        label={itemTypeLabel(filterableFields(defs))}
        value={filters.itemType ?? "todos"}
        onValueChange={(v) => onChange("itemType", v as CatalogFilters["itemType"])}
        options={[
          { value: "todos", label: t`Produtos e serviços` },
          { value: "produtos", label: t`Só produtos` },
          { value: "servicos", label: t`Só serviços` },
        ]}
      />
      {filterableFields(defs).map((def) => (
        <FieldFilter
          key={def.key}
          def={def}
          value={fields[def.key] ?? {}}
          onChange={(change) => onFieldsChange(withFieldFilter(fields, def.key, change))}
        />
      ))}
      {options.partial && (
        <p className="text-xs text-text-muted md:col-span-full">
          <Trans>Há categorias, marcas ou etiquetas demais para listar todas. Use a busca para achar as outras.</Trans>
        </p>
      )}
    </>
  );
}

function FieldFilter({ def, value, onChange }: { def: CatalogFieldDef; value: FieldFilterValue; onChange: (change: FieldFilterValue) => void }) {
  const label = def.unit ? `${def.label} (${def.unit})` : def.label;
  if (def.type === "boolean") {
    return (
      <Select
        label={label}
        value={value.eq ?? ""}
        onValueChange={(eq) => onChange({ eq })}
        options={[{ value: "", label: t`Tudo` }, { value: "sim", label: t`Sim` }, { value: "nao", label: t`Não` }]}
      />
    );
  }
  if (def.type === "select" || def.type === "multiselect") {
    return (
      <Select
        label={label}
        value={value.eq ?? ""}
        onValueChange={(eq) => onChange({ eq })}
        options={[{ value: "", label: t`Tudo` }, ...(def.options ?? []).map((option) => ({ value: option, label: option }))]}
      />
    );
  }
  if (def.type === "text") {
    return <LateInput label={label} placeholder={t`Texto igual ao do cadastro`} value={value.eq ?? ""} onChange={(eq) => onChange({ eq })} />;
  }
  const date = def.type === "date";
  const error = fieldFilterError(def, value);
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 block text-[13px] font-medium text-text-secondary">{label}</legend>
      <div className="grid grid-cols-2 gap-2">
        <LateInput ariaLabel={t`${label}: de`} placeholder={t`De`} date={date} value={value.min ?? ""} onChange={(min) => onChange({ min })} />
        <LateInput ariaLabel={t`${label}: até`} placeholder={t`Até`} date={date} value={value.max ?? ""} onChange={(max) => onChange({ max })} />
      </div>
      {error && <p role="alert" className="mt-1.5 text-[13px] text-semantic-error">{error}</p>}
    </fieldset>
  );
}

/** Text that only becomes a filter after a pause in the typing. */
function LateInput({ label, ariaLabel, placeholder, value, date, onChange }: {
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  value: string;
  date?: boolean;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const settled = useDebouncedValue(text, 400);
  const sent = useRef(value);
  const send = useRef(onChange);
  send.current = onChange;
  // Changed from outside (clear filters, browser back).
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    if (settled === sent.current) return;
    sent.current = settled;
    send.current(settled);
  }, [settled]);
  return (
    <Input
      label={label}
      aria-label={ariaLabel}
      placeholder={placeholder}
      type={date ? "date" : "text"}
      value={text}
      onChange={(e) => setText(e.target.value)}
      className="min-h-11"
    />
  );
}
