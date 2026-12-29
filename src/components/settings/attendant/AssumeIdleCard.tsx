import { useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SectionCard } from "@/components/ui/SectionCard";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { assumeIdleFromValue, assumeIdleOptions, assumeIdleToValue, type AssumeIdle } from "@/lib/assumeIdleUi";
import { mutationErrorMessage } from "@/lib/errors";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";

export interface AssumeIdleCardViewProps {
  /** Saved value; `null`/`undefined` = never. */
  value: number | null | undefined;
  /** `settings:manage`. */
  canManage: boolean;
  saving: boolean;
  onChange: (next: AssumeIdle) => void;
}

/** "Conversa assumida sem resposta" (presentation). Saves on change, outside the panel save bar. */
export function AssumeIdleCardView({ value, canManage, saving, onChange }: AssumeIdleCardViewProps) {
  return (
    <SectionCard
      title={t`Conversa assumida sem resposta`}
      description={t`Vale para a conta toda. A mudança é salva na hora.`}
    >
      <div className="space-y-2">
        <Select
          id="assume-idle"
          label={t`Se quem assumiu não responder o cliente`}
          value={assumeIdleToValue(value)}
          options={assumeIdleOptions()}
          disabled={!canManage || saving}
          onValueChange={(next) => onChange(assumeIdleFromValue(next))}
          aria-describedby="assume-idle-hint"
        />
        <p id="assume-idle-hint" className="text-xs text-text-muted">
          <Trans>
            Só conta com o cliente esperando resposta e com o Atendente em "Responder sozinha". Passado o prazo, a conversa
            e o lead voltam para a IA e quem estava atendendo recebe um aviso. Na dúvida, a conversa continua com quem
            assumiu: por exemplo, se o cliente pediu uma pessoa, se há mensagem agendada ou se o limite do mês foi atingido.
          </Trans>
        </p>
        {saving && (
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <Spinner size="sm" />
            <Trans>Salvando…</Trans>
          </div>
        )}
      </div>
    </SectionCard>
  );
}

type SetHumanHoldArgs = FunctionArgs<typeof api.aiSettings.setHumanHold>;

export function AssumeIdleCard({
  organizationId,
  value,
  canManage,
}: {
  organizationId: Id<"organizations">;
  value: AssumeIdleCardViewProps["value"];
  canManage: boolean;
}) {
  const setHumanHold = useMutation(api.aiSettings.setHumanHold);
  const [saving, setSaving] = useState(false);

  const save = async (assumeIdleMinutes: SetHumanHoldArgs["assumeIdleMinutes"]) => {
    setSaving(true);
    try {
      await setHumanHold({ organizationId, assumeIdleMinutes });
      toast.success(t`Prazo de volta para a IA atualizado`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar o prazo de volta para a IA.`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <AssumeIdleCardView value={value} canManage={canManage} saving={saving} onChange={(next) => void save(next)} />
  );
}
