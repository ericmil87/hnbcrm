import { useState } from "react";
import { Loader2, FileText, RefreshCw, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { Trans } from "@lingui/react/macro";
import type { TranscriptionMeta } from "./types";

interface VoiceTranscriptionProps {
  transcription: TranscriptionMeta | null;
  /** Bubble background — keeps text legible on colored outbound bubbles. */
  variant: "inbound" | "outbound";
  /** True while the transcribe action is in flight (local optimistic state). */
  transcribing: boolean;
  onTranscribe: () => void;
}

const COLLAPSE_LIMIT = 160;

export function VoiceTranscription({
  transcription,
  variant,
  transcribing,
  onTranscribe,
}: VoiceTranscriptionProps) {
  const [expanded, setExpanded] = useState(false);
  const outbound = variant === "outbound";
  const muted = outbound ? "text-bubble-out-fg/75" : "text-text-muted";

  const status = transcription?.status;

  // In-flight (local) or backend-reported pending → spinner.
  if (transcribing || status === "pending") {
    return (
      <div className={cn("flex items-center gap-1.5 text-xs italic", muted)}>
        <Loader2 size={13} className="animate-spin shrink-0" />
        <Trans>Transcrevendo…</Trans>
      </div>
    );
  }

  if (status === "done" && transcription?.text) {
    const text = transcription.text.trim();
    const isLong = text.length > COLLAPSE_LIMIT;
    const shown = !isLong || expanded ? text : `${text.slice(0, COLLAPSE_LIMIT)}…`;
    return (
      <div className="flex flex-col gap-0.5">
        <p
          className={cn(
            "text-xs italic whitespace-pre-wrap break-words",
            outbound ? "text-bubble-out-fg/85" : "text-text-secondary"
          )}
        >
          {shown}
        </p>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className={cn(
              "flex items-center gap-0.5 self-start text-caption font-medium",
              outbound ? "text-bubble-out-fg/75 hover:text-bubble-out-fg" : "text-bubble-in-link hover:opacity-80"
            )}
          >
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {expanded ? <Trans>Ver menos</Trans> : <Trans>Ver mais</Trans>}
          </button>
        )}
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div className="flex items-center gap-2">
        <span className={cn("text-xs italic", outbound ? "text-bubble-out-fg/75" : "text-semantic-error")}>
          <Trans>Não foi possível transcrever</Trans>
        </span>
        <button
          type="button"
          onClick={onTranscribe}
          className={cn(
            "flex items-center gap-1 text-caption font-medium",
            outbound ? "text-bubble-out-fg/80 hover:text-bubble-out-fg" : "text-bubble-in-link hover:opacity-80"
          )}
        >
          <RefreshCw size={12} />
          <Trans>Tentar de novo</Trans>
        </button>
      </div>
    );
  }

  // "skipped" — nothing to transcribe (e.g. silent/short); stay quiet.
  if (status === "skipped") return null;

  // No transcription yet → subtle CTA.
  return (
    <button
      type="button"
      onClick={onTranscribe}
      className={cn(
        "flex items-center gap-1 self-start text-caption font-medium",
        outbound ? "text-bubble-out-fg/80 hover:text-bubble-out-fg" : "text-bubble-in-link hover:opacity-80"
      )}
    >
      <FileText size={12} />
      <Trans>Transcrever</Trans>
    </button>
  );
}
