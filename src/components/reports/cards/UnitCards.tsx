/** Unidades (hotéis, lojas, clínicas): só com o módulo ligado. */
import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { api } from "../../../../convex/_generated/api";
import { capitalizeLabel } from "../../../../convex/lib/orgLabels";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps } from "@/components/cards/registry";
import { BarList } from "@/components/ui/charts";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { CsvCell } from "@/lib/csv";
import { EMPTY, formatCount, formatMoney, formatMoneyShort } from "@/lib/format";
import { useAccount, useCentralMoney, useCentralPair, type CentralData } from "./data";
import { centralDefinition } from "./sourceCopy";
import { cutText, ReportCard, ReportTable, tableSheet, type ReportTableProps } from "./parts";

type UnitRow = CentralData["byUnit"][number] & { onboarding: boolean };

const noUnits = () => t`Nenhuma unidade cadastrada. Cadastre em Configurações, Unidades e departamentos, para ver o desempenho de cada uma.`;

function useUnitRows(card: CardProps) {
  const { account, reads } = useAccount(card);
  const { current, reads: central, block } = useCentralPair(card, { compare: false });
  const units = useCardQuery(api.units.listUnits, { organizationId: card.organizationId });
  const money = useCentralMoney(card, account);
  const onboarding = new Set((units.data ?? []).filter((u) => u.status === "onboarding").map((u) => u._id as string));
  const rows: UnitRow[] = (current?.byUnit ?? []).map((r) => ({
    ...r,
    name: r.unitId ? r.name : t`Sem unidade`,
    onboarding: !!r.unitId && onboarding.has(r.unitId),
  }));
  return { account, current, rows, money, block, reads: [...reads, ...central, units, ...money.reads] };
}

export function UnitSalesCard(props: CardProps) {
  const [metric, setMetric] = useState<"count" | "value">("count");
  const { current, rows, money, block, reads } = useUnitRows(props);
  const deals = capitalizeLabel(props.labels.deal.many);
  const byValue = metric === "value" && !money.unsafe;
  const valueOf = (r: UnitRow) => (byValue ? r.revenue : r.converted);
  const sorted = [...rows].sort((a, b) => valueOf(b) - valueOf(a));
  // Unidade em implantação sem movimento não ocupa linha: vira uma frase.
  const quiet = sorted.filter((r) => r.onboarding && r.converted === 0);
  const items = sorted
    .filter((r) => !quiet.includes(r))
    .map((r) => ({
      key: r.unitId ?? "none",
      label: r.name,
      value: valueOf(r),
      dotColor: r.color,
      barColor: r.color,
      hint: r.onboarding ? t`em implantação` : undefined,
    }));
  const waiting = quiet.length;
  return (
    <ReportCard
      card={props}
      definition={centralDefinition(props.widgetId, props.labels)}
      reads={reads}
      block={block}
      empty={rows.length === 0}
      emptyText={noUnits()}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={[
        [t`Unidade`, deals, ...(money.unsafe ? [] : [t`Valor`])],
        ...sorted.map((r): CsvCell[] => [r.name, r.converted, ...(money.unsafe ? [] : [r.revenue])]),
      ]}
    >
      {!money.unsafe && (
        <div className="mb-3 print:hidden">
          <SegmentedControl
            size="sm"
            ariaLabel={t`O que comparar entre as unidades`}
            value={metric}
            onValueChange={(v) => setMetric(v as "count" | "value")}
            options={[
              { value: "count", label: deals },
              { value: "value", label: t`Valor` },
            ]}
          />
        </div>
      )}
      <BarList
        items={items}
        formatValue={(n) => (byValue ? formatMoneyShort(n, money.currency) : formatCount(n))}
        ariaLabel={cardCopy(props.widgetId, props.labels).title}
      />
      {waiting > 0 && (
        <p className="mt-3 text-xs text-text-muted tabular-nums">
          {waiting === 1 ? (
            <Trans>{waiting} unidade em implantação, ainda sem movimento.</Trans>
          ) : (
            <Trans>{waiting} unidades em implantação, ainda sem movimento.</Trans>
          )}
        </p>
      )}
    </ReportCard>
  );
}

export function UnitPerformanceCard(props: CardProps) {
  const { account, current, rows, money, block, reads } = useUnitRows(props);
  const { labels } = props;
  const deal = labels.deal.one;
  const amount = (n: number) => formatMoney(n, money.currency, { fractionDigits: 0 });
  // O gasto é registrado na moeda da conta; venda em outra moeda não se divide por ele.
  const accountCurrency = account?.currency ?? "BRL";
  const cost = (n: number) => formatMoney(n, accountCurrency, { fractionDigits: 0 });
  const oneCurrency = money.currency === accountCurrency;
  const roasText = (n: number | null) => (n === null || !oneCurrency ? EMPTY : formatMoney(n, accountCurrency));
  const roasOf = (r: UnitRow) => (oneCurrency ? r.roas : null);
  const spends = !!account?.modules.attribution && rows.some((r) => r.spend > 0);
  const sorted = [...rows].sort((a, b) => b.revenue - a.revenue);
  const table: Pick<ReportTableProps<UnitRow>, "rows" | "name" | "columns"> = {
    rows: sorted,
    name: { header: t`Unidade`, text: (r) => r.name, color: (r) => r.color, note: (r) => (r.onboarding ? t`em implantação` : undefined) },
    columns: [
      { key: "leads", header: capitalizeLabel(labels.contact.many), text: (r) => formatCount(r.leads), sortValue: (r) => r.leads, cell: (r) => r.leads },
      { key: "converted", header: capitalizeLabel(labels.deal.many), text: (r) => formatCount(r.converted), sortValue: (r) => r.converted, cell: (r) => r.converted },
      { key: "revenue", header: t`Valor`, text: (r) => amount(r.revenue), sortValue: (r) => r.revenue, cell: (r) => r.revenue },
      {
        key: "avg",
        header: capitalizeLabel(t`Valor médio por ${deal}`),
        text: (r) => (r.converted > 0 ? amount(r.avgTicket) : EMPTY),
        sortValue: (r) => (r.converted > 0 ? r.avgTicket : null),
        cell: (r) => (r.converted > 0 ? r.avgTicket : null),
      },
      ...(spends
        ? [
            { key: "spend", header: t`Gasto`, text: (r: UnitRow) => cost(r.spend), sortValue: (r: UnitRow) => r.spend, cell: (r: UnitRow) => r.spend },
            { key: "roas", header: t`Retorno por real gasto`, text: (r: UnitRow) => roasText(r.roas), sortValue: roasOf, cell: roasOf },
          ]
        : []),
    ],
  };
  const totals = current?.totals;
  return (
    <ReportCard
      card={props}
      definition={centralDefinition(props.widgetId, props.labels)}
      reads={reads}
      block={block ?? money.unsafe}
      empty={rows.length === 0}
      emptyText={noUnits()}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={tableSheet(table)}
    >
      <ReportTable
        {...table}
        caption={cardCopy(props.widgetId, labels).title}
        rowKey={(r) => r.unitId ?? "none"}
        initialSort={{ key: "revenue", dir: "desc" }}
        total={
          totals && {
            label: t`Total`,
            texts: [
              formatCount(totals.leads),
              formatCount(totals.converted),
              amount(totals.revenue),
              totals.converted > 0 ? amount(totals.avgTicket) : EMPTY,
              ...(spends ? [cost(rows.reduce((sum, r) => sum + r.spend, 0)), roasText(totals.roas)] : []),
            ],
          }
        }
      />
    </ReportCard>
  );
}
