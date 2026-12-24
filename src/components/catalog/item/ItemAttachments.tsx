import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { FileText, Paperclip, Trash2 } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { MAX_ATTACHMENTS } from "../../../../convex/lib/catalogTypes";
import { Button } from "@/components/ui/Button";
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_BYTES, attachmentRoom, type ItemAttachment } from "@/lib/catalogItemExtras";
import { mutationErrorMessage } from "@/lib/errors";

/** Attached files, each one opening in another tab. `onRemove` absent = read only. */
export function AttachmentList({ files, onRemove }: { files: readonly ItemAttachment[]; onRemove?: (fileId: Id<"files">) => void }) {
  return (
    <ul className="space-y-2">
      {files.map((file) => {
        const { name } = file;
        return (
          <li key={file.fileId} className="flex min-h-11 items-center gap-2 rounded-field border border-border px-3">
            <FileText size={16} aria-hidden="true" className="shrink-0 text-text-muted" />
            {file.url ? (
              <a
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-11 min-w-0 flex-1 items-center rounded-field text-sm text-text-primary underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <span className="truncate">{name}</span>
              </a>
            ) : (
              <span className="min-w-0 flex-1 truncate text-sm text-text-muted"><Trans>{name} (arquivo não existe mais)</Trans></span>
            )}
            {onRemove && (
              <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Remover ${name}`} onClick={() => onRemove(file.fileId)}>
                <Trash2 size={16} aria-hidden="true" />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface ItemAttachmentsFieldProps {
  organizationId: Id<"organizations">;
  value: ItemAttachment[];
  onChange: (update: (current: ItemAttachment[]) => ItemAttachment[]) => void;
  /** The file exists on the server from here on: who owns the form discards it if it is not saved. */
  onUploaded: (fileId: Id<"files">) => void;
  onBusyChange: (busy: boolean) => void;
}

export function ItemAttachmentsField({ organizationId, value, onChange, onUploaded, onBusyChange }: ItemAttachmentsFieldProps) {
  const generateUrl = useMutation(api.catalog.generateImageUploadUrl);
  const register = useMutation(api.catalog.saveItemAttachment);
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const max = MAX_ATTACHMENTS;
  const room = attachmentRoom(value.length);

  const upload = async (files: File[]) => {
    if (files.length > room) toast.error(t`Cabem até ${max} anexos.`);
    setSending(true);
    onBusyChange(true);
    try {
      for (const file of files.slice(0, room)) {
        const { name } = file;
        if (file.size > ATTACHMENT_MAX_BYTES) {
          toast.error(t`${name} passa de 10 MB.`);
          continue;
        }
        const mimeType = file.type || "application/octet-stream";
        const target = await generateUrl({ organizationId });
        const response = await fetch(target, { method: "POST", headers: { "Content-Type": mimeType }, body: file });
        if (!response.ok) throw new Error(t`Não foi possível enviar o anexo.`);
        const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
        const saved = await register({ organizationId, storageId, name, mimeType });
        onUploaded(saved.fileId);
        onChange((current) => [...current, saved]);
      }
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível enviar o anexo.`));
    } finally {
      setSending(false);
      onBusyChange(false);
    }
  };

  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-[13px] font-medium text-text-secondary"><Trans>Anexos</Trans></legend>
      {value.length > 0 && <AttachmentList files={value} onRemove={(id) => onChange((current) => current.filter((f) => f.fileId !== id))} />}
      <input
        ref={input}
        type="file"
        accept={ATTACHMENT_ACCEPT}
        multiple
        tabIndex={-1}
        className="sr-only"
        aria-label={t`Escolher anexos`}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length > 0) void upload(files);
        }}
      />
      <Button type="button" variant="secondary" loading={sending} disabled={room === 0} onClick={() => input.current?.click()}>
        <Paperclip size={16} aria-hidden="true" />
        <Trans>Adicionar anexos</Trans>
      </Button>
      <p className="text-xs text-text-muted"><Trans>PDF, imagem, Word, planilha ou texto, até 10 MB cada. No máximo {max}.</Trans></p>
    </fieldset>
  );
}
