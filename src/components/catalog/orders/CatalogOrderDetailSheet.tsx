import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ClipboardCopy, MessageSquare, Package, Printer, ShoppingBag, Truck } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { separationText } from "../../../../convex/lib/catalogOrderReport";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ROW_CHECKBOX_TARGET } from "../CatalogRowItem";
import { SlideOver } from "@/components/ui/SlideOver";
import { Spinner } from "@/components/ui/Spinner";
import { copyToClipboard } from "@/components/settings/channels/copyToClipboard";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { mutationErrorMessage } from "@/lib/errors";
import { formatDateTime, formatMoney, formatTime } from "@/lib/format";
import { separationPrintHtml, STATUS_BADGE, STATUS_LABELS } from "@/lib/catalogOrders";
import { TAB_ROUTES } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { FinishOrderDialog, type FinishAction } from "./FinishOrderDialog";
import { useCatalogVocab } from "@/components/catalog/useCatalogVocab";

interface CatalogOrderDetailSheetProps {
  organizationId: Id<"organizations">;
  orderId: Id<"catalogOrders"> | null;
  onClose: () => void;
  timeZone?: string;
}

/** Detalhe do pedido para conferência e separação. */
export function CatalogOrderDetailSheet({ organizationId, orderId, onClose, timeZone }: CatalogOrderDetailSheetProps) {
  return (
    <SlideOver open={orderId !== null} onClose={onClose} title={t`Pedido`} titleIcon={<ShoppingBag size={18} aria-hidden="true" />}>
      {orderId && <OrderDetail organizationId={organizationId} orderId={orderId} timeZone={timeZone} />}
    </SlideOver>
  );
}

function OrderDetail({ organizationId, orderId, timeZone }: { organizationId: Id<"organizations">; orderId: Id<"catalogOrders">; timeZone?: string }) {
  const { Many } = useCatalogVocab(organizationId);
  const now = useRoundedNow(60_000);
  const order = useQuery(api.catalogOrders.getOrderDetail, { orderId, now });
  const setPicked = useMutation(api.catalogOrders.setItemPicked);
  const navigate = useNavigate();
  const [asking, setAsking] = useState<FinishAction | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  if (order === undefined) {
    return (
      <div className="flex justify-center py-12">
        <Spinner size="lg" />
      </div>
    );
  }
  if (order === null) {
    return <p className="p-4 text-sm text-text-secondary"><Trans>Este pedido não está disponível para você.</Trans></p>;
  }

  const money = (cents: number) => formatMoney(cents / 100, order.currency, { fractionDigits: 2 });
  const units = order.items.reduce((sum, item) => sum + item.quantity, 0);
  // Item sem preço fixo ("a partir de", sob consulta) não é "sem preço": a equipe combina o valor.
  const missingPrice = order.items.some((item) => item.unitPriceCents === undefined && !item.priceMode);
  const toConfirm = order.items.some((item) => item.priceMode);
  const code = order.code;
  const soldAt = formatDateTime(order.updatedAt, { timeZone });
  const createdAt = formatDateTime(order.createdAt, { timeZone });
  const closedByName = order.closedByName;
  const pickedCount = order.pickedCount;
  const itemCount = order.items.length;
  const total = money(order.totalCents);

  const pickList = () =>
    separationText({
      code: order.code,
      customer: order.customer,
      delivery: order.delivery,
      items: order.items.map(({ code, variant, quantity, name }) => ({ code, variant, quantity, name })),
    });

  const print = () => {
    // Janela em branco da própria origem (sem `noopener`, senão não dá para escrever nela).
    const win = window.open("", "_blank");
    if (!win) {
      toast.error(t`Não foi possível abrir a impressão. Libere janelas deste site.`);
      return;
    }
    win.document.write(
      separationPrintHtml({
        code: order.code,
        customer: order.customer,
        dateLabel: formatDateTime(order.createdAt, { timeZone }),
        delivery: order.delivery,
        items: order.items,
      }),
    );
    win.document.close();
    win.focus();
    win.print();
  };

  const toggle = async (key: string, picked: boolean) => {
    setSavingKey(key);
    try {
      await setPicked({ orderId, key, picked });
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível marcar a separação.`));
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-5 p-4">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-semibold text-text-primary tabular-nums"><Trans>Pedido {code}</Trans></h3>
          <Badge variant={STATUS_BADGE[order.displayStatus]}>{STATUS_LABELS[order.displayStatus]}</Badge>
        </div>
        {(order.customer || order.leadTitle) && (
          <p className="text-sm text-text-primary">{order.customer ?? order.leadTitle}</p>
        )}
        <p className="text-caption text-text-muted tabular-nums">
          <Trans>Montado em {createdAt}</Trans>
          {order.displayStatus === "sold" && ` · ${t`vendido em ${soldAt}`}`}
          {closedByName && ` ${t`por ${closedByName}`}`}
        </p>
        <p className="flex items-center gap-1.5 text-caption text-text-secondary">
          <Truck size={14} aria-hidden="true" />
          {order.delivery ? t`Entrega pedida (frete a combinar)` : t`Entrega não pedida`}
        </p>
      </header>

      <section aria-labelledby="pedido-itens" className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h4 id="pedido-itens" className="text-sm font-semibold text-text-primary">
            {Many}
          </h4>
          {order.canPick || order.pickedCount > 0 ? (
            <span className="text-caption text-text-muted tabular-nums">
              <Trans>Separação: {pickedCount} de {itemCount}</Trans>
            </span>
          ) : null}
        </div>
        <ul className="divide-y divide-border rounded-card border border-border">
          {order.items.map((item) => {
            const itemName = item.name;
            const itemCode = item.code;
            const pickedBy = item.picked?.byName;
            const pickedAt = item.picked ? formatTime(item.picked.at, { timeZone }) : "";
            const each = item.unitPriceCents !== undefined ? money(item.unitPriceCents) : "";
            const subtotal = item.unitPriceCents !== undefined ? item.unitPriceCents * item.quantity : undefined;
            return (
              <li key={item.key} className={cn("flex items-start gap-3 p-3", item.picked && "bg-semantic-success/5")}>
                {order.canPick && (
                  <div className="flex min-h-11 items-center">
                    <Checkbox
                      id={`separar-${item.key}`}
                      aria-label={t`Separação de ${itemName}`}
                      containerClassName={ROW_CHECKBOX_TARGET}
                      checked={Boolean(item.picked)}
                      disabled={savingKey === item.key}
                      onChange={(e) => void toggle(item.key, e.target.checked)}
                    />
                  </div>
                )}
                {item.imageUrl ? (
                  <img src={item.imageUrl} alt="" loading="lazy" className="h-11 w-11 shrink-0 rounded-field border border-border object-cover" />
                ) : (
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field bg-surface-sunken text-text-muted">
                    <Package size={18} aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className={cn("text-sm font-medium text-text-primary", item.picked && "line-through decoration-text-muted")}>
                    <span className="tabular-nums">{item.quantity}x</span> {item.name}
                  </p>
                  {item.variant && <p className="text-caption text-text-secondary">{item.variant}</p>}
                  <p className="text-caption text-text-muted"><Trans>Cód. {itemCode}</Trans></p>
                  {item.picked && (
                    <p className="text-caption text-semantic-success tabular-nums">
                      {pickedBy ? t`Separação: ${pickedBy}, às ${pickedAt}` : t`Separação às ${pickedAt}`}
                    </p>
                  )}
                </div>
                <div className="shrink-0 text-right">
                  {subtotal !== undefined ? (
                    <>
                      <p className="text-sm font-semibold tabular-nums text-text-primary">{money(subtotal)}</p>
                      {item.quantity > 1 && (
                        <p className="text-caption tabular-nums text-text-muted"><Trans>{each} cada</Trans></p>
                      )}
                    </>
                  ) : (
                    <p className="text-caption text-text-muted">{item.priceMode ? t`A combinar` : t`Sem preço`}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex items-baseline justify-between px-1">
          <span className="text-sm text-text-secondary tabular-nums">
            {units === 1 ? t`1 unidade` : t`${units} unidades`}
          </span>
          <span className="text-base font-bold tabular-nums text-text-primary">
            {toConfirm && order.totalCents === 0 ? t`Total a combinar` : t`Total ${total}`}
          </span>
        </div>
        {toConfirm && (
          <p className="text-caption text-text-muted">
            <Trans>O que está "a combinar" não tem preço fixo (a partir de um valor ou sob consulta) e fica fora do total: confirme o valor com o
            cliente.</Trans>
          </p>
        )}
        {missingPrice && (
          <p className="text-caption text-text-muted">
            <Trans>Sem preço: estava indisponível na hora do pedido, ou o pedido é anterior ao registro de preço por linha. O total vale o
            calculado no pedido.</Trans>
          </p>
        )}
      </section>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button variant="secondary" onClick={() => void copyToClipboard(pickList(), t`Lista de separação copiada`)}>
          <Trans><ClipboardCopy size={16} aria-hidden="true" />
          Copiar lista</Trans>
        </Button>
        <Button variant="secondary" onClick={print}>
          <Trans><Printer size={16} aria-hidden="true" />
          Imprimir</Trans>
        </Button>
        <Button
          variant="ghost"
          className="sm:col-span-2"
          onClick={() => navigate(`${TAB_ROUTES.inbox}?conversation=${order.conversationId}`)}
        >
          <Trans><MessageSquare size={16} aria-hidden="true" />
          Abrir conversa</Trans>
        </Button>
      </div>

      {order.canFinish && (
        <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row">
          <Button variant="secondary" className="sm:flex-1" onClick={() => setAsking("discarded")}>
            <Trans>Descartar</Trans>
          </Button>
          <Button className="sm:flex-1" onClick={() => setAsking("closed")}>
            <Trans>Concluir venda</Trans>
          </Button>
        </div>
      )}

      <FinishOrderDialog
        orderId={order.orderId}
        action={asking}
        onClose={() => setAsking(null)}
        totalLabel={toConfirm && order.totalCents === 0 ? t`a combinar` : money(order.totalCents)}
        canMarkWon={Boolean(order.leadId) && !order.leadWon}
      />
    </div>
  );
}
