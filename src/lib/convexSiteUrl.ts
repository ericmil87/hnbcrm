/** Base of the Convex HTTP routes (`.convex.site`), where the Copilot endpoints live. */
export const CONVEX_SITE_URL = ((import.meta.env.VITE_CONVEX_URL as string) ?? "").replace(
  ".convex.cloud",
  ".convex.site"
);
