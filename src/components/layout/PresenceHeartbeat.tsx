import type { Id } from "../../../convex/_generated/dataModel";
import { usePresenceHeartbeat } from "@/hooks/usePresenceHeartbeat";

/** Presence heartbeat of the /app shell (renders nothing): current tab + selected organization. */
export function PresenceHeartbeat({ organizationId }: { organizationId: Id<"organizations"> }) {
  usePresenceHeartbeat(organizationId);
  return null;
}
