import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { toast } from "sonner";
import { AlertTriangle, Package, ShoppingBag, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { productLine } from "../../../convex/lib/catalogAi";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { FilterChips } from "@/components/ui/FilterChips";
import { Modal } from "@/components/ui/Modal";
import { SearchInput } from "@/components/ui/SearchInput";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Textarea } from "@/components/ui/Textarea";
import { ManagementBadge } from "@/components/catalog/ManagementBadge";
import { SendItemActions } from "@/components/catalog/send/SendItemActions";
import { useQuickAvailability } from "@/components/catalog/send/useQuickAvailability";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useCatalogVocab } from "@/components/catalog/useCatalogVocab";
import { AVAILABILITY_LABELS, catalogPriceLabel } from "@/lib/catalogForm";
import {
  AVAILABILITY_BADGE,
  canAddMore,
  isSelected,
  MAX_PRODUCTS_PER_SEND,
  messagesHint,
  previewParts,
  refreshSelection,
  selectionLabel,
  sendAvailability,
  sendItemsArg,
  sendWarnings,
  sentToast,
  setVariant,
  toggleProduct,
  withAvailability,
  type PickerProduct,
  type Selected,
} from "@/lib/catalogSendUi";
import { mutationErrorMessage } from "@/lib/errors";
import { formatMoney } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";

interface ProductSendPickerProps {
  organizationId: Id<"organizations">;
  conversationId: Id<"conversations">;
  open: boolean;
  onClose: () => void;
  onSent?: () => void;
  /** Número sem WhatsApp: abre o aceite do composer e reenvia com ele. */
  interceptNotOnWhatsapp: (error: unknown, resend: () => void) => boolean;
  /** Tells the composer the organization's saved plural name; `undefined` = keep the default word. */
  onItemsName?: (plural: string | undefined) => void;
}

/** "Enviar itens": escolher até 10 itens do catálogo, revisar a sequência e enviar. */
export function ProductSendPicker({ organizationId, conversationId, open, onClose, onSent, interceptNotOnWhatsapp, onItemsName }: ProductSendPickerProps) {
  const [step, setStep] = useState<"pick" | "review">("pick");
  const [query, setQuery] = useState("");
  const [includeHidden, setIncludeHidden] = useState(false);
  const [selection, setSelection] = useState<Selected[]>([]);
  const [intro, setIntro] = useState("");
  const [sending, setSending] = useState(false);
  // Price in force in the preview = the one the send uses.
  const now = useRoundedNow(60_000);
  const live = useQuery(api.catalogSend.searchForSend, open ? { organizationId, query, includeHidden, now } : "skip");
  // The list stays on screen while a new search (or the next minute) loads.
  const last = useRef(live);
  if (live !== undefined) last.current = live;
  const result = open ? (live ?? last.current) : undefined;
  const sendProducts = useAction(api.catalogSend.sendProducts);
  const availability = useQuickAvailability();
  const currency = result?.currency ?? "BRL";
  const products = ((result?.products ?? []) as PickerProduct[]).map((p) => withAvailability(p, availability.pending[p._id]));
  const selected = refreshSelection(selection, products);
  const parts = previewParts(selected, intro, currency);
  const warnings = sendWarnings(selected);
  const vocab = useCatalogVocab(organizationId);
  const narrow = useMediaQuery("(max-width: 639px)");
  const { one, many } = vocab;
  const savedName = vocab.labels ? many : undefined;
  useEffect(() => {
    onItemsName?.(savedName);
  }, [savedName, onItemsName]);

  const changeAvailability = async (id: Id<"catalogItems">, next: PickerProduct["availability"]) => {
    if (!(await availability.change(id, next))) return;
    // The snapshot of a chosen item outlives the search that listed it.
    setSelection((current) => current.map((s) => (s.product._id === id ? { ...s, product: withAvailability(s.product, next) } : s)));
  };

  const close = () => {
    if (sending) return;
    setStep("pick");
    setQuery("");
    setIncludeHidden(false);
    setSelection([]);
    setIntro("");
    onClose();
  };

  const send = async (notOnWhatsappAck = false) => {
    setSending(true);
    try {
      const sent = await sendProducts({
        conversationId,
        ...(intro.trim() ? { intro: intro.trim() } : {}),
        items: sendItemsArg(selection),
        ...(notOnWhatsappAck ? { notOnWhatsappAck: true } : {}),
      });
      toast.success(sentToast(sent.products, vocab.labels));
      setSending(false);
      setStep("pick");
      setQuery("");
      setSelection([]);
      setIntro("");
      onClose();
      onSent?.();
    } catch (error) {
      setSending(false);
      if (!interceptNotOnWhatsapp(error, () => void send(true))) {
        toast.error(mutationErrorMessage(error, t`Não foi possível enviar. Tente de novo.`));
      }
    }
  };

  const toggle = (product: PickerProduct) => {
    if (!isSelected(selection, product._id) && !canAddMore(selection)) {
      const max = MAX_PRODUCTS_PER_SEND;
      toast.error(t`Escolha até ${max} ${many} por envio.`);
      return;
    }
    setSelection((current) => toggleProduct(current, product));
  };

  return (
    <Modal open={open} onClose={close} title={step === "pick" ? t`Enviar ${many}` : t`Revisar envio`} className="sm:max-w-xl">
      {step === "pick" ? (
        <div className="space-y-3">
          <SearchInput value={query} onValueChange={setQuery} placeholder={narrow ? t`Buscar` : t`Buscar por nome, marca ou código`} ariaLabel={t`Buscar ${one}`} />
          <FilterChips
            ariaLabel={t`Opções da busca`}
            chips={[{ id: "hidden", label: t`Incluir o que está oculto`, pressed: includeHidden }]}
            onToggle={() => setIncludeHidden((v) => !v)}
          />
          {result === undefined ? (
            <div className="flex justify-center py-8">
              <Spinner size="lg" />
            </div>
          ) : products.length === 0 ? (
            query.trim() ? (
              <p className="py-6 text-center text-sm text-text-secondary"><Trans>Nenhum resultado em {many}.</Trans></p>
            ) : (
              <EmptyState
                icon={Package}
                size="sm"
                title={t`Sem ${many} no catálogo`}
                description={t`Cadastre ou importe ${many} para enviar por aqui.`}
                action={{ label: t`Ver catálogo`, href: TAB_ROUTES.catalog }}
              />
            )
          ) : (
            <ul className="space-y-2">
              {products.map((product) => {
                const chosen = selection.find((s) => s.product._id === product._id);
                const productName = product.name;
                const variantCount = product.variants.length;
                return (
                  <li key={product._id} className={chosenClass(!!chosen)}>
                    <div className="flex items-center gap-3">
                      <Checkbox
                        checked={!!chosen}
                        onChange={() => toggle(product)}
                        aria-label={t`Escolher ${productName}`}
                        containerClassName="items-center coarse:-mx-2 coarse:min-h-11 coarse:min-w-11 coarse:justify-center"
                      />
                      <ProductThumb url={product.imageUrls[0]} />
                      {/* Below `sm` the price drops under the text, so the name keeps the full width. */}
                      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                        <button type="button" onClick={() => toggle(product)} className="min-w-0 text-left sm:flex-1">
                          <span className="block truncate text-sm font-medium text-text-primary sm:line-clamp-2 sm:whitespace-normal">{product.name}</span>
                          <span className="block truncate text-xs text-text-muted">
                            {[product.brand, variantCount > 0 ? t`${variantCount} variações` : null].filter(Boolean).join(" · ") ||
                              t`Sem marca`}
                          </span>
                          <span className="mt-1 flex flex-wrap gap-1">
                            <AvailabilityBadge value={sendAvailability(product, chosen?.variant)} />
                            {product.visibility !== undefined && product.visibility !== "team" && <ManagementBadge />}
                            {!product.visible && <Badge><Trans>Fora do atendimento</Trans></Badge>}
                            {product.imageUrls.length === 0 && <Badge><Trans>Sem foto</Trans></Badge>}
                          </span>
                        </button>
                        <Price product={product} currency={currency} />
                      </div>
                    </div>
                    {chosen && product.variants.length > 0 && (
                      <Select
                        size="sm"
                        label={t`Variação`}
                        value={chosen.variant ?? ""}
                        onValueChange={(variant) => setSelection((current) => setVariant(current, product._id, variant))}
                        options={[{ value: "", label: t`Sem variação` }, ...product.variants.map((v) => ({ value: v.name, label: v.name }))]}
                      />
                    )}
                    <SendItemActions
                      itemId={product._id}
                      itemName={product.name}
                      availability={product.availability}
                      canSetAvailability={product.canSetAvailability === true}
                      saving={availability.pending[product._id] !== undefined}
                      onAvailabilityChange={(next) => void changeAvailability(product._id, next)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t border-border bg-surface-overlay pt-3">
            <span className="text-sm tabular-nums text-text-secondary">{selectionLabel(selection.length)}</span>
            <Button onClick={() => setStep("review")} disabled={selection.length === 0}>
              <Trans>Revisar</Trans>
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <Textarea
            label={t`Mensagem de abertura`}
            showOptional
            autoGrow
            rows={2}
            maxLength={1000}
            value={intro}
            onChange={(e) => setIntro(e.target.value)}
            placeholder={t`Ex.: Separei estas opções para você:`}
          />
          {warnings.length > 0 && (
            <div role="status" className="space-y-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 p-3">
              <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
                <AlertTriangle size={16} aria-hidden="true" className="shrink-0 text-semantic-warning" />
                <Trans>Confira a disponibilidade antes de enviar.</Trans>
              </p>
              <ul className="space-y-1">
                {warnings.map((warning) => (
                  <li key={warning.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-text-primary">{warning.label}</span>
                    <AvailabilityBadge value={warning.availability} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-sm text-text-secondary"><Trans>O cliente vai receber, nesta ordem:</Trans></p>
          <ol className="space-y-2">
            {parts.map((part, index) => (
              <li key={`${part.kind}:${index}`} className="rounded-card border border-border bg-surface-raised p-3">
                {part.kind === "photo" ? (
                  <div className="flex items-center gap-3">
                    <ProductThumb url={part.imageUrl} />
                    <p className="min-w-0 flex-1 whitespace-pre-line text-sm text-text-primary">{part.text}</p>
                    <RemoveButton label={part.items[0].label} onRemove={() => removeItem(part.items[0].code, part.items[0].variant)} />
                  </div>
                ) : part.items.length === 0 ? (
                  <p className="whitespace-pre-line text-sm text-text-primary">{part.text}</p>
                ) : (
                  <ul className="space-y-1">
                    {part.items.map((item) => (
                      <li key={`${item.code}|${item.variant ?? ""}`} className="flex items-center gap-2">
                        <p className="min-w-0 flex-1 text-sm text-text-primary">• {productLine(item.label, item.price, currency)}</p>
                        <RemoveButton label={item.label} onRemove={() => removeItem(item.code, item.variant)} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
          <p className="text-caption text-text-muted">
            {messagesHint(parts.length)} <Trans>Se uma foto não carregar, vai em texto na lista.</Trans>
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setStep("pick")} disabled={sending}>
              <Trans>Voltar</Trans>
            </Button>
            <Button onClick={() => void send()} loading={sending} disabled={selection.length === 0}>
              <Trans><ShoppingBag size={16} aria-hidden="true" />
              Enviar</Trans>
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );

  function removeItem(code: string, variant: string | undefined) {
    const next = selection.filter((s) => !(s.product.code === code && s.variant === variant));
    setSelection(next);
    if (next.length === 0) setStep("pick");
  }
}

const chosenClass = (chosen: boolean) =>
  chosen
    ? "space-y-2 rounded-card border border-brand-500 bg-brand-500/10 p-3"
    : "space-y-2 rounded-card border border-border bg-surface-raised p-3";

function AvailabilityBadge({ value }: { value: PickerProduct["availability"] }) {
  return <Badge variant={AVAILABILITY_BADGE[value]}>{AVAILABILITY_LABELS[value]}</Badge>;
}

function ProductThumb({ url }: { url?: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-sunken text-text-muted">
      {url && !broken ? (
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="h-full w-full object-cover" />
      ) : (
        <Package size={20} aria-hidden="true" />
      )}
    </span>
  );
}

function Price({ product, currency }: { product: PickerProduct; currency: string }) {
  const money = (cents: number) => formatMoney(cents / 100, currency, { fractionDigits: 2 });
  return (
    <span className="shrink-0 tabular-nums sm:text-right">
      {product.compareAtPriceCents !== undefined && (
        <span className="block whitespace-nowrap text-xs text-text-muted line-through">{money(product.compareAtPriceCents)}</span>
      )}
      <span className="block whitespace-nowrap text-sm font-semibold text-text-primary">{catalogPriceLabel(product, money)}</span>
    </span>
  );
}

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Button variant="ghost" size="sm" iconOnly aria-label={t`Tirar ${label}`} onClick={onRemove}>
      <X size={16} aria-hidden="true" />
    </Button>
  );
}
