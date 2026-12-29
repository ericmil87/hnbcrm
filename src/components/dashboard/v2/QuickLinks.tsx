import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { usePermissions } from "@/hooks/usePermissions";
import { TAB_ROUTES } from "@/lib/routes";
import { VOCAB } from "@/lib/vocab";
import type { Id } from "../../../../convex/_generated/dataModel";

/**
 * As antigas "Ações rápidas", numa linha do cabeçalho. Só a partir de `lg`: no tablet apertariam a saudação, e no celular a barra de baixo já leva ao
 * funil, às conversas e a Requer atenção, e uma faixa aqui empurraria o dia para baixo.
 */
export function QuickLinks({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can } = usePermissions(organizationId);
  const links = [
    { to: TAB_ROUTES.board, label: VOCAB.funnel.nav, show: can("leads", "view_own") },
    { to: TAB_ROUTES.inbox, label: VOCAB.conversations.nav, show: can("inbox", "view_own") },
    { to: TAB_ROUTES.handoffs, label: VOCAB.attention.nav, show: can("inbox", "view_own") },
    { to: TAB_ROUTES.team, label: VOCAB.team.nav, show: can("team", "view") },
  ].filter((link) => link.show);
  if (links.length === 0) return null;
  return (
    <nav aria-label={t`Ações rápidas`} className="hidden items-center lg:flex">
      {links.map(({ to, label }) => (
        <Link
          key={to}
          to={to}
          className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-text-secondary hover:bg-surface-overlay hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
