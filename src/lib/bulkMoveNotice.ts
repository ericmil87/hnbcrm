import { t } from "@lingui/core/macro";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

export type BulkNotice = { tone: "success" | "info"; text: string };
type BulkMoveResult = FunctionReturnType<typeof api.leads.bulkMoveLeads>;

/** Aviso do "Mover" em lote no funil. Nada movido = aviso neutro com o motivo, nunca sucesso. */
export function bulkMoveNotice({ moved: n, skipped, skippedByReason: why }: BulkMoveResult): BulkNotice {
  if (n > 0) {
    const movedText = n === 1 ? t`${n} lead movido` : t`${n} leads movidos`;
    return { tone: "success", text: skipped > 0 ? t`${movedText}. Não movidos: ${skipped}` : movedText };
  }
  const reasons = [
    why.notAllowed > 0 ? t`o lead é de outra pessoa e você só altera os seus` : null,
    why.archived > 0 ? t`o lead está arquivado (restaure antes)` : null,
    why.sameStage > 0 ? t`o lead já está nesta etapa` : null,
    why.otherBoard > 0 ? t`o lead é de outro funil` : null,
    why.notFound > 0 ? t`o lead não está mais disponível` : null,
  ]
    .filter(Boolean)
    .join("; ");
  return { tone: "info", text: t`Nenhum lead foi movido: ${reasons}` };
}
