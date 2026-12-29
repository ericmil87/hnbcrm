import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { booleanParam } from "@/lib/searchParamState";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, ArrowLeftRight, Bot, ChevronDown, Clock, ExternalLink, Home, Languages, PhoneOff } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { AiControlMenu, aiMenuItemMeta } from "@/components/inbox/AiControlMenu";
import { useConversationAiControls } from "@/components/inbox/useConversationAiControls";
import { HumanHoldBar } from "@/components/inbox/HumanHoldBar";
import { useResumeAiNow } from "@/components/inbox/useResumeAiNow";
import { useExpiryRerender } from "@/hooks/useExpiryRerender";
import { humanHoldOf } from "@/lib/humanHoldUi";
import { autoReturnAtOf } from "@/lib/assumeIdleUi";
import { ManualTakeoverControl } from "@/components/inbox/ManualTakeoverControl";
import {
  heldInOtherConversation,
  isActivePerson,
  manualTakeoverState,
  releaseSuccessMessage,
  type ManualTakeoverInput,
} from "@/lib/manualTakeover";
import { ContactRelationBadge } from "@/components/contacts/ContactRelationSheet";
import { usePermissions } from "@/hooks/usePermissions";
import { useOrgModules } from "@/hooks/useOrgModules";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { PRIVATE_CONTACTS_COPY, canOfferIgnore } from "@/lib/privateContactsUi";
import {
  actionsMenuAiItems,
  conversationContactRelation,
  offBusinessRelation,
  relationLabel,
  MARK_PARAM,
  type AiMenuItem,
} from "@/lib/contactRelationUi";
import { ReturnToAiButton } from "@/components/inbox/AiDraftCard";
import { ChannelAvatar } from "@/components/inbox/ChannelAvatar";
import { GroupAvatar } from "@/components/inbox/GroupAvatar";
import { ConversationActionsMenu } from "@/components/inbox/ConversationActionsMenu";
import { ConversationSearchBar } from "@/components/inbox/ConversationSearchBar";
import { FollowUpChip } from "@/components/inbox/FollowUpChip";
import { useConversationBooking } from "@/components/agenda/booking/useConversationBooking";
import { ConversationLanguageChip, ConversationLanguageDialog } from "@/components/inbox/ConversationLanguageChip";
import { useConversationLanguage } from "@/components/inbox/useConversationLanguage";
import { useTranslationSettings } from "@/hooks/useTranslationSettings";
import { conversationLanguageState } from "@/lib/translationRules";
import { GroupMenuItems, type GroupMenuActions } from "@/components/inbox/GroupMenuItems";
import { InlineNameEditor, type InlineNameContact, type InlineNameLead } from "@/components/inbox/InlineNameEditor";
import { NOT_FOUND_BADGE, NOT_ON_WHATSAPP_BADGE, isBridgeWhatsapp, numberWarningOf } from "@/lib/messageDelivery";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import {
  accountFullLabel,
  channelIcon,
  channelLabel,
  shouldShowAccount,
  viaLabel,
  type InboxChannelAccount,
} from "@/lib/channelAccounts";
import { mutationErrorMessage } from "@/lib/errors";
import {
  activeBotSuspicion,
  aiStateChipInfo,
  isHandoffPending,
  type AiConvState,
  type LeadHandoffState,
} from "@/lib/inboxState";
import { headerSubtitle, readHeaderDetailsOpen, writeHeaderDetailsOpen } from "@/lib/conversationHeader";
import { TAB_ROUTES } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { VOCAB } from "@/lib/vocab";
import { trackAfter } from "@/lib/analytics/after";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

type ConversationDoc = Record<string, any>;

/** Título e item das seções do menu ⋮ ("Atendimento por IA", "Contato"). */
const menuSectionClass = "px-3 pt-2 pb-1 text-caption font-semibold uppercase tracking-wide text-text-muted";
const menuItemClass =
  "w-full coarse:min-h-11 flex items-center gap-2.5 px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-raised transition-colors";

/** Chip fino da faixa de detalhes (uma linha, sem quebra). */
const chipClass =
  "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-surface-overlay/60 px-2.5 text-xs text-text-secondary transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 coarse:h-9";

interface ConversationHeaderProps {
  organizationId: Id<"organizations">;
  conversation: ConversationDoc;
  /** `inbox:reply`: sem ele os botões de repasse não aparecem. */
  canReply: boolean;
  isGroup: boolean;
  groupSubject: string;
  groupParticipantsCount: number;
  /** Ações do menu "⋮" de uma sala (ausente fora de grupo). */
  groupMenu?: Omit<GroupMenuActions, "groupAiPaused">;
  channelAccounts: readonly InboxChannelAccount[];
  accountById: ReadonlyMap<string, InboxChannelAccount>;
  /** `getAiStatus` já respondeu (sem isso o "Assumir" sem IA nativa piscaria). */
  aiStatusLoaded: boolean;
  /** IA ativa na org: liga a consulta do estado do atendente nesta conversa. */
  aiActive: boolean;
  /** Mostra pausar/retomar, chip de estado e follow-up (IA ativa, canal com atendente, 1 a 1). */
  showAiControls: boolean;
  /** Já existe um rascunho aguardando revisão (esconde "Pedir resposta sugerida"). */
  hasPendingDraft: boolean;
  /** "digitando…" do contato (TTL de 12 s já aplicado). */
  contactTyping: boolean;
  /** Janela de serviço do canal (texto + tom). */
  windowInfo: { text: string; tone: string; closed?: boolean } | null;
  onBack: () => void;
  onOpenContact: () => void;
  onOpenLead: () => void;
  onOpenMembers: () => void;
  /** Arquivou/desarquivou pelo menu. */
  onArchivedChange: (archived: boolean) => void;
  onLeadDeleted: () => void;
  /** Recolhível no celular (barra de roteamento da Central). */
  children?: ReactNode;
  /** Avisos sempre à vista, junto dos de repasse e robô (ex.: outro app controla a conversa). */
  banners?: ReactNode;
}

/**
 * Cabeçalho da conversa aberta, estilo WhatsApp: uma linha (voltar, avatar,
 * nome + subtítulo único, IA, detalhes, ⋮), a faixa de detalhes recolhível no
 * celular (funil, origem, idioma, follow-up, janela e a barra da Central) e os
 * avisos de ação urgente (pedido de ajuda, suspeita de robô) em uma linha.
 */
export function ConversationHeader({
  organizationId,
  conversation,
  canReply,
  isGroup,
  groupSubject,
  groupParticipantsCount,
  groupMenu,
  channelAccounts,
  accountById,
  aiStatusLoaded,
  aiActive,
  showAiControls,
  hasPendingDraft,
  contactTyping,
  windowInfo,
  onBack,
  onOpenContact,
  onOpenLead,
  onOpenMembers,
  onArchivedChange,
  onLeadDeleted,
  children,
  banners,
}: ConversationHeaderProps) {
  const navigate = useNavigate();
  // Faixa de detalhes: recolhida por padrão no celular (preferência local do visualizador); no desktop sempre aberta.
  const [detailsOpen, setDetailsOpen] = useState(readHeaderDetailsOpen);
  const toggleDetails = () => {
    setDetailsOpen((open) => {
      writeHeaderDetailsOpen(!open);
      return !open;
    });
  };
  // "Pesquisar na conversa" (menu ⋮): a barra de pesquisa ocupa a linha do cabeçalho.
  const [searching, setSearching] = useState(false);
  // Ao fechar a pesquisa (seta ←, X ou Esc) o foco volta ao ⋮, que reaparece no próximo render.
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const closeSearch = () => {
    restoreFocusRef.current = true;
    setSearching(false);
  };
  useEffect(() => {
    if (searching || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    menuTriggerRef.current?.focus();
  }, [searching]);
  const conversationId = conversation._id as Id<"conversations">;
  const convChannel: string | undefined = conversation.channel;
  const convTransport: string | undefined = conversation.channelProvider;
  const contactName = `${conversation.contact?.firstName ?? ""} ${conversation.contact?.lastName ?? ""}`.trim();
  const openContactId = conversation.contact?._id as Id<"contacts"> | undefined;

  // Tipo do contato (Lead, Pessoal, Equipe…): selo, botão da IA e menus.
  const { can, member: currentMember } = usePermissions(organizationId);
  const contactRelation = isGroup ? undefined : conversationContactRelation(conversation);
  const canEditContact = !isGroup && !!openContactId && can("contacts", "edit");
  // "Tirar do CRM": módulo ligado + WhatsApp 1 a 1 + inbox:reply. Sem chamar a prévia só para decidir;
  // a recusa de permissão aparece no diálogo.
  const { modules } = useOrgModules(organizationId);
  const ignoreAvailable = canOfferIgnore({ moduleOn: modules.privateContacts, channel: convChannel, isGroup, canReply });
  const aiControls = useConversationAiControls({
    conversationId,
    contactName,
    relation: contactRelation,
    canEditContact,
    ignore: { organizationId, available: ignoreAvailable, onDone: onBack },
  });
  const { openRelationSheet } = aiControls;

  // Deep link `?conversation=…&marcar=1` (push no iPhone): abre a folha de tipos uma vez e limpa o parâmetro
  // (replace, preservando o `location.state` da entrada).
  const markParam = useSearchParamState(MARK_PARAM, booleanParam);
  const markRequested = markParam.value;
  const clearMark = markParam.set;
  const markInFlight = markParam.isInFlight;
  useEffect(() => {
    if (markInFlight() || !markRequested || !openContactId) return;
    if (canEditContact) openRelationSheet("notCustomer");
    clearMark(false, { history: "replace" });
  }, [markRequested, markInFlight, openContactId, canEditContact, openRelationSheet, clearMark]);

  // Tradução automática: pílula de leitura quando o lead fala outro idioma e
  // "Idioma da conversa…" no menu ⋮ (o seletor completo mora no composer).
  const translationSettings = useTranslationSettings(organizationId);
  const languageState = conversationLanguageState(conversation, translationSettings);
  const conversationLanguage = useConversationLanguage(conversationId);
  const [languageDialogOpen, setLanguageDialogOpen] = useState(false);
  const languageOptions = {
    state: languageState,
    teamLanguage: translationSettings.teamLanguage,
    onSelect: (choice: Parameters<typeof conversationLanguage.choose>[0]) => void conversationLanguage.choose(choice),
    showBoth: conversationLanguage.showBoth,
    onShowBothChange: conversationLanguage.setShowBoth,
    hasContact: !!conversation.contact,
  };
  const languagePill =
    !isGroup && languageState.foreign ? (
      <ConversationLanguageChip {...languageOptions} variant="header" readOnly={!canReply} />
    ) : null;

  // Estado do atendente nesta conversa (v4.2): alimenta o chip "IA em espera / preparando".
  const aiConvState = useQuery(api.attendant.getConversationAiState, aiActive ? { conversationId } : "skip");

  // Funil do lead da conversa aberta (C2): "Funil: <board> → <etapa>" + lead.
  const openLeadId = conversation.leadId as Id<"leads"> | undefined;
  const contactPhone = (conversation.contact as { phone?: string } | null | undefined)?.phone;
  const scheduling = useConversationBooking({
    organizationId,
    conversationId,
    leadId: openLeadId,
    contactId: openContactId,
    name: contactName || undefined,
    phone: contactPhone,
    isGroup,
  });
  const leadBoardId = conversation.lead?.boardId as Id<"boards"> | undefined;
  const leadStageId = conversation.lead?.stageId as Id<"stages"> | undefined;
  const leadBoards = useQuery(
    api.boards.getBoards,
    leadBoardId ? { organizationId, includeArchived: true } : "skip"
  ) as { _id: Id<"boards">; name: string }[] | undefined;
  const leadStages = useQuery(api.boards.getStages, leadBoardId ? { boardId: leadBoardId } : "skip") as
    | { _id: Id<"stages">; name: string }[]
    | undefined;
  const leadBoardName = leadBoards?.find((b) => b._id === leadBoardId)?.name;
  const leadStageName = leadStages?.find((s) => s._id === leadStageId)?.name;
  const funnelChip = leadBoardId ? (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {openLeadId ? (
        <button
          type="button"
          onClick={onOpenLead}
          aria-label={t`Ver detalhes do lead`}
          className={cn(chipClass, "hover:text-brand-500")}
        >
          <span>{VOCAB.funnel.nav}:</span>
          <span className="font-medium text-text-primary">{leadBoardName ?? "…"}</span>
          <span aria-hidden>→</span>
          <span className="font-medium text-text-primary">{leadStageName ?? "…"}</span>
        </button>
      ) : (
        <span className={chipClass}>
          {VOCAB.funnel.nav}: <span className="font-medium text-text-primary">{leadBoardName ?? "…"}</span> →{" "}
          <span className="font-medium text-text-primary">{leadStageName ?? "…"}</span>
        </span>
      )}
      <button
        type="button"
        onClick={() => navigate(`${TAB_ROUTES.board}?board=${leadBoardId}` + (openLeadId ? `&lead=${openLeadId}` : ""))}
        aria-label={t`Abrir no funil`}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-overlay hover:text-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500 coarse:h-9 coarse:w-9"
      >
        <ExternalLink size={14} aria-hidden />
      </button>
    </span>
  ) : null;

  // Origem no cabeçalho: ícone + conta completa + "via <canal>".
  const currentAccount = conversation.channelConfigId
    ? accountById.get(conversation.channelConfigId as string)
    : undefined;
  const originShown =
    !!convChannel &&
    (convChannel === "instagram" ||
      convChannel === "messenger" ||
      (!!currentAccount && shouldShowAccount(channelAccounts as InboxChannelAccount[], convChannel)));
  const originFullLabel = accountFullLabel(currentAccount);
  const originText = originFullLabel
    ? originFullLabel.toLowerCase().startsWith(channelLabel(convChannel ?? "").toLowerCase())
      ? originFullLabel
      : `${originFullLabel} · ${viaLabel(convChannel ?? "")}`
    : viaLabel(convChannel ?? "");
  const OriginIcon = channelIcon(convChannel ?? "", convTransport);
  const originLine = originShown ? (
    <span className={cn(chipClass, "max-w-[16rem]")}>
      {currentAccount?.avatarUrl ? (
        <ChannelAvatar
          channel={convChannel ?? ""}
          transport={convTransport}
          avatarUrl={currentAccount.avatarUrl}
          size={28}
        />
      ) : (
        <OriginIcon size={12} aria-hidden="true" className="shrink-0" />
      )}
      <span className="truncate">{originText}</span>
    </span>
  ) : null;

  // Repasse pendente → "Assumir conversa" e "Devolver à IA" à vista.
  const openHandoffState = conversation.lead?.handoffState as LeadHandoffState;
  const leadHandoffPending = isHandoffPending(openHandoffState);
  const pendingLeadHandoff = useQuery(
    api.handoffs.getPendingHandoffForLead,
    leadHandoffPending && openLeadId ? { leadId: openLeadId } : "skip"
  ) as { _id: string } | null | undefined;
  // SALA DE GRUPO não tem lead, e o banner âmbar saía de
  // `conversation.lead.handoffState`: numa sala o operador não via nem que
  // havia repasse aberto nem o botão de aceitar inline. A fonte aqui é a
  // CONVERSA (índice `by_conversation_and_status`).
  const pendingGroupHandoff = useQuery(
    api.handoffs.getPendingHandoffForConversation,
    isGroup ? { conversationId } : "skip"
  ) as { _id: string; reason?: string } | null | undefined;
  const pendingHandoff = isGroup ? pendingGroupHandoff : pendingLeadHandoff;
  const handoffPending = isGroup ? !!pendingGroupHandoff : leadHandoffPending;
  const handoffReason = isGroup ? pendingGroupHandoff?.reason : openHandoffState?.reason;

  const acceptHandoff = useMutation(api.handoffs.acceptHandoff);

  const handleAcceptHandoff = () => {
    if (!pendingHandoff) return;
    const accepted = acceptHandoff({ handoffId: pendingHandoff._id as Id<"handoffs"> });
    trackAfter(accepted, "handoff_accepted", { from: "inbox" });
    toast.promise(accepted, {
      loading: t`Assumindo conversa…`,
      success: isGroup
        ? t`Conversa assumida. A IA da sala fica em silêncio por 24 h`
        : t`Conversa assumida. IA pausada`,
      error: (e) => mutationErrorMessage(e, t`Não foi possível assumir a conversa. Tente de novo.`),
    });
  };

  // Suspeita de robô na conversa aberta (só 1 a 1).
  const botSuspicion = isGroup ? null : activeBotSuspicion(conversation);
  const [returningFromBot, setReturningFromBot] = useState(false);
  const handleNotABot = async () => {
    setReturningFromBot(true);
    try {
      await aiControls.returnNow();
    } finally {
      setReturningFromBot(false);
    }
  };

  // Sem os controles da IA nativa: um agente de fora (chave de API) ainda pode estar escrevendo aqui.
  const setAiPaused = useMutation(api.conversations.setAiPaused);
  const takeoverInput: Omit<ManualTakeoverInput, "heldElsewhere"> = {
    aiStatusLoaded,
    nativeControls: showAiControls,
    isGroup,
    hasLead: !!conversation.lead,
    relation: contactRelation,
    canReply,
    handoffPending,
    aiPausedUntil: conversation.aiPausedUntil as number | undefined,
    assignee: conversation.assignee,
    currentMemberId: currentMember?._id,
  };
  // As outras conversas do lead só importam onde o controle aparece e há uma pessoa no lead.
  const needsSiblings =
    !!openLeadId &&
    isActivePerson(takeoverInput.assignee) &&
    manualTakeoverState({ ...takeoverInput, heldElsewhere: false }) !== null;
  const leadConversations = useQuery(
    api.conversations.getConversations,
    needsSiblings ? { organizationId, leadId: openLeadId, limit: 50 } : "skip"
  ) as Parameters<typeof heldInOtherConversation>[0] | undefined;
  const takeover = manualTakeoverState({
    ...takeoverInput,
    heldElsewhere: leadConversations && heldInOtherConversation(leadConversations, conversationId),
  });
  const handleResume = () => {
    const heldElsewhere = takeover?.kind === "taken" && takeover.heldElsewhere;
    toast.promise(setAiPaused({ conversationId, paused: false }), {
      loading: t`Liberando…`,
      success: releaseSuccessMessage(heldElsewhere),
      error: (e) => mutationErrorMessage(e, t`Não foi possível liberar a conversa. Tente de novo.`),
    });
  };

  // Menu ⋮ (1 a 1): "Atendimento por IA" com as mesmas ações do botão da IA e "Contato › Tipo de contato…".
  const aiPausedNow = typeof conversation.aiPausedUntil === "number" && conversation.aiPausedUntil > Date.now();
  const aiClassify = !isGroup && (conversation.aiMode === "classify" || (aiConvState as AiConvState)?.mode === "classify");
  const menuAiItems = isGroup
    ? []
    : actionsMenuAiItems({
        paused: aiPausedNow && !aiClassify,
        classify: aiClassify,
        off: false,
        relation: contactRelation,
        hasPendingDraft,
        canReply,
        canEditContact,
        showAiControls,
      });
  const selectMenuAiItem = (item: AiMenuItem) => {
    if (item === "assume") aiControls.assume();
    else if (item === "return") aiControls.openReturn(menuTriggerRef);
    else if (item === "ask") aiControls.openAsk(menuTriggerRef);
    else if (item === "turnLead") aiControls.turnLead();
    else openRelationSheet("change");
  };
  const leadingItems =
    !isGroup && (menuAiItems.length > 0 || canEditContact || !!aiControls.openIgnore)
      ? (close: () => void) => (
          <>
            {menuAiItems.length > 0 && (
              <>
                <p className={menuSectionClass}><Trans>Atendimento por IA</Trans></p>
                {menuAiItems.map((item) => {
                  const { label, Icon } = aiMenuItemMeta(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => {
                        close();
                        selectMenuAiItem(item);
                      }}
                      className={menuItemClass}
                    >
                      <Icon size={15} aria-hidden />
                      {label}
                    </button>
                  );
                })}
              </>
            )}
            {(canEditContact || aiControls.openIgnore) && <p className={menuSectionClass}><Trans>Contato</Trans></p>}
            {canEditContact && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    close();
                    openRelationSheet("change");
                  }}
                  className={menuItemClass}
                >
                  <Home size={15} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">
                    <Trans>Tipo de contato…</Trans> <span className="text-text-muted">({relationLabel(contactRelation)})</span>
                  </span>
                </button>
              </>
            )}
            {aiControls.openIgnore && (
              <button
                type="button"
                onClick={() => {
                  close();
                  aiControls.openIgnore?.();
                }}
                className={cn(menuItemClass, "text-semantic-error")}
              >
                <OutOfCrmIcon size={15} aria-hidden />
                {PRIVATE_CONTACTS_COPY.menuAction}
              </button>
            )}
          </>
        )
      : undefined;

  const groupAiPaused =
    isGroup && typeof conversation.aiPausedUntil === "number" && conversation.aiPausedUntil > Date.now();
  const actionsMenu = (
    <ConversationActionsMenu
      organizationId={organizationId}
      conversationId={conversationId}
      archivedAt={conversation.archivedAt}
      labelIds={(conversation.labelIds ?? []) as string[]}
      onArchivedChange={onArchivedChange}
      renderLeadingItems={
        scheduling.menuItem
          ? (close) => (
              <>
                {leadingItems?.(close)}
                {scheduling.menuItem?.(close)}
              </>
            )
          : leadingItems
      }
      renderExtraItems={
        isGroup && groupMenu
          ? (close) => (
              <GroupMenuItems close={close} conversationId={conversationId} actions={{ ...groupMenu, groupAiPaused }} />
            )
          : !isGroup && languageState.eligible && canReply
            ? (close) => (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    setLanguageDialogOpen(true);
                  }}
                  className="w-full coarse:min-h-11 flex items-center gap-2.5 px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-raised transition-colors"
                >
                  <Languages size={15} />
                  <Trans>Idioma da conversa…</Trans>
                </button>
              )
            : undefined
      }
      leadId={!isGroup && conversation.leadId ? (conversation.leadId as Id<"leads">) : undefined}
      noLead={!isGroup && !conversation.leadId}
      onLeadDeleted={onLeadDeleted}
      onSearchInConversation={() => setSearching(true)}
      triggerRef={menuTriggerRef}
    />
  );
  // Espera por resposta da equipe e volta agendada: só onde os controles da IA valem (a pausa não afeta "Só classificar").
  const pauseLinesApply = showAiControls && !isGroup && !aiClassify && !offBusinessRelation(contactRelation);
  const hold = pauseLinesApply ? humanHoldOf(conversation, Date.now()) : null;
  const autoReturnAt = pauseLinesApply ? autoReturnAtOf(conversation, Date.now()) : null;
  useExpiryRerender(hold?.until ?? null);
  useExpiryRerender(autoReturnAt);
  const { resumeNow, resuming } = useResumeAiNow(conversationId, conversation.aiMode as string | undefined);
  const aiPaused = aiPausedNow;
  const aiProcessing = aiConvState?.status === "pending" || aiConvState?.status === "processing";
  const subtitle = headerSubtitle({
    typing: contactTyping,
    isGroup,
    participantsCount: groupParticipantsCount,
    handoffPending,
    botSuspected: !!botSuspicion,
    aiProcessing,
    aiClassify,
    aiWaiting: !aiClassify && aiStateChipInfo(aiConvState as AiConvState)?.tone === "waiting" && !(aiPaused && aiConvState?.reason === "ia_pausada"),
    funnel: leadBoardId ? { board: leadBoardName, stage: leadStageName } : null,
  });
  const subtitleTone =
    subtitle?.tone === "typing"
      ? "text-brand-500 motion-safe:animate-pulse"
      : subtitle?.tone === "attention"
        ? "text-semantic-warning"
        : subtitle?.tone === "ai"
          ? "text-ai-400"
          : "text-text-muted";
  const attentionItem = VOCAB.attention.item;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
  const displayName = isGroup ? groupSubject : contactName || "Sem nome";
  const primaryAction = isGroup ? onOpenMembers : onOpenContact;
  const canOpenPrimary = isGroup || !!openContactId;
  const primaryLabel = isGroup
    ? t`Ver participantes da sala`
    : contactName
      ? t`Ver detalhes do contato ${contactName}`
      : t`Ver detalhes do contato`;

  const avatar = isGroup ? (
    <GroupAvatar imageUrl={(conversation as { groupAvatarUrl?: string | null }).groupAvatarUrl} size="md" />
  ) : (
    <Avatar
      name={displayName === "Sem nome" ? "?" : displayName}
      size="md"
      imageUrl={(conversation.contact as { avatarUrl?: string | null } | null | undefined)?.avatarUrl}
    />
  );
  const subtitleLine = subtitle ? (
    <span className={cn("block truncate text-xs", subtitleTone)} role={subtitle.tone === "typing" ? "status" : undefined}>
      {subtitle.text}
    </span>
  ) : null;
  // Selo do tipo (só não-cliente): no celular na linha do subtítulo (o nome já é curto), no computador ao lado do nome.
  const relationBadge = <ContactRelationBadge relation={contactRelation} />;

  const windowClosed = windowInfo?.closed === true;
  const hasStripItems = !!(funnelChip || originLine || languagePill || showAiControls || windowInfo || scheduling.hasNext);

  return (
    <>
      <div className="shrink-0 border-b border-border bg-chat-header md:bg-surface-raised">
        {searching && (
          <ConversationSearchBar
            organizationId={organizationId}
            conversationId={conversationId}
            onClose={closeSearch}
          />
        )}
        {/* Linha única: voltar · avatar · nome + subtítulo · IA · detalhes · ⋮ */}
        <div
          className={cn(
            "flex min-h-14 items-center gap-1 px-1 pt-[env(safe-area-inset-top)] md:pt-0 md:min-h-16 md:gap-2 md:px-4",
            searching && "hidden md:hidden"
          )}
        >
          <button
            type="button"
            onClick={onBack}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-primary transition-colors hover:bg-surface-overlay md:hidden"
            aria-label={t`Voltar`}
          >
            <ArrowLeft size={22} aria-hidden />
          </button>

          {/* Celular: avatar e nome são um só alvo de toque (sem contato, só informam) */}
          {(() => {
            const inner = (
              <>
                {avatar}
                <span className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-semibold leading-tight text-text-primary">{displayName}</h2>
                  {contactRelation && !isGroup ? (
                    <span className="flex min-w-0 items-center gap-1.5">
                      {relationBadge}
                      <span className="min-w-0 flex-1">{subtitleLine}</span>
                    </span>
                  ) : (
                    subtitleLine
                  )}
                </span>
              </>
            );
            return canOpenPrimary ? (
              <button
                type="button"
                onClick={primaryAction}
                aria-label={primaryLabel}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 md:hidden"
              >
                {inner}
              </button>
            ) : (
              <div className="flex min-h-11 min-w-0 flex-1 items-center gap-3 md:hidden">{inner}</div>
            );
          })()}

          {/* Desktop: nome editável ali mesmo (lápis) e subtítulo clicável na sala */}
          <div className="hidden min-w-0 flex-1 items-center gap-3 md:flex">
            {avatar}
            <div className="min-w-0 flex-1">
              {isGroup ? (
                <h2 className="truncate text-base font-semibold text-text-primary">{groupSubject}</h2>
              ) : openContactId && conversation.contact ? (
                <div className="flex min-w-0 items-center gap-2">
                  <h2 className="min-w-0 text-base font-semibold text-text-primary truncate">
                    {/* Clicar no nome abre o contato; o lápis (ou o próprio "Sem nome") renomeia. */}
                    <InlineNameEditor
                      contact={conversation.contact as InlineNameContact}
                      lead={conversation.lead as InlineNameLead}
                      onOpen={onOpenContact}
                      openLabel={contactName ? t`Ver detalhes do contato ${contactName}` : t`Ver detalhes do contato`}
                    />
                  </h2>
                  {relationBadge}
                </div>
              ) : (
                <h2 className="truncate text-base font-semibold text-text-primary">{displayName}</h2>
              )}
              {isGroup && subtitle ? (
                <button
                  type="button"
                  onClick={onOpenMembers}
                  className={cn(
                    "block max-w-full truncate rounded text-left text-xs hover:text-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                    subtitleTone
                  )}
                >
                  {subtitle.text}
                </button>
              ) : (
                subtitleLine
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center">
            {showAiControls && (
              <AiControlMenu
                conversationId={conversationId}
                aiPausedUntil={conversation.aiPausedUntil as number | undefined}
                aiMode={conversation.aiMode as string | undefined}
                hasPendingDraft={hasPendingDraft}
                aiState={aiConvState as AiConvState}
                canReply={canReply}
                canEditContact={canEditContact}
                relation={contactRelation}
                controls={aiControls}
                hold={hold}
                resuming={resuming}
                onResumeNow={() => void resumeNow()}
                autoReturnAt={autoReturnAt}
              />
            )}
            {takeover && (
              <ManualTakeoverControl state={takeover} onAssume={aiControls.assume} onResume={handleResume} />
            )}
            {(hasStripItems || !!children) && (
            <button
              type="button"
              onClick={toggleDetails}
              aria-expanded={detailsOpen}
              aria-label={detailsOpen ? t`Ocultar detalhes da conversa` : t`Mostrar detalhes da conversa`}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-overlay hover:text-text-primary md:hidden"
            >
              <ChevronDown size={20} aria-hidden className={cn("transition-transform", detailsOpen && "rotate-180")} />
            </button>
            )}
            {actionsMenu}
          </div>
        </div>

        {/* Janela fechada: sempre à vista no celular (no desktop vai para a faixa) */}
        {windowInfo && windowClosed && (
          <p className={cn("flex items-center gap-1.5 px-4 pb-1.5 text-xs md:hidden", windowInfo.tone)}>
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {windowInfo.text}
          </p>
        )}

        {/* Detalhes: recolhíveis no celular, sempre à vista no desktop */}
        <div className={cn(detailsOpen ? "block" : "hidden md:block")}>
          {(funnelChip || originLine || languagePill || windowInfo || scheduling.hasNext || (showAiControls && !isGroup)) && (
            <div
              className="flex flex-wrap items-center gap-2 overflow-x-auto px-3 pb-1.5 [scrollbar-width:none] md:flex-nowrap md:px-4 [&::-webkit-scrollbar]:hidden"
              role="toolbar"
              aria-label={t`Detalhes da conversa`}
            >
              {funnelChip}
              {originLine}
              {languagePill}
              {showAiControls && <FollowUpChip conversationId={conversationId} />}
              {scheduling.chip}
              {windowInfo && (
                <span className={cn(chipClass, windowInfo.tone, windowClosed && "hidden md:inline-flex")}>
                  <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  {windowInfo.text}
                </span>
              )}
            </div>
          )}
          {children}
        </div>
      </div>

      {!isGroup && aiControls.overlays}
      {scheduling.overlays}

      <ConversationLanguageDialog
        open={languageDialogOpen}
        onClose={() => setLanguageDialogOpen(false)}
        {...languageOptions}
      />

      <HumanHoldBar
        hold={hold}
        canReply={canReply}
        resuming={resuming}
        onResume={() => void resumeNow()}
        autoReturnAt={autoReturnAt}
      />

      {banners}

      {/* Repasse pendente — uma vez só, abaixo do cabeçalho */}
      {handoffPending && (
        <div className="shrink-0 border-b border-semantic-warning/40 bg-semantic-warning/5 px-3 py-1.5 md:px-4">
          <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="flex min-w-0 flex-1 basis-48 items-center gap-2 text-xs">
              <ArrowLeftRight size={14} className="shrink-0 text-semantic-warning" aria-hidden />
              <span className="min-w-0 truncate" title={handoffReason}>
                <span className="font-medium text-semantic-warning"><Trans>A IA pediu ajuda</Trans></span>
                {handoffReason && <span className="text-text-secondary"> — {handoffReason}</span>}
              </span>
            </p>
            {canReply && (
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button type="button" size="sm" disabled={!pendingHandoff} onClick={handleAcceptHandoff}>
                  {VOCAB.attention.accept}
                </Button>
                <ReturnToAiButton
                  conversationId={conversationId}
                  contactName={contactName}
                  canEditContact={canEditContact}
                  variant="button"
                  buttonVariant="secondary"
                />
                {pendingHandoff && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate(`${TAB_ROUTES.handoffs}?handoff=${pendingHandoff._id}`)}
                  >
                    <Trans>Ver {attentionItem}</Trans>
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Número sem WhatsApp (marcador vale só para o número atual) */}
      {!isGroup && isBridgeWhatsapp(conversation.channel, conversation.channelProvider) && numberWarningOf(conversation.contact) && (
        <div className="shrink-0 border-b border-semantic-warning/40 bg-semantic-warning/5 px-3 py-1.5 md:px-4">
          <p className="mx-auto flex w-full max-w-4xl items-start gap-2 text-xs">
            <PhoneOff size={14} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden />
            <span>
              <span className="font-medium text-semantic-warning">{(numberWarningOf(conversation.contact) === "not_found" ? NOT_FOUND_BADGE : NOT_ON_WHATSAPP_BADGE).label}</span>
              <span className="text-text-secondary"> — {(numberWarningOf(conversation.contact) === "not_found" ? NOT_FOUND_BADGE : NOT_ON_WHATSAPP_BADGE).explanation}</span>
            </span>
          </p>
        </div>
      )}

      {/* Suspeita de robô (v0.65) — adicional ao banner de repasse */}
      {botSuspicion && !isGroup && (
        <div className="shrink-0 border-b border-semantic-warning/40 bg-semantic-warning/5 px-3 py-1.5 md:px-4">
          <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="flex min-w-0 flex-1 basis-48 items-center gap-2 text-xs">
              <Bot size={14} className="shrink-0 text-semantic-warning" aria-hidden />
              <span className="min-w-0 truncate" title={botSuspicion.reason || undefined}>
                <span className="font-medium text-semantic-warning">
                  <Trans>A IA parou de responder: o outro lado parece um robô ou mensagem automática</Trans>
                </span>
                {botSuspicion.reason && <span className="text-text-secondary"> — {botSuspicion.reason}</span>}
              </span>
            </p>
            {canReply && (
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button type="button" size="sm" disabled={returningFromBot} onClick={() => void handleNotABot()}>
                  <Trans>É uma pessoa — devolver para a IA</Trans>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    navigate(
                      pendingHandoff ? `${TAB_ROUTES.handoffs}?handoff=${pendingHandoff._id}` : TAB_ROUTES.handoffs
                    )
                  }
                >
                  {VOCAB.attention.view}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
