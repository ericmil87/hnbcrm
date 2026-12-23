import { Link } from "react-router";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";

export interface StatCardProps {
  icon: React.ElementType;
  label: string;
  /** `null` = carregando. */
  value: string | null;
  colorClass: string;
  /** Linha pequena abaixo do valor (ex.: "de 12 montados"). */
  hint?: string;
  /** Rota de destino: o cartão inteiro vira link. */
  to?: string;
  className?: string;
  /** Celular em grade de 2 colunas: ícone acima do texto (`statCardStacked`). */
  stacked?: boolean;
}

/** Cartão de número do painel: ícone, rótulo e valor em destaque. */
export function StatCard({ icon: Icon, label, value, colorClass, hint, to, className, stacked = false }: StatCardProps) {
  const card = (
    <Card variant={to ? "interactive" : "default"} className={cn(to && "h-full", !to && className)}>
      {/* Celular em 2 colunas (`stacked`): ícone acima do texto, para o rótulo e o valor caberem inteiros. */}
      <div className={stacked ? "flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3" : "flex items-start gap-3"}>
        <div className={cn("h-8 w-8 rounded-lg flex items-center justify-center shrink-0", colorClass)}>
          <Icon size={18} aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-text-secondary truncate">{label}</p>
          {value === null ? (
            <Skeleton className={cn("w-16 mt-0.5", stacked ? "h-7 sm:h-8" : "h-8")} />
          ) : (
            <p className={cn("font-bold tabular-nums text-text-primary", stacked ? "text-xl sm:text-2xl" : "text-2xl")}>{value}</p>
          )}
          {hint && <p className="text-caption text-text-muted tabular-nums truncate">{hint}</p>}
        </div>
      </div>
    </Card>
  );
  if (!to) return card;
  return (
    <Link
      to={to}
      className={cn("block min-w-0 rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base", className)}
    >
      {card}
    </Link>
  );
}
