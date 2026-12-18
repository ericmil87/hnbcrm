import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { t } from "@lingui/core/macro";

interface AssumeFromPushDialogProps {
  /** `?handoff=` da URL. */
  handoffId: string | null;
  /** Fila pendente (`undefined` enquanto carrega). */
  handoffs: readonly { _id: string }[] | undefined;
  onAccept: (handoffId: string) => Promise<void> | void;
}

/**
 * Botão "Assumir" da notificação (`/app/abrir?…&acao=assumir` → `?handoff=…&acao=assumir`).
 * Pedido ausente da fila: quem trata (aviso + limpeza de `acao=`) é o efeito do HandoffQueue.
 * O service worker não leva token: quem assume é o toque de confirmação desta tela,
 * pela mesma ação da fila.
 */
export function AssumeFromPushDialog({ handoffId, handoffs, onAccept }: AssumeFromPushDialogProps) {
  const [params, setParams] = useSearchParams();
  const requested = params.get("acao") === "assumir" && !!handoffId;
  const inQueue = !!handoffId && !!handoffs?.some((h) => h._id === handoffId);
  const clear = useCallback(() => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("acao");
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  }, [setParams]);

  if (!requested || !inQueue || !handoffId) return null;
  return (
    <ConfirmDialog
      open
      onClose={clear}
      onConfirm={() => {
        clear();
        void onAccept(handoffId);
      }}
      title={t`Assumir este pedido de ajuda?`}
      description={t`A conversa passa a ser sua e a IA deixa de responder nela.`}
      confirmLabel={t`Assumir`}
    />
  );
}
