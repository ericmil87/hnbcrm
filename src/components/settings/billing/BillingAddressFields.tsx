import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import {
  CEP_LOOKUP_HINT,
  formatAddressNumber,
  formatCep,
  isCompleteCep,
  CEP_INVALID_TEXT,
  lookupFor,
  lookupView,
  validateAddress,
  type AddressFields,
  type AddressLookupState,
} from "@/lib/billingAddress";

export interface BillingAddressFieldsProps {
  value: AddressFields;
  onChange: (next: AddressFields) => void;
  /** Busca do CEP (feita pelo container; a View só mostra). */
  lookup: AddressLookupState;
  showErrors: boolean;
}

/** "Endereço de cobrança" do checkout no cartão: CEP, número e complemento; rua e bairro só se faltarem. */
export function BillingAddressFields({ value, onChange, lookup, showErrors }: BillingAddressFieldsProps) {
  const [cepBlurred, setCepBlurred] = useState(false);
  const view = lookupView(lookupFor(lookup, value.postalCode));
  const errors = validateAddress(value, view);
  const set = (patch: Partial<AddressFields>) => onChange({ ...value, ...patch });
  // O erro do CEP inexistente aparece na hora; os demais só depois da primeira tentativa de enviar.
  // CEP incompleto também aparece ao sair do campo.
  const incompleteOnBlur = cepBlurred && value.postalCode !== "" && !isCompleteCep(value.postalCode) ? CEP_INVALID_TEXT : undefined;
  const cepError = view.error ?? incompleteOnBlur ?? (showErrors ? errors.postalCode : undefined);
  const cepStatus = view.loading ? t`Buscando o CEP…` : (view.summary ?? view.hint ?? "");
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-text-secondary"><Trans>Endereço de cobrança</Trans></legend>
      <p className="text-caption text-text-muted">{CEP_LOOKUP_HINT}</p>
      <div>
        <Input
          id="checkout-cep"
          label={t`CEP`}
          inputMode="numeric"
          autoComplete="postal-code"
          className="tabular-nums"
          value={value.postalCode}
          error={cepError}
          onBlur={() => setCepBlurred(true)}
          onChange={(e) => set({ postalCode: formatCep(e.target.value) })}
        />
        {cepStatus && (
          <p className="mt-1.5 text-caption text-text-muted" role="status" aria-live="polite">
            {cepStatus}
          </p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Input
            id="checkout-address-number"
            label={t`Número`}
            inputMode="numeric"
            autoComplete="off"
            className="tabular-nums"
            disabled={value.noNumber}
            value={value.noNumber ? "" : value.addressNumber}
            error={showErrors ? errors.addressNumber : undefined}
            onChange={(e) => set({ addressNumber: formatAddressNumber(e.target.value) })}
          />
          <Checkbox
            label={t`Sem número`}
            checked={value.noNumber}
            onChange={(e) => set({ noNumber: e.target.checked, addressNumber: e.target.checked ? "" : value.addressNumber })}
          />
        </div>
        <Input
          id="checkout-complement"
          label={t`Complemento (opcional)`}
          autoComplete="off"
          maxLength={60}
          value={value.complement}
          onChange={(e) => set({ complement: e.target.value })}
        />
      </div>
      {(view.manualStreet || view.manualProvince) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {view.manualStreet && (
            <Input
              id="checkout-street"
              label={t`Rua`}
              autoComplete="address-line1"
              maxLength={120}
              value={value.street}
              error={showErrors ? errors.street : undefined}
              onChange={(e) => set({ street: e.target.value })}
            />
          )}
          {view.manualProvince && (
            <Input
              id="checkout-province"
              label={t`Bairro`}
              autoComplete="address-level3"
              maxLength={80}
              value={value.province}
              error={showErrors ? errors.province : undefined}
              onChange={(e) => set({ province: e.target.value })}
            />
          )}
        </div>
      )}
    </fieldset>
  );
}
