import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { usePaginatedQuery } from "convex/react";
import { ChevronRight, Flag } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { CatalogAccess } from "@/lib/catalogList";
import { catalogVocab, type ItemLabels } from "@/lib/catalogItemLabel";
import { formatCount } from "@/lib/format";

const READ = 50;

export interface FlaggedItem {
  itemId: Id<"catalogItems">;
  name: string;
  count: number;
}

/** Items with an open flag for this person to look at: the ones assigned to them and, for who edits everything, the queue. */
export function useFlaggedItems(organizationId: Id<"organizations">, access: Pick<CatalogAccess, "canWrite" | "canEditAll">) {
  const mine = usePaginatedQuery(api.catalogFlags.listOpenFlags, access.canWrite ? { organizationId, scope: "mine" } : "skip", { initialNumItems: READ });
  const queue = usePaginatedQuery(api.catalogFlags.listOpenFlags, access.canEditAll ? { organizationId, scope: "queue" } : "skip", { initialNumItems: READ });
  return useMemo(() => {
    const items = new Map<string, FlaggedItem>();
    for (const flag of [...mine.results, ...queue.results]) {
      const known = items.get(flag.itemId);
      items.set(flag.itemId, { itemId: flag.itemId, name: flag.itemName, count: (known?.count ?? 0) + 1 });
    }
    return { items, more: mine.status === "CanLoadMore" || queue.status === "CanLoadMore" };
  }, [mine.results, mine.status, queue.results, queue.status]);
}

/** Shortcut to the flagged items, wherever they are in the list. */
export function CatalogFlagsNotice({ items, more, labels, onOpen }: {
  items: ReadonlyMap<string, FlaggedItem>;
  more: boolean;
  labels?: ItemLabels;
  onOpen: (id: Id<"catalogItems">) => void;
}) {
  if (items.size === 0) return null;
  const total = `${formatCount(items.size)}${more ? "+" : ""}`;
  const { one, many } = catalogVocab(labels);
  return (
    <details className="group rounded-card border border-semantic-warning/30 bg-semantic-warning/5">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-medium text-text-primary [&::-webkit-details-marker]:hidden">
        <Flag size={16} aria-hidden="true" className="shrink-0 text-semantic-warning" />
        <span className="flex-1">{items.size === 1 && !more ? t`1 ${one} com sinalização aberta` : t`${total} ${many} com sinalização aberta`}</span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-text-muted motion-safe:transition-transform group-open:rotate-90" />
      </summary>
      <ul className="divide-y divide-border-subtle border-t border-border-subtle">
        {[...items.values()].map((item) => (
          <li key={item.itemId}>
            <button
              type="button"
              onClick={() => onOpen(item.itemId)}
              className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm text-text-primary hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
            >
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              {item.count > 1 && <span className="tabular-nums text-text-muted">{item.count}</span>}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
