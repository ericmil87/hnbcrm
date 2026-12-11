import { useState } from "react";
import type { FormEvent } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { VIP_REASON_MAX, isStaleVipError, vipErrorMessage } from "@/lib/adminVip";

export interface ProviderCancelTarget {
  organizationId: Id<"organizations">;
  name: string;
}

interface ProviderCancelModalProps {
  target: ProviderCancelTarget | null;
  onClose: () => void;
  /** Calls `confirmProviderCancelled`. May throw (mapped to PT-BR here). */
  onConfirm: (target: ProviderCancelTarget, note: string) => Promise<void>;
}

function Form({ target, onClose, onConfirm, onPending }: Omit<ProviderCancelModalProps, "target"> & { target: ProviderCancelTarget; onPending: (p: boolean) => void }) {
  const [note, setNote] = useState("");
  const [pending, setPendingState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const setPending = (p: boolean) => {
    setPendingState(p);
    onPending(p);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || stale) return;
    setPending(true);
    setError(null);
    try {
      await onConfirm(target, note.replace(/\s+/g, " ").trim());
      onClose();
    } catch (err) {
      setError(vipErrorMessage(err, "Não foi possível registrar o cancelamento."));
      if (isStaleVipError(err)) setStale(true);
      setPending(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <p className="text-sm text-text-secondary">
        Empresa: <span className="font-medium text-text-primary">{target.name}</span>
      </p>
      <p className="text-sm text-text-secondary">
        Isto é uma declaração sua: o sistema não consulta o Asaas para conferir. Confirme só depois de cancelar, no Asaas, cada item da lista. O lembrete "Falta cancelar no Asaas" some e o registro fica no histórico da plataforma.
      </p>
      <Textarea
        label="Nota (opcional)"
        hint="Por exemplo, quando cancelou ou se estornou alguma cobrança. Fica só no registro interno."
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={VIP_REASON_MAX}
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
        <Button type="submit" size="lg" loading={pending} disabled={stale}>
          Já cancelei
        </Button>
      </div>
    </form>
  );
}

/** Small "Já cancelei" dialog (no Convex: the container owns the mutation). Close is blocked while it runs. */
export function ProviderCancelModal(props: ProviderCancelModalProps) {
  const { target, onClose } = props;
  const [pending, setPending] = useState(false);
  const close = () => {
    if (!pending) onClose();
  };
  return (
    <Modal open={target !== null} onClose={close} title="Já cancelei no Asaas">
      {target && <Form key={target.organizationId} {...props} target={target} onPending={setPending} />}
    </Modal>
  );
}
