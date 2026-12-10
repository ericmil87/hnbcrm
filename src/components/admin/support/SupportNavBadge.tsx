import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useSupportInboxCounts } from "@/hooks/useSupportInboxCounts";
import { supportNavCount } from "@/lib/adminSupport";
import { AdminNavBadge } from "../AdminShell";

function SupportNavBadgeInner() {
  // Same args as the overview card (see useSupportInboxCounts): one Convex subscription for both.
  return <AdminNavBadge count={supportNavCount(useSupportInboxCounts())} label="aguardando resposta" />;
}

/** Open-count badge of the "Suporte" nav item. Its own boundary: if the query throws, there is simply no badge. */
export function SupportNavBadge() {
  return (
    <ErrorBoundary fallback={<></>}>
      <SupportNavBadgeInner />
    </ErrorBoundary>
  );
}
