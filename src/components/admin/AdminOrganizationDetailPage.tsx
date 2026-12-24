import type { ReactNode } from "react";
import { useParams } from "react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { Activity, Building2, CreditCard, Crown, TriangleAlert, Gauge, Receipt, Rocket, ShieldCheck, Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../convex/lib/plans";
import type { VipAction } from "@/lib/adminVip";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionCard } from "@/components/ui/SectionCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { roleLabel } from "@/lib/roleLabel";
import { plausibleConvexId } from "@/lib/adminIds";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useNow } from "@/hooks/useNow";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useStableValue } from "@/hooks/useStableQuery";
import { EMPTY, formatCount, formatDate, formatDateTime, formatDayUtc, formatMoney, formatMonthValue, formatRelative, formatUsd } from "@/lib/format";
import type { InvoiceStatus } from "@/lib/checkoutForm";
import {
  adminActivityTitle,
  adminActorType,
  adminCycleLabel,
  adminInvoiceKind,
  adminInvoiceStatus,
  adminOrgStatus,
  adminPaymentMethod,
  adminPlanLabel,
  adminPriceLock,
  adminSeverity,
  adminSubscriptionPayment,
} from "@/lib/adminLabels";
import { todayKey } from "@/lib/adminDays";
import { extensionsText, lastActiveLabel } from "@/lib/adminTrials";
import { Button } from "@/components/ui/Button";
import { adminActionDetailLines, adminActionLabel, vipActionLabel, vipActionsFor, vipBadge, type LiveItem, type LiveSubscriptionInfo } from "@/lib/adminVip";
import { AdminTable } from "./AdminTable";
import { AdminBadgeView, AdminLoading, ADMIN_TIME_ZONE, Facts, LoadMoreFooter, TrialDaysBadge, type PagedStatus } from "./adminUi";
import { OrgFeatureUsageCard } from "./OrgFeatureUsageCard";
import { AdminCatalogCard, CatalogReleaseDialog, useCatalogReleaseSession, type AdminCatalogRelease, type CatalogReleaseTarget } from "./AdminCatalogCard";
import { ExtendTrialDialog, useExtendSession } from "./ExtendTrialDialog";
import { ProviderCancelDialog, useProviderCancelSession, useVipSession, VipDialog } from "./VipDialog";
import { CopyableId, ProviderItemsList } from "./ProviderItems";
import type { VipTarget } from "./VipModal";
import type { ProviderCancelTarget } from "./ProviderCancelModal";
import type { ExtendTarget } from "./ExtendTrialModal";

const tz = { timeZone: ADMIN_TIME_ZONE };
const brl = (cents: number | null) => (cents === null ? EMPTY : formatMoney(cents / 100));
const yesNo = (b: boolean) => (b ? "Sim" : "Não");

export interface AdminInvoiceRow {
  _id: string;
  kind: string;
  description: string;
  amountCents: number;
  status: InvoiceStatus;
  dueDate: number;
  paidAt: number | null;
  paymentMethod: string | null;
  source: "manual" | "asaas";
}

export interface AdminOrgDetail {
  _id: Id<"organizations">;
  name: string;
  slug: string;
  createdAt: number;
  timezone: string;
  demoMode: boolean;
  billing: {
    status: BillingStatus;
    plan: string | null;
    trialEndsAt: number | null;
    periodStart: number | null;
    extraChannels: number;
    units: number;
    groupsAddon: boolean;
    quiet: boolean;
    /** Legacy + quiet = marked VIP here; `legacyPlain` = legacy nobody marked. The server decides what can be done. */
    vip: boolean;
    legacyPlain: boolean;
    pendingProviderCancel: boolean;
    detachedByVipAt: number | null;
    itemsToCancel: LiveItem[];
    canSetVip: boolean;
    canUnsetVip: boolean;
    liveSubscription: boolean;
    liveSubscriptionInfo: LiveSubscriptionInfo | null;
    priceLockKind: "founder" | "frozen" | null;
    /** Effective end of the trial (`trialEnd`), `null` outside trial/read-only. */
    trialEnd: number | null;
    trialExtensions: { count: number; totalDays: number; lastAt: number } | null;
    /** Server verdict (needs the `now` arg of the query; without it, false). */
    canExtend: boolean;
    extensionCount: number;
    extensionRemainingDays: number;
  };
  activatedAt: number | null;
  lastActiveDay: string | null;
  subscription: null | {
    billingCycle: string | null;
    chargeCents: number | null;
    basePriceCents: number | null;
    discountPct: number | null;
    paymentStatus: string | null;
    paymentMethod: "card" | "invoice" | null;
    provider: "manual" | "asaas" | null;
    hasProviderSubscription: boolean;
    currentPeriodEnd: number | null;
    cancelAt: number | null;
    refundedAt: number | null;
    scheduledChange: null | { plan: string; cycle: string; effectiveAt: number };
  };
  members: Array<{ _id: string; name: string; email: string | null; role: string; type: "human" | "ai"; removed: boolean; lastSeenAt: number | null }>;
  membersCapped: boolean;
  invoices: AdminInvoiceRow[];
  usage: Array<{ month: string; aiAttendances: number; campaignSends: number; overageBrlCents: number; aiCostUsdMicros: number; aiRuns: number }>;
  channelCount: number;
  onboarding: { wizardCompletedAt: number | null; wizardVersion: number | null; industry: string | null };
  catalogRelease: AdminCatalogRelease;
}

export interface AdminActivityRow {
  _id: string;
  createdAt: number;
  action: string;
  entityType: string;
  actorType: string;
  actorName: string | null;
  severity: string;
}

/** Audit feed of one org. Shows action, entity type, actor, time and severity; never the free-text description. */
export function OrgActivityList({ rows, now }: { rows: ReadonlyArray<AdminActivityRow>; now: number }) {
  return (
    <ul className="divide-y divide-border-subtle">
      {rows.map((r) => {
        const sev = adminSeverity(r.severity);
        return (
          <li key={r._id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm text-text-primary">{adminActivityTitle(r.action, r.entityType)}</p>
              <p className="text-caption text-text-muted">{r.actorName ?? adminActorType(r.actorType)}</p>
            </div>
            <div className="flex items-center gap-3 text-caption text-text-muted">
              <AdminBadgeView badge={sev} />
              <span className="tabular-nums">{formatRelative(r.createdAt, now, tz)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export interface AdminActionRow {
  _id: string;
  action: string;
  summary: string;
  details: string | null;
  createdAt: number;
  actorName: string | null;
}

function ActionDetails({ row }: { row: AdminActionRow }) {
  const lines = adminActionDetailLines(row.action, row.details);
  if (lines.length === 0) return null;
  return (
    <details className="mt-1 text-caption text-text-secondary">
      <summary className="flex min-h-11 cursor-pointer items-center text-text-muted hover:text-text-primary">Ver itens e ids</summary>
      <dl className="space-y-1.5 pb-2">
        {lines.map((l, i) => (
          <div key={`${l.label}:${i}`}>
            <dt className="text-text-muted">{l.label}</dt>
            <dd className="tabular-nums">{l.mono ? <CopyableId id={l.value} label={l.label} /> : l.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** Platform-admin history of one org (who did what and why), most recent first. */
export function AdminActionsList({ rows, now }: { rows: ReadonlyArray<AdminActionRow>; now: number }) {
  return (
    <ul className="divide-y divide-border-subtle">
      {rows.map((r) => (
        <li key={r._id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-text-primary">{adminActionLabel(r.action)}</p>
            <p className="break-words text-caption text-text-secondary">{r.summary}</p>
            <p className="text-caption text-text-muted">{r.actorName ?? "Equipe da plataforma"}</p>
            <ActionDetails row={r} />
          </div>
          <span className="shrink-0 text-caption tabular-nums text-text-muted">
            {formatRelative(r.createdAt, now, tz)} · {formatDateTime(r.createdAt, tz)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Dialog data of the VIP action offered for this org (the server verdict decides which one). */
export function orgVipTarget(org: AdminOrgDetail, action: VipAction): VipTarget | null {
  if (!vipActionsFor(org.billing).includes(action)) return null;
  return { organizationId: org._id, name: org.name, action, vip: org.billing.vip, liveSubscription: org.billing.liveSubscription, live: org.billing.liveSubscriptionInfo };
}

/** Persistent reminder while the VIP left live billing at the provider that nobody declared as cancelled. */
export function PendingCancelCard({ org, onConfirm }: { org: AdminOrgDetail; onConfirm?: () => void }) {
  const b = org.billing;
  return (
    <section aria-label="Falta cancelar no Asaas" className="space-y-3 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
        <TriangleAlert size={18} aria-hidden="true" className="shrink-0 text-semantic-warning" />
        Falta cancelar no Asaas
      </h2>
      <p className="text-sm text-text-primary">
        Esta conta virou VIP{b.detachedByVipAt ? ` em ${formatDate(b.detachedByVipAt, tz)}` : ""}, mas o que estava cobrando no Asaas continua ativo até você cancelar cada item, à mão. O sistema não cancela nem confere o Asaas.
      </p>
      {b.itemsToCancel.length > 0 && <ProviderItemsList items={b.itemsToCancel} />}
      {onConfirm && (
        <Button variant="secondary" onClick={onConfirm}>
          Já cancelei
        </Button>
      )}
    </section>
  );
}

/** Dialog data of the org detail (rebuilt from live data so a refreshed count/cap reaches the open dialog). */
export function orgExtendTarget(org: AdminOrgDetail): ExtendTarget {
  return {
    organizationId: org._id,
    name: org.name,
    trialEnd: org.billing.trialEnd ?? org.billing.trialEndsAt,
    extensionRemainingDays: org.billing.extensionRemainingDays,
    extensionCount: org.billing.extensionCount,
    reopening: org.billing.status === "read_only",
  };
}

interface AdminOrganizationDetailViewProps {
  /** `undefined` loading, `null` not found. */
  org: AdminOrgDetail | null | undefined;
  now: number;
  activity: { rows: ReadonlyArray<AdminActivityRow> | undefined; status: PagedStatus; onLoadMore: () => void };
  /** Opens the "Estender teste" dialog (the container owns it); without it the button is not offered. */
  onExtend?: (target: ExtendTarget) => void;
  /** Opens the VIP dialog; without it the VIP action is not offered. */
  onVip?: (target: VipTarget) => void;
  /** Opens the "Já cancelei" dialog; without it the reminder has no button. */
  onProviderCancel?: (target: ProviderCancelTarget) => void;
  /** Opens the catalog release confirmation; without it the card has no actions. */
  onCatalog?: (target: CatalogReleaseTarget) => void;
  /** Platform-admin action history (`listAdminActions`); absent = section hidden. */
  adminActions?: { rows: ReadonlyArray<AdminActionRow> | undefined; status: PagedStatus; onLoadMore: () => void };
  /** "Uso por funcionalidade" card (own query and boundary); absent = not shown. */
  featureUsage?: ReactNode;
}

export function AdminOrganizationDetailView({ org, now, activity, onExtend, onVip, onProviderCancel, onCatalog, adminActions, featureUsage }: AdminOrganizationDetailViewProps) {
  if (org === undefined) return <AdminLoading />;
  if (org === null) {
    return (
      <EmptyState
        icon={Building2}
        title="Empresa não encontrada"
        description="O endereço não corresponde a nenhuma empresa."
        action={{ label: "Voltar para empresas", href: "/admin/empresas" }}
      />
    );
  }
  const b = org.billing;
  const sub = org.subscription;
  const payment = sub ? adminSubscriptionPayment(sub.paymentStatus) : null;
  const trialEnd = b.trialEnd ?? b.trialEndsAt;
  const vipTargets = onVip ? vipActionsFor(b).map((a) => orgVipTarget(org, a)).filter((t): t is VipTarget => t !== null) : [];
  const badge = vipBadge(b);
  const showExtend = onExtend !== undefined && b.canExtend;
  const usage = [...org.usage].sort((x, y) => (x.month < y.month ? 1 : -1)).slice(0, 3);

  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader
        title={org.name}
        subtitle={`${org.slug} · criada em ${formatDate(org.createdAt, tz)} · fuso ${org.timezone}`}
        back={{ to: "/admin/empresas" }}
        badge={
          <span className="flex flex-wrap items-center gap-2">
            {/* Marked VIP replaces the plain "Legado" status badge; plain legacy keeps its quiet "Legado". */}
            {!(b.status === "legacy" && badge) && <AdminBadgeView badge={adminOrgStatus(b.status)} />}
            {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
            {org.demoMode && <Badge variant="default">Demonstração</Badge>}
          </span>
        }
      />

      {b.pendingProviderCancel && (
        <PendingCancelCard org={org} onConfirm={onProviderCancel ? () => onProviderCancel({ organizationId: org._id, name: org.name }) : undefined} />
      )}

      <SectionCard title="Plano e cobrança" icon={<CreditCard size={18} aria-hidden="true" />}>
        <Facts
          items={[
            { label: "Plano", value: adminPlanLabel(b.plan) },
            {
              label: "Fim do teste",
              value:
                trialEnd && (b.status === "trial" || b.status === "read_only") ? (
                  <TrialDaysBadge trialEnd={trialEnd} everPaid={b.status === "read_only" && org.invoices.some((i) => i.paidAt !== null)} now={now} />
                ) : trialEnd ? (
                  formatDate(trialEnd, tz)
                ) : (
                  EMPTY
                ),
            },
            { label: "Prorrogações do teste", value: extensionsText(b.trialExtensions) },
            { label: "Ativada em", value: org.activatedAt ? formatDate(org.activatedAt, tz) : "Ainda não ativada" },
            { label: "Última atividade", value: lastActiveLabel(org.lastActiveDay, todayKey(now)) ?? "Sem registro" },
            { label: "Início do período", value: b.periodStart ? formatDate(b.periodStart, tz) : EMPTY },
            { label: "Canais extras", value: formatCount(b.extraChannels) },
            { label: "Unidades", value: formatCount(b.units) },
            { label: "Complemento de grupos", value: yesNo(b.groupsAddon) },
            { label: "Trava de preço", value: adminPriceLock(b.priceLockKind) },
            { label: "Conta VIP (nunca cobrada)", value: b.vip ? "Sim" : b.legacyPlain ? "Não (conta legada, sem plano)" : "Não" },
          ]}
        />
        {showExtend && (
          <div className="mt-4">
            <Button
              variant="secondary"
              onClick={() =>
                onExtend(orgExtendTarget(org))
              }
            >
              Estender teste
            </Button>
          </div>
        )}
        {vipTargets.length > 0 && (
          <div className="mt-4 space-y-2 rounded-field border border-border bg-surface-sunken p-3">
            <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <Crown size={16} aria-hidden="true" className="shrink-0 text-brand-500" />
              {b.vip ? "Esta conta é VIP" : b.legacyPlain ? "Esta conta é legada (sem plano)" : "Conta VIP"}
            </p>
            <p className="text-caption text-text-secondary">
              {b.vip
                ? "Retirar o VIP inicia um teste do plano que você escolher, com prazo de 3 a 30 dias."
                : b.legacyPlain
                  ? "Sem plano nem cobrança, mas ninguém a marcou como VIP. Você pode marcá-la como VIP ou iniciar um teste do plano que escolher."
                  : "VIP é a conta sem cobrança, sem avisos de cobrança e sem limites de plano."}
            </p>
            {!b.vip && b.liveSubscription && (
              <p className="text-caption text-semantic-warning">Há cobrança ativa no Asaas: ela continua cobrando o cliente até você cancelar cada item lá, à mão.</p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              {vipTargets.map((t) => (
                <Button key={t.action} variant={t.action === "set" ? "primary" : "secondary"} onClick={() => onVip?.(t)}>
                  {vipActionLabel(t.action, b.vip)}
                </Button>
              ))}
            </div>
          </div>
        )}
        <h3 className="mb-3 mt-5 text-sm font-semibold text-text-primary">Assinatura</h3>
        {sub === null ? (
          <p className="text-sm text-text-secondary">Sem assinatura vinculada.</p>
        ) : (
          <Facts
            items={[
              { label: "Ciclo", value: adminCycleLabel(sub.billingCycle) },
              { label: "Valor cobrado", value: brl(sub.chargeCents) },
              { label: "Preço de tabela", value: brl(sub.basePriceCents) },
              { label: "Desconto", value: sub.discountPct ? `${sub.discountPct}%` : EMPTY },
              { label: "Pagamento", value: payment ? <AdminBadgeView badge={payment} /> : EMPTY },
              { label: "Forma de pagamento", value: adminPaymentMethod(sub.paymentMethod) },
              { label: "Origem", value: sub.provider === "asaas" ? "Asaas" : sub.provider === "manual" ? "Manual" : EMPTY },
              { label: "Assinatura no provedor", value: yesNo(sub.hasProviderSubscription) },
              { label: "Fim do período", value: sub.currentPeriodEnd ? formatDayUtc(sub.currentPeriodEnd) : EMPTY },
              { label: "Cancela em", value: sub.cancelAt ? formatDayUtc(sub.cancelAt) : EMPTY },
              { label: "Reembolsada em", value: sub.refundedAt ? formatDate(sub.refundedAt, tz) : EMPTY },
              {
                label: "Mudança agendada",
                value: sub.scheduledChange
                  ? `${adminPlanLabel(sub.scheduledChange.plan)}, ${adminCycleLabel(sub.scheduledChange.cycle).toLowerCase()}, em ${formatDayUtc(sub.scheduledChange.effectiveAt)}`
                  : EMPTY,
              },
            ]}
          />
        )}
      </SectionCard>

      <AdminCatalogCard
        release={org.catalogRelease}
        onPick={
          onCatalog
            ? (state) => onCatalog({ organizationId: org._id, name: org.name, currentState: org.catalogRelease.state, state, moduleEnabled: org.catalogRelease.moduleEnabled, mode: org.catalogRelease.mode })
            : undefined
        }
      />

      <SectionCard title="Equipe" description={`${org.members.length}${org.membersCapped ? "+" : ""} no total`} icon={<Users size={18} aria-hidden="true" />}>
        {org.members.length === 0 ? (
          <p className="text-sm text-text-secondary">Nenhum membro.</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {org.members.map((m) => (
              <li key={m._id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-text-primary">{m.name}</p>
                  {m.email && <p className="truncate text-caption text-text-muted">{m.email}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-caption text-text-secondary">
                  <Badge variant={m.type === "ai" ? "info" : "default"}>{roleLabel(m.role)}</Badge>
                  {m.removed && <Badge variant="error">Removido</Badge>}
                  <span className="tabular-nums text-text-muted">{m.lastSeenAt ? `visto ${formatRelative(m.lastSeenAt, now, tz)}` : "nunca visto"}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {org.membersCapped && <p className="pt-2 text-caption text-text-muted">Lista limitada aos primeiros 200 membros.</p>}
      </SectionCard>

      <SectionCard title="Últimas faturas" icon={<Receipt size={18} aria-hidden="true" />}>
        {org.invoices.length === 0 ? (
          <p className="text-sm text-text-secondary">Nenhuma fatura.</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {org.invoices.map((inv) => (
              <li key={inv._id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm text-text-primary">{adminInvoiceKind(inv.kind)}</p>
                  <p className="text-caption text-text-muted tabular-nums">
                    Vence em {formatDayUtc(inv.dueDate)}
                    {inv.paidAt ? ` · paga em ${formatDate(inv.paidAt, tz)}` : ""} · {adminPaymentMethod(inv.paymentMethod)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <AdminBadgeView badge={adminInvoiceStatus(inv.status)} />
                  <span className="text-sm font-semibold tabular-nums text-text-primary">{brl(inv.amountCents)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard title="Uso nos últimos 3 meses" icon={<Gauge size={18} aria-hidden="true" />}>
        {usage.length === 0 ? (
          <p className="text-sm text-text-secondary">Sem uso registrado.</p>
        ) : (
          <AdminTable
            caption="Uso por mês"
            rows={usage}
            rowKey={(u) => u.month}
            columns={[
              { id: "month", header: "Mês", rowHeader: true, cell: (u) => <span className="text-text-secondary">{formatMonthValue(u.month) ?? u.month}</span> },
              { id: "ai", header: "Atendimentos IA", align: "right", cell: (u) => formatCount(u.aiAttendances) },
              { id: "campaigns", header: "Envios de campanha", align: "right", cell: (u) => formatCount(u.campaignSends) },
              { id: "overage", header: "Excedente", align: "right", cell: (u) => brl(u.overageBrlCents) },
              { id: "cost", header: "Custo de IA", align: "right", cell: (u) => formatUsd(u.aiCostUsdMicros / 1_000_000) },
              { id: "runs", header: "Execuções", align: "right", cell: (u) => formatCount(u.aiRuns) },
            ]}
          />
        )}
      </SectionCard>

      {featureUsage}

      <SectionCard title="Configuração" icon={<Rocket size={18} aria-hidden="true" />}>
        <Facts
          items={[
            { label: "Números conectados", value: formatCount(org.channelCount) },
            {
              label: "Configuração inicial",
              value: org.onboarding.wizardCompletedAt ? `Concluída em ${formatDate(org.onboarding.wizardCompletedAt, tz)}` : "Não concluída",
            },
            { label: "Versão do assistente", value: org.onboarding.wizardVersion === null ? EMPTY : `v${org.onboarding.wizardVersion}` },
            { label: "Ramo de atividade", value: org.onboarding.industry ?? EMPTY },
          ]}
        />
      </SectionCard>

      {adminActions && (
        <SectionCard title="Ações da plataforma" description="O que a equipe da plataforma fez nesta empresa e por quê." icon={<ShieldCheck size={18} aria-hidden="true" />}>
          {adminActions.rows === undefined ? (
            <AdminLoading />
          ) : adminActions.rows.length === 0 ? (
            <p className="text-sm text-text-secondary">Nenhuma ação registrada.</p>
          ) : (
            <AdminActionsList rows={adminActions.rows} now={now} />
          )}
          <LoadMoreFooter status={adminActions.status} onLoadMore={adminActions.onLoadMore} />
        </SectionCard>
      )}

      <SectionCard title="Atividade recente" description="Ação, tipo, quem fez e quando; o texto das alterações não é exibido." icon={<Activity size={18} aria-hidden="true" />}>
        {activity.rows === undefined ? (
          <AdminLoading />
        ) : activity.rows.length === 0 ? (
          <p className="text-sm text-text-secondary">Nenhuma atividade registrada.</p>
        ) : (
          <OrgActivityList rows={activity.rows} now={now} />
        )}
        <LoadMoreFooter status={activity.status} onLoadMore={activity.onLoadMore} />
      </SectionCard>
    </div>
  );
}

export function AdminOrganizationDetailPage() {
  const { organizationId } = useParams<{ organizationId: string }>();
  // A malformed id never reaches the queries (`v.id` would throw): it renders "Empresa não encontrada".
  const id = plausibleConvexId(organizationId) ? (organizationId as Id<"organizations">) : undefined;
  // `now` only feeds `billing.canExtend`: a coarse step (15 min) and a held value, so the page never flips to loading.
  const rounded = useRoundedNow();
  const fresh = useQuery(api.platformAdmin.getOrganization, id ? { organizationId: id, now: rounded } : "skip");
  const org = useStableValue(fresh, id ?? "");
  const feed = usePaginatedQuery(api.platformAdmin.listOrgActivity, id ? { organizationId: id } : "skip", { initialNumItems: 20 });
  const actions = usePaginatedQuery(api.platformAdmin.listAdminActions, id ? { organizationId: id } : "skip", { initialNumItems: 10 });
  const now = useNow();
  usePageTitle(org ? `Administração · ${org.name}` : "Administração · Empresa");
  const vip = useVipSession();
  const cancel = useProviderCancelSession();
  const catalog = useCatalogReleaseSession(org as AdminOrgDetail | null | undefined);
  const session = useExtendSession((orgId) => (org && org._id === orgId ? orgExtendTarget(org as AdminOrgDetail) : null));
  return (
    <>
    <AdminOrganizationDetailView
      onExtend={session.open}
      onVip={vip.open}
      onProviderCancel={cancel.open}
      onCatalog={catalog.open}
      adminActions={{
        rows: id && actions.status === "LoadingFirstPage" ? undefined : (actions.results as AdminActionRow[]),
        status: actions.status,
        onLoadMore: () => actions.loadMore(10),
      }}
      org={id ? (org as AdminOrgDetail | null | undefined) : null}
      featureUsage={id ? <OrgFeatureUsageCard organizationId={id} /> : undefined}
      now={now}
      activity={{
        rows: id && feed.status === "LoadingFirstPage" ? undefined : (feed.results as AdminActivityRow[]),
        status: feed.status,
        onLoadMore: () => feed.loadMore(20),
      }}
    />
    <VipDialog target={vip.snapshot} onClose={vip.close} />
    <ProviderCancelDialog target={cancel.snapshot} onClose={cancel.close} />
    <CatalogReleaseDialog target={catalog.snapshot} onClose={catalog.close} />
    <ExtendTrialDialog target={session.snapshot} live={session.live} onRefresh={session.refresh} now={now} onClose={session.close} />
    </>
  );
}
