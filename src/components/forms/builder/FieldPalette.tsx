import { cn } from "@/lib/utils";
import {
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
  Star,
  Heading,
  Minus,
} from "lucide-react";
import type { FormField } from "./types";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

interface FieldPaletteProps {
  onAddField: (type: FormField["type"]) => void;
}

interface FieldTypeEntry {
  type: FormField["type"];
  label: string;
  icon: React.ElementType;
}

const INPUT_FIELD_TYPES: FieldTypeEntry[] = defineCopy(() => [
  { type: "text", label: t`Texto`, icon: Type },
  { type: "email", label: t`E-mail`, icon: Mail },
  { type: "phone", label: t`Telefone`, icon: Phone },
  { type: "number", label: t`Número`, icon: Hash },
  { type: "select", label: t`Seleção`, icon: ChevronDown },
  { type: "textarea", label: t`Área de Texto`, icon: AlignLeft },
  { type: "checkbox", label: t`Checkbox`, icon: CheckSquare },
  { type: "date", label: t`Data`, icon: Calendar },
  { type: "radio", label: t`Radio`, icon: CircleDot },
  { type: "url", label: t`URL`, icon: Link },
  { type: "hidden", label: t`Oculto`, icon: EyeOff },
  { type: "rating", label: t`Avaliação`, icon: Star },
]);

const LAYOUT_FIELD_TYPES: FieldTypeEntry[] = defineCopy(() => [
  { type: "heading", label: t`Título`, icon: Heading },
  { type: "divider", label: t`Divisor`, icon: Minus },
]);

function FieldTypeButton({
  type,
  label,
  icon: Icon,
  onAddField,
}: FieldTypeEntry & { onAddField: (type: FormField["type"]) => void }) {
  return (
    <button
      key={type}
      onClick={() => onAddField(type)}
      aria-label={t`Adicionar campo ${label}`}
      className={cn(
        "flex flex-col items-center justify-center gap-1.5",
        "min-h-[56px] px-2 py-3 rounded-lg",
        "border border-border-strong bg-surface-raised",
        "text-text-secondary text-[13px] font-medium",
        "hover:border-brand-500 hover:text-brand-500 hover:bg-brand-500/5",
        "active:bg-brand-500/10",
        "transition-all duration-150",
        "focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-base"
      )}
    >
      <Icon size={18} aria-hidden="true" />
      <span className="leading-tight text-center">{label}</span>
    </button>
  );
}

export function FieldPalette({ onAddField }: FieldPaletteProps) {
  return (
    <div className="space-y-4">
      {/* Campos de Entrada */}
      <div>
        <p className="text-caption font-semibold text-text-muted uppercase tracking-wide mb-2">
          <Trans>Campos de Entrada</Trans>
        </p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {INPUT_FIELD_TYPES.map((entry) => (
            <FieldTypeButton key={entry.type} {...entry} onAddField={onAddField} />
          ))}
        </div>
      </div>

      {/* Layout */}
      <div>
        <p className="text-caption font-semibold text-text-muted uppercase tracking-wide mb-2">
          <Trans>Layout</Trans>
        </p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {LAYOUT_FIELD_TYPES.map((entry) => (
            <FieldTypeButton key={entry.type} {...entry} onAddField={onAddField} />
          ))}
        </div>
      </div>
    </div>
  );
}
