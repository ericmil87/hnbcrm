import { t } from "@lingui/core/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardPeriodRange, CardProps, CardStatus } from "@/components/cards/registry";
import { measurementOf, percentOf, periodChoiceOf } from "@/lib/dashboardV2";
import { formatCount } from "@/lib/format";
import { memberSheetPath } from "@/lib/teamLinks";
import { api } from "../../../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { periodCut, statusOf, type TeamPeriod } from "../data";
import { LegendItem } from "../parts";
import { PersonRows, type PersonRow } from "../PersonRows";

export function TeamReceivedClosedCard({ organizationId, period, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.team.getTeamPeriod, { organizationId, fromDay: period.from, toDay: period.to, now, compare: true });
  return <TeamReceivedClosedView status={statusOf(result)} data={result.data} period={period} labels={labels} onRetry={result.retry} />;
}

export interface TeamReceivedClosedViewProps {
  status: CardStatus;
  data?: TeamPeriod;
  period: CardPeriodRange;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

/** "16 de 165 (10%)"; com base menor que 20, só "4 de 6". */
function ratioText({ won, total }: { won: number; total: number }): string {
  const part = formatCount(won);
  const whole = formatCount(total);
  const percent = percentOf(won, total);
  return percent === null ? t`${part} de ${whole}` : t`${part} de ${whole} (${percent}%)`;
}

export function TeamReceivedClosedView({ status, data, period, labels, onRetry }: TeamReceivedClosedViewProps) {
  const { title, definition } = cardCopy("team_received_closed", labels);
  const contact = labels.contact.one;
  const contacts = labels.contact.many;
  const deals = labels.deal.many;
  const current = data?.current;
  const previous = data?.previous;
  const measured = data ? measurementOf(data.measuredSince.assignments, previous?.fromDay ?? period.from) : null;
  // Coorte cortada: o que não foi lido contaria como "em andamento". Só os recebidos valem.
  const showClosed = current !== undefined && !current.truncated.cohort;
  const totals = current?.totals.cohort;
  const whole = totals && showClosed && totals.total > 0 ? ratioText(totals) : null;
  const before =
    whole !== null && measured?.kind === "full" && previous && !previous.truncated.cohort && !previous.truncated.assignments && previous.totals.cohort.total > 0
      ? ratioText(previous.totals.cohort)
      : null;
  const subtitle = [
    whole !== null && t`Da equipe toda: ${whole}.`,
    before !== null && t`Antes, no mesmo ponto do período: ${before}.`,
    whole !== null && phraseByGender(labels.contact, { m: t`Um ${contact} recente ainda pode fechar.`, f: t`Uma ${contact} recente ainda pode fechar.` }),
  ]
    .filter(Boolean)
    .join(" ");

  const people = (current?.rows ?? [])
    .filter((r) => r.kind === "person" || (r.kind === "removed" && r.name !== null))
    .map((r) => ({ row: r, total: showClosed ? r.cohort.total : r.received }))
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total);
  const max = Math.max(1, ...people.map((p) => p.total));
  const choice = periodChoiceOf(period);
  const rows = people.map(({ row, total }): PersonRow => {
    const won = row.cohort.won;
    const part = formatCount(won);
    const base = formatCount(total);
    const name = row.name ?? t`Sem nome`;
    return {
      key: row.key,
      name: row.kind === "removed" ? t`${name} (saiu)` : name,
      href: memberSheetPath(row.key, { now: data?.now, period: choice }),
      value: showClosed ? t`${part} de ${base}` : base,
      spoken: "",
      bar: (
        <span className="flex h-2.5 overflow-hidden rounded-r bg-border-strong" style={{ width: `${(total / max) * 100}%` }}>
          {showClosed && won > 0 && <span className="block h-full min-w-[3px] bg-brand-500" style={{ width: `${(won / total) * 100}%` }} />}
        </span>
      ),
    };
  });

  const notice = current && periodCut(current.truncated, labels, ["assignments", "cohort", "people"]);
  return (
    <CardFrame
      title={title}
      definition={definition}
      subtitle={status === "ready" && subtitle ? subtitle : undefined}
      status={status === "ready" && rows.length === 0 ? "empty" : status}
      emptyText={
        measured?.kind === "never"
          ? t`Ainda não medido nesta conta.`
          : capitalizeLabel(phraseByGender(labels.contact, { m: t`Nenhum ${contact} recebido no período.`, f: t`Nenhuma ${contact} recebida no período.` }))
      }
      truncated={notice !== undefined}
      truncatedText={notice}
      measuredSince={measured?.kind === "since" ? measured.day : undefined}
      onRetry={onRetry}
    >
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
        <LegendItem className="bg-border-strong">{phraseByGender(labels.contact, { m: t`Recebidos`, f: t`Recebidas` })}</LegendItem>
        {showClosed && <LegendItem className="bg-brand-500">{capitalizeLabel(deals)}</LegendItem>}
      </ul>
      <PersonRows rows={rows} ariaLabel={capitalizeLabel(t`${contacts} por pessoa`)} />
    </CardFrame>
  );
}
