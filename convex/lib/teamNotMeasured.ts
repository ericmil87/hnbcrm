/**
 * Equipe: o que um retorno NÃO mede, dito por extenso para quem não tem a tela (REST, MCP, Copiloto) e para a mediana.
 * A regra é a de `sourceState` (`src/lib/teamPeriodView.ts`): sem data de início, ou com o período inteiro antes dela, o
 * número é "não medido", nunca 0. Puro.
 */
export type MeasuredSinceDays = { assignments: string | null; metrics: string | null; assignmentsLive?: string | null };

/** De onde sai cada número do período: recebimentos, a resposta de cada um e os contadores por pessoa. */
export type PeriodSource = "assignments" | "replies" | "metrics";

const PERIOD_FIELDS: Record<PeriodSource, readonly string[]> = {
  assignments: ["received", "selfStarted", "requestToAccept", "cohort"],
  replies: ["firstReply", "requestToReply", "answeredByOther", "answeredByDevice", "noReplyLeft", "closedNoReply", "stillWaiting"],
  metrics: ["messages", "reply", "won", "lost", "wonValue"],
};

export function measuredSources(since: MeasuredSinceDays, toDay: string): Record<PeriodSource, boolean> {
  const measured = (day: string | null) => day !== null && toDay >= day;
  return {
    assignments: measured(since.assignments),
    replies: measured(since.assignmentsLive === undefined ? since.assignments : since.assignmentsLive),
    metrics: measured(since.metrics),
  };
}

type Report =
  | { waitingMeasured: boolean; noFirstReplyMeasured?: boolean }
  | { current: { toDay: string }; measuredSince: MeasuredSinceDays };

/** Os campos do relatório que não foram medidos: o valor deles não quer dizer nada, mesmo quando vem 0. */
export function notMeasuredFields(report: Report): string[] {
  if ("measuredSince" in report) {
    const measured = measuredSources(report.measuredSince, report.current.toDay);
    return (Object.keys(PERIOD_FIELDS) as PeriodSource[]).flatMap((source) => (measured[source] ? [] : PERIOD_FIELDS[source]));
  }
  return [
    ...(report.waitingMeasured ? [] : ["waiting", "waitingOver2h"]),
    ...(report.noFirstReplyMeasured === false ? ["noFirstReply"] : []),
  ];
}
