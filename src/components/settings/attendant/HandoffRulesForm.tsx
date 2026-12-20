import { t } from "@lingui/core/macro";
import type { ConfigFormProps, HandoffForm } from "@/lib/attendantConfig";
import { NumberField } from "./fields";

/** Palavras que fazem a IA parar e chamar a equipe. Campo controlado, sem dados. */
export function HandoffRulesForm({ value, onChange, disabled, errors, variant = "panel" }: ConfigFormProps<HandoffForm>) {
  return (
    <NumberField
      type="text"
      label={t`Palavras que chamam a equipe (separadas por vírgula)`}
      hint={variant === "panel" ? t`Quando o cliente escrever uma delas, a IA para na hora e chama alguém do time.` : undefined}
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      placeholder="humano, atendente"
      value={value.keywords}
      disabled={disabled}
      error={errors?.keywords}
      onChange={(keywords) => onChange({ ...value, keywords })}
    />
  );
}
