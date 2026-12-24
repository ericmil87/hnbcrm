import { t } from "@lingui/core/macro";
import { ChevronRight } from "lucide-react";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { DisplayStatus } from "../../../../convex/lib/catalogOrderReport";
import { Badge } from "@/components/ui/Badge";
import { formatDateTimeShort, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { STATUS_BADGE, STATUS_LABELS } from "@/lib/catalogOrders";

export interface OrderRowData {
  orderId: Id<"catalogOrders">;
  code: string;
  displayStatus: DisplayStatus;
  customer?: string;
  leadTitle?: string;
  units: number;
  totalCents: number;
  updatedAt: number;
}

interface OrderRowProps {
  order: OrderRowData;
  currency: string;
  now: number;
  timeZone?: string;
  /** Ausente = linha só de leitura (sem acesso à aba Pedidos). */
  onOpen?: (orderId: Id<"catalogOrders">) => void;
  /** Esconde o nome do cliente (ficha do próprio cliente). */
  hideCustomer?: boolean;
}

/** Uma linha de pedido: cliente, código, data, unidades, total e situação. */
export function OrderRow({ order, currency, now, timeZone, onOpen, hideCustomer }: OrderRowProps) {
  const code = order.code;
  const title = hideCustomer ? t`Pedido ${code}` : (order.customer ?? order.leadTitle ?? t`Pedido ${code}`);
  const count = order.units;
  const units = count === 1 ? t`1 unidade` : t`${count} unidades`;
  const rowClass = "flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left";
  const content = (
    <>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-text-primary" title={title}>
          {title}
        </p>
        <p className="truncate text-caption text-text-muted tabular-nums">
          {hideCustomer ? "" : `${order.code} · `}
          {formatDateTimeShort(order.updatedAt, now, { timeZone })} · {units}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-sm font-semibold tabular-nums text-text-primary">
          {formatMoney(order.totalCents / 100, currency, { fractionDigits: 2 })}
        </span>
        <Badge variant={STATUS_BADGE[order.displayStatus]}>{STATUS_LABELS[order.displayStatus]}</Badge>
      </div>
    </>
  );
  return (
    <li>
      {onOpen ? (
        <button
          type="button"
          onClick={() => onOpen(order.orderId)}
          className={cn(
            rowClass,
            "transition-colors hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500",
          )}
        >
          {content}
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-text-muted" />
        </button>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  );
}
