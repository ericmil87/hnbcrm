import { useId } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

interface ItemSectionProps {
  title: string;
  /** Short state shown while closed ("3 fotos"). */
  summary?: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Mount the content only while open (sections that read from the server). */
  lazy?: boolean;
  /** Something inside needs attention. */
  invalid?: boolean;
  children: React.ReactNode;
}

/**
 * Collapsible section of the item sheet. Not `ui/CollapsibleSection`: the form has to open a section from outside (the one
 * with an error), and a closed one must not keep its fields in the tab order.
 */
export function ItemSection({ title, summary, open, onToggle, lazy, invalid, children }: ItemSectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-title`} className="border-b border-border last:border-b-0">
      <h3>
        <button
          type="button"
          id={`${id}-title`}
          aria-expanded={open}
          aria-controls={`${id}-content`}
          onClick={() => onToggle(!open)}
          className="flex min-h-12 w-full items-center gap-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <span className={cn("text-sm font-semibold", invalid ? "text-semantic-error" : "text-text-primary")}>{title}</span>
          <span className="min-w-0 flex-1 truncate text-right text-xs text-text-muted">{open ? "" : summary}</span>
          <ChevronDown size={16} aria-hidden="true" className={cn("shrink-0 text-text-muted motion-safe:transition-transform", open && "rotate-180")} />
        </button>
      </h3>
      <div id={`${id}-content`} hidden={!open} className="pb-4">
        {(open || !lazy) && children}
      </div>
    </section>
  );
}
