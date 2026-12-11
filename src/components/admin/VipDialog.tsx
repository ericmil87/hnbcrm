import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { formatDate } from "@/lib/format";
import type { LiveSubscriptionInfo } from "@/lib/adminVip";
import { VipModal, type VipTarget } from "./VipModal";
import { ProviderCancelModal, type ProviderCancelTarget } from "./ProviderCancelModal";
import { ADMIN_TIME_ZONE } from "./adminUi";

/** Snapshot of the dialog data, taken when it opens. */
export function useVipSession() {
  const [snapshot, setSnapshot] = useState<VipTarget | null>(null);
  return { snapshot, open: (t: VipTarget) => setSnapshot(t), close: () => setSnapshot(null) };
}

/** Snapshot of the "Já cancelei" dialog target. */
export function useProviderCancelSession() {
  const [snapshot, setSnapshot] = useState<ProviderCancelTarget | null>(null);
  return { snapshot, open: (t: ProviderCancelTarget) => setSnapshot(t), close: () => setSnapshot(null) };
}

/** Container of the "Já cancelei" dialog: wires `platformAdmin.confirmProviderCancelled`. */
export function ProviderCancelDialog({ target, onClose }: { target: ProviderCancelTarget | null; onClose: () => void }) {
  const confirm = useMutation(api.platformAdmin.confirmProviderCancelled);
  return (
    <ProviderCancelModal
      target={target}
      onClose={onClose}
      onConfirm={async (t, note) => {
        await confirm({ organizationId: t.organizationId, ...(note ? { note } : {}) });
        toast.success("Cancelamento no Asaas registrado");
      }}
    />
  );
}

/** Container of the VIP dialog: wires `platformAdmin.setVip` / `unsetVip` and the success toasts. */
export function VipDialog({ target, onClose }: { target: VipTarget | null; onClose: () => void }) {
  const setVip = useMutation(api.platformAdmin.setVip);
  const unsetVip = useMutation(api.platformAdmin.unsetVip);
  // A list row only knows "there is a live subscription": fetch the figures of the warning for it.
  const rounded = useRoundedNow();
  const needsFigures = target !== null && target.action === "set" && target.liveSubscription && target.live === null;
  const detail = useQuery(api.platformAdmin.getOrganization, needsFigures ? { organizationId: target.organizationId, now: rounded } : "skip");
  const fallback = (detail?.billing.liveSubscriptionInfo ?? null) as LiveSubscriptionInfo | null;
  return (
    <VipModal
      target={target}
      onClose={onClose}
      liveFallback={fallback}
      onSet={async (t, input) => {
        const r = await setVip({
          organizationId: t.organizationId,
          reason: input.reason,
          ...(input.acknowledgeLiveSubscription ? { acknowledgeLiveSubscription: true } : {}),
        });
        toast.success("Conta marcada como VIP", {
          description: r.liveSubscription ? "Lembrete: cancele a assinatura no Asaas, à mão, para parar de cobrar o cliente." : undefined,
        });
      }}
      onUnset={async (t, input) => {
        const r = await unsetVip({ organizationId: t.organizationId, plan: input.plan, trialDays: input.trialDays, reason: input.reason });
        toast.success(`Teste iniciado até ${formatDate(r.trialEndsAt, { timeZone: ADMIN_TIME_ZONE })}`);
      }}
    />
  );
}
