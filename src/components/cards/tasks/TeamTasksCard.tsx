import { useId, useState } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Bot } from "lucide-react";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { Button } from "@/components/ui/Button";
import { formatLocale } from "@/i18n/formatLocale";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { tasksListPath } from "@/lib/taskReportView";
import type { SmartFilter } from "@/lib/tasksFilters";
import { cn } from "@/lib/utils";
import { api } from "../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../convex/lib/orgLabels";
import { taskStatusOf, type TeamTasks } from "./taskData";

/** Até 8 linhas; o resto abre em "Mostrar todos". */
const SHOWN = 8;
const GRID = "grid grid-cols-[minmax(0,1fr)_3.5rem_4.25rem_3rem] items-center gap-1";
const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

export function TeamTasksCard({ organizationId, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.taskReports.getTeam, { organizationId, now });
  return <TeamTasksView status={taskStatusOf(result)} data={result.data} labels={labels} onRetry={result.retry} />;
}

export interface TeamTasksViewProps {
  status: CardStatus;
  data?: TeamTasks;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

type Counts = TeamTasks["totals"];
interface Line {
  key: string;
  name: string;
  /** Lido junto do nome por quem ouve a tela. */
  note?: string;
  ai?: boolean;
  counts: Counts;
  /** O filtro da tela de Tarefas para cada número; sem ele, o número não é link. */
  href: (column: "open" | "overdue" | "dueToday") => string | undefined;
  strong?: boolean;
}

const SMART: Record<"open" | "overdue" | "dueToday", SmartFilter> = { open: "all", overdue: "overdue", dueToday: "today" };

/** As linhas na ordem do cartão: o que está sem responsável primeiro (é o que pede ação), depois todo mundo em ordem alfabética. */
export function teamTaskLines(data: TeamTasks): Line[] {
  const lines: Line[] = [];
  if (data.unassigned.open > 0) {
    lines.push({
      key: "none",
      name: t`Sem responsável`,
      counts: data.unassigned,
      // A tela de Tarefas só filtra "sem responsável" inteiro: as atrasadas e as de hoje delas ficam sem lista própria.
      href: (column) => (column === "open" ? tasksListPath({ smart: "unassigned" }) : undefined),
      strong: true,
    });
  }
  for (const row of data.rows) {
    lines.push({
      key: row.memberId,
      name: row.name,
      note: row.removed ? t`saiu da equipe` : row.type === "ai" ? t`agente de IA` : undefined,
      ai: row.type === "ai",
      counts: row,
      href: (column) => tasksListPath({ smart: SMART[column], assigneeId: row.memberId }),
    });
  }
  return lines;
}

export function TeamTasksView({ status, data, labels, onRetry }: TeamTasksViewProps) {
  const { title, definition } = cardCopy("tasks_team", labels);
  const [all, setAll] = useState(false);
  const listId = useId();
  const lines = data ? teamTaskLines(data) : [];
  const cut = data ? data.truncated.due || data.truncated.open || data.truncated.people : false;
  const notice = data && cutText(data.truncated);
  const median = data?.median;
  const medianOpen = median ? formatDecimal(median.open) : "";
  const medianOverdue = median ? formatDecimal(median.overdue) : "";
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={status === "ready" && data?.totals.open === 0 ? "empty" : status}
      emptyText={t`Nenhuma tarefa aberta na conta. As tarefas criadas para a equipe e para a IA aparecem aqui.`}
      truncated={cut}
      truncatedText={notice}
      onRetry={onRetry}
    >
      {data && (
        <div>
          <div className={cn(GRID, "pb-1 text-xs text-text-muted")} aria-hidden="true">
            <span />
            <span className="text-right">
              <Trans>Abertas</Trans>
            </span>
            <span className="text-right">
              <Trans>Atrasadas</Trans>
            </span>
            <span className="text-right">
              <Trans>Hoje</Trans>
            </span>
          </div>
          <ul id={listId} className="divide-y divide-border" aria-label={title}>
            {(all ? lines : lines.slice(0, SHOWN)).map((line) => (
              <Row key={line.key} line={line} />
            ))}
          </ul>
          {lines.length > SHOWN && (
            <Button variant="ghost" className="mt-1 min-h-11 w-full" aria-expanded={all} aria-controls={listId} onClick={() => setAll((v) => !v)}>
              {all ? <Trans>Mostrar menos</Trans> : <Trans>Mostrar todos</Trans>}
            </Button>
          )}
          <div className="border-t border-border-strong">
            <Row
              as="div"
              line={{
                key: "total",
                name: t`Total da conta`,
                counts: data.totals,
                href: (column) => tasksListPath({ smart: SMART[column] }),
                strong: true,
              }}
              capped={{ open: data.truncated.due || data.truncated.open, overdue: data.truncated.due, dueToday: data.truncated.due }}
            />
          </div>
          {median && (
            <p className="mt-2 text-xs text-text-muted tabular-nums">
              <Trans>
                Na mediana, cada pessoa tem {medianOpen} abertas e {medianOverdue} atrasadas. Os agentes de IA não entram nessa conta.
              </Trans>
            </p>
          )}
        </div>
      )}
    </CardFrame>
  );
}

/** A mediana de um número par de pessoas pode cair no meio ("2,5"). */
const formatDecimal = (n: number): string => new Intl.NumberFormat(formatLocale(), { maximumFractionDigits: 1 }).format(n);

function cutText(cut: TeamTasks["truncated"]): string | undefined {
  const parts = [
    cut.due && t`Há mais tarefas vencidas do que dá para contar de uma vez: entram as mais recentes.`,
    cut.open && t`Há mais tarefas abertas do que dá para contar de uma vez.`,
    cut.people && t`Parte das tarefas é de alguém que não coube na lista: elas estão só no total.`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function Row({ line, as: Tag = "li", capped }: { line: Line; as?: "li" | "div"; capped?: Record<"open" | "overdue" | "dueToday", boolean> }) {
  const cell = (column: "open" | "overdue" | "dueToday", label: string) => {
    const value = line.counts[column];
    const text = formatCappedCount(value, capped?.[column] ?? false);
    const href = value > 0 ? line.href(column) : undefined;
    const tone = value === 0 ? "text-text-muted" : column === "overdue" ? "font-semibold text-semantic-error" : "font-semibold text-text-primary";
    const name = line.name;
    const className = cn("flex min-h-11 items-center justify-end rounded-field px-1 text-sm tabular-nums", tone);
    return href ? (
      <Link to={href} aria-label={`${name}: ${text} ${label}`} className={cn(className, "underline decoration-border-strong underline-offset-4 hover:decoration-brand-500", focusRing)}>
        {text}
      </Link>
    ) : (
      <span className={className}>
        <span aria-hidden="true">{text}</span>
        <span className="sr-only">{`${text} ${label}`}</span>
      </span>
    );
  };
  return (
    <Tag className={cn(GRID, "min-h-[52px]")}>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          {line.ai && <Bot size={16} className="shrink-0 text-ai-500" aria-hidden="true" />}
          <span className={cn("truncate text-sm text-text-primary", line.strong && "font-semibold")}>{line.name}</span>
        </span>
        {line.note && <span className="truncate text-xs text-text-muted">{line.note}</span>}
      </span>
      {cell("open", t`abertas`)}
      {cell("overdue", t`atrasadas`)}
      {cell("dueToday", t`com prazo hoje`)}
    </Tag>
  );
}
