import { useId, type ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { Trans } from "@lingui/react/macro";
import { ChevronRight } from "lucide-react";
import type { CardStatus } from "@/components/cards/registry";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";

const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Número dentro de uma frase (Painel e ficha) que abre a lista. No celular o alvo chega a 44 px por cima e por baixo, sem afastar as linhas. */
export function SummaryLink({ to, state, children }: { to: string; state?: LinkProps["state"]; children?: ReactNode }) {
  return (
    <Link
      to={to}
      state={state}
      className={cn(
        "rounded-sm py-3 font-semibold text-text-primary underline decoration-border-strong decoration-2 underline-offset-4 hover:decoration-brand-500 md:py-0",
        focusRing,
      )}
    >
      {children}
    </Link>
  );
}

export interface SummaryBlockProps {
  /** Nome da região para quem ouve a tela. */
  title: string;
  status: CardStatus;
  onRetry?: () => void;
  notice?: string;
  children?: ReactNode;
}

/** A frase do dia: sem moldura, é a abertura da tela. */
export function SummaryBlock({ title, status, onRetry, notice, children }: SummaryBlockProps) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} aria-busy={status === "loading" || undefined} className="max-w-3xl py-1">
      <h2 id={titleId} className="sr-only">
        {title}
      </h2>
      {status === "loading" && (
        <div className="space-y-3">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-2/3" />
        </div>
      )}
      {status === "forbidden" && (
        <p className="text-sm text-text-muted">
          <Trans>Você não tem permissão para ver este número.</Trans>
        </p>
      )}
      {status === "error" && (
        <div role="alert">
          <p className="mb-2 text-sm text-text-muted">
            <Trans>Não foi possível carregar o resumo.</Trans>
          </p>
          {onRetry && (
            <Button variant="secondary" size="sm" className="min-h-[44px]" onClick={onRetry}>
              <Trans>Tentar de novo</Trans>
            </Button>
          )}
        </div>
      )}
      {status === "ready" && (
        <>
          <p className="text-lg leading-8 text-text-primary tabular-nums md:text-xl md:leading-8">{children}</p>
          {notice && <p className="mt-2 text-xs text-text-muted">{notice}</p>}
        </>
      )}
    </section>
  );
}

export interface QueueRow {
  key: string;
  /** Já formatado ("245+"). */
  value: string;
  zero: boolean;
  label: string;
  hint?: string;
  /** Sem lista que bata com o número, a linha não é link. */
  href?: string;
}

/** Filas com número, nome e destino. Zero fica apagado, nunca some: mantém o alinhamento. */
export function QueueRows({ rows }: { rows: readonly QueueRow[] }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => {
        const content = (
          <>
            <span className={cn("min-w-12 shrink-0 text-lg font-bold tabular-nums", row.zero ? "text-text-muted" : "text-text-primary")}>
              {row.value}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block text-sm", row.zero ? "text-text-secondary" : "text-text-primary")}>{row.label}</span>
              {row.hint && <span className="block text-xs text-text-muted tabular-nums">{row.hint}</span>}
            </span>
          </>
        );
        const className = "flex min-h-[52px] items-center gap-2 py-1.5";
        return (
          <li key={row.key}>
            {row.href ? (
              <Link to={row.href} className={cn(className, "-mx-2 rounded-field px-2 hover:bg-surface-overlay", focusRing)}>
                {content}
                <ChevronRight size={18} className="shrink-0 text-text-muted" aria-hidden="true" />
              </Link>
            ) : (
              <div className={className}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Quadradinho de cor com nome: a cor nunca é a única pista. */
export function LegendItem({ className, children }: { className: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5 text-xs text-text-secondary">
      <span className={cn("h-2 w-2 shrink-0 rounded-sm", className)} aria-hidden="true" />
      {children}
    </li>
  );
}

/** A mediana da equipe existe, mas a conta não coube na leitura: diferente de "poucas pessoas", que não diz nada. */
export function NoComparison() {
  return (
    <p className="mt-2 text-xs text-text-muted">
      <Trans>Não foi possível comparar com a equipe agora.</Trans>
    </p>
  );
}
