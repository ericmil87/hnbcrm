import { t } from "@lingui/core/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { useCardSheet } from "@/components/reports/reportsContext";
import type { CsvCell } from "@/lib/csv";
import { formatCount, formatFullDate } from "@/lib/format";
import { percentText, ratioText } from "@/lib/reportNumbers";
import { sourceState } from "@/lib/teamPeriodView";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { filterText, periodCut, sheetContent, type TeamPeriod, useTeamPeriod } from "../data";
import { notMeasuredText } from "@/lib/notMeasured";
import { LegendItem } from "../parts";
import { PersonRows, type PersonRow } from "../PersonRows";

export function TeamReceivedClosedCard(props: CardProps) {
  const { labels } = props;
  const read = useTeamPeriod(props);
  useCardSheet(props, cardCopy("team_received_closed", labels).title, sheetContent(read, (data) => receivedClosedSheet(data, labels)));
  return <TeamReceivedClosedView {...read} labels={labels} />;
}

/** O que a tela e a planilha mostram, pela mesma conta. */
function summarize({ current, previous, measuredSince }: TeamPeriod) {
  const { cohort: cohortCut, assignments, people: peopleCut } = current.truncated;
  // Coorte cortada: o que não foi lido contaria como "em andamento". Só os recebidos valem.
  const showClosed = !cohortCut;
  const state = sourceState(measuredSince, "assignments", current, previous);
  const total = current.totals.cohort;
  const old = previous && state.comparable && !previous.truncated.cohort && !previous.truncated.assignments ? previous.totals.cohort : null;
  const whole = showClosed && total.total > 0 ? total : null;
  return {
    state,
    showClosed,
    whole,
    before: whole && old && old.total > 0 ? old : null,
    // Cortada, a leitura da ficha (outro teto) daria outro número.
    linked: !cohortCut && !assignments && !peopleCut,
    people: (state.measured ? current.rows : [])
      .filter((r) => r.kind === "person" || (r.kind === "removed" && r.name !== null))
      .map((row) => ({ row, name: personName(row), total: showClosed ? row.cohort.total : row.received }))
      .filter((p) => p.total > 0)
      .sort((a, b) => b.total - a.total),
  };
}

function personName({ kind, name: own }: TeamPeriod["current"]["rows"][number]): string {
  const name = own ?? t`Sem nome`;
  return kind === "removed" ? t`${name} (saiu)` : name;
}

const receivedCut = (current: TeamPeriod["current"], labels: ResolvedLabels) => periodCut(current.truncated, labels, ["assignments", "cohort", "people"]);
const receivedWord = (labels: ResolvedLabels) => phraseByGender(labels.contact, { m: t`Recebidos`, f: t`Recebidas` });

function receivedClosedSheet(data: TeamPeriod, labels: ResolvedLabels): { rows: CsvCell[][]; notes: string[] } {
  const { state, showClosed, whole, before, people } = summarize(data);
  const cut = receivedCut(data.current, labels);
  const since = state.since ? formatFullDate(state.since) : "";
  const line = (name: string, { won, total }: { won: number; total: number }): CsvCell[] => [name, total, ...(showClosed ? [won, percentText(won, total)] : [])];
  const closed = capitalizeLabel(labels.deal.many);
  return {
    rows:
      people.length === 0
        ? []
        : [
            [t`Pessoa`, receivedWord(labels), ...(showClosed ? [closed, "%"] : [])],
            ...people.map((p) => line(p.name, { won: p.row.cohort.won, total: p.total })),
            ...(whole ? [line(t`Equipe`, whole)] : []),
            ...(before ? [line(t`Período anterior`, before)] : []),
          ],
    notes: [...(state.measured ? [] : [notMeasuredText(state.since)]), ...(cut ? [cut] : []), ...(since ? [t`Medido desde ${since}`] : [])],
  };
}

export interface TeamReceivedClosedViewProps {
  status: CardStatus;
  data?: TeamPeriod;
  labels: ResolvedLabels;
  /** Há um filtro que a leitura não conhece (só em Relatórios). */
  blocked?: boolean;
  /** Ficha da pessoa no período da página; sem ela, a linha não é link. */
  personHref?: (memberId: string, now?: number) => string | undefined;
  onRetry?: () => void;
}

export function TeamReceivedClosedView({ status, data, labels, blocked = false, personHref, onRetry }: TeamReceivedClosedViewProps) {
  const { title, definition } = cardCopy("team_received_closed", labels);
  const contact = labels.contact.one;
  const contacts = labels.contact.many;
  const deals = labels.deal.many;
  const read = data && summarize(data);
  const { state, showClosed = false, people = [] } = read ?? {};
  const whole = read?.whole ? ratioText(read.whole.won, read.whole.total) : null;
  const before = read?.before ? ratioText(read.before.won, read.before.total) : null;
  const subtitle = [
    whole !== null && t`Da equipe toda: ${whole}.`,
    before !== null && t`Antes, no mesmo ponto do período: ${before}.`,
    whole !== null && phraseByGender(labels.contact, { m: t`Um ${contact} recente ainda pode fechar.`, f: t`Uma ${contact} recente ainda pode fechar.` }),
  ]
    .filter(Boolean)
    .join(" ");

  const max = Math.max(1, ...people.map((p) => p.total));
  const rows = people.map(({ row, name, total }): PersonRow => {
    const won = row.cohort.won;
    const part = formatCount(won);
    const base = formatCount(total);
    return {
      key: row.key,
      name,
      href: read?.linked ? personHref?.(row.key, data?.now) : undefined,
      value: showClosed ? t`${part} de ${base}` : base,
      spoken: "",
      bar: (
        <span className="flex h-2.5 overflow-hidden rounded-r bg-border-strong" style={{ width: `${(total / max) * 100}%` }}>
          {showClosed && won > 0 && <span className="block h-full min-w-[3px] bg-brand-500" style={{ width: `${(won / total) * 100}%` }} />}
        </span>
      ),
    };
  });

  const notice = data && receivedCut(data.current, labels);
  return (
    <CardFrame
      title={title}
      definition={definition}
      subtitle={status === "ready" && subtitle ? subtitle : undefined}
      status={status === "ready" && rows.length === 0 ? "empty" : status}
      emptyText={
        blocked
          ? filterText()
          : state?.measured === false
            ? notMeasuredText(state.since)
            : capitalizeLabel(phraseByGender(labels.contact, { m: t`Nenhum ${contact} recebido no período.`, f: t`Nenhuma ${contact} recebida no período.` }))
      }
      truncated={notice !== undefined}
      truncatedText={notice}
      measuredSince={state?.since ?? undefined}
      onRetry={onRetry}
    >
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
        <LegendItem className="bg-border-strong">{receivedWord(labels)}</LegendItem>
        {showClosed && <LegendItem className="bg-brand-500">{capitalizeLabel(deals)}</LegendItem>}
      </ul>
      <PersonRows rows={rows} ariaLabel={capitalizeLabel(t`${contacts} por pessoa`)} />
    </CardFrame>
  );
}
