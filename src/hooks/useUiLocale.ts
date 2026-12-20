import { useEffect, useRef } from "react";
import { useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { ENABLED_LOCALES, activeLocale } from "@/i18n";
import { planLocaleSync } from "@/i18n/locale";
import { hasUnsavedInput } from "@/lib/pwa/composerDirty";
import {
  clearDeviceLocale,
  clearReloadGuard,
  readDeviceLocale,
  readDeviceLocaleOwner,
  reloadIntoLocale,
  writeDeviceLocale,
} from "@/i18n/deviceLocale";

/**
 * Keeps the account language and the device language in step (src/i18n/locale.ts, planLocaleSync).
 * The language itself is activated before React mounts (bootLocale); when the account says another
 * one (first load on a new device, or a change made elsewhere) the page reloads into it, once.
 * Call only in AuthLayout, before any conditional return. No-op while only Portuguese is enabled.
 */
export function useUiLocaleSync(
  currentMember: { uiLocale?: unknown; userId?: unknown } | null | undefined,
  organizationId: Id<"organizations"> | null,
) {
  const setMyUiLocale = useMutation(api.teamMembers.setMyUiLocale);
  const pushedRef = useRef(false);
  const hasMember = !!currentMember;
  const server = currentMember?.uiLocale;
  const userId = typeof currentMember?.userId === "string" ? currentMember.userId : undefined;

  useEffect(() => {
    if (!hasMember || !userId || ENABLED_LOCALES.length <= 1) return;
    const plan = planLocaleSync({
      enabled: ENABLED_LOCALES,
      server,
      local: readDeviceLocale(),
      owner: readDeviceLocaleOwner(),
      userId,
      active: activeLocale(),
    });
    if (plan.clearLocal) clearDeviceLocale();
    if (plan.writeLocal) writeDeviceLocale(plan.writeLocal, userId);
    if (plan.push && organizationId && !pushedRef.current) {
      pushedRef.current = true;
      writeDeviceLocale(plan.push, userId);
      setMyUiLocale({ organizationId, locale: plan.push }).catch(() => {
        pushedRef.current = false;
      });
    }
    if (!plan.reloadTo) {
      clearReloadGuard();
      return;
    }
    // Automatic reload (the account changed elsewhere): never over a half-typed reply. Same rule as
    // the PWA update (src/lib/pwa/safeMoment.ts): with unsaved input, wait until the tab is hidden.
    const target = plan.reloadTo;
    if (!hasUnsavedInput()) {
      reloadIntoLocale(target);
      return;
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") reloadIntoLocale(target);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [hasMember, server, userId, organizationId, setMyUiLocale]);
}
