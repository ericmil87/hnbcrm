import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardPeriodRange, CardProps, CardStatus } from "@/components/cards/registry";
import { buttonClassName } from "@/components/ui/Button";
import { StatNumber } from "@/components/ui/charts";
import { isMonthToDate, measurementOf, MIN_TIME_CASES, periodDays, periodChoiceOf, type Measurement } from "@/lib/dashboardV2";
import { EMPTY, formatCount, formatDayMonth } from "@/lib/format";
import { memberSheetPath } from "@/lib/teamLinks";
import { api } from "../../../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { formatWait, periodCut, statusOf, type MemberPeriod, type MyComparison } from "../data";
import { NoComparison } from "../parts";
import { REPLY_BUCKET_LABELS } from "../replyBuckets";

export function MyMonthCard({ organizationId, memberId, period, labels }: CardProps) {
  const { now } = useCardData();
  const range = { organizationId, fromDay: period.from, toDay: period.to, now };
  const result = useCardQuery(api.team.getMemberPeriod, memberId ? { ...range, memberId, compare: true } : "skip");
  // Extra: sem a mediana (erro, pouca gente) a pessoa se compara só com ela mesma.
  const comparison = useCardQuery(api.team.getMyComparison, range);
  return (
    <MyMonthView status={statusOf(result)} data={result.data} comparison={comparison.data} period={period} labels={labels} onRetry={result.retry} />
  );
}

export interface MyMonthViewProps {
  status: CardStatus;
  data?: MemberPeriod;
  comparison?: MyComparison;
  period: CardPeriodRange;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

type Counts = MemberPeriod["current"]["member"];

const firstReplyText = (c: Counts) =>
  c.firstReply.count >= MIN_TIME_CASES && c.firstReply.medianMs !== null ? formatWait(c.firstReply.medianMs) : null;
const replyText = (c: Counts) => (c.reply.count >= MIN_TIME_CASES && c.reply.medianBucket ? REPLY_BUCKET_LABELS[c.reply.medianBucket] : null);

export function MyMonthView({ status, data, comparison, period, labels, onRetry }: MyMonthViewProps) {
  const { title, definition } = cardCopy("my_month", labels);
  const contact = labels.contact.one;
  const contacts = labels.contact.many;
  const days = periodDays(period);
  const week = days === 7 && !isMonthToDate(period);
  const current = data?.current.member;
  const previous = data?.previous;
  const median = comparison?.enough && !comparison.truncated ? comparison.median : null;
  const from = previous?.fromDay ?? period.from;
  const assignments = data ? measurementOf(data.measuredSince.assignments, from) : null;
  const metrics = data ? measurementOf(data.measuredSince.metrics, from) : null;
  const empty =
    current !== undefined &&
    current.received + current.won + current.lost + current.reply.count + current.messages.app + current.messages.device === 0 &&
    (previous?.member.received ?? 0) + (previous?.member.won ?? 0) + (previous?.member.reply.count ?? 0) === 0;
  const notice = data && periodCut(data.current.truncated, labels, ["assignments", "metrics", "people"]);

  const tile = (
    label: string,
    source: { measured: Measurement | null; cut: boolean | undefined },
    value: string | null,
    before: string | null | undefined,
    team: string | null,
    isTime = false,
  ): TileProps => ({
    label,
    value: source.measured?.kind === "never" ? null : value,
    fallback: source.measured?.kind === "never" ? t`ainda não medido nesta conta` : isTime ? t`O tempo aparece a partir de 5 respostas.` : undefined,
    since: source.measured?.kind === "since" ? source.measured.day : undefined,
    before: source.measured?.kind === "full" && !source.cut ? (before ?? null) : null,
    team,
  });
  const fromAssignments = { measured: assignments, cut: previous?.truncated.assignments };
  const fromMetrics = { measured: metrics, cut: previous?.truncated.metrics };
  const before = previous?.member;
  const tiles: TileProps[] = current
    ? [
        tile(
          phraseByGender(labels.contact, { m: t`Para atender um ${contact}`, f: t`Para atender uma ${contact}` }),
          fromAssignments,
          firstReplyText(current),
          before && firstReplyText(before),
          median && median.firstReplyMs !== null ? formatWait(median.firstReplyMs) : null,
          true,
        ),
        tile(
          t`Para responder uma mensagem`,
          fromMetrics,
          replyText(current),
          before && replyText(before),
          median?.replyBucket ? REPLY_BUCKET_LABELS[median.replyBucket] : null,
          true,
        ),
        tile(
          capitalizeLabel(phraseByGender(labels.contact, { m: t`${contacts} recebidos`, f: t`${contacts} recebidas` })),
          fromAssignments,
          formatCount(current.received),
          before && formatCount(before.received),
          median ? formatCount(median.received) : null,
        ),
        tile(
          capitalizeLabel(labels.deal.many),
          fromMetrics,
          formatCount(current.won),
          before && formatCount(before.won),
          median ? formatCount(median.won) : null,
        ),
      ]
    : [];
  const wholeDays = previous?.wholeDays === true && metrics?.kind === "full";

  return (
    <CardFrame
      title={week ? t`Minha semana` : title}
      definition={definition}
      subtitle={
        status === "ready" && !empty
          ? periodText(period, tiles.some((x) => x.before !== null))
          : undefined
      }
      status={status === "ready" && empty ? "empty" : status}
      emptyText={t`Seus primeiros números aparecem aqui.`}
      truncated={notice !== undefined}
      truncatedText={notice}
      onRetry={onRetry}
    >
      {current && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-x-3 gap-y-5 lg:grid-cols-4">
            {tiles.map((props) => (
              <Tile key={props.label} {...props} />
            ))}
          </div>
          {wholeDays && (
            <p className="text-xs text-text-muted">
              <Trans>Em mensagens e resultados, o período anterior vai até o fim do dia.</Trans>
            </p>
          )}
          {comparison?.truncated && <NoComparison />}
          <Link to={memberSheetPath(current.key, { now: data?.now, period: periodChoiceOf(period) })} className={buttonClassName("secondary", "md", "min-h-11")}>
            <Trans>Ver minha ficha completa</Trans>
          </Link>
        </div>
      )}
    </CardFrame>
  );
}

/** Sem número anterior à vista, não diz que comparou. */
function periodText(period: CardPeriodRange, compared: boolean): string | undefined {
  const days = periodDays(period);
  if (isMonthToDate(period)) {
    if (!compared) return undefined;
    return days === 1 ? t`Comparado com o dia anterior.` : t`Comparado com os ${days} dias anteriores.`;
  }
  if (days === 7) return compared ? t`Últimos 7 dias, comparados com os 7 anteriores.` : t`Últimos 7 dias.`;
  return compared ? t`Últimos 30 dias, comparados com os 30 anteriores.` : t`Últimos 30 dias.`;
}

interface TileProps {
  label: string;
  /** `null` = sem número: `fallback` diz por quê. */
  value: string | null;
  fallback?: string;
  before: string | null;
  /** Medição que começou no meio: no lugar da comparação. */
  since?: string;
  /** Mediana da equipe, só com gente suficiente. */
  team: string | null;
}

function Tile({ label, value, fallback, before, since, team }: TileProps) {
  const day = since ? formatDayMonth(since) : "";
  return (
    <div className="min-w-0">
      <StatNumber label={label} value={value ?? EMPTY} comparison={before !== null && value !== null ? t`antes: ${before}` : undefined} />
      <div className="text-xs text-text-muted tabular-nums">
        {value === null && fallback && <p>{fallback}</p>}
        {value !== null && since && (
          <p>
            <Trans>medido desde {day}</Trans>
          </p>
        )}
        {value !== null && team !== null && (
          <p>
            <Trans>mediana da equipe: {team}</Trans>
          </p>
        )}
      </div>
    </div>
  );
}
