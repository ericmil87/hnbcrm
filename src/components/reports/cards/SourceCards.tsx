/** Origem, anúncios e campo da conta. */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { api } from "../../../../convex/_generated/api";
import { capitalizeLabel, labelForCount, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import { campaignLabel, sourceLabel } from "@/components/central/centralFormat";
import { SpendRevenueBars } from "@/components/central/charts";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps } from "@/components/cards/registry";
import { BarList, CHART_COLORS, type BarItem } from "@/components/ui/charts";
import type { CsvCell } from "@/lib/csv";
import { EMPTY, formatCount, formatMoney, formatMoneyShort } from "@/lib/format";
import { countOfText, mainCurrency, moneyTotalsText, percentText, ratioText, totalIn } from "@/lib/reportNumbers";
import {
  centralBlocked,
  selectFields,
  splitBlocked,
  useAccount,
  useCentral,
  useCentralMoney,
  useCentralPair,
  useLeadSplit,
  wanted,
  type CentralData,
  type FieldDef,
  type SplitGroup,
} from "./data";
import { byCount, groupLabel, isLeftover } from "./labels";
import { centralDefinition, centralNote } from "./sourceCopy";
import { cutText, NumberCard, ReportCard, ReportTable, tableSheet, type ReportTableProps } from "./parts";

const NO_SOURCE = "sem_origem";

function withShare(items: BarItem[], total: number): BarItem[] {
  return items.map((item) => ({ ...item, hint: percentText(item.value, total) ?? undefined }));
}

/**
 * De onde vem a origem: a conta que usa Origem e investimento (e tem origem anotada por ele) lê a mesma
 * tabela da Central; as demais, a origem do lead.
 */
function useSourceBasis(card: CardProps) {
  const { account, reads } = useAccount(card);
  const attribution = !!account?.modules.attribution && !centralBlocked(card.filters);
  const central = useCentral(card, { when: attribution });
  const attributed = attribution && !!central.data?.bySource.some((r) => r.source !== NO_SOURCE);
  const settled = !!account && (!attribution || central.status !== "loading");
  return {
    account,
    central: central.data ?? undefined,
    attributed,
    /** Já se sabe que a origem é a do lead. */
    viaLead: settled && !attributed,
    blocked: !attribution && splitBlocked(card.filters),
    reads: [...reads, ...wanted(attribution, central)],
  };
}

export function LeadsBySourceCard(props: CardProps) {
  const { labels } = props;
  const basis = useSourceBasis(props);
  // Com unidade escolhida e sem origem anotada na Central, a divisão por origem do lead não se aplica.
  const blocked = basis.blocked || (basis.viaLead && splitBlocked(props.filters));
  const split = useLeadSplit(props, "new_leads", "source", { when: basis.viaLead && !blocked });
  const bySource = new Map<string, number>();
  for (const row of basis.attributed ? (basis.central?.bySource ?? []) : []) {
    bySource.set(row.source, (bySource.get(row.source) ?? 0) + row.leads);
  }
  const items: BarItem[] = basis.attributed
    ? [...bySource.entries()]
        .filter(([, count]) => count > 0)
        .sort((a, b) => Number(a[0] === NO_SOURCE) - Number(b[0] === NO_SOURCE) || b[1] - a[1])
        .map(([source, value]) => ({ key: source, label: sourceLabel(source), value, barColor: source === NO_SOURCE ? CHART_COLORS.context : undefined }))
    : [...(split.data?.groups ?? [])]
        .sort(byCount)
        .map((g) => ({ key: g.key, label: groupLabel(g, "source", labels), value: g.count, barColor: isLeftover(g) ? CHART_COLORS.context : undefined }));
  const total = items.reduce((sum, i) => sum + i.value, 0);
  const totalText = formatCount(total);
  const contacts = labelForCount(labels.contact, total);
  const truncated = basis.attributed ? basis.central?.truncated : split.data?.truncated;
  return (
    <ReportCard
      card={props}
      {...(basis.attributed ? { definition: centralDefinition(props.widgetId, labels), notes: [centralNote()] } : {})}
      subtitle={t`${totalText} ${contacts} no período`}
      reads={[...basis.reads, ...wanted(basis.viaLead && !blocked, split)]}
      block={blocked ? "filter" : undefined}
      empty={total === 0}
      truncated={truncated}
      truncatedText={basis.attributed ? cutText.central() : cutText.leads()}
      rows={[[t`Origem`, capitalizeLabel(labels.contact.many)], ...items.map((i): CsvCell[] => [i.label, i.value])]}
    >
      <BarList items={withShare(items, total)} formatValue={formatCount} ariaLabel={cardCopy(props.widgetId, labels).title} />
    </ReportCard>
  );
}

// ── O que cada origem trouxe ────────────────────────────────────────────────

const returnText = (roas: number | null, currency: string) => (roas === null ? EMPTY : formatMoney(roas, currency));

type CampaignRow = CentralData["bySource"][number] & { id: string; label: string };

export function SourcePerformanceCard(props: CardProps) {
  const basis = useSourceBasis(props);
  if (basis.attributed && basis.central) return <CampaignTable {...props} basis={basis} central={basis.central} />;
  return <LeadSourceTable {...props} basis={basis} />;
}

type Basis = ReturnType<typeof useSourceBasis>;

const tableHeaders = (l: ResolvedLabels) => {
  const deal = l.deal.one;
  return {
    contacts: capitalizeLabel(l.contact.many),
    deals: capitalizeLabel(l.deal.many),
    became: capitalizeLabel(t`Viraram ${deal}`),
    costPer: capitalizeLabel(t`Custo por ${deal}`),
  };
};

function CampaignTable({ basis, central, ...props }: CardProps & { basis: Basis; central: CentralData }) {
  const money = useCentralMoney(props, basis.account);
  const h = tableHeaders(props.labels);
  const amount = (n: number) => formatMoney(n, money.currency, { fractionDigits: 0 });
  // O gasto é registrado na moeda da conta; venda em outra moeda não se divide por ele.
  const accountCurrency = basis.account?.currency ?? "BRL";
  const cost = (n: number | null) => (n === null ? EMPTY : formatMoney(n, accountCurrency, { fractionDigits: 0 }));
  const oneCurrency = money.currency === accountCurrency;
  const roasOf = (r: CampaignRow) => (oneCurrency ? r.roas : null);
  const rows: CampaignRow[] = central.bySource.map((r) => ({
    ...r,
    id: `${r.source}:${r.campaignKey ?? ""}`,
    label: campaignLabel(r.source, r.campaignName),
  }));
  const spends = rows.some((r) => r.spend > 0);
  const ranked = rows.filter((r) => r.spend > 0 && roasOf(r) !== null).sort((a, b) => (b.roas ?? 0) - (a.roas ?? 0));
  const best = ranked.length >= 2 ? ranked[0] : undefined;
  const worst = ranked.length >= 2 ? ranked[ranked.length - 1] : undefined;
  const returned = (r: CampaignRow) => {
    const { label } = r;
    const spend = cost(r.spend);
    const revenue = amount(r.revenue);
    return t`${label}, ${spend} viraram ${revenue}`;
  };
  const bestText = best ? returned(best) : "";
  const worstText = worst ? returned(worst) : "";
  const table: Pick<ReportTableProps<CampaignRow>, "rows" | "name" | "columns"> = {
    rows,
    name: { header: t`Origem e campanha`, text: (r) => r.label },
    columns: [
      { key: "leads", header: h.contacts, text: (r) => formatCount(r.leads), sortValue: (r) => r.leads, cell: (r) => r.leads },
      { key: "converted", header: h.deals, text: (r) => formatCount(r.converted), sortValue: (r) => r.converted, cell: (r) => r.converted },
      { key: "revenue", header: t`Valor`, text: (r) => amount(r.revenue), sortValue: (r) => r.revenue, cell: (r) => r.revenue },
      ...(spends
        ? [
            { key: "spend", header: t`Gasto`, text: (r: CampaignRow) => cost(r.spend), sortValue: (r: CampaignRow) => r.spend, cell: (r: CampaignRow) => r.spend },
            { key: "cac", header: h.costPer, text: (r: CampaignRow) => (r.spend > 0 ? cost(r.cac) : EMPTY), sortValue: (r: CampaignRow) => (r.spend > 0 ? r.cac : null), cell: (r: CampaignRow) => (r.spend > 0 ? r.cac : null) },
            { key: "roas", header: t`Retorno por real gasto`, text: (r: CampaignRow) => returnText(roasOf(r), accountCurrency), sortValue: roasOf, cell: roasOf },
          ]
        : []),
    ],
  };
  return (
    <ReportCard
      card={props}
      definition={centralDefinition(props.widgetId, props.labels)}
      notes={[centralNote()]}
      subtitle={t`Quem entrou e o que fechou nestas datas: podem ser pessoas diferentes`}
      reads={[...basis.reads, ...money.reads]}
      block={money.unsafe}
      empty={rows.length === 0}
      truncated={central.truncated}
      truncatedText={cutText.central()}
      rows={tableSheet(table)}
    >
      {best && worst && (
        <dl className="mb-4 grid gap-2 text-sm sm:grid-cols-2">
          <div className="rounded-field bg-surface-sunken p-3">
            <dt className="text-text-muted"><Trans>Melhor retorno</Trans></dt>
            <dd className="text-text-primary tabular-nums">{bestText}</dd>
          </div>
          <div className="rounded-field bg-surface-sunken p-3">
            <dt className="text-text-muted"><Trans>Pior retorno</Trans></dt>
            <dd className="text-text-primary tabular-nums">{worstText}</dd>
          </div>
        </dl>
      )}
      <ReportTable {...table} caption={cardCopy(props.widgetId, props.labels).title} rowKey={(r) => r.id} initialSort={{ key: "revenue", dir: "desc" }} />
    </ReportCard>
  );
}

function LeadSourceTable({ basis, ...props }: CardProps & { basis: Basis }) {
  const { labels } = props;
  const blocked = basis.blocked || (basis.viaLead && splitBlocked(props.filters));
  const when = basis.viaLead && !blocked;
  const outcome = useLeadSplit(props, "sales_conversion", "source", { when });
  const value = useLeadSplit(props, "sales_value", "source", { when });
  const currency = basis.account?.currency ?? "BRL";
  const h = tableHeaders(labels);
  const values = new Map((value.data?.groups ?? []).map((g) => [g.key, g.values]));
  // Origem que só teve venda de quem entrou antes também conta no valor.
  const groups = [...(outcome.data?.groups ?? [])];
  for (const g of value.data?.groups ?? []) {
    if (g.values.length > 0 && !groups.some((o) => o.key === g.key)) groups.push({ ...g, count: 0, base: 0 });
  }
  const base = (g: SplitGroup) => g.base ?? 0;
  const rows = groups.sort((a, b) => Number(isLeftover(a)) - Number(isLeftover(b)) || base(b) - base(a));
  // Com corte, quem fechou pode estar entre os que não foram lidos: contagens, sem porcentagem.
  const share = outcome.data?.truncated ? countOfText : ratioText;
  const hasValue = [...values.values()].some((v) => v.length > 0);
  const main = mainCurrency(value.data?.total.values ?? [], currency);
  const table: Pick<ReportTableProps<SplitGroup>, "rows" | "name" | "columns"> = {
    rows,
    name: { header: t`Origem`, text: (g) => groupLabel(g, "source", labels) },
    columns: [
      { key: "base", header: h.contacts, text: (g) => formatCount(base(g)), sortValue: base, cell: base },
      { key: "won", header: h.became, text: (g) => (base(g) === 0 ? EMPTY : share(g.count, base(g))), sortValue: (g) => g.count, cell: (g) => g.count },
      ...(hasValue
        ? [
            {
              key: "value",
              header: t`Valor`,
              text: (g: SplitGroup) => (values.get(g.key)?.length ? moneyTotalsText(values.get(g.key) ?? [], main) : EMPTY),
              sortValue: (g: SplitGroup) => totalIn(values.get(g.key) ?? [], main),
            },
          ]
        : []),
    ],
  };
  return (
    <ReportCard
      card={props}
      subtitle={hasValue ? t`O valor é do que fechou nestas datas, mesmo de quem entrou antes` : undefined}
      reads={[...basis.reads, ...wanted(when, outcome), ...wanted(when, value)]}
      block={blocked ? "filter" : undefined}
      empty={rows.length === 0}
      truncated={outcome.data?.truncated || value.data?.truncated}
      truncatedText={cutText.leads()}
      rows={tableSheet(table)}
    >
      <ReportTable {...table} caption={cardCopy(props.widgetId, labels).title} rowKey={(g) => g.key} initialSort={{ key: "base", dir: "desc" }} />
    </ReportCard>
  );
}

// ── Anúncios ────────────────────────────────────────────────────────────────

const VISIBLE_CAMPAIGNS = 8;

/** O gasto é registrado na moeda da conta: `currency` é sempre ela, seja qual for a da venda. */
function useAds(card: CardProps, compare: boolean) {
  const { account, reads } = useAccount(card);
  const pair = useCentralPair(card, { compare });
  return { ...pair, account, currency: account?.currency ?? "BRL", reads: [...reads, ...pair.reads] };
}

const noSpendText = () =>
  t`Nenhum gasto registrado neste período. Registre quanto gastou em Configurações, Unidades e departamentos, para ver o custo e o retorno.`;

export function AdSpendCard(props: CardProps) {
  const { account, current, currency, reads, block } = useAds(props, false);
  const money = useCentralMoney(props, account);
  // Só na mesma moeda o gasto e a venda cabem na mesma escala.
  const withRevenue = !money.unsafe && money.currency === currency;
  const onlySpend =
    money.unsafe === "currency_cut"
      ? t`Há vendas demais neste período para conferir a moeda: aqui aparece só o gasto.`
      : t`Houve vendas em outra moeda: aqui aparece só o gasto.`;
  const spend = current?.totals.spend ?? 0;
  const campaigns = (current?.bySource ?? []).filter((r) => r.spend > 0).sort((a, b) => b.spend - a.spend);
  const items = campaigns.slice(0, VISIBLE_CAMPAIGNS).map((r) => ({
    key: `${r.source}:${r.campaignKey ?? ""}`,
    label: campaignLabel(r.source, r.campaignName),
    spend: r.spend,
    revenue: r.revenue,
  }));
  const spendText = formatMoneyShort(spend, currency);
  const format = (n: number) => formatMoneyShort(n, currency);
  const hidden = campaigns.length - items.length;
  return (
    <ReportCard
      card={props}
      subtitle={withRevenue ? t`${spendText} no período, e o que cada campanha trouxe` : t`${spendText} no período`}
      notes={withRevenue ? undefined : [onlySpend]}
      definition={withRevenue ? centralDefinition(props.widgetId, props.labels) : undefined}
      reads={[...reads, ...money.reads]}
      block={block}
      empty={spend === 0}
      emptyText={noSpendText()}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={[
        [t`Campanha`, t`Gasto`, ...(withRevenue ? [t`Valor`] : [])],
        ...campaigns.map((r): CsvCell[] => [campaignLabel(r.source, r.campaignName), r.spend, ...(withRevenue ? [r.revenue] : [])]),
      ]}
    >
      {withRevenue ? (
        <SpendRevenueBars items={items} formatValue={format} />
      ) : (
        <BarList
          items={items.map((i) => ({ key: i.key, label: i.label, value: i.spend }))}
          formatValue={format}
          ariaLabel={cardCopy(props.widgetId, props.labels).title}
        />
      )}
      {hidden > 0 && (
        <p className="mt-3 text-xs text-text-muted tabular-nums">
          {hidden === 1 ? <Trans>Mais {hidden} campanha na planilha.</Trans> : <Trans>Mais {hidden} campanhas na planilha.</Trans>}
        </p>
      )}
    </ReportCard>
  );
}

export function CostPerSaleCard(props: CardProps) {
  const { account, current, previous, point, truncated, previousCut, currency, reads, block } = useAds(props, true);
  const cac = current?.totals.cac ?? null;
  const before = previous?.totals.cac ?? null;
  const paid = current?.totals.paidConverted ?? 0;
  const paidText = formatCount(paid);
  const deals = labelForCount(props.labels.deal, paid);
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ reads, block, truncated, previousCut }}
      value={cac === null ? EMPTY : formatMoney(cac, currency)}
      comparison={
        cac !== null && before !== null
          ? { current: cac, previous: before, point, format: (n) => formatMoney(n, currency), base: previous?.totals.paidConverted }
          : undefined
      }
      note={cac === null ? undefined : t`${paidText} ${deals} de campanhas pagas`}
      empty={cac === null}
      emptyText={current?.totals.spend ? noPaidSaleText(props.labels) : noSpendText()}
      truncatedText={cutText.central()}
      rows={[[cardCopy(props.widgetId, props.labels).title, cac]]}
    />
  );
}

function noPaidSaleText(l: ResolvedLabels): string {
  const deals = l.deal.many;
  return t`Houve gasto, mas ainda sem ${deals} de campanhas pagas no período.`;
}

export function AdReturnCard(props: CardProps) {
  const { account, current, previous, point, truncated, previousCut, currency, reads, block } = useAds(props, true);
  const money = useCentralMoney(props, account, { compare: true });
  // Venda em outra moeda não se divide pelo gasto, que está na da conta.
  const noReturn = money.unsafe ?? (money.currency !== currency ? "other_currency" : undefined);
  const roas = current?.totals.roas ?? null;
  const before = previous?.totals.roas ?? null;
  const one = formatMoney(1, currency, { fractionDigits: 0 });
  return (
    <NumberCard
      card={props}
      account={account}
      definition={centralDefinition(props.widgetId, props.labels)}
      measure={{ reads: [...reads, ...money.reads], block: block ?? noReturn, truncated, previousCut }}
      value={roas === null ? EMPTY : formatMoney(roas, currency)}
      comparison={
        roas !== null && before !== null && money.comparable
          ? { current: roas, previous: before, point, format: (n) => formatMoney(n, currency), base: previous?.totals.paidConverted }
          : undefined
      }
      note={t`para cada ${one} gasto`}
      empty={roas === null}
      emptyText={noSpendText()}
      truncatedText={cutText.central()}
      rows={[[cardCopy(props.widgetId, props.labels).title, roas]]}
    />
  );
}

// ── Campo da conta ──────────────────────────────────────────────────────────

/** Abaixo disto o campo diz pouco: tenta o próximo. */
const FILLED_ENOUGH = 0.3;

const filledShare = (data: { total: { count: number }; groups: SplitGroup[] } | null | undefined) => {
  if (!data || data.total.count === 0) return 0;
  const empty = data.groups.find((g) => g.kind === "empty")?.count ?? 0;
  return (data.total.count - empty) / data.total.count;
};

export function ByCustomFieldCard(props: CardProps) {
  const { labels, filters } = props;
  const blocked = splitBlocked(filters);
  const defs = useCardQuery(api.fieldDefinitions.getFieldDefinitions, { organizationId: props.organizationId });
  const fields = selectFields((defs.data ?? []) as FieldDef[]).slice(0, 3);
  // Um campo por vez: o segundo só é lido quando o primeiro está quase vazio.
  const usable = (index: number) => !blocked && fields.length > index;
  const first = useLeadSplit(props, "new_leads", "custom_field", { fieldKey: fields[0]?.key, when: usable(0) });
  const trySecond = usable(1) && first.status === "ready" && !!first.data?.total.count && filledShare(first.data) < FILLED_ENOUGH;
  const second = useLeadSplit(props, "new_leads", "custom_field", { fieldKey: fields[1]?.key, when: trySecond });
  const tryThird = usable(2) && trySecond && second.status === "ready" && filledShare(second.data) < FILLED_ENOUGH;
  const third = useLeadSplit(props, "new_leads", "custom_field", { fieldKey: fields[2]?.key, when: tryThird });
  const tried = [
    { field: fields[0], read: first },
    ...(trySecond ? [{ field: fields[1], read: second }] : []),
    ...(tryThird ? [{ field: fields[2], read: third }] : []),
  ];
  const best = tried.reduce((a, b) => (filledShare(b.read.data) > filledShare(a.read.data) ? b : a));
  const groups = best.read.data?.groups ?? [];
  const total = best.read.data?.total.count ?? 0;
  const items = groups
    .filter((g) => g.kind === "option" || g.count > 0)
    .map((g) => ({ key: g.key, label: groupLabel(g, "custom_field", labels), value: g.count, barColor: isLeftover(g) ? CHART_COLORS.context : undefined }));
  const contacts = labels.contact.many;
  const fieldName = best.field?.name ?? "";
  const title = best.field ? capitalizeLabel(t`${contacts} por ${fieldName}`) : undefined;
  const hasFields = fields.length > 0;
  return (
    <ReportCard
      card={props}
      title={title}
      subtitle={t`Campo personalizado da sua conta`}
      reads={[defs, ...(usable(0) ? tried.map((x) => x.read) : [])]}
      block={blocked ? "filter" : undefined}
      empty={!hasFields || total === 0 || filledShare(best.read.data) === 0}
      emptyText={
        !hasFields
          ? t`Crie um campo de seleção em Configurações para dividir por ele aqui.`
          : total > 0
            ? t`Ninguém preencheu ${fieldName} no período. Preencha o campo e a divisão aparece aqui.`
            : undefined
      }
      truncated={best.read.data?.truncated}
      truncatedText={cutText.leads()}
      rows={[[fieldName, capitalizeLabel(contacts)], ...items.map((i): CsvCell[] => [i.label, i.value])]}
    >
      <BarList items={withShare(items, total)} formatValue={formatCount} ariaLabel={title ?? ""} />
    </ReportCard>
  );
}
