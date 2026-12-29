import { EmptyState } from "@/components/ui/EmptyState";
import React, { useState, useMemo, useRef, useCallback, useEffect } from "react";
import { useOutletContext } from "react-router";
import { useQuery, useMutation } from "convex/react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  closestCorners,
  pointerWithin,
  rectIntersection,
  DragEndEvent,
  DragStartEvent,
  type CollisionDetection,
} from "@dnd-kit/core";
import { t } from "@lingui/core/macro";
import { toast } from "sonner";
import { Kanban, Plus } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { usePageTitle } from "@/hooks/usePageTitle";
import { usePermissions } from "@/hooks/usePermissions";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useInboxChannelAccounts } from "@/hooks/useInboxChannelAccounts";
import { useChannelOwnerNames } from "@/hooks/useChannelOwnerNames";
import { useFunnelUrlState } from "@/hooks/useFunnelUrlState";
import { useFunnelCardPrefs } from "@/hooks/useFunnelCardPrefs";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { planMove } from "@/lib/funnelMove";
import { funnelCapNotice } from "@/lib/funnelCap";
import { VOCAB } from "@/lib/vocab";
import {
  funnelNumberArgs,
  funnelNumberForQuery,
  funnelNumberOptions,
  showFunnelNumberFilter,
} from "@/lib/memberScopeUi";
import { assignableMembers } from "@/lib/teamMembers";
import {
  activeFilterCount,
  defaultSortOrder,
  filterLeads,
  noContactDaysOf,
  normalizeFunnelFilters,
  sortLeads,
  type SortOrder,
} from "@/lib/funnelFilters";
import { filterByChannel, funnelLeadSource } from "@/lib/funnelLeadSource";
import { NO_CONTACT_NOW_STEP_MS } from "@/lib/noContactAttention";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { SpotlightTooltip } from "@/components/onboarding/SpotlightTooltip";
import { ErrorBoundary } from "../ErrorBoundary";
import { LeadDetailPanel } from "../LeadDetailPanel";
import { LeadsListView, type LeadSortKey } from "../leads/LeadsListView";
import { LeadsBulkActionBar } from "../leads/LeadsBulkActionBar";
import { LeadCardView } from "./LeadCard";
import { StageColumn } from "./StageColumn";
import { QuickAddLead } from "./QuickAddLead";
import { StageEditPopover } from "./StageEditPopover";
import { AddStageColumn } from "./AddStageColumn";
import { LeadDeepLinkResolver } from "./LeadDeepLinkResolver";
import { FunnelToolbar } from "./FunnelToolbar";
import { FunnelCapNotice } from "./FunnelCapNotice";
import {
  NoContactArchivedNotice,
  NoContactEmptyState,
  NoContactClockNotice,
  NoContactTruncatedNotice,
} from "./NoContactFilterField";
import { FunnelDialogs, type FunnelDialog, type PendingClose } from "./FunnelDialogs";
import { useFunnelBulkActions } from "./useFunnelBulkActions";
import { track } from "@/lib/analytics";
import { useTrackSearchNoResults } from "@/lib/analytics/after";

// Custom collision detection: prefer the column under the pointer, then any
// column the dragged card overlaps, falling back to closest corners. This makes
// dropping feel precise instead of "snapping" to an unexpected column.
const collisionDetectionStrategy: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  if (pointerCollisions.length > 0) return pointerCollisions;

  const rectCollisions = rectIntersection(args);
  if (rectCollisions.length > 0) return rectCollisions;

  return closestCorners(args);
};

export function FunnelPage() {
  usePageTitle(VOCAB.funnel.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { can, role } = usePermissions(organizationId);
  const canDeleteLeads = can("leads", "full");

  const boards = useQuery(api.boards.getBoards, { organizationId });
  const {
    filters: urlFilters,
    setFilters,
    clearFilters,
    leadParam,
    selectedBoardId,
    setSelectedBoardId,
    selectedLeadId,
    openLeadPanel,
    closeLeadPanel,
    handleDeepLinkLead,
  } = useFunnelUrlState(organizationId, boards);
  const viewMode = urlFilters.view;
  const [cardPrefs, setCardPrefs] = useFunnelCardPrefs(organizationId);

  const [dialog, setDialog] = useState<FunnelDialog | null>(null);
  const [quickAddStageId, setQuickAddStageId] = useState<Id<"stages"> | null>(null);
  const [draggedLeadId, setDraggedLeadId] = useState<Id<"leads"> | null>(null);
  const [stageMenuId, setStageMenuId] = useState<Id<"stages"> | null>(null);
  // Botão "Menu da etapa" que abriu o popover (âncora do `Popover`).
  const stageMenuAnchorRef = useRef<HTMLElement | null>(null);
  const [pendingClose, setPendingClose] = useState<PendingClose | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [sortKey, setSortKey] = useState<LeadSortKey>("updatedAt");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");

  // Unidade (MVP Central — só com o módulo `units` ligado na org).
  const { modules: orgModules } = useOrgModules(organizationId);
  const units = useQuery(api.units.listUnits, orgModules.units ? { organizationId } : "skip");

  const teamMembers = useQuery(api.teamMembers.getTeamMembers, { organizationId });

  // Carteira por responsável: o filtro "Número" só existe com o módulo ligado para quem vê a org
  // inteira. Fora disso nada é assinado e o Funil consulta exatamente como antes.
  const showNumberFilter = showFunnelNumberFilter({
    moduleOn: orgModules.memberScope,
    role,
    canViewSettings: can("settings", "view"),
  });
  const { accounts: numberAccounts, isLoading: numberAccountsLoading } = useInboxChannelAccounts(
    showNumberFilter ? organizationId : null
  );
  const ownerNames = useChannelOwnerNames(organizationId, showNumberFilter, showNumberFilter);
  const numberOptions = useMemo(
    () => (showNumberFilter ? funnelNumberOptions(numberAccounts, ownerNames) : null),
    [showNumberFilter, numberAccounts, ownerNames]
  );

  // Id de responsável/unidade/número que não existe mais na org vale como "todos".
  const filters = useMemo(
    () =>
      normalizeFunnelFilters(urlFilters, {
        memberIds: teamMembers?.map((m) => m._id),
        unitIds: orgModules.units ? units?.map((u) => u._id) : undefined,
        numberIds: !showNumberFilter
          ? []
          : numberAccountsLoading
            ? undefined
            : numberAccounts.map((a) => a._id),
      }),
    [urlFilters, teamMembers, units, orgModules.units, showNumberFilter, numberAccounts, numberAccountsLoading]
  );
  // Só leva `channelConfigId` com um número escolhido: sem filtro a chave do cache é a de sempre.
  const numberArgs = useMemo(
    () => funnelNumberArgs<Id<"channelConfigs">>(
        funnelNumberForQuery(showNumberFilter, numberAccountsLoading, filters.numero)
      ),
    [showNumberFilter, numberAccountsLoading, filters.numero]
  );

  const bulk = useFunnelBulkActions(organizationId, showArchived);

  const allBoards = useQuery(api.boards.getBoards, { organizationId, includeArchived: true });
  const archivedBoards = useMemo(
    () => (allBoards ?? []).filter((b) => !!b.archivedAt),
    [allBoards]
  );
  // Contador leve por board (só leads ativos, teto de 500) para o seletor.
  const leadCounts = useQuery(api.boards.getLeadCountsByBoard, { organizationId, ...numberArgs });
  const leadCountByBoard = useMemo(
    () =>
      new Map(
        (leadCounts ?? []).map((b) => [b.boardId, b.capped ? `${b.count}+` : String(b.count)])
      ),
    [leadCounts]
  );
  const stages = useQuery(
    api.boards.getStages,
    selectedBoardId ? { boardId: selectedBoardId } : "skip"
  );
  // Mesmos args na assinatura e no optimistic update (senão o arrastar não acha a query).
  // Filtro "Sem contato nosso há N dias": lista própria vinda do servidor (`funnelLeadSource` decide a
  // consulta; arquivados e relógio inválido caem em `getLeads`, com aviso).
  const noContactNow = useRoundedNow(NO_CONTACT_NOW_STEP_MS);
  const source = funnelLeadSource({
    organizationId,
    boardId: selectedBoardId,
    days: noContactDaysOf(filters),
    showArchived,
    now: noContactNow,
    numberArgs,
  });
  // Mesmos args na assinatura e no optimistic update (senão o arrastar não acha a query).
  const leadsQueryArgs = source.leadsArgs;
  const noContactArgs = source.noContactArgs;
  const noContactDays = source.useNoContact ? noContactDaysOf(filters) : null;
  const noContactResult = useQuery(api.leads.getLeadsWithoutTeamContact, noContactArgs ?? "skip");
  const allLeads = useQuery(api.leads.getLeads, source.useNoContact ? "skip" : (leadsQueryArgs ?? "skip"));
  // A consulta do filtro não recebe o número: o corte por número é feito aqui.
  const leads = (
    source.useNoContact
      ? filterByChannel(noContactResult?.leads as Array<{ channelConfigId?: string }> | undefined, numberArgs.channelConfigId)
      : allLeads
  ) as typeof allLeads;
  // Filtro "Responsável" corta os leads carregados no cliente (por `assignee._id`, o mesmo campo de `filterLeads`): removido só vira opção se ainda tem lead aqui.
  const assigneeIdsInUse = useMemo(
    () => (leads ?? []).map((l) => l.assignee?._id),
    [leads]
  );
  const truncatedStageIds = new Set<string>(noContactDays !== null ? (noContactResult?.truncatedStageIds ?? []) : []);

  // Teto do getLeads: avisa quando a lista bateu no limite e a contagem do funil diz que há mais.
  const capNotice =
    noContactDays !== null
      ? null
      : funnelCapNotice({
          loaded: leads?.length,
          counts: leadCounts?.find((b) => b.boardId === selectedBoardId),
          showArchived,
        });

  const moveLeadToStage = useMutation(api.leads.moveLeadToStage).withOptimisticUpdate(
    (localStore, args) => {
      if (!leadsQueryArgs) return;
      const queryArgs = leadsQueryArgs;
      const existing = localStore.getQuery(api.leads.getLeads, queryArgs);
      if (existing) {
        localStore.setQuery(
          api.leads.getLeads,
          queryArgs,
          existing.map((lead) =>
            lead._id === args.leadId ? { ...lead, stageId: args.stageId } : lead
          )
        );
      }
      // Mesma lista no filtro "sem contato": o card muda de coluna na hora.
      if (noContactArgs) {
        const sem = localStore.getQuery(api.leads.getLeadsWithoutTeamContact, noContactArgs);
        if (sem) {
          localStore.setQuery(api.leads.getLeadsWithoutTeamContact, noContactArgs, {
            ...sem,
            leads: (sem.leads as typeof allLeads & unknown[]).map((lead) =>
              lead._id === args.leadId ? { ...lead, stageId: args.stageId } : lead
            ),
          });
        }
      }
    }
  );
  const updateStage = useMutation(api.boards.updateStage);
  const deleteStage = useMutation(api.boards.deleteStage);
  const createStage = useMutation(api.boards.createStage);

  // Suppress the click that fires immediately after a drag ends.
  const justDraggedRef = useRef(false);

  // DnD Sensors. Em toque (D4) não há arrasto: ele brigava com a rolagem
  // horizontal do quadro; o mouse continua arrastando e o toque usa as setas.
  const coarsePointer = useMediaQuery("(pointer: coarse)");
  const pointerSensor = useSensor(coarsePointer ? MouseSensor : PointerSensor, {
    activationConstraint: { distance: 8 },
  });
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } });
  // `useSensors` ignores undefined: no TouchSensor registered on coarse pointers.
  const sensors = useSensors(pointerSensor, coarsePointer ? undefined : touchSensor);

  // Card que acabou de chegar numa coluna (destaque breve + rolagem até ela).
  const [highlightedLeadId, setHighlightedLeadId] = useState<Id<"leads"> | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (highlightTimer.current) clearTimeout(highlightTimer.current); }, []);

  const clearHighlight = useCallback(() => {
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = null;
    setHighlightedLeadId(null);
  }, []);

  const revealLead = useCallback((leadId: Id<"leads">) => {
    setHighlightedLeadId(leadId);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightedLeadId(null), 1600);
    // Depois do render do optimistic update o card já está na coluna de destino.
    requestAnimationFrame(() => {
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      document
        .querySelector(`[data-lead-id="${leadId}"]`)
        ?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", inline: "nearest", block: "nearest" });
    });
  }, []);

  // Sempre o último `leads`: o "Desfazer" do toast relê o estado atual.
  const leadsRef = useRef(leads);
  leadsRef.current = leads;

  const filteredLeads = useMemo(
    () => filterLeads(leads, filters, orgModules.units),
    [leads, filters, orgModules.units]
  );
  useTrackSearchNoResults("leads", filters.q, filters.q.length >= 2 && leads !== undefined && filteredLeads.length === 0);
  // Sort for the list view (Kanban keeps stage-grouped order)
  const sortedLeads = useMemo(
    () => sortLeads(filteredLeads, sortKey, sortOrder),
    [filteredLeads, sortKey, sortOrder]
  );

  const allSelected = sortedLeads.length > 0 && bulk.selectedLeadIds.size === sortedLeads.length;

  const handleSort = (key: LeadSortKey) => {
    if (key === sortKey) {
      setSortOrder((o) => (o === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortOrder(defaultSortOrder(key));
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    setDraggedLeadId(event.active.id as Id<"leads">);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDraggedLeadId(null);

    // Flag the just-finished drag so the card's onClick doesn't open the panel.
    justDraggedRef.current = true;
    setTimeout(() => {
      justDraggedRef.current = false;
    }, 150);

    const { active, over } = event;
    if (!over || active.id === over.id) return;

    requestMove(active.id as Id<"leads">, over.id as Id<"stages">);
  };

  // Única porta de movimentação (arrasto e setas): etapa Ganho/Perdido pede o
  // motivo; as demais movem na hora (o optimistic update assenta o card) com
  // "Desfazer" quando a etapa de origem é aberta. `reveal` (setas e menu) rola
  // até o card e o destaca; no arrasto o usuário já está olhando para ele.
  const requestMove = (leadId: Id<"leads">, stageId: Id<"stages">, opts?: { reveal?: boolean; via?: "drag" | "button" }) => {
    const lead = leads?.find((l) => l._id === leadId);
    const plan = planMove(lead, stages, stageId);
    const targetStage = stages?.find((s) => s._id === stageId);
    if (plan === "noop" || !lead || !targetStage) return;

    if (plan === "close") {
      setPendingClose({
        leadId,
        stageId,
        isWon: !!targetStage.isClosedWon,
        currentValue: lead.value,
      });
      return;
    }

    const originStageId = lead.stageId;
    const nomeEtapa = targetStage.name;
    const promise = moveLeadToStage({ leadId, stageId });
    if (opts?.reveal) revealLead(leadId);
    promise
      .then(() => {
        track("lead_stage_moved", { via: opts?.via ?? "drag" });
        toast.success(t`Movido para ${nomeEtapa}`, {
          action: plan.undo
            ? {
                label: t`Desfazer`,
                onClick: () => {
                  // Só desfaz se o lead ainda está onde o movemos.
                  const current = leadsRef.current?.find((l) => l._id === leadId);
                  if (!current || current.stageId !== stageId) {
                    toast(t`O lead já mudou de etapa`);
                    return;
                  }
                  const undo = moveLeadToStage({ leadId, stageId: originStageId });
                  if (opts?.reveal) revealLead(leadId);
                  undo.catch(() => {
                    clearHighlight();
                    toast.error(t`Não foi possível mover o lead.`);
                  });
                },
              }
            : undefined,
        });
      })
      .catch(() => {
        clearHighlight();
        toast.error(t`Não foi possível mover o lead.`);
      });
  };

  const closeDialog = useCallback(() => setDialog(null), []);
  const openDialog = useCallback((next: FunnelDialog) => setDialog(next), []);
  const selectBoard = useCallback(
    (boardId: Id<"boards">) => setSelectedBoardId(boardId),
    [setSelectedBoardId]
  );

  const selectedBoard = boards?.find((b) => b._id === selectedBoardId);
  const noContactLoaded = noContactDays !== null && noContactResult !== undefined;
  // `readCapped`: a leitura do servidor não cobriu tudo (carteira grande ou etapas demais).
  const noContactReadCapped = noContactLoaded && noContactResult.readCapped;
  const noContactTruncated = noContactLoaded && (noContactResult.truncated || noContactReadCapped);
  // Lista vazia só afirma "nenhum lead" quando o servidor não cortou nada; cortada, fica só o aviso.
  const noContactEmpty = noContactLoaded && filteredLeads.length === 0;
  const draggedLead = leads?.find((l) => l._id === draggedLeadId);

  if (!boards) {
    return (
      <div className="flex justify-center items-center h-64">
        <Spinner size="lg" />
      </div>
    );
  }

  if (boards.length === 0) {
    return (
      <>
        <EmptyState
          icon={Kanban}
          title={VOCAB.funnel.empty.title}
          description={VOCAB.funnel.empty.hint}
          action={{ label: t`Criar funil`, onClick: () => openDialog({ kind: "createBoard" }) }}
        />
        <FunnelDialogs
          organizationId={organizationId}
          selectedBoardId={selectedBoardId}
          selectedBoard={selectedBoard}
          dialog={dialog}
          onCloseDialog={closeDialog}
          onBoardArchived={() => {}}
          onBoardDeleted={() => {}}
          selectedLeadIds={bulk.selectedLeadIds}
          onBulkDeleted={() => {}}
          pendingBulk={null}
          onClearPendingBulk={() => {}}
          bulkLoss={null}
          pendingClose={null}
          onClearPendingClose={() => {}}
        />
      </>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetectionStrategy}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div className="h-full flex flex-col">
        <SpotlightTooltip spotlightId="board" organizationId={organizationId} />

        <FunnelToolbar
          selector={{
            boards,
            archivedBoards,
            leadCountByBoard,
            selectedBoardId,
            onSelectBoard: selectBoard,
            onOpenDialog: openDialog,
            canCreateLead: can("leads", "edit_own"),
          }}
          filters={filters}
          onFiltersChange={setFilters}
          onClearFilters={clearFilters}
          cardPrefs={cardPrefs}
          onCardPrefsChange={setCardPrefs}
          teamMembers={teamMembers}
          assigneeIdsInUse={assigneeIdsInUse}
          units={orgModules.units ? (units ?? null) : null}
          numberOptions={numberOptions}
          showArchived={showArchived}
          onToggleArchived={() => {
            setShowArchived((v) => !v);
            bulk.clearSelection();
          }}
        />

        {capNotice && <FunnelCapNotice notice={capNotice} />}
        {noContactTruncated && <NoContactTruncatedNotice readCapped={noContactReadCapped} />}
        {source.clockNotice && <NoContactClockNotice />}
        {source.archivedNotice && <NoContactArchivedNotice />}
        {noContactEmpty && !noContactTruncated && noContactDays !== null && (
          <NoContactEmptyState days={noContactDays} withOtherFilters={activeFilterCount(filters) > 1} />
        )}

        {/* Kanban Board */}
        {stages && viewMode === "board" && !noContactEmpty && (
          <div className="flex-1 overflow-x-auto">
            <div
              className={cn(
                "flex gap-6 h-full min-w-max pb-6",
                // Snap + smooth scroll get in the way of dnd-kit's edge auto-scroll,
                // so drop them entirely while a drag is in progress.
                draggedLeadId === null && "scroll-smooth snap-x snap-proximity"
              )}
            >
              {stages.map((stage) => {
                const stageLeads = filteredLeads?.filter((lead) => lead.stageId === stage._id) || [];
                const totalValue = stageLeads.reduce((sum, lead) => sum + lead.value, 0);

                return (
                  <div key={stage._id} data-stage-id={stage._id} className="flex-shrink-0 w-80 relative">
                    {quickAddStageId === stage._id && (
                      <QuickAddLead
                        stageId={stage._id}
                        boardId={selectedBoardId!}
                        organizationId={organizationId}
                        onClose={() => setQuickAddStageId(null)}
                      />
                    )}
                    <StageColumn
                      stage={stage}
                      leads={stageLeads}
                      totalValue={totalValue}
                      isDragActive={draggedLeadId !== null}
                      justDraggedRef={justDraggedRef}
                      cardPrefs={cardPrefs}
                      countCapped={truncatedStageIds.has(stage._id)}
                      stages={stages}
                      onMoveLead={(leadId, stageId) => requestMove(leadId, stageId, { reveal: true, via: "button" })}
                      highlightedLeadId={highlightedLeadId}
                      onLeadClick={(leadId) => openLeadPanel(leadId)}
                      onQuickAdd={() => setQuickAddStageId(stage._id)}
                      onStageMenu={(e: React.MouseEvent) => {
                        stageMenuAnchorRef.current = e.currentTarget as HTMLElement;
                        setStageMenuId((cur) => (cur === stage._id ? null : stage._id));
                      }}
                    />

                    {/* Stage Menu */}
                    {stageMenuId === stage._id && (
                      <StageEditPopover
                        stage={stage}
                        anchor={stageMenuAnchorRef}
                        onClose={() => setStageMenuId(null)}
                        onUpdate={(stageId, updates) => {
                          toast.promise(
                            updateStage({ stageId, ...updates }),
                            {
                              loading: t`Atualizando…`,
                              success: t`Etapa atualizada`,
                              error: t`Não foi possível atualizar.`,
                            }
                          );
                        }}
                        onDelete={(stageId) => {
                          toast.promise(deleteStage({ stageId }), {
                            loading: t`Excluindo…`,
                            success: t`Etapa excluída`,
                            error: (e) => e.message || t`Não foi possível excluir.`,
                          });
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {/* Add Stage Column */}
              {selectedBoardId && (
                <AddStageColumn
                  boardId={selectedBoardId}
                  onAddStage={(name, color) => {
                    toast.promise(
                      createStage({ boardId: selectedBoardId, name, color }),
                      {
                        loading: t`Criando etapa…`,
                        success: t`Etapa criada`,
                        error: t`Não foi possível criar a etapa.`,
                      }
                    );
                  }}
                />
              )}
            </div>
          </div>
        )}

        {/* List view */}
        {viewMode === "list" && !noContactEmpty && (
          <div className="flex-1 overflow-y-auto pb-24">
            <LeadsListView
              leads={sortedLeads}
              selectedIds={bulk.selectedLeadIds}
              onToggleSelect={bulk.toggleSelectLead}
              onToggleSelectAll={() => bulk.toggleSelectAll(sortedLeads.map((l) => l._id as string))}
              allSelected={allSelected}
              sortKey={sortKey}
              sortOrder={sortOrder}
              onSort={handleSort}
              onRowClick={(id) => openLeadPanel(id as Id<"leads">)}
            />
          </div>
        )}

        {/* Drag Overlay */}
        <DragOverlay>
          {draggedLead ? <LeadCardView lead={draggedLead} variant="overlay" prefs={cardPrefs} /> : null}
        </DragOverlay>
      </div>

      {/* Bulk action bar (list view) */}
      {viewMode === "list" && bulk.selectedLeadIds.size > 0 && (
        <LeadsBulkActionBar
          count={bulk.selectedLeadIds.size}
          stages={(stages ?? []).map((s) => ({ _id: s._id, name: s.name, color: s.color }))}
          teamMembers={assignableMembers(teamMembers).map((m) => ({ _id: m._id, name: m.name, type: m.type }))}
          onMove={(id) => bulk.handleBulkMove(id, !!stages?.find((s) => s._id === id)?.isClosedLost)}
          onAssign={bulk.handleBulkAssign}
          onAddTag={bulk.handleBulkAddTag}
          onArchive={bulk.handleBulkArchive}
          archiveLabel={showArchived ? t`Desarquivar` : t`Arquivar`}
          onDelete={() => openDialog({ kind: "bulkDelete" })}
          canDelete={canDeleteLeads}
          onClear={bulk.clearSelection}
        />
      )}

      {/* Deep-link ?lead= (vindo de Tarefas, Conversas, etc.) */}
      {leadParam && (
        <ErrorBoundary key={leadParam} fallback={<></>}>
          <LeadDeepLinkResolver
            leadId={leadParam as Id<"leads">}
            onResolve={handleDeepLinkLead}
          />
        </ErrorBoundary>
      )}

      {/* Lead Detail Panel */}
      {selectedLeadId && (
        <LeadDetailPanel
          leadId={selectedLeadId}
          organizationId={organizationId}
          onClose={closeLeadPanel}
        />
      )}

      <FunnelDialogs
        organizationId={organizationId}
        selectedBoardId={selectedBoardId}
        selectedBoard={selectedBoard}
        dialog={dialog}
        onCloseDialog={closeDialog}
        onBoardArchived={() => {
          setSelectedBoardId(null);
          closeDialog();
        }}
        onBoardDeleted={(boardId) => {
          closeDialog();
          setSelectedBoardId((cur) => (cur === boardId ? null : cur));
        }}
        selectedLeadIds={bulk.selectedLeadIds}
        onBulkDeleted={() => {
          bulk.clearSelection();
          closeDialog();
        }}
        pendingBulk={bulk.pendingBulk}
        onClearPendingBulk={() => bulk.setPendingBulk(null)}
        bulkLoss={bulk.bulkLoss}
        pendingClose={pendingClose}
        onClearPendingClose={() => setPendingClose(null)}
      />
    </DndContext>
  );
}
