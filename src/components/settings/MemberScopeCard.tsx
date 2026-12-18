import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { UserRoundCheck } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Switch } from "@/components/ui/Switch";
import { mutationErrorMessage } from "@/lib/errors";
import { MEMBER_SCOPE_COPY } from "@/lib/memberScopeUi";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface MemberScopeCardProps {
  organizationId: Id<"organizations">;
  enabled: boolean;
}

/**
 * Toggle do módulo "Carteira por responsável" (`memberScope`). Só renderizado para quem tem
 * settings:manage. Ligar pede confirmação (muda quem vê o quê); desligar segue o padrão dos módulos.
 * Recusa de plano/conta vem do servidor em PT-BR e aparece no toast.
 */
export function MemberScopeCard({ organizationId, enabled }: MemberScopeCardProps) {
  const setOrgModules = useMutation(api.orgModules.setOrgModules);
  const [busy, setBusy] = useState(false);
  const [confirmOn, setConfirmOn] = useState(false);

  const apply = async (next: boolean) => {
    setBusy(true);
    try {
      await setOrgModules({ organizationId, modules: { memberScope: next } });
      toast.success(next ? MEMBER_SCOPE_COPY.turnedOn : MEMBER_SCOPE_COPY.turnedOff);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível alterar o módulo`));
    } finally {
      setBusy(false);
    }
  };

  const onToggle = () => {
    if (enabled) void apply(false);
    else setConfirmOn(true);
  };

  return (
    <Card>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-500/10 text-brand-500">
          <UserRoundCheck size={18} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-text-primary">{MEMBER_SCOPE_COPY.name}</h3>
          <p className="mt-0.5 text-xs text-text-muted">{MEMBER_SCOPE_COPY.description}</p>
          <p className="mt-1 text-xs text-text-muted">
            <Trans>Escolha os responsáveis de cada número logo abaixo, em cada número conectado.</Trans>
          </p>
        </div>
        <div className="pt-1.5">
          <Switch
            hideLabel
            checked={enabled}
            onCheckedChange={onToggle}
            label={MEMBER_SCOPE_COPY.name}
            disabled={busy}
          />
        </div>
      </div>

      <ConfirmDialog
        open={confirmOn}
        onClose={() => setConfirmOn(false)}
        onConfirm={() => void apply(true)}
        title={MEMBER_SCOPE_COPY.confirmTitle}
        description={MEMBER_SCOPE_COPY.confirmDescription}
        confirmLabel={MEMBER_SCOPE_COPY.confirmLabel}
        variant="default"
      />
    </Card>
  );
}
