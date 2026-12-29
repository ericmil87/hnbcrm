import { LOST_REASON_LABELS } from "@/lib/lostReasonLabels";
import { isLostReasonKey } from "../../../convex/lib/lostReasons";
import { Megaphone, Wallet, TrendingUp, UserPlus, Info } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { KpiCard, SectionCard, type CentralDashboard } from "./CentralKpi";
import { BarList, SpendRevenueBars } from "./charts";
import { SortableTable, type Column } from "./SortableTable";
import { campaignLabel, formatBRL, formatInt, formatPct, formatRoas } from "./centralFormat";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

type SourceRow = CentralDashboard["bySource"][number] & { id: string; label: string };

export function MarketingTab({ data, showSpend }: { data: CentralDashboard; showSpend: boolean }) {
  const t = data.totals;
  const rows: SourceRow[] = data.bySource.map((r) => ({
    ...r,
    id: `${r.source}:${r.campaignKey ?? ""}`,
    label: campaignLabel(r.source, r.campaignName),
  }));

  // Melhor e pior ROAS só entre campanhas com investimento (e só se houver 2+).
  const withRoas = rows.filter((r) => r.spend > 0 && r.roas !== null);
  let bestId: string | null = null;
  let worstId: string | null = null;
  if (withRoas.length >= 2) {
    const sorted = [...withRoas].sort((a, b) => (b.roas ?? 0) - (a.roas ?? 0));
    bestId = sorted[0].id;
    worstId = sorted[sorted.length - 1].id;
  }
  const best = rows.find((r) => r.id === bestId);
  const worst = rows.find((r) => r.id === worstId);
  const bestRoas = formatRoas(best?.roas);
  const bestSpend = formatBRL(best?.spend);
  const bestRevenue = formatBRL(best?.revenue);
  const worstRoas = formatRoas(worst?.roas);
  const worstSpend = formatBRL(worst?.spend);
  const worstRevenue = formatBRL(worst?.revenue);
  const paidRevenueText = formatBRL(t.paidRevenue);
  const paidConvertedText = formatInt(t.paidConverted);
  const lostText = formatInt(t.lost);

  const conv = (r: SourceRow) => (r.leads > 0 ? r.converted / r.leads : null);

  const columns: Column<SourceRow>[] = [
    {
      key: "label",
      header: tr`Origem / campanha`,
      sortValue: (r) => r.label,
      render: (r) => (
        <span className="flex items-center gap-2">
          <span className="max-w-[260px] truncate font-medium text-text-primary" title={r.label}>
            {r.label}
          </span>
          {r.id === bestId && <Badge variant="success"><Trans>Melhor ROAS</Trans></Badge>}
          {r.id === worstId && <Badge variant="error"><Trans>Pior ROAS</Trans></Badge>}
        </span>
      ),
    },
    ...(showSpend
      ? ([{ key: "spend", header: tr`Gasto`, align: "right", sortValue: (r) => r.spend, render: (r) => formatBRL(r.spend) }] as Column<SourceRow>[])
      : []),
    { key: "leads", header: tr`Leads`, align: "right", sortValue: (r) => r.leads, render: (r) => formatInt(r.leads) },
    { key: "converted", header: tr`Reservas`, align: "right", sortValue: (r) => r.converted, render: (r) => formatInt(r.converted) },
    { key: "conversion", header: tr`Conversão`, align: "right", sortValue: conv, render: (r) => formatPct(conv(r)) },
    {
      key: "revenue",
      header: tr`Receita`,
      align: "right",
      sortValue: (r) => r.revenue,
      render: (r) => <span className="font-semibold text-text-primary">{formatBRL(r.revenue)}</span>,
    },
    ...(showSpend
      ? ([
          // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
          { key: "cac", header: "CAC", align: "right", sortValue: (r) => r.cac, render: (r) => formatBRL(r.cac) },
          {
            key: "roas",
            // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
            header: "ROAS",
            align: "right",
            sortValue: (r) => r.roas,
            render: (r) => <span className="font-semibold text-text-primary">{formatRoas(r.roas)}</span>,
          },
        ] as Column<SourceRow>[])
      : []),
  ];

  const spendItems = rows
    .filter((r) => r.spend > 0)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 8)
    .map((r) => ({
      key: r.id,
      label: r.label,
      spend: r.spend,
      revenue: r.revenue,
      hint: r.roas !== null ? `ROAS ${formatRoas(r.roas)}` : undefined,
    }));

  return (
    <div className="space-y-4 md:space-y-6">
      {showSpend ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard icon={Wallet} label={tr`Investimento`} value={formatBRL(t.spend)} hint={tr`em mídia no período`} />
          <KpiCard icon={TrendingUp} label={tr`Receita`} value={formatBRL(t.revenue)} hint={tr`das reservas fechadas`} emphasis />
          <KpiCard
            icon={Megaphone}
            label={tr`ROAS (mídia paga)`}
            value={formatRoas(t.roas)}
            hint={tr`${paidRevenueText} de receita de campanhas pagas ÷ investimento`}
            emphasis
          />
          <KpiCard
            icon={UserPlus}
            label={tr`CAC (mídia paga)`}
            value={formatBRL(t.cac)}
            hint={
              t.paidConverted === 1
                ? tr`investimento ÷ ${paidConvertedText} reserva de mídia paga`
                : tr`investimento ÷ ${paidConvertedText} reservas de mídia paga`
            }
          />
        </div>
      ) : (
        <div className="flex items-start gap-3 rounded-card border border-border bg-surface-raised p-4 text-sm text-text-secondary">
          <Info size={18} className="mt-0.5 shrink-0 text-semantic-info" aria-hidden="true" />
          <p>
            <Trans>Para ver gasto, CAC e ROAS, ligue o módulo <strong className="text-text-primary">Origem e investimento</strong> em Configurações → Unidades e departamentos e registre o investimento em mídia.</Trans>
          </p>
        </div>
      )}

      {best && worst && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-card border border-semantic-success/30 bg-semantic-success/5 p-4">
            <p className="text-xs font-medium text-semantic-success"><Trans>Melhor retorno</Trans></p>
            <p className="mt-1 truncate font-semibold text-text-primary" title={best.label}>{best.label}</p>
            <p className="mt-0.5 text-sm text-text-secondary tabular-nums">
              <Trans>{bestRoas} · {bestSpend} viraram {bestRevenue}</Trans>
            </p>
          </div>
          <div className="rounded-card border border-semantic-error/30 bg-semantic-error/5 p-4">
            <p className="text-xs font-medium text-semantic-error"><Trans>Pior retorno</Trans></p>
            <p className="mt-1 truncate font-semibold text-text-primary" title={worst.label}>{worst.label}</p>
            <p className="mt-0.5 text-sm text-text-secondary tabular-nums">
              <Trans>{worstRoas} · {worstSpend} viraram {worstRevenue}</Trans>
            </p>
          </div>
        </div>
      )}

      <SectionCard title={tr`Por origem e campanha`} subtitle={tr`De onde vieram os leads e quanto cada campanha trouxe`}>
        {rows.length === 0 ? (
          <p className="py-4 text-sm text-text-muted"><Trans>Nenhum lead nem investimento no período.</Trans></p>
        ) : (
          <SortableTable
            caption={tr`Desempenho por origem e campanha`}
            rows={rows}
            columns={columns}
            rowKey={(r) => r.id}
            initialSort={{ key: showSpend ? "roas" : "revenue", dir: "desc" }}
          />
        )}
      </SectionCard>

      <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-2">
        {showSpend && (
          <SectionCard title={tr`Gasto × receita`} subtitle={tr`Campanhas com investimento no período`}>
            <SpendRevenueBars items={spendItems} formatValue={formatBRL} />
          </SectionCard>
        )}
        <SectionCard
          title={tr`Motivos de perda`}
          subtitle={t.lost > 0 ? tr`${lostText} leads não convertidos no período` : tr`Por que o lead não reservou`}
        >
          <BarList
            items={data.lostReasons.map((r) => ({
              key: r.reason,
              label: isLostReasonKey(r.lossReasonKey) ? LOST_REASON_LABELS[r.lossReasonKey] : r.reason,
              value: r.count,
              hint: t.lost > 0 ? formatPct(r.count / t.lost) : undefined,
              barColor: "var(--text-muted)",
            }))}
            formatValue={formatInt}
            ariaLabel={tr`Motivos de perda`}
            emptyText={tr`Nenhuma perda registrada no período.`}
          />
        </SectionCard>
      </div>
    </div>
  );
}
