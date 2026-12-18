import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { SUPPORT_LIMITS } from "../../../convex/lib/supportTickets";
import type { AttachmentDraft } from "@/hooks/useSupportUploads";
import { SupportAttachmentPicker } from "./SupportAttachments";

interface SupportComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  sending?: boolean;
  attachments: readonly AttachmentDraft[];
  onPickFiles: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  /** Envio em andamento de anexo bloqueia o botão. */
  uploading?: boolean;
  error?: string;
  inputId?: string;
  /** `internal`: superfície de aviso (nota que o cliente não vê). Padrão: resposta. */
  variant?: "reply" | "internal";
  /** Nome acessível e texto de apoio do campo (padrão: os do cliente). */
  fieldLabel?: string;
  placeholder?: string;
  sendLabel?: string;
  /** Faixa acima do campo (seletor de modo, respostas prontas). */
  toolbar?: ReactNode;
  /** Segundo botão de envio (ex.: "Enviar e marcar como resolvido"). */
  secondaryAction?: { label: string; onClick: () => void };
}

/** Resposta ao chamado: texto (até 5000), anexos e "Enviar". Sem Convex. */
export function SupportComposer({
  value,
  onChange,
  onSend,
  sending,
  attachments,
  onPickFiles,
  onRemoveFile,
  uploading,
  error,
  inputId,
  variant = "reply",
  fieldLabel = t`Sua resposta`,
  placeholder = t`Escreva sua resposta`,
  sendLabel = t`Enviar`,
  toolbar,
  secondaryAction,
}: SupportComposerProps) {
  const empty = value.trim().length === 0;
  return (
    <form
      className={cn(
        "space-y-3 rounded-card border p-3",
        variant === "internal" ? "border-dashed border-semantic-warning/60 bg-semantic-warning/10" : "border-border bg-surface-raised",
      )}
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !sending && !uploading) onSend();
      }}
    >
      {toolbar}
      <Textarea
        aria-label={fieldLabel}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={SUPPORT_LIMITS.bodyMax}
        autoGrow
        rows={3}
        error={error}
      />
      <SupportAttachmentPicker items={attachments} onPick={onPickFiles} onRemove={onRemoveFile} disabled={sending} inputId={inputId} />
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        {secondaryAction && (
          <Button type="button" variant="secondary" size="md" disabled={empty || uploading || sending} onClick={secondaryAction.onClick} className="w-full sm:w-auto">
            {secondaryAction.label}
          </Button>
        )}
        <Button type="submit" size="md" loading={sending} disabled={empty || uploading} className="w-full sm:w-auto">
          <Send size={16} aria-hidden="true" />
          {sendLabel}
        </Button>
      </div>
    </form>
  );
}
