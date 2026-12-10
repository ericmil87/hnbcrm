import { Link } from "react-router";
import { Radio } from "lucide-react";
import { SectionCard } from "@/components/ui/SectionCard";
import { Spinner } from "@/components/ui/Spinner";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import { OnlineNowList, type OnlineRow } from "./OnlineNowList";

const CARD_LIMIT = 5;

interface OnlineNowCardViewProps {
  rows: ReadonlyArray<OnlineRow> | undefined;
  now: number;
}

export function OnlineNowCardView({ rows, now }: OnlineNowCardViewProps) {
  return (
    <SectionCard
      title="Online agora"
      description="Pessoas vistas nos últimos 3 minutos"
      icon={<Radio size={18} aria-hidden="true" />}
      actions={
        <Link to="/admin/online" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          Ver todos
        </Link>
      }
    >
      {rows === undefined ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-secondary">Ninguém online neste momento.</p>
      ) : (
        <>
          <p className="mb-1 text-sm font-semibold tabular-nums text-text-primary">{rows.length} online</p>
          <OnlineNowList rows={rows} now={now} limit={CARD_LIMIT} />
          {rows.length > CARD_LIMIT && <p className="pt-2 text-caption text-text-muted">e mais {rows.length - CARD_LIMIT}</p>}
        </>
      )}
    </SectionCard>
  );
}

/** Own component and own query: heartbeats re-run it, never the dashboard around it. */
export function OnlineNowCard() {
  const { rows, now } = useOnlineNow();
  return <OnlineNowCardView rows={rows} now={now} />;
}
