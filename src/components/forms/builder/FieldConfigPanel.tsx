import { useState } from "react";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/Switch";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import {
  Plus,
  Trash2,
  Type,
  Mail,
  Phone,
  Hash,
  ChevronDown,
  AlignLeft,
  CheckSquare,
  Calendar,
  CircleDot,
  Link,
  EyeOff,
  Heading,
  Minus,
  Star,
} from "lucide-react";
import { CrmMappingSelect } from "./CrmMappingSelect";
import { ConditionalLogicEditor } from "./ConditionalLogicEditor";
import type { FormField } from "./types";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

interface FieldConfigPanelProps {
  field: FormField;
  onChange: (updated: FormField) => void;
  organizationId: string;
  allFields?: FormField[];
}

const FIELD_ICONS: Record<FormField["type"], React.ElementType> = {
  text: Type,
  email: Mail,
  phone: Phone,
  number: Hash,
  select: ChevronDown,
  textarea: AlignLeft,
  checkbox: CheckSquare,
  date: Calendar,
  radio: CircleDot,
  url: Link,
  hidden: EyeOff,
  heading: Heading,
  divider: Minus,
  rating: Star,
};

const FIELD_LABELS: Record<FormField["type"], string> = defineCopy(() => ({
  text: t`Texto`,
  email: t`E-mail`,
  phone: t`Telefone`,
  number: t`Número`,
  select: t`Seleção`,
  textarea: t`Área de Texto`,
  checkbox: t`Caixa de Seleção`,
  date: t`Data`,
  radio: t`Radio`,
  url: t`URL`,
  hidden: t`Oculto`,
  heading: t`Título`,
  divider: t`Divisor`,
  rating: t`Avaliação`,
}));

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-caption font-semibold text-text-muted uppercase tracking-wide mb-3 pb-2 border-b border-border-subtle">
      {children}
    </h3>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onToggle,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-text-primary">{label}</p>
        {description && (
          <p className="text-[12px] text-text-muted mt-0.5">{description}</p>
        )}
      </div>
      <Switch hideLabel className="focus-visible:ring-offset-surface-overlay" checked={checked} onCheckedChange={() => onToggle()} label={label} />
    </div>
  );
}

export function FieldConfigPanel({
  field,
  onChange,
  organizationId,
  allFields,
}: FieldConfigPanelProps) {
  const [newOption, setNewOption] = useState("");

  const Icon = FIELD_ICONS[field.type];

  function update(patch: Partial<FormField>) {
    onChange({ ...field, ...patch });
  }

  function updateValidation(
    patch: Partial<NonNullable<FormField["validation"]>>
  ) {
    onChange({ ...field, validation: { ...field.validation, ...patch } });
  }

  function addOption() {
    const trimmed = newOption.trim();
    if (!trimmed) return;
    update({ options: [...(field.options ?? []), trimmed] });
    setNewOption("");
  }

  function removeOption(index: number) {
    const opts = [...(field.options ?? [])];
    opts.splice(index, 1);
    update({ options: opts });
  }

  const showTextValidation =
    field.type === "text" ||
    field.type === "textarea" ||
    field.type === "email" ||
    field.type === "phone" ||
    field.type === "url";
  const showNumberValidation = field.type === "number";
  const showPatternInput =
    field.type === "text" ||
    field.type === "textarea" ||
    field.type === "url";
  const showSelectOptions =
    field.type === "select" || field.type === "radio";
  const hasValidationSection =
    showTextValidation || showNumberValidation || showPatternInput;

  // Visibility flags per field type
  const isHidden = field.type === "hidden";
  const isHeading = field.type === "heading";
  const isDivider = field.type === "divider";
  const isLayoutOnly = isHeading || isDivider;
  const isRating = field.type === "rating";

  // heading/divider/hidden suppress most controls
  const showRequired = !isLayoutOnly && !isHidden;
  const showWidth = !isLayoutOnly && !isHidden;
  const showCrmMapping = !isLayoutOnly && !isHidden;
  // hidden only shows defaultValue; heading only shows label
  const showPlaceholder =
    !isLayoutOnly && !isHidden && field.type !== "checkbox" && !isRating;
  const showHelpText = !isLayoutOnly && !isHidden;
  const showDefaultValue = !isLayoutOnly && !isRating;
  const showValidation = hasValidationSection && !isHidden && !isLayoutOnly && !isRating;

  const currentWidth = field.width ?? "full";

  return (
    <div className="flex flex-col h-full">
      {/* Panel header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border flex-shrink-0">
        <div className="w-8 h-8 rounded-lg bg-brand-500/10 flex items-center justify-center flex-shrink-0">
          <Icon size={16} className="text-brand-500" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-text-primary">
            <Trans>Configurar Campo</Trans>
          </p>
          <p className="text-[12px] text-text-muted">
            {FIELD_LABELS[field.type]}
          </p>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-6">

        {/* ── Divisor: visual-only message ──────────────────────── */}
        {isDivider && (
          <p className="text-sm text-text-muted text-center py-4">
            <Trans>Este campo é apenas visual, sem configuração adicional.</Trans>
          </p>
        )}

        {/* ── Propriedades ──────────────────────────────────────── */}
        {!isDivider && (
          <section aria-label={t`Propriedades`}>
            <SectionHeader><Trans>Propriedades</Trans></SectionHeader>
            <div className="space-y-3">

              {/* Label — always shown; heading uses special label text */}
              <Input
                label={isHeading ? t`Texto do título *` : t`Rótulo *`}
                value={field.label}
                onChange={(e) => update({ label: e.target.value })}
                placeholder={isHeading ? t`Ex: Dados pessoais` : t`Ex: Nome completo`}
              />

              {/* Hidden: show defaultValue prominently as "Valor fixo" */}
              {isHidden && (
                <Input
                  label={t`Valor fixo`}
                  value={field.defaultValue ?? ""}
                  onChange={(e) =>
                    update({ defaultValue: e.target.value || undefined })
                  }
                  placeholder={t`Valor enviado de forma oculta`}
                />
              )}

              {/* Placeholder — suppressed for checkbox, heading, hidden, rating */}
              {showPlaceholder && (
                <Input
                  label={t`Placeholder`}
                  value={field.placeholder ?? ""}
                  onChange={(e) =>
                    update({ placeholder: e.target.value || undefined })
                  }
                  placeholder={t`Ex: Digite seu nome`}
                />
              )}

              {/* Help text — suppressed for heading and hidden */}
              {showHelpText && (
                <div>
                  <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                    <Trans>Texto de ajuda</Trans>
                  </label>
                  <input
                    type="text"
                    value={field.helpText ?? ""}
                    onChange={(e) =>
                      update({ helpText: e.target.value || undefined })
                    }
                    placeholder={t`Instruções adicionais para o usuário`}
                    className={cn(
                      "w-full bg-surface-raised border border-border-strong rounded-field",
                      "px-3.5 py-2.5 text-base md:text-sm text-text-primary placeholder:text-text-muted",
                      "transition-colors duration-150",
                      "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                    )}
                  />
                </div>
              )}

              {/* Required toggle — suppressed for heading, divider, hidden */}
              {showRequired && (
                <ToggleRow
                  label={t`Obrigatório`}
                  description={t`O usuário deve preencher este campo`}
                  checked={field.isRequired}
                  onToggle={() => update({ isRequired: !field.isRequired })}
                />
              )}

              {/* Width selector — suppressed for heading, divider, hidden */}
              {showWidth && (
                <div>
                  <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                    <Trans>Largura</Trans>
                  </label>
                  <div className="flex gap-2">
                    {(["full", "half"] as const).map((w) => (
                      <button
                        key={w}
                        onClick={() => update({ width: w })}
                        className={cn(
                          "flex-1 py-2 text-sm rounded-lg border transition-all duration-150",
                          "focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-overlay",
                          currentWidth === w
                            ? "border-brand-500 bg-brand-500/10 text-brand-500 font-medium"
                            : "border-border-strong bg-surface-raised text-text-secondary hover:border-border"
                        )}
                        aria-pressed={currentWidth === w}
                      >
                        {w === "full" ? t`Largura total` : t`Meia largura`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Default value — suppressed for heading, divider, rating, and hidden (shown above) */}
              {showDefaultValue && !isHidden && (
                <Input
                  label={t`Valor padrão`}
                  value={field.defaultValue ?? ""}
                  onChange={(e) =>
                    update({ defaultValue: e.target.value || undefined })
                  }
                  placeholder={t`Valor pré-preenchido`}
                />
              )}

              {/* Options editor — select and radio */}
              {showSelectOptions && (
                <div>
                  <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                    <Trans>Opções de seleção</Trans>
                  </label>
                  <div className="space-y-2">
                    {(field.options ?? []).map((opt, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <span className="flex-1 px-3 py-2 text-sm bg-surface-sunken border border-border rounded-lg text-text-primary truncate">
                          {opt}
                        </span>
                        <button
                          aria-label={t`Remover opção ${opt}`}
                          onClick={() => removeOption(index)}
                          className={cn(
                            "p-2 rounded-lg text-text-muted",
                            "hover:text-semantic-error hover:bg-semantic-error/10",
                            "transition-colors",
                            "focus:outline-none focus:ring-2 focus:ring-semantic-error"
                          )}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    ))}

                    <div className="flex gap-2 mt-2">
                      <input
                        type="text"
                        value={newOption}
                        onChange={(e) => setNewOption(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addOption();
                          }
                        }}
                        placeholder={t`Nova opção...`}
                        className={cn(
                          "flex-1 bg-surface-raised border border-border-strong rounded-field",
                          "px-3.5 py-2.5 text-base md:text-sm text-text-primary placeholder:text-text-muted",
                          "transition-colors duration-150",
                          "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                        )}
                      />
                      <Button
                        variant="secondary"
                        size="md"
                        onClick={addOption}
                        aria-label={t`Adicionar opção`}
                      >
                        <Plus size={16} aria-hidden="true" />
                        <span className="hidden sm:inline"><Trans>Adicionar</Trans></span>
                      </Button>
                    </div>

                    {(!field.options || field.options.length === 0) && (
                      <p className="text-[12px] text-text-muted text-center py-1">
                        <Trans>Nenhuma opção adicionada ainda</Trans>
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* ── Validacao ─────────────────────────────────────────── */}
        {showValidation && (
          <section aria-label={t`Validação`}>
            <SectionHeader><Trans>Validação</Trans></SectionHeader>
            <div className="space-y-3">
              {showTextValidation && (
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label={t`Min. caracteres`}
                    type="number"
                    min={0}
                    value={field.validation?.minLength ?? ""}
                    onChange={(e) =>
                      updateValidation({
                        minLength: e.target.value
                          ? Number(e.target.value)
                          : undefined,
                      })
                    }
                    placeholder="0"
                  />
                  <Input
                    label={t`Max. caracteres`}
                    type="number"
                    min={0}
                    value={field.validation?.maxLength ?? ""}
                    onChange={(e) =>
                      updateValidation({
                        maxLength: e.target.value
                          ? Number(e.target.value)
                          : undefined,
                      })
                    }
                    placeholder="255"
                  />
                </div>
              )}

              {showNumberValidation && (
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label={t`Mínimo`}
                    type="number"
                    value={field.validation?.min ?? ""}
                    onChange={(e) =>
                      updateValidation({
                        min: e.target.value
                          ? Number(e.target.value)
                          : undefined,
                      })
                    }
                    placeholder="0"
                  />
                  <Input
                    label={t`Máximo`}
                    type="number"
                    value={field.validation?.max ?? ""}
                    onChange={(e) =>
                      updateValidation({
                        max: e.target.value
                          ? Number(e.target.value)
                          : undefined,
                      })
                    }
                    placeholder="9999"
                  />
                </div>
              )}

              {showPatternInput && (
                <Input
                  label={t`Padrão (Regex)`}
                  value={field.validation?.pattern ?? ""}
                  onChange={(e) =>
                    updateValidation({
                      pattern: e.target.value || undefined,
                    })
                  }
                  placeholder={t`Ex: ^[A-Z].*`}
                />
              )}
            </div>
          </section>
        )}

        {/* ── Mapeamento CRM ────────────────────────────────────── */}
        {showCrmMapping && (
          <section aria-label={t`Mapeamento CRM`}>
            <SectionHeader><Trans>Mapeamento CRM</Trans></SectionHeader>
            <CrmMappingSelect
              value={field.crmMapping}
              onChange={(mapping) => update({ crmMapping: mapping })}
              organizationId={organizationId}
            />
          </section>
        )}

        {/* ── Logica condicional ─────────────────────────────────── */}
        {!isLayoutOnly && allFields && allFields.length > 1 && (
          <section aria-label={t`Lógica condicional`}>
            <SectionHeader><Trans>Lógica condicional</Trans></SectionHeader>
            <ConditionalLogicEditor
              logic={field.conditionalLogic}
              onChange={(logic) => update({ conditionalLogic: logic })}
              fields={allFields}
              currentFieldId={field.id}
            />
          </section>
        )}
      </div>
    </div>
  );
}
