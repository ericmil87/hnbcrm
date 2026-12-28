/** Visão geral: o que mudou, o desfecho de quem entrou, os números do período e o movimento por dia. */
import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { api } from "../../../../convex/_generated/api";
import { capitalizeLabel, labelForCount, phraseByGender, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps } from "@/components/cards/registry";
import { BarList, ChartTable, CHART_COLORS, StackedBar, TimeSeriesChart } from "@/components/ui/charts";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import type { CsvCell } from "@/lib/csv";
import { formatCount, formatDuration, formatMoney, formatMoneyShort, formatDecimal, formatFullDate } from "@/lib/format";
import { LOST_REASON_LABELS } from "@/lib/lostReasonLabels";
import { countOfText, mainCurrency, moneyTotalsText, percentText, ratioText, totalIn } from "@/lib/reportNumbers";
import { periodDays } from "@/lib/reportPeriod";
import { isLostReasonKey } from "../../../../convex/lib/lostReasons";
import { beforeText, previousName, type ComparePoint } from "@/lib/reportCompare";
import { useReportsPage } from "../reportsContext";
import {
  dailyValue,
  readState,
  splitBlocked,
  useAccount,
  useCentral,
  useCentralPair,
  useLeadMeasure,
  useReplyBands,
  type Measure,
} from "./data";
import { bandLabel } from "./labels";
import { cutText, NumberCard, ReportCard } from "./parts";
import { centralDefinition, centralNote } from "./sourceCopy";

/** O "i", a nota e o aviso de corte de uma medida, conforme a fonte de que ela saiu. */
const sourceProps = (measure: Measure, { widgetId, labels }: Pick<CardProps, "widgetId" | "labels">) => ({
  truncatedText: cutText[measure.source](),
  ...(measure.source === "central" ? { definition: centralDefinition(widgetId, labels), notes: [centralNote()] } : {}),
});

// ── O que mudou ─────────────────────────────────────────────────────────────

interface Change {
  current: number;
  previous: number | undefined;
  point: ComparePoint;
}

/** "Entraram 186 leads, 22 a mais que no período anterior." Regra fixa: nenhuma IA escreve aqui. */
function volumeSentence({ current, previous, point }: Change, l: ResolvedLabels): string {
  const count = formatCount(current);
  const word = labelForCount(l.contact, current);
  if (current === 0) {
    const contact = l.contact.one;
    return phraseByGender(l.contact, { m: t`Nenhum ${contact} novo entrou no período.`, f: t`Nenhuma ${contact} nova entrou no período.` });
  }
  const start = current === 1 ? t`Entrou ${count} ${word}` : t`Entraram ${count} ${word}`;
  return withChange(start, { current, previous, point });
}

function salesSentence({ current, previous, point }: Change, l: ResolvedLabels): string {
  const count = formatCount(current);
  const word = labelForCount(l.deal, current);
  if (current === 0) {
    const deal = l.deal.one;
    return phraseByGender(l.deal, { m: t`Nenhum ${deal} fechou no período.`, f: t`Nenhuma ${deal} fechou no período.` });
  }
  return withChange(current === 1 ? t`Fechou ${count} ${word}` : t`Fecharam ${count} ${word}`, { current, previous, point });
}

function withChange(start: string, { current, previous, point }: Change): string {
  if (previous === undefined) return t`${start}.`;
  const diff = Math.abs(current - previous);
  const amount = formatCount(diff);
  const before = previousName(point);
  if (diff === 0) return t`${start}, o mesmo que ${before}.`;
  return current > previous ? t`${start}, ${amount} a mais que ${before}.` : t`${start}, ${amount} a menos que ${before}.`;
}

/** Faixas de resposta de 1 h ou mais. */
const SLOW_BANDS = ["lt4h", "lt24h", "gte24h"];

export function WhatChangedCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const { labels } = props;
  const leads = useLeadMeasure(props, "new_leads", account);
  const sales = useLeadMeasure(props, "sales_value", account);
  const bands = useReplyBands(props, account);
  const lines: string[] = [];
  const partial = account?.partialDay ?? false;
  const change = (m: Measure): Change => ({ current: m.current?.count ?? 0, previous: partial ? undefined : m.previous?.count, point: m.point });
  if (!leads.block) lines.push(volumeSentence(change(leads), labels));
  // Aqui só a contagem interessa: moeda misturada não impede a frase.
  if (sales.block !== "filter") lines.push(salesSentence(change(sales), labels));
  const replies = bands.current?.total.count ?? 0;
  const slow = (bands.current?.groups ?? []).filter((g) => SLOW_BANDS.includes(g.key)).reduce((sum, g) => sum + g.count, 0);
  if (!bands.block && replies > 0) {
    const of = countOfText(slow, replies);
    const percent = percentText(slow, replies);
    lines.push(
      slow === 0
        ? t`Nenhuma resposta demorou mais de 1 h.`
        : percent
          ? t`Demoraram mais de 1 h: ${of} respostas (${percent}).`
          : t`Demoraram mais de 1 h: ${of} respostas.`
    );
  }
  // A parte de atendimento é um extra: se ela falhar, as outras frases continuam.
  const waitingBands = !bands.block && readState(bands.reads).status === "loading";
  return (
    <ReportCard
      card={props}
      reads={[...reads, ...leads.reads, ...sales.reads, ...(waitingBands ? bands.reads : [])]}
      block={leads.block && sales.block === "filter" ? "filter" : undefined}
      truncated={leads.truncated || sales.truncated}
      previousCut={leads.previousCut || sales.previousCut}
      {...sourceProps(leads, props)}
      rows={lines.map((line) => [line])}
    >
      <ul className="space-y-1.5 text-base text-text-primary tabular-nums">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </ReportCard>
  );
}

// ── De quem entrou, o que aconteceu ─────────────────────────────────────────

export function LeadOutcomeCard(props: CardProps) {
  const { organizationId, period, filters, labels } = props;
  const { now } = useCardData();
  const { compare } = useReportsPage();
  const blocked = splitBlocked(filters) || !!filters.memberId || !!filters.sourceId;
  const outcome = useCardQuery(
    api.reports.getLeadOutcome,
    blocked
      ? "skip"
      : { organizationId, fromDay: period.from, toDay: period.to, now, compare, ...(filters.boardId ? { boardId: filters.boardId } : {}) }
  );
  const current = outcome.data?.current;
  const previous = outcome.data?.previous;
  const total = current?.total ?? 0;
  const won = current?.won ?? 0;
  // Com corte, quem fechou pode estar entre os que não foram lidos: ficam só as contagens.
  const cut = !!current?.truncated;
  const comparable = !!previous && !cut && !previous.truncated;
  const { contact, deal } = labels;
  const wonText = formatCount(won);
  const totalText = formatCount(total);
  const contacts = labelForCount(contact, total);
  const dealWord = deal.one;
  const percent = cut ? null : percentText(won, total);
  const sentence =
    won === 1
      ? t`${wonText} de ${totalText} ${contacts} já virou ${dealWord}`
      : t`${wonText} de ${totalText} ${contacts} já viraram ${dealWord}`;
  const days = periodDays(period);
  const before = previous ? ratioText(previous.won, previous.total) : "";
  const parts = [
    { key: "won", label: capitalizeLabel(t`Viraram ${dealWord}`), value: won, tone: "primary" as const },
    { key: "open", label: t`Em andamento`, value: current?.open ?? 0, tone: "soft" as const },
    { key: "lost", label: phraseByGender(contact, { m: t`Perdidos`, f: t`Perdidas` }), value: current?.lost ?? 0, tone: "muted" as const },
  ];
  return (
    <ReportCard
      card={props}
      reads={blocked ? [] : [outcome]}
      block={blocked ? "filter" : undefined}
      empty={total === 0}
      truncated={current?.truncated}
      previousCut={previous?.truncated}
      truncatedText={cutText.leads()}
      rows={[
        [t`Situação`, t`No período`, ...(comparable ? [t`Período anterior`] : [])],
        ...parts.map((p): CsvCell[] => [p.label, p.value, ...(comparable ? [previous[p.key as "won" | "open" | "lost"]] : [])]),
      ]}
    >
      <p className="mb-3 text-lg font-semibold md:text-2xl text-text-primary tabular-nums">{percent ? `${sentence} (${percent})` : sentence}</p>
      <StackedBar segments={parts} ariaLabel={sentence} />
      <p className="mt-3 text-sm text-text-muted tabular-nums">
        {comparable && previous.total > 0 && (
          <>
            {days === 1 ? <Trans>No dia anterior, no mesmo ponto: {before}.</Trans> : <Trans>Nos {days} dias anteriores, no mesmo ponto: {before}.</Trans>}{" "}
          </>
        )}
        <Trans>Quem entrou há pouco ainda pode fechar.</Trans>
      </p>
    </ReportCard>
  );
}

// ── Os números do período ───────────────────────────────────────────────────

export function NewLeadsCard(props: CardProps) {
  return <CountCard {...props} metric="new_leads" />;
}

export function SalesCard(props: CardProps) {
  return <CountCard {...props} metric="sales_value" />;
}

function CountCard({ metric, ...props }: CardProps & { metric: "new_leads" | "sales_value" }) {
  const { account, reads } = useAccount(props);
  const measure = useLeadMeasure(props, metric, account);
  const count = measure.current?.count ?? 0;
  return (
    <NumberCard
      card={props}
      account={account}
      // Contar vendas não depende da moeda delas.
      measure={{
        ...measure,
        block: measure.block === "filter" ? "filter" : undefined,
        reads: [...reads, ...measure.reads],
        daily: measure.daily.map((d) => d.count),
      }}
      value={formatCount(count)}
      comparison={{ current: count, previous: measure.previous?.count, point: measure.point }}
      {...sourceProps(measure, props)}
    />
  );
}

/** Ninguém anotou valor: convite, em vez de "R$ 0". */
function noValueText(l: ResolvedLabels): string {
  const deal = l.deal.one;
  return t`Anote o valor ao fechar cada ${deal} e a soma aparece aqui.`;
}

export function SalesValueCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const measure = useLeadMeasure(props, "sales_value", account);
  const values = measure.current?.values ?? [];
  const currency = mainCurrency(values, account?.currency ?? "BRL");
  const money = (n: number) => formatMoneyShort(n, currency);
  const previous = measure.previous;
  // Com mais de uma moeda, ou outra moeda antes, não há um "antes" para comparar.
  const comparable = previous && measure.sameMoney;
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ ...measure, reads: [...reads, ...measure.reads], daily: dailyValue(measure.daily, currency).map((d) => d.value) }}
      value={moneyTotalsText(values, currency)}
      comparison={
        comparable
          ? { current: totalIn(values, currency), previous: totalIn(previous.values, currency), point: measure.point, format: money, base: previous.count }
          : undefined
      }
      empty={values.length === 0}
      emptyText={noValueText(props.labels)}
      {...sourceProps(measure, props)}
      rows={[[t`Moeda`, t`Valor`], ...values.map((v): CsvCell[] => [v.currency, v.total])]}
    />
  );
}

export function AvgSaleValueCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const measure = useLeadMeasure(props, "sales_value", account);
  const values = measure.current?.values ?? [];
  const currency = mainCurrency(values, account?.currency ?? "BRL");
  const count = measure.current?.count ?? 0;
  const previous = measure.previous;
  const mixed = values.length > 1;
  const avg = count > 0 ? totalIn(values, currency) / count : 0;
  const before = previous && previous.count > 0 && previous.values.length > 0 && measure.sameMoney ? totalIn(previous.values, currency) / previous.count : undefined;
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ block: measure.block ?? (mixed ? "currency" : undefined), truncated: measure.truncated, previousCut: measure.previousCut, reads: [...reads, ...measure.reads] }}
      value={formatMoneyShort(avg, currency)}
      comparison={before === undefined ? undefined : { current: avg, previous: before, point: measure.point, format: (n) => formatMoneyShort(n, currency), base: previous?.count }}
      empty={values.length === 0}
      emptyText={noValueText(props.labels)}
      {...sourceProps(measure, props)}
      rows={[[cardCopy(props.widgetId, props.labels).title, avg]]}
    />
  );
}

export function ResponseTimeCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const bands = useReplyBands(props, account, { compare: true });
  const central = useCentralPair(props, { compare: false });
  const { unitId, boardId, memberId, sourceId } = props.filters;
  const firstReply = central.current?.totals.avgFirstResponseSec;
  const average = formatDuration(firstReply);
  const median = bands.current?.medianBucket;
  const byUnit = !!unitId && !boardId && !memberId && !sourceId;
  const bandState = readState(bands.reads).status;
  // Sem faixa (coleta desligada, recém-ligada ou sem resposta contada), a média da Central ainda existe.
  const noBand = bands.block !== "filter" && (!!bands.block || (!median && bandState === "ready"));
  const averageState = readState(central.reads).status;
  // Por unidade só existe a média da primeira resposta: as faixas são da conta inteira.
  if (byUnit || (noBand && (averageState === "loading" || firstReply != null))) {
    return (
      <NumberCard
        card={props}
        account={account}
        definition={centralDefinition("response_time", props.labels)}
        measure={{ reads: [...reads, ...central.reads], truncated: central.truncated }}
        value={average}
        note={t`primeira resposta, em média`}
        empty={firstReply == null}
        truncatedText={cutText.central()}
      />
    );
  }
  const before = bands.previous?.medianBucket;
  const notes = [
    ...(before ? [beforeText(bandLabel(before), bands.point, account?.partialDay ?? false)] : []),
    ...(firstReply != null ? [t`Primeira resposta, em média: ${average}`] : []),
  ];
  return (
    <ReportCard
      card={props}
      reads={[...reads, ...bands.reads]}
      block={bands.block}
      empty={!median}
      truncated={bands.truncated}
      previousCut={bands.previousCut}
      truncatedText={cutText.counters()}
      measuredSince={bands.measuredSince}
      rows={[[t`Faixa do meio`, median ? bandLabel(median) : null], [t`Primeira resposta, em média (s)`, firstReply ?? null]]}
    >
      <p className="break-words text-2xl font-bold text-text-primary">{median && bandLabel(median)}</p>
      {notes.map((note) => (
        <p key={note} className="mt-0.5 text-xs text-text-muted tabular-nums">
          {note}
        </p>
      ))}
    </ReportCard>
  );
}

// ── Por dia ─────────────────────────────────────────────────────────────────

export function DailyMovementCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const { labels, period } = props;
  // Média por dia: o anterior inteiro, ou o último dia pela metade a puxaria para baixo.
  const leads = useLeadMeasure(props, "new_leads", account, { whole: true });
  const sales = useLeadMeasure(props, "sales_value", account);
  const days = periodDays(period);
  const average = leads.previous && days > 1 ? leads.previous.count / days : undefined;
  const averageText = average === undefined ? "" : formatDecimal(average);
  const contacts = labels.contact.many;
  const leadsTitle = cardCopy("new_leads", labels).title;
  const salesTitle = capitalizeLabel(labels.deal.many);
  const leadsTotal = formatCount(leads.current?.count ?? 0);
  const salesTotal = formatCount(sales.current?.count ?? 0);
  const chart = (measure: Measure, title: string, total: string, color: string, height: number, reference?: number) => (
    <div>
      <p className="mb-1 text-sm font-medium text-text-secondary tabular-nums">
        {title}: {total}
      </p>
      <TimeSeriesChart
        maxBarWidth={64}
        keepLabelsInside
        kind="column"
        data={measure.daily.map((d) => ({ date: d.day, count: d.count }))}
        series={[{ key: "count", label: title, color }]}
        formatValue={formatCount}
        integerTicks
        height={height}
        reference={reference}
        ariaLabel={t`${title} por dia: ${total} no período`}
      />
    </div>
  );
  return (
    <ReportCard
      card={props}
      subtitle={average ? t`Linha tracejada: média do período anterior, ${averageText} ${contacts} por dia` : undefined}
      reads={[...reads, ...leads.reads, ...sales.reads]}
      block={leads.block}
      empty={(leads.current?.count ?? 0) + (sales.current?.count ?? 0) === 0}
      truncated={leads.truncated || sales.truncated}
      // Só os leads têm a média do anterior; das vendas o cartão não compara nada.
      previousCut={leads.previousCut}
      {...sourceProps(leads, props)}
      rows={[
        [t`Dia`, leadsTitle, salesTitle],
        ...leads.daily.map((d, i): CsvCell[] => [d.day, d.count, sales.daily[i]?.count ?? 0]),
      ]}
    >
      <ChartTable
        caption={cardCopy(props.widgetId, labels).title}
        header={[t`Dia`, leadsTitle, salesTitle]}
        rows={leads.daily.map((d, i) => [formatFullDate(d.day), formatCount(d.count), formatCount(sales.daily[i]?.count ?? 0)])}
      >
        <div className="space-y-4">
          {chart(leads, leadsTitle, leadsTotal, CHART_COLORS.context, 170, average)}
          {chart(sales, salesTitle, salesTotal, CHART_COLORS.primary, 120)}
        </div>
      </ChartTable>
    </ReportCard>
  );
}

export function DailySalesValueCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const measure = useLeadMeasure(props, "sales_value", account);
  const values = measure.current?.values ?? [];
  const currency = mainCurrency(values, account?.currency ?? "BRL");
  const data = dailyValue(measure.daily, currency);
  const total = formatMoneyShort(totalIn(values, currency), currency);
  const title = cardCopy(props.widgetId, props.labels).title;
  return (
    <ReportCard
      card={props}
      subtitle={values.length > 1 ? t`Só o que foi vendido em ${currency}: moedas não são somadas` : undefined}
      reads={[...reads, ...measure.reads]}
      block={measure.block}
      empty={values.length === 0}
      emptyText={noValueText(props.labels)}
      truncated={measure.truncated}
      {...sourceProps(measure, props)}
      rows={[[t`Dia`, currency], ...data.map((d): CsvCell[] => [d.date, d.value])]}
    >
      <ChartTable caption={title} header={[t`Dia`, currency]} rows={data.map((d) => [formatFullDate(d.date), formatMoney(d.value, currency)])}>
        <TimeSeriesChart
          maxBarWidth={64}
          keepLabelsInside
          kind="column"
          data={data}
          series={[{ key: "value", label: title, color: CHART_COLORS.primary }]}
          formatValue={(n) => formatMoney(n, currency)}
          formatAxis={(n) => formatMoneyShort(n, currency)}
          ariaLabel={t`${title}: ${total} no período`}
        />
      </ChartTable>
    </ReportCard>
  );
}

// ── Perdas e funil ──────────────────────────────────────────────────────────

const VISIBLE_REASONS = 8;

export function LossReasonsCard(props: CardProps) {
  const { labels } = props;
  const { current, reads, block } = useCentralPair(props, { compare: false });
  const lost = current?.totals.lost ?? 0;
  const reasons = (current?.lostReasons ?? []).map((r) => ({
    key: r.reason,
    label: isLostReasonKey(r.lossReasonKey) ? LOST_REASON_LABELS[r.lossReasonKey] : r.reason,
    value: r.count,
  }));
  const shown = reasons.length > VISIBLE_REASONS ? reasons.slice(0, VISIBLE_REASONS - 1) : reasons;
  const rest = reasons.slice(shown.length);
  const restCount = rest.reduce((sum, r) => sum + r.value, 0);
  const items = rest.length > 0 ? [...shown, { key: "rest", label: t`Outros motivos`, value: restCount }] : shown;
  const lostText = formatCount(lost);
  const contacts = labelForCount(labels.contact, lost);
  return (
    <ReportCard
      card={props}
      subtitle={phraseByGender(labels.contact, {
        m: lost === 1 ? t`${lostText} ${contacts} perdido no período` : t`${lostText} ${contacts} perdidos no período`,
        f: lost === 1 ? t`${lostText} ${contacts} perdida no período` : t`${lostText} ${contacts} perdidas no período`,
      })}
      reads={reads}
      block={block}
      empty={lost === 0}
      emptyText={t`Nenhuma perda registrada no período.`}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={[[t`Motivo`, t`Quantidade`], ...reasons.map((r): CsvCell[] => [r.label, r.value])]}
    >
      <BarList
        items={items.map((r) => ({ ...r, hint: percentText(r.value, lost) ?? undefined, barColor: CHART_COLORS.context }))}
        formatValue={formatCount}
        ariaLabel={cardCopy(props.widgetId, labels).title}
      />
    </ReportCard>
  );
}

export function FunnelNowCard(props: CardProps) {
  const { organizationId, filters, labels } = props;
  const [mode, setMode] = useState<"now" | "entered">("now");
  const [picked, setPicked] = useState<string | null>(null);
  const onlyBoard = !!(filters.memberId || filters.sourceId || filters.channelConfigId || filters.unitId);
  const pipeline = useCardQuery(api.dashboard.getPipelineOverview, onlyBoard ? "skip" : { organizationId });
  const entered = mode === "entered";
  const central = useCentral(props, { when: entered });
  const enteredBlocked = !!filters.boardId;
  const boards = (pipeline.data ?? []).filter((b) => !filters.boardId || b.boardId === filters.boardId);
  const board = boards.find((b) => b.boardId === picked) ?? boards.find((b) => b.openLeads > 0) ?? boards[0];
  const stages = entered
    ? (central.data?.funnel ?? []).map((s) => ({ key: s.stageId as string, label: s.name, value: s.count, dotColor: s.color }))
    : (board?.stages ?? [])
        .filter((s) => !s.isClosedWon && !s.isClosedLost)
        .map((s) => ({ key: s.stageId as string, label: s.stageName, value: s.leadCount, dotColor: s.stageColor }));
  const total = stages.reduce((sum, s) => sum + s.value, 0);
  const totalText = formatCount(total);
  const contacts = labelForCount(labels.contact, total);
  const boardName = board?.boardName ?? "";
  // Na troca de modo os botões continuam na tela: o estado da leitura vale só para a lista.
  const reads = entered ? (enteredBlocked ? [] : [central]) : onlyBoard ? [] : [pipeline];
  // Com filtro de unidade a foto de agora não existe, mas a de quem entrou sim.
  const block = (entered ? enteredBlocked || !!(filters.memberId || filters.sourceId) : onlyBoard) ? ("filter" as const) : undefined;
  const subtitle = entered
    ? t`${totalText} ${contacts} do período, pela etapa em que estão agora`
    : t`${totalText} ${contacts} em aberto em ${boardName}`;
  return (
    <ReportCard
      card={props}
      subtitle={block ? undefined : subtitle}
      reads={reads}
      truncated={entered ? central.data?.truncated : board?.capped}
      truncatedText={entered ? cutText.central() : t`O funil tem mais do que dá para contar de uma vez: contamos só os mais recentes.`}
      rows={block ? undefined : [[t`Etapa`, t`Quantidade`], ...stages.map((s): CsvCell[] => [s.label, s.value])]}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
        <SegmentedControl
          size="sm"
          ariaLabel={t`O que o funil mostra`}
          value={mode}
          onValueChange={(v) => setMode(v as "now" | "entered")}
          options={[
            { value: "now", label: t`Agora` },
            { value: "entered", label: t`Entraram no período` },
          ]}
        />
        {!entered && boards.length > 1 && (
          <Select
            aria-label={t`Qual funil mostrar`}
            value={board?.boardId ?? ""}
            onValueChange={setPicked}
            options={boards.map((b) => ({ value: b.boardId, label: b.boardName }))}
          />
        )}
      </div>
      {block ? (
        <p className="py-4 text-sm text-text-muted">
          <Trans>Este número ainda não está disponível com este filtro.</Trans>
        </p>
      ) : (
        <BarList
          items={stages}
          formatValue={formatCount}
          ariaLabel={cardCopy(props.widgetId, labels).title}
          emptyText={entered ? t`Ninguém novo no período.` : t`Nada em aberto neste funil agora.`}
        />
      )}
    </ReportCard>
  );
}
