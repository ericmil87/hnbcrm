import { useEffect, useRef } from "react";
import { shouldMarkRead } from "@/lib/supportUi";

/**
 * Chama `markTicketRead` quando um chamado com resposta não lida do próprio autor está na tela.
 * Uma vez por chamado e contagem: chega resposta nova com a tela aberta, marca de novo.
 */
export function useMarkTicketRead(
  ticket: { _id: string; unreadByCustomer: number; isMine: boolean } | null | undefined,
  markRead: (ticketId: string) => Promise<unknown>,
): void {
  const done = useRef<string | null>(null);
  const markRef = useRef(markRead);
  markRef.current = markRead;
  const id = ticket?._id;
  const unread = ticket?.unreadByCustomer ?? 0;
  const mine = ticket?.isMine ?? false;
  useEffect(() => {
    if (!id || !shouldMarkRead({ unreadByCustomer: unread, isMine: mine })) return;
    const signature = `${id}:${unread}`;
    if (done.current === signature) return;
    done.current = signature;
    void markRef.current(id).catch(() => {
      // Falhou: tenta de novo na próxima atualização do chamado.
      if (done.current === signature) done.current = null;
    });
  }, [id, unread, mine]);
}
