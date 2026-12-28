import { useCallback, useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useCardQuery, type CardQueryClient } from "@/components/cards/CardDataProvider";

interface Page<Item> {
  items: Item[];
  total: number;
  nextCursor: string | null;
  /** Desta página: contados no total, mas que quem lê não pode abrir. */
  hidden?: number;
}

/**
 * Lista por cursor sobre `useCardQuery`: a primeira página (e o total) é a leitura do cartão; as
 * seguintes repetem os MESMOS argumentos, `now` inclusive, e valem só enquanto a primeira for a mesma.
 */
export function useCardPages<Query extends FunctionReference<"query">, Item>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
  idOf: (item: Item) => string
) {
  type First = FunctionReturnType<Query> & Page<Item>;
  const client = useConvex() as CardQueryClient;
  const { data, readNow, status, error, retry } = useCardQuery(query, args);
  const first = data as First | undefined;
  const [more, setMore] = useState<{ base: First; items: Item[]; hidden: number; nextCursor: string | null } | null>(null);
  const [phase, setPhase] = useState<"idle" | "loading" | "error">("idle");
  const current = useRef(first);
  useEffect(() => {
    current.current = first;
    setPhase("idle");
  }, [first]);

  const extra = first && more?.base === first ? more : null;
  const items = first ? [...first.items, ...(extra?.items ?? [])] : [];
  const hidden = (first?.hidden ?? 0) + (extra?.hidden ?? 0);
  const nextCursor = extra ? extra.nextCursor : (first?.nextCursor ?? null);

  const loadMore = useCallback(async () => {
    if (!first || args === "skip" || nextCursor === null || phase === "loading") return;
    setPhase("loading");
    try {
      const page = (await client.query(query, { ...args, now: readNow, cursor: nextCursor })) as Page<Item>;
      // Atualizou ou trocou de lista no meio: a página velha não entra na nova.
      if (current.current !== first) return;
      const seen = new Set([...first.items, ...(extra?.items ?? [])].map(idOf));
      setMore({
        base: first,
        items: [...(extra?.items ?? []), ...page.items.filter((item) => !seen.has(idOf(item)))],
        hidden: (extra?.hidden ?? 0) + (page.hidden ?? 0),
        nextCursor: page.nextCursor,
      });
      setPhase("idle");
    } catch {
      if (current.current === first) setPhase("error");
    }
  }, [args, client, extra, first, idOf, nextCursor, phase, query, readNow]);

  return { first, readNow, items, hidden, status, error, retry, hasMore: nextCursor !== null, loadMore, morePhase: phase };
}
