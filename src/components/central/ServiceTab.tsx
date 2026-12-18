import { Timer, Bot, ArrowRightLeft, Inbox, Shuffle } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { KpiCard, SectionCard, type CentralDashboard } from "./CentralKpi";
import { CHART_COLORS } from "./charts";
import { SortableTable, type Column } from "./SortableTable";
import { formatDuration, formatInt, formatPct } from "./centralFormat";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

type DeptRow = CentralDashboard["byDepartment"][number];
type ResponderRow = CentralDashboard["byResponder"][number];

export function ServiceTab({ data, showDepartments }: { data: CentralDashboard; showDepartments: boolean }) {
  const t = data.totals;

  const deptColumns: Column<DeptRow>[] = [
    {
      key: "name",
      header: tr`Departamento`,
      sortValue: (r) => r.name,
      render: (r) => (
        <span className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
          <span className="font-medium text-text-primary">{r.name}</span>
        </span>
      ),
    },
    { key: "conversations", header: tr`Conversas`, align: "right", sortValue: (r) => r.conversations, render: (r) => formatInt(r.conversations) },
    {
      key: "open",
      header: tr`Abertas agora`,
      align: "right",
      sortValue: (r) => r.open,
      render: (r) => <span className="font-semibold text-text-primary">{r.open >= 500 ? "500+" : formatInt(r.open)}</span>,
    },
    { key: "transfersIn", header: tr`Transferências recebidas`, align: "right", sortValue: (r) => r.transfersIn, render: (r) => formatInt(r.transfersIn) },
    {
      key: "firstResponse",
      header: tr`1ª resposta`,
      align: "right",
      sortValue: (r) => r.avgFirstResponseSec,
      render: (r) => formatDuration(r.avgFirstResponseSec),
    },
  ];

  const conv = (r: ResponderRow) => (r.conversations > 0 ? r.converted / r.conversations : null);
  const responderColumns: Column<ResponderRow>[] = [
    {
      key: "name",
      header: tr`Responsável`,
      sortValue: (r) => r.name,
      render: (r) => (
        <span className="flex items-center gap-2">
          <Avatar name={r.name} type={r.type} size="sm" />
          <span className="font-medium text-text-primary">{r.name}</span>
          {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
        <Badge variant={r.type === "ai" ? "warning" : "info"}>{r.type === "ai" ? "IA" : <Trans>Humano</Trans>}</Badge>
        </span>
      ),
    },
    { key: "conversations", header: tr`Conversas`, align: "right", sortValue: (r) => r.conversations, render: (r) => formatInt(r.conversations) },
    {
      key: "converted",
      header: tr`Reservas`,
      align: "right",
      sortValue: (r) => r.converted,
      render: (r) => <span className="font-semibold text-text-primary">{formatInt(r.converted)}</span>,
    },
    { key: "conversion", header: tr`Conversão`, align: "right", sortValue: conv, render: (r) => formatPct(conv(r)) },
  ];

  const aiConversations = data.byResponder.filter((r) => r.type === "ai").reduce((s, r) => s + r.conversations, 0);
  const humanConversations = data.byResponder.filter((r) => r.type === "human").reduce((s, r) => s + r.conversations, 0);
  const aiConverted = data.byResponder.filter((r) => r.type === "ai").reduce((s, r) => s + r.converted, 0);
  const humanConverted = data.byResponder.filter((r) => r.type === "human").reduce((s, r) => s + r.converted, 0);
  const totalResp = aiConversations + humanConversations;
  const aiSharePct = formatPct(aiConversations / totalResp);
  const aiConversationsText = formatInt(aiConversations);
  const aiConvertedText = formatInt(aiConverted);
  const humanConversationsText = formatInt(humanConversations);
  const humanConvertedText = formatInt(humanConverted);

  return (
    <div className="space-y-4 md:space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <KpiCard icon={Timer} label={tr`1ª resposta`} value={formatDuration(t.avgFirstResponseSec)} hint={tr`tempo médio`} emphasis />
        <KpiCard icon={Bot} label={tr`Resolvido pela IA`} value={formatPct(t.aiResolvedRate)} hint={tr`sem precisar de humano`} emphasis />
        <KpiCard icon={ArrowRightLeft} label={tr`Pedidos de ajuda`} value={formatInt(t.handoffs)} hint={tr`IA pediu ajuda humana`} />
        <KpiCard icon={Shuffle} label={tr`Transferências`} value={formatInt(t.transfers)} hint={tr`entre departamentos`} />
        <KpiCard icon={Inbox} label={tr`Abertas agora`} value={formatInt(t.openNow)} hint={tr`conversas em andamento`} />
      </div>

      <SectionCard
        title={tr`IA × humano`}
        subtitle={
          totalResp > 0
            ? tr`A IA ficou com ${aiSharePct} das conversas do período`
            : tr`Quem ficou com cada conversa`
        }
      >
        {totalResp > 0 ? (
          <div className="space-y-3">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
              <div style={{ width: `${(aiConversations / totalResp) * 100}%`, background: CHART_COLORS.primary }} />
              <div style={{ width: `${(humanConversations / totalResp) * 100}%`, background: CHART_COLORS.context }} />
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <p className="flex items-center gap-1.5 text-text-secondary">
                  {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
                  <span className="h-2 w-2 rounded-full" style={{ background: CHART_COLORS.primary }} /> IA
                </p>
                <p className="font-semibold text-text-primary tabular-nums">
                  <Trans>{aiConversationsText} conversas · {aiConvertedText} reservas</Trans>
                </p>
              </div>
              <div>
                <p className="flex items-center gap-1.5 text-text-secondary">
                  <span className="h-2 w-2 rounded-full" style={{ background: CHART_COLORS.context }} /> <Trans>Humanos</Trans>
                </p>
                <p className="font-semibold text-text-primary tabular-nums">
                  <Trans>{humanConversationsText} conversas · {humanConvertedText} reservas</Trans>
                </p>
              </div>
            </div>
          </div>
        ) : (
          <p className="py-4 text-sm text-text-muted"><Trans>Nenhuma conversa no período.</Trans></p>
        )}
      </SectionCard>

      {showDepartments && (
        <SectionCard title={tr`Por departamento`} subtitle={tr`Volume, fila atual e velocidade de cada departamento`}>
          {data.byDepartment.length === 0 ? (
            <p className="py-4 text-sm text-text-muted"><Trans>Nenhum departamento cadastrado. Crie os departamentos em Configurações → Unidades e departamentos.</Trans></p>
          ) : (
            <SortableTable
              caption={tr`Atendimento por departamento`}
              rows={data.byDepartment}
              columns={deptColumns}
              rowKey={(r) => r.departmentId}
              initialSort={{ key: "conversations", dir: "desc" }}
            />
          )}
        </SectionCard>
      )}

      <SectionCard title={tr`Por responsável`} subtitle={tr`Conversas e reservas de cada pessoa ou agente de IA`}>
        {data.byResponder.length === 0 ? (
          <p className="py-4 text-sm text-text-muted"><Trans>Nenhuma conversa no período.</Trans></p>
        ) : (
          <SortableTable
            caption={tr`Atendimento por responsável`}
            rows={data.byResponder}
            columns={responderColumns}
            rowKey={(r) => r.memberId ?? `none-${r.type}`}
            initialSort={{ key: "conversations", dir: "desc" }}
          />
        )}
      </SectionCard>
    </div>
  );
}
