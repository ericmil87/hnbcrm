import { t } from "@lingui/core/macro";
import { useState } from "react";
import { BulkIgnoreDialog } from "@/components/privateContacts/BulkIgnoreDialog";
import { useOrgModules } from "@/hooks/useOrgModules";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { PRIVATE_CONTACTS_COPY, PRIVATE_CONTACTS_PANEL_ID, canOfferIgnore, capBulkIgnore } from "@/lib/privateContactsUi";
import { useNavigate, useOutletContext } from "react-router";
import { CheckSquare, Plus, SlidersHorizontal } from "lucide-react";
import { accountBadgeLabel, channelLabel, shouldShowAccount } from "@/lib/channelAccounts";
import {
  applyInboxChip,
  applyRelationFilter,
  countUnreadConversations,
  inboxFilterChips,
  inboxMoreFilters,
  listShowsAi,
} from "@/lib/inboxState";
import { bulkRelationSheetTitle, bulkRelationTargets, commonCurrentRelation } from "@/lib/contactRelationList";
import { CONTACT_RELATION_LABEL, type ContactRelation } from "@/lib/contactRelationUi";
import { stageNameById } from "@/lib/inboxStageFilter";
import { TAB_ROUTES } from "@/lib/routes";
import { cn } from "@/lib/utils";
import type { FilterChip } from "@/components/ui/FilterChips";
import type { useBulkConversationSelection } from "@/hooks/useBulkConversationSelection";
import type { useConversationList } from "@/hooks/useConversationList";
import type { useInboxFilters } from "@/hooks/useInboxFilters";
import { AttentionBanner } from "@/components/inbox/AttentionBanner";
import { ConversationList } from "@/components/inbox/ConversationList";
import type { ConversationListEntry } from "@/components/inbox/ConversationListItem";
import { InboxQueueBar } from "@/components/inbox/central/InboxQueueBar";
import { InboxAiFilterSheet } from "@/components/inbox/InboxAiFilterSheet";
import { StageFilterSheet, useStageGroups } from "@/components/inbox/InboxStageFilter";
import { InboxFiltersSheet, hasSheetFilters } from "@/components/inbox/InboxFiltersSheet";
import { InboxMoreFiltersButton } from "@/components/inbox/InboxMoreFilters";
import { ContactRelationSheet } from "@/components/contacts/ContactRelationSheet";
import { useBulkContactRelation } from "@/components/contacts/useBulkContactRelation";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { usePageHeader } from "@/components/layout/pageHeader";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNow } from "@/hooks/useNow";
import { usePermissions } from "@/hooks/usePermissions";
import { useListPreviews } from "@/components/inbox/useListPreviews";
import type { AppOutletContext } from "@/components/layout/AuthLayout";

interface InboxListColumnProps {
  className?: string;
  conversations: ConversationListEntry[];
  selectedId: string | null;
  labelById: React.ComponentProps<typeof ConversationList>["labelById"];
  filters: ReturnType<typeof useInboxFilters>;
  list: ReturnType<typeof useConversationList>;
  bulk: ReturnType<typeof useBulkConversationSelection>;
  attentionCount: number;
  showKindFilter: boolean;
  search: {
    term: string;
    onTermChange: (term: string) => void;
    active: boolean;
    month: string;
    onMonthChange: (month: string) => void;
    results: NonNullable<React.ComponentProps<typeof ConversationList>["search"]>["results"];
    onOpenResult: (result: { _id: string; conversationId: string }) => void;
    contactResults: NonNullable<React.ComponentProps<typeof ConversationList>["search"]>["contactResults"];
    onOpenContactResult: (result: { conversationId: string }) => void;
  };
  onSelect: (conversationId: string) => void;
  onNewConversation?: () => void;
}

/** Coluna da lista de Conversas: liga filtros, lote, busca e paginação à `ConversationList`. */
export function InboxListColumn({
  className,
  conversations,
  selectedId,
  labelById,
  filters,
  list,
  bulk,
  attentionCount,
  showKindFilter,
  search,
  onSelect,
  onNewConversation,
}: InboxListColumnProps) {
  const navigate = useNavigate();
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { member, can } = usePermissions(organizationId);
  // "digitando…" (uma assinatura leve da org) e "Rascunho:" (armazenamento local) nas prévias.
  const previewFor = useListPreviews({ organizationId, memberId: member?._id, openId: selectedId });
  const { centralModules, centralEnabled, showArchived, kindFilter, filterLabelId, conversationLabels } = filters;
  // Celular (< md): cabeçalho no AppShell; desktop (md+): título e menu ⋯ na própria coluna. Chips e linhas são os mesmos.
  const isMobile = useMediaQuery("(max-width: 767px)");
  const [filtersSheetOpen, setFiltersSheetOpen] = useState(false);
  const [stageSheetOpen, setStageSheetOpen] = useState(false);
  const [aiSheetOpen, setAiSheetOpen] = useState(false);
  // O nome da etapa escolhida vem dos funis: só assina com `?stage=` na URL.
  const { groups: stageGroups, source: stageNameSource } = useStageGroups(organizationId, !!filters.stageId);
  const stageName = stageNameById(stageGroups, filters.stageId);
  const showAi = listShowsAi(list.validConversations, !!filters.aiFilter);
  // Relógio da hora dos itens (vira "Ontem" na virada do dia sem outro render).
  const now = useNow();
  const sheetFilters = {
    showKindFilter,
    channelChipVisible: filters.channelChipVisible,
    accountChoices: filters.accountChoices,
  };
  const toggleSelectionMode = () => (bulk.selectionMode ? bulk.exitSelection() : bulk.setSelectionMode(true));

  // "Não é cliente" / "Virar lead" em lote: contatos das conversas 1:1 selecionadas.
  const canEditContacts = can("contacts", "edit");
  const relationTargets = bulkRelationTargets(conversations, bulk.selectedIds);
  const bulkRelation = useBulkContactRelation(organizationId);
  const [relationSheetOpen, setRelationSheetOpen] = useState(false);
  // "Tirar do CRM" em lote: só conversas de WhatsApp 1 a 1 da seleção, no teto do lote; uma confirmação para todas.
  const { modules } = useOrgModules(organizationId);
  const canIgnore = modules.privateContacts && can("inbox", "reply");
  // Lista pessoal: só com o módulo ligado (sem leitura nova na lista; com o módulo desligado quem tem contatos
  // para devolver chega por Configurações).
  const openPrivateContacts = modules.privateContacts
    ? () => navigate(`${TAB_ROUTES.settings}?secao=${PRIVATE_CONTACTS_PANEL_ID}`)
    : undefined;
  const ignoreTargets = capBulkIgnore(
    conversations
      .filter((c) => bulk.selectedIds.has(c._id) && canOfferIgnore({ moduleOn: true, channel: c.channel, isGroup: c.kind === "group", canReply: true }))
      .map((c) => c._id)
  );
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [confirmRelation, setConfirmRelation] = useState<ContactRelation | null>(null);
  const runBulkRelation = async (relation: ContactRelation) => {
    const ok = await bulkRelation.apply(relationTargets.contactIds, relation);
    if (ok) bulk.exitSelection();
  };
  /** Acima de 5 contatos, marcar como não-cliente pede confirmação (arquiva leads). */
  const chooseBulkRelation = (relation: ContactRelation) => {
    if (relationTargets.contactIds.length > 5) setConfirmRelation(relation);
    else void runBulkRelation(relation);
  };

  // Cabeçalho do AppShell no celular: [⋯] (Selecionar, Filtrar) e [+] (Nova conversa).
  usePageHeader(
    isMobile
      ? {
          menuLabel: t`Mais ações`,
          menuItems: [
            {
              id: "select",
              label: bulk.selectionMode ? t`Cancelar seleção` : t`Selecionar conversas`,
              icon: <CheckSquare size={16} aria-hidden="true" />,
              onSelect: toggleSelectionMode,
            },
            ...(openPrivateContacts
              ? [
                  {
                    id: "private-contacts",
                    label: PRIVATE_CONTACTS_COPY.name,
                    icon: <OutOfCrmIcon size={16} aria-hidden="true" />,
                    onSelect: openPrivateContacts,
                  },
                ]
              : []),
            ...(hasSheetFilters(sheetFilters)
              ? [
                  {
                    id: "filters",
                    label: t`Filtrar por tipo e canal`,
                    icon: <SlidersHorizontal size={16} aria-hidden="true" />,
                    onSelect: () => setFiltersSheetOpen(true),
                  },
                ]
              : []),
          ],
          actions: onNewConversation
            ? [{ id: "new", label: t`Nova conversa`, icon: <Plus size={22} aria-hidden="true" />, onSelect: onNewConversation }]
            : [],
        }
      : null
  );

  const { channelFilter } = filters;
  const chipState = {
    kind: kindFilter,
    unreadOnly: filters.unreadOnly,
    mine: filters.mine,
    labelId: filterLabelId,
    stageId: filters.stageId,
    ai: filters.aiFilter,
    channel: channelFilter.channel,
    configId: channelFilter.configId,
    relation: filters.relationFilter,
  };
  const activeAccount = channelFilter.configId ? filters.accountById.get(channelFilter.configId) : undefined;
  const labelOptions = (conversationLabels ?? []).map((l) => ({ _id: l._id as string, name: l.name, color: l.color }));
  const activeChannelLabel = activeAccount
    ? accountBadgeLabel(activeAccount)
    : channelFilter.channel
      ? channelLabel(channelFilter.channel)
      : undefined;
  const moreFiltersFor = (overflow: readonly FilterChip[]) => inboxMoreFilters(chipState, {
    overflow,
    labels: labelOptions,
    showAi,
    showChannel: hasSheetFilters(sheetFilters),
    stageLabel: stageName,
    channelLabel: activeChannelLabel,
    showArchived,
  });

  const confirmTotal = relationTargets.contactIds.length;
  const confirmRelationLabel = confirmRelation ? CONTACT_RELATION_LABEL[confirmRelation] : "";

  return (
    <>
    {stageNameSource}
    <>
        <StageFilterSheet
          open={stageSheetOpen}
          onClose={() => setStageSheetOpen(false)}
          organizationId={organizationId}
          stageId={filters.stageId}
          onChoose={filters.setStageId}
        />
        <InboxAiFilterSheet
          open={aiSheetOpen}
          onClose={() => setAiSheetOpen(false)}
          value={filters.aiFilter}
          onChoose={filters.setAiFilter}
        />
    </>
    <InboxFiltersSheet
        open={filtersSheetOpen}
        onClose={() => setFiltersSheetOpen(false)}
        kind={kindFilter}
        onKindChange={filters.setKindFilter}
        {...sheetFilters}
        channel={filters.channelFilter}
        onChannelChange={filters.updateChannelFilter}
        channelOptions={filters.channelOptions}
        accountLabelFor={filters.accountLabelFor}
      />
    {canEditContacts && (
      <>
        <ContactRelationSheet
          open={relationSheetOpen}
          onClose={() => setRelationSheetOpen(false)}
          name={null}
          title={bulkRelationSheetTitle(relationTargets.contactIds.length)}
          current={commonCurrentRelation(relationTargets.previous)}
          mode="notCustomer"
          bulk
          onSelect={chooseBulkRelation}
        />
        <ConfirmDialog
          open={confirmRelation !== null}
          onClose={() => setConfirmRelation(null)}
          onConfirm={() => {
            const relation = confirmRelation;
            setConfirmRelation(null);
            if (relation) void runBulkRelation(relation);
          }}
          title={confirmRelation ? t`Marcar ${confirmTotal} contatos como ${confirmRelationLabel}?` : ""}
          description={t`A IA para de responder esses contatos e os leads deles saem do funil (ficam arquivados). Dá para desfazer.`}
          confirmLabel={t`Confirmar`}
        />
      </>
    )}
    {canIgnore && (
      <BulkIgnoreDialog
        organizationId={organizationId}
        open={ignoreOpen}
        conversationIds={ignoreTargets.ids}
        cut={ignoreTargets.cut}
        onClose={() => setIgnoreOpen(false)}
        onDone={bulk.exitSelection}
      />
    )}
    <ConversationList
      layout={isMobile ? "mobile" : "default"}
      quick={{
              chips: inboxFilterChips(chipState, {
                layout: isMobile ? "mobile" : "desktop",
                labels: labelOptions,
                showGroups: showKindFilter,
                unreadCount: countUnreadConversations(list.validConversations),
                unreadMore: list.canLoadMore,
                channelLabel: channelFilter.channel ? channelLabel(channelFilter.channel) : undefined,
                accountLabel: activeAccount ? accountBadgeLabel(activeAccount) : undefined,
                stageLabel: stageName,
                showAi,
              }),
              // Celular: "Etapa" e "IA" sempre abrem a folha (nela há "Todas as…" para limpar).
              // Desktop: só aparecem ativos, com ✕, e tocar desliga.
              onChip: (id) => {
                if (isMobile && id === "stage") setStageSheetOpen(true);
                else if (isMobile && id === "ai") setAiSheetOpen(true);
                else filters.applyChipState(applyInboxChip(id, chipState));
              },
              moreFilters: (overflow) => (
                <InboxMoreFiltersButton
                  model={moreFiltersFor(overflow)}
                  sheet={isMobile}
                  onChip={(id) => filters.applyChipState(applyInboxChip(id, chipState))}
                  onType={(filter) => filters.applyChipState(applyRelationFilter(chipState, filter))}
                  onStage={() => setStageSheetOpen(true)}
                  onAi={() => setAiSheetOpen(true)}
                  onChannel={() => setFiltersSheetOpen(true)}
                  onLabel={(labelId) => filters.applyChipState(applyInboxChip(`label:${labelId}`, chipState))}
                  onArchived={() => (showArchived ? filters.setShowArchived(false) : filters.openArchived())}
                />
              ),
              unreadOnly: filters.unreadOnly,
              onLongPress: isMobile ? bulk.startSelectionWith : undefined,
              now,
              onOpenArchived: filters.openArchived,
              onOpenFilters: hasSheetFilters(sheetFilters) ? () => setFiltersSheetOpen(true) : undefined,
      }}
      className={cn(
        // Central ligada: a coluna não encolhe (a barra de filas e a de
        // roteamento disputavam espaço e a lista caía para ~230 px).
        centralEnabled && "md:shrink-0",
        className
      )}
      conversations={conversations}
      selectedId={selectedId}
      labelById={labelById}
      accountFor={(c) => (c.channelConfigId ? filters.accountById.get(c.channelConfigId) ?? null : null)}
      showAccountFor={(c) => shouldShowAccount(filters.channelAccounts, c.channel)}
      centralFor={
        centralEnabled
          ? (c) => {
              if (c.kind === "group") return undefined;
              return {
                unit: centralModules.units && c.unitId ? filters.unitById.get(c.unitId) : undefined,
                department:
                  centralModules.departments && c.departmentId
                    ? filters.departmentById.get(c.departmentId)
                    : undefined,
                attribution: centralModules.attribution ? c.lead?.attribution ?? undefined : undefined,
              };
            }
          : undefined
      }
      previewFor={previewFor}
      onSelect={onSelect}
      onNewConversation={onNewConversation}
      onOpenPrivateContacts={openPrivateContacts}
      attentionBanner={<AttentionBanner count={attentionCount} />}
      queueBar={
        filters.queuesEnabled ? (
          <InboxQueueBar
            queues={filters.inboxQueues}
            showDepartments={centralModules.departments}
            showUnits={centralModules.units}
            value={filters.queueFilter}
            onChange={filters.setQueueFilter}
          />
        ) : undefined
      }
      search={search}
      filters={{
        showArchived,
        onShowArchivedChange: filters.setShowArchived,
        kind: kindFilter,
        onKindChange: filters.setKindFilter,
        showKindFilter,
        channel: filters.channelFilter,
        onChannelChange: filters.updateChannelFilter,
        channelChipVisible: filters.channelChipVisible,
        channelOptions: filters.channelOptions,
        accountChoices: filters.accountChoices,
        labels: conversationLabels ?? [],
        labelId: filterLabelId,
        onLabelChange: filters.setFilterLabelId,
        mine: filters.mine,
        onMineChange: filters.setMine,
        queueFilterActive: filters.queueFilterActive,
        stage: { organizationId, id: filters.stageId, name: stageName, onChange: filters.setStageId },
        ai: { value: filters.aiFilter, onChange: filters.setAiFilter, show: showAi },
        relation: filters.relationFilter,
        noOwnedNumber: filters.noOwnedNumber,
      }}
      selection={{
        mode: bulk.selectionMode,
        onToggleMode: toggleSelectionMode,
        selectedIds: bulk.selectedIds,
        onToggle: bulk.toggleSelected,
        onArchive: bulk.handleBulkArchiveClick,
        onLabel: bulk.handleBulkLabelClick,
        ignore: canIgnore ? { targets: ignoreTargets.ids.length, onIgnore: () => setIgnoreOpen(true) } : undefined,
        relation: canEditContacts
          ? {
              targets: relationTargets.contactIds.length,
              allOffBusiness: relationTargets.allOffBusiness,
              onNotCustomer: () => setRelationSheetOpen(true),
              onTurnLead: () => void runBulkRelation("customer"),
              busy: bulkRelation.busy,
            }
          : undefined,
      }}
      paging={{
        canLoadMore: list.canLoadMore,
        loadingMore: list.loadingMore,
        reachedMax: list.reachedMax,
        maxLimit: list.maxLimit,
        onLoadMore: list.loadMore,
        scrollRef: list.scrollRef,
        sentinelRef: list.sentinelRef,
      }}
      onChooseGroups={() => navigate(TAB_ROUTES.groups)}
    />
    </>
  );
}
