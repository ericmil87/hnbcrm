import { useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle } from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { formatDate, EMPTY } from "@/lib/format";
import { mutationErrorMessage } from "@/lib/errors";
import {
  EXTENSION_CAP_DAYS,
  REASON_MAX,
  allowedExtendDays,
  previewNewEnd,
  reasonError,
  type ExtendDays,
  EXTEND_DAYS_OPTIONS,
} from "@/lib/adminTrials";
import { cn } from "@/lib/utils";
import { ADMIN_TIME_ZONE } from "./adminUi";

const tz = { timeZone: ADMIN_TIME_ZONE };

export interface ExtendTarget {
  organizationId: Id<"organizations">;
  name: string;
  /** Effective end of the trial (ms) or `null`. */
  trialEnd: number | null;
  extensionRemainingDays: number;
  /** Extensions granted as shown when the dialog opened; the server refuses if another one happened meanwhile. */
  extensionCount: number;
  /** An expired trial (read-only) that the extension reopens. */
  reopening: boolean;
}

export interface ExtendOutcome {
  newEnd: number;
  reopened: boolean;
}

interface ExtendTrialModalProps {
  /** Snapshot taken when the dialog opened: `extensionCount` in it is what the server is asked to match. */
  target: ExtendTarget | null;
  /** Live data of the same organization (reactive query), or `null` when it is not in the list anymore. */
  live?: ExtendTarget | null;
  /** The admin acknowledged the live data: the page replaces the snapshot with it. */
  onRefresh?: () => void;
  /** Rounded "now" (display of the new end only; the server uses its own clock). */
  now: number;
  onClose: () => void;
  /** Calls the mutation. May throw (ConvexError: the message is shown as it came). */
  onConfirm: (input: { days: ExtendDays; reason: string; expectedCount: number }) => Promise<ExtendOutcome>;
  /** Success side effects (toast). */
  onDone?: (outcome: ExtendOutcome, target: ExtendTarget) => void;
}

function Form({ target, live, onRefresh, now, onClose, onConfirm, onDone, onPending }: Omit<ExtendTrialModalProps, "target"> & { target: ExtendTarget; onPending: (p: boolean) => void }) {
  const allowed = allowedExtendDays(target.extensionRemainingDays);
  const [picked, setDays] = useState<ExtendDays | null>(allowed.includes(7) ? 7 : (allowed[0] ?? null));
  // The cap is reactive data: if it shrank under the picked option (another extension happened), fall back to a valid one.
  const days = picked !== null && allowed.includes(picked) ? picked : allowed.includes(7) ? 7 : (allowed[0] ?? null);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [pending, setPendingState] = useState(false);
  const setPending = (p: boolean) => {
    setPendingState(p);
    onPending(p);
  };
  const [error, setError] = useState<string | null>(null);

  // Another extension was granted since the dialog opened (another screen or admin): never send on top of it silently.
  const diverged = live != null && live.extensionCount !== target.extensionCount;

  const fieldError = touched ? reasonError(reason) : null;
  const newEnd = days ? previewNewEnd(target.trialEnd, now, days) : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || diverged) return;
    setTouched(true);
    if (days === null || reasonError(reason) !== null) return;
    setPending(true);
    setError(null);
    try {
      const outcome = await onConfirm({ days, reason: reason.trim(), expectedCount: target.extensionCount });
      onDone?.(outcome, target);
      onClose();
    } catch (err) {
      setError(mutationErrorMessage(err, "Não foi possível estender o teste."));
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <p className="text-sm text-text-secondary">
        Empresa: <span className="font-medium text-text-primary">{target.name}</span>
      </p>

      <p className="text-sm text-text-secondary">
        Prorrogações até agora: <span className="font-medium tabular-nums text-text-primary">{diverged ? live.extensionCount : target.extensionCount}</span>
      </p>

      {diverged && (
        <div role="alert" className="space-y-2 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
          <p className="flex gap-2">
            <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-semantic-warning" />
            <span>Outra prorrogação foi concedida agora. Total: {live.extensionCount}. Confira o novo fim e o limite antes de estender de novo.</span>
          </p>
          <Button type="button" variant="secondary" size="md" onClick={onRefresh} disabled={pending}>
            Atualizar e continuar
          </Button>
        </div>
      )}

      {target.reopening && (
        <div role="note" className="flex gap-2 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
          <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-semantic-warning" />
          <p>
            O teste desta empresa já venceu. Estender reabre a conta num período novo de teste e a franquia de atendimentos da IA do teste recomeça do zero. As campanhas pausadas pelo vencimento continuam pausadas: a empresa precisa retomá-las.
          </p>
        </div>
      )}

      <fieldset disabled={pending} className="min-w-0">
        <legend className="mb-2 text-sm font-medium text-text-primary">Quantos dias a mais</legend>
        <div className="grid grid-cols-2 gap-2">
          {EXTEND_DAYS_OPTIONS.map((d) => {
            const ok = allowed.includes(d);
            return (
              <label key={d} className="relative block">
                <input type="radio" name="extend-days" value={d} checked={days === d} disabled={!ok} onChange={() => setDays(d)} className="peer sr-only" />
                <span
                  className={cn(
                    "flex min-h-11 flex-col items-center justify-center rounded-field border border-border-strong bg-surface-raised px-3 py-2 text-center",
                    "peer-checked:border-brand-500 peer-checked:bg-brand-500/10",
                    "peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface-base",
                    ok ? "cursor-pointer hover:border-brand-500" : "cursor-not-allowed opacity-50",
                  )}
                >
                  <span className="text-base font-semibold tabular-nums text-text-primary">{d} dias</span>
                  {!ok && <span className="text-caption text-text-muted">Passa do limite</span>}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <dl className="grid grid-cols-2 gap-3 rounded-field bg-surface-sunken p-3 text-sm">
        <div>
          <dt className="text-caption text-text-muted">Fim atual</dt>
          <dd className="tabular-nums text-text-primary">{target.trialEnd ? formatDate(target.trialEnd, tz) : EMPTY}</dd>
        </div>
        <div>
          <dt className="text-caption text-text-muted">Novo fim</dt>
          <dd className="font-semibold tabular-nums text-text-primary">{newEnd ? formatDate(newEnd, tz) : EMPTY}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-caption text-text-muted">Ainda cabem</dt>
          <dd className="tabular-nums text-text-primary">
            {target.extensionRemainingDays} {target.extensionRemainingDays === 1 ? "dia" : "dias"} de um limite de {EXTENSION_CAP_DAYS} por empresa
          </dd>
        </div>
      </dl>

      <Textarea
        label="Motivo"
        hint="Fica só no registro interno da plataforma. O cliente não vê."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onBlur={() => setTouched(true)}
        error={fieldError ?? undefined}
        maxLength={REASON_MAX}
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
          Cancelar
        </Button>
        <Button type="submit" size="lg" loading={pending} disabled={days === null || diverged}>
          {days ? `Estender em ${days} dias` : "Estender teste"}
        </Button>
      </div>
    </form>
  );
}

/** "Estender teste" dialog (no Convex: the caller owns the mutation). The form remounts per organization. */
export function ExtendTrialModal(props: ExtendTrialModalProps) {
  const { target, onClose } = props;
  const [pending, setPending] = useState(false);
  // Esc, the backdrop and the X do nothing while the mutation runs: a failure would have nowhere to show.
  const close = () => {
    if (!pending) onClose();
  };
  return (
    <Modal open={target !== null} onClose={close} title="Estender teste">
      {target && <Form key={target.organizationId} {...props} target={target} onPending={setPending} />}
    </Modal>
  );
}
