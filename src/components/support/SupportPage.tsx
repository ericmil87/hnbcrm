import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useCallback, useState } from "react";
import { usePaginatedQuery, useMutation, useQuery } from "convex/react";
import { useLocation, useOutletContext } from "react-router";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { useCustomerSupportUploads } from "@/hooks/useCustomerSupportUploads";
import { useMarkTicketRead } from "@/hooks/useMarkTicketRead";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNow } from "@/hooks/useNow";
import { useOpenEntityParam } from "@/hooks/useOpenEntityParam";
import { usePageTitle } from "@/hooks/usePageTitle";
import { mutationErrorMessage } from "@/lib/errors";
import { SUPPORT_TICKET_PARAM, plausibleTicketId } from "@/lib/supportUi";
import { SupportTicketList, type SupportScope } from "./SupportTicketList";
import { SupportTicketDetail, SupportTicketNotFound } from "./SupportTicketDetail";
import { NewTicketModal } from "./NewTicketModal";

const PAGE_SIZE = 20;

interface TicketDetailProps {
  organizationId: Id<"organizations">;
  ticketId: Id<"supportTickets">;
  onBack?: () => void;
  onClose: () => void;
  onNew: () => void;
}

function TicketDetailContainer({ organizationId, ticketId, onBack, onClose, onNew }: TicketDetailProps) {
  const detail = useQuery(api.support.getTicket, { ticketId, organizationId });
  const markRead = useMutation(api.support.markTicketRead);
  const reply = useMutation(api.support.replyToTicket);
  const closeTicket = useMutation(api.support.closeTicket);
  const uploads = useCustomerSupportUploads(organizationId);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);

  useMarkTicketRead(detail?.ticket, (id) => markRead({ ticketId: id as Id<"supportTickets"> }));

  if (detail === undefined) {
    return (
      <div className="flex justify-center py-10">
        <Spinner size="lg" />
      </div>
    );
  }
  if (detail === null) return <SupportTicketNotFound onBack={onClose} />;

  const handleSend = async () => {
    setSending(true);
    try {
      await reply({ ticketId, body: text, ...(uploads.fileIds.length > 0 ? { fileIds: uploads.fileIds as Id<"files">[] } : {}) });
      setText("");
      uploads.clear();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível enviar a mensagem.`));
    } finally {
      setSending(false);
    }
  };

  const handleClose = async () => {
    setClosing(true);
    try {
      await closeTicket({ ticketId });
      toast.success(t`Chamado encerrado`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível encerrar o chamado.`));
    } finally {
      setClosing(false);
    }
  };

  return (
    <SupportTicketDetail
      ticket={detail.ticket}
      messages={detail.messages}
      truncated={detail.truncated}
      canReply={detail.canReply}
      canClose={detail.canClose}
      onBack={onBack}
      onNew={onNew}
      onMarkResolved={() => void handleClose()}
      closing={closing}
      reply={text}
      onReplyChange={setText}
      onSend={() => void handleSend()}
      sending={sending}
      attachments={uploads.items}
      onPickFiles={uploads.add}
      onRemoveFile={uploads.remove}
      uploading={uploads.busy}
    />
  );
}

/** `/app/suporte`: lista de chamados + conversa (`?ticket=<id>`). Celular: lista → conversa em tela cheia; md+: dois painéis. */
export function SupportPage() {
  usePageTitle(t`Meus chamados`);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const location = useLocation();
  const wide = useMediaQuery("(min-width: 768px)");
  const now = useNow();
  const access = useQuery(api.support.myAccess, { organizationId });
  const canSeeOrg = access?.canSeeOrgTickets === true;
  const [requestedScope, setScope] = useState<SupportScope>("mine");
  const scope: SupportScope = canSeeOrg ? requestedScope : "mine";
  const { results, status, loadMore } = usePaginatedQuery(
    api.support.listMyTickets,
    { organizationId, scope },
    { initialNumItems: PAGE_SIZE },
  );
  const ticket = useOpenEntityParam(SUPPORT_TICKET_PARAM);
  const [newOpen, setNewOpen] = useState(false);
  const rawId = ticket.id;
  const selectedId = plausibleTicketId(rawId) ? (rawId as Id<"supportTickets">) : null;
  const openNew = useCallback(() => setNewOpen(true), []);

  const list = (
    <SupportTicketList
      tickets={results}
      loading={status === "LoadingFirstPage"}
      now={now}
      selectedId={selectedId}
      onSelect={ticket.open}
      onNew={openNew}
      canSeeOrg={canSeeOrg}
      scope={scope}
      onScopeChange={setScope}
      canLoadMore={status === "CanLoadMore" || status === "LoadingMore"}
      loadingMore={status === "LoadingMore"}
      onLoadMore={() => loadMore(PAGE_SIZE)}
    />
  );
  const detail = rawId ? (
    <ErrorBoundary resetKey={rawId} fallback={<SupportTicketNotFound onBack={ticket.close} />}>
      {selectedId ? (
        <TicketDetailContainer
          key={`detail:${selectedId}`}
          organizationId={organizationId}
          ticketId={selectedId}
          onBack={wide ? undefined : ticket.close}
          onClose={ticket.close}
          onNew={openNew}
        />
      ) : (
        <SupportTicketNotFound onBack={ticket.close} />
      )}
    </ErrorBoundary>
  ) : null;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-6">
      {(wide || !rawId) && <PageHeader title={t`Meus chamados`} subtitle={t`Converse com o suporte do HNBCRM sem sair do app.`} />}
      {wide ? (
        <div className="grid grid-cols-[minmax(280px,360px)_1fr] items-start gap-6">
          {list}
          {detail ?? <p className="rounded-card border border-dashed border-border p-6 text-center text-sm text-text-muted"><Trans>Escolha um chamado para ver a conversa.</Trans></p>}
        </div>
      ) : (
        (detail ?? list)
      )}
      <NewTicketModal open={newOpen} onClose={() => setNewOpen(false)} organizationId={organizationId} area={location.pathname} />
    </div>
  );
}
