import { Link } from "react-router";
import { LifeBuoy } from "lucide-react";
import { SectionCard } from "@/components/ui/SectionCard";
import { Spinner } from "@/components/ui/Spinner";
import { useSupportInboxCounts } from "@/hooks/useSupportInboxCounts";

export interface InboxCounts {
  open: number;
  waitingCustomer: number;
  unansweredSince: number | null;
  capped: boolean;
}

const cap = (n: number, capped: boolean) => (capped ? `${n}+` : String(n));

export function SupportInboxCardView({ counts }: { counts: InboxCounts | undefined }) {
  return (
    <SectionCard
      title="Suporte"
      description="Chamados dos clientes"
      icon={<LifeBuoy size={18} aria-hidden="true" />}
      actions={
        <Link to="/admin/suporte" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-500 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          Abrir caixa de entrada
        </Link>
      }
    >
      {counts === undefined ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : (
        <dl className="grid grid-cols-3 gap-3">
          {[
            { label: "Abertos", value: counts.open },
            { label: "Aguardando cliente", value: counts.waitingCustomer },
            { label: "Sem resposta há mais de 24 h", value: counts.unansweredSince },
          ].map((it) => (
            <div key={it.label}>
              <dt className="text-caption text-text-muted">{it.label}</dt>
              <dd className="text-2xl font-bold tabular-nums text-text-primary">{it.value === null ? "—" : cap(it.value, counts.capped)}</dd>
            </div>
          ))}
        </dl>
      )}
    </SectionCard>
  );
}

/** Own component and own query (`inboxCounts`), so it never re-renders the dashboard around it. */
export function SupportInboxCard() {
  return <SupportInboxCardView counts={useSupportInboxCounts()} />;
}
