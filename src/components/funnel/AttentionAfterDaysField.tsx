import { useEffect, useId, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import {
  ATTENTION_AFTER_DAYS_DEFAULT,
  ATTENTION_AFTER_DAYS_MAX,
  ATTENTION_AFTER_DAYS_MIN,
  parseAttentionDays,
  sanitizeAttentionDaysInput,
} from "@/lib/noContactAttention";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface AttentionAfterDaysFieldProps {
  /** Dias salvos na etapa; ausente = aviso desligado. */
  value: number | undefined;
  /** Etapa de ganho ou de perda: o aviso não existe aqui. */
  closed: boolean;
  /** `null` desliga; um inteiro de 1 a 365 liga/altera. Nunca recebe decimal. */
  onChange: (next: number | null) => void;
  disabled?: boolean;
}

/**
 * "Avisar quando ficar sem contato nosso" + dias, por etapa. O texto digitado é local:
 * só vira valor ao sair do campo ou no Enter, e só se for inteiro de 1 a 365.
 */
export function AttentionAfterDaysField({ value, closed, onChange, disabled }: AttentionAfterDaysFieldProps) {
  const inputId = useId();
  const errorId = `${inputId}-erro`;
  const enabled = value !== undefined;
  const min = ATTENTION_AFTER_DAYS_MIN;
  const max = ATTENTION_AFTER_DAYS_MAX;
  const [text, setText] = useState(String(value ?? ATTENTION_AFTER_DAYS_DEFAULT));
  const [invalid, setInvalid] = useState(false);

  // O servidor é a fonte da verdade: um valor novo vindo da consulta substitui o rascunho.
  useEffect(() => {
    if (value !== undefined) {
      setText(String(value));
      setInvalid(false);
    }
  }, [value]);

  if (closed) {
    return (
      <p className="text-xs text-text-muted">
        <Trans>Etapas de ganho e de perda não têm aviso de sem contato.</Trans>
      </p>
    );
  }

  const commit = () => {
    if (!enabled) return;
    const parsed = parseAttentionDays(text);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed !== value) onChange(parsed);
  };

  return (
    <div className="space-y-2">
      <Switch
        checked={enabled}
        disabled={disabled}
        onCheckedChange={(on) => {
          setInvalid(false);
          if (on) {
            setText(String(ATTENTION_AFTER_DAYS_DEFAULT));
            onChange(ATTENTION_AFTER_DAYS_DEFAULT);
          } else {
            onChange(null);
          }
        }}
        label={t`Avisar quando ficar sem contato nosso`}
        description={t`Os leads aparecem na aba Sem contato do Requer atenção.`}
      />
      {enabled && (
        <div className="space-y-1 pl-12">
          <div className="flex items-center gap-2">
            <label htmlFor={inputId} className="text-sm text-text-secondary">
              <Trans>Após</Trans>
            </label>
            <input
              id={inputId}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={3}
              disabled={disabled}
              value={text}
              onChange={(e) => {
                setText(sanitizeAttentionDaysInput(e.target.value));
                setInvalid(false);
              }}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commit();
                }
              }}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? errorId : undefined}
              className="h-11 w-20 rounded-field border border-border-strong bg-surface-raised px-2 text-center text-base tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50 md:text-sm"
            />
            <span className="text-sm text-text-secondary">
              <Trans>dias</Trans>
            </span>
          </div>
          {invalid && (
            <p id={errorId} role="alert" className="text-xs text-semantic-error">
              {t`Use um número inteiro de ${min} a ${max}.`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
