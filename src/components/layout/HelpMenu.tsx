import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Id } from "../../../convex/_generated/dataModel";
import { NewTicketModal } from "@/components/support/NewTicketModal";
import { useSupportUnread } from "@/hooks/useSupportUnread";
import { SUPPORT_ROUTE } from "@/lib/supportUi";
import { HelpModal } from "./HelpModal";

interface HelpMenuProps {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
}

/**
 * "Ajuda" ligada ao suporte: o formulário de chamado nasce daqui com a tela de onde a pessoa veio
 * (`area`, só o caminho) e "Meus chamados" leva a `/app/suporte`.
 */
export function HelpMenu({ open, onClose, organizationId }: HelpMenuProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const unread = useSupportUnread(organizationId);
  const [formOpen, setFormOpen] = useState(false);
  const [area, setArea] = useState(location.pathname);
  return (
    <>
      <HelpModal
        open={open}
        onClose={onClose}
        unreadTickets={unread}
        onNewTicket={() => {
          setArea(location.pathname);
          setFormOpen(true);
        }}
        onMyTickets={() => navigate(SUPPORT_ROUTE)}
      />
      <NewTicketModal open={formOpen} onClose={() => setFormOpen(false)} organizationId={organizationId} area={area} />
    </>
  );
}
