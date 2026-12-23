import { Trans } from "@lingui/react/macro";
import { useQuery } from "convex/react";
import { AlertTriangle } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { catalogPriceLabel } from "@/lib/catalogForm";
import { formatMoney } from "@/lib/format";

/**
 * Warns that the saved attendant texts quote prices of catalog items (the attendant uses the catalog price) and lists the
 * prices that could not be checked (the attendant does not repeat them). Nothing is erased. Mounted only with the catalog
 * module on.
 */
export function KnowledgePriceWarning({ agentMemberId }: { agentMemberId: Id<"teamMembers"> }) {
  const now = useRoundedNow(60_000);
  const result = useQuery(api.catalogKnowledge.listPriceConflicts, { agentMemberId, now });
  if (!result) return null;
  const { conflicts, unchecked } = result;
  if (conflicts.length === 0 && unchecked.length === 0) return null;
  const money = (cents: number) => formatMoney(cents / 100, result.currency, { fractionDigits: 2 });
  const origin = (source: "knowledge" | "persona") => (
    <p className="text-caption text-text-muted">
      {source === "persona" ? <Trans>Nas instruções do atendente</Trans> : <Trans>No conhecimento</Trans>}
    </p>
  );
  return (
    <div role="status" className="mt-3 space-y-3 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 p-3">
      {conflicts.length > 0 && (
        <section className="space-y-2">
          <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
            <AlertTriangle size={16} aria-hidden="true" className="shrink-0 text-semantic-warning" />
            <Trans>Há preços aqui que também estão no catálogo</Trans>
          </p>
          <p className="text-sm text-text-secondary">
            <Trans>Nestes trechos o atendente usa o preço do catálogo. Nada é apagado: ajuste o texto quando quiser.</Trans>
          </p>
          <ul className="space-y-2">
            {conflicts.map((conflict, index) => {
              const itemName = conflict.itemName;
              const written = money(conflict.textCents);
              const current = catalogPriceLabel(conflict, money);
              return (
                <li key={`${conflict.itemId}:${index}`} className="space-y-1 rounded-lg border border-border bg-surface-raised p-3">
                  <p className="break-words text-sm text-text-primary">{conflict.excerpt}</p>
                  {origin(conflict.source)}
                  <p className="text-sm tabular-nums text-text-secondary">
                    <Trans>
                      {itemName}: no texto {written}, no catálogo {current}
                    </Trans>
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {unchecked.length > 0 && (
        <section className="space-y-2">
          <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
            <AlertTriangle size={16} aria-hidden="true" className="shrink-0 text-semantic-warning" />
            <Trans>Parte dos preços não foi conferida com o catálogo</Trans>
          </p>
          <p className="text-sm text-text-secondary">
            <Trans>O atendente não vai repetir estes valores. Deixe no texto só os preços que não estão no catálogo.</Trans>
          </p>
          <ul className="space-y-2">
            {unchecked.map((value, index) => (
              <li key={index} className="space-y-1 rounded-lg border border-border bg-surface-raised p-3">
                <p className="break-words text-sm text-text-primary">{value.excerpt}</p>
                {origin(value.source)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {result.partial && (
        <p className="text-caption text-text-muted">
          <Trans>Pode haver outros trechos além destes.</Trans>
        </p>
      )}
    </div>
  );
}
