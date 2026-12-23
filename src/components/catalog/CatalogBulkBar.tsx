import { formatCount } from "@/lib/format";
import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import {
  BULK_ACTIONS, changeFromInput, describeChange, KEEP_VALUE, scopeFromInput,
  type BulkAction, type BulkRow, type BulkTotals, type ScreenChange,
} from "@/lib/catalogBulk";
import type { CatalogGroup } from "@/lib/catalogFilters";
import { itemLabel, type ItemLabels } from "@/lib/catalogItemLabel";
import { mutationErrorMessage } from "@/lib/errors";
import { AVAILABILITY_OPTIONS } from "./CatalogRowItem";

export interface BulkScopeOptions {
  owners?: { value: string; label: string }[];
  levels: { value: string; label: string }[];
}

/** Barra dos selecionados: escolhe a alteração, confere o resumo e aplica. */
export function CatalogBulkBar({
  rows,
  categories,
  brands,
  money,
  labels,
  apply,
  onClear,
  onFailures,
  scope,
  extra,
}: {
  rows: readonly BulkRow[];
  categories: CatalogGroup[];
  brands: CatalogGroup[];
  money: (cents: number) => string;
  labels?: ItemLabels;
  apply: (change: ScreenChange) => Promise<BulkTotals>;
  onClear: () => void;
  /** Items the server refused, one message each (the bar closes when the selection is cleared). */
  onFailures?: (failures: BulkTotals["errors"]) => void;
  /** Owner and visibility the person may choose; absent = the action is not offered. No `owners` = only visibility. */
  scope?: BulkScopeOptions;
  /** Outras ações para os selecionados (ex.: perfil). */
  extra?: React.ReactNode;
}) {
  const [action, setAction] = useState<BulkAction>("availability");
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<ScreenChange | null>(null);
  const [busy, setBusy] = useState(false);
  const [owner, setOwner] = useState(KEEP_VALUE);
  const [level, setLevel] = useState(KEEP_VALUE);
  const change = action === "scope" ? scopeFromInput(owner, level) : changeFromInput(action, value);
  const keep = { value: KEEP_VALUE, label: t`Deixar como está` };
  const ownerName = (id: string | null) => scope?.owners?.find((o) => o.value === (id ?? ""))?.label ?? "";

  const run = async (next: ScreenChange) => {
    setPending(null);
    setBusy(true);
    try {
      const result = await apply(next);
      const failed = result.errors.length;
      const updated = formatCount(result.updated);
      const unchanged = formatCount(result.unchanged);
      toast.success(result.unchanged > 0 ? t`Com alteração: ${updated}, sem mudança: ${unchanged}` : t`Com alteração: ${updated}`);
      if (failed > 0) {
        const name = result.errors[0].name;
        const reason = tServer(result.errors[0].message);
        const what = itemLabel(failed, labels);
        toast.error(t`Falha na alteração de ${failed} ${what}. ${name}: ${reason}`);
      }
      onFailures?.(result.errors);
      onClear();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível terminar. Parte da seleção pode ter sido alterada.`));
    } finally {
      setBusy(false);
    }
  };

  const suggestions = action === "category" ? categories : brands;
  const selected = formatCount(rows.length);
  const items = itemLabel(rows.length, labels);

  // Sticks below the app header: 3.5rem + safe area on the phone, 4rem (h-16) from `md` up.
  return (
    <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top)+0.5rem)] md:top-[4.5rem] z-10 space-y-2 rounded-card border border-brand-500 bg-surface-raised p-3 shadow-elevated">
      <p className="text-sm font-medium text-text-primary tabular-nums">{t`Seleção: ${selected} ${items}`}</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="sm:w-60">
          <Select
            label={t`O que fazer`}
            value={action}
            onValueChange={(v) => {
              setAction(v as BulkAction);
              setValue("");
              setOwner(KEEP_VALUE);
              setLevel(KEEP_VALUE);
            }}
            options={BULK_ACTIONS.filter((a) => a.value !== "scope" || scope).map((a) => ({ value: a.value, label: a.label }))}
          />
        </div>
        <div className="flex-1">
          {action === "availability" && (
            <Select label={t`Para`} value={value} onValueChange={setValue} placeholder={t`Escolha`} options={AVAILABILITY_OPTIONS} />
          )}
          {action === "visible" && (
            <Select
              label={t`Para`}
              value={value}
              onValueChange={setValue}
              placeholder={t`Escolha`}
              options={[
                { value: "sim", label: t`Mostrar no atendimento` },
                { value: "nao", label: t`Ocultar do atendimento` },
              ]}
            />
          )}
          {(action === "category" || action === "brand") && (
            <>
              <Input
                label={action === "category" ? t`Nova categoria` : t`Nova marca`}
                placeholder={t`Vazio apaga o campo`}
                list="catalogo-sugestoes"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <datalist id="catalogo-sugestoes">
                {suggestions.map((g) => (
                  <option key={g.value} value={g.value} />
                ))}
              </datalist>
            </>
          )}
          {action === "scope" && scope && (
            <div className="grid gap-2 sm:grid-cols-2">
              {scope.owners && <Select label={t`Responsável`} value={owner} onValueChange={setOwner} options={[keep, ...scope.owners]} />}
              <Select label={t`Quem vê`} value={level} onValueChange={setLevel} options={[keep, ...scope.levels]} />
            </div>
          )}
          {action === "priceAdjust" && (
            <Input
              label={t`Percentual (use - para reduzir)`}
              inputMode="decimal"
              placeholder={t`Ex.: 10 ou -5`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClear} disabled={busy}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button
            variant={action === "delete" ? "danger" : "primary"}
            disabled={change === null}
            loading={busy}
            onClick={() => setPending(change)}
          >
            <Trans>Aplicar</Trans>
          </Button>
        </div>
      </div>
      {extra && <div className="flex flex-wrap gap-2 border-t border-border pt-2">{extra}</div>}
      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (pending) void run(pending);
        }}
        title={pending?.kind === "delete" ? t`Excluir ${items}?` : t`Confirmar alteração?`}
        description={pending ? describeChange(pending, rows, money, ownerName, labels) : ""}
        confirmLabel={pending?.kind === "delete" ? t`Excluir` : t`Aplicar`}
        variant={pending?.kind === "delete" ? "danger" : "default"}
      />
    </div>
  );
}
