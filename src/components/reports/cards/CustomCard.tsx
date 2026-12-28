/**
 * O cartão criado em 3 passos: o que medir, como dividir e como mostrar (`CardConfig`). O período e os
 * filtros são os da página.
 */
import { t } from "@lingui/core/macro";
import { api } from "../../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import { isValidCardConfig, MAX_STACKED_PARTS, type CardConfig, type CardMetric } from "../../../../convex/lib/widgetCatalog";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps } from "@/components/cards/registry";
import { BarList, CHART_COLORS, StackedBar, StatNumber, TimeBandHistogram, TimeSeriesChart, type ChartTone } from "@/components/ui/charts";
import type { CsvCell } from "@/lib/csv";
import { formatCount, formatFullDate, formatMoney, formatMoneyShort } from "@/lib/format";
import { beforeText, measurementOf, sameCurrency, type ComparePoint } from "@/lib/reportCompare";
import { countOfText, mainCurrency, moneyTotalsText, ratioText, totalIn, type MoneyTotal } from "@/lib/reportNumbers";
import { useReportsPage } from "../reportsContext";
import {
  cutOf,
  isLeadMetric,
  measuredDays,
  rollupBlocked,
  selectFields,
  splitBlocked,
  useAccount,
  useEarlierSplit,
  useLeadSplit,
  wanted,
  type Block,
  type FieldDef,
  type LeadSplit,
  type SplitGroup,
} from "./data";
import { bandLabel, byCount, groupLabel, hasOwnMemberWord, isLeftover } from "./labels";
import { comparisonProps, cutText, RatioBars, ReportCard, ReportTable, type Comparison, type TableColumn } from "./parts";

function metricName(metric: CardMetric, l: ResolvedLabels): string {
  const deal = l.deal.one;
  const contacts = l.contact.many;
  switch (metric) {
    case "new_leads":
    case "sales_value":
    case "response_time":
    case "ai_help_requests":
      return cardCopy(metric, l).title;
    case "sales":
      return capitalizeLabel(l.deal.many);
    case "sales_conversion":
      return phraseByGender(l.contact, { m: t`Quantos viraram ${deal}`, f: t`Quantas viraram ${deal}` });
    case "lost_leads":
      return capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} perdidos`, f: t`${contacts} perdidas` }));
    case "inbound_messages":
      return t`Mensagens recebidas`;
  }
}

function splitName(config: CardConfig, l: ResolvedLabels, fieldName: string | undefined): string | null {
  switch (config.splitBy) {
    case "day":
      return t`dia`;
    case "member":
      return hasOwnMemberWord(l) ? l.member.one : t`pessoa`;
    case "source":
      return t`origem`;
    case "custom_field":
      return fieldName ?? t`campo da conta`;
    default:
      return null;
  }
}

export function CustomCard(props: CardProps) {
  const { title, ...config } = props.config ?? {};
  // Configuração de uma versão mais nova (ou de um campo que mudou): o cartão avisa, não quebra a página.
  if (!isValidCardConfig(config)) {
    return (
      <ReportCard
        card={props}
        title={title}
        reads={[]}
        empty
        emptyText={t`Este cartão usa uma combinação que esta versão não conhece. Atualize a página ou monte o cartão de novo.`}
      />
    );
  }
  return <ValidCard card={props} config={config} title={title} />;
}

function ValidCard({ card, config, title }: { card: CardProps; config: CardConfig; title?: string }) {
  const { labels, filters, period } = card;
  const { metric, splitBy, view, fieldKey } = config;
  const { compare } = useReportsPage();
  const { account, reads } = useAccount(card);
  const byField = splitBy === "custom_field";
  const blocked = isLeadMetric(metric) ? splitBlocked(filters) : rollupBlocked(filters);
  const wantsPrevious = compare && !blocked && (view === "number" || view === "ratio" || view === "band");
  const split = useLeadSplit(card, metric, splitBy, { fieldKey, when: !blocked });
  const earlier = useEarlierSplit(card, account, metric, splitBy, { fieldKey, when: wantsPrevious });
  const defs = useCardQuery(api.fieldDefinitions.getFieldDefinitions, byField ? { organizationId: card.organizationId } : "skip");
  const known = ((defs.data ?? []) as FieldDef[]).filter((f) => f.key === fieldKey && f.entityType !== "contact");
  const field = selectFields(known)[0] as FieldDef | undefined;
  const by = splitName(config, labels, field?.name);
  const what = metricName(metric, labels);
  const name = title?.trim() || (by ? t`${what} por ${by}` : what);
  const data = split.data
    ? { ...split.data, groups: splitBy === "day" ? measuredDays(split.data) : split.data.groups }
    : undefined;
  const measurement = measurementOf(split.data, period, wantsPrevious);
  const block: Block | undefined = blocked ? "filter" : measurement.gap;
  const cut = cutOf(split, wantsPrevious && earlier.read);
  const comparable = wantsPrevious && cut.comparable && measurement.previousMeasured;
  // Campo apagado ou trocado de tipo: o servidor recusa; "tentar de novo" não resolveria.
  const fieldGone = byField && defs.status === "ready" && !field;
  const goneText =
    known.length > 0
      ? t`Este campo não pode mais ser usado para dividir. Monte o cartão de novo com outro campo.`
      : t`O campo deste cartão não existe mais. Monte o cartão de novo com outro campo.`;
  const total = data?.total;
  const nothing = !total || (metric === "sales_conversion" ? !total.base : metric === "sales_value" ? total.values.length === 0 : total.count === 0);
  return (
    <ReportCard
      card={card}
      title={name}
      definition={isLeadMetric(metric) ? undefined : collectedDefinition(card, split.data)}
      measuredSince={fieldGone ? undefined : measurement.measuredSince}
      subtitle={currencyNote(config, data, account?.currency ?? "BRL")}
      reads={fieldGone ? [] : [...reads, ...wanted(!blocked, split), ...wanted(byField, defs), ...wanted(wantsPrevious, earlier.read)]}
      block={block}
      empty={fieldGone || nothing}
      emptyText={fieldGone ? goneText : undefined}
      truncated={cut.truncated}
      previousCut={cut.previousCut}
      truncatedText={isLeadMetric(metric) ? cutText.leads() : cutText.counters()}
      rows={data && sheetOf(data, config, labels, name, account?.currency ?? "BRL")}
    >
      {data && (
        <CustomCardBody
          data={data}
          previous={comparable ? (earlier.read.data ?? undefined) : undefined}
          point={earlier.point}
          config={config}
          labels={labels}
          currency={account?.currency ?? "BRL"}
          partialDay={account?.partialDay ?? false}
          name={name}
          splitHeader={by ? capitalizeLabel(by) : name}
          valueHeader={what}
        />
      )}
    </ReportCard>
  );
}

/** Medida que depende da coleta: o "i" diz desde quando ela existe. */
function collectedDefinition({ widgetId, labels }: CardProps, data: LeadSplit | null | undefined): string {
  const { definition } = cardCopy(widgetId, labels);
  const since = data?.measuredSince ? formatFullDate(data.measuredSince) : null;
  const note = since ? t`Medido desde ${since}: dias anteriores não entram.` : t`Dias anteriores ao início da medição não entram.`;
  return `${definition} ${note}`;
}

const DRAWS_ONE_CURRENCY = ["columns", "line", "bars"];

/** Gráfico com escala única só cabe uma moeda: a outra é dita, nunca somada. */
function currencyNote(config: CardConfig, data: LeadSplit | undefined, accountCurrency: string): string | undefined {
  if (config.metric !== "sales_value" || !DRAWS_ONE_CURRENCY.includes(config.view)) return undefined;
  const values: MoneyTotal[] = data?.total.values ?? [];
  if (values.length <= 1) return undefined;
  const currency = mainCurrency(values, accountCurrency);
  return t`Só o que foi vendido em ${currency}: moedas não são somadas`;
}

function sheetOf(data: LeadSplit, { metric, splitBy }: CardConfig, labels: ResolvedLabels, name: string, currency: string): CsvCell[][] {
  const rows = data.groups.length > 0 ? data.groups : [data.total];
  const label = (g: SplitGroup) => (g.kind === "total" ? name : g.kind === "day" ? g.key : groupLabel(g, splitBy, labels));
  if (metric === "sales_conversion") return rows.map((g): CsvCell[] => [label(g), g.count, g.base]);
  if (metric === "sales_value") return rows.map((g): CsvCell[] => [label(g), g.values.length > 0 ? moneyTotalsText(g.values, currency) : 0]);
  return rows.map((g): CsvCell[] => [label(g), g.count]);
}

export interface CustomCardBodyProps {
  data: LeadSplit;
  /** Ausente quando os dois períodos não se comparam. */
  previous?: LeadSplit;
  point: ComparePoint;
  config: CardConfig;
  labels: ResolvedLabels;
  /** Moeda da conta. */
  currency: string;
  partialDay: boolean;
  name: string;
  splitHeader: string;
  valueHeader: string;
}

const STACK_TONES: readonly ChartTone[] = ["primary", "chart2", "chart3"];

/** O desenho, sem leitura nenhuma. */
export function CustomCardBody({ data, previous, point, config, labels, currency, partialDay, name, splitHeader, valueHeader }: CustomCardBodyProps) {
  const { metric, splitBy, view } = config;
  const isMoney = metric === "sales_value";
  const isRatio = metric === "sales_conversion";
  // Com corte, quem fechou pode estar entre os que não foram lidos: contagens, sem porcentagem.
  const share = data.truncated ? countOfText : ratioText;
  const main = mainCurrency(data.total.values, currency);
  const amount = (g: SplitGroup) => (isMoney ? totalIn(g.values, main) : g.count);
  const format = (n: number) => (isMoney ? formatMoneyShort(n, main) : formatCount(n));
  const label = (g: SplitGroup) => groupLabel(g, splitBy, labels);
  const { personHref } = useReportsPage();
  const href = (g: SplitGroup) => (splitBy === "member" ? personHref(g.key) : undefined);
  // Dia, faixa, opção e pessoa têm ordem própria (calendário, tempo, cadastro, nome); origem vai pelo tamanho.
  const groups = splitBy === "source" ? [...data.groups].sort(byCount) : data.groups;

  switch (view) {
    case "number": {
      const before = previous?.total;
      const oneCurrency = sameCurrency(data.total.values, before?.values ?? [], main);
      const comparison: Comparison | null =
        before && (!isMoney || oneCurrency)
          ? { current: amount(data.total), previous: amount(before), point, format, ...(isMoney ? { base: before.count } : {}) }
          : null;
      return (
        <StatNumber
          value={isMoney ? moneyTotalsText(data.total.values, main) : formatCount(data.total.count)}
          {...(comparison ? comparisonProps(comparison, partialDay) : {})}
        />
      );
    }
    case "ratio": {
      const base = data.total.base ?? 0;
      const before = previous?.total.base ? ratioText(previous.total.count, previous.total.base) : null;
      return (
        <StatNumber
          value={share(data.total.count, base)}
          comparison={before === null ? undefined : beforeText(before, point, partialDay)}
        />
      );
    }
    case "band": {
      const before = previous?.medianBucket ? bandLabel(previous.medianBucket) : null;
      return (
        <StatNumber
          value={data.medianBucket ? bandLabel(data.medianBucket) : ""}
          comparison={before === null ? undefined : beforeText(before, point, partialDay)}
        />
      );
    }
    case "columns":
    case "line":
      return (
        <TimeSeriesChart
          maxBarWidth={64}
          keepLabelsInside
          kind={view === "line" ? "line" : "column"}
          data={groups.map((g) => ({ date: g.key, value: amount(g) }))}
          series={[{ key: "value", label: view === "line" ? "" : valueHeader, color: CHART_COLORS.primary }]}
          formatValue={isMoney ? (n) => formatMoney(n, main) : formatCount}
          formatAxis={format}
          integerTicks={!isMoney}
          showSinglePoint
          ariaLabel={name}
        />
      );
    case "stacked": {
      const parts = groups.filter((g) => g.count > 0);
      // Mais partes do que a barra única aguenta: as mesmas partes em lista.
      if (parts.length <= MAX_STACKED_PARTS) {
        return (
          <StackedBar
            ariaLabel={name}
            segments={parts.map((g, i) => ({ key: g.key, label: label(g), value: g.count, tone: isLeftover(g) ? "muted" : STACK_TONES[i] }))}
          />
        );
      }
      return <GroupBars groups={groups} amount={amount} label={label} format={format} href={href} name={name} />;
    }
    case "bars":
      if (splitBy === "total") return <TimeBandHistogram ariaLabel={name} bands={groups.map((g) => ({ key: g.key, label: label(g), value: g.count }))} />;
      if (isRatio) {
        return (
          <RatioBars
            ariaLabel={name}
            countsOnly={data.truncated}
            items={groups.map((g) => ({ key: g.key, label: label(g), count: g.count, base: g.base ?? 0, muted: isLeftover(g), href: href(g) }))}
          />
        );
      }
      return <GroupBars groups={groups} amount={amount} label={label} format={format} href={href} name={name} />;
    case "table": {
      const columns: TableColumn<SplitGroup>[] = [
        {
          key: "value",
          header: valueHeader,
          text: (g) => (isRatio ? share(g.count, g.base ?? 0) : isMoney ? moneyTotalsText(g.values, main) : formatCount(g.count)),
          sortValue: amount,
        },
      ];
      return <ReportTable caption={name} rows={groups} rowKey={(g) => g.key} name={{ header: splitHeader, text: label, href }} columns={columns} />;
    }
  }
}

function GroupBars({
  groups,
  amount,
  label,
  format,
  href,
  name,
}: {
  groups: SplitGroup[];
  amount: (g: SplitGroup) => number;
  label: (g: SplitGroup) => string;
  format: (n: number) => string;
  href: (g: SplitGroup) => string | undefined;
  name: string;
}) {
  return (
    <BarList
      ariaLabel={name}
      formatValue={format}
      items={groups.map((g) => ({ key: g.key, label: label(g), value: amount(g), href: href(g), barColor: isLeftover(g) ? CHART_COLORS.context : undefined }))}
    />
  );
}

