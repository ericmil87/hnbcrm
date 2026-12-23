import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { CatalogAvailability, CatalogItemType } from "../../../../convex/lib/catalog";
import { effectivePrice } from "../../../../convex/lib/catalogPrice";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import {
  AVAILABILITY_LABELS, EMPTY_CATALOG_FORM, formFromProduct, productFromForm,
  type CatalogFormErrors, type CatalogFormState,
} from "@/lib/catalogForm";
import { imageList } from "@/lib/catalogImages";
import { EMPTY_EXTRAS, extrasArgs, extrasForm, type ItemExtrasErrors, type ItemExtrasForm } from "@/lib/catalogItemExtras";
import { activeFields, fieldsFromTexts, fieldTexts, type FieldTexts } from "@/lib/catalogItemFields";
import { catalogVocab, labelsOf } from "@/lib/catalogItemLabel";
import { rangeForms, rangesFromForms, sameRangeForms, type PriceRangeForm, type RangeErrors } from "@/lib/catalogItemPrices";
import { newItemScope, scopeArgs, visibilityLabel, type ItemScopeState, type OwnerId } from "@/lib/catalogItemScope";
import type { CatalogAccess } from "@/lib/catalogList";
import { itemTypeLabel, type CatalogFieldDef } from "@/lib/catalogListFields";
import { mutationErrorMessage } from "@/lib/errors";
import { formatCount } from "@/lib/format";
import { CatalogImagesField } from "../CatalogImagesField";
import { ConfirmAvailability } from "./ConfirmAvailability";
import { ItemAttachmentsField } from "./ItemAttachments";
import { ItemFieldInputs } from "./ItemFieldInputs";
import { ItemFlags } from "./ItemFlags";
import { ItemBasics, ItemMoreFields } from "./ItemFormParts";
import { ItemHistory } from "./ItemHistory";
import { ItemProfile } from "./ItemProfile";
import type { ItemDetail } from "./ItemReadView";
import { ItemScheduledPrices } from "./ItemScheduledPrices";
import { hasScopeChoice, ItemScopeFields } from "./ItemScopeFields";
import { ItemSection } from "./ItemSection";

type SectionId = "basics" | "fields" | "availability" | "photos" | "files" | "scope" | "prices" | "more" | "history" | "flags";
const OPEN_AT_FIRST: readonly SectionId[] = ["basics", "fields", "availability"];

interface FormProblems {
  basics: CatalogFormErrors;
  fields: Record<string, string>;
  extras: ItemExtrasErrors;
  ranges: Record<string, RangeErrors>;
  rangesMessage: string | null;
}
const NO_PROBLEMS: FormProblems = { basics: {}, fields: {}, extras: {}, ranges: {}, rangesMessage: null };

/** The errors without the ones of what was just edited: the next save checks everything again. */
function without<T extends object>(errors: T, keys: readonly string[]): T {
  const next: Record<string, unknown> = { ...(errors as Record<string, unknown>) };
  for (const key of keys) delete next[key];
  return next as T;
}

export interface ItemFormProps {
  organizationId: Id<"organizations">;
  /** Absent = new item. Follows the server while open; the form starts from the first one received. */
  detail?: ItemDetail;
  access: CatalogAccess;
  me: OwnerId;
  defs: readonly CatalogFieldDef[];
  initialItemType: CatalogItemType;
  categories: string[];
  brands: string[];
  now: number;
  timeZone: string;
  money: (cents: number) => string;
  /** Receives this form's close, for the X, Esc and the area outside the sheet. */
  closeRef: RefObject<(() => void) | null>;
  onClose: () => void;
}

/** Create and edit. Everything is saved by one button; only what the person changed goes to the server where it can. */
export function ItemForm({ organizationId, detail, access, me, defs, initialItemType, categories, brands, now, timeZone, money, closeRef, onClose }: ItemFormProps) {
  const create = useMutation(api.catalog.createProduct);
  const update = useMutation(api.catalog.updateProduct);
  const remove = useMutation(api.catalog.removeProduct);
  const discard = useMutation(api.catalog.discardProductImages);
  const setPrices = useMutation(api.catalogPrices.setScheduledPrices);

  /** The item as it was when the form opened: what "changed" is measured against. */
  const [start] = useState(() => {
    const item = detail?.item;
    return {
      item,
      form: item ? formFromProduct(item) : { ...EMPTY_CATALOG_FORM, itemType: initialItemType },
      texts: fieldTexts(defs, item?.fields),
      extras: item ? extrasForm(item, detail.attachments) : EMPTY_EXTRAS,
      ranges: rangeForms(item?.scheduledPrices, timeZone),
      scope: item ? ({ owner: item.ownerMemberId ?? null, visibility: item.visibility } satisfies ItemScopeState) : undefined,
    };
  });
  const [form, setForm] = useState<CatalogFormState>(start.form);
  const [texts, setTexts] = useState<FieldTexts>(start.texts);
  const [extras, setExtras] = useState<ItemExtrasForm>(start.extras);
  const [ranges, setRanges] = useState<PriceRangeForm[]>(start.ranges);
  const [scope, setScope] = useState<ItemScopeState>(() => start.scope ?? newItemScope(access, me));
  const [problems, setProblems] = useState<FormProblems>(NO_PROBLEMS);
  const [openSections, setOpenSections] = useState<ReadonlySet<SectionId>>(() => new Set(OPEN_AT_FIRST));
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** Uploads running now (photos, attachments). */
  const [sending, setSending] = useState({ photos: false, files: false });
  const uploading = sending.photos || sending.files;
  /** Sent while this form is open; the server deletes the ones no item uses. */
  const photosSent = useRef<Id<"files">[]>([]);
  const filesSent = useRef<Id<"files">[]>([]);
  /** Set when the item is created: another try (prices refused) must update it, not create it twice. */
  const itemId = useRef(start.item?._id);
  /** What the server has: `start` until the first save, then what that save sent. */
  const stored = useRef({ extras: start.extras, scope: start.scope, availability: start.form.availability });

  const clearBasics = (...keys: (keyof CatalogFormState)[]) => setProblems((all) => ({ ...all, basics: without(all.basics, keys) }));
  const set = <K extends keyof CatalogFormState>(key: K, value: CatalogFormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    // Another way of pricing is another set of price fields.
    if (key === "priceMode") clearBasics("price", "compareAtPrice");
    else clearBasics(key);
  };
  const setExtra = <K extends keyof ItemExtrasForm>(key: K, value: ItemExtrasForm[K]) => {
    setExtras((current) => ({ ...current, [key]: value }));
    setProblems((all) => ({ ...all, extras: without(all.extras, [key]) }));
  };
  const { one } = catalogVocab(labelsOf(access));
  const name = start.item?.name ?? "";
  const fieldDefs = activeFields(defs);
  const current = detail?.item && effectivePrice(detail.item, now);
  const currentPrice = current ? money(current.priceCents) : "";
  const currentLabel = current?.label ?? t`Preço agendado`;

  const dropUploads = (fileIds: Id<"files">[]) => {
    if (fileIds.length > 0) void discard({ organizationId, fileIds }).catch(() => undefined);
  };
  const close = () => {
    if (uploading || busy) return;
    dropUploads([...photosSent.current, ...filesSent.current]);
    onClose();
  };
  useEffect(() => {
    closeRef.current = close;
    return () => {
      closeRef.current = null;
    };
  });

  const toggle = (id: SectionId, open: boolean) =>
    setOpenSections((sections) => {
      const next = new Set(sections);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const sectionProps = (id: SectionId) => ({ open: openSections.has(id), onToggle: (open: boolean) => toggle(id, open) });

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const product = productFromForm(form, start.item?.variants, start.item);
    const fields = fieldsFromTexts(defs, texts, start.item?.fields);
    const more = extrasArgs(extras, stored.current.extras);
    const pricesChanged = form.priceMode !== "on_quote" && !sameRangeForms(ranges, start.ranges);
    const prices = pricesChanged ? rangesFromForms(ranges, form.priceMode, timeZone) : null;

    if (!product.ok || !fields.ok || !more.ok || prices?.ok === false) {
      const found: FormProblems = {
        basics: product.ok ? {} : product.errors,
        fields: fields.ok ? {} : fields.errors,
        extras: more.ok ? {} : more.errors,
        ranges: prices?.ok === false ? prices.rows : {},
        rangesMessage: prices?.ok === false ? prices.message : null,
      };
      setProblems(found);
      const sections: SectionId[] = [
        ...(product.ok ? [] : [found.basics.attributes ? ("more" as const) : ("basics" as const)]),
        ...(fields.ok ? [] : ["fields" as const]),
        ...(found.extras.quantity || found.extras.note ? ["availability" as const] : []),
        ...(found.extras.link ? ["files" as const] : []),
        ...(prices?.ok === false ? ["prices" as const] : []),
      ];
      setOpenSections((open) => new Set([...open, ...sections]));
      toast.error(product.ok ? (Object.values(found.fields)[0] ?? Object.values(found.extras)[0] ?? found.rangesMessage ?? t`Revise os campos`) : product.message);
      return;
    }

    setProblems(NO_PROBLEMS);
    setBusy(true);
    let saved = false;
    try {
      const changedScope = scopeArgs(scope, stored.current.scope);
      const { ownerMemberId: _owner, ...ownScope } = changedScope;
      const args = {
        organizationId,
        // Untouched availability goes as it is NOW: someone may have changed it with this form open.
        product: { ...product.product, ...(detail && form.availability === stored.current.availability ? { availability: detail.item.availability } : {}) },
        ...(fieldDefs.length > 0 ? { fields: fields.input } : {}),
        ...more.args,
        // Who only writes their own items never sends an owner: the server uses the person.
        ...(access.canEditAll ? changedScope : ownScope),
        ...(photosSent.current.length > 0 ? { uploadedFileIds: photosSent.current } : {}),
      };
      if (itemId.current) await update({ ...args, productId: itemId.current });
      else itemId.current = await create(args);
      saved = true;
      stored.current = { extras, scope, availability: form.availability };
      if (prices?.ok) await setPrices({ itemId: itemId.current, scheduledPrices: prices.ranges });
      dropUploads(filesSent.current.filter((id) => !extras.attachments.some((file) => file.fileId === id)));
      toast.success(start.item ? t`Alterações salvas` : t`Cadastro criado`);
      onClose();
    } catch (e) {
      if (saved) {
        const reason = mutationErrorMessage(e, t`Tente de novo.`);
        setProblems({ ...NO_PROBLEMS, rangesMessage: reason });
        toggle("prices", true);
        toast.error(t`O cadastro foi salvo, mas o preço agendado não. ${reason}`);
      } else {
        toast.error(mutationErrorMessage(e, t`Não foi possível salvar.`));
      }
    } finally {
      setBusy(false);
    }
  };

  const destroy = async () => {
    if (!start.item) return;
    setBusy(true);
    try {
      await remove({ organizationId, productId: start.item._id });
      toast.success(t`Cadastro excluído`);
      dropUploads([...photosSent.current, ...filesSent.current]);
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível excluir.`));
      setBusy(false);
    }
  };

  // "Sob encomenda" não faz sentido para serviço; um valor antigo continua aparecendo para não sumir.
  const availabilityOptions = Object.entries(AVAILABILITY_LABELS)
    .filter(([value]) => form.itemType !== "service" || value !== "on_request" || form.availability === "on_request")
    .map(([value, label]) => ({ value, label }));
  const photoCount = imageList(form.images).length;
  const photos = formatCount(photoCount);
  const filesCount = extras.attachments.length;
  const files = formatCount(filesCount);
  const openFlags = detail?.openFlags ?? 0;
  const flagCount = formatCount(openFlags);
  const plural = (n: number, single: string, many: string) => (n === 0 ? undefined : n === 1 ? single : many);

  return (
    <>
      <form noValidate onSubmit={(e) => void save(e)} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 md:px-6">
          <ItemSection title={t`Dados básicos`} summary={form.name} invalid={Object.keys(problems.basics).some((key) => key !== "attributes")} {...sectionProps("basics")}>
            <ItemBasics
              typeLabel={itemTypeLabel(fieldDefs)}
              form={form}
              errors={problems.basics}
              set={set}
              categories={categories}
              brands={brands}
              priceNotice={current?.source === "scheduled" ? t`Agora vale ${currentPrice} (${currentLabel}). Este é o preço fora do período.` : null}
            />
          </ItemSection>
          {fieldDefs.length > 0 && (
            <ItemSection title={t`Características`} invalid={Object.keys(problems.fields).length > 0} {...sectionProps("fields")}>
              <ItemFieldInputs
                defs={defs}
                stored={start.item?.fields}
                texts={texts}
                errors={problems.fields}
                onChange={(key, value) => {
                  setTexts((all) => ({ ...all, [key]: value }));
                  setProblems((all) => ({ ...all, fields: without(all.fields, [key]) }));
                }}
              />
            </ItemSection>
          )}
          <ItemSection title={t`Disponibilidade`} summary={AVAILABILITY_LABELS[form.availability]} invalid={Boolean(problems.extras.quantity || problems.extras.note)} {...sectionProps("availability")}>
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Select label={t`Situação`} value={form.availability} onValueChange={(v) => set("availability", v as CatalogAvailability)} options={availabilityOptions} />
                <Input label={t`Quantidade`} inputMode="numeric" placeholder={t`Vazio = não controla`} value={extras.quantity} error={problems.extras.quantity} onChange={(e) => setExtra("quantity", e.target.value)} />
              </div>
              {extras.quantity.trim() === "0" && form.availability === "available" && (
                <p className="text-xs text-text-secondary"><Trans>Com quantidade 0, fica como indisponível.</Trans></p>
              )}
              <Input label={t`Observação`} placeholder={t`Ex.: reservado até sexta`} value={extras.note} error={problems.extras.note} onChange={(e) => setExtra("note", e.target.value)} />
              {detail && <ConfirmAvailability itemId={detail.item._id} checkedAt={detail.item.availabilityCheckedAt} now={now} />}
            </div>
          </ItemSection>
          <ItemSection title={t`Fotos`} summary={plural(photoCount, t`1 foto`, t`${photos} fotos`)} {...sectionProps("photos")}>
            <CatalogImagesField
              organizationId={organizationId}
              value={form.images}
              onChange={(change) => setForm((all) => ({ ...all, images: change(all.images) }))}
              onUploaded={(fileId) => photosSent.current.push(fileId)}
              onBusyChange={(photosBusy) => setSending((all) => ({ ...all, photos: photosBusy }))}
            />
          </ItemSection>
          <ItemSection title={t`Link e anexos`} summary={plural(filesCount, t`1 anexo`, t`${files} anexos`)} invalid={Boolean(problems.extras.link)} {...sectionProps("files")}>
            <div className="space-y-3">
              <Input label={t`Link`} type="url" inputMode="url" placeholder="https://…" value={extras.link} error={problems.extras.link} onChange={(e) => setExtra("link", e.target.value)} />
              <ItemAttachmentsField
                organizationId={organizationId}
                value={extras.attachments}
                onChange={(change) => setExtras((all) => ({ ...all, attachments: change(all.attachments) }))}
                onUploaded={(fileId) => filesSent.current.push(fileId)}
                onBusyChange={(filesBusy) => setSending((all) => ({ ...all, files: filesBusy }))}
              />
            </div>
          </ItemSection>
          {hasScopeChoice(access, scope, me, start.scope) && (
            <ItemSection title={t`Responsável e quem vê`} summary={visibilityLabel(scope.visibility)} lazy {...sectionProps("scope")}>
              <ItemScopeFields organizationId={organizationId} access={access} me={me} value={scope} stored={start.scope} ownerName={start.item?.ownerName} onChange={setScope} />
            </ItemSection>
          )}
          {form.priceMode !== "on_quote" && (
            <ItemSection title={t`Preço agendado`} summary={ranges.length > 0 ? formatCount(ranges.length) : undefined} invalid={problems.rangesMessage !== null} {...sectionProps("prices")}>
              <ItemScheduledPrices value={ranges} onChange={(next) => {
                setRanges(next);
                setProblems((all) => ({ ...all, ranges: {}, rangesMessage: null }));
              }} errors={problems.ranges} message={problems.rangesMessage} now={now} timeZone={timeZone} />
            </ItemSection>
          )}
          <ItemSection title={t`Variações, códigos e etiquetas`} invalid={Boolean(problems.basics.attributes)} {...sectionProps("more")}>
            <div className="space-y-3">
              {access.extensions.shop && (
                <ItemProfile
                  organizationId={organizationId}
                  itemId={start.item?._id}
                  canSuggest={access.canManage}
                  attributes={form.attributes}
                  onChange={(change) => {
                    setForm((all) => ({ ...all, attributes: change(all.attributes) }));
                    clearBasics("attributes");
                  }}
                />
              )}
              <ItemMoreFields form={form} errors={problems.basics} set={set} />
            </div>
          </ItemSection>
          {start.item && (
            <>
              <ItemSection title={t`Sinalizações`} summary={plural(openFlags, t`1 aberta`, t`${flagCount} abertas`)} lazy {...sectionProps("flags")}>
                <ItemFlags itemId={start.item._id} timeZone={timeZone} />
              </ItemSection>
              <ItemSection title={t`Histórico de disponibilidade`} lazy {...sectionProps("history")}>
                <ItemHistory itemId={start.item._id} timeZone={timeZone} />
              </ItemSection>
              <Button type="button" variant="ghost" className="my-3 text-semantic-error" disabled={busy} onClick={() => setConfirming(true)}>
                <Trash2 size={16} aria-hidden="true" />
                {t`Excluir ${one}`}
              </Button>
            </>
          )}
        </div>
        <div className="flex shrink-0 gap-2 border-t border-border bg-surface-raised px-4 pt-3 md:px-6" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
          <Button type="button" variant="secondary" className="flex-1" disabled={uploading || busy} onClick={close}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button type="submit" className="flex-1" loading={busy} disabled={uploading}>
            {uploading ? <Trans>Enviando arquivos…</Trans> : <Trans>Salvar</Trans>}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => void destroy()}
        title={t`Excluir ${one}?`}
        description={t`“${name}” sai do catálogo. Não dá para desfazer.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />
    </>
  );
}
