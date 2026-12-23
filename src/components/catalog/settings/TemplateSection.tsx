import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { LayoutTemplate } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SectionCard } from "@/components/ui/SectionCard";
import { Select } from "@/components/ui/Select";
import { tServer } from "@/i18n/serverText";
import { templatePreview, type FieldDefLike, type TemplateLike } from "@/lib/catalogSettingsForm";
import type { CatalogTemplate } from "../../../../convex/lib/catalogTypes";

export type TemplateOption = TemplateLike & { name: string };

interface TemplateSectionProps {
  templates: TemplateOption[];
  defs: FieldDefLike[];
  applied: CatalogTemplate | null;
  customLabels: boolean;
  shop: boolean;
  onApply: (template: CatalogTemplate) => Promise<void>;
}

export function TemplateSection({ templates, defs, applied, customLabels, shop, onApply }: TemplateSectionProps) {
  const [selected, setSelected] = useState<CatalogTemplate | "">(applied ?? "");
  const [busy, setBusy] = useState(false);
  const model = templates.find((m) => m.template === selected);
  const preview = model ? templatePreview(model, defs, { customLabels, shop }) : null;
  const appliedModel = templates.find((m) => m.template === applied);
  const appliedName = appliedModel ? tServer(appliedModel.name) : "";

  const apply = async () => {
    if (!model) return;
    setBusy(true);
    try {
      await onApply(model.template);
    } finally {
      setBusy(false);
    }
  };

  const list = (labels: string[]) => labels.map((label) => tServer(label)).join(", ");
  const toCreate = preview ? list(preview.toCreate) : "";
  const kept = preview ? list(preview.kept) : "";
  const conflicts = preview ? list(preview.conflicts) : "";
  const singular = preview?.labels ? tServer(preview.labels.singular) : "";
  const plural = preview?.labels ? tServer(preview.labels.plural) : "";

  return (
    <SectionCard
      title={t`Modelo do ramo`}
      description={t`Um ponto de partida para o seu negócio. Aplicar só acrescenta os campos que faltam: nenhum campo é apagado nem alterado, e o que já está cadastrado continua igual.`}
      icon={<LayoutTemplate size={20} aria-hidden="true" />}
    >
      <div className="space-y-3">
        {appliedName && (
          <p className="text-sm text-text-secondary">
            <Trans>Último modelo aplicado: {appliedName}</Trans>
          </p>
        )}
        <Select
          label={t`Ramo`}
          placeholder={t`Escolha um modelo`}
          value={selected}
          onValueChange={(v) => setSelected(v as CatalogTemplate)}
          options={templates.map((m) => ({ value: m.template, label: tServer(m.name) }))}
        />
        {preview && (
          <ul className="space-y-1 rounded-field border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
            <li>
              {preview.toCreate.length > 0 ? <Trans>Campos que serão criados: {toCreate}</Trans> : <Trans>Nenhum campo novo será criado.</Trans>}
            </li>
            {kept && (
              <li>
                <Trans>Já existem e ficam como estão: {kept}</Trans>
              </li>
            )}
            {conflicts && (
              <li>
                <Trans>Não serão criados porque já há um campo parecido, com outro tipo ou o mesmo nome: {conflicts}</Trans>
              </li>
            )}
            {preview.labels && (
              <li>
                <Trans>Nome usado no catálogo: {singular} ({plural}).</Trans>
              </li>
            )}
            {preview.turnsShopOn && (
              <li>
                <Trans>A extensão Loja será ligada.</Trans>
              </li>
            )}
          </ul>
        )}
        {preview?.overLimit && (
          <p role="alert" className="text-sm text-semantic-error">
            <Trans>Este modelo passa do limite de campos. Os arquivados também contam.</Trans>
          </p>
        )}
        <Button onClick={() => void apply()} loading={busy} disabled={!model || preview?.overLimit} className="min-h-11 w-full sm:w-auto">
          <Trans>Aplicar modelo</Trans>
        </Button>
      </div>
    </SectionCard>
  );
}
