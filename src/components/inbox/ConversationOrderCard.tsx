import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router";
import { ChevronDown, ChevronUp, ShoppingCart } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useCatalogShop } from "@/components/catalog/useCatalogShop";
import { FinishOrderDialog, type FinishAction } from "@/components/catalog/orders/FinishOrderDialog";
import { usePermissions } from "@/hooks/usePermissions";
import { formatMoney } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";

interface ConversationOrderCardProps {
  organizationId: Id<"organizations">;
  conversationId: Id<"conversations">;
  canReply: boolean;
}

/** Pedido montado pelo atendente nesta conversa, com o total calculado pelo sistema. Só com a extensão Loja. */
export function ConversationOrderCard(props: ConversationOrderCardProps) {
  return useCatalogShop(props.organizationId) ? <OrderCard {...props} /> : null;
}

function OrderCard({ organizationId, conversationId, canReply }: ConversationOrderCardProps) {
  const order = useQuery(api.catalogOrders.getForConversation, conversationId ? { conversationId } : "skip");
  const organizations = useQuery(api.organizations.getUserOrganizations, order ? {} : "skip");
  const { can } = usePermissions(organizationId);
  // Same check as the Orders tab in CatalogPage.
  const canSeeOrders = can("inbox", "view_all");
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<FinishAction | null>(null);

  if (!order || !organizations) return null;
  const currency = organizations.find((o) => o?._id === organizationId)?.settings.currency ?? "BRL";
  const total = formatMoney(order.totalCents / 100, currency, { fractionDigits: 2 });
  // Zero means no item has a fixed price yet.
  const hasTotal = order.totalCents > 0;
  const totalLine = hasTotal ? t`Total ${total}` : t`Sem total`;

  return (
    <div className="shrink-0 border-b border-border bg-surface-raised px-3 py-1.5 md:px-4">
      <div className="mx-auto w-full max-w-4xl">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-h-11 w-full items-center gap-2 rounded-field text-left text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <ShoppingCart size={16} aria-hidden="true" className="shrink-0 text-brand-500" />
          <span className="min-w-0 flex-1 truncate font-medium tabular-nums">{totalLine}</span>
          <Badge variant={order.status === "sent" ? "warning" : "default"}>
            {order.status === "sent" ? t`Com a equipe` : t`Em montagem`}
          </Badge>
          {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
        </button>
        {open && (
          <div className="space-y-2 pb-2">
            <p className="max-h-48 overflow-y-auto whitespace-pre-line text-sm text-text-secondary tabular-nums">{order.summaryText}</p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {canSeeOrders && (
                <Link
                  to={`${TAB_ROUTES.catalog}?aba=pedidos&pedido=${order.orderId}`}
                  className="mr-auto inline-flex min-h-11 items-center rounded-field px-1 text-sm font-medium text-brand-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <Trans>Ver detalhes</Trans>
                </Link>
              )}
              {canReply && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => setAsking("discarded")}>
                    <Trans>Descartar</Trans>
                  </Button>
                  <Button size="sm" onClick={() => setAsking("closed")}>
                    <Trans>Concluir</Trans>
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <FinishOrderDialog
        orderId={order.orderId}
        action={asking}
        onClose={() => setAsking(null)}
        totalLabel={hasTotal ? total : t`Sem total`}
        canMarkWon={order.hasLead === true}
      />
    </div>
  );
}
