import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "convex/react";
import { useNavigate } from "react-router";
import { ChevronRight, ShoppingBag } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { formatMoney } from "@/lib/format";
import { periodRange } from "@/lib/catalogOrders";
import { TAB_ROUTES } from "@/lib/routes";
import { useCatalogShop } from "@/components/catalog/useCatalogShop";

interface CatalogSalesShortcutProps {
  organizationId: Id<"organizations">;
}

/** Painel inicial: quanto o catálogo vendeu no mês, com atalho para a aba Pedidos. Só com a extensão Loja. */
export function CatalogSalesShortcut({ organizationId }: CatalogSalesShortcutProps) {
  return useCatalogShop(organizationId) ? <SalesShortcut organizationId={organizationId} /> : null;
}

function SalesShortcut({ organizationId }: CatalogSalesShortcutProps) {
  const navigate = useNavigate();
  const tz = useOrgTimezone(organizationId);
  const now = useRoundedNow(60_000);
  const { from, to } = periodRange("mes", now, tz);
  const summary = useQuery(api.catalogOrders.getSalesSummary, { organizationId, from, to, now });
  if (!summary) return null;
  const sold = formatMoney(summary.soldCents / 100, summary.currency, { fractionDigits: 2 });
  const soldCount = summary.soldCount;
  return (
    <button
      type="button"
      onClick={() => navigate(`${TAB_ROUTES.catalog}?aba=pedidos`)}
      className="group flex w-full items-center gap-4 rounded-card border border-border bg-surface-raised p-4 text-left transition-colors hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base md:p-5"
    >
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-semantic-success/10 text-semantic-success">
        <ShoppingBag size={22} aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-text-secondary"><Trans>Vendas pelo catálogo este mês</Trans></p>
        <p className="text-2xl font-bold tabular-nums text-text-primary">{sold}</p>
        <p className="text-caption text-text-muted tabular-nums">
          {soldCount === 1 ? t`1 pedido vendido` : t`${soldCount} pedidos vendidos`}
        </p>
      </div>
      <ChevronRight size={20} className="shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </button>
  );
}
