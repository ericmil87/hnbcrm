import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { AVAILABILITY_LABELS } from "@/lib/catalogForm";
import { shouldLoadNext } from "@/lib/catalogList";
import { formatCount, formatDateTime } from "@/lib/format";

type Entry = FunctionReturnType<typeof api.catalogAvailability.listAvailabilityHistoryPage>["page"][number];

const STEP = 10;
const MORE = 20;

function describe(entry: Entry): string[] {
  if (entry.kind === "confirm") return [t`Confirmou que continua igual`];
  const { from, to } = entry;
  const lines: string[] = [];
  if (to?.availability && from?.availability !== to.availability) {
    const after = AVAILABILITY_LABELS[to.availability];
    const before = from?.availability ? AVAILABILITY_LABELS[from.availability] : null;
    lines.push(before ? `${before} → ${after}` : after);
  }
  if (from?.quantity !== to?.quantity) {
    const before = from?.quantity === undefined ? t`sem controle` : formatCount(from.quantity);
    const after = to?.quantity === undefined ? t`sem controle` : formatCount(to.quantity);
    lines.push(t`Quantidade: ${before} → ${after}`);
  }
  if (from?.note !== to?.note) {
    const note = to?.note ?? "";
    lines.push(note ? t`Observação: ${note}` : t`Observação removida`);
  }
  return lines;
}

/** Who changed the availability, and when. Mount only while the section is open. */
export function ItemHistory({ itemId, timeZone }: { itemId: Id<"catalogItems">; timeZone: string }) {
  const [wanted, setWanted] = useState(STEP);
  const { results: entries, status, loadMore } = usePaginatedQuery(
    api.catalogAvailability.listAvailabilityHistoryPage,
    { itemId },
    { initialNumItems: STEP },
  );
  // A page may come short or empty with more to read: keep going until the wanted entries are here.
  const next = shouldLoadNext({ status, loaded: entries.length, wanted });
  useEffect(() => {
    if (next) loadMore(wanted - entries.length);
  }, [next, wanted, entries.length, loadMore]);

  if (entries.length === 0) {
    return status === "Exhausted" ? (
      <p className="text-sm text-text-muted"><Trans>Nenhuma mudança registrada ainda.</Trans></p>
    ) : (
      <Skeleton className="w-2/3" />
    );
  }
  return (
    <div className="space-y-3">
      <ol className="space-y-3">
        {entries.map((entry, index) => {
          const who = entry.actorName ?? (entry.actorType === "human" ? t`Pessoa da equipe` : t`Sistema`);
          return (
            <li key={`${entry.at}-${index}`} className="border-l-2 border-border pl-3 text-sm">
              {describe(entry).map((line) => (
                <p key={line} className="break-words tabular-nums text-text-primary">{line}</p>
              ))}
              <p className="text-xs tabular-nums text-text-muted">{who} · {formatDateTime(entry.at, { timeZone })}</p>
            </li>
          );
        })}
      </ol>
      {status !== "Exhausted" && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          loading={status === "LoadingMore" || next}
          onClick={() => setWanted(entries.length + MORE)}
        >
          <Trans>Ver mais antigas</Trans>
        </Button>
      )}
    </div>
  );
}
