import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { ChevronDown, ChevronRight, CircleAlert } from "lucide-react";
import { CopyButton, Markdown } from "@/components/ui/Markdown";
import { Spinner } from "@/components/ui/Spinner";
import { toolLabel } from "@/lib/copilotToolLabels";
import type { TurnView } from "@/lib/copilotTurns";

/** Above this the finished activities fold into a count. */
const MAX_INLINE = 3;

/** One answer of the Copilot, live or saved: a quiet activity line, then the text. */
export function AssistantTurn({ turn }: { turn: TurnView }) {
  const { text, streaming, error } = turn;
  return (
    <div data-testid="assistant-turn" className="group/msg min-w-0 space-y-1.5">
      <Activity turn={turn} />
      {text && (
        // The reply takes the full width: tables, lists and code are unreadable in a narrow bubble.
        <div
          data-testid="assistant-bubble"
          className="min-w-0 rounded-2xl rounded-bl-md border border-border bg-surface-overlay px-4 py-3 text-sm text-text-primary"
        >
          <Markdown content={text} />
          {streaming && !turn.thinking && turn.current === null && (
            <span
              className="mt-1 inline-block h-3.5 w-1.5 rounded-sm bg-brand-500 align-middle motion-safe:animate-pulse-brand"
              aria-hidden="true"
            />
          )}
        </div>
      )}
      {turn.responding && (
        <p className="text-caption text-text-muted">
          <Trans>respondendo…</Trans>
        </p>
      )}
      {error && <TurnError message={error.message} />}
      {text && !streaming && !turn.responding && (
        <div className="flex justify-end opacity-0 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 coarse:opacity-100">
          <CopyButton
            text={text}
            label={t`Copiar resposta`}
            className="inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 coarse:min-h-11 coarse:min-w-11"
          />
        </div>
      )}
    </div>
  );
}

function TurnError({ message }: { message?: string }) {
  return (
    <p data-testid="turn-error" className="flex items-start gap-1.5 text-caption text-semantic-error">
      <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        {message ? <Trans>{message} — tente enviar de novo.</Trans> : <Trans>A resposta foi interrompida.</Trans>}
      </span>
    </p>
  );
}

function Activity({ turn }: { turn: TurnView }) {
  const [expanded, setExpanded] = useState(false);
  const done = [...new Set(turn.done.map((name) => toolLabel(name).done))];
  const current = turn.current === null ? null : toolLabel(turn.current).doing;
  const busy = turn.reading ? t`Lendo a imagem` : (current ?? (turn.thinking ? t`Pensando` : null));
  if (done.length === 0 && busy === null) return null;

  const long = done.length > MAX_INLINE;
  const count = done.length;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div data-testid="turn-activity" className="text-caption text-text-muted">
      <div className="flex flex-wrap items-center gap-x-2">
        {long ? (
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            className="inline-flex min-h-11 items-center gap-1 rounded-md hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <Chevron size={14} aria-hidden="true" />
            <Trans>{count} ações</Trans>
          </button>
        ) : (
          done.length > 0 && <span>{done.join(" · ")}</span>
        )}
        {busy !== null && (
          <span className="inline-flex items-center gap-1.5">
            {/* The panel announces the activity; the spinner's own status would repeat it. */}
            <span aria-hidden="true" data-testid="activity-spinner">
              <Spinner size="sm" className="h-3 w-3 motion-reduce:animate-none" />
            </span>
            {busy}…
          </span>
        )}
      </div>
      {long && expanded && (
        <ul className="space-y-0.5 pl-5">
          {done.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
