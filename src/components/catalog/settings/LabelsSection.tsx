import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState, type FormEvent } from "react";
import { Tag } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { SectionCard } from "@/components/ui/SectionCard";
import { labelsChanged, labelsError, type LabelsForm } from "@/lib/catalogSettingsForm";
import { CATALOG_TEXT_LIMITS } from "../../../../convex/lib/catalogTypes";

interface LabelsSectionProps {
  /** Both empty = the organization uses the default. */
  stored: LabelsForm;
  canEdit: boolean;
  onSave: (form: LabelsForm) => Promise<void>;
}

/** Remount (`key`) when the stored names change, so the form follows the server. */
export function LabelsSection({ stored, canEdit, onSave }: LabelsSectionProps) {
  const [form, setForm] = useState<LabelsForm>(stored);
  const [busy, setBusy] = useState(false);
  const error = labelsError(form);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (error) return;
    setBusy(true);
    try {
      await onSave(form);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      title={t`Nome do item`}
      description={t`Como você chama o que cadastra, por exemplo Imóvel e Imóveis. Em branco, vale o padrão: Item e Itens.`}
      icon={<Tag size={20} aria-hidden="true" />}
    >
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            id="catalog-label-singular"
            label={t`Singular`}
            placeholder={t`Item`}
            maxLength={CATALOG_TEXT_LIMITS.itemLabel}
            value={form.singular}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, singular: e.target.value })}
          />
          <Input
            id="catalog-label-plural"
            label={t`Plural`}
            placeholder={t`Itens`}
            maxLength={CATALOG_TEXT_LIMITS.itemLabel}
            value={form.plural}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, plural: e.target.value })}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-semantic-error">
            {error}
          </p>
        )}
        {canEdit && (
          <Button type="submit" loading={busy} disabled={!!error || !labelsChanged(form, stored)} className="min-h-11 w-full sm:w-auto">
            <Trans>Salvar nome</Trans>
          </Button>
        )}
      </form>
    </SectionCard>
  );
}
