import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import type { AdminBadge } from "@/lib/adminLabels";

/** Desktop layouts (tables) from md up; below it, cards. */
export function useIsDesktop(): boolean {
  return useMediaQuery("(min-width: 768px)");
}

const TONE_VARIANT = { success: "success", info: "info", warning: "warning", error: "error", default: "default" } as const;

export function AdminBadgeView({ badge }: { badge: AdminBadge }) {
  return <Badge variant={TONE_VARIANT[badge.tone]}>{badge.label}</Badge>;
}

export function AdminLoading() {
  return (
    <div className="flex justify-center py-16">
      <Spinner size="lg" />
    </div>
  );
}

export type PagedStatus = "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";

/** "Carregar mais" footer of the paginated lists. */
export function LoadMoreFooter({ status, onLoadMore }: { status: PagedStatus; onLoadMore: () => void }) {
  if (status === "CanLoadMore" || status === "LoadingMore") {
    return (
      <div className="flex justify-center pt-2">
        <Button variant="secondary" size="lg" onClick={onLoadMore} loading={status === "LoadingMore"}>
          Carregar mais
        </Button>
      </div>
    );
  }
  return null;
}

/** Label/value list used by the detail cards. */
export function Facts({ items }: { items: ReadonlyArray<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <dt className="text-caption text-text-muted">{it.label}</dt>
          <dd className="break-words text-sm text-text-primary tabular-nums">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const ADMIN_TIME_ZONE = "America/Sao_Paulo";
