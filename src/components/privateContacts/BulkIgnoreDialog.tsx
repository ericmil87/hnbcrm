import { useEffect, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  PRIVATE_CONTACTS_COPY,
  bulkCutText,
  bulkIgnoreModel,
  bulkIgnoreResultText,
  bulkIgnoreSummary,
  type BulkIgnoreModel,
  type IgnorePreview,
} from "@/lib/privateContactsUi";
import { OutOfCrmIcon } from "./outOfCrmIcon";

interface BulkIgnoreDialogViewProps {
  open: boolean;
  onClose: () => void;
  /** `undefined` = ainda verificando as conversas. */
  model: BulkIgnoreModel | undefined;
  /** Aviso de seleção cortada no teto. */
  cutNotice?: string | null;
  onConfirm: () => void;
  busy?: boolean;
  /** "Tirando 3 de 12…" durante o laço. */
  progress?: string | null;
}

/** Confirmação ÚNICA do lote: resumo, avisos, quem fica de fora e o aceite. Apresentacional. */
export function BulkIgnoreDialogView(props: BulkIgnoreDialogViewProps) {
  const { open, onClose, model, busy } = props;
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title={model?.title ?? PRIVATE_CONTACTS_COPY.bulkTitle}>
      <BulkIgnoreBody {...props} />
    </Modal>
  );
}

function BulkIgnoreBody({ onClose, model, cutNotice, onConfirm, busy, progress }: Omit<BulkIgnoreDialogViewProps, "open">) {
  const [ack, setAck] = useState(false);
  return (
    <>
      {!model ? (
        <div role="status" aria-busy="true" className="space-y-2">
          <span className="sr-only">{PRIVATE_CONTACTS_COPY.dialogLoading}</span>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      ) : (
        <div className="space-y-4">
          {model.bullets.length > 0 && (
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-text-secondary">
              {model.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
          {model.warnings.length > 0 && (
            <ul className="space-y-2" aria-label="Avisos">
              {model.warnings.map((w) => (
                <li
                  key={w}
                  className="flex items-start gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary"
                >
                  <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0 text-semantic-warning" />
                  <span className="min-w-0">{w}</span>
                </li>
              ))}
            </ul>
          )}
          {(model.skipped.length > 0 || cutNotice) && (
            <div className="rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
              <p className="font-medium text-text-primary">{model.canConfirm ? "Ficam de fora" : "Nada para tirar"}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {model.skipped.map((t) => (
                  <li key={t}>{t}</li>
                ))}
                {cutNotice && <li>{cutNotice}</li>}
              </ul>
            </div>
          )}
          {model.canConfirm && (
            <Checkbox
              id="bulk-ignore-ack"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
              label={PRIVATE_CONTACTS_COPY.ackLabel}
              containerClassName="min-h-11 items-center"
              disabled={busy}
            />
          )}
        </div>
      )}
      {progress && (
        <p role="status" className="mt-3 text-sm text-text-secondary">
          {progress}
        </p>
      )}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={onClose} disabled={busy} className="w-full sm:w-auto">
          {model?.canConfirm ? PRIVATE_CONTACTS_COPY.cancelLabel : PRIVATE_CONTACTS_COPY.closeLabel}
        </Button>
        {model?.canConfirm && (
          <Button type="button" variant="danger" onClick={onConfirm} disabled={!ack} loading={busy} className="w-full sm:w-auto">
            <OutOfCrmIcon size={16} aria-hidden />
            {model.confirmLabel}
          </Button>
        )}
      </div>
    </>
  );
}

interface BulkIgnoreDialogProps {
  organizationId: Id<"organizations">;
  /** Conversas 1:1 de WhatsApp selecionadas, já cortadas no teto. Vazio/`null` = fechado. */
  conversationIds: readonly string[] | null;
  /** Quantas ficaram de fora pelo teto. */
  cut?: number;
  onClose: () => void;
  /** Terminou o laço (com ou sem falhas): a seleção sai. */
  onDone: () => void;
}

const PREVIEW_BATCH = 5;

/**
 * Lote simples: `previewIgnore` de cada conversa (em grupos de 5) alimenta UMA confirmação; depois
 * `setChatIgnored` roda em sequência e o toast diz quantas deram certo e quantas falharam.
 */
export function BulkIgnoreDialog({ organizationId, conversationIds, cut = 0, onClose, onDone }: BulkIgnoreDialogProps) {
  const convex = useConvex();
  const setChatIgnored = useMutation(api.ignoredChats.setChatIgnored);
  const [previews, setPreviews] = useState<(IgnorePreview | null)[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const ids = conversationIds && conversationIds.length > 0 ? conversationIds : null;
  const key = ids?.join(",") ?? "";

  useEffect(() => {
    if (!ids) {
      setPreviews(undefined);
      return;
    }
    let cancelled = false;
    setPreviews(undefined);
    void (async () => {
      const out: (IgnorePreview | null)[] = [];
      for (let i = 0; i < ids.length; i += PREVIEW_BATCH) {
        const part = await Promise.all(
          ids.slice(i, i + PREVIEW_BATCH).map((id) =>
            convex
              .query(api.ignoredChats.previewIgnore, { organizationId, conversationId: id as Id<"conversations"> })
              .catch(() => null)
          )
        );
        if (cancelled) return;
        out.push(...part);
      }
      if (!cancelled) setPreviews(out);
    })();
    return () => {
      cancelled = true;
    };
    // `key` resume `ids`: a seleção só muda de identidade a cada render do pai.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, organizationId, convex]);

  const model = previews ? bulkIgnoreModel(bulkIgnoreSummary(previews)) : undefined;

  const confirm = async () => {
    if (!ids || !previews || busy) return;
    const eligible = ids.filter((_, i) => {
      const p = previews[i];
      return !!p && p.allowed && !p.alreadyIgnored;
    });
    setBusy(true);
    let ok = 0;
    let failed = 0;
    for (const id of eligible) {
      setProgress(`Tirando ${ok + failed + 1} de ${eligible.length}…`);
      try {
        await setChatIgnored({ organizationId, conversationId: id as Id<"conversations">, ack: true });
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setBusy(false);
    setProgress(null);
    if (ok === 0) toast.error(bulkIgnoreResultText(0, failed));
    else if (failed > 0) toast.warning(bulkIgnoreResultText(ok, failed));
    else toast.success(bulkIgnoreResultText(ok, 0));
    onDone();
  };

  return (
    <BulkIgnoreDialogView
      open={ids !== null}
      onClose={onClose}
      model={model}
      cutNotice={bulkCutText(cut)}
      onConfirm={() => void confirm()}
      busy={busy}
      progress={progress}
    />
  );
}
