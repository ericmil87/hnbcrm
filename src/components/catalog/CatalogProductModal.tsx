import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { useQuery } from "convex/react";
import { Package } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { CatalogItemType } from "../../../convex/lib/catalog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { SlideOver } from "@/components/ui/SlideOver";
import { useKeepPrevious } from "@/hooks/useKeepPrevious";
import { useNow } from "@/hooks/useNow";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { catalogVocab, labelsOf } from "@/lib/catalogItemLabel";
import type { OwnerId } from "@/lib/catalogItemScope";
import type { CatalogAccess } from "@/lib/catalogList";
import type { CatalogFieldDef } from "@/lib/catalogListFields";
import { formatCount, formatMoney } from "@/lib/format";
import { ItemFlags } from "./item/ItemFlags";
import { ItemForm } from "./item/ItemForm";
import { ItemHistory } from "./item/ItemHistory";
import { ItemReadView, type ItemDetail } from "./item/ItemReadView";
import { ItemSection } from "./item/ItemSection";

export interface CatalogProductModalProps {
  organizationId: Id<"organizations">;
  /** `null` = new item. */
  itemId: Id<"catalogItems"> | null;
  access: CatalogAccess;
  /** The person's own membership; `null` while loading. */
  me: OwnerId;
  currency: string;
  timeZone: string;
  /** The organization's own fields; `undefined` while loading. */
  defs: readonly CatalogFieldDef[] | undefined;
  /** Tipo inicial de um item novo (a lista filtrada em "Só serviços" abre como serviço). */
  initialItemType?: CatalogItemType;
  /** Nomes já em uso, oferecidos como sugestão. */
  categories?: string[];
  brands?: string[];
  onClose: () => void;
}

/** Item sheet: full screen on the phone, side panel on wide screens. Form for who edits, reading for who only sees. */
export function CatalogProductModal(props: CatalogProductModalProps) {
  // An address with an id that is not an item's makes the query throw: same answer as an item the person does not see.
  return (
    <ErrorBoundary resetKey={props.itemId} fallback={<Sheet title={t`Cadastro não encontrado`} onClose={props.onClose}><NotFound onClose={props.onClose} /></Sheet>}>
      <ItemSheet {...props} />
    </ErrorBoundary>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <SlideOver open onClose={onClose} title={title} className="md:w-[640px] md:max-w-full" bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden">
      {children}
    </SlideOver>
  );
}

function NotFound({ onClose }: { onClose: () => void }) {
  return (
    <EmptyState
      icon={Package}
      title={t`Este cadastro não está disponível`}
      description={t`Ele pode ter sido excluído, ou só outras pessoas veem.`}
      action={{ label: t`Voltar para a lista`, onClick: onClose }}
    />
  );
}

function ItemSheet({ organizationId, itemId, access, me, currency, timeZone, defs, initialItemType = "product", categories = [], brands = [], onClose }: CatalogProductModalProps) {
  // The query gets a rounded clock (a new one is a new subscription); what depends on the minute is worked out here.
  const queryNow = useRoundedNow();
  const now = useNow();
  const detail = useKeepPrevious(useQuery(api.catalog.getItemDetail, itemId ? { organizationId, itemId, now: queryNow } : "skip"), itemId);
  const money = (cents: number) => formatMoney(cents / 100, currency, { fractionDigits: 2 });
  const { one } = catalogVocab(labelsOf(access));
  /** The form puts its own close here: it waits for uploads and discards the files nobody saved. */
  const closeForm = useRef<(() => void) | null>(null);
  const loading = defs === undefined || me === null || (itemId !== null && detail === undefined);
  const title = itemId === null ? t`Adicionar ${one}` : (detail?.item.name ?? (detail === null ? t`Cadastro não encontrado` : t`Carregando…`));

  return (
    <Sheet title={title} onClose={() => (closeForm.current ?? onClose)()}>
      {loading ? (
        <div role="status" aria-label={t`Carregando…`} className="space-y-4 p-4 md:p-6">
          <Skeleton className="w-1/2" />
          <Skeleton variant="card" />
          <Skeleton className="w-2/3" />
        </div>
      ) : detail === null ? (
        <NotFound onClose={onClose} />
      ) : detail && !detail.item.canEdit ? (
        <ReadSheet detail={detail} now={now} timeZone={timeZone} money={money} onClose={onClose} />
      ) : (
        <ItemForm
          organizationId={organizationId}
          detail={detail}
          access={access}
          me={me}
          defs={defs}
          initialItemType={initialItemType}
          categories={categories}
          brands={brands}
          now={now}
          timeZone={timeZone}
          money={money}
          closeRef={closeForm}
          onClose={onClose}
        />
      )}
    </Sheet>
  );
}

function ReadSheet({ detail, now, timeZone, money, onClose }: {
  detail: ItemDetail;
  now: number;
  timeZone: string;
  money: (cents: number) => string;
  onClose: () => void;
}) {
  const [open, setOpen] = useState<"flags" | "history" | null>(null);
  const { openFlags } = detail;
  const flagCount = formatCount(openFlags);
  const itemId = detail.item._id;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-safe pt-4 md:px-6">
      <ItemReadView detail={detail} now={now} timeZone={timeZone} money={money} />
      <div className="mt-5 border-t border-border">
        <ItemSection
          title={t`Sinalizações`}
          summary={openFlags === 0 ? undefined : openFlags === 1 ? t`1 aberta` : t`${flagCount} abertas`}
          lazy
          open={open === "flags"}
          onToggle={(on) => setOpen(on ? "flags" : null)}
        >
          <ItemFlags itemId={itemId} timeZone={timeZone} />
        </ItemSection>
        <ItemSection title={t`Histórico de disponibilidade`} lazy open={open === "history"} onToggle={(on) => setOpen(on ? "history" : null)}>
          <ItemHistory itemId={itemId} timeZone={timeZone} />
        </ItemSection>
      </div>
      <Button variant="secondary" className="my-4 w-full" onClick={onClose}>
        <Trans>Fechar</Trans>
      </Button>
    </div>
  );
}
