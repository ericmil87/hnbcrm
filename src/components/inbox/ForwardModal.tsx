import { Tooltip } from "@/components/ui/Tooltip";
import { convexErrorOr } from "@/lib/errors";
import { useMemo, useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Search, Forward, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useNotOnWhatsappAck } from "./useNotOnWhatsappAck";
import { ChannelOriginBadge } from "./ChannelOriginBadge";
import { Avatar } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import type { InboxMessage } from "./types";
import { useInboxChannelAccounts } from "@/hooks/useInboxChannelAccounts";
import { shouldShowAccount } from "@/lib/channelAccounts";
import { isComposerBlockedByWindow } from "@/lib/serviceWindow";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface ForwardModalProps {
  open: boolean;
  organizationId: Id<"organizations">;
  message: InboxMessage | null;
  /** Exclude the source conversation from the target list. */
  currentConversationId?: string | null;
  onClose: () => void;
}

export function ForwardModal({
  open,
  organizationId,
  message,
  currentConversationId,
  onClose,
}: ForwardModalProps) {
  const [search, setSearch] = useState("");
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const { intercept, dialogProps: ackDialogProps } = useNotOnWhatsappAck();
  // Só alimenta um rótulo derivado; o modal re-renderiza ao abrir/buscar.
  const now = Date.now();
  const { accounts, byId } = useInboxChannelAccounts(open ? organizationId : null);

  const forwardMessage = useMutation(api.conversations.forwardMessage);
  const conversations = useQuery(
    api.conversations.getConversations,
    // Destinos = as 50 conversas ativas mais recentes (perf Convex I/O, fase 2).
    open ? { organizationId, limit: 50 } : "skip"
  );

  const valid = useMemo(() => {
    // Sala de GRUPO nunca é destino de encaminhamento (review de correção
    // nº 1). Desde a v0.57 `getConversations` devolve grupos, e eles caíam
    // nesta lista SEM NOME (não têm contato nem lead): um clique errado
    // publicava o comprovante de Pix de um cliente para dezenas de terceiros,
    // sem confirmação. Quem quer mandar algo num grupo abre a sala e escreve
    // lá. `conversations.forwardMessage` recusa no servidor também.
    const list = (conversations ?? []).filter(
      (c: any): c is any =>
        c && c._id !== currentConversationId && (c.kind ?? "direct") !== "group"
    );
    const term = search.trim().toLowerCase();
    if (!term) return list;
    return list.filter((c: any) => {
      const name = `${c.contact?.firstName ?? ""} ${c.contact?.lastName ?? ""}`.toLowerCase();
      const leadTitle = (c.lead?.title ?? "").toLowerCase();
      return name.includes(term) || leadTitle.includes(term);
    });
  }, [conversations, currentConversationId, search]);

  const handleForward = async (targetConversationId: string, notOnWhatsappAck = false) => {
    if (!message || sendingTo) return;
    setSendingTo(targetConversationId);
    try {
      await forwardMessage({
        messageId: message._id as Id<"messages">,
        targetConversationId: targetConversationId as Id<"conversations">,
        ...(notOnWhatsappAck ? { notOnWhatsappAck: true } : {}),
      });
      toast.success(t`Mensagem encaminhada`);
      onClose();
    } catch (error) {
      // Destino sem WhatsApp: pede o aceite (a lista de destinos continua aberta).
      if (!intercept(error, () => void handleForward(targetConversationId, true))) {
        toast.error(convexErrorOr(error, t`Não foi possível encaminhar a mensagem.`));
      }
    } finally {
      setSendingTo(null);
    }
  };

  return (
    <>
    <Modal open={open} onClose={onClose} title={t`Encaminhar mensagem`}>
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t`Buscar conversa…`}
            className="w-full h-11 pl-9 pr-3 text-base md:text-sm bg-surface-sunken border border-border-strong text-text-primary rounded-lg focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
            aria-label={t`Buscar conversa`}
          />
        </div>

        <div className="max-h-[50vh] overflow-y-auto -mx-1 px-1">
          {conversations === undefined ? (
            <div className="flex justify-center py-8">
              <Spinner size="md" />
            </div>
          ) : valid.length === 0 ? (
            <p className="text-center text-sm text-text-muted py-8"><Trans>Nenhuma conversa encontrada</Trans></p>
          ) : (
            <ul className="flex flex-col gap-1">
              {valid.map((c: any) => {
                const sending = sendingTo === c._id;
                // Instagram/Messenger: destino com a janela fechada não recebe (só o cliente reabre).
                const windowClosed =
                  c.serviceWindowApplies !== false &&
                  isComposerBlockedByWindow(c.serviceWindowKind, c.serviceWindowExpiresAt, now);
                return (
                  <li key={c._id}>
                    <Tooltip content={windowClosed ? t`Janela fechada — aguarde o cliente escrever de novo` : undefined} asInfo>
                      <button
                        type="button"
                        onClick={() => handleForward(c._id)}
                        disabled={!!sendingTo || windowClosed}
                        className={cn(
                          "w-full flex items-center gap-3 p-3 rounded-lg text-left transition-colors",
                          "hover:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-500",
                          "disabled:opacity-60 disabled:cursor-not-allowed"
                        )}
                      >
                        <Avatar
                          name={`${c.contact?.firstName ?? "?"} ${c.contact?.lastName ?? ""}`.trim() || "?"}
                          size="sm"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-text-primary truncate">
                            {c.contact?.firstName} {c.contact?.lastName}
                          </p>
                          {c.lead?.title && (
                            <p className="text-xs text-text-muted truncate">{c.lead.title}</p>
                          )}
                          {windowClosed && (
                            <p className="text-xs text-semantic-warning truncate"><Trans>Janela fechada</Trans></p>
                          )}
                        </div>
                        <ChannelOriginBadge
                          channel={c.channel}
                          transport={c.channelProvider}
                          account={c.channelConfigId ? byId.get(c.channelConfigId as string) : null}
                          showAccount={shouldShowAccount(accounts, c.channel)}
                        />
                        {sending ? (
                          <Loader2 size={16} className="animate-spin text-brand-500 shrink-0" />
                        ) : (
                          <Forward size={16} className="text-text-muted shrink-0" />
                        )}
                      </button>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Modal>
    <ConfirmDialog {...ackDialogProps} />
    </>
  );
}
