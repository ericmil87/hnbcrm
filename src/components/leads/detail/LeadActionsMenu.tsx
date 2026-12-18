import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { toast } from "sonner";
import { MoreVertical, Archive, ArchiveRestore, CalendarPlus, Home, Trash2 } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { usePermissions } from "@/hooks/usePermissions";
import { Menu } from "@/components/ui/Menu";
import { DeleteLeadDialog } from "@/components/leads/DeleteLeadDialog";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { ContactRelationSheet } from "@/components/contacts/ContactRelationSheet";
import { useContactRelationChange } from "@/components/contacts/useContactRelationChange";
import { LazyBookingSheet } from "@/components/agenda/booking/LazyBookingSheet";
import { useSchedulingGate } from "@/components/agenda/booking/useSchedulingGate";
import { VOCAB } from "@/lib/vocab";
import { asContactRelation, type ContactRelation } from "@/lib/contactRelationUi";
import { t } from "@lingui/core/macro";

/* ------------------------------------------------------------------ */
/*  Header actions ("⋮")                                               */
/* ------------------------------------------------------------------ */

export function LeadActionsMenu({
  leadId,
  organizationId,
  onDeleted,
}: {
  leadId: Id<"leads">;
  organizationId: Id<"organizations">;
  onDeleted: () => void;
}) {
  const { can } = usePermissions(organizationId);
  const lead = useQuery(api.leads.getLead, { leadId });
  const archiveLeads = useMutation(api.leads.bulkArchiveLeads);

  const [archiving, setArchiving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [relationSheetOpen, setRelationSheetOpen] = useState(false);
  const relationChange = useContactRelationChange();
  const scheduling = useSchedulingGate(organizationId);
  const [bookOpen, setBookOpen] = useState(false);

  const canArchive = can("leads", "edit_own");
  const canDelete = can("leads", "full");
  const contactId = lead?.contactId as Id<"contacts"> | undefined;
  // "Não é cliente…": muda o tipo do contato do lead (exige `contacts:edit`).
  const canMarkContact = !!contactId && can("contacts", "edit");
  if (!canArchive && !canDelete && !canMarkContact && !scheduling.canBook) return null;

  const contact = lead?.contact as { firstName?: string; lastName?: string; relation?: unknown } | null | undefined;
  const contactPhone = (lead?.contact as { phone?: string } | null | undefined)?.phone;
  const contactName = [contact?.firstName, contact?.lastName].filter(Boolean).join(" ");
  const relation = asContactRelation(contact?.relation);
  const selectRelation = (next: ContactRelation) => {
    if (!contactId) return;
    void relationChange.apply({ contactId }, next, contactName, relation);
  };

  const archived = lead?.archivedAt != null;

  const handleArchive = async () => {
    if (!lead || archiving) return;
    setArchiving(true);
    try {
      await archiveLeads({ organizationId, leadIds: [leadId], archived: !archived });
      toast.success(archived ? t`Lead restaurado` : t`Lead arquivado`);
    } catch (error) {
      toast.error(
        mutationErrorMessage(error, archived ? t`Não foi possível restaurar o lead.` : t`Não foi possível arquivar o lead.`)
      );
    } finally {
      setArchiving(false);
    }
  };

  return (
    <div className="shrink-0">
      <Menu
        ariaLabel={t`Ações do lead`}
        trigger={(triggerProps, { open }) => (
          <button
            type="button"
            {...triggerProps}
            className={cn(
              "flex items-center justify-center min-h-[44px] min-w-[44px] -my-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
              open && "text-text-primary bg-surface-overlay"
            )}
            aria-label={t`Ações do lead`}
          >
            <MoreVertical size={18} aria-hidden="true" />
          </button>
        )}
        items={[
          ...(scheduling.canBook
            ? [
                {
                  label: VOCAB.scheduling.book,
                  icon: <CalendarPlus size={15} aria-hidden="true" />,
                  onSelect: () => setBookOpen(true),
                  disabled: !lead,
                },
              ]
            : []),
          ...(canMarkContact
            ? [
                {
                  label: t`Não é cliente…`,
                  icon: <Home size={15} aria-hidden="true" />,
                  onSelect: () => setRelationSheetOpen(true),
                },
              ]
            : []),
          ...(canArchive
            ? [
                {
                  label: archived ? t`Restaurar lead` : t`Arquivar lead`,
                  separatorBefore: canMarkContact || scheduling.canBook,
                  icon: archived ? <ArchiveRestore size={15} aria-hidden="true" /> : <Archive size={15} aria-hidden="true" />,
                  onSelect: handleArchive,
                  disabled: !lead || archiving,
                },
              ]
            : []),
          ...(canDelete
            ? [
                {
                  label: t`Excluir permanentemente`,
                  icon: <Trash2 size={15} aria-hidden="true" />,
                  onSelect: () => setConfirmDelete(true),
                  danger: true,
                  separatorBefore: canArchive || canMarkContact || scheduling.canBook,
                },
              ]
            : []),
        ]}
      />

      <LazyBookingSheet
        organizationId={organizationId}
        open={bookOpen}
        onClose={() => setBookOpen(false)}
        who={{ leadId, contactId, name: contactName || undefined, phone: contactPhone }}
      />

      {canMarkContact && (
        <ContactRelationSheet
          open={relationSheetOpen}
          onClose={() => setRelationSheetOpen(false)}
          name={contactName}
          current={relation}
          mode="notCustomer"
          onSelect={selectRelation}
        />
      )}

      {confirmDelete && (
        <DeleteLeadDialog
          leadId={leadId}
          onClose={() => setConfirmDelete(false)}
          onDeleted={onDeleted}
        />
      )}
    </div>
  );
}
