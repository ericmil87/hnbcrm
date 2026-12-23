import { formatCount } from "@/lib/format";
import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { BulkTotals } from "@/lib/catalogBulk";
import { renameCount, similarSpellings, type CatalogGroup, type GroupField } from "@/lib/catalogFilters";
import { itemLabel, type ItemLabels } from "@/lib/catalogItemLabel";
import { mutationErrorMessage } from "@/lib/errors";

/** Categorias e marcas em uso: renomear uma ou juntar várias grafias numa só. */
export function CatalogGroupsModal({
  groups: allGroups,
  rename,
  labels,
  onClose,
}: {
  labels?: ItemLabels;
  /** Values in use, with the count (from the server's filter options). */
  groups: Record<GroupField, CatalogGroup[]>;
  /** Finds the items that have one of the names and gives them the new one. */
  rename: (field: GroupField, from: string[], to: string) => Promise<BulkTotals>;
  onClose: () => void;
}) {
  const [field, setField] = useState<GroupField>("category");
  const [chosen, setChosen] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const groups = allGroups[field];
  const similar = similarSpellings(groups);
  const affected = renameCount(groups, chosen, name);
  const isCategory = field === "category";
  const names = chosen.join(", ");
  const changing = formatCount(affected);
  const items = itemLabel(affected, labels);

  const reset = () => {
    setChosen([]);
    setName("");
  };

  const save = async () => {
    setBusy(true);
    try {
      const result = await rename(field, chosen, name.trim());
      const updated = formatCount(result.updated);
      const changed = itemLabel(result.updated, labels);
      toast.success(t`Nome novo em ${updated} ${changed}`);
      if (result.errors.length > 0) {
        const failed = formatCount(result.errors.length);
        const first = result.errors[0].name;
        const reason = tServer(result.errors[0].message);
        const what = itemLabel(result.errors.length, labels);
        toast.error(t`Falha na alteração de ${failed} ${what}. ${first}: ${reason}`);
      }
      reset();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível terminar. Parte da lista pode ter sido alterada.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={busy ? () => undefined : onClose} title={t`Categorias e marcas`} className="sm:max-w-2xl">
      <div className="space-y-4">
        <SegmentedControl
          ariaLabel={t`O que organizar`}
          value={field}
          onValueChange={(v) => {
            setField(v as GroupField);
            reset();
          }}
          options={[
            { value: "category", label: t`Categorias` },
            { value: "brand", label: t`Marcas` },
          ]}
        />

        {similar.length > 0 && (
          <div className="space-y-2 rounded-card border border-semantic-warning/30 bg-semantic-warning/5 p-3">
            <p className="text-sm font-medium text-text-primary">{isCategory ? <Trans>Parecem a mesma categoria</Trans> : <Trans>Parecem a mesma marca</Trans>}</p>
            {similar.map((list) => (
              <div key={list[0].value} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-text-secondary">{list.map((g) => `${g.value} (${g.count})`).join(" · ")}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setChosen(list.map((g) => g.value));
                    setName(list[0].value);
                  }}
                >
                  <Trans>Juntar</Trans>
                </Button>
              </div>
            ))}
          </div>
        )}

        {chosen.length > 0 && (
          <div className="space-y-2 rounded-card border border-brand-500 p-3">
            <Input label={t`Novo nome para ${names}`} value={name} onChange={(e) => setName(e.target.value)} />
            <p className="text-xs text-text-muted tabular-nums">
              <Trans>A troca alcança {changing} {items}. Importar a planilha de novo volta aos nomes que estiverem nela.</Trans>
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={reset} disabled={busy}>
                <Trans>Cancelar</Trans>
              </Button>
              <Button loading={busy} disabled={!name.trim() || affected === 0} onClick={() => void save()}>
                {chosen.length > 1 ? t`Juntar` : t`Renomear`}
              </Button>
            </div>
          </div>
        )}

        {groups.length === 0 ? (
          <p className="text-sm text-text-muted">{isCategory ? <Trans>Nenhuma categoria em uso ainda.</Trans> : <Trans>Nenhuma marca em uso ainda.</Trans>}</p>
        ) : (
          <ul className="divide-y divide-border-subtle rounded-card border border-border">
            {groups.map((group) => (
              <li key={group.value} className="px-3 py-1">
                <Checkbox
                  id={`catalogo-grupo-${field}-${group.value}`}
                  containerClassName="flex min-h-11 w-full items-center"
                  label={`${group.value} (${group.count})`}
                  checked={chosen.includes(group.value)}
                  onChange={(e) => {
                    const next = e.target.checked ? [...chosen, group.value] : chosen.filter((v) => v !== group.value);
                    setChosen(next);
                    setName(next[0] ?? "");
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
