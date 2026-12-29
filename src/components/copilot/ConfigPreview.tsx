import { t } from "@lingui/core/macro";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { splitMessageCard } from "../../../convex/lib/pendingPreview";
import {
  COLLAPSED_LINES,
  DATE_SECTION_HEADINGS,
  DATE_WARNING_HEADING,
  estimateVisualLines,
  previewKindOf,
  splitDateSection,
  splitWarnings,
} from "@/lib/copilotPreview";

type LineKind = "label" | "remove" | "add" | "context" | "plain";

function classify(line: string): LineKind {
  if (/^(Antes|Depois):/.test(line)) return "label";
  if (line.startsWith("- ")) return "remove";
  if (line.startsWith("+ ")) return "add";
  // Unchanged lines around a change (indented) and the count of the ones left out.
  if (line.startsWith("  ") || /^\(\d+ linhas? igua(l|is)\)$/.test(line)) return "context";
  return "plain";
}

const KIND_CLASS: Record<LineKind, string> = {
  label: "font-semibold text-text-primary",
  // Not semantic-error: under 4.5:1 on the card in Escuro.
  remove: "text-danger-hover",
  add: "text-semantic-success",
  context: "text-text-secondary/85",
  plain: "text-text-secondary",
};

/** First line of every card: what will be done. */
const TITLE_CLASS = "font-semibold text-text-primary";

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
    kind === "message" ? splitMessageCard(preview) : { header: preview, body: null };
  const { main, dates } =
    kind === "config" ? splitDateSection(header) : { main: header, dates: null };
  const { rest, warnings } = splitWarnings(main);
  const attention = [...warnings, ...(dates === null ? [] : dates.split("\n"))];
  // A list of dates with nothing wrong is information: no warning icon.
  const alerts = warnings.length > 0 || attention.includes(DATE_WARNING_HEADING);

  return (
    <div className={cn("text-sm leading-5 whitespace-pre-wrap break-words", className)}>
      {kind === "config" ? (
        <Collapsible text={rest}>
          {rest.split("\n").map((line, i) => {
            const lineKind = classify(line);
            return (
              <div
                key={i}
                data-kind={lineKind}
                className={i === 0 && lineKind === "plain" ? TITLE_CLASS : KIND_CLASS[lineKind]}
              >
                {line === "" ? " " : line}
              </div>
            );
          })}
        </Collapsible>
      ) : kind === "plain" ? (
        <Collapsible text={rest}>
          <CardHeader text={rest} />
        </Collapsible>
      ) : body === null ? (
        <Collapsible text={rest}>
          <CardHeader text={rest} />
        </Collapsible>
      ) : (
        <CardHeader text={rest} />
      )}
      {attention.length > 0 && (
        // Outside the fold: confirming counts as accepting these warnings.
        <div
          data-testid="preview-attention"
          className="mt-2 flex items-start gap-2 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2 text-text-primary"
        >
          {alerts && <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            {attention.map((line, i) => (
              <div key={i} className={DATE_SECTION_HEADINGS.includes(line) ? "font-semibold" : undefined}>
                {line}
              </div>
            ))}
          </div>
        </div>
      )}
      {body !== null && (
        <Collapsible
          text={body}
          frame={(content) => (
            <div
              data-testid="preview-body"
              className="mt-2 rounded-field border border-border-strong bg-surface-sunken px-3 py-2 text-text-primary"
            >
              {content}
            </div>
          )}
        >
          <div className="whitespace-pre-wrap">{body}</div>
        </Collapsible>
      )}
    </div>
  );
}

/** The first line says what will happen; the others are detail. */
function CardHeader({ text }: { text: string }) {
  const [title, ...details] = text.split("\n");
  return (
    <>
      <div className={TITLE_CLASS}>{title}</div>
      {details.length > 0 && <div className="mt-0.5 text-[13px] text-text-secondary">{details.join("\n")}</div>}
    </>
  );
}

/**
 * Visual-only folding: the whole text stays in the DOM. The line estimate
 * decides until the browser can measure the real overflow (wide panels wrap
 * less than the estimate assumes).
 */
function Collapsible({
  text,
  children,
  frame = (content) => content,
}: {
  text: string;
  children: React.ReactNode;
  /** Box around the text only: the button stays outside it. */
  frame?: (content: React.ReactNode) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [measured, setMeasured] = useState<number | null>(null);
  /** Open text with more below: phones hide the scrollbar, and a list cut between lines looks complete. */
  const [moreBelow, setMoreBelow] = useState(false);
  const regionRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const justCollapsed = useRef(false);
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

  const updateMoreBelow = () => {
    const el = regionRef.current;
    if (el) setMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 1);
  };
  useLayoutEffect(() => {
    const el = regionRef.current;
    if (!el || !expanded) return;
    updateMoreBelow();
    const observer = new ResizeObserver(updateMoreBelow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, text]);

  // After "Ver menos": back to the start of the text, with the card still on screen.
  useLayoutEffect(() => {
    const el = regionRef.current;
    if (expanded || !justCollapsed.current || !el) return;
    justCollapsed.current = false;
    el.scrollTop = 0;
    el.closest("[data-copilot-card]")?.scrollIntoView?.({ block: "nearest" });
    // A card taller than the panel may still leave the button out.
    toggleRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);

  if (!long) return <>{frame(children)}</>;

  const hidden = measured ?? estimated - COLLAPSED_LINES;
  const collapsible = hidden > 0;
  const total = COLLAPSED_LINES + hidden;

  return (
    <>
      {frame(
        <div
          ref={regionRef}
          id={regionId}
          role={collapsible ? "region" : undefined}
          aria-label={collapsible ? t`Texto da confirmação` : undefined}
          // Expanded text scrolls inside, so the card buttons stay within reach.
          tabIndex={expanded ? 0 : undefined}
          onScroll={expanded ? updateMoreBelow : undefined}
          className={cn(
            expanded
              ? "max-h-[60dvh] overflow-y-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              : "max-h-[18.75rem] overflow-hidden",
            expanded && moreBelow && "[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]"
          )}
        >
          {children}
        </div>
      )}
      {collapsible && (
        <Button
          ref={toggleRef}
          variant="ghost"
          size="sm"
          // brand-400: the ghost default (brand-500) is under 4.5:1 on the card in WhatsApp escuro.
          className="mt-1 w-full min-h-11 whitespace-normal text-brand-400"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => {
            justCollapsed.current = expanded;
            setExpanded(!expanded);
          }}
        >
          {expanded ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
          {expanded
            ? t`Ver menos`
            : t`Ver tudo (${total} linhas)`}
        </Button>
      )}
    </>
  );
}
