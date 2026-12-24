import { formatCount } from "@/lib/format";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { Trait } from "../../../../convex/lib/catalogProfile";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { batches } from "@/lib/catalogImportRun";
import { mutationErrorMessage } from "@/lib/errors";
import { ProfileChips } from "./ProfileChips";
import { useCatalogVocab } from "@/components/catalog/useCatalogVocab";

interface SetTraitModalProps {
  organizationId: Id<"organizations">;
  traits: Trait[];
  productIds: Id<"catalogItems">[];
  onDone: () => void;
  onClose: () => void;
}

/** Marca a mesma característica em vários produtos (somando ou trocando). */
export function SetTraitModal({ organizationId, traits, productIds, onDone, onClose }: SetTraitModalProps) {
  const apply = useMutation(api.catalog.applyProfiles);
  const vocab = useCatalogVocab(organizationId);
  const { one, many } = vocab;
  const [key, setKey] = useState(traits[0]?.key ?? "");
  const [values, setValues] = useState<string[]>([]);
  const [mode, setMode] = useState<"add" | "replace">("add");
  const [busy, setBusy] = useState(false);
  const trait = traits.find((t) => t.key === key);

  const run = async () => {
    if (!trait) return;
    setBusy(true);
    try {
      let updated = 0;
      for (const chunk of batches(productIds, 100)) {
        const result = await apply({
          organizationId,
          mode,
          items: chunk.map((productId) => ({ productId, profile: [{ key, values }] })),
        });
        updated += result.updated;
      }
      const changed = formatCount(updated);
      toast.success(updated === 1 ? t`Atualização concluída: 1 ${one}` : t`Atualização concluída: ${changed} ${many}`);
      onDone();
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível gravar o perfil.`));
    } finally {
      setBusy(false);
    }
  };

  const selected = formatCount(productIds.length);
  const label = vocab.of(productIds.length);
  return (
    <Modal open onClose={onClose} title={t`Definir característica`}>
      <div className="space-y-3">
        <p className="text-sm text-text-secondary"><Trans>Vale para a seleção: {selected} {label}.</Trans></p>
        <Select
          label={t`Característica`}
          value={key}
          onValueChange={(next) => {
            setKey(next);
            setValues([]);
          }}
          options={traits.map((t) => ({ value: t.key, label: t.name }))}
        />
        {trait && <ProfileChips traits={[trait]} value={{ [key]: values }} onChange={(_k, next) => setValues(next)} />}
        <SegmentedControl
          ariaLabel={t`Como gravar`}
          value={mode}
          onValueChange={(next) => setMode(next as "add" | "replace")}
          options={[
            { value: "add", label: t`Somar ao que já tem` },
            { value: "replace", label: t`Trocar pelo escolhido` },
          ]}
        />
        {mode === "replace" && values.length === 0 && (
          <p className="text-caption text-text-muted"><Trans>Sem valor escolhido, a característica é apagada da seleção.</Trans></p>
        )}
        <div className="flex gap-2 pt-2">
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={busy}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button className="flex-1" loading={busy} disabled={!trait || (mode === "add" && values.length === 0)} onClick={() => void run()}>
            <Trans>Aplicar</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
