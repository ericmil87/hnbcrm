import { useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle } from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import type { PlanKey } from "../../../convex/lib/plans";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { Select } from "@/components/ui/Select";
import { Checkbox } from "@/components/ui/Checkbox";
import { ProviderItemsList } from "./ProviderItems";
import { adminPlanLabel } from "@/lib/adminLabels";
import {
  DEFAULT_UNSET_DAYS,
  DEFAULT_UNSET_PLAN,
  LIVE_SUBSCRIPTION_ACCEPT,
  LIVE_SUBSCRIPTION_WARNING,
  VIP_PLANS,
  VIP_REASON_MAX,
  VIP_TRIAL_DAYS,
  isLiveSubscriptionError,
  isStaleVipError,
  liveInfoOf,
  liveSubscriptionLines,
  vipErrorMessage,
  vipReasonError,
  type LiveSubscriptionInfo,
  type VipAction,
  type VipTrialDays,
} from "@/lib/adminVip";

/** Snapshot of what the dialog is about, taken when it opens (live data never swaps it under the admin's hands). */
export interface VipTarget {
  organizationId: Id<"organizations">;
  name: string;
  action: VipAction;
  /** Marked as VIP here (legacy + quiet); plain legacy is "started" as a trial. */
  vip: boolean;
  /** The org has a live subscription at the provider (shows the warning up front on "set"). */
  liveSubscription: boolean;
  /** Warning figures when the opener already has them (the org detail does). */
  live: LiveSubscriptionInfo | null;
}

export interface VipSetInput {
  reason: string;
  acknowledgeLiveSubscription: boolean;
}
export interface VipUnsetInput {
  reason: string;
  plan: PlanKey;
  trialDays: VipTrialDays;
}

interface VipModalProps {
  target: VipTarget | null;
  onClose: () => void;
  /** Calls `setVip`. May throw (the error is mapped to PT-BR here). */
  onSet: (target: VipTarget, input: VipSetInput) => Promise<void>;
  onUnset: (target: VipTarget, input: VipUnsetInput) => Promise<void>;
  /** Figures for the warning of a list row (fetched by the container), when the snapshot has none. */
  liveFallback?: LiveSubscriptionInfo | null;
}

function LiveWarning({ live, accepted, onAccept, disabled }: { live: LiveSubscriptionInfo | null; accepted: boolean; onAccept: (v: boolean) => void; disabled: boolean }) {
  const lines = live ? liveSubscriptionLines(live) : [];
  return (
    <div role="alert" className="space-y-3 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
      <p className="flex gap-2">
        <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-semantic-warning" />
        <span>{LIVE_SUBSCRIPTION_WARNING}</span>
      </p>
      {live && live.items.length > 0 && <ProviderItemsList items={live.items} />}
      {live && live.items.length === 0 && lines.length > 0 && (
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {lines.map((l) => (
            <div key={l.label}>
              <dt className="text-caption text-text-muted">{l.label}</dt>
              <dd className="tabular-nums">{l.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <Checkbox checked={accepted} onChange={(e) => onAccept(e.target.checked)} disabled={disabled} label={LIVE_SUBSCRIPTION_ACCEPT} />
    </div>
  );
}

function Form({ target, onClose, onSet, onUnset, onPending, liveFallback }: Omit<VipModalProps, "target"> & { target: VipTarget; onPending: (p: boolean) => void }) {
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [plan, setPlan] = useState<PlanKey>(DEFAULT_UNSET_PLAN);
  const [days, setDays] = useState<VipTrialDays>(DEFAULT_UNSET_DAYS);
  const [pending, setPendingState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  // The warning shows up front when the page already knows, or after the server said so (a subscription born meanwhile).
  const [raceLive, setRaceLive] = useState<LiveSubscriptionInfo | null | undefined>(undefined);
  const [accepted, setAccepted] = useState(false);
  const needsAck = target.action === "set" && (target.liveSubscription || raceLive !== undefined);
  const live = raceLive ?? target.live ?? liveFallback ?? null;

  const setPending = (p: boolean) => {
    setPendingState(p);
    onPending(p);
  };

  const fieldError = touched ? vipReasonError(reason) : null;
  const unset = target.action === "unset";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || stale) return;
    setTouched(true);
    if (vipReasonError(reason) !== null) return;
    if (needsAck && !accepted) return;
    setPending(true);
    setError(null);
    try {
      const clean = reason.replace(/\s+/g, " ").trim();
      if (unset) await onUnset(target, { reason: clean, plan, trialDays: days });
      else await onSet(target, { reason: clean, acknowledgeLiveSubscription: needsAck && accepted });
      onClose();
    } catch (err) {
      if (!unset && isLiveSubscriptionError(err)) {
        // Race: a subscription appeared after the screen loaded. Show the same warning; the admin must accept it.
        setRaceLive(liveInfoOf(err));
        setAccepted(false);
        setError(null);
      } else {
        setError(vipErrorMessage(err, unset ? "Não foi possível retirar o VIP." : "Não foi possível tornar a empresa VIP."));
        if (isStaleVipError(err)) setStale(true);
      }
      setPending(false);
    }
  };

  const confirmLabel = unset ? (target.vip ? "Retirar VIP" : "Iniciar teste") : "Tornar VIP";
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <p className="text-sm text-text-secondary">
        Empresa: <span className="font-medium text-text-primary">{target.name}</span>
      </p>

      {unset ? (
        <p className="text-sm text-text-secondary">
          A empresa começa um teste do plano escolhido: a franquia de atendimentos da IA do teste abre e os avisos de fim de teste voltam a valer.
        </p>
      ) : (
        <p className="text-sm text-text-secondary">
          A empresa vira conta VIP: sem cobrança, sem avisos de cobrança e sem limites de plano. O plano, as unidades e os extras atuais saem; o estado anterior fica no registro da plataforma.
        </p>
      )}

      {needsAck && <LiveWarning live={live} accepted={accepted} onAccept={setAccepted} disabled={pending} />}

      {unset && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label="Plano do teste"
            value={plan}
            onValueChange={(v) => setPlan(v as PlanKey)}
            options={VIP_PLANS.map((p) => ({ value: p, label: adminPlanLabel(p) }))}
            disabled={pending}
          />
          <Select
            label="Duração do teste"
            value={String(days)}
            onValueChange={(v) => setDays(Number(v) as VipTrialDays)}
            options={VIP_TRIAL_DAYS.map((d) => ({ value: String(d), label: `${d} dias` }))}
            disabled={pending}
          />
        </div>
      )}

      <Textarea
        label="Motivo"
        hint="Fica só no registro interno da plataforma. O cliente não vê."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onBlur={() => setTouched(true)}
        error={fieldError ?? undefined}
        maxLength={VIP_REASON_MAX}
        required
        rows={3}
        disabled={pending}
      />

      {error && (
        <p role="alert" className="rounded-field border border-semantic-error/40 bg-semantic-error/10 p-3 text-sm text-semantic-error">
          {error}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={pending}>
          {stale ? "Fechar" : "Cancelar"}
        </Button>
        <Button type="submit" size="lg" loading={pending} disabled={stale || (needsAck && !accepted)}>
          {confirmLabel}
        </Button>
      </div>
    </form>
  );
}

/** "Tornar VIP" / "Retirar VIP" dialog (no Convex: the container owns the mutations). Remounts per organization and action. */
export function VipModal(props: VipModalProps) {
  const { target, onClose } = props;
  const [pending, setPending] = useState(false);
  // Esc, the backdrop and the X do nothing while the mutation runs: a failure would have nowhere to show.
  const close = () => {
    if (!pending) onClose();
  };
  return (
    <Modal open={target !== null} onClose={close} title={target ? (target.action === "set" ? "Tornar VIP" : target.vip ? "Retirar VIP" : "Iniciar teste") : "VIP"}>
      {target && <Form key={`${target.organizationId}:${target.action}`} {...props} target={target} onPending={setPending} />}
    </Modal>
  );
}
