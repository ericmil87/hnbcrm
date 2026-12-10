// Maps the current URL to the heartbeat `area` key. The backend only accepts the allowlist
// (`PRESENCE_AREAS`, imported from convex/lib/platformPresence): never send a URL, id or query string.
import { normalizePresenceArea, type PresenceArea } from "../../convex/lib/platformPresence";

export function presenceAreaForPath(pathname: string): PresenceArea {
  const [root, segment] = pathname.split("/").filter(Boolean);
  if (root === "admin") return "admin";
  if (root === "comecar") return "comecar";
  if (root === "app" && segment) return normalizePresenceArea(segment) ?? "outro";
  return "outro";
}
