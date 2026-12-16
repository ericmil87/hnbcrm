import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { PRIVATE_CONTACTS_COPY as COPY } from "@/lib/privateContactsUi";
import { cn } from "@/lib/utils";

/** Texto da ajuda (sempre visível, sem o botão). Fonte única: `PRIVATE_CONTACTS_COPY`. */
export function PrivateContactsHelpBody() {
  return (
    <div className="space-y-4 text-sm leading-relaxed text-text-secondary">
      <section aria-labelledby="pc-help-what">
        <h4 id="pc-help-what" className="font-medium text-text-primary">
          {COPY.helpWhatTitle}
        </h4>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {COPY.helpWhat.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="pc-help-undo">
        <h4 id="pc-help-undo" className="font-medium text-text-primary">
          {COPY.helpUndoTitle}
        </h4>
        <p className="mt-1">{COPY.helpUndo}</p>
      </section>
      <section aria-labelledby="pc-help-limits">
        <h4 id="pc-help-limits" className="font-medium text-text-primary">
          {COPY.helpLimitsTitle}
        </h4>
        <p className="mt-1">{COPY.helpIntro}</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {COPY.helpLimits.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        <p className="mt-2">{COPY.helpFirstMessage}</p>
      </section>
    </div>
  );
}

/** "Como funciona e o que não dá para garantir": botão de 44 px que abre o texto no lugar. */
export function PrivateContactsHelp({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-sm font-medium text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <span className="min-w-0">{COPY.helpToggle}</span>
        <ChevronDown size={16} aria-hidden className={cn("shrink-0 text-text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="pb-1">
          <PrivateContactsHelpBody />
        </div>
      )}
    </div>
  );
}
