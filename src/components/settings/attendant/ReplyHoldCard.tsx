import { useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SectionCard } from "@/components/ui/SectionCard";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { mutationErrorMessage } from "@/lib/errors";
import { replyHoldFromValue, replyHoldOptions, replyHoldToValue, type ReplyHold } from "@/lib/replyHold";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";

export interface ReplyHoldCardViewProps {
  /** Saved value; `null`/`undefined` = do not wait. */
  value: number | "until_returned" | null | undefined;
  /** `settings:manage`. */
  canManage: boolean;
  saving: boolean;
  onChange: (next: ReplyHold) => void;
}

/** "Quando a equipe responde" (presentation). Saves on change, outside the panel save bar. */
export function ReplyHoldCardView({ value, canManage, saving, onChange }: ReplyHoldCardViewProps) {
  return (
    <SectionCard title={t`Quando a equipe responde`} description={t`Vale para a conta toda. A mudança é salva na hora.`}>
      <div className="space-y-2">
        <Select
          id="reply-hold"
          label={t`Quando alguém da equipe responder o cliente, a IA espera`}
          value={replyHoldToValue(value)}
          options={replyHoldOptions()}
          disabled={!canManage || saving}
          onValueChange={(next) => onChange(replyHoldFromValue(next))}
          aria-describedby="reply-hold-hint"
        />
        <p id="reply-hold-hint" className="text-xs text-text-muted">
          <Trans>
            Vale para respostas pelo app e pelo WhatsApp do celular, só naquela conversa. Cada resposta da equipe reinicia a
            contagem. Se o cliente escrever e ninguém responder até o fim da espera, a IA responde dentro do horário de
            atendimento. Com "Até alguém devolver", ela não volta sozinha.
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

export function ReplyHoldCard({
  organizationId,
  value,
  canManage,
}: {
  organizationId: Id<"organizations">;
  value: ReplyHoldCardViewProps["value"];
  canManage: boolean;
}) {
  const setHumanHold = useMutation(api.aiSettings.setHumanHold);
  const [saving, setSaving] = useState(false);

  const save = async (replyHoldMinutes: SetHumanHoldArgs["replyHoldMinutes"]) => {
    setSaving(true);
    try {
      await setHumanHold({ organizationId, replyHoldMinutes });
      toast.success(t`Espera da IA atualizada`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar a espera da IA.`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ReplyHoldCardView value={value} canManage={canManage} saving={saving} onChange={(next) => void save(next)} />
  );
}
