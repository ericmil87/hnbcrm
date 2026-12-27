import { lostReasonsForSegment, type LostReasonKey } from "../../convex/lib/lostReasons";

export type CloseReasonFormat =
  /** Ainda não se sabe qual formulário mostrar. */
  | { kind: "loading" }
  /** `reasonOptions` nulo = o formulário de sempre (ganho, ou `REPORTS_V2` desligado). */
  | { kind: "ready"; reasonOptions: readonly LostReasonKey[] | null };

interface OrgSegment {
  _id: string;
  onboardingMeta?: { industry?: string };
}

export function closeReasonFormat(input: {
  isWon: boolean;
  organizationId: string;
  access: { enabled: boolean } | undefined;
  orgs: ReadonlyArray<OrgSegment | null> | undefined;
}): CloseReasonFormat {
  const { isWon, organizationId, access, orgs } = input;
  if (isWon) return { kind: "ready", reasonOptions: null };
  if (access === undefined) return { kind: "loading" };
  if (!access.enabled) return { kind: "ready", reasonOptions: null };
  if (orgs === undefined) return { kind: "loading" };
  const segment = orgs.find((org) => org?._id === organizationId)?.onboardingMeta?.industry;
  return { kind: "ready", reasonOptions: lostReasonsForSegment(segment) };
}
