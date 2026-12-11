import { Building2, MapPin } from "lucide-react";
import { formatDateTime, formatRelative } from "@/lib/format";
import { personLines, presenceAreaLabel } from "@/lib/adminLabels";
import { ADMIN_TIME_ZONE } from "./adminUi";

export interface OnlineRow {
  userId: string;
  name: string | null;
  email: string | null;
  organizationId: string | null;
  organizationName: string | null;
  area: string;
  lastSeenAt: number;
}

interface OnlineNowListProps {
  rows: ReadonlyArray<OnlineRow>;
  now: number;
  /** Show only the first `limit` rows (the overview card). */
  limit?: number;
  /** "Estiveram online": reads "visto há X" and adds the absolute date and time on a second line. */
  seen?: boolean;
}

/** Presentational list of who is online: name, e-mail, company, area and "há X min". */
export function OnlineNowList({ rows, now, limit, seen = false }: OnlineNowListProps) {
  const lines = (r: OnlineRow) => personLines(r);
  const shown = limit ? rows.slice(0, limit) : rows;
  return (
    <ul className="divide-y divide-border-subtle">
      {shown.map((r) => (
        <li key={r.userId} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-text-primary">{lines(r).primary ?? "Sem nome"}</p>
            {lines(r).secondary && <p className="truncate text-caption text-text-muted">{lines(r).secondary}</p>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-secondary sm:justify-end">
            <span className="inline-flex min-w-0 items-center gap-1">
              <Building2 size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{r.organizationName ?? "Sem empresa"}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <MapPin size={14} className="shrink-0" aria-hidden="true" />
              {presenceAreaLabel(r.area)}
            </span>
            {seen ? (
              <span className="tabular-nums text-text-muted sm:text-right">
                <span className="block">visto {formatRelative(r.lastSeenAt, now)}</span>
                <span className="block text-caption">{formatDateTime(r.lastSeenAt, { timeZone: ADMIN_TIME_ZONE })}</span>
              </span>
            ) : (
              <span className="tabular-nums text-text-muted">{formatRelative(r.lastSeenAt, now)}</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
