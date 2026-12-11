import { cn } from "@/lib/utils";
import { Select } from "@/components/ui/Select";
import { SearchInput } from "@/components/ui/SearchInput";
import type { Availability } from "@/lib/adminLists";

export interface ListSelectSpec {
  id: string;
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  availability?: Availability;
  onChange: (value: string) => void;
}

interface AdminListControlsProps {
  search?: { value: string; onChange: (value: string) => void; label: string; placeholder: string };
  selects: ReadonlyArray<ListSelectSpec>;
  /** Short explanations: what a choice disabled, what a sort lists. */
  hints?: ReadonlyArray<string>;
  /** Rows on screen ("25 empresas exibidas"). Never a total: the lists are paginated. */
  shown?: { count: number; singular: string; plural: string };
}

/**
 * Search box + selects of an admin list. Mobile first: the search takes the full row and the selects share a
 * two-column grid (no horizontal scroll); from md search and selects sit in ONE row (search grows up to 24rem,
 * selects 12rem each, labels above). Hints and the count of loaded rows go below, in caption. Unsupported
 * combinations are made impossible by the `availability` of each select (rules in lib/adminLists.ts), never by an
 * error from the server.
 */
export function AdminListControls({ search, selects, hints = [], shown }: AdminListControlsProps) {
  return (
    <section aria-label="Filtros e ordem" className="space-y-2">
      <div className={cn("space-y-3 md:flex md:flex-wrap md:items-end md:gap-3 md:space-y-0", !search && selects.length === 0 && "hidden")}>
        {search && (
          <SearchInput
            value={search.value}
            onValueChange={search.onChange}
            placeholder={search.placeholder}
            ariaLabel={search.label}
            debounceMs={400}
            className="w-full md:max-w-sm md:flex-1"
          />
        )}
        {selects.length > 0 && (
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 md:flex md:gap-3">
            {selects.map((s) => (
              <div key={s.id} className="min-w-0 md:w-48">
                <Select
                  label={s.label}
                  value={s.value}
                  onValueChange={s.onChange}
                  disabled={s.availability?.disabled}
                  options={s.options.map((o) => ({ ...o, disabled: s.availability?.disabledOptions.includes(o.value) }))}
                />
              </div>
            ))}
          </div>
        )}
      </div>
      {(hints.length > 0 || shown) && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 text-caption text-text-muted">
          <div className="min-w-0 space-y-0.5">
            {hints.map((h) => (
              <p key={h}>{h}</p>
            ))}
          </div>
          {shown && (
            <p className="ml-auto tabular-nums">
              {shown.count} {shown.count === 1 ? shown.singular : shown.plural}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
