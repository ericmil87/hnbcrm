import { Lock } from "lucide-react";
import { SHEET_FOOTER } from "@/lib/agendaSheetClasses";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { FilterChips } from "@/components/ui/FilterChips";
import { Input } from "@/components/ui/Input";
import { fillVocab } from "@/lib/agendaCopy";
import {
  CLOSURE_REASONS,
  closureDoneText,
  confirmLabel,
  periodText,
  summarizePreview,
  type ClosureReasonCode,
  type ClosureResult,
  type ClosureRunLike,
} from "@/lib/agendaClosure";
import { CLOSURE_REASON_TEXT } from "@/lib/agendaGrid";
import type { ResourceKind } from "@/lib/agendaTypes";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";
import { ClosureImpact, ClosureRunStatus, closureNeedsQueue, type ClosurePreviewState } from "./ClosureImpact";

const t = VIEWS_COPY.closure;

export type { ClosurePreviewState };

export interface ResourceDaySheetViewProps {
  mode: "close" | "reopen";
  /** "Fechar um período": mostra De/Até. */
  period: boolean;
  resourceName: string;
  kind: ResourceKind | null;
  /** Escopo da agenda inteira (sem recurso). */
  org: boolean;
  tz: string;
  today: string;
  from: string;
  to: string;
  onDatesChange: (from: string, to: string) => void;
  dateError: string | null;
  reasonCode: ClosureReasonCode;
  onReasonChange: (code: ClosureReasonCode) => void;
  note: string;
  onNoteChange: (note: string) => void;
  preview: ClosurePreviewState;
  /** O servidor recusou porque a situação mudou: a prévia foi refeita e precisa ser conferida de novo. */
  stale: boolean;
  submitting: boolean;
  submitError: string | null;
  /** Resultado do commit (depois de confirmar). */
  committed: ClosureResult | null;
  /** Andamento do lote; `undefined` = carregando. Só quando o commit devolveu `runId`. */
  run: ClosureRunLike | null | undefined;
  onConfirm: () => void;
  onRetry: () => void;
  onClose: () => void;
  onOpenPending: () => void;
}

/**
 * Folha de fechar e reabrir recurso no dia. PRÉVIA obrigatória do impacto antes de confirmar, com o que acontece
 * com cada agendamento (muda para qual sala × fica sem lugar; profissional nunca é passado a outro sozinho),
 * aceite explícito no botão e, depois, andamento do lote. Apresentacional: o contêiner (`ResourceDaySheet`)
 * faz as chamadas. A prévia e o andamento vêm de `ClosureImpact`/`ClosureRunStatus` (também usados nas exceções
 * de Configurações).
 */
export function ResourceDaySheetView(p: ResourceDaySheetViewProps) {
  if (p.committed) return <Done {...p} committed={p.committed} />;
  const reopen = p.mode === "reopen";
  const ready = p.preview.status === "ready" ? p.preview.result : null;
  const summary = ready ? summarizePreview(ready, { resourceName: p.resourceName, kind: p.kind, org: p.org }) : null;
  const notice = reopen && ready ? ready.reason !== undefined : false;
  const canConfirm = !!ready && !p.dateError && !p.submitting && !notice;
  const when = periodText(p.from, p.to, p.today);
  const label = reopen ? `${t.confirm.reopen} em ${when}` : summary ? confirmLabel(summary, when) : `${t.confirm.plain} em ${when}`;

  return (
    <div className="space-y-4">
      <p className="flex items-start gap-2 rounded-card bg-surface-sunken px-3 py-2 text-sm text-text-secondary">
        <Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        {reopen ? t.reopen.assurance : t.assurance}
      </p>

      <p className="text-sm font-medium text-text-primary">{fillVocab(t.periodLine, { periodo: when })}</p>

      {p.period && (
        <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
          <Input type="date" label={t.from} value={p.from} onChange={(e) => p.onDatesChange(e.target.value, p.to < e.target.value ? e.target.value : p.to)} />
          <Input type="date" label={t.to} value={p.to} min={p.from} onChange={(e) => p.onDatesChange(p.from, e.target.value)} />
        </div>
      )}
      {p.dateError && (
        <p role="alert" className="text-sm text-semantic-error">
          {p.dateError}
        </p>
      )}

      {!reopen && (
        <div className="space-y-2">
          <p id="closure-reason-label" className="text-sm font-medium text-text-primary">
            {t.reasonLabel}
          </p>
          <FilterChips
            className="flex-wrap"
            ariaLabel={t.reasonLabel}
            chips={CLOSURE_REASONS.map((code) => ({ id: code, label: CLOSURE_REASON_TEXT[code], pressed: p.reasonCode === code }))}
            onToggle={(id) => p.onReasonChange(id as ClosureReasonCode)}
          />
          <Input label={t.noteLabel} value={p.note} maxLength={120} placeholder={t.notePlaceholder} onChange={(e) => p.onNoteChange(e.target.value)} />
        </div>
      )}

      <ClosureImpact
        preview={p.preview}
        stale={p.stale}
        tz={p.tz}
        resourceName={p.resourceName}
        kind={p.kind}
        org={p.org}
        reopen={reopen}
        onRetry={p.onRetry}
      />

      {p.submitError && (
        <p role="alert" className="text-sm text-semantic-error">
          {p.submitError}
        </p>
      )}

      <div className={cn(SHEET_FOOTER, "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")}>
        <Button variant="secondary" size="lg" onClick={p.onClose} disabled={p.submitting} className="sm:w-auto">
          {t.confirm.back}
        </Button>
        <Button size="lg" onClick={p.onConfirm} disabled={!canConfirm} loading={p.submitting} className="h-auto min-h-12 py-2 sm:w-auto">
          {p.submitting ? t.confirm.sending : label}
        </Button>
      </div>
    </div>
  );
}

function Done(p: ResourceDaySheetViewProps & { committed: ClosureResult }) {
  const reopen = p.mode === "reopen";
  const needsQueue = closureNeedsQueue(p.committed, p.run);
  const immediate =
    p.committed.pending === 0 && !p.committed.runId
      ? p.committed.affected === 0
        ? t.run.doneNone
        : closureDoneText(p.committed.reallocated, p.committed.conflicts)
      : null;
  return (
    <div className="space-y-4">
      {reopen ? (
        <div role="status" aria-live="polite">
          <p className="text-sm text-text-primary">{p.org ? t.reopen.doneOrg : p.kind === "room" ? t.reopen.doneFem : t.reopen.doneMasc}</p>
        </div>
      ) : (
        <ClosureRunStatus committed={p.committed} run={p.run} immediateText={immediate} />
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" size="lg" onClick={p.onClose} className="sm:w-auto">
          {t.run.close}
        </Button>
        {needsQueue && !reopen && (
          <Button size="lg" onClick={p.onOpenPending} className="sm:w-auto">
            {t.run.openQueue}
          </Button>
        )}
      </div>
    </div>
  );
}
