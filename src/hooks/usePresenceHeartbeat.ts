import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { presenceAreaForPath } from "@/lib/presenceArea";

export const HEARTBEAT_INTERVAL_MS = 60_000;

export interface HeartbeatArgs {
  organizationId?: Id<"organizations">;
  area: string;
}

/**
 * Calls `send` on mount, when `area`/`organizationId` change, every 60 s while the tab is visible,
 * and once more when it becomes visible again. Hidden tabs stay silent. Errors are swallowed
 * (presence is best effort: never a toast, never a thrown render).
 */
export function usePresenceTimer(
  send: (args: HeartbeatArgs) => Promise<unknown> | void,
  area: string,
  organizationId?: Id<"organizations">,
): void {
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    const beat = () => {
      if (document.visibilityState !== "visible") return;
      try {
        const result = sendRef.current(organizationId ? { organizationId, area } : { area });
        if (result && typeof (result as Promise<unknown>).catch === "function") {
          (result as Promise<unknown>).catch(() => undefined);
        }
      } catch {
        // best effort
      }
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [area, organizationId]);
}

/** Heartbeat of the signed-in user for the current screen (`/app` shell and `/admin` shell). */
export function usePresenceHeartbeat(organizationId?: Id<"organizations">): void {
  const { pathname } = useLocation();
  const heartbeat = useMutation(api.platformPresence.heartbeat);
  usePresenceTimer(heartbeat, presenceAreaForPath(pathname), organizationId);
}
