import { CalendarOff, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { canRemoveRow, removeAriaLabel, sourceLabel, type ClosureDayGroup, type ClosureRow } from "@/lib/agendaClosures";
import { EXCEPTIONS_COPY } from "@/lib/agendaExceptionsCopy";

const t = EXCEPTIONS_COPY;

export interface ExceptionsListViewProps {
  groups: readonly ClosureDayGroup[];
  access: { canEdit: boolean; canManage: boolean };
  onRemove: (row: ClosureRow) => void;
  /** A leitura foi cortada no teto do servidor. */
  capped?: boolean;
  cappedCount?: number;
}

/**
 * Exceções de hoje em diante, agrupadas por data: tipo, recurso (ou "Toda a agenda"/tipo), horários e motivo.
 * Motivo só aparece quando o servidor o entregou. "Remover" só para quem pode (`canRemoveRow`).
 */
export function ExceptionsListView({ groups, access, onRemove, capped, cappedCount }: ExceptionsListViewProps) {
  if (groups.length === 0) {
    return <EmptyState icon={CalendarOff} size="sm" title={t.empty.title} description={t.empty.hint} />;
  }
  return (
    <div className="space-y-4">
      <ul aria-label={t.listLabel} className="space-y-4">
        {groups.map((g) => (
          <li key={`day:${g.localDate}`}>
            <h3 className="mb-1 text-sm font-semibold tabular-nums text-text-primary">{g.dateLabel}</h3>
            <ul className="divide-y divide-border rounded-card border border-border-subtle">
              {g.rows.map((r) => {
                const origin = sourceLabel(r.source);
                return (
                  <li key={`exception:${r.id}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-text-primary">{r.scope}</p>
                      <p className="text-sm text-text-muted">
                        {r.intervals ? <span className="tabular-nums">{r.intervals}</span> : null}
                        {r.intervals && r.reason ? " · " : null}
                        {r.reason}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {origin && <Badge variant="default">{origin}</Badge>}
                      <Badge variant={r.kind === "closed" || r.kind === "block" ? "warning" : "info"}>{r.mode}</Badge>
                      {canRemoveRow(r, access) && (
                        <Button iconOnly size="sm" variant="ghost" aria-label={removeAriaLabel(r)} onClick={() => onRemove(r)}>
                          <Trash2 size={16} aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {capped && <p className="text-sm text-text-muted">{t.capped.replace("{n}", String(cappedCount ?? ""))}</p>}
    </div>
  );
}
