import { Trans } from "@lingui/react/macro";
import { useQuery } from "convex/react";
import { useNavigate } from "react-router";
import { ShoppingBag } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { usePermissions } from "@/hooks/usePermissions";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { formatMoney } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";
import { useCatalogShop } from "@/components/catalog/useCatalogShop";
import { OrderRow } from "./OrderRow";

type CustomerOrdersBlockProps = { organizationId: Id<"organizations">; currency?: string } & (
  | { leadId: Id<"leads">; contactId?: never }
  | { contactId: Id<"contacts">; leadId?: never }
);

/** Pedidos do cliente na ficha do lead ou do contato (some sem módulo, sem a extensão Loja, sem permissão ou sem pedidos). */
export function CustomerOrdersBlock(props: CustomerOrdersBlockProps) {
  const { modules } = useOrgModules(props.organizationId);
  if (!modules.catalog) return null;
  return <ShopGate {...props} />;
}

function ShopGate(props: CustomerOrdersBlockProps) {
  return useCatalogShop(props.organizationId) ? <CustomerOrdersList {...props} /> : null;
}

function CustomerOrdersList({ organizationId, currency = "BRL", leadId, contactId }: CustomerOrdersBlockProps) {
  const navigate = useNavigate();
  const { can } = usePermissions(organizationId);
  // Same check as the Orders tab in CatalogPage.
  const canSeeOrders = can("inbox", "view_all");
  const now = useRoundedNow(60_000);
  const tz = useOrgTimezone(organizationId);
  const byLead = useQuery(api.catalogOrders.listForLead, leadId ? { leadId, now } : "skip");
  const byContact = useQuery(api.catalogOrders.listForContact, contactId ? { contactId, now } : "skip");
  const orders = leadId ? byLead : byContact;
  if (!orders || orders.length === 0) return null;
  const soldCents = orders.filter((o) => o.displayStatus === "sold").reduce((sum, o) => sum + o.totalCents, 0);
  const bought = formatMoney(soldCents / 100, currency, { fractionDigits: 2 });
  return (
    <section aria-labelledby={`pedidos-${leadId ?? contactId}`} className="rounded-card border border-border bg-surface-raised">
      <header className="flex flex-wrap items-center gap-2 px-3 pt-3">
        <ShoppingBag size={16} aria-hidden="true" className="text-brand-500" />
        <h3 id={`pedidos-${leadId ?? contactId}`} className="flex-1 text-sm font-semibold text-text-primary">
          <Trans>Pedidos</Trans>
        </h3>
        {soldCents > 0 && (
          <span className="text-caption text-text-secondary tabular-nums">
            <Trans>Comprou {bought}</Trans>
          </span>
        )}
      </header>
      <ul className="mt-1 divide-y divide-border">
        {orders.map((order) => (
          <OrderRow
            key={order.orderId}
            order={order}
            currency={currency}
            now={now}
            timeZone={tz}
            hideCustomer
            onOpen={canSeeOrders ? (id) => navigate(`${TAB_ROUTES.catalog}?aba=pedidos&pedido=${id}`) : undefined}
          />
        ))}
      </ul>
    </section>
  );
}
