import { useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight, Info } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatFullDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CardDataState } from "./registry";

export interface CardFrameProps extends Partial<CardDataState> {
  title: string;
  /** Texto do "i": o que o número conta. */
  definition: string;
  subtitle?: string;
  children?: ReactNode;
  emptyText?: string;
  /** Explica o corte quando o aviso genérico não basta ("Contamos os 2.000 leads mais recentes"). */
  truncatedText?: string;
  /** Frase do servidor que recusou a leitura: no estado de erro, no lugar da genérica e sem "Tentar de novo". */
  refusal?: string | null;
  /** Botão "Tentar de novo" do estado de erro. */
  onRetry?: () => void;
  /** Destino da lista que o número conta; sem lista que bata com o número, não passe. */
  listHref?: string;
  className?: string;
}

/** Moldura comum dos cartões do Painel, dos Relatórios e da ficha. */
export function CardFrame({
  title,
  definition,
  subtitle,
  children,
  status = "ready",
  emptyText,
  truncated = false,
  truncatedText,
  measuredSince,
  refusal,
  onRetry,
  listHref,
  className,
}: CardFrameProps) {
  const titleId = useId();
  const infoId = useId();
  const infoRef = useRef<HTMLButtonElement>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const since = measuredSince ? formatFullDate(measuredSince) : null;
  // Os avisos valem também no vazio: "nada" pode ser só "ainda não medido".
  const notes = status === "ready" || status === "empty";
  const link = status === "ready" ? listHref : undefined;

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={status === "loading" || undefined}
      className={cn("flex h-full min-w-0 flex-col rounded-card border border-border bg-surface-raised p-3 md:p-5", className)}
    >
      <header className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={titleId} className="break-words text-base font-semibold text-text-primary">
            {title}
          </h2>
          {subtitle && <p className="mt-0.5 text-xs text-text-muted">{subtitle}</p>}
        </div>
        <button
          ref={infoRef}
          type="button"
          aria-label={t`O que este cartão conta`}
          aria-expanded={infoOpen}
          aria-controls={infoOpen ? infoId : undefined}
          onClick={() => setInfoOpen((open) => !open)}
          className="-m-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <Info size={18} aria-hidden="true" />
        </button>
        <Popover
          id={infoId}
          open={infoOpen}
          onOpenChange={setInfoOpen}
          anchor={infoRef}
          align="end"
          trapEscape={false}
          role="note"
          className="w-64 max-w-[calc(100vw-2rem)] p-3 text-sm text-text-secondary"
        >
          {definition}
        </Popover>
      </header>

      <div className="min-w-0 flex-1">
        {status === "loading" && <Skeleton variant="card" className="h-24" />}
        {status === "empty" && (
          <p className="py-4 text-sm text-text-muted">{emptyText ?? t`Sem movimento neste período. Tente um período maior.`}</p>
        )}
        {status === "forbidden" && (
          <p className="py-4 text-sm text-text-muted">
            <Trans>Você não tem permissão para ver este número.</Trans>
          </p>
        )}
        {status === "error" && (
          <div role="alert" className="py-2">
            <p className="mb-2 text-sm text-text-muted">
              {refusal ?? <Trans>Não foi possível carregar este cartão.</Trans>}
            </p>
            {onRetry && !refusal && (
              <Button variant="secondary" size="sm" className="min-h-[44px]" onClick={onRetry}>
                <Trans>Tentar de novo</Trans>
              </Button>
            )}
          </div>
        )}
        {status === "ready" && children}
      </div>

      {notes && (truncated || since || link) && (
        <footer className="mt-3 flex flex-col gap-1 text-xs text-text-muted">
          {truncated && <p>{truncatedText ?? t`Há mais registros do que dá para contar de uma vez: os números contam só uma parte.`}</p>}
          {since && (
            <p className="tabular-nums">
              <Trans>Medido desde {since}</Trans>
            </p>
          )}
          {link && (
            <Link
              to={link}
              className="inline-flex min-h-[44px] items-center gap-1 self-start rounded-field text-sm font-medium text-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Trans>Ver lista</Trans>
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          )}
        </footer>
      )}
    </section>
  );
}
