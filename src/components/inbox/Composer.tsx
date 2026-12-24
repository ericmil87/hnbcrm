import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { assignableMembers } from "@/lib/teamMembers";
import { setComposerDirty } from "@/lib/pwa/composerDirty";
import { useComposerDraft } from "@/components/inbox/useComposerDraft";
import { usePermissions } from "@/hooks/usePermissions";
import { useNow } from "@/hooks/useNow";
import { isEffectivelyReadOnly } from "@/lib/billingPanel";
import { extractMentionIds } from "@/lib/mentions";
import { formatDateTime } from "@/lib/format";
import { SendDeferredError } from "@/lib/messageDelivery";
import { convexErrorOr, mutationErrorMessage } from "@/lib/errors";
import { useNotOnWhatsappAck } from "@/components/inbox/useNotOnWhatsappAck";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  mediaBlockedHint,
  channelSupports,
  formatTextCounter,
  measureText,
  mediaSendBlocked,
  textLimitFor,
  textNeedsSplit,
  textPartsCount,
} from "@/lib/channelCapabilities";
import {
  conversationWindowKind,
  getServiceWindowInfo,
  isComposerBlockedByWindow,
} from "@/lib/serviceWindow";
import {
  defaultScheduleValue,
  deriveContentType,
  hasContentToSend,
  isComposerBlocked,
  readOnlyBlocksSend,
  isSendKeyFor,
  placeholderFor,
  replyAuthorLabel,
  replyPreviewText,
} from "@/lib/composerRules";
import { FileUploadButton } from "@/components/ui/FileUploadButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { ShoppingBag } from "lucide-react";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useAttachmentUpload, type UploadedFile } from "@/hooks/useAttachmentUpload";
import { useFileDropTarget } from "@/hooks/useFileDropTarget";
import { FileDropOverlay } from "@/components/inbox/FileDropOverlay";
import { ComposerView } from "@/components/inbox/ComposerView";
import { useConversationInteraction } from "@/components/inbox/conversationInteraction";
import { EmojiPickerButton } from "@/components/inbox/EmojiPickerButton";
import { GroupMentionDropdown, useGroupMentions } from "@/components/inbox/GroupMentionComposer";
import { QuickReplyDropdown, QuickRepliesModal, useQuickReplies } from "@/components/inbox/QuickReplies";
import { ScheduledPendingRow } from "@/components/inbox/ScheduledPendingRow";
import { useConversationDoc } from "@/components/inbox/useConversationDoc";
import { useGroupMode } from "@/components/inbox/useGroupMode";
import { useTypingBroadcast } from "@/components/inbox/useMarkReadAndPresence";
import { VoiceRecorder } from "@/components/inbox/VoiceRecorder";
import { ConversationLanguageChip } from "@/components/inbox/ConversationLanguageChip";
import { useConversationLanguage } from "@/components/inbox/useConversationLanguage";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useTranslationSettings } from "@/hooks/useTranslationSettings";
import { conversationLanguageState, languageDisplayName } from "@/lib/translationRules";
import { composerTranslationMode, planTranslatedSend, sendArgsForPlan, type SendPlan } from "@/lib/composerTranslation";
import { useComposerTranslation } from "@/components/inbox/useComposerTranslation";
import { TranslationPreviewRow } from "@/components/inbox/TranslationPreviewRow";
import { track } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ErrorBoundary } from "@/components/ErrorBoundary";

// `React.lazy` guarda a rejeição para sempre: se o chunk falhar, troca o componente para o próximo toque
// no botão tentar de novo.
let ProductSendPicker = lazy(function load(): Promise<{
  default: typeof import("@/components/inbox/ProductSendPicker").ProductSendPicker;
}> {
  return import("@/components/inbox/ProductSendPicker")
    .then((m) => ({ default: m.ProductSendPicker }))
    .catch((error: unknown) => {
      ProductSendPicker = lazy(load);
      throw error;
    });
});

export interface ComposerFeatures {
  /** Gravar nota de voz (padrão: ligado). O painel do lead desliga. */
  voice?: boolean;
  /** Agendar mensagem (padrão: ligado). O painel do lead desliga. */
  schedule?: boolean;
  /** Alternar "Nota interna" (padrão: ligado). */
  internalNote?: boolean;
  /** "/" abre as respostas rápidas (padrão: ligado). */
  quickReplies?: boolean;
  /** Chip de idioma da conversa (padrão: ligado; só aparece com o módulo `translation`). */
  translation?: boolean;
}

export interface ComposerProps {
  organizationId: Id<"organizations">;
  /** `null` só no painel do lead sem conversa: `ensureConversation` cria antes do 1º envio. */
  conversationId: Id<"conversations"> | null;
  canReply: boolean;
  features?: ComposerFeatures;
  onSent?: () => void;
  /** `embedded` mostra a janela de serviço aqui (no Inbox ela fica no cabeçalho). */
  variant?: "page" | "embedded";
  ensureConversation?: () => Promise<Id<"conversations">>;
}

/**
 * Composer compartilhado: texto, nota interna, respostas rápidas ("/"), emoji,
 * anexos, voz, agendamento, janela de 24 h e menção em grupo. Remonte-o por
 * conversa (`key={conversationId}`): o rascunho e os anexos pertencem a ela.
 */
export function Composer({
  organizationId,
  conversationId,
  canReply,
  features,
  onSent,
  variant = "page",
  ensureConversation,
}: ComposerProps) {
  const voiceOn = features?.voice !== false;
  const scheduleOn = features?.schedule !== false;
  const internalNoteOn = features?.internalNote !== false;
  const quickRepliesOn = features?.quickReplies !== false;
  const translationFeatureOn = features?.translation !== false;

  const interaction = useConversationInteraction();
  const { replyTo, setReplyTo, draft, consumeDraft } = interaction;
  const conversation = useConversationDoc(conversationId);
  const teamMembers = useQuery(api.teamMembers.getTeamMembers, { organizationId });
  const { isGroupConversation, groupChatId } = useGroupMode(conversation, undefined);

  const [text, setText] = useState("");
  const [isInternal, setIsInternal] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<UploadedFile[]>([]);
  const { modules } = useOrgModules(organizationId);
  // Catálogo: enviar produtos (foto + legenda do cadastro), vários de uma vez.
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [productPickerTries, setProductPickerTries] = useState(0);
  // The organization's name for catalog items ("consultas"); `undefined` = the default word.
  const [itemsName, setItemsName] = useState<string>();
  const sendItemsLabel = itemsName ? t`Enviar ${itemsName}` : t`Enviar itens`;
  const [recorderActive, setRecorderActive] = useState(false);
  const [sending, setSending] = useState(false);
  // Aceite de envio a número sem WhatsApp (texto e nota de voz).
  const { intercept: interceptNotOnWhatsapp, dialogProps: notOnWhatsappDialog } = useNotOnWhatsappAck();
  // Remonta o gravador depois de um envio de voz confirmado no diálogo.
  const [voiceKey, setVoiceKey] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const coarsePointer = useMediaQuery("(pointer: coarse)");

  const sendMessage = useMutation(api.conversations.sendMessage);
  const scheduleMessage = useMutation(api.scheduledMessages.schedule);
  const cancelScheduled = useMutation(api.scheduledMessages.cancel);
  const scheduledPending = useQuery(
    api.scheduledMessages.listPending,
    conversationId && scheduleOn ? { conversationId } : "skip"
  );

  // Capacidades do canal e janela de serviço (relógio só roda com janela).
  const channel: string | undefined = conversation?.channel;
  const transport: string | undefined = conversation?.channelProvider;
  const canSendTyping = channelSupports(channel, transport, "typingIndicator");
  const canRecordVoice = channelSupports(channel, transport, "voiceRecorder");
  const windowKind = conversationWindowKind(conversation);
  const windowExpiresAt: number | null = conversation?.serviceWindowExpiresAt ?? null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!windowKind) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, [windowKind]);
  const windowResult = getServiceWindowInfo(windowKind, windowExpiresAt, now);
  // Conta em modo leitura: o servidor também recusa; aqui só evitamos o erro (e a exportação segue liberada).
  const entitlements = useQuery(api.billing.getMyEntitlements, organizationId ? { organizationId } : "skip");
  const clock = useNow(true, 5 * 60_000);
  const readOnly = isEffectivelyReadOnly(entitlements, clock);
  const readOnlyBlocked = readOnlyBlocksSend({ readOnly, internal: isInternal, channel });
  const blocked = isComposerBlocked({
    windowBlocked: isComposerBlockedByWindow(windowKind, windowExpiresAt, now),
    readOnly,
    internal: isInternal,
    channel,
  });
  const mediaBlocked = mediaSendBlocked(channel, transport) && !isInternal;
  const textLimit = textLimitFor(channel, transport);
  const contactName =
    `${conversation?.contact?.firstName ?? ""} ${conversation?.contact?.lastName ?? ""}`.trim();

  const typing = useTypingBroadcast(conversationId, canSendTyping);

  // Anexos: botão de clipe, colar e arrastar usam o mesmo upload (mesma validação e limite).
  const attachmentUploader = useAttachmentUpload({
    organizationId,
    uploadedFiles: stagedFiles,
    onFilesUploaded: (newFiles) => setStagedFiles((prev) => [...prev, ...newFiles]),
    channel,
    transport,
  });
  const attachDisabled = sending || blocked || mediaBlocked || recorderActive;
  const attachFiles = (files: File[]) => {
    // Mesmo aviso do botão desligado; conversa encerrada não faz nada.
    if (mediaBlocked && !blocked) toast.error(mediaBlockedHint());
    // Enviando ou gravando: o colar/soltar já foi interceptado, então avisa em vez de engolir o arquivo.
    else if (!blocked && (sending || recorderActive)) toast.error(t`Não foi possível anexar agora. Tente de novo em instantes.`);
    if (attachDisabled) return;
    void attachmentUploader.uploadFiles(files, { strictType: true });
  };
  const attachFilesRef = useRef(attachFiles);
  attachFilesRef.current = attachFiles;

  // Alvo do arrastar: a coluna da conversa (pai do composer), com realce.
  const formRef = useRef<HTMLFormElement | null>(null);
  const [dropColumn, setDropColumn] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const form = formRef.current;
    const parent = form?.parentElement;
    const column = parent && parent !== document.body ? parent : (form ?? null);
    if (!column) return;
    // O realce é absoluto: a coluna precisa ser contexto de posicionamento.
    const previous = column.style.position;
    const needsPosition = getComputedStyle(column).position === "static";
    if (needsPosition) column.style.position = "relative";
    setDropColumn(column);
    return () => {
      if (needsPosition) column.style.position = previous;
      setDropColumn(null);
    };
  }, [canReply]);
  const { dragging: draggingFile } = useFileDropTarget({
    target: canReply ? dropColumn : null,
    onFiles: (files) => attachFilesRef.current(files),
  });

  // Tradução automática: módulo da org + conversa 1 a 1 (o chip decide se aparece).
  const translationSettings = useTranslationSettings(translationFeatureOn ? organizationId : null);
  const languageState = conversationLanguageState(conversation, translationSettings);
  const conversationLanguage = useConversationLanguage(conversationId);
  const scheduledLang =
    languageState.active && languageState.lang
      ? languageDisplayName(languageState.lang, { lower: true })
      : null;
  const scheduledLanguageNote = scheduledLang ? t`será enviada em ${scheduledLang}` : null;

  // F3: prévia viva ("Revisar rápido"/"Revisar antes"); `direct` = desvio do servidor.
  const requestPreview = useAction(api.translation.preview);
  const translationMode = composerTranslationMode({
    moduleEnabled: translationFeatureOn && translationSettings.moduleEnabled,
    outboundMode: translationSettings.outboundMode,
    languageState,
    isInternal: isInternal || isGroupConversation,
  });
  const preview = useComposerTranslation({
    conversationId,
    mode: translationMode,
    targetLang: languageState.lang,
    text,
    requestPreview: (args) =>
      requestPreview({ conversationId: args.conversationId as Id<"conversations">, text: args.text }),
  });
  const previewEditRef = useRef<HTMLTextAreaElement | null>(null);

  // O contador do canal mede o que SAI: a tradução (editada) quando há prévia.
  const counted = isInternal ? text : preview.counterText(text);
  const textCounter =
    textLimit && !isInternal && text.length > 0
      ? {
          label: formatTextCounter(measureText(counted, textLimit.unit), textLimit),
          parts: textPartsCount(counted, textLimit),
          over: textNeedsSplit(counted, textLimit),
        }
      : null;

  // Rascunho vindo de `location.state` (Nova conversa, handoff): aplica uma vez.
  useEffect(() => {
    if (!draft) return;
    setText(draft.text);
    consumeDraft();
  }, [draft, consumeDraft]);

  const focusInput = () => requestAnimationFrame(() => inputRef.current?.focus());

  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    if (!el) {
      setText((v) => v + emoji);
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? start;
    setText(text.slice(0, start) + emoji + text.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const quickReplies = useQuickReplies({
    organizationId,
    value: text,
    enabled: quickRepliesOn && !isInternal,
    onApply: (content) => {
      setText(content);
      focusInput();
    },
  });

  // Menção a membro no grupo: o "@" busca os membros no servidor, o texto
  // recebe "@<nome>" e os JIDs escolhidos viajam em `mentions[]` no envio.
  const groupMentions = useGroupMentions({
    groupChatId: isGroupConversation ? groupChatId : undefined,
    value: text,
    enabled: isGroupConversation && !isInternal,
    onChange: (next, cursorPosition) => {
      setText(next);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(cursorPosition, cursorPosition);
      });
    },
  });

  const handleSend = async (opts: { untranslated?: boolean; notOnWhatsappAck?: boolean } = {}) => {
    const trimmed = text.trim();
    if (!hasContentToSend(text, stagedFiles.length) || blocked || sending) return;
    setSending(true);
    try {
      // Tradução (F3): decide antes de criar a conversa; "Revisar antes" pode
      // só mostrar a prévia (primeiro Enter) e não enviar nada.
      const plan: SendPlan =
        !isInternal && trimmed ? await preview.decide(trimmed, opts) : { kind: "plain" };
      if (plan.kind === "confirm") {
        focusInput();
        return;
      }
      const id = conversationId ?? (await ensureConversation?.());
      if (!id) return;
      const attachments = stagedFiles.map((f) => f.fileId);
      const mentionedUserIds = isInternal ? extractMentionIds(trimmed) : undefined;
      // Só os JIDs cujo "@<nome>" sobreviveu no texto — quem apagou a menção
      // não quer mais notificar aquela pessoa.
      const memberMentions =
        isGroupConversation && !isInternal ? groupMentions.mentionsFor(trimmed) : [];
      await sendMessage({
        conversationId: id,
        ...sendArgsForPlan(plan, trimmed),
        contentType: attachments.length ? deriveContentType(stagedFiles) : "text",
        isInternal,
        attachments: attachments.length ? attachments : undefined,
        mentionedUserIds: mentionedUserIds?.length ? mentionedUserIds : undefined,
        replyToMessageId: !isInternal && replyTo ? (replyTo._id as Id<"messages">) : undefined,
        mentions: memberMentions.length ? memberMentions : undefined,
        ...(opts.notOnWhatsappAck ? { notOnWhatsappAck: true } : {}),
      });
      track("message_sent", { kind: isInternal ? "note" : attachments.length ? deriveContentType(stagedFiles) : "text" });
      // Defensivo: só limpa o que foi enviado. Texto (ou anexo) que entrou
      // depois do Enter fica no campo em vez de sumir.
      setText((current) => (current.trim() === trimmed ? "" : current));
      setStagedFiles((prev) => prev.filter((f) => !attachments.includes(f.fileId)));
      setReplyTo(null);
      groupMentions.reset();
      typing.stop();
      onSent?.();
    } catch (error) {
      // Número sem WhatsApp: pede o aceite; o texto digitado fica no campo.
      if (!interceptNotOnWhatsapp(error, () => void handleSend({ ...opts, notOnWhatsappAck: true }))) {
        toast.error(convexErrorOr(error, t`Não foi possível enviar a mensagem. Tente de novo.`));
      }
    } finally {
      setSending(false);
    }
  };

  const handleSendVoice = async (file: UploadedFile, notOnWhatsappAck = false) => {
    if (!conversationId) throw new Error("no conversation");
    try {
      await sendMessage({
        conversationId,
        content: "",
        contentType: "audio",
        attachments: [file.fileId],
        replyToMessageId: replyTo ? (replyTo._id as Id<"messages">) : undefined,
        ...(notOnWhatsappAck ? { notOnWhatsappAck: true } : {}),
      });
    } catch (error) {
      // Número sem WhatsApp: a gravação fica na prévia do gravador (o erro
      // "adiado" não limpa nem avisa); só confirmar no diálogo envia.
      if (
        interceptNotOnWhatsapp(error, () => {
          void handleSendVoice(file, true)
            .then(() => setVoiceKey((k) => k + 1))
            .catch(() => toast.error(t`Não foi possível enviar a nota de voz.`));
        })
      ) {
        throw new SendDeferredError();
      }
      throw error;
    }
    track("message_sent", { kind: "audio" });
    setReplyTo(null);
    typing.stop();
    onSent?.();
  };

  // Agendamento — popover com datetime no composer.
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleValue, setScheduleValue] = useState("");

  const handleSchedule = async () => {
    if (!conversationId || !text.trim() || !scheduleValue) return;
    const scheduledAt = new Date(scheduleValue).getTime();
    if (Number.isNaN(scheduledAt)) return;
    try {
      // Menção também no agendado: o "@fulano" sobrevivia como TEXTO mas não
      // notificava ninguém na entrega.
      const trimmed = text.trim();
      const memberMentions = isGroupConversation ? groupMentions.mentionsFor(trimmed) : [];
      // Tradução (F3, D9): agenda já traduzida quando a prévia existe; sem ela,
      // o servidor traduz na entrega (F1). Nunca espera a prévia aqui.
      const plan: SendPlan = planTranslatedSend({
        mode: translationMode,
        typed: trimmed,
        preview: preview.result,
        editedText: preview.editedText,
        strictArmed: true,
      });
      const args = sendArgsForPlan(plan, trimmed);
      await scheduleMessage({
        conversationId,
        ...args,
        scheduledAt,
        ...(memberMentions.length ? { mentions: memberMentions } : {}),
      });
      const quando = formatDateTime(scheduledAt);
      toast.success(
        "translation" in args
          ? t`Mensagem traduzida e agendada para ${quando}`
          : t`Mensagem agendada para ${quando}`
      );
      setText("");
      setScheduleOpen(false);
      groupMentions.reset();
      typing.stop();
    } catch (err) {
      toast.error(mutationErrorMessage(err, t`Não foi possível agendar.`));
    }
  };

  const handleCancelScheduled = async (id: string) => {
    try {
      await cancelScheduled({ scheduledMessageId: id as Id<"scheduledMessages"> });
      toast.success(t`Agendamento cancelado`);
    } catch {
      toast.error(t`Não foi possível cancelar o agendamento.`);
    }
  };

  // Draft per organization + member + conversation survives reload (see useComposerDraft).
  const { member } = usePermissions(organizationId);
  useComposerDraft({
    organizationId,
    conversationId,
    memberId: member?._id,
    text,
    isInternal,
    onRestore: (stored) => setText((current) => (current === "" ? stored : current)),
  });

  // Pending app updates never reload under unsent content (src/lib/pwa/composerDirty.ts). The persistent draft
  // above only reduces the damage if a reload happens anyway; it does NOT relax this rule.
  const dirtyId = useId();
  const hasUnsent = text.trim() !== "" || stagedFiles.length > 0;
  useEffect(() => {
    setComposerDirty(dirtyId, hasUnsent);
    return () => setComposerDirty(dirtyId, false);
  }, [dirtyId, hasUnsent]);

  if (!canReply) {
    return (
      <div className="shrink-0 p-4 border-t border-border bg-surface-raised text-center">
        <p className="text-sm text-text-muted"><Trans>Você não tem permissão para enviar mensagens.</Trans></p>
      </div>
    );
  }

  const composerEmpty = text.trim() === "" && stagedFiles.length === 0;
  const showVoice =
    voiceOn && canRecordVoice && !isInternal && !readOnlyBlocked && !!conversationId && (recorderActive || composerEmpty);
  const showSchedule =
    scheduleOn && !showVoice && !isInternal && !blocked && !!conversationId && text.trim() !== "";

  return (
    <>
      {readOnlyBlocked && (
        <p role="status" className="px-3 pt-2 text-caption text-text-secondary">
          <Trans>
            Conta em modo leitura: você continua vendo tudo e pode <Link to="/app/configuracoes?secao=data" className="text-brand-400 hover:text-brand-300 underline underline-offset-2">exportar os dados</Link>.
          </Trans>
        </p>
      )}
      <FileDropOverlay container={dropColumn} active={draggingFile && !attachDisabled} />
      <ComposerView
        rootRef={formRef}
        onAttachFiles={attachFiles}
        variant={variant}
        text={text}
        onTextChange={(value) => {
          setText(value);
          // O "@" do grupo depende da posição do cursor, que só existe no DOM
          // depois que o React aplica o valor.
          requestAnimationFrame(() =>
            groupMentions.setCursor(inputRef.current?.selectionStart ?? value.length)
          );
          typing.notifyActivity(isInternal);
        }}
        isInternal={isInternal}
        onInternalChange={setIsInternal}
        showInternalToggle={internalNoteOn}
        placeholder={placeholderFor({ internal: isInternal, blocked, group: isGroupConversation, readOnly: readOnlyBlocked })}
        blocked={blocked}
        canSend={hasContentToSend(text, stagedFiles.length)}
        sending={sending}
        onSend={() => void handleSend()}
        onOpenQuickReplies={
          quickRepliesOn && !isInternal
            ? () => {
                // Com rascunho, "/" apagaria o texto (o gatilho só vale na mensagem inteira):
                // abre a lista de respostas rápidas em vez disso.
                if (text.trim() === "") {
                  setText("/");
                  focusInput();
                } else {
                  quickReplies.setManageOpen(true);
                }
              }
            : undefined
        }
        sendingLabel={preview.waitingSend ? t`Traduzindo…` : null}
        fieldReadOnly={preview.waitingSend}
        translationPreview={
          preview.view ? (
            <TranslationPreviewRow
              view={preview.view}
              editing={preview.editing}
              editedText={preview.editedText}
              edited={preview.edited}
              armed={preview.armed}
              strict={translationMode === "strict"}
              onRetry={preview.retry}
              onEdit={() => {
                preview.startEdit();
                requestAnimationFrame(() => previewEditRef.current?.focus());
              }}
              onEditChange={preview.setEditedText}
              onRestore={() => {
                preview.restoreTranslation();
                focusInput();
              }}
              onUntranslated={() => void handleSend({ untranslated: true })}
              onEditKeyDown={(e) => {
                if (!isSendKeyFor(e, coarsePointer)) return;
                e.preventDefault();
                void handleSend();
              }}
              editRef={previewEditRef}
            />
          ) : null
        }
        onKeyDownBefore={(e) => groupMentions.handleKeyDown(e) || quickReplies.handleKeyDown(e)}
        inputRef={inputRef}
        teamMembers={assignableMembers(teamMembers)}
        windowInfo={
          variant === "embedded" && windowResult
            ? { text: windowResult.text, closed: windowResult.closed }
            : null
        }
        replyBar={
          replyTo
            ? {
                author: replyAuthorLabel(replyTo, contactName),
                preview: replyPreviewText(replyTo),
                onCancel: () => setReplyTo(null),
              }
            : null
        }
        attachmentNotice={
          stagedFiles.length > 1 && channel === "whatsapp"
            ? t`WhatsApp: apenas o primeiro anexo será enviado`
            : null
        }
        textCounter={textCounter}
        hideField={recorderActive}
        pendingRows={
          scheduledPending && scheduledPending.length > 0 ? (
            <div className="mb-2 space-y-1">
              {scheduledPending.map((item) => {
                const idiomaAlvo = item.targetLang ? languageDisplayName(item.targetLang, { lower: true }) : "";
                return (
                  <ScheduledPendingRow
                    key={item._id}
                    item={item}
                    onCancel={() => handleCancelScheduled(item._id)}
                    languageNote={
                      item.targetLang
                        ? t`traduzida para ${idiomaAlvo}`
                        : scheduledLanguageNote
                    }
                  />
                );
              })}
            </div>
          ) : null
        }
        dropdowns={
          <>
            <QuickReplyDropdown
              open={quickReplies.open}
              items={quickReplies.items}
              activeIndex={quickReplies.activeIndex}
              onPick={quickReplies.pick}
              onManage={() => quickReplies.setManageOpen(true)}
            />
            <GroupMentionDropdown
              open={groupMentions.open}
              items={groupMentions.items}
              activeIndex={groupMentions.activeIndex}
              onPick={groupMentions.pick}
              pending={groupMentions.pending}
            />
          </>
        }
        attachButton={
          <FileUploadButton
            organizationId={organizationId}
            uploadedFiles={stagedFiles}
            uploader={attachmentUploader}
            onFilesUploaded={(newFiles) => setStagedFiles((prev) => [...prev, ...newFiles])}
            onFilesRemoved={(fileId) => setStagedFiles((prev) => prev.filter((f) => f.fileId !== fileId))}
            // Botão de 44 px redondo; os arquivos anexados viram uma bandeja acima da linha.
            variant="composer"
            disabled={sending || blocked || mediaBlocked}
            disabledHint={mediaBlocked ? mediaBlockedHint() : undefined}
            channel={channel}
            transport={transport}
          />
        }
        productButton={
          modules.catalog && conversationId && !isInternal ? (
            <Tooltip content={mediaBlocked ? mediaBlockedHint() : itemsName ? t`Enviar ${itemsName} do catálogo` : t`Enviar itens do catálogo`}>
              <button
                type="button"
                onClick={() => {
                  setProductPickerOpen(true);
                  setProductPickerTries((n) => n + 1);
                }}
                disabled={sending || blocked || mediaBlocked || recorderActive}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-brand-500/10 hover:text-brand-500 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-text-muted"
                aria-label={sendItemsLabel}
              >
                <ShoppingBag size={18} aria-hidden="true" />
              </button>
            </Tooltip>
          ) : undefined
        }
        emojiButton={<EmojiPickerButton onPick={insertEmoji} disabled={sending} />}
        schedule={
          showSchedule
            ? {
                open: scheduleOpen,
                value: scheduleValue,
                onToggle: () => {
                  if (scheduleOpen) {
                    setScheduleOpen(false);
                    return;
                  }
                  setScheduleValue(defaultScheduleValue(Date.now()));
                  setScheduleOpen(true);
                },
                onChange: setScheduleValue,
                onSubmit: handleSchedule,
                onClose: () => setScheduleOpen(false),
              }
            : null
        }
        languageControl={
          translationFeatureOn && languageState.eligible && conversationId ? (
            <ConversationLanguageChip
              state={languageState}
              teamLanguage={translationSettings.teamLanguage}
              onSelect={(choice) => void conversationLanguage.choose(choice)}
              showBoth={conversationLanguage.showBoth}
              onShowBothChange={conversationLanguage.setShowBoth}
              hasContact={!!conversation?.contact}
              onClosed={focusInput}
            />
          ) : null
        }
        voice={
          showVoice ? (
            <VoiceRecorder
              key={voiceKey}
              organizationId={organizationId}
              onActiveChange={setRecorderActive}
              onRecorded={handleSendVoice}
            />
          ) : undefined
        }
      />
      {modules.catalog && conversationId && (
        <ErrorBoundary resetKey={productPickerTries} fallback={<></>}>
          <Suspense fallback={null}>
            <ProductSendPicker
              organizationId={organizationId}
              conversationId={conversationId}
              open={productPickerOpen}
              onClose={() => setProductPickerOpen(false)}
              onSent={() => {
                typing.stop();
                onSent?.();
              }}
              interceptNotOnWhatsapp={interceptNotOnWhatsapp}
              onItemsName={setItemsName}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <QuickRepliesModal
        organizationId={organizationId}
        open={quickReplies.manageOpen}
        onClose={() => quickReplies.setManageOpen(false)}
      />
      <ConfirmDialog {...notOnWhatsappDialog} />
    </>
  );
}
