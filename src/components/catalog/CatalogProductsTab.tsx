import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { FileDown, FileUp, ListChecks, Package, Plus, SlidersHorizontal, Sparkles, Tags, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton } from "@/components/ui/Skeleton";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import { useInfiniteSentinel } from "@/hooks/useInfiniteSentinel";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNow } from "@/hooks/useNow";
import { useOpenEntityParam } from "@/hooks/useOpenEntityParam";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { usePermissions } from "@/hooks/usePermissions";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { runBulk, type BulkTotals, type ScreenChange } from "@/lib/catalogBulk";
import {
  activeFilterCount,
  AVAILABILITY_FILTER_VALUES,
  ITEM_TYPE_FILTER_VALUES,
  MISSING_VALUES,
  VISIBILITY_VALUES,
  type CatalogFilters,
  type GroupField,
} from "@/lib/catalogFilters";
import { filterFromScreen } from "@/lib/catalogExportUi";
import { catalogVocab, labelsOf } from "@/lib/catalogItemLabel";
import { canCreateItem, ownerOptions, visibilityLabel } from "@/lib/catalogItemScope";
import {
  activeView, CATALOG_VIEWS, collectPages, probeHasItems, serverFilters, serverView, visibleViews,
  type CatalogAccess, type CatalogListRow, type CatalogListView,
} from "@/lib/catalogList";
import { fieldFiltersParam, serverFieldFilters } from "@/lib/catalogListFields";
import { mutationErrorMessage } from "@/lib/errors";
import { formatCount, formatMoney } from "@/lib/format";
import { enumParam, stringParam } from "@/lib/searchParamState";
import { VOCAB } from "@/lib/vocab";
import { CatalogBulkBar, type BulkScopeOptions } from "./CatalogBulkBar";
import { CatalogExportModal } from "./CatalogExportModal";
import { CatalogFlagsNotice, useFlaggedItems } from "./CatalogFlagsNotice";
import { CatalogGroupsModal } from "./CatalogGroupsModal";
import { CatalogImportModal } from "./CatalogImportModal";
import { CatalogListFilters } from "./CatalogListFilters";
import { CatalogProductModal } from "./CatalogProductModal";
import { CatalogRowItem } from "./CatalogRowItem";
import { ProfileAiReviewModal } from "./profile/ProfileAiReviewModal";
import { SetTraitModal } from "./profile/SetTraitModal";
import { useCatalogItems } from "./useCatalogItems";
import { useItemAvailability } from "./useItemAvailability";

const viewParam = enumParam(CATALOG_VIEWS, "todos");
const availabilityParam = enumParam(AVAILABILITY_FILTER_VALUES, "todas");
const itemTypeParam = enumParam(ITEM_TYPE_FILTER_VALUES, "todos");
const visibilityParam = enumParam(VISIBILITY_VALUES, "todos");
const missingParam = enumParam(MISSING_VALUES, "nada");

const ONE_ITEM = { numItems: 1, cursor: null };
const NO_OPTIONS = { categories: [], brands: [], tags: [], partial: false };
/** URL key of each filter. */
const FILTER_PARAMS = { category: "categoria", brand: "marca", tag: "etiqueta", itemType: "tipo", availability: "disp", visibility: "vis", missing: "falta" } as const;

function ListSkeleton() {
  return (
    <div role="status" aria-label={t`Carregando…`} className="divide-y divide-border-subtle overflow-hidden rounded-card border border-border bg-surface-raised">
      {[0, 1, 2, 3, 4].map((n) => (
        <div key={n} className="flex items-center gap-3 p-3">
          <Skeleton className="h-14 w-14 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="w-2/3" />
            <Skeleton className="w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

interface CatalogProductsTabProps {
  organizationId: Id<"organizations">;
  currency: string;
}

export function CatalogProductsTab({ organizationId, currency }: CatalogProductsTabProps) {
  return (
    <ErrorBoundary resetKey={organizationId}>
      <CatalogListGate organizationId={organizationId} currency={currency} />
    </ErrorBoundary>
  );
}

function CatalogListGate({ organizationId, currency }: { organizationId: Id<"organizations">; currency: string }) {
  const access = useQuery(api.catalog.getViewerAccess, { organizationId });
  if (access === undefined) return <ListSkeleton />;
  if (access === null) {
    return <EmptyState icon={Package} title={t`Você não tem acesso ao catálogo`} description={t`Peça a quem administra a organização para liberar.`} />;
  }
  return <CatalogList organizationId={organizationId} currency={currency} access={access} />;
}

function CatalogList({ organizationId, currency, access }: { organizationId: Id<"organizations">; currency: string; access: CatalogAccess }) {
  const shop = access.extensions.shop;
  const now = useNow();
  /** On the phone the field shares the line with "Filtros": the long hint would be cut. */
  const narrow = useMediaQuery("(max-width: 639px)");
  const timeZone = useOrgTimezone(organizationId);
  const { member } = usePermissions(organizationId);
  const me = member?._id ?? null;

  // ── View, search and filters (all in the URL) ──
  const visao = useSearchParamState("visao", viewParam);
  const ownProbe = useQuery(api.catalog.listItems, access.memberItems.enabled ? "skip" : { organizationId, view: "mine", paginationOpts: ONE_ITEM });
  const managementProbe = useQuery(api.catalog.listItems, access.seesManagement ? "skip" : { organizationId, view: "management", paginationOpts: ONE_ITEM });
  const views = visibleViews(access, { items: probeHasItems(ownProbe), management: probeHasItems(managementProbe) });
  const view = activeView(visao.value, views);

  const q = useSearchParamState("q", stringParam);
  const category = useSearchParamState(FILTER_PARAMS.category, stringParam);
  const brand = useSearchParamState(FILTER_PARAMS.brand, stringParam);
  const tag = useSearchParamState(FILTER_PARAMS.tag, stringParam);
  const itemType = useSearchParamState(FILTER_PARAMS.itemType, itemTypeParam);
  const availability = useSearchParamState(FILTER_PARAMS.availability, availabilityParam);
  const visibility = useSearchParamState(FILTER_PARAMS.visibility, visibilityParam);
  const missing = useSearchParamState(FILTER_PARAMS.missing, missingParam);
  const fields = useSearchParamState("campos", fieldFiltersParam);
  const term = q.value ?? "";
  const filters: CatalogFilters = {
    category: category.value,
    brand: brand.value,
    tag: tag.value,
    itemType: itemType.value,
    availability: availability.value,
    visibility: visibility.value,
    missing: missing.value,
  };
  const defs = useQuery(api.catalogFields.listFieldDefs, { organizationId });
  const fieldFilters = useMemo(() => serverFieldFilters(defs ?? [], fields.value), [defs, fields.value]);
  const activeFilters = activeFilterCount(filters) + fieldFilters.length;
  const items = useCatalogItems({
    organizationId,
    view,
    term,
    filters: serverFilters(filters, fieldFilters, { shop }),
    ready: fields.raw === null || defs !== undefined,
  });
  const { rows, phase } = items;
  const options = useQuery(api.catalog.listFilterOptions, { organizationId, view: serverView(view) }) ?? NO_OPTIONS;
  const sentinel = useInfiniteSentinel({ enabled: items.canLoadMore, loading: items.loadingMore, onReach: items.loadMore });

  const setFilter = <K extends keyof typeof FILTER_PARAMS>(key: K, value: CatalogFilters[K]) => {
    const states = { category, brand, tag, itemType, availability, visibility, missing };
    (states[key].set as (next: CatalogFilters[K]) => void)(value);
  };
  const clearFilters = () =>
    category.set(null, { also: { marca: null, etiqueta: null, tipo: null, disp: null, vis: null, falta: null, campos: null } });

  // ── Open item, dialogs ──
  const open = useOpenEntityParam("item");
  const [creating, setCreating] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const canCreate = canCreateItem(access);
  // The names are renamed in the whole catalog, not only in the view on screen.
  const allGroups = useQuery(api.catalog.listFilterOptions, grouping ? { organizationId } : "skip");

  // ── Changes ──
  const convex = useConvex();
  const bulkUpdate = useMutation(api.catalog.bulkUpdateProducts);
  const quickAvailability = useItemAvailability();
  /** Kept as rows, not ids: a selected item stays selected when a search or filter takes it off the screen. */
  const [selected, setSelected] = useState<ReadonlyMap<string, CatalogListRow>>(() => new Map());
  const [failures, setFailures] = useState<BulkTotals["errors"]>(() => []);
  const [profileAction, setProfileAction] = useState<{ kind: "set" | "ai"; ids: Id<"catalogItems">[] } | null>(null);
  const traits = useQuery(api.catalogProfile.listTraits, shop && access.canWrite ? { organizationId } : "skip") ?? [];
  const flagged = useFlaggedItems(organizationId, access);

  const fresh = new Map(rows.map((row) => [row._id as string, row]));
  const selectedRows = [...selected].map(([id, row]) => fresh.get(id) ?? row);
  const selectedIds = selectedRows.map((row) => row._id);
  const editable = rows.filter((row) => row.canEdit);
  const allSelected = editable.length > 0 && editable.every((row) => selected.has(row._id));
  const clearSelection = () => setSelected(new Map());
  const money = (cents: number) => formatMoney(cents / 100, currency, { fractionDigits: 2 });

  const people = useQuery(api.teamMembers.getTeamMembers, access.canEditAll && selected.size > 0 ? { organizationId } : "skip");
  const levels = [...new Set([...access.allowedNewItem.company, ...access.allowedNewItem.own])];
  const scope: BulkScopeOptions | undefined =
    access.canEditAll || levels.length > 1
      ? {
          ...(access.canEditAll ? { owners: ownerOptions(people ?? [], me) } : {}),
          levels: levels.map((value) => ({ value, label: visibilityLabel(value) })),
        }
      : undefined;

  const toggle = (row: CatalogListRow, on: boolean) =>
    setSelected((current) => {
      const next = new Map(current);
      if (on) next.set(row._id, row);
      else next.delete(row._id);
      return next;
    });

  const apply = (ids: Id<"catalogItems">[], change: ScreenChange) =>
    runBulk(ids, (productIds) => bulkUpdate({ organizationId, productIds, change }));

  /** One change in one row, with undo. */
  const quick = async (row: CatalogListRow, change: ScreenChange, undo: ScreenChange, message: string) => {
    try {
      const result = await apply([row._id], change);
      if (result.errors.length > 0) {
        toast.error(tServer(result.errors[0].message));
        return;
      }
      toast.success(message, {
        action: {
          label: t`Desfazer`,
          onClick: () => void apply([row._id], undo).catch((e) => toast.error(mutationErrorMessage(e, t`Não foi possível desfazer.`))),
        },
      });
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar.`));
    }
  };

  const changePrice = (row: CatalogListRow, priceCents: number) => {
    const before: ScreenChange = {
      kind: "price",
      priceCents: row.priceCents,
      ...(row.compareAtPriceCents !== undefined ? { compareAtPriceCents: row.compareAtPriceCents } : {}),
    };
    // O preço "de" só continua quando ainda é maior que o novo.
    const price = money(priceCents);
    void quick(row, { ...before, kind: "price", priceCents }, before, t`Preço alterado para ${price}`);
  };

  /** The names come from the whole catalog, so the items are read here, in pages, and only then changed. */
  const renameGroup = async (field: GroupField, from: string[], to: string) => {
    const ids: Id<"catalogItems">[] = [];
    for (const value of from) {
      if (value === to) continue;
      const found = await collectPages((cursor) =>
        convex.query(api.catalog.listItems, { organizationId, filters: { [field]: value }, paginationOpts: { numItems: 200, cursor } }),
      );
      ids.push(...found.map((row) => row._id));
    }
    return await apply(ids, field === "category" ? { kind: "category", category: to } : { kind: "brand", brand: to });
  };

  const shownCount = formatCount(rows.length);
  const vocab = catalogVocab(labelsOf(access));
  const { one, many } = vocab;
  const shownItems = vocab.of(rows.length);
  const editableCount = formatCount(editable.length);
  const viewLabels: Record<CatalogListView, string> = { todos: t`Tudo`, empresa: t`Da empresa`, meus: t`Em meu nome`, gestao: t`Gestão` };
  const filtering = term.trim() !== "" || activeFilters > 0;

  const emptyList = () => {
    if (filtering) {
      return (
        <EmptyState
          icon={Package}
          title={t`Nada encontrado`}
          description={t`Tente outra palavra ou limpe os filtros.`}
          action={activeFilters > 0 ? { label: t`Limpar filtros`, onClick: clearFilters } : undefined}
        />
      );
    }
    const create = canCreate ? { label: t`Cadastrar ${one}`, onClick: () => setCreating(true) } : undefined;
    if (view === "meus") {
      return <EmptyState icon={Package} title={t`Nada em seu nome ainda`} description={t`O que você cadastrar em seu nome aparece aqui.`} action={create} />;
    }
    if (view === "gestao") {
      return <EmptyState icon={Package} title={t`Nada só para a gestão`} description={t`Aqui fica o que só a gestão e o responsável veem.`} action={create} />;
    }
    if (view === "empresa") {
      return <EmptyState icon={Package} title={t`Nada em nome da empresa`} description={t`Aqui fica o que não tem uma pessoa responsável.`} />;
    }
    return (
      <EmptyState
        icon={Package}
        title={t`Ainda sem ${many}`}
        description={canCreate ? t`Importe uma planilha ou cadastre ${many} aqui.` : undefined}
        action={access.canImport ? { label: t`Importar planilha`, onClick: () => setImporting(true) } : create}
      />
    );
  };

  const body = (
    <div className="space-y-3">
      <div className="flex gap-2">
        <SearchInput
          className="min-w-0 flex-1"
          value={term}
          onValueChange={(v) => q.set(v)}
          placeholder={narrow ? t`Buscar` : t`Buscar por nome, marca, categoria ou código`}
          ariaLabel={t`Buscar no catálogo`}
        />
        <Button variant="secondary" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters}>
          <SlidersHorizontal size={16} aria-hidden="true" />
          {activeFilters > 0 ? t`Filtros (${activeFilters})` : t`Filtros`}
        </Button>
      </div>
      <CatalogListFilters
        open={showFilters}
        onClose={() => setShowFilters(false)}
        filters={filters}
        onChange={setFilter}
        options={options}
        defs={defs ?? []}
        fields={fields.value}
        onFieldsChange={(next) => fields.set(next)}
        shop={shop}
        activeCount={activeFilters}
        onClear={clearFilters}
      />

      {phase === "ready" && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
          <span role="status" className="tabular-nums">
            {items.capped
              ? t`Mostrando só ${shownCount} ${shownItems}, por semelhança com a busca. Digite mais para refinar.`
              : items.complete
                ? `${shownCount} ${shownItems}`
                : t`${shownCount} ${shownItems} até agora`}
          </span>
          {editable.length > 0 && (
            <Checkbox
              id="catalogo-selecionar-todos"
              containerClassName="coarse:min-h-11 items-center"
              label={t`Selecionar tudo o que aparece (${editableCount})`}
              checked={allSelected}
              onChange={(e) => {
                const on = e.target.checked;
                setSelected((current) => {
                  const next = new Map(current);
                  for (const row of editable) {
                    if (on) next.set(row._id, row);
                    else next.delete(row._id);
                  }
                  return next;
                });
              }}
            />
          )}
        </div>
      )}

      {selectedRows.length > 0 && (
        <CatalogBulkBar
          rows={selectedRows}
          categories={options.categories}
          brands={options.brands}
          money={money}
          labels={vocab.labels}
          apply={(change) => apply(selectedIds, change)}
          onClear={clearSelection}
          onFailures={setFailures}
          scope={scope}
          extra={
            traits.length > 0 ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => setProfileAction({ kind: "set", ids: selectedIds })}>
                  <ListChecks size={16} aria-hidden="true" />
                  <Trans>Definir característica</Trans>
                </Button>
                {access.canManage && (
                  <Button size="sm" variant="secondary" onClick={() => setProfileAction({ kind: "ai", ids: selectedIds })}>
                    <Sparkles size={16} aria-hidden="true" />
                    <Trans>Gerar perfil com IA</Trans>
                  </Button>
                )}
              </>
            ) : undefined
          }
        />
      )}
      {failures.length > 0 && <BulkFailures failures={failures} onClose={() => setFailures([])} />}

      {phase === "loading" ? (
        <ListSkeleton />
      ) : phase === "seeking" ? (
        <div className="space-y-2">
          <p role="status" className="text-xs text-text-muted"><Trans>Procurando no catálogo…</Trans></p>
          <ListSkeleton />
        </div>
      ) : phase === "empty" ? (
        emptyList()
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-card border border-border bg-surface-raised">
          {rows.map((stored) => {
            const row = quickAvailability.shown(stored);
            return (
              <li key={row._id}>
                <CatalogRowItem
                  row={row}
                  currency={currency}
                  now={now}
                  timeZone={timeZone}
                  selected={selected.has(row._id)}
                  onSelect={(on) => toggle(stored, on)}
                  onOpen={() => open.open(row._id)}
                  onPrice={(priceCents) => changePrice(stored, priceCents)}
                  onAvailability={(value) => void quickAvailability.setAvailability(row, value)}
                  onQuantity={(quantity) => void quickAvailability.setQuantity(row, quantity)}
                  onVisible={(visible) =>
                    void quick(
                      stored,
                      { kind: "visible", visible },
                      { kind: "visible", visible: stored.visible },
                      visible ? t`Visível no atendimento` : t`Oculto no atendimento`,
                    )
                  }
                />
              </li>
            );
          })}
        </ul>
      )}

      {(items.canLoadMore || (phase === "ready" && items.loadingMore)) && (
        <div ref={sentinel} className="flex justify-center">
          <Button variant="secondary" loading={items.loadingMore} onClick={items.loadMore}>
            <Trans>Carregar mais</Trans>
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      {(canCreate || access.canImport || access.canExport || access.canEditAll) && (
        <div className="flex flex-wrap justify-end gap-2">
          {access.canEditAll && (
            <Button variant="secondary" onClick={() => setGrouping(true)}>
              <Tags size={16} aria-hidden="true" />
              <Trans>Categorias e marcas</Trans>
            </Button>
          )}
          {access.canImport && (
            <Button variant="secondary" onClick={() => setImporting(true)}>
              <FileUp size={16} aria-hidden="true" />
              <Trans>Importar</Trans>
            </Button>
          )}
          {access.canExport && (
            <Button variant="secondary" onClick={() => setExporting(true)}>
              <FileDown size={16} aria-hidden="true" />
              <Trans>Exportar</Trans>
            </Button>
          )}
          {canCreate && (
            <Button onClick={() => setCreating(true)}>
              <Plus size={16} aria-hidden="true" />
              {t`Adicionar ${one}`}
            </Button>
          )}
        </div>
      )}
      <CatalogFlagsNotice items={flagged.items} more={flagged.more} labels={vocab.labels} onOpen={open.open} />

      {views.length > 1 ? (
        <>
          <Tabs
            ariaLabel={t`Quais mostrar`}
            idPrefix="catalogo-visao"
            variant="pills"
            value={view}
            onValueChange={(id) => visao.set(id as CatalogListView)}
            items={views.map((id) => ({ id, label: viewLabels[id] }))}
          />
          <TabPanel id={view} idPrefix="catalogo-visao">{body}</TabPanel>
        </>
      ) : (
        body
      )}

      {profileAction?.kind === "set" && (
        <SetTraitModal
          organizationId={organizationId}
          traits={traits}
          productIds={profileAction.ids}
          onDone={clearSelection}
          onClose={() => setProfileAction(null)}
        />
      )}
      {profileAction?.kind === "ai" && (
        <ProfileAiReviewModal
          organizationId={organizationId}
          traits={traits}
          productIds={profileAction.ids}
          onDone={clearSelection}
          onClose={() => setProfileAction(null)}
        />
      )}
      {(creating || open.id !== null) && (
        <CatalogProductModal
          key={creating ? "novo" : open.id}
          organizationId={organizationId}
          itemId={creating ? null : (open.id as Id<"catalogItems">)}
          access={access}
          me={me}
          currency={currency}
          timeZone={timeZone}
          defs={defs}
          initialItemType={itemType.value === "servicos" ? "service" : "product"}
          categories={options.categories.map((g) => g.value)}
          brands={options.brands.map((g) => g.value)}
          onClose={() => (creating ? setCreating(false) : open.close())}
        />
      )}
      {importing && (
        <CatalogImportModal
          organizationId={organizationId}
          currency={currency}
          onViewHidden={() => visibility.set("ocultos")}
          onClose={() => setImporting(false)}
        />
      )}
      {/* A field filter from the URL only exists once the definitions arrive: opening before that would drop it. */}
      {exporting && (fields.raw === null || defs !== undefined) && (
        <CatalogExportModal
          organizationId={organizationId}
          initialFilter={filterFromScreen(term, filters, { view: serverView(view), fieldFilters })}
          selectedIds={selectedIds}
          onClose={() => setExporting(false)}
        />
      )}
      {grouping && allGroups && (
        <CatalogGroupsModal
          groups={{ category: allGroups.categories, brand: allGroups.brands }}
          labels={vocab.labels}
          rename={renameGroup}
          onClose={() => setGrouping(false)}
        />
      )}
    </div>
  );
}

/** What the server refused in the last bulk change, item by item. */
function BulkFailures({ failures, onClose }: { failures: BulkTotals["errors"]; onClose: () => void }) {
  return (
    <section aria-label={t`Falhas na alteração`} className="rounded-card border border-semantic-error/30 bg-semantic-error/5 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-text-primary"><Trans>Falhas na alteração</Trans></h3>
        <Button size="sm" variant="ghost" iconOnly aria-label={t`Fechar a lista de erros`} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      <ul className="mt-1 space-y-1 text-sm text-text-secondary">
        {failures.map((failure) => (
          <li key={failure.itemId} className="break-words">
            <span className="font-medium text-text-primary">{failure.name}</span>: {tServer(failure.message)}
          </li>
        ))}
      </ul>
    </section>
  );
}
