import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { MEMBER_SCOPE_COPY } from "@/lib/memberScopeUi";
import { NoContactFilterField } from "./NoContactFilterField";
import { Select, type SelectOption } from "@/components/ui/Select";
import {
  PRIORITY_FILTER_OPTIONS,
  TEMPERATURE_FILTER_OPTIONS,
  type FunnelFilters,
} from "@/lib/funnelFilters";

export interface FunnelFiltersSheetProps {
  open: boolean;
  onClose: () => void;
  filters: FunnelFilters;
  onFiltersChange: (changes: Partial<FunnelFilters>) => void;
  ownerOptions: SelectOption[];
  /** `null` = Carteira por responsável desligada ou viewer restrito: o campo não aparece. */
  numberOptions?: SelectOption[] | null;
  /** `null` = módulo de unidades desligado ou sem unidades: o campo não aparece. */
  unitOptions: SelectOption[] | null;
  /** Filtros da folha ativos agora (habilita o "Limpar filtros"). */
  activeCount: number;
  onClear: () => void;
  /** Muda a cada "Limpar filtros" (fecha o prazo livre do filtro sem contato). */
  resetSignal?: number;
}

/**
 * Folha "Filtros" do Funil no celular: prioridade, temperatura, responsável,
 * unidade e prazo sem contato nosso. Cada mudança grava na URL na hora; "Pronto" só fecha.
 */
export function FunnelFiltersSheet({
  open,
  onClose,
  filters,
  onFiltersChange,
  ownerOptions,
  numberOptions = null,
  unitOptions,
  activeCount,
  onClear,
  resetSignal,
}: FunnelFiltersSheetProps) {
  return (
    <Modal open={open} onClose={onClose} title={t`Filtros`}>
      <div className="space-y-4">
        <Select
          label={t`Prioridade`}
          value={filters.priority}
          onValueChange={(priority) => onFiltersChange({ priority })}
          options={PRIORITY_FILTER_OPTIONS}
        />
        <Select
          label={t`Temperatura`}
          value={filters.temp}
          onValueChange={(temp) => onFiltersChange({ temp })}
          options={TEMPERATURE_FILTER_OPTIONS}
        />
        <Select
          label={t`Responsável`}
          value={filters.owner}
          onValueChange={(owner) => onFiltersChange({ owner })}
          options={ownerOptions}
        />
        {numberOptions && (
          <Select
            label={MEMBER_SCOPE_COPY.funnelNumberLabel}
            value={filters.numero}
            onValueChange={(numero) => onFiltersChange({ numero })}
            options={numberOptions}
          />
        )}
        {unitOptions && (
          <Select
            label={t`Unidade`}
            value={filters.unit}
            onValueChange={(unit) => onFiltersChange({ unit })}
            options={unitOptions}
          />
        )}

        <NoContactFilterField
          label={t`Sem contato nosso`}
          resetSignal={resetSignal}
          value={filters.semContato}
          onValueChange={(semContato) => onFiltersChange({ semContato })}
        />

        <div className="flex items-center gap-2 pt-2">
          <Button type="button" variant="ghost" size="lg" className="flex-1" disabled={activeCount === 0} onClick={onClear}>
            <Trans>Limpar filtros</Trans>
          </Button>
          <Button type="button" variant="primary" size="lg" className="flex-1" onClick={onClose}>
            <Trans>Pronto</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
