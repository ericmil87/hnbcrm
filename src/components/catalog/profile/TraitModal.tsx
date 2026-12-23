import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { mutationErrorMessage } from "@/lib/errors";
import { traitValuesFromText, traitValuesToText } from "@/lib/catalogProfileForm";

export interface TraitDraft {
  traitId?: Id<"catalogProfileTraits">;
  name: string;
  values: { value: string; synonyms: string[] }[];
  multi: boolean;
}

interface TraitModalProps {
  organizationId: Id<"organizations">;
  initial: TraitDraft;
  onClose: () => void;
}

/** Criar ou editar uma característica do perfil. */
export function TraitModal({ organizationId, initial, onClose }: TraitModalProps) {
  const save = useMutation(api.catalogProfile.saveTrait);
  const [name, setName] = useState(initial.name);
  const [values, setValues] = useState(() => traitValuesToText(initial.values));
  const [multi, setMulti] = useState(initial.multi);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await save({
        organizationId,
        ...(initial.traitId ? { traitId: initial.traitId } : {}),
        name,
        values: traitValuesFromText(values),
        multi,
      });
      toast.success(initial.traitId ? t`Característica salva` : t`Característica criada`);
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar a característica.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={initial.traitId ? t`Editar característica` : t`Nova característica`}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <Input label={t`Nome`} placeholder={t`Ex.: Ocasião, Tipo de pele, Porte`} value={name} onChange={(e) => setName(e.target.value)} />
        <Textarea
          label={t`Valores`}
          hint={t`Um por linha. Sinônimos depois de dois-pontos, separados por vírgula: "noite: balada, noturno"`}
          rows={7}
          value={values}
          onChange={(e) => setValues(e.target.value)}
        />
        <Switch
          label={t`Aceita mais de um valor`}
          description={t`Desligado, vale um valor só por cadastro (ex.: Intensidade).`}
          checked={multi}
          onCheckedChange={setMulti}
        />
        <div className="flex gap-2 pt-2">
          <Button type="button" variant="secondary" className="flex-1" onClick={onClose} disabled={busy}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button type="submit" className="flex-1" loading={busy}>
            <Trans>Salvar</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
