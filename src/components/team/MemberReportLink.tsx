import { Link } from "react-router";
import { Trans } from "@lingui/react/macro";
import { BarChart3 } from "lucide-react";
import { buttonClassName } from "@/components/ui/Button";
import type { ReportsAccess } from "@/components/teamReport/TeamReportRoute";
import { TAB_ROUTES } from "@/lib/routes";

export interface MemberReportLinkProps {
  access: Pick<ReportsAccess, "enabled" | "canSeeTeam" | "memberId"> | undefined;
  member: { _id: string; type: string };
}

/** "Ver atendimento": a ficha da pessoa, a partir da folha de acesso. Some com `REPORTS_V2` desligada. */
export function MemberReportLink({ access, member }: MemberReportLinkProps) {
  if (!access?.enabled || member.type !== "human") return null;
  if (!access.canSeeTeam && access.memberId !== member._id) return null;
  return (
    <Link to={`${TAB_ROUTES.team}/${member._id}`} className={buttonClassName("secondary", "md", "min-h-11 w-full")}>
      <BarChart3 size={18} aria-hidden="true" />
      <Trans>Ver atendimento</Trans>
    </Link>
  );
}
