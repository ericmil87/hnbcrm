/** Analytics consent stored per device (localStorage, try/catch). "unset" = no choice yet. */
export type ConsentChoice = "granted" | "denied";
export type ConsentState = ConsentChoice | "unset";

export const CONSENT_STORAGE_KEY = "hnbcrm:analytics-consent";

export interface ConsentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readConsent(storage: ConsentStorage | null): ConsentState {
  try {
    const raw = storage?.getItem(CONSENT_STORAGE_KEY);
    return raw === "granted" || raw === "denied" ? raw : "unset";
  } catch {
    return "unset";
  }
}

export function writeConsent(storage: ConsentStorage | null, choice: ConsentChoice): void {
  try {
    storage?.setItem(CONSENT_STORAGE_KEY, choice);
  } catch {
    // storage unavailable (private mode): the choice lives in memory for this visit
  }
}

/** Do Not Track or Global Privacy Control: analytics stays fully off. */
export function browserAsksNoTracking(nav: unknown, win?: unknown): boolean {
  const n = (nav ?? {}) as { doNotTrack?: string | null; globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const w = (win ?? {}) as { doNotTrack?: string | null };
  return n.globalPrivacyControl === true || n.doNotTrack === "1" || n.doNotTrack === "yes" || n.msDoNotTrack === "1" || w.doNotTrack === "1";
}
