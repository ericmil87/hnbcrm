import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { CATEGORY_OPTIONS, type TicketDraft, type TicketDraftErrors } from "@/lib/supportUi";
import { SUPPORT_LIMITS, type SupportCategory } from "../../../convex/lib/supportTickets";
import type { AttachmentDraft } from "@/hooks/useSupportUploads";
import { SupportAttachmentPicker } from "./SupportAttachments";

interface NewTicketFormProps {
  draft: TicketDraft;
  onChange: (draft: TicketDraft) => void;
  /** Só aparecem depois da primeira tentativa de envio. */
  errors: TicketDraftErrors;
  attachments: readonly AttachmentDraft[];
  onPickFiles: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  uploading?: boolean;
  submitting?: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

/** Formulário de abertura de chamado (apresentacional, sem Convex). */
export function NewTicketForm({ draft, onChange, errors, attachments, onPickFiles, onRemoveFile, uploading, submitting, onSubmit, onCancel }: NewTicketFormProps) {
  const set = (patch: Partial<TicketDraft>) => onChange({ ...draft, ...patch });
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!submitting && !uploading) onSubmit();
      }}
    >
      <div>
        <Input
          label={t`Assunto`}
          value={draft.subject}
          maxLength={SUPPORT_LIMITS.subjectMax}
          onChange={(e) => set({ subject: e.target.value })}
          error={errors.subject}
          autoFocus
        />
        <p className="mt-1 text-right text-caption text-text-muted tabular-nums" aria-hidden="true">
          {draft.subject.length}/{SUPPORT_LIMITS.subjectMax}
        </p>
      </div>
      <Select
        label="Categoria"
        value={draft.category}
        onValueChange={(value) => set({ category: value as SupportCategory })}
        options={CATEGORY_OPTIONS}
        placeholder={t`Escolha uma categoria`}
        error={errors.category}
      />
      <Textarea
        label={t`Mensagem`}
        value={draft.body}
        maxLength={SUPPORT_LIMITS.bodyMax}
        onChange={(e) => set({ body: e.target.value })}
        error={errors.body}
        rows={5}
        autoGrow
      />
      <Checkbox
        label={t`Isso está me impedindo de trabalhar`}
        checked={draft.blockingWork}
        onChange={(e) => set({ blockingWork: e.target.checked })}
      />
      <SupportAttachmentPicker items={attachments} onPick={onPickFiles} onRemove={onRemoveFile} disabled={submitting} inputId="support-new-attach" />
      <p className="text-caption text-text-muted">
        <Trans>Enviamos junto dados técnicos (página, versão do app e navegador), nunca o conteúdo das suas conversas.</Trans>
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="md" onClick={onCancel} disabled={submitting}>
          <Trans>Cancelar</Trans>
        </Button>
        <Button type="submit" variant="primary" size="md" loading={submitting} disabled={uploading}>
          <Trans>Enviar chamado</Trans>
        </Button>
      </div>
    </form>
  );
}
