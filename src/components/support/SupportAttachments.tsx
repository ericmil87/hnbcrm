import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { AlertCircle, Download, FileText, Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ImageLightbox } from "@/components/inbox/ImageLightbox";
import { cn } from "@/lib/utils";
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, formatBytes } from "@/lib/supportUi";
import type { AttachmentDraft } from "@/hooks/useSupportUploads";
import type { SupportFileView } from "./types";

const CHIP =
  "inline-flex min-h-11 max-w-full items-center gap-2 rounded-field px-3 py-2 text-caption transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

interface SupportAttachmentListProps {
  files: readonly SupportFileView[];
  /** Dentro da bolha de quem escreve (cores do balão enviado). */
  onOutbound?: boolean;
}

/** Anexos de uma mensagem: imagem vira miniatura que abre no visualizador; o resto, um chip de download. */
export function SupportAttachmentList({ files, onOutbound = false }: SupportAttachmentListProps) {
  const [viewing, setViewing] = useState<SupportFileView | null>(null);
  if (files.length === 0) return null;
  const chipTone = onOutbound ? "bg-bubble-out-fg/10 text-bubble-out-fg hover:bg-bubble-out-fg/20" : "bg-surface-sunken text-text-secondary hover:bg-surface-overlay";
  return (
    <>
      <ul className="mt-2 flex flex-wrap gap-2">
        {files.map((f) => (
          <li key={f.fileId} className="max-w-full">
            {f.url === null ? (
              <span className={cn(CHIP, chipTone, "opacity-60")}>
                <FileText size={16} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{f.name}</span>
                <span className="shrink-0"><Trans>indisponível</Trans></span>
              </span>
            ) : f.mimeType.startsWith("image/") ? (
              <button
                type="button"
                onClick={() => setViewing(f)}
                // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                aria-label={`Ver imagem ${f.name}`}
                className="block h-24 w-24 overflow-hidden rounded-field border border-border focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <img src={f.url} alt={f.name} width={96} height={96} loading="lazy" className="h-24 w-24 object-cover" />
              </button>
            ) : (
              <a href={f.url} download={f.name} target="_blank" rel="noopener noreferrer" className={cn(CHIP, chipTone)}>
                <FileText size={16} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{f.name}</span>
                <span className="shrink-0 tabular-nums">{formatBytes(f.size)}</span>
                <Download size={14} className="shrink-0" aria-hidden="true" />
                <span className="sr-only"><Trans>(baixar)</Trans></span>
              </a>
            )}
          </li>
        ))}
      </ul>
      {viewing?.url && <ImageLightbox open onClose={() => setViewing(null)} src={viewing.url} alt={viewing.name} downloadName={viewing.name} />}
    </>
  );
}

interface SupportAttachmentPickerProps {
  items: readonly AttachmentDraft[];
  onPick: (files: File[]) => void;
  onRemove: (key: string) => void;
  disabled?: boolean;
  /** Esconde o botão (só a lista), ex.: o botão fica na barra do composer. */
  inputId?: string;
}

/** Botão "Anexar" + lista de rascunhos com progresso e remoção. Os arquivos são validados por quem recebe `onPick`. */
export function SupportAttachmentPicker({ items, onPick, onRemove, disabled, inputId = "support-attach" }: SupportAttachmentPickerProps) {
  const full = items.length >= MAX_ATTACHMENTS;
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          disabled={disabled || full}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (picked.length > 0) onPick(picked);
          }}
        />
        <Button type="button" variant="secondary" size="md" disabled={disabled || full} onClick={() => inputRef.current?.click()}>
          <Paperclip size={16} aria-hidden="true" />
          <Trans>Anexar arquivo</Trans>
        </Button>
        <span className="text-caption text-text-muted tabular-nums">
          {items.length}/{MAX_ATTACHMENTS}
        </span>
      </div>
      {items.length > 0 && (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.key} className="rounded-field border border-border bg-surface-sunken px-3 py-2">
              <div className="flex items-center gap-2">
                {item.status === "uploading" ? (
                  <Loader2 size={14} className="shrink-0 animate-spin text-text-muted" aria-hidden="true" />
                ) : item.status === "error" ? (
                  <AlertCircle size={14} className="shrink-0 text-semantic-error" aria-hidden="true" />
                ) : (
                  <Paperclip size={14} className="shrink-0 text-text-muted" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1 truncate text-caption text-text-secondary">{item.name}</span>
                <span className="shrink-0 text-caption text-text-muted tabular-nums">
                  {item.status === "uploading" ? `${Math.round(item.progress * 100)}%` : formatBytes(item.size)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemove(item.key)}
                  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                  aria-label={`Remover ${item.name}`}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:text-semantic-error focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              {item.status === "uploading" && (
                <div
                  role="progressbar"
                  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                  aria-label={`Enviando ${item.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(item.progress * 100)}
                  className="mt-1.5 h-1 overflow-hidden rounded-full bg-border"
                >
                  <div className="h-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(item.progress * 100)}%` }} />
                </div>
              )}
              {item.status === "error" && item.error && <p className="mt-1 text-caption text-semantic-error">{item.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
