/** Convex ids are lowercase letters and digits; anything else in a URL never goes to a query (`v.id` would throw). */
export function plausibleConvexId(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && /^[a-z0-9]{20,40}$/.test(raw);
}
