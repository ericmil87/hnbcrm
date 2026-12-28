/** Equipe no período. Ordem de nome, nunca de colocação: o objetivo é achar onde ajudar. */
import { t } from "@lingui/core/macro";
import { capitalizeLabel, labelForCount } from "../../../../convex/lib/orgLabels";
import { cardCopy } from "@/components/cards/cardCopy";
import type { CardProps } from "@/components/cards/registry";
import { BarList, CHART_COLORS, StackedBar } from "@/components/ui/charts";
import type { CsvCell } from "@/lib/csv";
import { formatCount } from "@/lib/format";
import { countOfText, moneyTotalsText, percentText, ratioText } from "@/lib/reportNumbers";
import { useReportsPage } from "../reportsContext";
import { splitBlocked, useAccount, useCentralPair, useLeadSplit, wanted, type CentralData } from "./data";
import { groupLabel, isLeftover, noOwnerLabel } from "./labels";
import { cutText, ReportCard, ReportTable, tableSheet, type ReportTableProps } from "./parts";

function useByMember(card: CardProps, metric: "sales_value" | "lost_leads") {
  const blocked = splitBlocked(card.filters);
  const split = useLeadSplit(card, metric, "member", { when: !blocked });
  return { blocked, data: split.data ?? undefined, reads: wanted(!blocked, split) };
}

export function SalesByMemberCard(props: CardProps) {
  const { labels } = props;
  const { account, reads } = useAccount(props);
  const { personHref } = useReportsPage();
  const { blocked, data, reads: splitReads } = useByMember(props, "sales_value");
  const total = data?.total.count ?? 0;
  const totalText = formatCount(total);
  const deals = labelForCount(labels.deal, total);
  const currency = account?.currency ?? "BRL";
  const groups = data?.groups ?? [];
  return (
    <ReportCard
      card={props}
      subtitle={t`${totalText} ${deals} no período, em ordem de nome`}
      reads={[...reads, ...splitReads]}
      block={blocked ? "filter" : undefined}
      empty={total === 0}
      truncated={data?.truncated}
      truncatedText={cutText.leads()}
      rows={[
        [capitalizeLabel(labels.member.one), capitalizeLabel(labels.deal.many), t`Valor`],
        ...groups.map((g): CsvCell[] => [groupLabel(g, "member", labels), g.count, g.values.length > 0 ? moneyTotalsText(g.values, currency) : null]),
      ]}
    >
      <BarList
        items={groups.map((g) => ({
          key: g.key,
          label: groupLabel(g, "member", labels),
          value: g.count,
          href: personHref(g.key),
          hint: g.values.length > 0 ? moneyTotalsText(g.values, currency) : undefined,
          barColor: isLeftover(g) ? CHART_COLORS.context : undefined,
        }))}
        formatValue={formatCount}
        ariaLabel={cardCopy(props.widgetId, labels).title}
      />
    </ReportCard>
  );
}

export function LostByMemberCard(props: CardProps) {
  const { labels } = props;
  const { blocked, data, reads } = useByMember(props, "lost_leads");
  const { personHref } = useReportsPage();
  const total = data?.total.count ?? 0;
  const groups = data?.groups ?? [];
  return (
    <ReportCard
      card={props}
      reads={reads}
      block={blocked ? "filter" : undefined}
      empty={total === 0}
      emptyText={t`Nenhuma perda registrada no período.`}
      truncated={data?.truncated}
      truncatedText={cutText.leads()}
      rows={[
        [capitalizeLabel(labels.member.one), capitalizeLabel(labels.contact.many)],
        ...groups.map((g): CsvCell[] => [groupLabel(g, "member", labels), g.count]),
      ]}
    >
      <BarList
        items={groups.map((g) => ({ key: g.key, label: groupLabel(g, "member", labels), value: g.count, href: personHref(g.key), barColor: CHART_COLORS.context }))}
        formatValue={formatCount}
        ariaLabel={cardCopy(props.widgetId, labels).title}
      />
    </ReportCard>
  );
}

type Responder = CentralData["byResponder"][number];

export function ServiceByMemberCard(props: CardProps) {
  const { labels } = props;
  const { current, reads, block } = useCentralPair(props, { compare: false });
  const { personHref } = useReportsPage();
  const nameOf = (r: Responder) => (r.memberId ? r.name : r.type === "ai" ? t`Atendimento da IA` : noOwnerLabel(labels));
  const rows = [...(current?.byResponder ?? [])].sort(
    (a, b) => Number(a.memberId === null) - Number(b.memberId === null) || nameOf(a).localeCompare(nameOf(b))
  );
  const conversationsOf = (type: Responder["type"]) => rows.filter((r) => r.type === type).reduce((sum, r) => sum + r.conversations, 0);
  const deals = capitalizeLabel(labels.deal.many);
  const withAi = conversationsOf("ai");
  const all = withAi + conversationsOf("human");
  const of = countOfText(withAi, all);
  const percent = percentText(withAi, all);
  const dealsWord = labels.deal.many;
  const table: Pick<ReportTableProps<Responder>, "rows" | "name" | "columns"> = {
    rows,
    name: {
      header: capitalizeLabel(labels.member.one),
      text: nameOf,
      note: (r) => (r.type === "ai" && r.memberId ? t`agente de IA` : undefined),
      href: (r) => (r.memberId ? personHref(r.memberId) : undefined),
    },
    columns: [
      { key: "conversations", header: t`Conversas`, text: (r) => formatCount(r.conversations), sortValue: (r) => r.conversations, cell: (r) => r.conversations },
      { key: "converted", header: deals, text: (r) => ratioText(r.converted, r.conversations), sortValue: (r) => r.converted, cell: (r) => r.converted },
    ],
  };
  return (
    <ReportCard
      card={props}
      subtitle={percent ? t`A IA ficou com ${of} conversas (${percent})` : t`A IA ficou com ${of} conversas`}
      reads={reads}
      block={block}
      empty={rows.length === 0}
      emptyText={t`Nenhuma conversa no período.`}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={tableSheet(table)}
    >
      <div className="mb-4">
        <StackedBar
          ariaLabel={t`Conversas com a IA e com a equipe`}
          segments={[
            { key: "ai", label: t`Conversas com a IA`, value: withAi, tone: "primary" },
            { key: "human", label: t`Conversas com a equipe`, value: all - withAi, tone: "muted" },
          ]}
        />
      </div>
      <ReportTable
        {...table}
        caption={cardCopy(props.widgetId, labels).title}
        rowKey={(r) => r.memberId ?? `none-${r.type}`}
      />
      <p className="mt-2 text-xs text-text-muted">{t`Conversas do período que viraram ${dealsWord}, sobre o total de conversas de cada linha.`}</p>
    </ReportCard>
  );
}
