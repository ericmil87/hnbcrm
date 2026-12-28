import { lostReasonsForSegment, type LostReasonKey } from "../../convex/lib/lostReasons";

interface OrgSegment {
  _id: string;
  onboardingMeta?: { industry?: string };
}

/**
 * Lista de motivos do modal de fechamento. Nulo = o formulário de sempre: ganho, `REPORTS_V2`
 * desligado e também enquanto o acesso ou o ramo carregam (desligado não pode ver nada diferente).
 */
export function closeReasonOptions(input: {
  isWon: boolean;
  organizationId: string;
  /** `null` = a consulta falhou (desligado). */
  access: { enabled: boolean } | null | undefined;
  orgs: ReadonlyArray<OrgSegment | null> | undefined;
}): readonly LostReasonKey[] | null {
  const { isWon, organizationId, access, orgs } = input;
  if (isWon || !access?.enabled || orgs === undefined) return null;
  return lostReasonsForSegment(orgs.find((org) => org?._id === organizationId)?.onboardingMeta?.industry);
}
