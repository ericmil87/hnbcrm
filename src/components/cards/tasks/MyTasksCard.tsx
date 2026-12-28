import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation } from "convex/react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Check, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery, useCardReread } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { Badge } from "@/components/ui/Badge";
import { buttonClassName } from "@/components/ui/Button";
import { usePermissions } from "@/hooks/usePermissions";
import { track } from "@/lib/analytics";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { mutationErrorMessage } from "@/lib/errors";
import { formatDueRelative, formatTime } from "@/lib/format";
import { taskPath, tasksListPath } from "@/lib/taskReportView";
import { cn } from "@/lib/utils";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { ResolvedLabels } from "../../../../convex/lib/orgLabels";
import { taskStatusOf, type MyTasks } from "./taskData";

/** Espera depois da última conclusão antes de reler os vizinhos: várias seguidas viram uma releitura só. */
export const NEIGHBORS_REREAD_MS = 1500;

const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

export function MyTasksCard({ organizationId, labels }: CardProps) {
  const { now } = useCardData();
  const { can } = usePermissions(organizationId);
  const result = useCardQuery(api.taskReports.getMine, { organizationId, now });
  const completeTask = useMutation(api.tasks.completeTask);
  const reread = useCardReread();
  // Depois de concluir, a leitura é refeita: até ela chegar, vale a anterior sem as linhas concluídas.
  const kept = useRef<MyTasks | undefined>(undefined);
  if (result.data) kept.current = result.data;
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const data = result.data ?? (result.status === "loading" ? kept.current : undefined);

  // Vizinhos que contam a mesma tarefa, relidos em segundo plano e só se a página já os leu. "Tarefas da equipe"
  // sempre; a foto da equipe ("Precisa de você") e a ficha ("Também com você") só contam tarefa ATRASADA e são
  // leituras caras, então só quando alguma das concluídas estava atrasada.
  const neighbors = useRef<{ timer: ReturnType<typeof setTimeout> | null; overdue: boolean }>({ timer: null, overdue: false });
  const latest = useRef({ organizationId, now, reread });
  latest.current = { organizationId, now, reread };
  useEffect(() => {
    const pending = neighbors.current;
    return () => {
      if (pending.timer) clearTimeout(pending.timer);
    };
  }, []);
  const rereadNeighbors = (wasOverdue: boolean) => {
    const pending = neighbors.current;
    pending.overdue = pending.overdue || wasOverdue;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      const { organizationId: org, now: at, reread: run } = latest.current;
      const overdue = pending.overdue;
      pending.timer = null;
      pending.overdue = false;
      run(api.taskReports.getTeam, { organizationId: org, now: at });
      if (!overdue) return;
      run(api.team.getTeamSnapshot, { organizationId: org, now: at });
      const me = kept.current?.memberId;
      if (me) run(api.team.getMemberSnapshot, { organizationId: org, memberId: me, now: at, withMedian: true });
    }, NEIGHBORS_REREAD_MS);
  };

  const complete = async (taskId: Id<"tasks">) => {
    const wasOverdue = kept.current?.items.find((item) => item.taskId === taskId)?.bucket === "overdue";
    setBusy((ids) => new Set(ids).add(taskId));
    try {
      await completeTask({ taskId });
      track("task_completed");
      toast.success(t`Tarefa concluída`);
      setDone((ids) => new Set(ids).add(taskId));
      result.retry();
      rereadNeighbors(wasOverdue);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível concluir a tarefa.`));
    } finally {
      setBusy((ids) => {
        const next = new Set(ids);
        next.delete(taskId);
        return next;
      });
    }
  };

  return (
    <MyTasksView
      status={data ? "ready" : taskStatusOf(result)}
      data={data}
      hidden={done}
      busy={busy}
      onComplete={can("tasks", "edit_own") ? (taskId) => void complete(taskId) : undefined}
      labels={labels}
      onRetry={result.retry}
    />
  );
}

export interface MyTasksViewProps {
  status: CardStatus;
  data?: MyTasks;
  /** Tarefas concluídas nesta tela, à espera da releitura: a linha some já. */
  hidden?: ReadonlySet<string>;
  /** Tarefas com a conclusão em curso. */
  busy?: ReadonlySet<string>;
  /** Ausente = quem vê não pode concluir. */
  onComplete?: (taskId: Id<"tasks">) => void;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

type Item = MyTasks["items"][number];

export function MyTasksView({ status, data, hidden, busy, onComplete, labels, onRetry }: MyTasksViewProps) {
  const { title, definition } = cardCopy("tasks_mine", labels);
  const items = (data?.items ?? []).filter((item) => !hidden?.has(item.taskId));
  const section = (bucket: Item["bucket"]) => items.filter((item) => item.bucket === bucket);
  const sections: { key: Item["bucket"]; label: string; items: Item[] }[] = [
    { key: "overdue", label: t`Atrasadas`, items: section("overdue") },
    { key: "today", label: t`Ainda hoje`, items: section("today") },
    { key: "upcoming", label: t`Próximas`, items: section("upcoming") },
  ];
  const mine = data?.memberId ?? null;
  const count = (n: number) => formatCappedCount(n, data?.truncated ?? false);
  const noDueDate = data?.counts.noDueDate ?? 0;
  const noDueDateText = count(noDueDate);
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={status === "ready" && data?.counts.open === 0 ? "empty" : status}
      emptyText={t`Nenhuma tarefa aberta com você. Quando alguém lhe passar uma, ela aparece aqui.`}
      truncated={data?.truncated}
      truncatedText={t`Há mais tarefas do que dá para contar de uma vez: os números contam só uma parte.`}
      onRetry={onRetry}
    >
      {data && (
        <div className="space-y-3">
          <nav aria-label={t`Abrir minhas tarefas`} className="grid grid-cols-3 gap-2">
            <Shortcut to={tasksListPath({ smart: "overdue", assigneeId: mine })} value={count(data.counts.overdue)} label={t`Atrasadas`} alert={data.counts.overdue > 0} />
            <Shortcut to={tasksListPath({ smart: "today", assigneeId: mine })} value={count(data.counts.dueToday)} label={t`Para hoje`} />
            <Shortcut to={tasksListPath({ assigneeId: mine })} value={count(data.counts.open)} label={t`Abertas`} />
          </nav>
          {sections.map(
            (s) =>
              s.items.length > 0 && (
                <div key={s.key}>
                  <h3 className={cn("text-xs font-semibold", s.key === "overdue" ? "text-semantic-error" : "text-text-muted")}>{s.label}</h3>
                  <ul className="divide-y divide-border">
                    {s.items.map((item) => (
                      <TaskRow key={item.taskId} item={item} now={data.now} timeZone={data.timeZone} busy={busy?.has(item.taskId) ?? false} onComplete={onComplete} />
                    ))}
                  </ul>
                </div>
              ),
          )}
          {items.length === 0 && (
            <p className="text-sm text-text-muted">
              <Trans>Nenhuma tarefa com prazo por aqui.</Trans>
            </p>
          )}
          {noDueDate > 0 && (
            <p className="text-xs text-text-muted tabular-nums">
              {noDueDate === 1 ? <Trans>Mais {noDueDateText} tarefa sem prazo.</Trans> : <Trans>Mais {noDueDateText} tarefas sem prazo.</Trans>}
            </p>
          )}
          <Link to={tasksListPath({ assigneeId: mine })} className={buttonClassName("ghost", "md", "min-h-11 w-full")}>
            <Trans>Ver todas as minhas tarefas</Trans>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </div>
      )}
    </CardFrame>
  );
}

function Shortcut({ to, value, label, alert = false }: { to: string; value: string; label: string; alert?: boolean }) {
  return (
    <Link to={to} className={cn("flex min-h-[52px] flex-col justify-center rounded-field bg-surface-overlay px-3 py-1.5 hover:bg-surface-sunken", focusRing)}>
      <span className={cn("text-lg font-bold leading-6 tabular-nums", alert ? "text-semantic-error" : "text-text-primary")}>{value}</span>
      <span className="truncate text-xs text-text-secondary">{label}</span>
    </Link>
  );
}

/** Hora e dia no fuso DA CONTA, o mesmo que o servidor usou para pôr a tarefa em "Ainda hoje" ou "Próximas". */
function dueText({ dueDate, bucket }: Item, now: number, timeZone: string | undefined): string {
  const time = formatTime(dueDate, { timeZone });
  if (bucket === "today") return t`às ${time}`;
  return `${formatDueRelative(dueDate, now, { timeZone })}, ${time}`;
}

interface TaskRowProps {
  item: Item;
  now: number;
  timeZone: string | undefined;
  busy: boolean;
  onComplete?: (taskId: Id<"tasks">) => void;
}

function TaskRow({ item, now, timeZone, busy, onComplete }: TaskRowProps) {
  const taskTitle = item.title;
  return (
    <li className="flex min-h-[52px] items-center gap-1 py-1">
      {onComplete && (
        <button
          type="button"
          disabled={busy}
          aria-label={t`Concluir: ${taskTitle}`}
          onClick={() => onComplete(item.taskId)}
          className={cn("group -ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-50", focusRing)}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full border-2 border-border-strong text-transparent group-hover:border-brand-500 group-hover:text-brand-500">
            <Check size={12} strokeWidth={3} aria-hidden="true" />
          </span>
        </button>
      )}
      <Link to={taskPath(item.taskId)} className={cn("-my-1 flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-field py-1 hover:underline", focusRing)}>
        <span className="truncate text-sm text-text-primary">{taskTitle}</span>
        <span className={cn("text-xs tabular-nums", item.bucket === "overdue" ? "font-medium text-semantic-error" : "text-text-muted")}>{dueText(item, now, timeZone)}</span>
      </Link>
      {(item.priority === "urgent" || item.priority === "high") && (
        <Badge variant={item.priority === "urgent" ? "error" : "warning"} className="shrink-0">
          {item.priority === "urgent" ? <Trans>Urgente</Trans> : <Trans>Alta</Trans>}
        </Badge>
      )}
    </li>
  );
}
