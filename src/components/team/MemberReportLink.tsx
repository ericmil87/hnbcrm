import { Link } from "react-router";
import { Trans } from "@lingui/react/macro";
import { BarChart3 } from "lucide-react";
import { buttonClassName } from "@/components/ui/Button";
import type { ReportsAccessResult } from "@/hooks/useReportsAccess";
import { memberSheetPath, teamNumbersPath } from "@/lib/teamLinks";

export interface MemberReportLinkProps {
  access: Pick<ReportsAccessResult, "enabled" | "canSeeTeam" | "memberId"> | null | undefined;
  member: { _id: string; type: string };
}

/** "Ver atendimento": a ficha da pessoa, a partir da folha de acesso. Some com `REPORTS_V2` desligada. */
export function MemberReportLink({ access, member }: MemberReportLinkProps) {
  if (!access?.enabled || member.type !== "human") return null;
  if (!access.canSeeTeam && access.memberId !== member._id) return null;
  return (
    <Link to={memberSheetPath(member._id)} className={buttonClassName("secondary", "md", "min-h-11 w-full")}>
      <BarChart3 size={18} aria-hidden="true" />
      <Trans>Ver atendimento</Trans>
    </Link>
  );
}

/** "Ver números da equipe", na tela Equipe. O Painel também chega lá ("Ver no período"). Só para quem vê a equipe. */
export function TeamNumbersLink({ access }: Pick<MemberReportLinkProps, "access">) {
  if (!access?.enabled || !access.canSeeTeam) return null;
  return (
    <Link to={teamNumbersPath} className={buttonClassName("secondary", "md", "min-h-11")}>
      <BarChart3 size={18} aria-hidden="true" />
      <Trans>Ver números da equipe</Trans>
    </Link>
  );
}
