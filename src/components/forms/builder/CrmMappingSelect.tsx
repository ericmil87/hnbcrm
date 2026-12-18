import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

interface CrmMappingValue {
  entity: "lead" | "contact";
  field: string;
}

interface CrmMappingSelectProps {
  value?: CrmMappingValue;
  onChange: (mapping?: CrmMappingValue) => void;
  organizationId: string;
}

const CONTACT_FIELDS: { field: string; label: string }[] = defineCopy(() => [
  { field: "firstName", label: t`Nome` },
  { field: "lastName", label: t`Sobrenome` },
  { field: "email", label: t`E-mail` },
  { field: "phone", label: t`Telefone` },
  { field: "company", label: t`Empresa` },
  { field: "title", label: t`Cargo` },
  { field: "whatsappNumber", label: t`WhatsApp` },
  { field: "city", label: t`Cidade` },
  { field: "state", label: t`Estado` },
  { field: "country", label: t`País` },
]);

const LEAD_FIELDS: { field: string; label: string }[] = defineCopy(() => [
  { field: "title", label: t`Título` },
  { field: "value", label: t`Valor` },
]);

function encodeMapping(mapping: CrmMappingValue): string {
  return `${mapping.entity}:${mapping.field}`;
}

function decodeMapping(val: string): CrmMappingValue | undefined {
  if (!val || val === "none") return undefined;
  const colonIdx = val.indexOf(":");
  if (colonIdx === -1) return undefined;
  const entity = val.slice(0, colonIdx) as "lead" | "contact";
  const field = val.slice(colonIdx + 1);
  return { entity, field };
}

export function CrmMappingSelect({ value, onChange, organizationId }: CrmMappingSelectProps) {
  const customFields = useQuery(
    api.fieldDefinitions.getFieldDefinitions,
    organizationId
      ? { organizationId: organizationId as Id<"organizations"> }
      : "skip"
  );

  const currentValue = value ? encodeMapping(value) : "none";

  const entidade = value?.entity === "contact" ? t`Contato` : t`Lead`;

  function handleChange(e: React.ChangeEvent<HTMLSelectElement>) {
    onChange(decodeMapping(e.target.value));
  }

  const contactCustomFields = customFields?.filter((f: any) => f.entityType === "contact") ?? [];
  const leadCustomFields = customFields?.filter((f: any) => f.entityType === "lead") ?? [];

  return (
    <div className="w-full">
      <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
        <Trans>Mapeamento CRM</Trans>
      </label>
      <select
        value={currentValue}
        onChange={handleChange}
        aria-label={t`Mapeamento CRM`}
        className={cn(
          "w-full bg-surface-raised border border-border-strong rounded-field",
          "px-3.5 py-2.5 text-base md:text-sm text-text-primary",
          "transition-colors duration-150",
          "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
          "appearance-none"
        )}
      >
        <option value="none"><Trans>Sem mapeamento</Trans></option>

        <optgroup label={t`Contato`}>
          {CONTACT_FIELDS.map(({ field, label }) => (
            <option key={`contact:${field}`} value={`contact:${field}`}>
              {label}
            </option>
          ))}
          {contactCustomFields.map((f: any) => {
            const nome = f.name;
            return (
              <option key={`contact:custom_${f.key}`} value={`contact:custom_${f.key}`}>
                <Trans>{nome} (personalizado)</Trans>
              </option>
            );
          })}
        </optgroup>

        <optgroup label={t`Lead`}>
          {LEAD_FIELDS.map(({ field, label }) => (
            <option key={`lead:${field}`} value={`lead:${field}`}>
              {label}
            </option>
          ))}
          {leadCustomFields.map((f: any) => {
            const nome = f.name;
            return (
              <option key={`lead:custom_${f.key}`} value={`lead:custom_${f.key}`}>
                <Trans>{nome} (personalizado)</Trans>
              </option>
            );
          })}
        </optgroup>
      </select>
      {value && (
        <p className="mt-1 text-[12px] text-text-muted">
          <Trans>Mapeado para</Trans>{" "}
          <span className="text-brand-500 font-medium">
            {entidade} &rarr; {value.field}
          </span>
        </p>
      )}
    </div>
  );
}
