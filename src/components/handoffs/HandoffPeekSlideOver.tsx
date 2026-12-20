import { useLayoutEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ArrowLeftRight, MessageSquareOff, Sparkles } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { SlideOver } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { MessageBubble } from "@/components/inbox/MessageBubble";
import { getAiDraft, AiInstructionPopover } from "@/components/inbox/AiDraftCard";
import type { InboxMessage } from "@/components/inbox/types";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { useRetryDelivery } from "@/components/inbox/useRetryDelivery";
import { useNeedsRelationGuard } from "@/components/contacts/useNeedsRelationGuard";
import { usePermissions } from "@/hooks/usePermissions";
import { VOCAB } from "@/lib/vocab";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

// Últimas mensagens exibidas no peek — contexto suficiente para decidir sem
// carregar a conversa inteira.
const THREAD_LIMIT = 30;

// `getHandoffs` retorna v.any(): descrevemos aqui só o que o peek consome.
export interface PeekHandoff {
  _id: string;
  reason: string;
  summary?: string | null;
  suggestedActions?: string[];
  createdAt: number;
  conversationId?: string | null;
  /** Título pronto do servidor: o lead, ou o nome da SALA num repasse de grupo. */
  title?: string | null;
  /** Repasse vindo de uma conversa de grupo — não tem lead nem contato. */
  isGroup?: boolean;
  lead?: {
    title?: string;
    value?: number;
    temperature?: string;
    qualification?: {
      budget?: boolean;
      authority?: boolean;
      need?: boolean;
      timeline?: boolean;
      score?: number;
    } | null;
  } | null;
  contact?: { firstName?: string; lastName?: string; company?: string } | null;
}

interface HandoffPeekSlideOverProps {
  organizationId: Id<"organizations">;
  handoff: PeekHandoff;
  onClose: () => void;
  onAccept: (handoffId: string) => Promise<void>;
  onReject: (handoffId: string, instruction?: string) => Promise<void>;
  busy?: boolean;
}

const BANT_LABELS: { key: "budget" | "authority" | "need" | "timeline"; label: string }[] = defineCopy(() => [
  { key: "budget", label: t`Orçamento` },
  { key: "authority", label: t`Decisor` },
  { key: "need", label: t`Necessidade` },
  { key: "timeline", label: t`Prazo` },
]);

const TEMPERATURE_LABELS: Record<string, string> = defineCopy(() => ({
  hot: t`Quente`,
  warm: t`Morno`,
  cold: t`Frio`,
}));

function temperatureVariant(temperature: string): "error" | "warning" | "info" {
  if (temperature === "hot") return "error";
  if (temperature === "warm") return "warning";
  return "info";
}

// Rodapé abaixo de sm: os dois botões dividem a largura (144 px cada a 320 px),
// então o texto pode quebrar em duas linhas com padding menor; de sm para cima
// volta ao botão md de uma linha. `coarse:min-h-11` do Button segue valendo.
const FOOTER_BUTTON_FIT =
  "h-auto min-h-11 px-3 py-1.5 leading-tight whitespace-normal text-center sm:h-10 sm:min-h-0 sm:px-4 sm:py-0 sm:whitespace-nowrap";

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

/**
 * Espiar o repasse antes de decidir: contexto estruturado (motivo, resumo da
 * IA, ações sugeridas, sinais do lead) + as últimas mensagens em modo leitura.
 * Aceitar/rejeitar ficam no rodapé fixo.
 */
export function HandoffPeekSlideOver({
  organizationId,
  handoff,
  onClose,
  onAccept,
  onReject,
  busy = false,
}: HandoffPeekSlideOverProps) {
  const conversationId = handoff.conversationId ?? null;

  const messages = useQuery(
    api.conversations.getMessages,
    // A espiada só mostra as últimas THREAD_LIMIT: pede uma a mais só para
    // saber se há mensagens anteriores (aviso "Exibindo as últimas…").
    conversationId
      ? { conversationId: conversationId as Id<"conversations">, limit: THREAD_LIMIT + 1 }
      : "skip"
  ) as InboxMessage[] | undefined;

  const conversation = useQuery(
    api.conversations.getConversationById,
    conversationId ? { conversationId: conversationId as Id<"conversations"> } : "skip"
  ) as { channel?: string } | null | undefined;

  const threadRef = useRef<HTMLDivElement>(null);

  // Terceira saída além de aceitar/rejeitar: instruir a IA e revisar o
  // rascunho depois, sem tomar a conversa para si agora.
  const requestAiDraft = useMutation(api.attendant.requestAiDraft);
  const [instructOpen, setInstructOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [instructing, setInstructing] = useState(false);
  // Popover do "Devolver à IA" (rejeitar respondendo o que a IA precisava).
  const [returnOpen, setReturnOpen] = useState(false);
  const returnRef = useRef<HTMLButtonElement>(null);

  const handleInstruct = async () => {
    const text = instruction.trim();
    if (!conversationId || !text) return;
    setInstructing(true);
    const guardContext = {
      conversationId: conversationId as Id<"conversations">,
      name: `${handoff.contact?.firstName ?? ""} ${handoff.contact?.lastName ?? ""}`.trim(),
      confirmLabel: t`Virar lead e pedir sugestão`,
    };
    try {
      const result: unknown = await requestAiDraft({
        conversationId: conversationId as Id<"conversations">,
        instruction: text,
      });
      if (relationGuard.intercept(result, guardContext, () => void handleInstruct())) return;
      setInstruction("");
      setInstructOpen(false);
      toast.success(t`Instrução enviada. A IA vai propor uma resposta para você revisar em Conversas`);
    } catch (e) {
      if (relationGuard.intercept(e, guardContext, () => void handleInstruct())) return;
      toast.error(mutationErrorMessage(e, t`Não foi possível enviar a instrução. Tente de novo.`));
    } finally {
      setInstructing(false);
    }
  };

  // Transcrever é leitura assistida (não fala com o cliente): fica disponível
  // no peek para dar sentido a um áudio antes de decidir sobre o repasse.
  const transcribe = useAction(api.transcription.transcribe);
  // Tentar novamente uma entrega que falhou não exige assumir a conversa: só `inbox:reply`.
  const { can } = usePermissions(organizationId);
  // Contato que não é cliente: o servidor pede o tipo antes de acionar a IA (Virar lead exige `contacts:edit`).
  const relationGuard = useNeedsRelationGuard(can("contacts", "edit"));
  const canRetryDelivery = can("inbox", "reply");
  const { retryDelivery, retryingIds, ackDialogProps: retryAckDialogProps } = useRetryDelivery();
  const [transcribingIds, setTranscribingIds] = useState<Set<string>>(() => new Set());
  // Ler a imagem é a mesma leitura assistida do áudio — só que paga por imagem,
  // então depende do AND do D10: IA ativa na org E leitura de imagens ligada.
  const describeImage = useAction(api.vision.describeImage);
  const [describingIds, setDescribingIds] = useState<Set<string>>(() => new Set());
  const aiStatus = useQuery(api.aiSettings.getAiStatus, { organizationId });
  const visionEnabled = Boolean(aiStatus?.active && aiStatus?.visionEnabled);

  const handleTranscribe = async (message: InboxMessage) => {
    setTranscribingIds((prev) => new Set(prev).add(message._id));
    try {
      const result = await transcribe({
        organizationId,
        messageId: message._id as Id<"messages">,
      });
      if (result.status === "failed") toast.error(t`Não foi possível transcrever o áudio.`);
    } catch {
      toast.error(t`Não foi possível transcrever o áudio.`);
    } finally {
      setTranscribingIds((prev) => {
        const next = new Set(prev);
        next.delete(message._id);
        return next;
      });
    }
  };

  const handleDescribeImage = async (message: InboxMessage) => {
    setDescribingIds((prev) => new Set(prev).add(message._id));
    try {
      const result = await describeImage({
        organizationId,
        messageId: message._id as Id<"messages">,
      });
      if (result.status === "failed") toast.error(t`Não foi possível ler a imagem.`);
    } catch {
      toast.error(t`Não foi possível ler a imagem.`);
    } finally {
      setDescribingIds((prev) => {
        const next = new Set(prev);
        next.delete(message._id);
        return next;
      });
    }
  };

  // A leitura começa pela mensagem mais recente, como no inbox.
  useLayoutEffect(() => {
    const el = threadRef.current;
    if (!el || !messages) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const contactName = `${handoff.contact?.firstName ?? ""} ${handoff.contact?.lastName ?? ""}`.trim();
  const qualification = handoff.lead?.qualification ?? null;
  const temperature = handoff.lead?.temperature;
  const value = handoff.lead?.value ?? 0;
  const suggestedActions = handoff.suggestedActions ?? [];
  const recentMessages = (messages ?? []).slice(-THREAD_LIMIT);

  const requestedAt = new Date(handoff.createdAt).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const rotuloDevolver = VOCAB.attention.giveBack;

  return (
    <>
    <SlideOver
      open
      onClose={onClose}
      title={`${VOCAB.attention.title}: ${handoff.title ?? handoff.lead?.title ?? t`Conversa`}`}
      titleIcon={<ArrowLeftRight size={18} className="text-semantic-warning shrink-0" />}
      className="md:w-[540px]"
      bodyClassName="flex-1 min-h-0 flex flex-col overflow-hidden"
    >
      {/* Contexto estruturado — fixo no topo, o thread rola abaixo dele */}
      <div className="shrink-0 border-b border-border bg-surface-raised px-4 py-3 md:px-5 space-y-3 max-h-[38%] md:max-h-[45%] overflow-y-auto">
        {contactName && (
          <p className="text-sm text-text-secondary truncate">
            {contactName}
            {handoff.contact?.company && ` • ${handoff.contact.company}`}
          </p>
        )}

        <div className="rounded-card border border-semantic-warning/40 bg-semantic-warning/5 px-3 py-2.5">
          <p className="text-xs font-medium text-semantic-warning mb-1"><Trans>Motivo do pedido de ajuda</Trans></p>
          <p className="text-sm text-text-primary">{handoff.reason}</p>
        </div>

        {handoff.summary && (
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-medium text-text-muted mb-1">
              <Sparkles size={12} className="text-ai-400" />
              <Trans>Resumo da IA</Trans>
            </h3>
            <p className="text-sm text-text-secondary whitespace-pre-wrap break-words">
              {handoff.summary}
            </p>
          </div>
        )}

        {suggestedActions.length > 0 && (
          <div>
            <h3 className="text-xs font-medium text-text-muted mb-1"><Trans>Ações sugeridas</Trans></h3>
            <ul className="space-y-1">
              {suggestedActions.map((action, index) => (
                <li key={index} className="flex items-start gap-2 text-sm text-text-secondary">
                  <span className="text-text-muted mt-0.5">•</span>
                  <span className="flex-1">{action}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {BANT_LABELS.map(({ key, label }) => {
            const on = qualification?.[key] === true;
            return (
              <span
                key={key}
                className={cn(
                  "inline-flex items-center rounded-full px-2 py-0.5 text-caption font-medium border",
                  on
                    ? "border-semantic-success/40 bg-semantic-success/10 text-semantic-success"
                    : "border-border text-text-muted"
                )}
              >
                {label}
              </span>
            );
          })}
          {typeof qualification?.score === "number" && (
            <span className="inline-flex items-center rounded-full bg-surface-overlay px-2 py-0.5 text-caption font-medium text-text-secondary tabular-nums">
              {qualification.score}/4
            </span>
          )}
          {temperature && (
            <Badge variant={temperatureVariant(temperature)}>
              {TEMPERATURE_LABELS[temperature] ?? temperature}
            </Badge>
          )}
          {value > 0 && (
            <span className="inline-flex items-center rounded-full bg-surface-overlay px-2 py-0.5 text-caption font-medium text-text-primary tabular-nums">
              {currencyFormatter.format(value)}
            </span>
          )}
        </div>

        <p className="text-xs text-text-muted tabular-nums"><Trans>Solicitado em {requestedAt}</Trans></p>
      </div>

      {/* Thread em modo leitura — sem responder, reagir ou encaminhar daqui */}
      <div ref={threadRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4 md:px-5">
        {!conversationId ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <MessageSquareOff size={22} className="text-text-muted" />
            <p className="text-sm text-text-secondary"><Trans>Sem conversa vinculada</Trans></p>
            <p className="text-xs text-text-muted">
              <Trans>Este pedido de ajuda não tem histórico de mensagens para exibir.</Trans>
            </p>
          </div>
        ) : messages === undefined ? (
          <div className="flex justify-center py-10">
            <Spinner size="md" />
          </div>
        ) : recentMessages.length === 0 ? (
          <p className="text-center text-sm text-text-muted py-10"><Trans>Nenhuma mensagem nesta conversa</Trans></p>
        ) : (
          <div className="flex flex-col gap-4">
            {messages.length > THREAD_LIMIT && (
              <p className="text-center text-xs text-text-muted">
                <Trans>Exibindo as últimas {THREAD_LIMIT} mensagens</Trans>
              </p>
            )}
            {recentMessages.map((message) => {
              const draft = getAiDraft(message);
              if (draft) {
                // Peek é só leitura: o rascunho aparece como aviso, a revisão
                // acontece no inbox. Rascunho já resolvido (enviado, descartado
                // ou substituído por uma nova versão) fica em tom neutro.
                const pendingDraft = draft.status === "pending";
                const draftLabel = pendingDraft
                  ? t`Resposta sugerida aguardando revisão`
                  : draft.status === "revised"
                    ? t`Resposta sugerida substituída por nova versão`
                    : draft.status === "discarded"
                      ? t`Resposta sugerida descartada`
                      : t`Resposta sugerida enviada`;
                return (
                  <div
                    key={message._id}
                    className={cn(
                      "self-end w-full max-w-md rounded-xl border px-3 py-2",
                      pendingDraft
                        ? "border-ai-500/40 bg-ai-500/5"
                        : "border-border bg-surface-raised"
                    )}
                  >
                    <p
                      className={cn(
                        "flex items-center gap-1.5 text-xs font-medium mb-1",
                        pendingDraft ? "text-ai-300" : "text-text-muted"
                      )}
                    >
                      <Sparkles size={12} />
                      {draftLabel}
                    </p>
                    <p className="text-xs text-text-secondary line-clamp-3 break-words">
                      {message.content}
                    </p>
                  </div>
                );
              }
              return (
                <MessageBubble
                  key={message._id}
                  message={message}
                  channel={conversation?.channel}
                  transport={(conversation as { channelProvider?: string } | null | undefined)?.channelProvider}
                  canInteract={false}
                  currentMemberId={null}
                  contactName={contactName}
                  transcribing={transcribingIds.has(message._id)}
                  describing={describingIds.has(message._id)}
                  visionEnabled={visionEnabled}
                  highlighted={false}
                  onReply={() => {}}
                  onReact={() => {}}
                  onForward={() => {}}
                  onTranscribe={(m) => void handleTranscribe(m)}
                  onDescribeImage={(m) => void handleDescribeImage(m)}
                  onJumpToMessage={() => {}}
                  onRetryDelivery={canRetryDelivery ? (m) => void retryDelivery(m) : undefined}
                  retryingDelivery={retryingIds.has(message._id)}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Rodapé de decisão: fora da área que rola, sempre visível; pb-safe livra a barra do iPhone. */}
      <div className="shrink-0 border-t border-border bg-surface-raised pb-safe">
      <div className="p-3 space-y-2">
        {conversationId && (
          <div>
            {instructOpen ? (
              <div className="space-y-2">
                <textarea
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  autoFocus
                  placeholder={
                    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                    'Instrua a IA: "explique o prazo de implantação e ofereça uma call amanhã"'
                  }
                  aria-label={t`Instrução para a IA`}
                  className="w-full resize-y px-3 py-2 rounded-lg bg-surface-sunken border border-border-strong text-text-primary placeholder:text-text-muted text-base md:text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                />
                <div className="flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={instructing}
                    onClick={() => {
                      setInstructOpen(false);
                      setInstruction("");
                    }}
                  >
                    <Trans>Cancelar</Trans>
                  </Button>
                  <Button
                    size="sm"
                    disabled={instructing || !instruction.trim()}
                    onClick={() => void handleInstruct()}
                  >
                    <Trans>Enviar instrução</Trans>
                  </Button>
                </div>
                <p className="text-xs text-text-muted">
                  <Trans>O pedido de ajuda continua pendente. Revise a resposta sugerida na conversa.</Trans>
                </p>
              </div>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setInstructOpen(true)}>
                <Sparkles size={14} className="mr-1.5" />
                <Trans>Instruir a IA em vez de assumir</Trans>
              </Button>
            )}
          </div>
        )}

        {/* Celular: os dois lado a lado (uma linha só, sobra mais espaço para a conversa). */}
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-row">
          <div className="min-w-0">
            <Button
              ref={returnRef}
              variant="secondary"
              disabled={busy}
              aria-haspopup="dialog"
              aria-expanded={returnOpen}
              onClick={() => setReturnOpen((v) => !v)}
              className={cn(
                "w-full text-semantic-error border-semantic-error/30 hover:bg-semantic-error/10",
                FOOTER_BUTTON_FIT
              )}
            >
              {VOCAB.attention.giveBack}
            </Button>
            <AiInstructionPopover
              open={returnOpen}
              anchor={returnRef}
              title={
                handoff.isGroup
                  ? t`${rotuloDevolver}: o que ela precisa saber (opcional)`
                  : t`${rotuloDevolver}: responda o que ela precisa (opcional)`
              }
              placeholder={
                handoff.isGroup
                  ? // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                    'Ex.: "o preço do plano é R$ 150" — vale a partir da próxima menção na sala. Vazio = só devolver.'
                  : // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                    'Ex.: "o Pix é financeiro@empresa.com e o valor é R$ 150 — pode passar ao cliente". Vazio = só devolver.'
              }
              submitLabel={t`Devolver`}
              onSubmit={(instruction) => {
                setReturnOpen(false);
                void onReject(handoff._id, instruction);
              }}
              onClose={() => setReturnOpen(false)}
            />
          </div>
          <Button
            disabled={busy}
            onClick={() => void onAccept(handoff._id)}
            className={cn("w-full min-w-0 sm:w-auto sm:flex-1", FOOTER_BUTTON_FIT)}
          >
            <span className="sm:hidden">{VOCAB.attention.accept}</span>
            <span className="hidden sm:inline"><Trans>Assumir conversa e abrir</Trans></span>
          </Button>
        </div>
      </div>
      </div>
    </SlideOver>
    <ConfirmDialog {...retryAckDialogProps} />
    {relationGuard.dialog}
    </>
  );
}
