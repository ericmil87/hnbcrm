import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

export interface PlatformAdminAccess {
  isAdmin: boolean;
  /** Allowlisted e-mail, logged in, but not confirmed yet: the owner can confirm it from /admin. */
  needsEmailVerification: boolean;
}

/**
 * `platformAdmin.me`, or `undefined` while loading (or when `enabled` is false). Cheap (reads the
 * user doc) and never throws; a missing `needsEmailVerification` (older backend) counts as false.
 * Only mount it inside Convex-backed, signed-in shells (/app, /admin), never on public pages.
 */
export function usePlatformAdminAccess(enabled = true): PlatformAdminAccess | undefined {
  const me = useQuery(api.platformAdmin.me, enabled ? {} : "skip") as { isAdmin: boolean; needsEmailVerification?: boolean } | undefined;
  if (!me) return undefined;
  return { isAdmin: me.isAdmin === true, needsEmailVerification: me.needsEmailVerification === true };
}

/** `true`/`false` once `me` answers, `undefined` while loading. */
export function useIsPlatformAdmin(enabled = true): boolean | undefined {
  return usePlatformAdminAccess(enabled)?.isAdmin;
}

/** The "Administração" entry shows for admins AND for the allowlisted owner still pending e-mail confirmation. */
export function showAdminEntry(access: PlatformAdminAccess | undefined): boolean {
  return access !== undefined && (access.isAdmin || access.needsEmailVerification);
}

export function useShowAdminEntry(): boolean {
  return showAdminEntry(usePlatformAdminAccess());
}
