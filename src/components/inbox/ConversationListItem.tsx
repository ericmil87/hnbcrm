import {
  ArrowLeftRight,
  BarChart3,
  Bot,
  Calendar,
  Check,
  FileText,
  HelpCircle,
  Image as ImageIcon,
  Images,
  Link2,
  MapPin,
  Mic,
  MousePointerClick,
  Phone,
  Sparkles,
  Tags,
  UserRound,
  Video,
} from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { RelationTag } from "@/components/contacts/RelationTag";
import { GroupAvatar } from "@/components/inbox/GroupAvatar";
import { ColorChip, AttributionIcon } from "@/components/inbox/central/CentralChips";
import type { LeadAttribution } from "@/components/inbox/central/centralMeta";
import { useLongPress } from "@/components/inbox/useLongPress";
import { conversationPreviewText } from "@/lib/bridgeSpecialMessage";
import { accountBadgeLabel, channelIcon, channelLabel, type InboxChannelAccount } from "@/lib/channelAccounts";
import { formatListTime } from "@/lib/format";
import { relationBadge } from "@/lib/contactRelationList";
import {
  activeBotSuspicion,
  isHandoffPending,
  rowAiMode,
  type BotSuspicion,
  type LeadHandoffState,
} from "@/lib/inboxState";
import type { ConversationAiMode } from "../../../convex/lib/conversationAiMode";
import type { ListPreview } from "@/lib/listPreview";
import { holdListLabel, humanHoldOf, type HumanHoldFields } from "@/lib/humanHoldUi";
import { autoReturnAtOf, autoReturnListLabel } from "@/lib/assumeIdleUi";
import { cn } from "@/lib/utils";
import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

/** Campos de uma linha de `conversations.getConversations` que a lista usa. */
export interface ConversationListEntry {
  _id: string;
  kind?: string;
  channel: string;
  channelProvider?: string | null;
  channelConfigId?: string | null;
  groupChat?: { subject?: string; participantsCount?: number } | null;
  /** Foto do grupo (URL do storage); ausente = ícone de grupo. Só em conversa de grupo. */
  groupAvatarUrl?: string | null;
  /** `avatarUrl`: foto do contato (manual ou do WhatsApp), URL do storage; ausente = iniciais. */
  contact?: {
    _id?: string;
    firstName?: string | null;
    lastName?: string | null;
    avatarUrl?: string | null;
    relation?: string | null;
  } | null;
  /** Tipo de contato (PR1: o contato manda, senão o espelho da conversa). Ausente = sem tipo. */
  contactRelation?: string | null;
  lead?: {
    title?: string | null;
    handoffState?: LeadHandoffState;
    attribution?: LeadAttribution | null;
  } | null;
  labelIds?: readonly string[] | null;
  botSuspicion?: BotSuspicion;
  unitId?: string | null;
  departmentId?: string | null;
  assignee?: { name?: string | null; type?: string | null } | null;
  lastMessagePreview?: string | null;
  lastMessageContentType?: string | null;
  lastMessageBridgeType?: string | null;
  lastMessageDirection?: string | null;
  lastMessageRevoked?: boolean | null;
  lastMessageAt?: number | null;
  messageCount: number;
  unreadCount?: number | null;
  /** A IA atende esta conversa (`aiMode !== "off"`). Ausente = servidor antigo: nada é mostrado. */
  aiAttending?: boolean | null;
  aiMode?: string | null;
  /** Pausa da IA (prazo ou indefinida): o servidor não lê o relógio, a linha confere com `now`. */
  aiPausedUntil?: number | null;
  /** Espera por resposta da equipe (`lib/humanHoldUi`): só muda o rótulo do ícone da IA. */
  aiPausedByAgentId?: string | null;
  aiPauseInfo?: HumanHoldFields["aiPauseInfo"];
  /** Volta para a IA agendada (`lib/assumeIdleUi`): só muda o rótulo do ícone da IA. */
  aiAutoReturnAt?: number | null;
}

export interface ConversationListLabel {
  name: string;
  color: string;
}

export interface ConversationListCentralChips {
  unit?: { name: string; color?: string };
  department?: { name: string; color?: string };
  attribution?: LeadAttribution;
}

interface ConversationListItemProps {
  conversation: ConversationListEntry;
  /** É a conversa aberta ao lado. */
  selected: boolean;
  selectionMode: boolean;
  /** Marcada na seleção múltipla. */
  checked: boolean;
  labelById: ReadonlyMap<string, ConversationListLabel>;
  account?: InboxChannelAccount | null;
  showAccount: boolean;
  /** Unidade/departamento/origem (módulo Central); só em conversa 1 a 1. */
  central?: ConversationListCentralChips;
  onClick: () => void;
  /**
   * Mesma linha estilo WhatsApp nos dois: avatar (foto) com o canal no canto,
   * nome + hora, prévia + não lidas, 3ª linha de CRM, separador depois do avatar.
   * `compact` = celular (< md; toque longo seleciona); `default` = desktop (md+),
   * com "Pediu ajuda" por extenso, responsável e membros do grupo.
   */
  variant?: "default" | "compact";
  /** Tocar e segurar (só toque/caneta): entra na seleção com este item. */
  onLongPress?: () => void;
  /** "Agora" da hora do `compact` (prop para a linha seguir pura). */
  now?: number;
  /** Prévia no lugar da última mensagem: "digitando…" ou "Rascunho: …" (ausente = mensagem). */
  preview?: ListPreview;
  /**
   * A org usa IA (`listShowsAi`): só então "IA desligada" aparece (org sem IA
   * vem toda desligada e a lista ficaria cheia de ícone riscado).
   */
  showAi?: boolean;
}

const AI_LABEL: Record<ConversationAiMode, string> = defineCopy(() => ({
  auto: t`IA respondendo`,
  suggest: t`IA sugerindo respostas`,
  off: t`IA desligada`,
  classify: t`IA só classificando`,
}));

/**
 * Indicador da IA na linha: o mesmo `Sparkles` do cabeçalho da conversa
 * (`AiControlMenu`; `Bot` âmbar da linha é "Suspeita de robô"). Atendendo =
 * `text-ai-400`; desligada = cinza e riscado. Ponto único de troca do símbolo.
 */
export function AiRowIndicator({ mode, pausedLabel }: { mode: ConversationAiMode; pausedLabel?: string }) {
  const off = mode === "off";
  return (
    <span
      role="img"
      aria-label={pausedLabel ?? AI_LABEL[mode]}
      title={pausedLabel}
      className={cn("relative inline-flex shrink-0 items-center justify-center", off ? "text-text-muted" : "text-ai-400")}
    >
      {mode === "classify" ? (
        <Tags size={14} aria-hidden="true" />
      ) : (
        <Sparkles size={14} aria-hidden="true" className={off ? "opacity-70" : undefined} />
      )}
      {off && (
        <span
          aria-hidden="true"
          data-testid="ai-off-slash"
          className="absolute left-0 right-0 top-1/2 h-0.5 -rotate-45 rounded-full bg-text-muted ring-1 ring-surface-base"
        />
      )}
    </span>
  );
}

/** Estado da IA a mostrar na linha (`null` = nada). */
function visibleAiMode(c: ConversationListEntry, now: number, showAi: boolean | undefined): ConversationAiMode | null {
  const mode = rowAiMode(c, now);
  if (mode === null) return null;
  return mode === "off" && !showAi ? null : mode;
}

const HIGHLIGHT = "text-brand-500";

/** "digitando…" / "Rascunho: texto" na cor de destaque; `null` = mostrar a última mensagem. */
function overridePreview(preview: ListPreview | undefined) {
  if (preview?.kind === "typing") {
    return (
      <span className={cn("truncate font-medium", HIGHLIGHT)} role="status">
        <Trans>digitando…</Trans>
      </span>
    );
  }
  if (preview?.kind === "draft") {
    return (
      <span className="truncate">
        <span className={cn("font-medium", HIGHLIGHT)}><Trans>Rascunho:</Trans></span> {preview.text}
      </span>
    );
  }
  return null;
}

// Ícone de mídia da prévia da última mensagem.
function previewIcon(contentType: string | null, bridgeType: string | null) {
  if (contentType === "audio" || bridgeType === "audio") return Mic;
  if (contentType === "image" || bridgeType === "sticker" || bridgeType === "image") return ImageIcon;
  if (bridgeType === "video") return Video;
  if (contentType === "file") return FileText;
  switch (bridgeType) {
    case "album":
      return Images;
    case "poll":
      return BarChart3;
    case "location":
    case "live_location":
      return MapPin;
    case "contact":
      return UserRound;
    case "event":
      return Calendar;
    case "group_invite":
      return Link2;
    case "call_log":
      return Phone;
    case "interactive_reply":
      return MousePointerClick;
    case "unknown":
      return HelpCircle;
  }
  return null;
}

/** Nome exibido: assunto do grupo ou nome do contato. */
export function conversationDisplayName(c: ConversationListEntry): string {
  if (c.kind === "group") return c.groupChat?.subject ?? t`Grupo`;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
  return `${c.contact?.firstName ?? ""} ${c.contact?.lastName ?? ""}`.trim() || "Sem nome";
}

/**
 * Título do lead na lista (D2): só quando diz algo além do nome do contato
 * (diferente, ignorando caixa e espaços); grupo não mostra.
 */
export function leadTitleToShow(c: ConversationListEntry): string | null {
  if (c.kind === "group") return null;
  const title = c.lead?.title?.trim();
  if (!title) return null;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");
  return norm(title) === norm(conversationDisplayName(c)) ? null : title;
}

/**
 * Uma linha da lista de conversas (apresentacional: tudo por props). A mesma
 * linha serve ao celular (`compact`) e ao desktop (`default`): o layout do
 * WhatsApp (avatar com foto, nome + hora, mensagem + não lidas) é o mesmo; o
 * desktop, que tem espaço, escreve "Pediu ajuda" e mostra o responsável e a
 * contagem de membros na 3ª linha (de CRM).
 */
export function ConversationListItem({ variant = "default", ...props }: ConversationListItemProps) {
  return <ConversationRow {...props} desktop={variant !== "compact"} />;
}

const BADGE_CLASS =
  "flex shrink-0 items-center justify-center rounded-full bg-badge-unread text-badge-unread-fg text-micro font-semibold leading-none tabular-nums";

const WARNING_ICON_CLASS = "shrink-0 inline-flex items-center rounded-full bg-semantic-warning/10 p-1 text-semantic-warning";

function ConversationRow({
  conversation,
  selected,
  selectionMode,
  checked,
  labelById,
  account,
  showAccount,
  central,
  onClick,
  onLongPress,
  now,
  preview,
  showAi,
  desktop,
}: Omit<ConversationListItemProps, "variant"> & { desktop: boolean }) {
  // Sempre ligado (com `onLongPress`) e decide dentro: desligar ao entrar na
  // seleção tirava o `onClickCapture` antes do dedo sair, e o clique do iOS ao
  // soltar desmarcava o item recém-selecionado ("0 selecionadas").
  const longPress = useLongPress(() => {
    if (!selectionMode) onLongPress?.();
  }, Boolean(onLongPress));
  const unread = conversation.unreadCount ?? 0;
  const isGroup = conversation.kind === "group";
  const name = conversationDisplayName(conversation);
  const leadTitle = leadTitleToShow(conversation);
  const PreviewIcon = conversation.lastMessagePreview
    ? previewIcon(conversation.lastMessageContentType ?? null, conversation.lastMessageBridgeType ?? null)
    : null;
  const ChannelIcon = channelIcon(conversation.channel, conversation.channelProvider);
  const accountLabel = showAccount && account ? accountBadgeLabel(account) : "";
  const hasCentral = Boolean(central && (central.unit || central.department || central.attribution));
  const aiMode = visibleAiMode(conversation, now ?? Date.now(), showAi);
  const hold = aiMode === "off" ? humanHoldOf(conversation, now ?? Date.now()) : null;
  const autoReturnAt = aiMode === "off" ? autoReturnAtOf(conversation, now ?? Date.now()) : null;
  const pausedLabel = hold
    ? holdListLabel(hold)
    : autoReturnAt
      ? autoReturnListLabel(autoReturnAt, now ?? Date.now())
      : undefined;
  const handoffPending = isHandoffPending(conversation.lead?.handoffState);
  const membersCount = conversation.groupChat?.participantsCount ?? 0;
  const assignee = desktop ? conversation.assignee : null;
  // Selo do tipo ("● Pessoal") para quem não é cliente; lead segue com a linha de hoje.
  const relation = isGroup ? null : relationBadge(conversation.contact?.relation ?? conversation.contactRelation);
  // Informações de CRM numa 3ª linha só, discreta: a 2ª é toda da mensagem.
  // No desktop ela também leva o "Pediu ajuda" por extenso, os membros do
  // grupo e o responsável; no celular, o pedido de ajuda é o ícone da 2ª linha.
  const hasCrmLine = Boolean(
    relation ||
    accountLabel || leadTitle || hasCentral || (desktop && (handoffPending || assignee || (isGroup && membersCount > 0)))
  );
  const highlighted = (!selectionMode && selected) || (selectionMode && checked);
  const canal = channelLabel(conversation.channel);
  const previewText = conversation.lastMessagePreview
    ? conversationPreviewText(
        conversation.lastMessagePreview,
        conversation.lastMessageBridgeType ?? null,
        conversation.lastMessageRevoked === true
      )
    : null;
  const messageCount = conversation.messageCount;
  const unitName = central?.unit?.name ?? "";
  const departmentName = central?.department?.name ?? "";
  const assigneeName = assignee?.name || t`sem nome`;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      {...longPress}
      aria-current={!selectionMode && selected ? "true" : undefined}
      aria-pressed={selectionMode ? checked : undefined}
      className={cn(
        "flex items-center gap-3 cursor-pointer select-none transition-colors [-webkit-touch-callout:none]",
        desktop ? "border-l-2 border-transparent pl-3.5" : "pl-4",
        "hover:bg-surface-overlay active:bg-surface-overlay",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500",
        highlighted && "bg-brand-500/10",
        desktop && !selectionMode && selected && "border-l-brand-500"
      )}
    >
      {selectionMode && (
        <span
          data-testid="selection-box"
          className={cn(
            "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
            checked ? "bg-brand-600 border-brand-600 text-white" : "border-border-strong"
          )}
          aria-hidden
        >
          {checked && <Check size={12} />}
        </span>
      )}

      {/* Avatar com o canal no canto (no lugar da pílula "WhatsApp"). */}
      <span className="relative shrink-0" aria-hidden="true">
        {isGroup ? (
          <GroupAvatar imageUrl={conversation.groupAvatarUrl} size="lg" />
        ) : (
          <Avatar name={name} size="lg" imageUrl={conversation.contact?.avatarUrl} />
        )}
        <span className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-surface-base text-brand-500 ring-1 ring-border">
          <ChannelIcon size={12} />
        </span>
      </span>

      {/* Separador começa depois do avatar, como no WhatsApp. */}
      <div className="min-w-0 flex-1 border-b border-border py-3 pr-4">
        <div className="flex items-center gap-2">
          <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-base font-semibold leading-tight text-text-primary">
            <span className="truncate">{name}</span>
            {(conversation.labelIds ?? []).map((labelId) => {
              const label = labelById.get(labelId);
              return label ? (
                <span
                  key={labelId}
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{ backgroundColor: label.color }}
                  title={label.name}
                />
              ) : null;
            })}
          </h3>
          <span className="sr-only">
            {isGroup ? <Trans>Conversa de grupo, {canal}</Trans> : canal}
          </span>
          {conversation.lastMessageAt && (
            <span
              className={cn(
                "shrink-0 text-caption tabular-nums",
                unread > 0 ? "font-semibold text-brand-500" : "text-text-muted"
              )}
            >
              {formatListTime(conversation.lastMessageAt, now ?? Date.now())}
            </span>
          )}
        </div>

        <div className="mt-1 flex items-center gap-2">
          <p
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1 text-sm leading-tight",
              unread > 0 ? "text-text-secondary" : "text-text-muted"
            )}
          >
            {overridePreview(preview) ?? (conversation.lastMessagePreview ? (
              <>
                {PreviewIcon ? <PreviewIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
                <span className="truncate">
                  {conversation.lastMessageDirection === "outbound" ? <Trans>Você: {previewText}</Trans> : previewText}
                </span>
              </>
            ) : (
              <span className="truncate tabular-nums">
                {messageCount === 1 ? <Trans>{messageCount} mensagem</Trans> : <Trans>{messageCount} mensagens</Trans>}
              </span>
            ))}
          </p>
          {handoffPending && !desktop && (
            <span role="img" aria-label={t`Pediu ajuda`} className={WARNING_ICON_CLASS}>
              <ArrowLeftRight size={12} aria-hidden="true" />
            </span>
          )}
          {activeBotSuspicion(conversation) && (
            <span role="img" aria-label={t`Suspeita de robô`} className={WARNING_ICON_CLASS}>
              <Bot size={12} aria-hidden />
            </span>
          )}
          {aiMode && <AiRowIndicator mode={aiMode} pausedLabel={pausedLabel} />}
          {unread > 0 && (
            <span className={cn(BADGE_CLASS, "h-5 min-w-[20px] px-1.5")} aria-label={t`${unread} mensagens não lidas`}>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </div>

        {hasCrmLine && (
          <div className="mt-0.5 flex min-w-0 items-center gap-1 text-caption text-text-muted">
            {relation && <RelationTag relation={relation.relation} className="mr-1" />}
            {desktop && handoffPending && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-semantic-warning/10 px-1.5 py-0.5 text-micro font-medium text-semantic-warning">
                <ArrowLeftRight size={11} aria-hidden="true" />
                <Trans>Pediu ajuda</Trans>
              </span>
            )}
            {desktop && isGroup && membersCount > 0 && (
              <span className="shrink-0 tabular-nums">
                {membersCount === 1 ? <Trans>{membersCount} membro</Trans> : <Trans>{membersCount} membros</Trans>}
              </span>
            )}
            {accountLabel && <span className="shrink-0">{accountLabel}</span>}
            {accountLabel && leadTitle && (
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
            )}
            {leadTitle && (
              <span className="min-w-0 truncate" title={leadTitle}>
                {leadTitle}
              </span>
            )}
            {hasCentral && central && (
              <>
                {central.attribution && <AttributionIcon attribution={central.attribution} />}
                {central.unit && (
                  <ColorChip name={central.unit.name} color={central.unit.color} title={t`Unidade: ${unitName}`} />
                )}
                {central.department && (
                  <ColorChip
                    name={central.department.name}
                    color={central.department.color}
                    title={t`Departamento: ${departmentName}`}
                  />
                )}
              </>
            )}
            {assignee && (
              <span className="ml-auto flex shrink-0 items-center pl-1" data-testid="row-assignee">
                <Avatar
                  name={assignee.name || "?"}
                  type={assignee.type === "ai" ? "ai" : "human"}
                  size="xs"
                />
                <span className="sr-only"><Trans>Responsável: {assigneeName}</Trans></span>
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
