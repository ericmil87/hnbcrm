import { Link } from "react-router";
import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { Skeleton } from "@/components/ui/Skeleton";
import { plotLine, pointsAttr } from "@/lib/adminChartScale";
import { cn } from "@/lib/utils";
import { SLOT_STROKE } from "./chartColors";
import type { ChartSlot } from "./chartColors";

export interface KpiDelta {
  /** Already built ("+12% vs. período anterior"). */
  text: string;
  tone: "good" | "bad" | "neutral";
  /** Which way the number moved; picks the icon (default `flat`). The tone says whether that is good news. */
  direction?: "up" | "down" | "flat";
}

interface AdminKpiTileProps {
  label: string;
  /** Already formatted. Ignored while `loading`. */
  value?: string;
  delta?: KpiDelta | null;
  hint?: string;
  /** Tiny trend line (oldest first). Decorative: the value and the delta carry the meaning. */
  sparkline?: ReadonlyArray<number>;
  sparklineSlot?: ChartSlot;
  /** Skeleton variant (keeps the tile height, no layout jump). */
  loading?: boolean;
  /** Drill down: a button. */
  onClick?: () => void;
  /** Drill down: a link (wins over `onClick`). */
  to?: string;
  className?: string;
}

const DELTA_TONE = { good: "text-semantic-success", bad: "text-semantic-error", neutral: "text-text-muted" } as const;
const DELTA_SR = { good: "Melhora: ", bad: "Piora: ", neutral: "" } as const;
const DELTA_ICON = { up: TrendingUp, down: TrendingDown, flat: Minus } as const;
const SPARK_W = 88;
const SPARK_H = 28;

function Sparkline({ values, slot }: { values: ReadonlyArray<number>; slot: ChartSlot }) {
  const max = Math.max(0, ...values);
  const pts = plotLine(values, { x: 2, y: 3, width: SPARK_W - 4, height: SPARK_H - 6 }, max);
  if (pts.length < 2 || max <= 0) return null;
  return (
    <svg width={SPARK_W} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden="true" focusable="false" className="shrink-0">
      <polyline points={pointsAttr(pts)} fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" className={SLOT_STROKE[slot]} />
      <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r="3" className={cn("fill-surface-raised", SLOT_STROKE[slot])} strokeWidth="2" />
    </svg>
  );
}

/** KPI tile: label, big value, optional delta (icon + text, never color alone), hint, sparkline and drill-down. */
export function AdminKpiTile({ label, value, delta, hint, sparkline, sparklineSlot = 1, loading = false, onClick, to, className }: AdminKpiTileProps) {
  const body = loading ? (
    <div aria-busy="true" role="status" aria-label={`${label}: carregando…`}>
      <Skeleton className="h-3 w-24" />
      <Skeleton className="mt-2 h-7 w-20" />
      <Skeleton className="mt-2 h-3 w-32" />
    </div>
  ) : (
    <>
      <p className="text-caption text-text-muted">{label}</p>
      <div className="mt-1 flex items-end justify-between gap-3">
        <p className="min-w-0 break-words text-2xl font-bold tabular-nums text-text-primary">{value}</p>
        {sparkline && sparkline.length > 1 && <Sparkline values={sparkline} slot={sparklineSlot} />}
      </div>
      {delta && (
        <p className={cn("mt-1 flex items-center gap-1 text-caption", DELTA_TONE[delta.tone])}>
          {(() => {
            const Icon = DELTA_ICON[delta.direction ?? "flat"];
            return <Icon size={14} aria-hidden="true" className="shrink-0" />;
          })()}
          <span>
            <span className="sr-only">{DELTA_SR[delta.tone]}</span>
            {delta.text}
          </span>
        </p>
      )}
      {hint && <p className="mt-0.5 text-caption text-text-muted">{hint}</p>}
    </>
  );

  const base = "block w-full rounded-card border border-border bg-surface-raised p-4 text-left";
  const interactive = "min-h-11 hover:border-border-strong hover:shadow-card-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base motion-safe:transition-colors";
  if (!loading && to) {
    return (
      <Link to={to} className={cn(base, interactive, className)}>
        {body}
      </Link>
    );
  }
  if (!loading && onClick) {
    return (
      <button type="button" onClick={onClick} className={cn(base, interactive, className)}>
        {body}
      </button>
    );
  }
  return <div className={cn(base, className)}>{body}</div>;
}
