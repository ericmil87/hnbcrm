import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { fieldFormOf, hasOptions, validateFieldForm, type FieldDefLike, type FieldForm } from "@/lib/catalogSettingsForm";
import { fieldTypeLabels } from "./fieldTypeLabels";
import { CATALOG_TEXT_LIMITS, type CatalogFieldType } from "../../../../convex/lib/catalogTypes";

interface FieldDefModalProps {
  /** `undefined` = new field. */
  def?: FieldDefLike;
  defs: FieldDefLike[];
  onClose: () => void;
  /** Returns the server message when it refused, so it stays on screen next to the form. */
  onSave: (form: FieldForm) => Promise<string | null>;
}

export function FieldDefModal({ def, defs, onClose, onSave }: FieldDefModalProps) {
  const [form, setForm] = useState<FieldForm>(() => fieldFormOf(def));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = submitted ? validateFieldForm(form, defs, def?._id) : {};
  const types = fieldTypeLabels();
  const set = (change: Partial<FieldForm>) => {
    setServerError(null);
    setForm((current) => ({ ...current, ...change }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(validateFieldForm(form, defs, def?._id)).length > 0) return;
    setBusy(true);
    const refused = await onSave(form);
    setBusy(false);
    if (refused) setServerError(refused);
    else onClose();
  };

  return (
    <Modal open onClose={onClose} title={def ? t`Editar campo` : t`Novo campo`}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        <Input
          id="catalog-field-label"
          label={t`Nome do campo`}
          value={form.label}
          maxLength={CATALOG_TEXT_LIMITS.fieldLabel}
          error={errors.label}
          onChange={(e) => set({ label: e.target.value })}
        />
        <Select
          label={t`Tipo`}
          value={form.type}
          disabled={!!def}
          hint={def ? t`O tipo não muda depois de criado.` : undefined}
          onValueChange={(v) => set({ type: v as CatalogFieldType })}
          options={(Object.keys(types) as CatalogFieldType[]).map((value) => ({ value, label: types[value] }))}
        />
        {hasOptions(form.type) && (
          <Textarea
            label={t`Opções`}
            hint={def ? t`Uma por linha. Tirar uma opção não apaga o que já foi preenchido.` : t`Uma por linha.`}
            rows={5}
            value={form.optionsText}
            error={errors.options}
            onChange={(e) => set({ optionsText: e.target.value })}
          />
        )}
        {form.type === "number" && (
          <Input
            id="catalog-field-unit"
            label={t`Unidade (opcional)`}
            placeholder={t`m², min, pessoas`}
            value={form.unit}
            maxLength={CATALOG_TEXT_LIMITS.fieldUnit}
            error={errors.unit}
            onChange={(e) => set({ unit: e.target.value })}
          />
        )}
        <div className="space-y-4">
          <Switch
            label={t`Obrigatório`}
            description={t`Pedido no cadastro pela tela. A importação por planilha não exige.`}
            checked={form.required}
            onCheckedChange={(required) => set({ required })}
          />
          <Switch
            label={t`A IA pode usar e mostrar`}
            description={t`Desligue para informações internas, que o cliente não deve receber.`}
            checked={form.aiVisible}
            onCheckedChange={(aiVisible) => set({ aiVisible })}
          />
          <Switch
            label={t`Usar como filtro`}
            description={t`Permite procurar por este campo.`}
            checked={form.filterable}
            onCheckedChange={(filterable) => set({ filterable })}
          />
        </div>
        {serverError && (
          <p role="alert" className="text-sm text-semantic-error">
            {serverError}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={onClose} className="min-h-11 flex-1">
            <Trans>Cancelar</Trans>
          </Button>
          <Button type="submit" loading={busy} className="min-h-11 flex-1">
            <Trans>Salvar campo</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
