import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { useCardSheet } from "@/components/reports/reportsContext";
import { sinceNotes } from "@/components/teamReport/periodCopy";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { CsvCell } from "@/lib/csv";
import { bucketOrder, fourBands } from "@/lib/dashboardV2";
import { formatCount } from "@/lib/format";
import { shownMedianMs, shownReplyBucket, sourceState } from "@/lib/teamPeriodView";
import { cn } from "@/lib/utils";
import { REPLY_TIME_BUCKETS } from "../../../../../convex/lib/metricsCatalog";
import { labelForCount, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { filterText, formatWait, periodCut, sheetContent, type TeamPeriod, useTeamPeriod } from "../data";
import { notMeasured, notMeasuredText } from "@/lib/notMeasured";
import { LegendItem } from "../parts";
import { PersonRows, type PersonRow } from "../PersonRows";
import { FOUR_BAND_CLASS, FOUR_BAND_LABELS, REPLY_BUCKET_LABELS } from "../replyBuckets";

export function TeamResponseTimeCard(props: CardProps) {
  const { labels } = props;
  const read = useTeamPeriod(props);
  useCardSheet(props, cardCopy("team_response_time", labels).title, sheetContent(read, (data) => responseTimeSheet(data, labels)));
  return <TeamResponseTimeView {...read} labels={labels} />;
}

export interface TeamResponseTimeViewProps {
  status: CardStatus;
  data?: TeamPeriod;
  labels: ResolvedLabels;
  /** Há um filtro que a leitura não conhece (só em Relatórios). */
  blocked?: boolean;
  /** Ficha da pessoa no período da página; sem ela, a linha não é link. */
  personHref?: (memberId: string, now?: number) => string | undefined;
  onRetry?: () => void;
}

/** Os dois relógios: de receber até a primeira mensagem, e da mensagem do cliente até a resposta. */
type Clock = "first" | "reply";
/** O corte de leitura que atinge cada relógio. */
const CUT = { first: "assignments", reply: "metrics" } as const;

const stateOf = (clock: Clock, { measuredSince, current, previous }: TeamPeriod) =>
  sourceState(measuredSince, clock === "first" ? "replies" : "metrics", current, previous);

/** A mediana do período anterior, só quando os dois se comparam. */
const medianBefore = (clock: Clock, data: TeamPeriod) =>
  stateOf(clock, data).comparable && !data.previous?.truncated[CUT[clock]] ? (data.previous?.median ?? null) : null;

/** Quem tem resposta medida, do mais lento para o mais rápido; quem tem poucos casos vai para o fim. */
function measuredPeople(clock: Clock, data: TeamPeriod) {
  if (!stateOf(clock, data).measured) return [];
  return data.current.rows
    .filter((r) => r.kind === "person")
    .map((row) => {
      const stats = clock === "first" ? row.firstReply : row.reply;
      const ms = shownMedianMs(row.firstReply);
      const bucket = shownReplyBucket(row.reply);
      const text = clock === "first" ? ms !== null && formatWait(ms) : bucket !== null && REPLY_BUCKET_LABELS[bucket];
      return { row, stats, median: text || null, order: clock === "first" ? (ms ?? -1) : bucketOrder(bucket) };
    })
    .filter((p) => p.stats.count > 0)
    .sort((a, b) => b.order - a.order || b.stats.count - a.stats.count);
}

/** Os dois relógios lado a lado: na tela, um botão troca de um para o outro. */
function responseTimeSheet(data: TeamPeriod, labels: ResolvedLabels): { rows: CsvCell[][]; notes: string[] } {
  const { current, previous } = data;
  const first = stateOf("first", data);
  const reply = stateOf("reply", data);
  const minutes = (ms: number): number => Math.round(ms / 6000) / 10;
  const people = [...new Set([...measuredPeople("first", data), ...measuredPeople("reply", data)].map((p) => p.row))];
  const pair = (measured: boolean, count: number, value: CsvCell): CsvCell[] => (measured ? [count, value ?? (count > 0 ? t`poucos casos` : null)] : [null, notMeasured()]);
  const medians = (name: string, firstMs: number | null | undefined, bucket: keyof typeof REPLY_BUCKET_LABELS | null | undefined): CsvCell[][] =>
    firstMs || bucket ? [[name, null, firstMs ? minutes(firstMs) : null, null, bucket ? REPLY_BUCKET_LABELS[bucket] : null]] : [];
  const oldFirst = medianBefore("first", data)?.firstReplyMs;
  const oldReply = medianBefore("reply", data)?.replyBucket;
  const cut = periodCut(current.truncated, labels, ["assignments", "metrics", "people"]);
  return {
    rows:
      people.length === 0
        ? []
        : [
            [t`Pessoa`, t`Primeiras respostas`, t`Até a primeira resposta, mediana (min)`, t`Respostas a mensagens`, t`Resposta a mensagens, faixa da mediana`],
            ...people.map((row): CsvCell[] => {
              const ms = shownMedianMs(row.firstReply);
              const bucket = shownReplyBucket(row.reply);
              return [
                row.name ?? t`Sem nome`,
                ...pair(first.measured, row.firstReply.count, ms === null ? null : minutes(ms)),
                ...pair(reply.measured, row.reply.count, bucket && REPLY_BUCKET_LABELS[bucket]),
              ];
            }),
            ...medians(t`Mediana da equipe`, first.measured ? current.median?.firstReplyMs : null, reply.measured ? current.median?.replyBucket : null),
            ...medians(t`Período anterior`, oldFirst, oldReply),
          ],
    notes: [
      ...(first.measured || reply.measured ? [] : [notMeasuredText(first.since ?? reply.since)]),
      ...(cut ? [cut] : []),
      ...sinceNotes({ assignments: first, metrics: reply, replies: first }),
      ...(oldReply && previous?.wholeDays ? [t`O período anterior conta os dias inteiros; o atual, até agora.`] : []),
    ],
  };
}

export function TeamResponseTimeView({ status, data, labels, blocked = false, personHref, onRetry }: TeamResponseTimeViewProps) {
  const [clock, setClock] = useState<Clock>("first");
  const { title, definition } = cardCopy("team_response_time", labels);
  const contact = labels.contact.one;
  const state = data && stateOf(clock, data);
  const notice = data && periodCut(data.current.truncated, labels, [CUT[clock], "people"]);
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={blocked ? "empty" : status}
      emptyText={filterText()}
      truncated={notice !== undefined}
      truncatedText={notice}
      measuredSince={state?.since ?? undefined}
      onRetry={onRetry}
    >
      {data && state && (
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
            {state.measured && <TeamMedian data={data} clock={clock} />}
          </p>
          {state.measured ? (
            <Rows data={data} clock={clock} labels={labels} personHref={personHref} />
          ) : (
            <p className="py-3 text-sm text-text-muted">{notMeasuredText(state.since)}</p>
          )}
        </div>
      )}
    </CardFrame>
  );
}

function TeamMedian({ data, clock }: { data: TeamPeriod; clock: Clock }) {
  const { current, previous } = data;
  const text = (median: TeamPeriod["current"]["median"]) => {
    if (!median) return null;
    if (clock === "first") return median.firstReplyMs === null ? null : formatWait(median.firstReplyMs);
    return median.replyBucket === null ? null : REPLY_BUCKET_LABELS[median.replyBucket];
  };
  const now = text(current.median);
  if (now === null) return null;
  const before = text(medianBefore(clock, data));
  const wholeDays = clock === "reply" && previous?.wholeDays === true;
  const mean = clock === "first" ? current.totals.firstReply.meanMs : current.totals.reply.meanMs;
  // Só a faixa da mediana é conhecida nas mensagens: a média está acima dela quando passa do teto da faixa.
  const top = clock === "first" ? current.median?.firstReplyMs : REPLY_TIME_BUCKETS.find((b) => b.key === current.median?.replyBucket)?.maxMs;
  const pulled = mean !== null && typeof top === "number" && mean > top;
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
      .{meanText !== null && <> {pulled ? <Trans>Média: {meanText}, puxada pelos casos mais demorados.</Trans> : <Trans>Média: {meanText}.</Trans>}</>}
      {before !== null && wholeDays && <> <Trans>O período anterior vai até o fim do dia.</Trans></>}
    </>
  );
}

interface RowsProps {
  data: TeamPeriod;
  clock: Clock;
  labels: ResolvedLabels;
  personHref: TeamResponseTimeViewProps["personHref"];
}

function Rows({ data, clock, labels, personHref }: RowsProps) {
  const people = measuredPeople(clock, data);
  if (people.length === 0) {
    return (
      <p className="py-3 text-sm text-text-muted">
        <Trans>Ainda não há respostas medidas neste período.</Trans>
      </p>
    );
  }
  const { truncated } = data.current;
  // Cortada, a leitura da ficha (outro teto) daria outro número.
  const linked = !truncated[CUT[clock]] && !truncated.people;
  const rows = people.map(({ row, stats, median }): PersonRow => {
    const bands = fourBands(stats.buckets);
    const cases = formatCount(stats.count);
    const caseWord = labelForCount(labels.contact, stats.count);
    return {
      key: row.key,
      name: row.name ?? t`Sem nome`,
      href: linked ? personHref?.(row.key, data.now) : undefined,
      value: median ?? (clock === "first" ? t`só ${cases} ${caseWord}` : t`só ${cases}`),
      weak: median === null,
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
