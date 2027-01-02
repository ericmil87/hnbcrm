import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Check, CircleAlert, RotateCcw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { VISION_SETTINGS_PATH, type AttachmentProblem } from "@/lib/copilotAttachments";
import type { CopilotVoice } from "./useCopilotVoice";

const timer = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`;

const ICON_BUTTON = "h-11 w-11 shrink-0 !p-0 rounded-full";

/** Recording, transcribing or what went wrong: one quiet line above the text box. */
export function VoiceStatus({ voice, onOpenSettings }: { voice: CopilotVoice; onOpenSettings: () => void }) {
  const { phase, problem, captureError } = voice;
  if (phase === "recording") {
    const time = timer(voice.elapsed);
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-sunken py-1 pl-3 pr-1">
        <span className="size-2 shrink-0 rounded-full bg-semantic-error" aria-hidden="true" />
        <span role="timer" className="min-w-0 flex-1 text-sm tabular-nums text-text-primary">
          <Trans>Gravando… {time}</Trans>
        </span>
        <Button type="button" variant="ghost" className={ICON_BUTTON} iconOnly aria-label={t`Cancelar gravação`} onClick={voice.discard}>
          <Trash2 size={18} aria-hidden="true" />
        </Button>
        <Button type="button" className={ICON_BUTTON} iconOnly aria-label={t`Concluir gravação`} onClick={voice.stop} autoFocus>
          <Check size={18} aria-hidden="true" />
        </Button>
      </div>
    );
  }
  if (voice.transcribing) {
    return (
      <div className="flex items-center gap-2 text-caption text-text-muted">
        <span aria-hidden="true">
          <Spinner size="sm" className="h-3 w-3 motion-reduce:animate-none" />
        </span>
        <span className="min-w-0 flex-1">
          <Trans>Transcrevendo…</Trans>
        </span>
        <Button type="button" variant="ghost" className={ICON_BUTTON} iconOnly aria-label={t`Descartar gravação`} onClick={voice.discard}>
          <X size={18} aria-hidden="true" />
        </Button>
      </div>
    );
  }
  if (problem) {
    return (
      <ProblemLine problem={problem} onOpenSettings={onOpenSettings}>
        {problem.retry && <RetryButton onClick={voice.retry} />}
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={voice.discard}>
          <Trans>Descartar gravação</Trans>
        </Button>
      </ProblemLine>
    );
  }
  if (captureError) {
    return (
      <ProblemLine problem={{ message: captureError, retry: false }}>
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={voice.discard}>
          <Trans>Fechar aviso</Trans>
        </Button>
      </ProblemLine>
    );
  }
  return null;
}

export function ProblemLine({
  problem,
  onOpenSettings,
  children,
}: {
  problem: AttachmentProblem;
  onOpenSettings?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div data-testid="composer-problem" className="text-caption">
      <p className="flex items-start gap-1.5 text-semantic-error">
        <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{problem.message}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {problem.settings && (
          <Link
            to={VISION_SETTINGS_PATH}
            onClick={onOpenSettings}
            className="inline-flex min-h-11 items-center rounded-md px-3 font-medium text-text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <Trans>Abrir configurações</Trans>
          </Link>
        )}
        {children}
      </div>
    </div>
  );
}

export function RetryButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button type="button" variant="secondary" size="sm" className="min-h-11" onClick={onClick} disabled={disabled}>
      <RotateCcw size={14} aria-hidden="true" />
      <Trans>Tentar de novo</Trans>
    </Button>
  );
}

/** The image waiting to be sent. */
export function ImagePreview({ file, uploading, onRemove }: { file: File; uploading: boolean; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const created = URL.createObjectURL(file);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [file]);
  return (
    <div data-testid="image-preview" className="flex items-center gap-2">
      {url && <img src={url} alt="" className="size-12 shrink-0 rounded-md border border-border object-cover" />}
      <span className="min-w-0 flex-1 truncate text-caption text-text-muted">
        {uploading ? t`Enviando a imagem…` : file.name}
      </span>
      <Button type="button" variant="ghost" className={ICON_BUTTON} iconOnly aria-label={t`Remover imagem`} onClick={onRemove} disabled={uploading}>
        <X size={18} aria-hidden="true" />
      </Button>
    </div>
  );
}
