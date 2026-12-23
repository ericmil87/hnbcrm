import { t } from "@lingui/core/macro";
import type { CatalogFields } from "../../../../convex/lib/catalogTypes";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { activeFields, fieldOptions, type FieldText, type FieldTexts } from "@/lib/catalogItemFields";
import type { CatalogFieldDef } from "@/lib/catalogListFields";
import { cn } from "@/lib/utils";

interface ItemFieldInputsProps {
  defs: readonly CatalogFieldDef[];
  /** Values stored in the item (keeps an option that left the list). */
  stored?: CatalogFields;
  texts: FieldTexts;
  errors: Readonly<Record<string, string>>;
  onChange: (key: string, value: FieldText) => void;
}

/** The organization's own fields, each one with the control of its type. */
export function ItemFieldInputs({ defs, stored, texts, errors, onChange }: ItemFieldInputsProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {activeFields(defs).map((def) => (
        <ItemFieldInput
          key={def.key}
          def={def}
          options={fieldOptions(def, stored?.[def.key])}
          value={texts[def.key] ?? (def.type === "multiselect" ? [] : "")}
          error={errors[def.key]}
          onChange={(value) => onChange(def.key, value)}
        />
      ))}
    </div>
  );
}

function ItemFieldInput({ def, options, value, error, onChange }: {
  def: CatalogFieldDef;
  options: string[];
  value: FieldText;
  error?: string;
  onChange: (value: FieldText) => void;
}) {
  const label = def.unit ? `${def.label} (${def.unit})` : def.label;
  const { required } = def;
  const text = typeof value === "string" ? value : "";

  if (def.type === "multiselect") {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset className="min-w-0 sm:col-span-2">
        <legend className="mb-1.5 text-[13px] font-medium text-text-secondary">
          {label}
          {required && <span aria-hidden="true" className="ml-0.5 text-semantic-error">*</span>}
        </legend>
        <div className="flex flex-wrap gap-2">
          {options.map((option) => {
            const on = chosen.includes(option);
            return (
              <button
                key={option}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? chosen.filter((v) => v !== option) : [...chosen, option])}
                className={cn(
                  "min-h-11 max-w-full break-words rounded-full border px-3.5 text-sm transition-colors",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                  on ? "border-brand-500 bg-brand-500/10 font-medium text-text-primary" : "border-border-strong bg-surface-raised text-text-secondary",
                )}
              >
                {option}
              </button>
            );
          })}
        </div>
        {error && <p role="alert" className="mt-1.5 text-[13px] text-semantic-error">{error}</p>}
      </fieldset>
    );
  }
  if (def.type === "boolean" || def.type === "select") {
    const choices = def.type === "boolean" ? [{ value: "sim", label: t`Sim` }, { value: "nao", label: t`Não` }] : options.map((option) => ({ value: option, label: option }));
    return (
      <Select label={label} required={required} error={error} value={text} onValueChange={onChange} options={[{ value: "", label: t`Não informado` }, ...choices]} />
    );
  }
  return (
    <FormField label={label} required={required} error={error}>
      {(control) => (
        <Input
          {...control}
          type={def.type === "date" ? "date" : "text"}
          inputMode={def.type === "number" ? "decimal" : undefined}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          className="min-h-11"
        />
      )}
    </FormField>
  );
}
