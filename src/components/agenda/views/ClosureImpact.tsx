import { AlertTriangle, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { fillVocab } from "@/lib/agendaCopy";
import { lineOutcomeText, reopenNotice, runView, summarizePreview, type ClosureResult, type ClosureRunLike } from "@/lib/agendaClosure";
import type { ResourceKind } from "@/lib/agendaTypes";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";
import { zonedTimeLabel } from "@/lib/agendaZone";
import { cn } from "@/lib/utils";
import { VOCAB } from "@/lib/vocab";

const t = VIEWS_COPY.closure;

export type ClosurePreviewState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; result: ClosureResult };

export interface ClosureImpactProps {
  preview: ClosurePreviewState;
  /** O servidor recusou porque a situação mudou: a prévia foi refeita e precisa ser conferida de novo. */
  stale: boolean;
  tz: string;
  /** Nome na frase de abertura ("N horários marcados em {nome}"). */
  resourceName: string;
  kind: ResourceKind | null;
  /** Agenda inteira (sem recurso). */
  org?: boolean;
  /** Reabrir/remover: o `reason` do servidor vira aviso e a frase sem afetados muda. */
  reopen?: boolean;
  /** Frase quando ninguém é afetado (padrão: a de fechar). */
  noneText?: string;
  onRetry: () => void;
}

/**
 * Prévia do impacto de fechar, reabrir ou mudar o horário de um recurso: contagens, frases e uma linha por
 * agendamento com o que acontece com ele. Compartilhada pela folha "Fechar hoje" e pela folha de exceções
 * (Configurações › Feriados e fechamentos). Apresentacional.
 */
export function ClosureImpact(p: ClosureImpactProps) {
  const ready = p.preview.status === "ready" ? p.preview.result : null;
  const summary = ready ? summarizePreview(ready, { resourceName: p.resourceName, kind: p.kind, org: p.org }) : null;
  const notice = p.reopen && ready ? reopenNotice(ready.reason) : null;
  const lines = ready ? ready.items.filter((i) => i.outcome !== "unknown") : [];
  return (
    <section aria-label={t.previewTitle} aria-live="polite" className="space-y-2">
      <h3 className="text-sm font-semibold text-text-primary">{t.previewTitle}</h3>
      {p.stale && (
        <p role="status" className="flex items-center gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2 text-sm text-text-primary">
          <TriangleAlert size={16} className="shrink-0 text-semantic-warning" aria-hidden="true" />
          {t.stale}
        </p>
      )}
      {p.preview.status === "loading" && (
        <div role="status" aria-label={t.loading} className="space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {p.preview.status === "error" && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-semantic-error">{p.preview.message}</p>
          <Button size="sm" variant="secondary" onClick={p.onRetry}>
            {t.retry}
          </Button>
        </div>
      )}
      {ready && summary && (
        <>
          {notice ? (
            <p className="text-sm text-text-primary">{notice}</p>
          ) : summary.none ? (
            <p className="text-sm text-text-primary">{p.noneText ?? (p.reopen ? t.reopen.assurance : VOCAB.scheduling.closeImpactNone)}</p>
          ) : (
            <ul className="space-y-1 text-sm text-text-primary">
              {summary.sentences.map((s, i) => (
                <li key={`sentence:${i}`} className={cn(i === 0 && "font-medium")}>
                  {s}
                </li>
              ))}
            </ul>
          )}
          {lines.length > 0 && (
            <ul className="divide-y divide-border-subtle rounded-card border border-border-subtle" aria-label={t.previewTitle}>
              {lines.map((it) => (
                <li key={`line:${it.appointmentId}`} className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm">
                  <span className="w-12 shrink-0 font-semibold tabular-nums text-text-primary">{zonedTimeLabel(it.startTime, p.tz)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-text-primary">{it.contactName ?? it.serviceName}</span>
                    <span className="block truncate text-caption text-text-secondary">{it.serviceName}</span>
                  </span>
                  <span className={cn("inline-flex shrink-0 items-center gap-1 text-caption font-medium", it.outcome === "conflict" ? "text-semantic-warning" : "text-text-secondary")}>
                    {it.outcome === "conflict" && <AlertTriangle size={12} aria-hidden="true" />}
                    {lineOutcomeText(it)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export interface ClosureRunStatusProps {
  /** Resultado do commit. */
  committed: Pick<ClosureResult, "runId">;
  /** Andamento do lote; `undefined` = carregando. */
  run: ClosureRunLike | null | undefined;
  /** Texto do fim sem lote (padrão: contagens do commit). */
  immediateText: string | null;
}

/** Andamento do lote (`getClosureRun`) ou resultado imediato do fechamento, com barra de progresso. */
export function ClosureRunStatus({ committed, run: runRow, immediateText }: ClosureRunStatusProps) {
  const run = committed.runId ? (runRow ? runView(runRow) : null) : null;
  const incomplete = run?.state === "incomplete";
  const running = run?.state === "running";
  return (
    <div role="status" aria-live="polite" className="space-y-2">
      <p className={cn("flex items-start gap-2 text-sm", incomplete ? "text-semantic-warning" : "text-text-primary")}>
        {incomplete && <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />}
        {run ? run.text : (immediateText ?? fillVocab(t.run.runningPartial, { done: 0 }))}
      </p>
      {running && run?.progress !== null && run?.progress !== undefined && (
        <div className="h-2 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(run.progress * 100)}>
          <div className="h-full bg-brand-600 transition-all" style={{ width: `${Math.round(run.progress * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

/** O lote terminou (ou o commit foi imediato) com gente na fila de pendências, ou não terminou por inteiro. */
export function closureNeedsQueue(committed: Pick<ClosureResult, "runId" | "conflicts">, run: ClosureRunLike | null | undefined): boolean {
  const view = committed.runId && run ? runView(run) : null;
  return view?.state === "incomplete" || committed.conflicts > 0 || (view?.state === "done" && (run?.conflicts ?? 0) + (run?.failed ?? 0) > 0);
}
