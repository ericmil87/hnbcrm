import { useRef, useState } from "react";
import { Lock } from "lucide-react";
import { ClosureImpact, ClosureRunStatus, closureNeedsQueue, type ClosurePreviewState } from "@/components/agenda/views/ClosureImpact";
import type { ClosureApi } from "@/components/agenda/views/useResourceClosure";
import { Button } from "@/components/ui/Button";
import { closureDoneText, isSituationChanged, summarizePreview, type ClosureResult, type ClosureRunLike } from "@/lib/agendaClosure";
import {
  commitLabel,
  draftScope,
  exceptionWarnings,
  impactName,
  initialDraft,
  reviewSummary,
  scopeKey,
  targetName,
  targetResourceKind,
  validateDraft,
  withKind,
  type DraftErrors,
  type ExceptionAccess,
  type ExceptionDraft,
} from "@/lib/agendaExceptions";
import type { ClosureRow } from "@/lib/agendaClosures";
import { EXCEPTIONS_COPY } from "@/lib/agendaExceptionsCopy";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";
import { mutationErrorMessage } from "@/lib/errors";
import { ExceptionFormView, type ExceptionResourceOption } from "./ExceptionFormView";

const t = EXCEPTIONS_COPY.review;

export type ExceptionApi = Pick<ClosureApi, "previewClose" | "close">;

export interface ExceptionFlowProps {
  api: ExceptionApi;
  tz: string;
  /** Hoje na org (AAAA-MM-DD): ponto de partida das datas e limite do passado. */
  today: string;
  resources: readonly ExceptionResourceOption[];
  access: ExceptionAccess;
  /** Exceções já programadas (para avisar de data e escopo repetidos). */
  rows?: readonly ClosureRow[];
  /** Andamento do lote (`getClosureRun`) do `runId` informado em `onRunId`; `undefined` = carregando. */
  run: ClosureRunLike | null | undefined;
  onRunId: (runId: string | null) => void;
  onClose: () => void;
  onOpenPending: () => void;
}

type Step = "form" | "review" | "done";
type Raw = { status: "loading" } | { status: "error"; message: string; key: string } | { status: "ready"; result: ClosureResult; key: string };

/**
 * Fluxo "Nova exceção": formulário, depois SEMPRE prévia e confirmação. A prévia (`previewResourceClosure`)
 * diz quantos agendamentos são afetados e o que acontece com cada um; o commit manda `expectedAffected` com a
 * contagem vista (e `acceptAffected` quando há afetados). "A situação mudou" refaz a prévia e pede nova
 * conferência. Sem mensagem ao cliente. Sem Convex aqui: a `api` vem de fora (`useClosureApi`).
 */
export function ExceptionFlow({ api, tz, today, resources, access, rows = [], run, onRunId, onClose, onOpenPending }: ExceptionFlowProps) {
  const [draft, setDraft] = useState<ExceptionDraft>(() => initialDraft(today));
  const [step, setStep] = useState<Step>("form");
  const [errors, setErrors] = useState<DraftErrors>({});
  const [raw, setRaw] = useState<Raw>({ status: "loading" });
  const [stale, setStale] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [committed, setCommitted] = useState<ClosureResult | null>(null);
  const seq = useRef(0);

  const scope = draftScope(draft, today, access);
  const key = scope ? scopeKey(scope) : null;

  const loadPreview = async () => {
    if (!scope || !key) return;
    const mine = ++seq.current;
    setRaw({ status: "loading" });
    try {
      const result = await api.previewClose(scope);
      if (mine === seq.current) setRaw({ status: "ready", result, key });
    } catch (e) {
      if (mine === seq.current) setRaw({ status: "error", message: mutationErrorMessage(e, t.previewFailed), key });
    }
  };

  const goReview = () => {
    const found = validateDraft(draft, today, access);
    setErrors(found);
    if (Object.keys(found).length > 0 || !scope) return;
    setStale(false);
    setSubmitError(null);
    setStep("review");
    void loadPreview();
  };

  const backToForm = () => {
    seq.current++;
    setStep("form");
    setStale(false);
    setSubmitError(null);
  };

  const preview: ClosurePreviewState = raw.status !== "loading" && raw.key !== key ? { status: "loading" } : raw;
  const ready = preview.status === "ready" ? preview.result : null;
  const warnings = exceptionWarnings(draft, rows, resources);
  const name = impactName(targetName(draft, resources), draft.target);
  const impactKind = targetResourceKind(draft, resources);
  const summary = ready ? summarizePreview(ready, { resourceName: name, kind: impactKind, org: draft.target === "org" }) : null;

  const confirm = async () => {
    if (!scope || !ready || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    const affected = ready.affected;
    try {
      const result = await api.close(scope, {
        expectedAffected: affected,
        acceptAffected: affected > 0,
        ...(draft.reasonCode ? { reasonCode: draft.reasonCode } : {}),
        ...(draft.note.trim() ? { reason: draft.note.trim() } : {}),
      });
      setCommitted(result);
      setStep("done");
      onRunId(result.runId ?? null);
    } catch (e) {
      if (isSituationChanged(e)) {
        // A contagem mudou desde a prévia: nada foi gravado; refaz agora e pede para conferir de novo.
        setStale(true);
        void loadPreview();
      } else {
        setSubmitError(mutationErrorMessage(e, t.failed));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (step === "form") {
    return (
      <ExceptionFormView
        draft={draft}
        onChange={setDraft}
        onKindChange={(kind) => setDraft((d) => withKind(d, kind, access))}
        access={access}
        resources={resources}
        errors={errors}
        warnings={warnings}
        onContinue={goReview}
        onCancel={onClose}
      />
    );
  }

  if (step === "done" && committed) {
    const needsQueue = closureNeedsQueue(committed, run);
    const immediate = !committed.runId ? (committed.affected === 0 ? EXCEPTIONS_COPY.review.noneAffected : closureDoneText(committed.reallocated, committed.conflicts)) : null;
    return (
      <div className="space-y-4">
        {/* Confirmação na própria folha (um toast aqui cobria o "Fechar" no celular). */}
        <p role="status" className="text-sm font-semibold text-text-primary">{t.done}</p>
        <p className="text-sm text-text-secondary">{reviewSummary(draft, resources)}</p>
        <ClosureRunStatus committed={committed} run={run} immediateText={immediate} />
        <p className="flex items-start gap-2 rounded-card bg-surface-sunken px-3 py-2 text-sm text-text-secondary">
          <Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          {t.noMessage}
        </p>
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

  const label = summary ? commitLabel(summary) : t.confirm.plain;
  return (
    <div className="space-y-4">
      <p className="text-sm font-medium text-text-primary">{reviewSummary(draft, resources)}</p>
      <p className="flex items-start gap-2 rounded-card bg-surface-sunken px-3 py-2 text-sm text-text-secondary">
        <Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        {t.noMessage}
      </p>
      {warnings.length > 0 && (
        <ul role="status" className="space-y-1 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2 text-sm text-text-primary">
          {warnings.map((w) => (
            <li key={`warning:${w}`}>{w}</li>
          ))}
        </ul>
      )}
      <ClosureImpact
        preview={preview}
        stale={stale}
        tz={tz}
        resourceName={name}
        kind={impactKind}
        org={draft.target === "org"}
        noneText={t.noneAffected}
        onRetry={() => void loadPreview()}
      />
      {submitError && (
        <p role="alert" className="text-sm text-semantic-error">
          {submitError}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" size="lg" onClick={backToForm} disabled={submitting} className="sm:w-auto">
          {t.change}
        </Button>
        <Button size="lg" onClick={() => void confirm()} disabled={!ready || submitting} loading={submitting} className="sm:w-auto">
          {submitting ? t.confirm.sending : label}
        </Button>
      </div>
    </div>
  );
}
