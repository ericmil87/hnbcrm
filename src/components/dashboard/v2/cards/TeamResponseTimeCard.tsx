import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardPeriodRange, CardProps, CardStatus } from "@/components/cards/registry";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { bucketOrder, fourBands, measurementOf, MIN_TIME_CASES, periodChoiceOf } from "@/lib/dashboardV2";
import { formatCount } from "@/lib/format";
import { memberSheetPath } from "@/lib/teamLinks";
import { cn } from "@/lib/utils";
import { api } from "../../../../../convex/_generated/api";
import { labelForCount, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { formatWait, periodCut, statusOf, type TeamPeriod } from "../data";
import { LegendItem } from "../parts";
import { PersonRows, type PersonRow } from "../PersonRows";
import { FOUR_BAND_CLASS, FOUR_BAND_LABELS, REPLY_BUCKET_LABELS } from "../replyBuckets";

export function TeamResponseTimeCard({ organizationId, period, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.team.getTeamPeriod, { organizationId, fromDay: period.from, toDay: period.to, now, compare: true });
  return <TeamResponseTimeView status={statusOf(result)} data={result.data} period={period} labels={labels} onRetry={result.retry} />;
}

export interface TeamResponseTimeViewProps {
  status: CardStatus;
  data?: TeamPeriod;
  period: CardPeriodRange;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

/** Os dois relógios: de receber até a primeira mensagem, e da mensagem do cliente até a resposta. */
type Clock = "first" | "reply";

export function TeamResponseTimeView({ status, data, period, labels, onRetry }: TeamResponseTimeViewProps) {
  const [clock, setClock] = useState<Clock>("first");
  const { title, definition } = cardCopy("team_response_time", labels);
  const contact = labels.contact.one;
  const source = clock === "first" ? "assignments" : "metrics";
  const previousFrom = data?.previous?.fromDay ?? period.from;
  const measured = data ? measurementOf(data.measuredSince[source], previousFrom) : null;
  const notice = data && periodCut(data.current.truncated, labels, [source, "people"]);
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={status}
      truncated={notice !== undefined}
      truncatedText={notice}
      measuredSince={measured?.kind === "since" ? measured.day : undefined}
      onRetry={onRetry}
    >
      {data && (
        <div className="space-y-3">
          <SegmentedControl
            ariaLabel={t`Qual tempo mostrar`}
            value={clock}
            onValueChange={(v) => setClock(v === "reply" ? "reply" : "first")}
            options={[
              { value: "first", label: phraseByGender(labels.contact, { m: t`Novo ${contact}`, f: t`Nova ${contact}` }) },
              { value: "reply", label: t`Mensagens` },
            ]}
          />
          <p className="text-xs text-text-secondary">
            {clock === "first"
              ? phraseByGender(labels.contact, {
                  m: t`De receber o ${contact} até a primeira mensagem para o cliente.`,
                  f: t`De receber a ${contact} até a primeira mensagem para o cliente.`,
                })
              : t`Da mensagem do cliente até a resposta de uma pessoa.`}{" "}
            <TeamMedian data={data} clock={clock} comparable={measured?.kind === "full"} />
          </p>
          <Rows data={data} clock={clock} period={period} labels={labels} never={measured?.kind === "never"} />
        </div>
      )}
    </CardFrame>
  );
}

function TeamMedian({ data, clock, comparable }: { data: TeamPeriod; clock: Clock; comparable: boolean }) {
  const { current, previous } = data;
  const text = (median: TeamPeriod["current"]["median"]) => {
    if (!median) return null;
    if (clock === "first") return median.firstReplyMs === null ? null : formatWait(median.firstReplyMs);
    return median.replyBucket === null ? null : REPLY_BUCKET_LABELS[median.replyBucket];
  };
  const now = text(current.median);
  if (now === null) return null;
  const cut = previous?.truncated[clock === "first" ? "assignments" : "metrics"];
  const before = comparable && previous && !cut ? text(previous.median) : null;
  const wholeDays = clock === "reply" && previous?.wholeDays === true;
  const mean = clock === "first" ? current.totals.firstReply.meanMs : current.totals.reply.meanMs;
  const meanText = mean === null ? null : formatWait(mean);
  return (
    <>
      <Trans>
        Mediana da equipe: <strong className="font-semibold text-text-primary tabular-nums">{now}</strong>
      </Trans>
      {before !== null && (
        <>
          {" "}
          <Trans>(antes, {before})</Trans>
        </>
      )}
      .{meanText !== null && <> <Trans>Média: {meanText}, puxada pelos casos mais demorados.</Trans></>}
      {before !== null && wholeDays && <> <Trans>O período anterior vai até o fim do dia.</Trans></>}
    </>
  );
}

interface RowsProps {
  data: TeamPeriod;
  clock: Clock;
  period: CardPeriodRange;
  labels: ResolvedLabels;
  never: boolean;
}

function Rows({ data, clock, period, labels, never }: RowsProps) {
  const people = data.current.rows
    .filter((r) => r.kind === "person")
    .map((r) => {
      const stats = clock === "first" ? r.firstReply : r.reply;
      const enough = stats.count >= MIN_TIME_CASES;
      const order = clock === "first" ? (r.firstReply.medianMs ?? -1) : bucketOrder(r.reply.medianBucket);
      return { row: r, stats, order: enough ? order : -1, enough };
    })
    .filter((p) => p.stats.count > 0)
    .sort((a, b) => b.order - a.order || b.stats.count - a.stats.count);
  if (people.length === 0) {
    return (
      <p className="py-3 text-sm text-text-muted">
        {never ? <Trans>Ainda não medido nesta conta.</Trans> : <Trans>Ainda não há respostas medidas neste período.</Trans>}
      </p>
    );
  }
  const choice = periodChoiceOf(period);
  const rows = people.map(({ row, stats, enough }): PersonRow => {
    const bands = fourBands(stats.buckets);
    const cases = formatCount(stats.count);
    const caseWord = labelForCount(labels.contact, stats.count);
    const median =
      clock === "first"
        ? formatWait(row.firstReply.medianMs ?? 0)
        : row.reply.medianBucket === null
          ? ""
          : REPLY_BUCKET_LABELS[row.reply.medianBucket];
    return {
      key: row.key,
      name: row.name ?? t`Sem nome`,
      href: memberSheetPath(row.key, { now: data.now, period: choice }),
      value: enough ? median : clock === "first" ? t`só ${cases} ${caseWord}` : t`só ${cases}`,
      weak: !enough,
      spoken: bands.map((n, i) => `${FOUR_BAND_LABELS[i]}: ${formatCount(n)}`).join(", "),
      bar: (
        <span className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-sm">
          {bands.map((n, i) => n > 0 && <span key={i} className={cn("min-w-[3px]", FOUR_BAND_CLASS[i])} style={{ flexGrow: n, flexBasis: 0 }} />)}
        </span>
      ),
    };
  });
  return (
    <>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {FOUR_BAND_CLASS.map((className, i) => (
          <LegendItem key={className} className={className}>
            {FOUR_BAND_LABELS[i]}
          </LegendItem>
        ))}
      </ul>
      <PersonRows key={clock} rows={rows} ariaLabel={t`Tempo por pessoa`} />
    </>
  );
}
