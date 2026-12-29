import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";

export interface PersonRow {
  key: string;
  name: string;
  href?: string;
  bar: ReactNode;
  value: string;
  /** Texto no lugar do número (base pequena). */
  weak?: boolean;
  /** Lido no lugar da barra, que é desenho. */
  spoken: string;
}

const SHOWN = 6;

/** Uma linha por pessoa: nome, barra e número. Mostra 6 e "Mostrar todos". */
export function PersonRows({ rows, ariaLabel }: { rows: readonly PersonRow[]; ariaLabel: string }) {
  const [all, setAll] = useState(false);
  const listId = useId();
  return (
    <>
      <ul id={listId} aria-label={ariaLabel}>
        {(all ? rows : rows.slice(0, SHOWN)).map((row) => {
          const className = "-mx-2 grid min-h-11 grid-cols-[minmax(0,6fr)_minmax(0,5fr)_5.25rem] items-center gap-3 rounded-field px-2 sm:grid-cols-[minmax(0,4fr)_minmax(0,6fr)_5.25rem]";
          const content = (
            <>
              <span className="truncate text-sm text-text-primary">{row.name}</span>
              <span aria-hidden="true">{row.bar}</span>
              <span
                className={cn("text-right text-sm tabular-nums", row.weak ? "text-text-muted" : "font-semibold text-text-primary")}
              >
                {row.value}
              </span>
              <span className="sr-only">{row.spoken}</span>
            </>
          );
          return (
            <li key={row.key}>
              {row.href ? (
                <Link
                  to={row.href}
                  className={cn(className, "hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500")}
                >
                  {content}
                </Link>
              ) : (
                <div className={className}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > SHOWN && (
        <Button variant="ghost" className="mt-1 min-h-11 w-full" aria-expanded={all} aria-controls={listId} onClick={() => setAll((v) => !v)}>
          {all ? <Trans>Mostrar menos</Trans> : <Trans>Mostrar todos</Trans>}
        </Button>
      )}
    </>
  );
}
