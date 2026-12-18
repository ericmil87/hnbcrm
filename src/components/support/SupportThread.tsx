import { t } from "@lingui/core/macro";
import { StickyNote } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format";
import { SupportAttachmentList } from "./SupportAttachments";
import type { SupportMessageView } from "./types";

interface SupportThreadProps {
  messages: readonly SupportMessageView[];
  /** Há mensagens mais antigas que não vieram. */
  truncated?: boolean;
  truncatedHint?: string;
}

/** Conversa: quem escreve à direita, o suporte à esquerda (com o nome), linhas de sistema centralizadas. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const INTERNAL_NOTE_LABEL = "Nota interna — o cliente não vê";

export function SupportThread({ messages, truncated = false, truncatedHint = t`Mostrando as últimas mensagens deste chamado.` }: SupportThreadProps) {
  return (
    <ol className="space-y-3" aria-label={t`Mensagens do chamado`}>
      {truncated && (
        <li className="text-center text-caption text-text-muted" role="note">
          {truncatedHint}
        </li>
      )}
      {messages.map((m) =>
        m.authorType === "system" ? (
          <li key={`msg:${m._id}`} className="flex justify-center">
            <p className="max-w-[90%] rounded-full bg-bubble-system px-3 py-1 text-center text-caption text-bubble-system-fg">
              {m.body}
              <span className="ml-2 tabular-nums opacity-80">{formatDateTime(m.createdAt)}</span>
            </p>
          </li>
        ) : m.internal ? (
          <li key={`msg:${m._id}`} className="flex justify-end">
            <div className="max-w-[85%] rounded-card border border-dashed border-semantic-warning/60 bg-semantic-warning/10 px-3 py-2 text-text-primary sm:max-w-[75%]">
              <p className="mb-0.5 flex items-center gap-1.5 text-caption font-semibold text-semantic-warning">
                <StickyNote size={14} aria-hidden="true" />
                {INTERNAL_NOTE_LABEL}
              </p>
              <p className="text-caption text-text-secondary">{m.authorName}</p>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">{m.body}</p>
              <SupportAttachmentList files={m.files} />
              <p className="mt-1 text-right text-micro tabular-nums text-text-muted">{formatDateTime(m.createdAt)}</p>
            </div>
          </li>
        ) : (
          <li key={`msg:${m._id}`} className={cn("flex", m.isMine ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[85%] rounded-card px-3 py-2 shadow-bubble sm:max-w-[75%]",
                m.isMine ? "bg-bubble-out text-bubble-out-fg" : "bg-bubble-in text-text-primary",
              )}
            >
              {!m.isMine && <p className="mb-0.5 text-caption font-semibold text-text-secondary">{m.authorName}</p>}
              <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
              <SupportAttachmentList files={m.files} onOutbound={m.isMine} />
              <p className={cn("mt-1 text-right text-micro tabular-nums", m.isMine ? "text-bubble-out-fg/80" : "text-text-muted")}>
                {formatDateTime(m.createdAt)}
              </p>
            </div>
          </li>
        ),
      )}
    </ol>
  );
}
