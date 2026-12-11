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
}

/**
 * Search box + selects of an admin list. Mobile first: the search takes the full row and the selects share a
 * two-column grid (no horizontal scroll); from md they sit in one row. Unsupported combinations are made impossible
 * by the `availability` of each select (rules in lib/adminLists.ts), never by an error from the server.
 */
export function AdminListControls({ search, selects, hints = [] }: AdminListControlsProps) {
  return (
    <section aria-label="Filtros e ordem" className="space-y-3">
      {search && (
        <SearchInput
          value={search.value}
          onValueChange={search.onChange}
          placeholder={search.placeholder}
          ariaLabel={search.label}
          debounceMs={400}
          className="w-full md:max-w-md"
        />
      )}
      {selects.length > 0 && (
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 md:flex md:flex-wrap md:items-end">
          {selects.map((s) => (
            <div key={s.id} className="min-w-0 md:w-56">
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
      {hints.length > 0 && (
        <div className="space-y-0.5 text-caption text-text-muted">
          {hints.map((h) => (
            <p key={h}>{h}</p>
          ))}
        </div>
      )}
    </section>
  );
}
