import type { ReactNode } from "react";
import { Link } from "react-router";
import { EMPTY } from "@/lib/format";
import { adminInitials } from "@/lib/adminLabels";
import { cn } from "@/lib/utils";

/**
 * Shared table of the admin lists. The card is a size container: a column with `showFrom` appears only when the
 * card itself is that wide (rem), so a 1024px window with the side nav open (about 736px of card) shows the
 * essential columns and a 2300px monitor shows all of them, with no horizontal scroll at either size.
 * `overflow-x-auto` is only the fallback for fixed widths that do not fit.
 *
 * Tailwind needs the literal class names, hence the table below.
 */
const SHOW_FROM = {
  48: { col: "hidden [@container_(min-width:48rem)]:table-column", cell: "hidden [@container_(min-width:48rem)]:table-cell" },
  52: { col: "hidden [@container_(min-width:52rem)]:table-column", cell: "hidden [@container_(min-width:52rem)]:table-cell" },
  56: { col: "hidden [@container_(min-width:56rem)]:table-column", cell: "hidden [@container_(min-width:56rem)]:table-cell" },
  60: { col: "hidden [@container_(min-width:60rem)]:table-column", cell: "hidden [@container_(min-width:60rem)]:table-cell" },
  64: { col: "hidden [@container_(min-width:64rem)]:table-column", cell: "hidden [@container_(min-width:64rem)]:table-cell" },
  68: { col: "hidden [@container_(min-width:68rem)]:table-column", cell: "hidden [@container_(min-width:68rem)]:table-cell" },
  72: { col: "hidden [@container_(min-width:72rem)]:table-column", cell: "hidden [@container_(min-width:72rem)]:table-cell" },
  76: { col: "hidden [@container_(min-width:76rem)]:table-column", cell: "hidden [@container_(min-width:76rem)]:table-cell" },
} as const;

export type ShowFrom = keyof typeof SHOW_FROM;

export interface AdminColumn<T> {
  id: string;
  header: string;
  /** Width class of the column (`w-[7rem]`); omit on the one flexible column (it takes the slack). */
  width?: string;
  /** Numeric columns: right-aligned, header included. */
  align?: "right";
  /** Show the column only when the card is at least this wide (rem). */
  showFrom?: ShowFrom;
  /** First column: its cell is the row header (`th scope="row"`). */
  rowHeader?: boolean;
  /** Action column: header read only by screen readers, cell above the stretched row link. */
  actions?: boolean;
  cell: (row: T) => ReactNode;
}

interface AdminTableProps<T> {
  caption: string;
  columns: ReadonlyArray<AdminColumn<T>>;
  rows: ReadonlyArray<T>;
  rowKey: (row: T) => string;
}

export function AdminTable<T>({ caption, columns, rows, rowKey }: AdminTableProps<T>) {
  return (
    <div className="overflow-x-auto rounded-card border border-border bg-surface-raised [container-type:inline-size]">
      <table className="w-full table-fixed text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          {columns.map((c) => (
            <col key={c.id} className={cn(c.width, c.showFrom && SHOW_FROM[c.showFrom].col)} />
          ))}
        </colgroup>
        <thead className="bg-surface-sunken/60 text-caption font-medium text-text-muted">
          <tr className="border-b border-border-subtle">
            {columns.map((c) => (
              <th
                key={c.id}
                scope="col"
                className={cn(
                  "whitespace-nowrap px-3 py-2.5 font-medium first:pl-4 last:pr-4",
                  c.align === "right" ? "text-right" : "text-left",
                  c.showFrom && SHOW_FROM[c.showFrom].cell,
                )}
              >
                {c.actions ? <span className="sr-only">{c.header}</span> : c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="relative h-14 border-t border-border-subtle transition-colors first:border-t-0 hover:bg-surface-sunken/60">
              {columns.map((c) => {
                const className = cn(
                  "px-3 py-2 align-middle first:pl-4 last:pr-4",
                  !c.actions && "overflow-hidden",
                  c.align === "right" && "text-right tabular-nums",
                  c.actions && "relative z-10 text-right",
                  c.showFrom && SHOW_FROM[c.showFrom].cell,
                );
                return c.rowHeader ? (
                  <th key={c.id} scope="row" className={cn(className, "text-left font-normal")}>
                    {c.cell(row)}
                  </th>
                ) : (
                  <td key={c.id} className={className}>
                    {c.cell(row)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Name link of a row: its click area is the whole row (the `tr` is the positioning parent). Other controls of the row sit above it (`relative z-10`). */
export function RowLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="block truncate font-medium text-text-primary before:absolute before:inset-0 before:content-[''] hover:text-brand-500 hover:underline focus:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-brand-500"
    >
      {children}
    </Link>
  );
}

/** Two stacked lines that truncate: primary (medium) and secondary (caption, muted). */
export function TwoLine({ primary, secondary, title }: { primary: ReactNode; secondary?: ReactNode; title?: string }) {
  return (
    <span className="block min-w-0" title={title}>
      <span className="block truncate text-sm font-medium text-text-primary">{primary}</span>
      {secondary != null && secondary !== false && <span className="block truncate text-caption text-text-muted">{secondary}</span>}
    </span>
  );
}

/** Decorative initials (neutral tokens): the name next to it is the real label. `hideNarrow` drops it below a 52rem card to give the name room. */
export function InitialsAvatar({ text, hideNarrow = false }: { text: string | null | undefined; hideNarrow?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn("h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-overlay text-caption font-semibold text-text-secondary", hideNarrow ? "hidden [@container_(min-width:52rem)]:flex" : "flex")}
    >
      {adminInitials(text)}
    </span>
  );
}

/** Empty value: the muted dash, with a screen reader text when the dash alone would be ambiguous. */
export function EmptyValue({ sr }: { sr?: string }) {
  return (
    <span className="text-text-muted">
      <span aria-hidden="true">{EMPTY}</span>
      {sr && <span className="sr-only">{sr}</span>}
    </span>
  );
}

/** Plain one-line cell text (truncates; the full text goes in `title`). */
export function CellText({ children, title, muted = false }: { children: ReactNode; title?: string; muted?: boolean }) {
  return (
    <span title={title} className={cn("block truncate", muted ? "text-text-muted" : "text-text-secondary")}>
      {children}
    </span>
  );
}
