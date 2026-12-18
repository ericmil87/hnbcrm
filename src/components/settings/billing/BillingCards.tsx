import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AlertTriangle, CalendarClock, ExternalLink, Gauge, Receipt, Ticket, WalletCards } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { buttonClassName } from "@/components/ui/Button";
import { SectionCard } from "@/components/ui/SectionCard";
import {
  attendanceProjection,
  buildMeters,
  creditExpiresSoon,
  creditSourceLabel,
  invoiceLines,

  planComposition,
  priceLockText,
  statusInfo,
  trialDaysLeft,
  trialText,
  type StatusTone,
} from "@/lib/billingPanel";
import { paymentNotice } from "@/lib/checkoutForm";
import { formatCount, formatDate, formatMonthValue, formatMoney } from "@/lib/format";
import { CYCLE_CLOSE_TEXT, daysLeftInMonthUtc } from "@/lib/usageProjection";
import { cn } from "@/lib/utils";
import type { ChannelAndGroupUsage, Entitlements, UsageHistory, UsageSummary } from "./billingTypes";
import { UsageMeter } from "./UsageMeter";

const TONE_BADGE: Record<StatusTone, "default" | "success" | "info" | "warning" | "error"> = {
  default: "default",
  success: "success",
  info: "info",
  warning: "warning",
  error: "error",
};

interface PlanSummaryCardProps {
  entitlements: Entitlements;
  now: number;
  /** "Assinar plano"/"Trocar plano" (checkout) — montado pelo container. */
  action: ReactNode;
  /** Fatura pendente/vencida mais recente com link (`openInvoiceUrl`); sem ela, sem botão. */
  openInvoiceUrl?: string | null;
  /** Próxima cobrança, cancelamento/mudança agendados e ações (container). */
  management?: ReactNode;
  /** Canais e grupos em uso/limite (para a composição do plano). */
  channelUsage?: ChannelAndGroupUsage;
}

function OpenInvoiceButton({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(buttonClassName("secondary", "sm"), "mt-2 inline-flex w-full sm:w-auto")}
    >
      <Trans>Abrir fatura</Trans>
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  );
}

export function PlanSummaryCard({ entitlements, now, action, openInvoiceUrl = null, management = null, channelUsage }: PlanSummaryCardProps) {
  const rawPayment = paymentNotice(entitlements.subscription, entitlements.mode);
  // Em atraso o aviso do status já cobre; não repete.
  const payment = rawPayment && entitlements.mode === "past_due" && rawPayment.tone === "error" ? null : rawPayment;
  const info = statusInfo(entitlements.mode);
  // O botão vai no aviso de pagamento (aguardando a 1ª fatura ou em atraso), onde ele aparecer.
  const invoiceButton = rawPayment && openInvoiceUrl ? <OpenInvoiceButton url={openInvoiceUrl} /> : null;
    const trialEnd = entitlements.trialEndsAt;
    const trialEndText = trialEnd !== undefined ? formatDate(trialEnd) : "";
  const days = entitlements.mode === "trial" ? trialDaysLeft(trialEnd, now) : null;
  const lock = priceLockText(entitlements.pricing?.priceLock, now);
  const list = entitlements.pricing?.listMonthlyBrl ?? null;
  const listPriceText = list !== null ? formatMoney(list) : "";
  // Assinatura encerrada (cancelada ou reembolsada): nada do plano antigo aparece como se estivesse ativo.
  const ended = entitlements.mode === "canceled";
  const hideLimits = ended || entitlements.readOnly === true;
  const composition = hideLimits ? { channelsText: null, groupsText: null } : planComposition(entitlements.planId, channelUsage);
  return (
    <SectionCard title={t`Plano atual`} icon={<WalletCards size={18} />}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xl font-bold text-text-primary">{ended ? <Trans>Assinatura encerrada</Trans> : (entitlements.planLabel ?? <Trans>Sem plano</Trans>)}</p>
          <Badge variant={TONE_BADGE[info.tone]}>{info.label}</Badge>
        </div>
        {composition.channelsText && <p className="text-sm text-text-secondary tabular-nums">{composition.channelsText}</p>}
        {composition.groupsText && <p className="text-sm text-text-secondary">{composition.groupsText}</p>}
        {!hideLimits && list !== null && (
          <p className="text-sm tabular-nums text-text-secondary"><Trans>Total: {listPriceText} por mês</Trans></p>
        )}
        {!hideLimits && lock && <p className="text-sm text-text-secondary tabular-nums">{lock}</p>}
        {days !== null && (
          <p className="flex items-center gap-2 text-sm text-text-primary tabular-nums">
            <CalendarClock size={16} className="text-semantic-info" aria-hidden="true" />
            {trialText(days)}
            {trialEnd !== undefined && (
              <span className="text-text-muted"><Trans>Termina em {trialEndText}.</Trans></span>
            )}
          </p>
        )}
        {info.notice && (
          <div
            role="status"
            className={cn(
              "flex gap-2 rounded-card border p-3 text-sm",
              info.tone === "error"
                ? "border-semantic-error/40 bg-semantic-error/5"
                : "border-semantic-warning/40 bg-semantic-warning/5",
            )}
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="text-text-primary">{info.notice}</p>
              {!payment && invoiceButton}
            </div>
          </div>
        )}
        {payment && (
          <div
            role="status"
            className={cn(
              "flex gap-2 rounded-card border p-3 text-sm",
              payment.tone === "error"
                ? "border-semantic-error/40 bg-semantic-error/5"
                : "border-semantic-warning/40 bg-semantic-warning/5",
            )}
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="text-text-primary">{payment.text}</p>
              {invoiceButton}
            </div>
          </div>
        )}
        {management}
        {action}
      </div>
    </SectionCard>
  );
}

interface UsageMetersCardProps {
  summary: UsageSummary;
  channelUsage: ChannelAndGroupUsage | undefined;
  now: number;
}

export function UsageMetersCard({ summary, channelUsage, now }: UsageMetersCardProps) {
  const meters = buildMeters(summary, channelUsage);
  const att = summary.attendances;
  const proj = attendanceProjection(att.total, att.limit, summary.month, now);
  const monthLabel = formatMonthValue(summary.month) ?? summary.month;
  const daysLeft = daysLeftInMonthUtc(now);
  const creditCount = formatCount(att.credit);
  const overageCount = formatCount(att.overage);
  const overageAmount = formatMoney(att.overageBrlCents / 100);
  const suggestOnlyCount = formatCount(att.suggestOnly);
  const projectedCount = proj ? formatCount(proj.projected) : "";
  return (
    <SectionCard
      title={t`Uso do mês`}
      description={t`${monthLabel} · ${daysLeft} dias para fechar`}
      icon={<Gauge size={18} />}
    >
      <div className="space-y-6">
        {meters.map((m) => (
          <UsageMeter
            key={m.id}
            meter={m}
            approximate={
              (m.id === "channels" && channelUsage?.channels.truncated) ||
              (m.id === "aiGroups" && channelUsage?.aiGroups.truncated) ||
              false
            }
          >
            {m.id === "attendances" && (
              <ul className="space-y-0.5 text-caption tabular-nums text-text-muted">
                {att.credit > 0 && <li><Trans>{creditCount} cobertos por crédito</Trans></li>}
                {att.overage > 0 && (
                  <li>
                    <Trans>{overageCount} de excedente ({overageAmount})</Trans>
                  </li>
                )}
                {att.suggestOnly > 0 && (
                  <li><Trans>{suggestOnlyCount} só sugeridos (a IA não respondeu sozinha)</Trans></li>
                )}
                {proj && (
                  <li className={cn(proj.exceeds && "text-semantic-warning")}>
                    {proj.exceeds ? <Trans>Estimativa de fechamento: cerca de {projectedCount}, acima da franquia</Trans> : <Trans>Estimativa de fechamento: cerca de {projectedCount}</Trans>}
                  </li>
                )}
              </ul>
            )}
          </UsageMeter>
        ))}
        {!channelUsage && <p className="text-caption text-text-muted"><Trans>Carregando canais e grupos…</Trans></p>}
        <p className="text-caption text-text-muted">
          <Trans>O mês é contado em UTC.</Trans> {CYCLE_CLOSE_TEXT}
        </p>
      </div>
    </SectionCard>
  );
}

interface InvoiceEstimateCardProps {
  summary: UsageSummary;
  planLabel: string | null;
  mode: Entitlements["mode"];
}

export function InvoiceEstimateCard({ summary, planLabel, mode }: InvoiceEstimateCardProps) {
  const est = summary.estimate;
  return (
    <SectionCard title={t`Estimativa da fatura`} description={t`Mensalidade mais o excedente do mês até agora`} icon={<Receipt size={18} />}>
      {est === null ? (
        <p className="text-sm text-text-secondary">
          {mode === "trial"
            ? <Trans>Durante o teste grátis não há fatura.</Trans>
            : <Trans>Sem estimativa: a conta não tem um plano contratado.</Trans>}
        </p>
      ) : (
        <div className="space-y-2">
          <ul className="space-y-1.5">
            {invoiceLines(est, planLabel).map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 text-sm text-text-primary">
                <span>{l.label}</span>
                <span className="tabular-nums">{formatMoney(l.amountBrl)}</span>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between gap-3 border-t border-border pt-2 text-base font-semibold text-text-primary">
            <span><Trans>Total estimado</Trans></span>
            <span className="tabular-nums">{formatMoney(est.totalBrl)}</span>
          </div>
          <p className="text-caption text-text-muted">
            <Trans>Estimativa: o valor final sai na fatura do fechamento. Impostos e terceiros (Meta, chave de IA própria) não entram.</Trans>
          </p>
        </div>
      )}
    </SectionCard>
  );
}

export function CreditsCard({ summary, now }: { summary: UsageSummary; now: number }) {
  const packBalanceCount = formatCount(summary.packBalance);
  return (
    <SectionCard title={t`Créditos`} description={t`Atendimentos pré-pagos ou de cortesia`} icon={<Ticket size={18} />}>
      {summary.credits.length === 0 ? (
        <p className="text-sm text-text-secondary"><Trans>Você não tem créditos ativos.</Trans></p>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-text-primary tabular-nums">
            <Trans>Saldo: <strong>{packBalanceCount}</strong> atendimentos</Trans>
          </p>
          <ul className="divide-y divide-border">
            {summary.credits.map((c, i) => {
              const remaining = formatCount(c.remaining);
              const granted = formatCount(c.granted);
              const expiresDate = formatDate(c.expiresAt);
              return (
              <li key={`${c.source}:${c.expiresAt}:${i}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="text-text-primary">{creditSourceLabel(c.source)}</span>
                <span className="tabular-nums text-text-secondary">
                  <Trans>{remaining} de {granted} · vence em {expiresDate}</Trans>
                </span>
                {creditExpiresSoon(c.expiresAt, now) && <Badge variant="warning"><Trans>Vence em breve</Trans></Badge>}
              </li>
              );
            })}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}

export function UsageHistoryCard({ history }: { history: UsageHistory | undefined }) {
  return (
    <SectionCard title={t`Histórico`} description={t`Últimos 6 meses`} icon={<CalendarClock size={18} />}>
      {history === undefined ? (
        <p className="text-sm text-text-muted"><Trans>Carregando…</Trans></p>
      ) : history.length === 0 ? (
        <p className="text-sm text-text-secondary"><Trans>O histórico aparece depois do primeiro mês completo.</Trans></p>
      ) : (
        <div className="overflow-x-auto"><table className="min-w-[28rem] w-full text-left text-sm">
          <caption className="sr-only"><Trans>Uso dos últimos meses</Trans></caption>
          <thead>
            <tr className="text-caption text-text-muted">
              <th scope="col" className="py-1 pr-2 font-medium"><Trans>Mês</Trans></th>
              <th scope="col" className="py-1 pr-2 text-right font-medium"><Trans>Atendimentos</Trans></th>
              <th scope="col" className="py-1 pr-2 text-right font-medium"><Trans>Envios</Trans></th>
              <th scope="col" className="py-1 text-right font-medium"><Trans>Excedente</Trans></th>
            </tr>
          </thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.month} className="border-t border-border tabular-nums text-text-primary">
                <th scope="row" className="py-2 pr-2 font-normal">{formatMonthValue(h.month) ?? h.month}</th>
                <td className="py-2 pr-2 text-right">{formatCount(h.attendances)}</td>
                <td className="py-2 pr-2 text-right">{formatCount(h.campaignSends)}</td>
                <td className="py-2 text-right">{formatMoney(h.overageBrlCents / 100)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </SectionCard>
  );
}
