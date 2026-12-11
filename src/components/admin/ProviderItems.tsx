import { Copy } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/format";
import { liveItemLabel, liveItemSummary, type LiveItem } from "@/lib/adminVip";
import { ADMIN_TIME_ZONE } from "./adminUi";

/** Provider id in a monospace, selectable line with a copy button (platform admin only: never shown to customers). */
export function CopyableId({ id, label }: { id: string; label: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      toast.success("Id copiado");
    } catch {
      toast.error("Não foi possível copiar. Selecione o texto e copie.");
    }
  };
  return (
    <span className="flex min-w-0 items-center gap-1">
      <code className="min-w-0 select-all break-all rounded-field bg-surface-sunken px-2 py-1 font-mono text-caption text-text-primary">{id}</code>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copiar ${label}`}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-overlay hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 coarse:h-11 coarse:w-11"
      >
        <Copy size={16} aria-hidden="true" />
      </button>
    </span>
  );
}

/** Every item the admin has to cancel by hand at the provider: kind, plan/cycle/value, since when and the id. */
export function ProviderItemsList({ items }: { items: ReadonlyArray<LiveItem> }) {
  return (
    <ul className="space-y-3">
      {items.map((it, i) => {
        const label = liveItemLabel(it.kind);
        const summary = liveItemSummary(it);
        return (
          <li key={`${it.kind}:${it.providerId ?? i}`} className="space-y-1 rounded-field border border-border bg-surface-raised p-2.5 text-sm">
            <p className="font-medium text-text-primary">{label}</p>
            {summary && <p className="tabular-nums text-text-secondary">{summary}</p>}
            {it.since !== null && <p className="text-caption text-text-muted">desde {formatDate(it.since, { timeZone: ADMIN_TIME_ZONE })}</p>}
            {it.providerId ? (
              <div>
                <p className="text-caption text-text-muted">Id no Asaas</p>
                <CopyableId id={it.providerId} label={`id: ${label}`} />
              </div>
            ) : (
              <p className="text-caption text-text-muted">Sem id no Asaas (procure pelo cliente e pelo valor).</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
