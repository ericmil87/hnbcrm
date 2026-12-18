import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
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
  /** Muda a cada nova leitura das prévias: o aceite volta desmarcado. */
  bodyKey?: string | number;
}

/** Confirmação ÚNICA do lote: resumo, avisos, quem fica de fora e o aceite. Apresentacional. */
export function BulkIgnoreDialogView(props: BulkIgnoreDialogViewProps) {
  const { open, onClose, model, busy } = props;
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title={model?.title ?? PRIVATE_CONTACTS_COPY.bulkTitle}>
      <BulkIgnoreBody key={props.bodyKey} {...props} />
    </Modal>
  );
}

function BulkIgnoreBody({ onClose, model, cutNotice, onConfirm, busy, progress }: Omit<BulkIgnoreDialogViewProps, "open" | "bodyKey">) {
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
            <ul className="space-y-2" aria-label={tr`Avisos`}>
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
              <p className="font-medium text-text-primary">{model.canConfirm ? <Trans>Ficam de fora</Trans> : <Trans>Nada para tirar</Trans>}</p>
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
          {model?.canConfirm ? PRIVATE_CONTACTS_COPY.cancelLabel : PRIVATE_CONTACTS_COPY.understood}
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
  open: boolean;
  /**
   * Conversas 1:1 de WhatsApp selecionadas, já cortadas no teto. Só é lida na abertura: o diálogo trabalha
   * numa cópia congelada, então a lista mudando por trás (conversa nova, filtro) não muda os alvos.
   */
  conversationIds: readonly string[];
  /** Quantas ficaram de fora pelo teto. */
  cut?: number;
  onClose: () => void;
  /** Terminou o laço com pelo menos uma conversa tirada (a seleção sai). */
  onDone: () => void;
}

const PREVIEW_BATCH = 5;

/**
 * Lote simples: `previewIgnore` de cada conversa (em grupos de 5) alimenta UMA confirmação; depois
 * `setChatIgnored` roda em sequência, sobre a lista congelada na confirmação, com o diálogo aberto e uma
 * linha de progresso até o fim; só então vem o toast com quantas deram certo e quantas falharam.
 */
export function BulkIgnoreDialog({ organizationId, open, conversationIds, cut = 0, onClose, onDone }: BulkIgnoreDialogProps) {
  const convex = useConvex();
  const convexRef = useRef(convex);
  convexRef.current = convex;
  const setChatIgnored = useMutation(api.ignoredChats.setChatIgnored);
  const [frozen, setFrozen] = useState<{ ids: string[]; cut: number } | null>(null);
  const [previews, setPreviews] = useState<(IgnorePreview | null)[] | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const runningRef = useRef(false);
  const idsRef = useRef(conversationIds);
  idsRef.current = conversationIds;
  const cutRef = useRef(cut);
  cutRef.current = cut;

  // Congela a seleção na abertura; ao fechar (fora do laço) solta.
  useEffect(() => {
    if (open) setFrozen((f) => f ?? { ids: [...idsRef.current], cut: cutRef.current });
    else if (!runningRef.current) {
      setFrozen(null);
      setPreviews(undefined);
    }
  }, [open]);

  const ids = frozen && frozen.ids.length > 0 ? frozen.ids : null;

  useEffect(() => {
    if (!ids || runningRef.current) return;
    let cancelled = false;
    setPreviews(undefined);
    void (async () => {
      const out: (IgnorePreview | null)[] = [];
      for (let i = 0; i < ids.length; i += PREVIEW_BATCH) {
        const part = await Promise.all(
          ids.slice(i, i + PREVIEW_BATCH).map((id) =>
            convexRef.current
              .query(api.ignoredChats.previewIgnore, { organizationId, conversationId: id as Id<"conversations"> })
              .catch(() => null)
          )
        );
        if (cancelled) return;
        out.push(...part);
      }
      if (!cancelled) {
        setPreviews(out);
        setVersion((v) => v + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Só a cópia congelada dispara a leitura (nunca a lista viva, nunca durante o laço).
  }, [ids, organizationId]);

  const model = previews ? bulkIgnoreModel(bulkIgnoreSummary(previews)) : undefined;

  const confirm = async () => {
    if (!ids || !previews || runningRef.current) return;
    // Congela os alvos antes do laço: nada do que acontece depois muda quem entra.
    const eligible = ids.filter((_, i) => {
      const p = previews[i];
      return !!p && p.allowed && !p.alreadyIgnored;
    });
    if (eligible.length === 0) return;
    runningRef.current = true;
    setBusy(true);
    let ok = 0;
    let failed = 0;
    for (const id of eligible) {
      const atual = ok + failed + 1;
      const total = eligible.length;
      setProgress(tr`Tirando ${atual} de ${total}…`);
      try {
        await setChatIgnored({ organizationId, conversationId: id as Id<"conversations">, ack: true });
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    if (ok === 0) toast.error(bulkIgnoreResultText(0, failed));
    else if (failed > 0) toast.warning(bulkIgnoreResultText(ok, failed));
    else toast.success(bulkIgnoreResultText(ok, 0));
    runningRef.current = false;
    setBusy(false);
    setProgress(null);
    setFrozen(null);
    setPreviews(undefined);
    onClose();
    if (ok > 0) onDone();
  };

  return (
    <BulkIgnoreDialogView
      open={open}
      onClose={onClose}
      model={model}
      cutNotice={bulkCutText(frozen?.cut ?? 0)}
      onConfirm={() => void confirm()}
      busy={busy}
      progress={progress}
      bodyKey={version}
    />
  );
}
