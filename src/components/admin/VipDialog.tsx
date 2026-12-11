import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { Id } from "../../../convex/_generated/dataModel";
import { ErrorBoundary } from "@/components/ErrorBoundary";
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

type FiguresState = { status: "loading" } | { status: "ready"; info: LiveSubscriptionInfo | null } | { status: "failed" };

function FiguresQuery({ organizationId, onState }: { organizationId: Id<"organizations">; onState: (s: FiguresState) => void }) {
  const rounded = useRoundedNow();
  const detail = useQuery(api.platformAdmin.getOrganization, { organizationId, now: rounded });
  useEffect(() => {
    if (detail === undefined) return;
    onState({ status: "ready", info: (detail?.billing.liveSubscriptionInfo ?? null) as LiveSubscriptionInfo | null });
  }, [detail, onState]);
  return null;
}

function FiguresFailed({ onState }: { onState: (s: FiguresState) => void }) {
  useEffect(() => onState({ status: "failed" }), [onState]);
  return null;
}

/** Headless fetch of the warning figures for a list row; a failing query reports `failed` instead of crashing the page. */
function LiveFiguresFeed({ organizationId, onState }: { organizationId: Id<"organizations">; onState: (s: FiguresState) => void }) {
  return (
    <ErrorBoundary resetKey={organizationId} fallback={<FiguresFailed onState={onState} />}>
      <FiguresQuery organizationId={organizationId} onState={onState} />
    </ErrorBoundary>
  );
}

/** Container of the VIP dialog: wires `platformAdmin.setVip` / `unsetVip` and the success toasts. */
export function VipDialog({ target, onClose }: { target: VipTarget | null; onClose: () => void }) {
  const setVip = useMutation(api.platformAdmin.setVip);
  const unsetVip = useMutation(api.platformAdmin.unsetVip);
  // A list row only knows "there is a live subscription": fetch the items of the warning for it.
  const needsFigures = target !== null && target.liveSubscription && target.live === null;
  const [figures, setFigures] = useState<{ key: string; state: FiguresState } | null>(null);
  const key = target ? `${target.organizationId}:${target.action}` : "";
  const state: FiguresState = needsFigures && figures?.key === key ? figures.state : { status: "loading" };
  const onState = useCallback((s: FiguresState) => setFigures({ key, state: s }), [key]);
  return (
    <>
      {needsFigures && target && <LiveFiguresFeed organizationId={target.organizationId} onState={onState} />}
      <VipModal
        target={target}
        onClose={onClose}
        liveFallback={state.status === "ready" ? state.info : null}
        liveStatus={needsFigures ? state.status : "ready"}
        onSet={async (t, input) => {
          const r = await setVip({
            organizationId: t.organizationId,
            reason: input.reason,
            ...(input.acknowledgeLiveSubscription ? { acknowledgeLiveSubscription: true, acknowledgedItems: input.acknowledgedItems } : {}),
          });
          toast.success("Conta marcada como VIP", {
            description: r.liveSubscription ? "Lembrete: cancele cada item no Asaas, à mão, para parar de cobrar o cliente." : undefined,
          });
        }}
        onUnset={async (t, input) => {
          const r = await unsetVip({
            organizationId: t.organizationId,
            plan: input.plan,
            trialDays: input.trialDays,
            reason: input.reason,
            ...(input.acknowledgeLiveSubscription ? { acknowledgeLiveSubscription: true, acknowledgedItems: input.acknowledgedItems } : {}),
          });
          toast.success(`Teste iniciado até ${formatDate(r.trialEndsAt, { timeZone: ADMIN_TIME_ZONE })}`);
        }}
      />
    </>
  );
}
