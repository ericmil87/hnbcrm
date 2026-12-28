import { t } from "@lingui/core/macro";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  COLLAPSED_LINES,
  estimateVisualLines,
  previewKindOf,
  splitMessagePreview,
} from "@/lib/copilotPreview";

type LineKind = "label" | "remove" | "add" | "plain";

function classify(line: string): LineKind {
  if (/^(Antes|Depois):/.test(line)) return "label";
  if (line.startsWith("- ")) return "remove";
  if (line.startsWith("+ ")) return "add";
  return "plain";
}

const KIND_CLASS: Record<LineKind, string> = {
  label: "font-semibold text-text-primary",
  remove: "text-semantic-error",
  add: "text-semantic-success",
  plain: "text-text-secondary",
};

/** `leading-5`, in px: turns the hidden height into a line count. */
const LINE_HEIGHT_PX = 20;

/**
 * Text of a Copilot confirmation card. Plain text (never HTML), line breaks
 * preserved. Only configuration cards are read as a diff; a message is shown
 * literally, apart from its header, because it is exactly what will be sent.
 */
export function ConfigPreview({
  tool,
  preview,
  className,
}: {
  tool: string;
  preview: string;
  className?: string;
}) {
  const kind = previewKindOf(tool);
  const { header, body } =
    kind === "message" ? splitMessagePreview(preview) : { header: preview, body: null };

  return (
    <div className={cn("text-sm leading-5 whitespace-pre-wrap break-words", className)}>
      {kind === "config" ? (
        <Collapsible text={preview}>
          {preview.split("\n").map((line, i) => {
            const lineKind = classify(line);
            return (
              <div key={i} data-kind={lineKind} className={KIND_CLASS[lineKind]}>
                {line === "" ? " " : line}
              </div>
            );
          })}
        </Collapsible>
      ) : kind === "plain" ? (
        <Collapsible text={preview}>
          <div className="text-text-secondary">{preview}</div>
        </Collapsible>
      ) : body === null ? (
        <Collapsible text={header}>
          <div className="font-semibold text-text-primary">{header}</div>
        </Collapsible>
      ) : (
        <>
          <div className="font-semibold text-text-primary">{header}</div>
          <div
            data-testid="preview-body"
            className="mt-2 rounded-field border border-border-strong bg-surface-sunken px-3 py-2 text-text-primary"
          >
            <Collapsible text={body}>
              <div className="whitespace-pre-wrap">{body}</div>
            </Collapsible>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Visual-only folding: the whole text stays in the DOM. The line estimate
 * decides until the browser can measure the real overflow (wide panels wrap
 * less than the estimate assumes).
 */
function Collapsible({ text, children }: { text: string; children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [measured, setMeasured] = useState<number | null>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const regionId = useId();
  const estimated = estimateVisualLines(text);
  const long = estimated > COLLAPSED_LINES;

  useLayoutEffect(() => {
    const el = regionRef.current;
    if (!el || !long || expanded) return;
    const measure = () => {
      // No layout (hidden panel, jsdom): keep the estimate.
      if (el.clientHeight === 0) return;
      setMeasured(Math.ceil((el.scrollHeight - el.clientHeight) / LINE_HEIGHT_PX));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [long, expanded, text]);

  if (!long) return <>{children}</>;

  const hidden = measured ?? estimated - COLLAPSED_LINES;
  const collapsible = hidden > 0;

  return (
    <>
      <div
        ref={regionRef}
        id={regionId}
        // Expanded text scrolls inside, so the card buttons stay within reach.
        tabIndex={expanded ? 0 : undefined}
        className={cn(
          expanded
            ? "max-h-[60dvh] overflow-y-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            : "max-h-[18.75rem] overflow-hidden"
        )}
      >
        {children}
      </div>
      {collapsible && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 w-full min-h-11 whitespace-normal"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
          {expanded
            ? t`Ver menos`
            : hidden === 1
              ? t`Ver tudo (mais ${hidden} linha)`
              : t`Ver tudo (mais ${hidden} linhas)`}
        </Button>
      )}
    </>
  );
}
