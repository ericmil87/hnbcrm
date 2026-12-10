import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, LifeBuoy, Lock } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { SUPPORT_CATEGORY_LABELS } from "../../../convex/lib/supportTickets";
import { SupportStatusBadge } from "./SupportStatusBadge";
import { SupportThread } from "./SupportThread";
import { SupportComposer } from "./SupportComposer";
import type { SupportMessageView, SupportTicketView } from "./types";
import type { AttachmentDraft } from "@/hooks/useSupportUploads";

interface SupportTicketDetailProps {
  ticket: SupportTicketView;
  messages: readonly SupportMessageView[];
  truncated: boolean;
  canReply: boolean;
  canClose: boolean;
  /** Voltar à lista (tela cheia no celular); ausente no painel duplo do desktop. */
  onBack?: () => void;
  onNew: () => void;
  onMarkResolved: () => void;
  closing?: boolean;
  reply: string;
  onReplyChange: (value: string) => void;
  onSend: () => void;
  sending?: boolean;
  attachments: readonly AttachmentDraft[];
  onPickFiles: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  uploading?: boolean;
}

/** Conversa de um chamado (apresentacional): cabeçalho, mensagens, resposta ou aviso de somente leitura. */
export function SupportTicketDetail({
  ticket,
  messages,
  truncated,
  canReply,
  canClose,
  onBack,
  onNew,
  onMarkResolved,
  closing,
  reply,
  onReplyChange,
  onSend,
  sending,
  attachments,
  onPickFiles,
  onRemoveFile,
  uploading,
}: SupportTicketDetailProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const lastId = messages.length > 0 ? messages[messages.length - 1]._id : null;
  // Abre (e recebe resposta nova) no fim da conversa.
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [ticket._id, lastId]);

  return (
    <section aria-label={`Chamado ${ticket.number}`} className="space-y-4">
      <header className="space-y-2">
        <div className="flex items-start gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Voltar para os chamados"
              className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-overlay hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold text-text-muted tabular-nums">Chamado #{ticket.number}</p>
            <h2 className="break-words text-lg font-bold text-text-primary">{ticket.subject}</h2>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SupportStatusBadge status={ticket.status} />
          <span className="text-caption text-text-secondary">{SUPPORT_CATEGORY_LABELS[ticket.category]}</span>
          {!ticket.isMine && <span className="text-caption text-text-muted">Aberto por {ticket.createdByName}</span>}
          {canClose && (
            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setConfirmOpen(true)} loading={closing}>
              <CheckCircle2 size={14} aria-hidden="true" />
              Marcar como resolvido
            </Button>
          )}
        </div>
      </header>

      <SupportThread messages={messages} truncated={truncated} />
      <div ref={endRef} />

      {canReply ? (
        <SupportComposer
          value={reply}
          onChange={onReplyChange}
          onSend={onSend}
          sending={sending}
          attachments={attachments}
          onPickFiles={onPickFiles}
          onRemoveFile={onRemoveFile}
          uploading={uploading}
          inputId="support-reply-attach"
        />
      ) : (
        <div role="note" className="flex flex-col items-start gap-3 rounded-card border border-border bg-surface-sunken p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm text-text-secondary">
            <Lock size={16} className="shrink-0" aria-hidden="true" />
            Este chamado foi encerrado e não recebe mais mensagens.
          </p>
          <Button variant="primary" size="md" onClick={onNew}>
            Abrir novo chamado
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          onMarkResolved();
        }}
        title="Marcar como resolvido?"
        description="O chamado será encerrado e não receberá novas mensagens. Se precisar de ajuda depois, abra um novo chamado."
        confirmLabel="Marcar como resolvido"
        cancelLabel="Voltar"
      />
    </section>
  );
}

interface SupportTicketNotFoundProps {
  onBack: () => void;
}

/** `getTicket` devolveu `null` (id errado, sem acesso ou removido). */
export function SupportTicketNotFound({ onBack }: SupportTicketNotFoundProps) {
  return (
    <EmptyState
      icon={LifeBuoy}
      title="Chamado não encontrado"
      description="Ele pode ter sido removido ou ser de outra pessoa da equipe."
      action={{ label: "Ver meus chamados", onClick: onBack }}
    />
  );
}
