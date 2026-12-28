import { type ReactNode } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight } from "lucide-react";
import { capitalizeLabel, labelForCount, phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardFrame } from "@/components/cards/CardFrame";
import { Button } from "@/components/ui/Button";
import { BarList, CHART_COLORS, ColumnBars, StackedBar, TimeBandHistogram } from "@/components/ui/charts";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { EMPTY, formatCount, formatDayMonth, formatMoneyShort } from "@/lib/format";
import { lostReasonDisplay } from "@/lib/lostReasonLabels";
import { memberListPath } from "@/lib/teamLinks";
import {
  cohortText,
  conversionRatio,
  conversionText,
  medianCountText,
  messagesTotal,
  MIN_CASES_FOR_TIME,
  rangeText,
  periodComparison,
  shownMeanMs,
  shownMedianMs,
  shownReplyBucket,
  weekReceived,
  type MemberPeriodResult,
  type PeriodBucket,
  type PeriodCounts,
  type ComparisonMedian,
  type PeriodComparison,
  type SourceState,
} from "@/lib/teamPeriodView";
import { cn } from "@/lib/utils";
import {
  answeredByDeviceTitle,
  answeredByOtherTitle,
  approxDefinition,
  bandText,
  durationText,
  everyContactDefinition,
  lostTitle,
  measuredSinceText,
  periodBucketTitle,
  memberPeriodNotes,
  repliesSinceText,
  timeBands,
} from "./periodCopy";
import { PeriodPicker } from "./PeriodPicker";
import { SnapshotNotes } from "./SnapshotNotes";
import type { PeriodState } from "./usePeriodChoice";

const FOCUS = "rounded-field focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

export interface MemberPeriodSectionProps extends PeriodState {
  memberKey: string;
  labels: ResolvedLabels;
  result: MemberPeriodResult | undefined;
  status: "loading" | "ready" | "error";
  /** Frase do servidor quando ele recusou o período: tentar de novo não adianta. */
  refusal: string | null;
  /** Mediana da equipe, arredondada pelo servidor; `null` = pouca gente ou período curto. */
  median: ComparisonMedian | null;
  /** A leitura da equipe foi cortada: a mediana não veio e a tela diz por quê. */
  medianTruncated?: boolean;
  compare: boolean;
  onCompareChange: (compare: boolean) => void;
  /** Módulo Relatórios desligado: a ficha só tem as janelas de 7 e 30 dias. */
  freeOnly: boolean;
  onRetry: () => void;
}

export function MemberPeriodSection(props: MemberPeriodSectionProps) {
  const { choice, range, today, onChoiceChange, freeOnly, result, status, refusal } = props;
  return (
    <section aria-labelledby="ficha-periodo" className="space-y-4 pt-2 print:break-before-page">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div>
          <h2 id="ficha-periodo" className="text-lg font-bold text-text-primary">
            <Trans>No período</Trans>
          </h2>
          <p className="text-sm text-text-secondary tabular-nums">{rangeText(range)}</p>
        </div>
        <div className="flex min-w-0 flex-col gap-2 print:hidden">
          <PeriodPicker choice={choice} range={range} today={today} onChoiceChange={onChoiceChange} freeOnly={freeOnly} />
          <Switch
            className="min-h-11 items-center"
            checked={props.compare}
            onCheckedChange={props.onCompareChange}
            label={t`Comparar com o período anterior`}
          />
        </div>
      </div>
      {freeOnly && (
        <p className="text-xs text-text-muted print:hidden">
          <Trans>Este mês e datas à escolha fazem parte do módulo Relatórios.</Trans>
        </p>
      )}
      {!result && status === "loading" && (
        <div aria-busy="true" className="grid gap-4 lg:grid-cols-2">
          <Skeleton variant="card" className="h-72 lg:col-span-2" />
          <Skeleton variant="card" className="h-72" />
          <Skeleton variant="card" className="h-72" />
        </div>
      )}
      {!result && status === "error" && (
        <div role="alert" className="rounded-card border border-border bg-surface-raised p-5 text-sm text-text-secondary">
          <p>{refusal ?? t`Não foi possível carregar os números do período.`}</p>
          {!refusal && (
            <Button variant="secondary" className="mt-3 min-h-11" onClick={props.onRetry}>
              <Trans>Tentar de novo</Trans>
            </Button>
          )}
        </div>
      )}
      {result && <PeriodCards {...props} result={result} />}
    </section>
  );
}

// ── Contas comuns aos cartões ───────────────────────────────────────────────

interface Blocks extends PeriodComparison {
  now: PeriodCounts;
  median: ComparisonMedian | null;
  labels: ResolvedLabels;
  result: MemberPeriodResult;
  hrefOf: (bucket: PeriodBucket) => string;
}

function PeriodCards({ memberKey, labels, result, median, medianTruncated = false }: MemberPeriodSectionProps & { result: MemberPeriodResult }) {
  const { current } = result;
  const comparison = periodComparison(result);
  const period = { fromDay: current.fromDay, toDay: current.toDay };
  const blocks: Blocks = {
    ...comparison,
    now: current.member,
    median,
    labels,
    result,
    hrefOf: (bucket) => memberListPath(memberKey, { bucket, now: result.now, period }),
  };
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
        <div className="min-w-0 lg:col-span-2 print:-order-2 print:col-span-2">
          <TimesCard {...blocks} />
        </div>
        <ReceivedCard {...blocks} />
        <ResultsCard {...blocks} />
        {/* No papel, Mensagens sobe para a folha dos tempos: no fim ficaria sozinha numa folha. */}
        <div className="min-w-0 lg:col-span-2 print:-order-1 print:col-span-2">
          <MessagesCard {...blocks} />
        </div>
      </div>
      {/* O corte da coorte é dito no próprio cartão, no lugar da conversão. */}
      <SnapshotNotes className="space-y-1 text-xs text-text-muted" notes={memberPeriodNotes({ ...current.truncated, cohort: false }, { beforeCut: comparison.beforeCut, medianTruncated })} />
    </>
  );
}

const withApprox = (definition: string, approx: boolean) => (approx ? `${definition} ${approxDefinition()}` : definition);

function ApproxBadge() {
  return (
    <span className="rounded-full border border-border-strong px-1.5 text-micro font-semibold text-text-secondary">
      <Trans>aproximado</Trans>
    </span>
  );
}

function NotMeasured({ state }: { state: SourceState }) {
  return (
    <p className="py-2 text-sm text-text-muted">
      {state.since === null ? <Trans>Ainda não medido nesta conta.</Trans> : <Trans>Não medido nestas datas.</Trans>}
    </p>
  );
}

/** "antes: 22 min · mediana da equipe: 8 min". */
function Context({ before, team }: { before?: string | null; team?: string | null }) {
  const parts = [before && t`antes: ${before}`, team && t`mediana da equipe: ${team}`].filter(Boolean);
  return parts.length === 0 ? null : <p className="text-xs text-text-secondary tabular-nums">{parts.join(" · ")}</p>;
}

function BigNumber({ children, href, unit }: { children: ReactNode; href?: string; unit?: ReactNode }) {
  const content = (
    <>
      <span className="text-3xl font-bold text-text-primary">{children}</span>
      {unit && <span className="text-sm text-text-secondary">{unit}</span>}
      {href && <ChevronRight size={18} aria-hidden="true" className="self-center text-text-muted print:hidden" />}
    </>
  );
  const box = "flex min-h-11 flex-wrap items-baseline gap-x-2 tabular-nums";
  return href ? (
    <Link to={href} className={cn(box, FOCUS, "hover:bg-surface-overlay")}>{content}</Link>
  ) : (
    <p className={box}>{content}</p>
  );
}

function CountRow({ value, text, before, href }: { /** `null` = não medido. */ value: number | null; text: string; before?: number | null; href?: string }) {
  const zero = !value;
  const beforeText = before === null || before === undefined ? null : formatCount(before);
  const content = (
    <>
      <span className={cn("w-12 shrink-0 text-lg font-bold tabular-nums", zero ? "font-normal text-text-muted" : "text-text-primary")}>
        {value === null ? EMPTY : formatCount(value)}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm", zero ? "text-text-muted" : "text-text-primary")}>{text}</span>
        {value === null && <span className="block text-xs text-text-muted">{t`não medido`}</span>}
        <Context before={beforeText} />
      </span>
      {href && !zero && <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-text-muted print:hidden" />}
    </>
  );
  const box = "flex min-h-11 items-center gap-2 py-1 print:min-h-7";
  return (
    <li>
      {href && !zero ? (
        <Link to={href} className={cn(box, FOCUS, "hover:bg-surface-overlay")}>{content}</Link>
      ) : (
        <div className={box}>{content}</div>
      )}
    </li>
  );
}

// ── Quanto tempo leva ───────────────────────────────────────────────────────

/** Poucos casos: um tempo só não diz nada. */
function FewCases({ count }: { count: number }) {
  const n = formatCount(count);
  return (
    <div className="py-2 text-sm">
      <p className="font-semibold text-text-primary">
        <Trans>Poucos casos</Trans>
      </p>
      <p className="text-text-secondary">
        {count === 0
          ? t`Nenhuma resposta medida nestas datas.`
          : count === 1
            ? t`Só 1 resposta até agora. O tempo aparece a partir de ${MIN_CASES_FOR_TIME}.`
            : t`Só ${n} respostas até agora. O tempo aparece a partir de ${MIN_CASES_FOR_TIME}.`}
      </p>
    </div>
  );
}

function Clock({ title, hint, approx, state, showSince, children }: { title: string; hint: string; approx: boolean; state: SourceState; showSince: boolean; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-text-primary">
        {title}
        {approx && <ApproxBadge />}
      </h3>
      <p className="mb-1 text-xs text-text-muted">{hint}</p>
      {state.measured ? children : <NotMeasured state={state} />}
      {showSince && state.since && <p className="mt-2 text-xs text-text-muted tabular-nums">{measuredSinceText(state.since)}</p>}
    </div>
  );
}

function TimesCard({ now, before, source, wholeDays, median, labels, result }: Blocks) {
  const copy = cardCopy("member_response_time", labels);
  const { approx } = result.current;
  const contact = labels.contact.one;
  const own = shownMedianMs(now.firstReply);
  const ownText = own === null ? "" : durationText(own);
  const firstMeanMs = shownMeanMs(now.firstReply);
  const firstMean = firstMeanMs === null ? "" : durationText(firstMeanMs);
  const replyMeanMs = shownMeanMs(now.reply);
  const replyMean = replyMeanMs === null ? "" : durationText(replyMeanMs);
  const beforeOwn = before.replies && shownMedianMs(before.replies.firstReply);
  const few = t`poucos casos`;
  const replyBand = shownReplyBucket(now.reply);
  const beforeReply = before.metrics && shownReplyBucket(before.metrics.reply);
  const title = phraseByGender(labels.contact, { m: t`Para atender um ${contact} novo`, f: t`Para atender uma ${contact} nova` });
  const replyTitle = t`Para responder uma mensagem`;
  return (
    <CardFrame
      title={copy.title}
      definition={withApprox(
        `${copy.definition} ${t`Mediana: metade levou menos que isso, metade levou mais. O tempo é corrido, inclui noite e fim de semana. O tempo das mensagens é uma faixa.`}`,
        approx.assignments || approx.metrics
      )}
      className="print:break-inside-avoid"
    >
      <div className="grid gap-6 md:grid-cols-2 md:gap-8 print:grid-cols-2">
        <Clock title={title} hint={t`De receber até a primeira mensagem para o cliente.`} approx={approx.assignments} state={source.replies} showSince>
          {own === null ? (
            <FewCases count={now.firstReply.count} />
          ) : (
            <>
              <BigNumber>{ownText}</BigNumber>
              <Context
                before={before.replies && (beforeOwn === null ? few : durationText(beforeOwn))}
                team={median && (median.firstReplyMs === null ? few : durationText(median.firstReplyMs))}
              />
              <div className="mt-2">
                <TimeBandHistogram bands={timeBands(now.firstReply.buckets)} ariaLabel={title} />
              </div>
              <p className="mt-2 text-xs text-text-muted tabular-nums">
                <Trans>Metade levou menos que {ownText}. A média é {firstMean}.</Trans>
              </p>
            </>
          )}
        </Clock>
        <Clock title={replyTitle} hint={t`Da mensagem do cliente até a resposta.`} approx={approx.metrics} state={source.metrics} showSince>
          {replyBand === null ? (
            <FewCases count={now.reply.count} />
          ) : (
            <>
              <BigNumber>{bandText(replyBand)}</BigNumber>
              <Context
                before={before.metrics && (beforeReply === null ? few : bandText(beforeReply))}
                team={median && (median.replyBucket === null ? few : bandText(median.replyBucket))}
              />
              <div className="mt-2">
                <TimeBandHistogram bands={timeBands(now.reply.buckets)} ariaLabel={replyTitle} />
              </div>
              <p className="mt-2 text-xs text-text-muted tabular-nums">
                <Trans>O caso do meio está nesta faixa. A média é {replyMean}.</Trans>
              </p>
              {wholeDays && <WholeDaysNote />}
            </>
          )}
        </Clock>
      </div>
    </CardFrame>
  );
}

function WholeDaysNote() {
  return (
    <p className="mt-2 text-xs text-text-muted">
      <Trans>O período anterior conta os dias inteiros; o atual, até agora.</Trans>
    </p>
  );
}

// ── Recebidos ───────────────────────────────────────────────────────────────

function ReceivedCard({ now, before, cohortBefore, source, median, labels, result, hrefOf }: Blocks) {
  const copy = cardCopy("member_received", labels);
  const { approx, truncated, weeks } = result.current;
  const old = before.assignments;
  const oldReplies = before.replies;
  const replies = source.replies;
  const { cohort } = now;
  const received = formatCount(now.received);
  const contacts = labelForCount(labels.contact, now.received);
  const deals = capitalizeLabel(labels.deal.many);
  const conversion = conversionText(cohort);
  const fraction = cohortText(cohort);
  const parts = [
    { bucket: "cohort_won", value: cohort.won, label: deals, tone: "primary" },
    { bucket: "cohort_open", value: cohort.open, label: t`Em andamento`, tone: "soft" },
    { bucket: "cohort_lost", value: cohort.lost, label: lostTitle(labels), tone: "muted" },
  ] as const;
  const rows: { bucket?: PeriodBucket; value: number | null; before: number | null | undefined; text: string; reply?: boolean }[] = [
    { bucket: "still_waiting", value: now.stillWaiting, before: null, text: periodBucketTitle("still_waiting", labels), reply: true },
    { bucket: "no_reply_left", value: now.noReplyLeft, before: oldReplies?.noReplyLeft, text: periodBucketTitle("no_reply_left", labels), reply: true },
    { bucket: "closed_no_reply", value: now.closedNoReply, before: oldReplies?.closedNoReply, text: periodBucketTitle("closed_no_reply", labels), reply: true },
    { value: now.answeredByOther, before: oldReplies?.answeredByOther, text: answeredByOtherTitle(labels), reply: true },
    { value: now.answeredByDevice, before: oldReplies?.answeredByDevice, text: answeredByDeviceTitle(labels), reply: true },
    { value: now.selfStarted, before: old?.selfStarted, text: t`A própria pessoa assumiu ou iniciou` },
  ];
  return (
    <CardFrame
      title={copy.title}
      subtitle={t`O que aconteceu até agora com quem chegou nestas datas.`}
      definition={withApprox(`${copy.definition} ${everyContactDefinition()}`, approx.assignments)}
      measuredSince={source.assignments.since ?? undefined}
      className="print:break-inside-avoid"
    >
      {!source.assignments.measured ? (
        <NotMeasured state={source.assignments} />
      ) : (
        <>
          <BigNumber
            href={now.received > 0 ? hrefOf("received") : undefined}
            unit={
              <span className="inline-flex flex-wrap items-center gap-x-2">
                {contacts} {approx.assignments && <ApproxBadge />}
              </span>
            }
          >
            {received}
          </BigNumber>
          <Context before={old && formatCount(old.received)} team={medianCountText(median?.received)} />
          {now.received > 0 && !truncated.cohort && cohort.total > 0 && (
            <div className="mt-3">
              <StackedBar
                showLegend={false}
                ariaLabel={parts.map((p) => `${p.label}: ${formatCount(p.value)}`).join(", ")}
                segments={parts.map((p) => ({ key: p.bucket, label: p.label, value: p.value, tone: p.tone }))}
              />
              <ul className="mt-1 grid grid-cols-3 gap-2">
                {parts.map((p) => (
                  <PartLink key={p.bucket} href={p.value > 0 ? hrefOf(p.bucket) : undefined} value={p.value} label={p.label} tone={p.tone} />
                ))}
              </ul>
              <p className="mt-1 text-sm text-text-secondary tabular-nums">
                {conversionRatio(cohort) === null ? <Trans>Fecharam: {fraction}</Trans> : <Trans>Conversão: {conversion} ({fraction})</Trans>}
              </p>
              <Context before={cohortBefore && conversionText(cohortBefore)} />
            </div>
          )}
          {truncated.cohort && (
            <p className="mt-3 text-sm text-text-muted">
              <Trans>Conversão não calculada: há recebimentos demais para conferir um a um.</Trans>
            </p>
          )}
          <ul className="mt-3 divide-y divide-border-subtle border-t border-border-subtle">
            {rows.map((r) =>
              r.reply && !replies.measured ? (
                <CountRow key={r.text} value={null} text={r.text} />
              ) : r.value === null ? null : (
                <CountRow key={r.text} value={r.value} text={r.text} before={r.before} href={r.bucket && hrefOf(r.bucket)} />
              )
            )}
          </ul>
          {replies.since && replies.since !== source.assignments.since && (
            <p className="mt-2 text-xs text-text-muted tabular-nums">{repliesSinceText(replies.since)}</p>
          )}
          {now.received > 0 && weeks.length > 1 && (
            <div className="mt-3 border-t border-border-subtle pt-3">
              <h3 className="mb-2 text-sm font-semibold text-text-primary">
                <Trans>Por semana</Trans>
              </h3>
              <ColumnBars
                ariaLabel={t`Por semana`}
                formatValue={formatCount}
                items={weeks.map((w) => ({ key: w.fromDay, label: formatDayMonth(w.fromDay), value: weekReceived(w, result.measuredSince) }))}
              />
            </div>
          )}
        </>
      )}
    </CardFrame>
  );
}

const DOT = { primary: "bg-brand-500", soft: "bg-brand-500/35", muted: "bg-border-strong" } as const;

function PartLink({ href, value, label, tone }: { href?: string; value: number; label: string; tone: keyof typeof DOT }) {
  const content = (
    <>
      <span className={cn("block font-semibold tabular-nums", value === 0 ? "text-text-muted" : "text-text-primary")}>{formatCount(value)}</span>
      <span className="flex items-center gap-1.5 text-xs text-text-secondary">
        <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-sm", DOT[tone])} />
        {label}
      </span>
    </>
  );
  const box = "block min-h-11 py-1";
  return (
    <li className="min-w-0">
      {href ? <Link to={href} className={cn(box, FOCUS, "hover:bg-surface-overlay")}>{content}</Link> : <div className={box}>{content}</div>}
    </li>
  );
}

// ── Resultado ───────────────────────────────────────────────────────────────

function ResultsCard({ now, before, source, wholeDays, median, labels, result, hrefOf }: Blocks) {
  const copy = cardCopy("member_results", labels);
  const { approx, loss, truncated } = result.current;
  const old = before.metrics;
  const money = (values: PeriodCounts["wonValue"]) => values.map((v) => formatMoneyShort(v.total, v.currency)).join(" · ");
  const accepted = now.requestToAccept;
  const acceptedCount = formatCount(accepted.count);
  const acceptedMs = shownMedianMs(accepted);
  const acceptedTime = acceptedMs === null ? "" : durationText(acceptedMs);
  const reasons = [
    ...loss.reasons.map((r, i) => ({ key: r.key ?? `texto-${i}`, label: lostReasonDisplay(r.key, r.text), value: r.count })),
    ...(loss.others > 0 ? [{ key: "outros", label: t`Outros motivos`, value: loss.others, barColor: CHART_COLORS.context }] : []),
    ...(loss.noReason > 0 ? [{ key: "sem", label: t`Sem motivo informado`, value: loss.noReason, barColor: CHART_COLORS.context }] : []),
  ];
  const measured = source.metrics.measured;
  return (
    <CardFrame
      title={copy.title}
      subtitle={t`Tudo o que fechou nestas datas, inclusive o que foi recebido antes.`}
      definition={withApprox(copy.definition, approx.metrics)}
      measuredSince={source.metrics.since ?? undefined}
      className="print:break-inside-avoid"
    >
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        <ResultNumber
          label={capitalizeLabel(labels.deal.many)}
          value={now.won}
          listed={now.wonListed}
          measured={measured}
          approx={approx.metrics}
          before={old && formatCount(old.won)}
          team={medianCountText(median?.won)}
          listCut={truncated.closures}
          href={hrefOf("won")}
        />
        <ResultNumber
          label={lostTitle(labels)}
          value={now.lost}
          listed={now.lostListed}
          measured={measured}
          approx={approx.metrics}
          before={old && formatCount(old.lost)}
          listCut={truncated.closures}
          href={hrefOf("lost")}
        />
        {measured && (now.wonValue.length > 0 || (old?.wonValue.length ?? 0) > 0) && (
          <div className="col-span-2 min-w-0">
            <p className="text-xs font-medium text-text-muted">
              <Trans>Valor fechado</Trans>
            </p>
            {now.wonValue.length === 0 ? (
              <p className="text-xl font-bold text-text-muted">0</p>
            ) : (
              now.wonValue.map((v) => (
                <p key={v.currency} className="text-xl font-bold text-text-primary tabular-nums">{formatMoneyShort(v.total, v.currency)}</p>
              ))
            )}
            <Context before={old && (money(old.wonValue) || "0")} />
          </div>
        )}
      </div>
      {source.assignments.measured && accepted.count > 0 && (
        <p className="mt-3 text-sm text-text-secondary tabular-nums">
          {acceptedMs === null ? (
            <Trans>Pedidos de atendimento aceitos: {acceptedCount}</Trans>
          ) : (
            <Trans>Pedidos de atendimento aceitos: {acceptedCount}, em {acceptedTime} (mediana)</Trans>
          )}
        </p>
      )}
      {wholeDays && <WholeDaysNote />}
      {now.lostListed > 0 && (
        <div className="mt-3 border-t border-border-subtle pt-3">
          <h3 className="mb-2 text-sm font-semibold text-text-primary">
            <Trans>Por que se perderam</Trans>
          </h3>
          <BarList ariaLabel={t`Por que se perderam`} formatValue={formatCount} items={reasons} />
        </div>
      )}
    </CardFrame>
  );
}

/** A lista tem os que CONTINUAM fechados; o número conta os fechamentos. Quando diferem, o link diz quantos abre. */
function ResultNumber(props: {
  label: string;
  value: number;
  listed: number;
  measured: boolean;
  approx: boolean;
  before: string | null;
  team?: string | null;
  /** A lista foi cortada na leitura: a diferença pode ser só isso. */
  listCut: boolean;
  href: string;
}) {
  const { label, value, listed, measured, href } = props;
  const same = measured && value === listed;
  const listedText = formatCount(listed);
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-x-2 text-xs font-medium text-text-muted">
        {label}
        {props.approx && measured && <ApproxBadge />}
      </p>
      {measured ? (
        <BigNumber href={same && value > 0 ? href : undefined}>{formatCount(value)}</BigNumber>
      ) : (
        <p className="py-2 text-sm text-text-muted">
          <Trans>não medido</Trans>
        </p>
      )}
      <Context before={measured ? props.before : null} team={measured ? props.team : null} />
      {!same && listed > 0 && (
        <Link to={href} className={cn("inline-flex min-h-11 items-center text-sm font-medium text-brand-500 print:hidden", FOCUS)}>
          {props.listCut ? <Trans>Ver lista com {listedText}, só uma parte</Trans> : <Trans>Ver {listedText} que seguem assim hoje</Trans>}
        </Link>
      )}
    </div>
  );
}

// ── Mensagens ───────────────────────────────────────────────────────────────

function MessagesCard({ now, before, source, wholeDays, median, result }: Blocks) {
  const { approx } = result.current;
  const total = messagesTotal(now);
  const parts = [
    { key: "app", label: t`Pelo HNBCRM`, value: now.messages.app, tone: "primary" },
    { key: "device", label: t`Pelo aparelho`, value: now.messages.device, tone: "soft" },
  ] as const;
  return (
    <CardFrame
      title={t`Mensagens enviadas`}
      definition={withApprox(t`Mensagens da pessoa para clientes: pelo HNBCRM e direto no celular do número dela. As da IA não entram.`, approx.metrics)}
      measuredSince={source.metrics.since ?? undefined}
      className="print:break-inside-avoid"
    >
      {!source.metrics.measured ? (
        <NotMeasured state={source.metrics} />
      ) : (
        <>
          <BigNumber unit={approx.metrics ? <ApproxBadge /> : undefined}>{formatCount(total)}</BigNumber>
          <Context before={before.metrics && formatCount(messagesTotal(before.metrics))} team={medianCountText(median?.messages)} />
          {total > 0 && (
            <div className="mt-3">
              <StackedBar segments={[...parts]} ariaLabel={parts.map((p) => `${p.label}: ${formatCount(p.value)}`).join(", ")} />
            </div>
          )}
          {wholeDays && <WholeDaysNote />}
        </>
      )}
    </CardFrame>
  );
}
