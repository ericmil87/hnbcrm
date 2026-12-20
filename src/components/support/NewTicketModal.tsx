import { t } from "@lingui/core/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "@/components/ui/Modal";
import { useCustomerSupportUploads } from "@/hooks/useCustomerSupportUploads";
import { mutationErrorMessage } from "@/lib/errors";
import { APP_BUILD } from "@/lib/pwa/appBuild";
import { getAppliedTheme } from "@/lib/themeDom";
import {
  EMPTY_DRAFT,
  buildCreateTicketArgs,
  buildSupportContext,
  supportTicketPath,
  validateTicketDraft,
  type TicketDraft,
  type TicketDraftErrors,
} from "@/lib/supportUi";
import { NewTicketForm } from "./NewTicketForm";

interface NewTicketModalProps {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
  /** Caminho da tela de onde o chamado foi aberto (só o caminho; query e hash nunca vão). */
  area: string;
}

function Body({ onClose, organizationId, area }: Omit<NewTicketModalProps, "open">) {
  const navigate = useNavigate();
  const createTicket = useMutation(api.support.createTicket);
  const uploads = useCustomerSupportUploads(organizationId);
  const [draft, setDraft] = useState<TicketDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<TicketDraftErrors>({});
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    const found = validateTicketDraft(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSubmitting(true);
    try {
      const context = buildSupportContext({
        pathname: area,
        appVersion: APP_BUILD,
        userAgent: navigator.userAgent,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        theme: getAppliedTheme(),
      });
      const result = await createTicket(buildCreateTicketArgs(organizationId, draft, uploads.fileIds as Id<"files">[], context));
      const numero = result.number;
      toast.success(t`Chamado #${numero} aberto`);
      onClose();
      navigate(supportTicketPath(result.ticketId));
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível abrir o chamado.`));
      setSubmitting(false);
    }
  };

  return (
    <NewTicketForm
      draft={draft}
      onChange={(next) => {
        setDraft(next);
        if (Object.keys(errors).length > 0) setErrors(validateTicketDraft(next));
      }}
      errors={errors}
      attachments={uploads.items}
      onPickFiles={uploads.add}
      onRemoveFile={uploads.remove}
      uploading={uploads.busy}
      submitting={submitting}
      onSubmit={() => void handleSubmit()}
      onCancel={onClose}
    />
  );
}

/** Modal "Abrir chamado": o estado do rascunho nasce e morre com a abertura. */
export function NewTicketModal({ open, onClose, organizationId, area }: NewTicketModalProps) {
  return (
    <Modal open={open} onClose={onClose} title={t`Abrir chamado`}>
      {open && <Body onClose={onClose} organizationId={organizationId} area={area} />}
    </Modal>
  );
}
