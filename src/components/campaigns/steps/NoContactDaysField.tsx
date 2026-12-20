import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useId, useState } from "react";
import { Checkbox } from "@/components/ui/Checkbox";
import {
  NO_CONTACT_DAYS_DEFAULT,
  clampNoContactDays,
  parseNoContactDays,
} from "@/lib/noContactDays";

/**
 * "Sem contato há pelo menos N dias": só emite inteiros válidos (1..365). O texto fica local para
 * apagar e redigitar sem pular para 1; ao sair do campo (ou Enter) o valor é ajustado à faixa.
 */
export function NoContactDaysField({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (days: number | undefined) => void;
}) {
  const helpId = useId();
  const [text, setText] = useState(String(value ?? NO_CONTACT_DAYS_DEFAULT));
  useEffect(() => {
    if (value !== undefined) setText((cur) => (parseNoContactDays(cur) === value ? cur : String(value)));
  }, [value]);

  const commit = () => {
    const n = clampNoContactDays(text, value ?? NO_CONTACT_DAYS_DEFAULT);
    setText(String(n));
    if (n !== value) onChange(n);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-3 flex-wrap">
        <Checkbox
          checked={value !== undefined}
          onChange={(e) => {
            if (e.target.checked) {
              setText(String(NO_CONTACT_DAYS_DEFAULT));
              onChange(NO_CONTACT_DAYS_DEFAULT);
            } else onChange(undefined);
          }}
          label={tr`Sem contato há pelo menos`}
        />
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={3}
            disabled={value === undefined}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const n = parseNoContactDays(e.target.value);
              if (n !== null) onChange(n);
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              }
            }}
            className="h-11 w-20 rounded-lg border border-border bg-surface-raised px-2 text-base md:text-sm text-text-primary disabled:opacity-50 tabular-nums"
            aria-label={tr`Dias sem contato`}
            aria-describedby={helpId}
          />
          <span className="text-sm text-text-secondary"><Trans>dias</Trans></span>
        </span>
      </div>
      <p id={helpId} className="text-xs text-text-muted">
        <Trans>Conta a última mensagem do cliente ou da equipe. Conferido no lançamento.</Trans>
      </p>
    </div>
  );
}
