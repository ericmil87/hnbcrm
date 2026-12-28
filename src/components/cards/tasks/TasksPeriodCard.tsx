import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { filterText, sheetContent } from "@/components/dashboard/v2/data";
import { rollupBlocked } from "@/components/reports/cards/data";
import { useCardSheet } from "@/components/reports/reportsContext";
import { ChartTable, CHART_COLORS, StackedBar, TimeSeriesChart } from "@/components/ui/charts";
import type { CsvCell } from "@/lib/csv";
import { formatCount, formatFullDate } from "@/lib/format";
import { ratioText } from "@/lib/reportNumbers";
import { completionSpan } from "@/lib/taskReportView";
import { api } from "../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../convex/lib/orgLabels";
import { taskStatusOf, type TasksPeriod } from "./taskData";

export function TasksPeriodCard(props: CardProps) {
  const { organizationId, period, filters, labels } = props;
  // As tarefas não conhecem funil, origem, unidade nem número: com filtro na página, o cartão diz isso e não lê.
  const blocked = rollupBlocked(filters);
  const result = useCardQuery(api.taskReports.getPeriod, blocked ? "skip" : { organizationId, fromDay: period.from, toDay: period.to });
  const status = blocked ? ("ready" as const) : taskStatusOf(result);
  useCardSheet(props, cardCopy("tasks_period", labels).title, sheetContent({ status, data: result.data, blocked }, tasksPeriodSheet));
  return <TasksPeriodView status={status} data={result.data} blocked={blocked} labels={labels} onRetry={result.retry} />;
}

export interface TasksPeriodViewProps {
  status: CardStatus;
  data?: TasksPeriod;
  /** A página tem um filtro que as tarefas não conhecem. */
  blocked?: boolean;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

/** "3 h", "2 dias". */
export function spanText(ms: number): string {
  const { unit, value } = completionSpan(ms);
  const n = formatCount(value);
  if (unit === "minutes") return t`${n} min`;
  if (unit === "hours") return t`${n} h`;
  return value === 1 ? t`${n} dia` : t`${n} dias`;
}

const cutText = (cut: TasksPeriod["truncated"]): string | undefined =>
  cut.created || cut.completed ? t`O período tem mais tarefas do que dá para contar de uma vez: os primeiros dias estão incompletos.` : undefined;

/** O que vai para a planilha de Relatórios: o que está na tela. */
export function tasksPeriodSheet(data: TasksPeriod): { rows: CsvCell[][]; notes: string[] } {
  const cut = cutText(data.truncated);
  return {
    rows: [
      [t`Dia`, t`Criadas`, t`Concluídas`],
      ...data.days.map((d): CsvCell[] => [d.day, d.created, d.completed]),
      [t`Concluídas no prazo`, data.onTime],
      [t`Concluídas com atraso`, data.late],
      [t`Concluídas sem prazo`, data.noDueDate],
      ...(data.medianMs === null ? [] : [[t`Tempo mediano até concluir`, spanText(data.medianMs)] as CsvCell[]]),
    ],
    notes: [...(cut ? [cut] : []), ...(data.access === "self" ? [t`Só as tarefas em que você é responsável.`] : [])],
  };
}

export function TasksPeriodView({ status, data, blocked = false, labels, onRetry }: TasksPeriodViewProps) {
  const { title, definition } = cardCopy("tasks_period", labels);
  const created = formatCount(data?.created ?? 0);
  const completed = formatCount(data?.completed ?? 0);
  const withDueDate = data ? data.onTime + data.late : 0;
  const onTime = data ? ratioText(data.onTime, withDueDate) : "";
  const median = data && data.medianMs !== null ? spanText(data.medianMs) : null;
  const kinds = data?.byKind;
  const byPeople = formatCount(kinds?.human ?? 0);
  const byAi = formatCount(kinds?.ai ?? 0);
  const byNobody = formatCount(kinds?.unassigned ?? 0);
  return (
    <CardFrame
      title={title}
      definition={definition}
      subtitle={data?.access === "self" && !blocked ? t`Só as tarefas em que você é responsável` : undefined}
      status={blocked || (status === "ready" && data && data.created + data.completed === 0) ? "empty" : status}
      emptyText={blocked ? filterText() : t`Nenhuma tarefa criada ou concluída neste período. Tente um período maior.`}
      truncated={data ? data.truncated.created || data.truncated.completed : false}
      truncatedText={data && cutText(data.truncated)}
      onRetry={onRetry}
    >
      {data && (
        <div className="space-y-4">
          <div>
            <p className="mb-1 text-sm font-medium text-text-secondary tabular-nums">
              <Trans>
                Criadas: {created}. Concluídas: {completed}.
              </Trans>
            </p>
            <ChartTable
              caption={title}
              header={[t`Dia`, t`Criadas`, t`Concluídas`]}
              rows={data.days.map((d) => [formatFullDate(d.day), formatCount(d.created), formatCount(d.completed)])}
            >
              <TimeSeriesChart
                kind="column"
                maxBarWidth={48}
                keepLabelsInside
                data={data.days.map((d) => ({ date: d.day, created: d.created, completed: d.completed }))}
                series={[
                  { key: "created", label: t`Criadas`, color: CHART_COLORS.context },
                  { key: "completed", label: t`Concluídas`, color: CHART_COLORS.primary },
                ]}
                formatValue={formatCount}
                integerTicks
                height={160}
                ariaLabel={t`Tarefas por dia: ${created} criadas e ${completed} concluídas no período`}
              />
            </ChartTable>
          </div>
          {data.completed > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-medium text-text-secondary">
                <Trans>Das concluídas</Trans>
              </h3>
              <StackedBar
                ariaLabel={t`Concluídas no prazo, com atraso e sem prazo`}
                segments={[
                  { key: "onTime", label: t`No prazo`, value: data.onTime, tone: "primary" },
                  { key: "late", label: t`Com atraso`, value: data.late, tone: "error" },
                  { key: "noDueDate", label: t`Sem prazo`, value: data.noDueDate, tone: "muted" },
                ]}
              />
              {withDueDate > 0 && (
                <p className="mt-2 text-sm text-text-primary tabular-nums">
                  <Trans>Entre as que tinham prazo, {onTime} no prazo.</Trans>
                </p>
              )}
              <p className="mt-1 text-sm text-text-primary tabular-nums">
                {median ? <Trans>Tempo mediano da criação à conclusão: {median}.</Trans> : <Trans>Tempo até concluir: poucos casos para dizer.</Trans>}
              </p>
              {kinds && kinds.ai > 0 && (
                <p className="mt-1 text-xs text-text-muted tabular-nums">
                  <Trans>
                    Pelo responsável: {byPeople} de pessoas, {byAi} de agentes de IA e {byNobody} sem responsável.
                  </Trans>
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </CardFrame>
  );
}
