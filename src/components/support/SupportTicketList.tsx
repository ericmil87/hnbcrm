import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { LifeBuoy, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";
import { formatRelative } from "@/lib/format";
import { unreadAriaLabel } from "@/lib/supportUi";
import { SupportStatusBadge } from "./SupportStatusBadge";
import type { SupportTicketView } from "./types";

export type SupportScope = "mine" | "org";

interface SupportTicketListProps {
  tickets: readonly SupportTicketView[];
  loading: boolean;
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  /** Só admin da organização vê o seletor "Meus / Da empresa". */
  canSeeOrg: boolean;
  scope: SupportScope;
  onScopeChange: (scope: SupportScope) => void;
  canLoadMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

const SCOPE_OPTIONS = defineCopy(() => [
  { value: "mine", label: tr`Meus` },
  { value: "org", label: tr`Da empresa` },
] as const);

/** Lista de chamados (apresentacional): carregando, vazia e com dados. */
export function SupportTicketList({
  tickets,
  loading,
  now,
  selectedId,
  onSelect,
  onNew,
  canSeeOrg,
  scope,
  onScopeChange,
  canLoadMore,
  loadingMore,
  onLoadMore,
}: SupportTicketListProps) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {canSeeOrg ? (
          <SegmentedControl ariaLabel={tr`Quais chamados mostrar`} options={[...SCOPE_OPTIONS]} value={scope} onValueChange={(v) => onScopeChange(v as SupportScope)} />
        ) : (
          <span />
        )}
        <Button size="md" onClick={onNew}>
          <Plus size={16} aria-hidden="true" />
          <Trans>Abrir chamado</Trans>
        </Button>
      </div>

      {loading ? (
        <div className="space-y-2" role="status" aria-label={tr`Carregando chamados…`}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={`sk:${i}`} variant="card" className="h-20" />
          ))}
        </div>
      ) : tickets.length === 0 ? (
        <EmptyState
          icon={LifeBuoy}
          title={scope === "org" ? tr`Nenhum chamado na empresa` : tr`Você ainda não abriu chamados`}
          description={tr`Precisando de ajuda, abra um chamado e acompanhe a resposta do suporte por aqui.`}
          action={{ label: tr`Abrir chamado`, onClick: onNew }}
        />
      ) : (
        <ul className="space-y-2">
          {tickets.map((t) => {
            const unread = t.isMine && t.unreadByCustomer > 0;
            const criador = t.createdByName;
            return (
              <li key={`ticket:${t._id}`}>
                <button
                  type="button"
                  onClick={() => onSelect(t._id)}
                  aria-current={selectedId === t._id ? "true" : undefined}
                  className={cn(
                    "flex min-h-11 w-full flex-col gap-1 rounded-card border bg-surface-raised p-3 text-left transition-colors hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                    selectedId === t._id ? "border-brand-500 bg-brand-500/10" : "border-border",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="text-caption font-semibold text-text-muted tabular-nums">#{t.number}</span>
                    <SupportStatusBadge status={t.status} />
                    {unread && (
                      <span role="img" aria-label={unreadAriaLabel(t.unreadByCustomer)} className="h-2.5 w-2.5 rounded-full bg-badge-unread" />
                    )}
                    <span className="ml-auto shrink-0 text-caption text-text-muted">{formatRelative(t.lastMessageAt, now)}</span>
                  </span>
                  <span className={cn("truncate text-sm text-text-primary", unread ? "font-semibold" : "font-medium")}>{t.subject}</span>
                  <span className="truncate text-caption text-text-secondary">{t.lastMessagePreview}</span>
                  {scope === "org" && !t.isMine && <span className="text-caption text-text-muted"><Trans>Aberto por {criador}</Trans></span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {canLoadMore && onLoadMore && (
        <div className="flex justify-center">
          <Button variant="secondary" size="md" onClick={onLoadMore} loading={loadingMore}>
            <Trans>Carregar mais</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}
