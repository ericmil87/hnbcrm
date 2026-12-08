import { useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { ClosureImpact, ClosureRunStatus, closureNeedsQueue, type ClosurePreviewState } from "@/components/agenda/views/ClosureImpact";
import type { ClosureApi, ClosureScope } from "@/components/agenda/views/useResourceClosure";
import { Button } from "@/components/ui/Button";
import { fillVocab } from "@/lib/agendaCopy";
import { isSituationChanged, reopenNotice, type ClosureResult, type ClosureRunLike } from "@/lib/agendaClosure";
import { removalSummary, stillCoveredNote, type ClosureRow } from "@/lib/agendaClosures";
import { isPeriodPast } from "@/lib/agendaExceptions";
import { EXCEPTIONS_COPY } from "@/lib/agendaExceptionsCopy";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";
import { mutationErrorMessage } from "@/lib/errors";
import type { ResourceKind } from "@/lib/agendaTypes";

const t = EXCEPTIONS_COPY.removal;

export type RemoveExceptionApi = Pick<ClosureApi, "previewReopen" | "reopen">;

export interface RemoveExceptionFlowProps {
  api: RemoveExceptionApi;
  row: ClosureRow;
  /** Todas as linhas da lista (para avisar que a agenda inteira continua fechada no dia). */
  rows: readonly ClosureRow[];
  tz: string;
  /** Tipo do recurso da linha (sala e equipamento realocam sozinhos); `null` = tipo ou agenda inteira. */
  resourceKind: ResourceKind | null;
  /** A leitura das exceções foi cortada: pode haver mais linhas do mesmo tipo no dia. */
  listCapped?: boolean;
  run: ClosureRunLike | null | undefined;
  onRunId: (runId: string | null) => void;
  onClose: () => void;
  onOpenPending: () => void;
}

/** O escopo que `removeResourceClosure` recebe: o `kind` da linha, nunca o padrão `closed` por engano. */
export function removalScope(row: ClosureRow): ClosureScope {
  return {
    ...(row.resourceId ? { resourceId: row.resourceId } : row.resourceKind ? { resourceKind: row.resourceKind } : {}),
    fromLocalDate: row.localDate,
    toLocalDate: row.localDate,
    kind: row.kind,
  };
}

/**
 * Remover uma exceção: prévia ao abrir (para `extra` e `custom` com agendamento dentro, a remoção pode deixar
 * horários sem lugar), confirmação com `expectedAffected` e `acceptAffected`, "a situação mudou" refaz a prévia,
 * e `reason` do servidor (`covered_by_org_closure`, `nothing_to_reopen`) vira aviso no lugar do "removida".
 */
export function RemoveExceptionFlow({ api, row, rows, tz, resourceKind, listCapped, run, onRunId, onClose, onOpenPending }: RemoveExceptionFlowProps) {
  const [raw, setRaw] = useState<ClosurePreviewState>({ status: "loading" });
  const [stale, setStale] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [committed, setCommitted] = useState<ClosureResult | null>(null);
  const seq = useRef(0);
  const [retry, setRetry] = useState(0);

  const loadPreview = async () => {
    const mine = ++seq.current;
    setRaw({ status: "loading" });
    try {
      const result = await api.previewReopen(removalScope(row));
      if (mine === seq.current) setRaw({ status: "ready", result });
    } catch (e) {
      if (mine === seq.current) setRaw({ status: "error", message: isPeriodPast(e) ? t.past : mutationErrorMessage(e, t.failed) });
    }
  };

  // Prévia ao abrir (a folha monta só aberta) e ao tentar de novo.
  useEffect(() => {
    void loadPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a linha não muda enquanto a folha está aberta
  }, [retry]);

  const ready = raw.status === "ready" ? raw.result : null;

  const confirm = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.reopen(removalScope(row), { expectedAffected: ready.affected, acceptAffected: ready.affected > 0 });
      setCommitted(result);
      onRunId(result.runId ?? null);
      if (!result.reason) toast.success(t.done);
    } catch (e) {
      if (isSituationChanged(e)) {
        setStale(true);
        void loadPreview();
      } else {
        setSubmitError(isPeriodPast(e) ? t.past : mutationErrorMessage(e, t.failed));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const line = fillVocab(t.line, { tipo: row.mode, escopo: row.scope, data: row.dateLabel });
  const withHours = row.intervals ? `${line} · ${row.intervals}` : line;
  const covered = stillCoveredNote(row, rows);
  const summary = removalSummary(row);

  if (committed) {
    const notice = reopenNotice(committed.reason);
    const needsQueue = closureNeedsQueue(committed, run);
    return (
      <div className="space-y-4">
        <div>
          <p className="text-sm font-medium text-text-primary">{summary ? line : withHours}</p>
          {summary && <p className="text-sm text-text-primary">{summary}</p>}
        </div>
        {notice ? (
          <p role="status" className="text-sm text-semantic-warning">
            {notice}
          </p>
        ) : committed.runId ? (
          <ClosureRunStatus committed={committed} run={run} immediateText={null} />
        ) : (
          <p role="status" className="text-sm text-text-primary">
            {t.done}
          </p>
        )}
        {covered && !notice && <p className="text-sm text-text-secondary">{covered}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" size="lg" onClick={onClose} className="sm:w-auto">
            {VIEWS_COPY.closure.run.close}
          </Button>
          {needsQueue && (
            <Button size="lg" onClick={onOpenPending} className="sm:w-auto">
              {VIEWS_COPY.closure.run.openQueue}
            </Button>
          )}
        </div>
      </div>
    );
  }

  const label = !ready || ready.affected === 0 ? t.confirm.plain : t.confirm.anyway;
  return (
    <div className="space-y-4">
      <div>
          <p className="text-sm font-medium text-text-primary">{summary ? line : withHours}</p>
          {summary && <p className="text-sm text-text-primary">{summary}</p>}
        </div>
      <p className="flex items-start gap-2 rounded-card bg-surface-sunken px-3 py-2 text-sm text-text-secondary">
        <Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        {t.assurance}
      </p>
      {covered && <p className="text-sm text-text-secondary">{covered}</p>}
      {listCapped && <p className="text-sm text-text-secondary">{t.capped}</p>}
      <ClosureImpact
        preview={raw}
        stale={stale}
        tz={tz}
        resourceName={row.scope}
        kind={resourceKind}
        org={row.scopeType === "org"}
        reopen
        noneText={t.noneAffected}
        onRetry={() => setRetry((n) => n + 1)}
      />
      {submitError && (
        <p role="alert" className="text-sm text-semantic-error">
          {submitError}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" size="lg" onClick={onClose} disabled={submitting} className="sm:w-auto">
          {EXCEPTIONS_COPY.sheet.back}
        </Button>
        <Button variant="danger" size="lg" onClick={() => void confirm()} disabled={!ready || submitting} loading={submitting} className="sm:w-auto">
          {submitting ? t.confirm.sending : label}
        </Button>
      </div>
    </div>
  );
}
