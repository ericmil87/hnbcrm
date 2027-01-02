import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { setComposerDirty } from "@/lib/pwa/composerDirty";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { useCopilotStream } from "@/hooks/useCopilotStream";
import { useExpiryRerender } from "@/hooks/useExpiryRerender";
import { useNow } from "@/hooks/useNow";
import { buildTimeline, findLiveUserId, proposalOutcomes, type TimelineItem } from "@/lib/copilotTurns";
import {
  appendTranscript,
  AttachmentUploadError,
  imageSendProblem,
  validateImageFile,
  COPILOT_IMAGE_TYPES,
  type AttachmentProblem,
} from "@/lib/copilotAttachments";
import { decidePaste } from "@/lib/composerFiles";
import { useFileDropTarget } from "@/hooks/useFileDropTarget";
import { toolLabel } from "@/lib/copilotToolLabels";
import { SlideOver } from "@/components/ui/SlideOver";
import { Spinner } from "@/components/ui/Spinner";
import { AssistantTurn } from "./AssistantTurn";
import { OutcomeRow } from "./OutcomeRow";
import { ProposalCards } from "./ProposalCards";
import { useProposals } from "./useProposals";
import { useCopilotAttachments } from "./useCopilotAttachments";
import { useCopilotVoice } from "./useCopilotVoice";
import { ImagePreview, ProblemLine, RetryButton, VoiceStatus } from "./ComposerExtras";
import { Sparkles, Plus, Send, ArrowDown, ImageIcon, Mic } from "lucide-react";
import { track } from "@/lib/analytics";
import { cn } from "@/lib/utils";

// Sent to the copilot as the user's own question, so it goes in the user's language.
const suggestions = () => [
  t`Como está meu funil?`,
  t`Quais leads quentes estão sem resposta?`,
  t`Resuma as métricas do mês`,
];

/** Closer than this to the end counts as "following the conversation". */
const NEAR_BOTTOM_PX = 80;

const ATTACH_BUTTON =
  "h-11 w-11 shrink-0 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Last answer of a thread query, shown again on reopen until the new subscription replies. */
function useLastOfThread<T>(threadId: string | null, value: T | null | undefined): T | undefined {
  const [cached, setCached] = useState<{ threadId: string; value: T } | null>(null);
  useEffect(() => {
    if (threadId && value) setCached({ threadId, value });
  }, [threadId, value]);
  return value ?? (cached && cached.threadId === threadId ? cached.value : undefined);
}

interface CopilotPanelProps {
  organizationId: Id<"organizations">;
  open: boolean;
  onClose: () => void;
}

export function CopilotPanel(props: CopilotPanelProps) {
  const { organizationId } = props;
  const active = props.open === true;
  const { live, isStreaming, error, threadId, sendMessage, startNewThread, discardThread } =
    useCopilotStream(organizationId);

  // Painel FECHADO não assina o histórico: a query reativa seria reexecutada a
  // cada mensagem do thread mesmo sem ninguém olhando. Ao reabrir, o último
  // resultado do MESMO thread é mostrado até a assinatura nova responder (sem
  // "flash" vazio).
  const liveMessages = useQuery(
    api.copilot.getThreadMessages,
    threadId && active ? { threadId } : "skip"
  );
  const liveProposals = useQuery(
    api.copilotProposalOutcomes.threadProposals,
    threadId && active ? { threadId } : "skip"
  );
  // `null` = o servidor diz que a thread não é desta conta (ou sumiu): descarta em silêncio.
  // Só com o usuário carregado: sem sessão a query também devolve null e isso não é "thread alheia".
  const loggedInUser = useQuery(api.auth.loggedInUser);
  useEffect(() => {
    if (threadId && liveMessages === null && loggedInUser) discardThread();
  }, [threadId, liveMessages, loggedInUser, discardThread]);
  const messages = useLastOfThread(threadId, liveMessages);
  const threadRows = useLastOfThread(threadId, liveProposals);

  const now = Date.now();
  useNow(active);
  const nextExpiry = (threadRows ?? []).reduce<number | null>(
    (next, p) => (p.status === "pending" && p.expiresAt > now && (next === null || p.expiresAt < next) ? p.expiresAt : next),
    null
  );
  useExpiryRerender(nextExpiry);
  const outcomes = proposalOutcomes(threadRows ?? [], now);
  const proposals = useProposals(organizationId, active, {
    ids: new Set((threadRows ?? []).map((p) => p._id as string)),
    resolved: new Set(outcomes.map((o) => o.id)),
  });

  // Which saved user row is the message just sent: it keeps the keys of the live exchange, so
  // nothing unmounts when the answer goes from the stream to the database.
  const knownAtSend = useRef<ReadonlySet<string>>(new Set<string>());
  const aliases = useRef<Map<string, number> | null>(null);
  aliases.current ??= new Map();
  if (live && messages && ![...aliases.current.values()].includes(live.seq)) {
    const id = findLiveUserId(messages, live.userText, knownAtSend.current, live.image);
    if (id) aliases.current.set(id, live.seq);
  }
  const timeline = buildTimeline({
    messages: messages ?? [],
    live,
    streaming: isStreaming,
    error,
    aliases: aliases.current,
    outcomes,
    now,
  });

  const [input, setInput] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [imageProblem, setImageProblem] = useState<AttachmentProblem | null>(null);
  const [imageNote, setImageNote] = useState("");
  const [uploading, setUploading] = useState(false);
  /** The box holds a transcript the person has not touched yet: announced once. */
  const [toReview, setToReview] = useState(false);
  const { upload, transcribe } = useCopilotAttachments(organizationId);
  const voice = useCopilotVoice({
    upload,
    transcribe,
    active,
    onTranscript: (text) => {
      setInput((current) => appendTranscript(current, text));
      setToReview(true);
    },
  });

  // The panel stays mounted across routes: unsent content blocks a silent app update (lib/pwa/composerDirty.ts).
  const dirtyId = useId();
  const hasUnsent = input.trim() !== "" || image !== null || voice.busy;
  useEffect(() => {
    setComposerDirty(dirtyId, hasUnsent);
    return () => setComposerDirty(dirtyId, false);
  }, [dirtyId, hasUnsent]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const micRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Follows the end of the conversation only while the person is there.
  const following = useRef(true);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const goToEnd = () => {
    following.current = true;
    setAwayFromEnd(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    setAwayFromEnd(!following.current);
  };
  useLayoutEffect(() => {
    if (active) goToEnd();
  }, [active, threadId]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [messages, live, threadRows, proposals.open.length, proposals.notices.length]);

  // Textarea auto-expansível (até um teto, depois rola internamente).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  /** A new conversation or another organization: what was on its way to be sent is dropped. */
  const draft = useRef(0);
  const discardAttachments = () => {
    draft.current++;
    setImage(null);
    setImageProblem(null);
    setImageNote("");
    setUploading(false);
    setToReview(false);
    voice.discard();
  };
  const shownOrganization = useRef(organizationId);
  useEffect(() => {
    if (shownOrganization.current === organizationId) return;
    shownOrganization.current = organizationId;
    discardAttachments();
    // Only the organization matters; the function is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId]);

  const busy = isStreaming || uploading;

  const attach = (files: File[]) => {
    const file = files[0];
    if (!file || busy) return;
    const problem = validateImageFile(file);
    setImageProblem(problem);
    setImageNote(!problem && files.length > 1 ? t`Uma imagem por mensagem: anexamos só a primeira.` : "");
    if (!problem) setImage(file);
  };

  const removeImage = () => {
    setImage(null);
    setImageProblem(null);
    setImageNote("");
    textareaRef.current?.focus({ preventScroll: true });
  };

  const [dropTarget, setDropTarget] = useState<HTMLDivElement | null>(null);
  const { dragging } = useFileDropTarget({ target: dropTarget, onFiles: attach });

  // The transcript waits for review; on touch, focusing the field would open the keyboard.
  useEffect(() => {
    if (voice.transcripts > 0 && !window.matchMedia("(pointer: coarse)").matches) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [voice.transcripts]);

  const cancelVoice = () => {
    voice.discard();
    // The button is disabled until the next render.
    requestAnimationFrame(() => micRef.current?.focus({ preventScroll: true }));
  };

  const markSent = () => {
    track("copilot_message_sent");
    setToReview(false);
    knownAtSend.current = new Set((messages ?? []).map((m) => m._id));
    goToEnd();
  };

  const sendImage = async (file: File) => {
    const id = draft.current;
    const text = input;
    setUploading(true);
    setImageProblem(null);
    setImageNote("");
    let storageId: Id<"_storage">;
    try {
      storageId = await upload(file, file.type, "image");
    } catch (e) {
      if (id !== draft.current) return;
      setUploading(false);
      setImageProblem(
        e instanceof AttachmentUploadError ? imageSendProblem(e.code, e.serverMessage) : imageSendProblem(undefined)
      );
      return;
    }
    if (id !== draft.current) return;
    setUploading(false);
    setInput("");
    setImage(null);
    markSent();
    const result = await sendMessage(text.trim(), { storageId, kind: "image" });
    if (id !== draft.current || result.ok) return;
    setInput((current) => current || text);
    setImage((current) => current ?? file);
    if (!result.silent) setImageProblem(imageSendProblem(result.code, result.message));
  };

  const handleSend = (suggestion?: string) => {
    if (busy || voice.phase === "recording" || voice.transcribing) return;
    if (suggestion === undefined && image) return void sendImage(image);
    const value = (suggestion ?? input).trim();
    if (!value) return;
    setInput("");
    setImageProblem(null);
    markSent();
    void sendMessage(value);
  };

  /** Nothing left to focus in the cards. On touch, focusing the field would open the keyboard. */
  const focusPanel = (leftId: string) => {
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-outcome-id="${leftId}"]`);
    if (row) return row.focus({ preventScroll: true });
    const touch = window.matchMedia("(pointer: coarse)").matches;
    (touch ? scrollRef.current : textareaRef.current)?.focus({ preventScroll: true });
  };

  const handleNewThread = () => {
    setInput("");
    discardAttachments();
    proposals.clearNotices();
    startNewThread();
  };

  const hasConversation = threadId !== null || timeline.length > 0;

  // What a screen reader hears about the answer being written.
  const liveItem = timeline.find((item) => item.kind === "turn" && item.key === `turn-live:${live?.seq}`);
  const streamStatus = !live
    ? ""
    : isStreaming
      ? liveItem?.kind === "turn" && liveItem.reading
        ? t`Lendo a imagem…`
        : liveItem?.kind === "turn" && liveItem.current !== null
        ? `${toolLabel(liveItem.current).doing}…`
        : liveItem?.kind === "turn" && liveItem.thinking
          ? t`Pensando…`
          : t`respondendo…`
      : error
        ? ""
        : t`Resposta pronta`;

  const composerStatus =
    voice.phase === "recording"
      ? t`Gravando`
      : voice.transcribing
        ? t`Transcrevendo…`
        : (voice.problem?.message ??
          voice.captureError ??
          imageProblem?.message ??
          (uploading
            ? t`Enviando a imagem…`
            : imageNote ||
              (image ? t`Imagem anexada` : toReview ? t`Transcrição pronta. Revise e envie.` : "")));

  const newThreadButton = (
    <button
      onClick={handleNewThread}
      disabled={busy}
      className="h-11 w-11 shrink-0 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors disabled:opacity-50 disabled:pointer-events-none"
      aria-label={t`Nova conversa`}
      title={t`Nova conversa`}
    >
      <Plus size={18} />
    </button>
  );

  const content = (
    <div ref={setDropTarget} className="relative flex min-h-0 flex-1 flex-col">
      {/* Inside the dialog: with aria-modal, some screen readers ignore what is outside. It mounts
          empty with the panel and only then gets text, or nothing would be announced. */}
      <div role="status" aria-live="polite" className="sr-only">
        <span key={proposals.announcement.seq}>{proposals.announcement.text}</span>
      </div>
      <div aria-live="polite" className="sr-only" data-testid="stream-status">
        {streamStatus}
      </div>
      <div aria-live="polite" className="sr-only" data-testid="composer-status">
        {composerStatus}
      </div>
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-card border-2 border-dashed border-brand-500 bg-surface-base/80 text-sm text-text-primary">
          <Trans>Solte a imagem aqui</Trans>
        </div>
      )}
      {/* Mensagens */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          tabIndex={-1}
          onScroll={handleScroll}
          data-testid="copilot-scroll"
          className="outline-none flex-1 min-h-0 overflow-y-auto px-4 py-4 md:px-6 space-y-4"
        >
          {!hasConversation ? (
            <EmptyState onPickSuggestion={(s) => handleSend(s)} />
          ) : (
            <>
              {threadId && messages === undefined && (
                <div className="flex justify-center py-8">
                  <Spinner size="lg" />
                </div>
              )}
              {timeline.map((item) => (
                <TimelineEntry key={item.key} item={item} />
              ))}
            </>
          )}

          {/* Propostas abertas (two-phase): só executam aqui */}
          <ProposalCards proposals={proposals} onFocusLost={focusPanel} />
        </div>
        {awayFromEnd && (
          <button
            type="button"
            onClick={goToEnd}
            className="absolute bottom-2 left-1/2 flex min-h-11 -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-surface-raised px-4 text-caption text-text-secondary shadow-elevated hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <ArrowDown size={14} aria-hidden="true" />
            <Trans>Ir para o fim</Trans>
          </button>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 space-y-2 border-t border-border p-3 md:p-4">
        <VoiceStatus voice={{ ...voice, discard: cancelVoice }} onOpenSettings={props.onClose} />
        {image && <ImagePreview file={image} uploading={uploading} onRemove={removeImage} />}
        {imageProblem && (
          <ProblemLine problem={imageProblem} onOpenSettings={props.onClose}>
            {imageProblem.retry && image && <RetryButton onClick={() => handleSend()} disabled={busy} />}
          </ProblemLine>
        )}
        {imageNote && <p className="text-caption text-text-muted">{imageNote}</p>}
        {/* Below `md` the text box takes its own line, so the buttons never squeeze it. */}
        <div className="flex flex-wrap items-end gap-2 md:flex-nowrap">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setToReview(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            onPaste={(e) => {
              const decision = decidePaste(e.clipboardData, new Date());
              if (!decision.intercept) return;
              e.preventDefault();
              attach(decision.files);
            }}
            placeholder={image ? t`Legenda (opcional)` : t`Pergunte algo ao copiloto...`}
            rows={1}
            disabled={busy}
            className="min-w-0 basis-full resize-none px-3 py-2.5 bg-surface-raised border border-border-strong text-text-primary rounded-lg text-base md:basis-0 md:flex-1 md:text-sm placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:opacity-60 max-h-40"
          />
          <input
            ref={fileRef}
            type="file"
            accept={COPILOT_IMAGE_TYPES.join(",")}
            className="hidden"
            data-testid="image-input"
            onChange={(e) => {
              attach(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            className={ATTACH_BUTTON}
            aria-label={t`Anexar imagem`}
          >
            <ImageIcon size={20} aria-hidden="true" />
          </button>
          <button
            ref={micRef}
            type="button"
            onClick={voice.start}
            disabled={busy || voice.busy}
            className={ATTACH_BUTTON}
            aria-label={t`Gravar áudio`}
          >
            <Mic size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => handleSend()}
            disabled={(!input.trim() && !image) || busy || voice.phase === "recording" || voice.transcribing}
            className="ml-auto md:ml-0 h-11 w-11 shrink-0 flex items-center justify-center rounded-full bg-brand-600 text-white hover:bg-brand-700 active:bg-brand-800 disabled:opacity-50 disabled:pointer-events-none transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-base"
            aria-label={t`Enviar mensagem`}
          >
            <Send size={18} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <SlideOver
      open={props.open}
      onClose={props.onClose}
      title={t`Copiloto`}
      titleIcon={<Sparkles size={18} className="text-brand-500 shrink-0" aria-hidden="true" />}
      headerActions={newThreadButton}
      className="md:w-[520px] lg:w-[600px] xl:w-[680px]"
      bodyClassName="flex-1 min-h-0 flex flex-col overflow-hidden"
    >
      {content}
    </SlideOver>
  );
}

function EmptyState({ onPickSuggestion }: { onPickSuggestion: (text: string) => void }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-4 py-8">
      <div className="h-12 w-12 rounded-full bg-brand-500/10 flex items-center justify-center mb-4">
        <Sparkles size={24} className="text-brand-500" />
      </div>
      <h3 className="text-base font-semibold text-text-primary mb-1">
        <Trans>Olá! Eu sou o Copiloto do HNBCRM</Trans>
      </h3>
      <p className="text-sm text-text-secondary mb-6 max-w-xs">
        <Trans>Posso consultar seu funil, leads, contatos e métricas para te ajudar. Experimente uma sugestão:</Trans>
      </p>
      <div className="w-full max-w-xs space-y-2">
        {suggestions().map((s) => (
          <button
            key={s}
            onClick={() => onPickSuggestion(s)}
            className="w-full min-h-[44px] px-4 py-2.5 text-left text-sm text-text-primary bg-surface-overlay border border-border rounded-lg hover:border-brand-500 hover:bg-brand-500/10 transition-colors"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

function TimelineEntry({ item }: { item: TimelineItem }) {
  if (item.kind === "turn") return <AssistantTurn turn={item} />;
  if (item.kind === "outcome") return <OutcomeRow outcome={item.outcome} />;
  return (
    <div className="flex justify-end">
      <div
        data-testid="user-bubble"
        className="max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-sm bg-brand-600 text-white whitespace-pre-wrap break-words"
      >
        {item.image && (
          <span className={cn("flex items-center gap-1.5 text-caption opacity-80", item.text && "mb-1")}>
            <ImageIcon size={14} aria-hidden="true" />
            <Trans>Imagem</Trans>
          </span>
        )}
        {item.text}
      </div>
    </div>
  );
}
