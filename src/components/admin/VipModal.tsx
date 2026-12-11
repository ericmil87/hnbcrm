import { useEffect, useState } from "react";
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
  LIVE_CHANGED_NOTICE,
  LIVE_SALE_ACCEPT,
  activatesPlanOf,
  liveSaleWarning,
  LIVE_SUBSCRIPTION_ACCEPT,
  acknowledgedItemKeys,
  isLiveChangedError,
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
  /** `"<kind>:<providerId>"` of the items the admin saw when accepting (sent with the acknowledgement). */
  acknowledgedItems: string[];
}

/** Loading state of the figures a list row has to fetch before the warning can be shown. */
export type LiveFiguresStatus = "loading" | "ready" | "failed";
export interface VipUnsetInput {
  reason: string;
  plan: PlanKey;
  trialDays: VipTrialDays;
  /** Plain legacy with a pending manual sale: acceptance of what the screen showed (same pattern as `setVip`). */
  acknowledgeLiveSubscription: boolean;
  acknowledgedItems: string[];
}

interface VipModalProps {
  target: VipTarget | null;
  onClose: () => void;
  /** Calls `setVip`. May throw (the error is mapped to PT-BR here). */
  onSet: (target: VipTarget, input: VipSetInput) => Promise<void>;
  onUnset: (target: VipTarget, input: VipUnsetInput) => Promise<void>;
  /** Figures for the warning of a list row (fetched by the container), when the snapshot has none. */
  liveFallback?: LiveSubscriptionInfo | null;
  /** `loading`/`failed` of that fetch; absent = ready. The acceptance stays off until the list is on screen. */
  liveStatus?: LiveFiguresStatus;
}

function LiveWarning({ variant, activatesPlan, live, status, notice, accepted, onAccept, disabled }: { variant: "detach" | "sale"; activatesPlan: string | null; live: LiveSubscriptionInfo | null; status: LiveFiguresStatus; notice: string | null; accepted: boolean; onAccept: (v: boolean) => void; disabled: boolean }) {
  const lines = live ? liveSubscriptionLines(live) : [];
  return (
    <div role="alert" className="space-y-3 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
      <p className="flex gap-2">
        <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-semantic-warning" />
        <span>{variant === "sale" ? liveSaleWarning(activatesPlan) : LIVE_SUBSCRIPTION_WARNING}</span>
      </p>
      {notice && <p className="font-medium">{notice}</p>}
      {!live && status === "loading" && <p role="status" className="text-text-secondary">Carregando itens…</p>}
      {!live && status === "failed" && <p className="text-semantic-error">Não foi possível carregar os itens da cobrança. Feche e tente de novo.</p>}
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
      <Checkbox checked={accepted && !!live} onChange={(e) => onAccept(e.target.checked)} disabled={disabled || !live} label={variant === "sale" ? LIVE_SALE_ACCEPT : LIVE_SUBSCRIPTION_ACCEPT} />
    </div>
  );
}

function Form({ target, onClose, onSet, onUnset, onPending, liveFallback, liveStatus = "ready" }: Omit<VipModalProps, "target"> & { target: VipTarget; onPending: (p: boolean) => void }) {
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
  const [notice, setNotice] = useState<string | null>(null);
  const live = raceLive ?? target.live ?? liveFallback ?? null;
  // A row that said "live" but whose figures loaded as "no live billing anymore" has nothing to accept.
  const [activatesPlan, setActivatesPlan] = useState<string | null>(null);
  const needsAck = (raceLive !== undefined || (target.liveSubscription && !(liveStatus === "ready" && live === null)));
  // The acceptance is bound to the list on screen: nothing to accept (or to confirm) until the items are shown.
  const waitingItems = needsAck && live === null;
  // The tick is for the list that was on screen: if the items change (live query), ask again.
  const itemsKey = live ? acknowledgedItemKeys(live.items).join("|") : "";
  useEffect(() => {
    setAccepted(false);
  }, [itemsKey]);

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
    if (needsAck && (!accepted || live === null)) return;
    setPending(true);
    setError(null);
    try {
      const clean = reason.replace(/\s+/g, " ").trim();
      const ackItems = needsAck && live ? acknowledgedItemKeys(live.items) : [];
      if (unset) await onUnset(target, { reason: clean, plan, trialDays: days, acknowledgeLiveSubscription: needsAck && accepted, acknowledgedItems: ackItems });
      else await onSet(target, { reason: clean, acknowledgeLiveSubscription: needsAck && accepted, acknowledgedItems: ackItems });
      onClose();
    } catch (err) {
      if (isLiveSubscriptionError(err)) {
        // Race: a subscription appeared after the screen loaded. Show the same warning; the admin must accept it.
        // If the items changed under an acceptance, say so: the list on screen is the new one and must be accepted again.
        setRaceLive(liveInfoOf(err));
        setActivatesPlan(unset ? activatesPlanOf(err) : null);
        setAccepted(false);
        setNotice(isLiveChangedError(err) ? LIVE_CHANGED_NOTICE : null);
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

      {needsAck && <LiveWarning variant={unset ? "sale" : "detach"} activatesPlan={activatesPlan} live={live} status={liveStatus} notice={notice} accepted={accepted} onAccept={setAccepted} disabled={pending} />}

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
        <Button type="submit" size="lg" loading={pending} disabled={stale || waitingItems || (needsAck && !accepted)}>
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
