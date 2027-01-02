import { t } from "@lingui/core/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { toast } from "sonner";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import {
  copilotThreadKey,
  readCopilotThread,
  shouldRetryWithoutThread,
  removeCopilotThread,
  removeLegacyCopilotThreads,
  writeCopilotThread,
} from "@/lib/copilotThreadStorage";
import { applyStreamEvent, EMPTY_STREAM, type LiveTurn } from "@/lib/copilotTurns";
import { isAttachmentErrorCode } from "@/lib/copilotAttachments";
import { tServer } from "@/i18n/serverText";
import { CONVEX_SITE_URL } from "@/lib/convexSiteUrl";

type CopilotSSEEvent =
  | { type: "thread"; threadId: string }
  | { type: "delta"; text: string }
  | { type: "tool"; name: string }
  | { type: "tool_done"; name: string; ok: boolean }
  | { type: "attachment"; stage: "reading_image" }
  | { type: "done" }
  | { type: "error"; message: string; code?: string };

export interface CopilotStreamAttachment {
  storageId: Id<"_storage">;
  kind: "image";
}

/**
 * `ok: false` only when a message with an attachment was not taken: the caller gives it back to the
 * person. `silent` = the reason was already shown.
 */
export type CopilotSendResult =
  | { ok: true }
  | { ok: false; silent?: boolean; code?: string; message?: string };

interface UseCopilotStreamResult {
  /** Last message sent from here and its streamed answer; stays after the stream ends. */
  live: LiveTurn | null;
  isStreaming: boolean;
  error: string | null;
  threadId: Id<"copilotThreads"> | null;
  /** With an attachment, `text` may be empty. */
  sendMessage: (text: string, attachment?: CopilotStreamAttachment) => Promise<CopilotSendResult>;
  /** Limpa a thread atual (guardada em localStorage por usuário e organização). */
  startNewThread: () => void;
  /** Descarta a thread atual em silêncio (ex.: o servidor disse que não é desta conta). */
  discardThread: () => void;
}

export interface UseCopilotStreamOptions {
  purpose?: "setup";
  /** Thread guardada no servidor (usada se o navegador não tiver uma). */
  initialThreadId?: string | null;
  /** A thread da conversa mudou (criada ou descartada). */
  onThreadChange?: (threadId: string | null) => void;
}

export function useCopilotStream(
  organizationId: Id<"organizations">,
  options?: UseCopilotStreamOptions
): UseCopilotStreamResult {
  const purpose = options?.purpose;
  const token = useAuthToken();
  // Thread guardada fora do navegador (ex.: wizard de configuração): vale quando o
  // localStorage não tem nenhuma.
  const initialThreadRef = useRef(options?.initialThreadId ?? null);
  const onThreadChangeRef = useRef(options?.onThreadChange);
  onThreadChangeRef.current = options?.onThreadChange;

  // A chave da thread inclui o usuário; sem ele (carregando) não há o que ler.
  const loggedInUser = useQuery(api.auth.loggedInUser);
  const userId: string | undefined = loggedInUser?._id;
  const storageKey = userId ? copilotThreadKey(userId, organizationId, purpose) : null;
  const storageKeyRef = useRef(storageKey);
  storageKeyRef.current = storageKey;

  const [threadId, setThreadId] = useState<Id<"copilotThreads"> | null>(
    (initialThreadRef.current as Id<"copilotThreads"> | null) ?? null
  );
  const [live, setLive] = useState<(LiveTurn & { organizationId: Id<"organizations"> }) | null>(null);
  const seqRef = useRef(0);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  // Cada usuário/organização tem sua própria thread persistida — recarrega ao trocar.
  useEffect(() => {
    removeLegacyCopilotThreads(organizationId);
    if (!storageKey) return;
    const stored = readCopilotThread(storageKey);
    const fallback = initialThreadRef.current as Id<"copilotThreads"> | null;
    // Só sobrescreve se ainda não há thread ou ela é a inicial (não pisa numa thread criada nesse meio-tempo).
    setThreadId((current) =>
      current === null || current === fallback ? ((stored as Id<"copilotThreads"> | null) ?? fallback) : current
    );
  }, [organizationId, storageKey]);

  // Avisa quem guarda a thread fora do navegador, só quando ela muda de fato.
  const reportedThreadRef = useRef<string | null>(initialThreadRef.current);
  useEffect(() => {
    if (reportedThreadRef.current === threadId) return;
    reportedThreadRef.current = threadId;
    onThreadChangeRef.current?.(threadId);
  }, [threadId]);

  const discardThread = useCallback(() => {
    if (storageKeyRef.current) removeCopilotThread(storageKeyRef.current);
    initialThreadRef.current = null;
    threadIdRef.current = null;
    setThreadId(null);
  }, []);

  const startNewThread = useCallback(() => {
    discardThread();
    setLive(null);
    setError(null);
  }, [discardThread]);

  const sendMessage = useCallback(
    async (text: string, attachment?: CopilotStreamAttachment): Promise<CopilotSendResult> => {
      const trimmed = text.trim();
      const notTaken: CopilotSendResult = { ok: false, silent: true };
      if ((!trimmed && !attachment) || isStreaming) return notTaken;
      if (!token) {
        toast.error(t`Sessão expirada — faça login novamente`);
        return notTaken;
      }
      // Sem o usuário carregado não dá para guardar nem ler a thread: não envia ainda.
      if (!storageKeyRef.current) {
        toast.error(t`Aguarde um instante e tente de novo.`);
        return notTaken;
      }

      setLive({ ...EMPTY_STREAM, seq: ++seqRef.current, userText: trimmed, image: attachment !== undefined, organizationId });
      setError(null);
      setIsStreaming(true);

      // A message with an attachment that the server refused leaves no trace in the conversation:
      // it goes back to the composer, with the reason there.
      let accepted = false;
      let failureCode: string | undefined;
      let refused: CopilotSendResult | null = null;
      const refuse = (code: string | undefined, message: string | undefined) => {
        refused = { ok: false, code, message: message && tServer(message) };
        setLive(null);
      };

      try {
        let res: Response | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          res = await fetch(`${CONVEX_SITE_URL}/api/copilot/stream`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
            body: JSON.stringify({
              organizationId,
              threadId: threadIdRef.current ?? undefined,
              message: trimmed,
              ...(attachment ? { attachment } : {}),
              ...(purpose ? { purpose } : {}),
            }),
          });

          if (res.ok && res.body) break;
          let message = t`Não foi possível conectar com o copiloto.`;
          let code: string | undefined;
          try {
            const data = await res.json();
            if (typeof data?.error === "string") message = data.error;
            if (typeof data?.code === "string") code = data.code;
          } catch {
            // resposta não era JSON — mantém a mensagem genérica
          }
          // Thread de outra conta (guardada neste navegador): descarta e reenvia UMA vez sem thread.
          if (shouldRetryWithoutThread(res.status, code, attempt)) {
            discardThread();
            continue;
          }
          failureCode = code;
          throw new Error(message);
        }
        if (!res || !res.ok || !res.body) throw new Error(t`Não foi possível conectar com o copiloto.`);

        accepted = true;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          // Mantém a última linha (possivelmente parcial) no buffer entre chunks.
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const raw = line.slice("data: ".length).trim();
            if (!raw) continue;

            let event: CopilotSSEEvent;
            try {
              event = JSON.parse(raw);
            } catch {
              continue;
            }

            if (event.type === "thread") {
              setThreadId(event.threadId as Id<"copilotThreads">);
              if (storageKeyRef.current) writeCopilotThread(storageKeyRef.current, event.threadId);
              // No `continue`: the live turn also hears it (the image reading is over).
            }
            if (event.type === "error") {
              if (attachment && isAttachmentErrorCode(event.code)) {
                refuse(event.code, event.message);
                continue;
              }
              setError(event.message);
              toast.error(event.message);
            }
            const streamed = event;
            setLive((current) => (current ? { ...current, ...applyStreamEvent(current, streamed) } : current));
          }
        }
      } catch (e) {
        const message =
          e instanceof Error ? e.message : t`Erro inesperado ao falar com o copiloto`;
        if (attachment && !accepted) {
          // A network failure carries the browser's English text: only the server's own is shown.
          refuse(failureCode, e instanceof TypeError ? undefined : message);
        } else {
          setError(message);
          toast.error(message);
        }
      } finally {
        setIsStreaming(false);
      }
      return refused ?? { ok: true };
    },
    [isStreaming, organizationId, token, purpose, discardThread]
  );

  return {
    live: live?.organizationId === organizationId ? live : null,
    isStreaming,
    error,
    threadId,
    sendMessage,
    startNewThread,
    discardThread,
  };
}
