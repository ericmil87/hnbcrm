import {
  MessagesSquare,
  Target,
  BedDouble,
  Percent,
  Wallet,
  Receipt,
  Timer,
  Bot,
  ArrowRightLeft,
  Inbox,
} from "lucide-react";
import { KpiCard, SectionCard, type CentralDashboard } from "./CentralKpi";
import { BarList, CHART_COLORS, TimeSeriesChart } from "./charts";
import {
  contactKindLabel,
  formatBRL,
  formatCompactBRL,
  formatDuration,
  formatInt,
  formatPct,
} from "./centralFormat";
import { t as tr } from "@lingui/core/macro";

export function OverviewTab({ data }: { data: CentralDashboard }) {
  const t = data.totals;
  const conversion = t.leads > 0 ? t.converted / t.leads : null;
  const nonLead = data.contactKinds.filter((k) => k.kind !== "lead").reduce((s, k) => s + k.count, 0);
  const leadsText = formatInt(t.leads);
  const convertedText = formatInt(t.converted);
  const lostText = formatInt(t.lost);
  const transfersText = formatInt(t.transfers);
  const revenueText = formatBRL(t.revenue);
  const nonLeadText = formatInt(nonLead);
  const conversationsText = formatInt(t.conversations);
  const nonLeadPctText = t.conversations > 0 ? formatPct(nonLead / t.conversations) : "";

  return (
    <div className="space-y-4 md:space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <KpiCard icon={MessagesSquare} label={tr`Conversas`} value={formatInt(t.conversations)} hint={tr`iniciadas no período`} />
        <KpiCard icon={Target} label={tr`Leads`} value={formatInt(t.leads)} hint={tr`contatos com intenção de reserva`} />
        <KpiCard
          icon={BedDouble}
          label={tr`Reservas`}
          value={formatInt(t.converted)}
          hint={t.lost > 0 ? tr`${lostText} não convertidos` : tr`fechadas no período`}
          emphasis
        />
        <KpiCard icon={Percent} label={tr`Conversão`} value={formatPct(conversion)} hint={tr`reservas ÷ leads`} emphasis />
        <KpiCard icon={Wallet} label={tr`Receita`} value={formatBRL(t.revenue)} hint={tr`das reservas fechadas`} emphasis />
        <KpiCard icon={Receipt} label={tr`Ticket médio`} value={t.converted > 0 ? formatBRL(t.avgTicket) : "—"} hint={tr`por reserva`} />
        <KpiCard icon={Timer} label={tr`1ª resposta`} value={formatDuration(t.avgFirstResponseSec)} hint={tr`tempo médio`} />
        <KpiCard icon={Bot} label={tr`Resolvido pela IA`} value={formatPct(t.aiResolvedRate)} hint={tr`sem precisar de humano`} />
        <KpiCard
          icon={ArrowRightLeft}
          label={tr`Pedidos de ajuda`}
          value={formatInt(t.handoffs)}
          hint={tr`${transfersText} transferências de departamento`}
        />
        <KpiCard icon={Inbox} label={tr`Abertas agora`} value={formatInt(t.openNow)} hint={tr`conversas em andamento`} />
      </div>

      <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-2">
        <SectionCard title={tr`Leads × reservas por dia`} subtitle={tr`Quantos contatos novos viraram reserva, dia a dia`}>
          <TimeSeriesChart
            data={data.daily}
            series={[
              { key: "leads", label: tr`Leads`, color: CHART_COLORS.context },
              { key: "converted", label: tr`Reservas`, color: CHART_COLORS.primary },
            ]}
            formatValue={formatInt}
            ariaLabel={tr`Leads e reservas por dia: ${leadsText} leads e ${convertedText} reservas no período`}
          />
        </SectionCard>
        <SectionCard title={tr`Receita por dia`} subtitle={tr`Valor das reservas fechadas em cada dia`}>
          <TimeSeriesChart
            data={data.daily}
            kind="column"
            series={[{ key: "revenue", label: tr`Receita`, color: CHART_COLORS.primary }]}
            formatValue={formatBRL}
            formatAxis={formatCompactBRL}
            ariaLabel={tr`Receita por dia: total de ${revenueText} no período`}
          />
        </SectionCard>
      </div>

      <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-2">
        <SectionCard title={tr`Funil por etapa`} subtitle={tr`Leads do período, pela etapa em que estão agora`}>
          <BarList
            items={data.funnel.map((s) => ({
              key: s.stageId,
              label: s.name,
              value: s.count,
              dotColor: s.color,
            }))}
            formatValue={formatInt}
            ariaLabel={tr`Leads por etapa do funil`}
            emptyText={tr`Nenhum lead novo no período.`}
          />
        </SectionCard>
        <SectionCard
          title={tr`Tipo de contato`}
          subtitle={
            t.conversations > 0
              ? tr`${nonLeadText} de ${conversationsText} conversas (${nonLeadPctText}) não eram lead`
              : tr`Quem está chamando no WhatsApp`
          }
        >
          <BarList
            items={data.contactKinds.map((k) => ({
              key: k.kind,
              label: contactKindLabel(k.kind),
              value: k.count,
              hint: t.conversations > 0 ? formatPct(k.count / t.conversations) : undefined,
              barColor: k.kind === "lead" ? CHART_COLORS.primary : CHART_COLORS.context,
            }))}
            formatValue={formatInt}
            ariaLabel={tr`Conversas por tipo de contato`}
            emptyText={tr`Nenhuma conversa no período.`}
          />
        </SectionCard>
      </div>
    </div>
  );
}
