import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardPeriodRange, CardProps, CardStatus } from "@/components/cards/registry";
import { buttonClassName } from "@/components/ui/Button";
import { StatNumber } from "@/components/ui/charts";
import { useReportsPage } from "@/components/reports/reportsContext";
import { isMonthToDate } from "@/lib/dashboardV2";
import { EMPTY, formatCount, formatDayMonth } from "@/lib/format";
import { periodDays } from "@/lib/reportPeriod";
import { periodComparison, shownMedianMs, shownReplyBucket, type PeriodCounts, type PeriodSource } from "@/lib/teamPeriodView";
import { api } from "../../../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { formatWait, periodCut, statusOf, type MemberPeriod, type MyComparison } from "../data";
import { NoComparison } from "../parts";
import { REPLY_BUCKET_LABELS } from "../replyBuckets";

export function MyMonthCard({ organizationId, memberId, period, labels }: CardProps) {
  const { now } = useCardData();
  const { personHref } = useReportsPage();
  const range = { organizationId, fromDay: period.from, toDay: period.to, now };
  const result = useCardQuery(api.team.getMemberPeriod, memberId ? { ...range, memberId, compare: true } : "skip");
  // Extra: sem a mediana (erro, pouca gente) a pessoa se compara só com ela mesma.
  const comparison = useCardQuery(api.team.getMyComparison, range);
  return (
    <MyMonthView
      status={statusOf(result)}
      data={result.data}
      comparison={comparison.data}
      period={period}
      labels={labels}
      sheetHref={memberId && personHref(memberId, result.data?.now)}
      onRetry={result.retry}
    />
  );
}

export interface MyMonthViewProps {
  status: CardStatus;
  data?: MemberPeriod;
  comparison?: MyComparison;
  period: CardPeriodRange;
  labels: ResolvedLabels;
  /** A ficha da pessoa, no mesmo período. */
  sheetHref?: string;
  onRetry?: () => void;
}

function firstReplyText(c: PeriodCounts): string | null {
  const ms = shownMedianMs(c.firstReply);
  return ms === null ? null : formatWait(ms);
}
function replyText(c: PeriodCounts): string | null {
  const key = shownReplyBucket(c.reply);
  return key === null ? null : REPLY_BUCKET_LABELS[key];
}

export function MyMonthView({ status, data, comparison, period, labels, sheetHref, onRetry }: MyMonthViewProps) {
  const { title, definition } = cardCopy("my_month", labels);
  const contact = labels.contact.one;
  const contacts = labels.contact.many;
  const days = periodDays(period);
  const week = days === 7 && !isMonthToDate(period);
  const oneDay = days === 1 && !isMonthToDate(period);
  const current = data?.current.member;
  const previous = data?.previous;
  const median = comparison?.enough && !comparison.truncated ? comparison.median : null;
  const read = data && periodComparison(data);
  const empty =
    current !== undefined &&
    current.received + current.won + current.lost + current.reply.count + current.messages.app + current.messages.device === 0 &&
    (previous?.member.received ?? 0) + (previous?.member.won ?? 0) + (previous?.member.reply.count ?? 0) === 0;
  const notice = data && periodCut(data.current.truncated, labels, ["assignments", "metrics", "people"]);

  const tile = (source: PeriodSource, label: string, text: (c: PeriodCounts) => string | null, team: string | null, isTime = false): TileProps[] => {
    if (!read || !current) return [];
    const { measured, since } = read.source[source];
    const old = read.before[source];
    const value = measured ? text(current) : null;
    return [
      {
        label,
        value,
        fallback: !measured
          ? since === null
            ? t`ainda não medido nesta conta`
            : t`Ainda não havia medição neste período.`
          : isTime
            ? t`O tempo aparece a partir de 5 respostas.`
            : undefined,
        since: since ?? undefined,
        before: old && value !== null ? text(old) : null,
        team,
      },
    ];
  };
  const counters = [
    ...tile("metrics", t`Para responder uma mensagem`, replyText, median?.replyBucket ? REPLY_BUCKET_LABELS[median.replyBucket] : null, true),
    ...tile("metrics", capitalizeLabel(labels.deal.many), (c) => formatCount(c.won), median ? formatCount(median.won) : null),
  ];
  const [messages, deals] = counters;
  const tiles = [
    ...tile(
      "replies",
      phraseByGender(labels.contact, { m: t`Para atender um ${contact}`, f: t`Para atender uma ${contact}` }),
      firstReplyText,
      median && median.firstReplyMs !== null ? formatWait(median.firstReplyMs) : null,
      true,
    ),
    messages,
    ...tile(
      "assignments",
      capitalizeLabel(phraseByGender(labels.contact, { m: t`${contacts} recebidos`, f: t`${contacts} recebidas` })),
      (c) => formatCount(c.received),
      median ? formatCount(median.received) : null,
    ),
    deals,
  ].filter((x) => x !== undefined);
  // Só há o que avisar quando um contador do período anterior está à vista.
  const wholeDays = read?.wholeDays === true && counters.some((x) => x.before !== null);

  return (
    <CardFrame
      title={week ? t`Minha semana` : oneDay ? t`Meu dia até agora` : title}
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
          {sheetHref && (
            <Link to={sheetHref} className={buttonClassName("secondary", "md", "min-h-11")}>
              <Trans>Ver minha ficha completa</Trans>
            </Link>
          )}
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
  if (days === 1) return compared ? t`Hoje até agora, comparado com ontem.` : t`Hoje até agora.`;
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
