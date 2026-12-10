import { Radio } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import { AdminLoading } from "./adminUi";
import { OnlineNowList, type OnlineRow } from "./OnlineNowList";

const MAX_ROWS = 100;

interface AdminOnlineViewProps {
  rows: ReadonlyArray<OnlineRow> | undefined;
  now: number;
}

export function AdminOnlineView({ rows, now }: AdminOnlineViewProps) {
  return (
    <div className="space-y-6">
      <PageHeader title="Online agora" subtitle="Pessoas vistas nos últimos 3 minutos; atualiza sozinho" />
      {rows === undefined ? (
        <AdminLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={Radio} title="Ninguém online" description="Quando alguém abrir o app, aparece aqui em até um minuto." />
      ) : (
        <section aria-label="Pessoas online" className="rounded-card border border-border bg-surface-raised px-4">
          <OnlineNowList rows={rows} now={now} />
          {rows.length >= MAX_ROWS && <p className="pb-3 text-caption text-text-muted">Mostrando as {MAX_ROWS} mais recentes.</p>}
        </section>
      )}
    </div>
  );
}

export function AdminOnlinePage() {
  usePageTitle("Administração · Online agora");
  const { rows, now } = useOnlineNow();
  return <AdminOnlineView rows={rows} now={now} />;
}
