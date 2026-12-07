import { TriangleAlert } from "lucide-react";
import { VIEWS_COPY } from "@/lib/agendaViewsCopy";

/** Aviso discreto: a leitura de compromissos internos do período foi cortada pelo teto do servidor. */
export function InternalCutNotice({ rangeView = true }: { rangeView?: boolean }) {
  return (
    <p role="status" data-internal-cut="" className="flex shrink-0 items-start gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-1.5 text-sm text-text-primary">
      <TriangleAlert size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden="true" />
      {rangeView ? VIEWS_COPY.internalCut : VIEWS_COPY.internalCutDay}
    </p>
  );
}
