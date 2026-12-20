import { usePageTitle } from "@/hooks/usePageTitle";
import { useMemo, useState } from "react";
import { Link, useOutletContext, useNavigate } from "react-router";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { FilterChips } from "@/components/ui/FilterChips";
import type { Tab } from "@/lib/routes";
import { TAB_ROUTES } from "@/lib/routes";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { OnboardingChecklist } from "@/components/onboarding/OnboardingChecklist";
import { usePermissions } from "@/hooks/usePermissions";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useNow } from "@/hooks/useNow";
import { usePipelineSnapshot, type PipelineSnapshot } from "@/hooks/usePipelineSnapshot";
import { RecentActivityWidget } from "@/components/RecentActivityWidget";
import { UpcomingEventsWidget } from "@/components/UpcomingEventsWidget";
import { AgendaTodayCard } from "@/components/agenda/AgendaTodayCard";
import { TaskLabelChips } from "@/components/tasks/TaskKanbanBoard";
import { VOCAB } from "@/lib/vocab";
import { toast } from "sonner";
import {
  DollarSign,
  Target,
  ArrowRightLeft,
  Users,
  Kanban,
  MessageSquare,
  Sparkles,
  ChevronRight,
  BarChart3,
  RefreshCw,
  ListChecks,
  Clock,
} from "lucide-react";
import { formatCount, formatDueRelative, formatMoney, formatRelative } from "@/lib/format";
import { formatCappedCount, localDayBounds, pipelineTotals, statCardStacked, statGridClass, statLastCardClass } from "@/lib/dashboardOverview";
import { noContactCountLabel } from "@/lib/noContactAttention";
import { useNoContactAttention } from "@/hooks/useNoContactAttention";
import { DASHBOARD_LEAD_CAP } from "../../convex/lib/dashboardOverview";
import { track } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

/**
 * Painel atual. Não assina `getDashboardStats` (pesada, rodava a cada mensagem): o topo e as
 * tarefas vêm de consultas pequenas assinadas, "Requer atenção" é a mesma assinatura do contador
 * do menu e o estoque do funil é uma "foto" pedida sem assinatura (`usePipelineSnapshot`).
 */
export function DashboardOverview() {
  usePageTitle(VOCAB.dashboard.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const navigate = useNavigate();
  const onTabChange = (tab: Tab) => navigate(TAB_ROUTES[tab]);
  const header = useQuery(api.dashboard.getOverviewHeader, { organizationId });
  const currentMember = useQuery(api.teamMembers.getCurrentTeamMember, { organizationId });
  // Banner da IA e checklist de configuração são tarefas de quem configura a
  // org (ativar IA, webhook, chave API exigem settings:manage) — para agente
  // seriam convites a telas que ele não pode usar.
  const { can } = usePermissions(organizationId);
  const canConfigure = can("settings", "manage");
  // Banner discreto de ativação da IA — só aparece quando a IA ainda não está ativa.
  const aiStatus = useQuery(api.aiSettings.getAiStatus, canConfigure ? { organizationId } : "skip");
  // "Requer atenção": mesma regra e mesma assinatura do contador do menu (o cliente deduplica).
  const canSeeAttention = can("inbox", "view_own");
  const pendingAttention = useQuery(api.handoffs.getPendingHandoffCount, canSeeAttention ? { organizationId } : "skip");
  // "Sem contato": lista de leads (permissão de leads), mesma assinatura da página Requer atenção.
  const canSeeNoContact = can("leads", "view_own");
  const { data: noContact, clockInvalid: noContactClockInvalid } = useNoContactAttention(organizationId, canSeeNoContact);
  const pipeline = usePipelineSnapshot(organizationId);
  // Atalho de Relatórios — só com o módulo opcional ligado.
  const { modules } = useOrgModules(organizationId);
  const showCentral = modules.central && can("reports", "view");

  if (!header || !currentMember) {
    return <LoadingSkeleton />;
  }

  const statCount = 3 + (canSeeAttention ? 1 : 0) + (canSeeNoContact ? 1 : 0);
  const totals = pipeline.data ? pipelineTotals(pipeline.data) : null;
  const firstName = currentMember.name.split(" ")[0];
  const orgName = header.organizationName;

  return (
    <div className="space-y-6 md:space-y-8 max-w-7xl">
      <PageHeader
        title={VOCAB.dashboard.title}
        subtitle={orgName ? t`Olá, ${firstName}. ${orgName}` : t`Olá, ${firstName}.`}
      />

      {/* Banner discreto — ativação da IA (só quando ainda não está ativa) */}
      {canConfigure && aiStatus?.active === false && (
        <AiActivationBanner onClick={() => onTabChange("settings")} />
      )}

      {showCentral && <CentralShortcutCard onClick={() => onTabChange("central")} />}

      {canConfigure && <OnboardingChecklist organizationId={organizationId} />}

      {/* Os cartões opcionais (Requer atenção, Sem contato) mudam a conta: a grade não deixa casa vazia. */}
      <div className={cn("grid gap-3 md:gap-4", statGridClass(statCount))}>
        <StatCard
          stacked={statCardStacked(statCount, false)}
          icon={DollarSign}
          label={t`Valor do funil`}
          value={totals ? formatMoney(totals.openValue, "BRL", { compact: true }) + (totals.capped ? "+" : "") : null}
          colorClass="bg-semantic-success/10 text-semantic-success"
        />
        <StatCard
          stacked={statCardStacked(statCount, false)}
          icon={Target}
          label={t`Leads ativos`}
          value={totals ? formatCappedCount(totals.openLeads, totals.capped) : null}
          colorClass="bg-brand-500/10 text-brand-500"
        />
        {canSeeAttention && (
          <StatCard
            stacked={statCardStacked(statCount, false)}
            icon={ArrowRightLeft}
            label={VOCAB.attention.title}
            value={pendingAttention === undefined ? null : formatCount(pendingAttention)}
            colorClass="bg-semantic-warning/10 text-semantic-warning"
          />
        )}
        {canSeeNoContact && (
          <StatCard
            stacked={statCardStacked(statCount, false)}
            icon={Clock}
            label={t`Sem contato`}
            value={noContactClockInvalid ? "—" : noContact === undefined ? null : noContactCountLabel(noContact.total, noContact.totalTruncated)}
            colorClass="bg-semantic-info/10 text-semantic-info"
            to={`${TAB_ROUTES.handoffs}?aba=sem-contato`}
          />
        )}
        <StatCard
          stacked={statCardStacked(statCount, true)}
          icon={Users}
          label={t`Membros da equipe`}
          value={formatCount(header.teamMemberCount)}
          colorClass="bg-semantic-info/10 text-semantic-info"
          className={statLastCardClass(statCount)}
        />
      </div>

      <div>
        <h2 className="text-lg font-semibold text-text-primary mb-3"><Trans>Ações rápidas</Trans></h2>
        <div className="flex gap-3 overflow-x-auto pb-2 md:grid md:grid-cols-4 md:overflow-visible">
          <QuickActionCard icon={Kanban} label={t`Ir ao funil`} onClick={() => onTabChange("board")} />
          <QuickActionCard icon={MessageSquare} label={VOCAB.conversations.nav} onClick={() => onTabChange("inbox")} />
          <QuickActionCard icon={ArrowRightLeft} label={VOCAB.attention.nav} onClick={() => onTabChange("handoffs")} />
          <QuickActionCard icon={Users} label={t`Gerenciar equipe`} onClick={() => onTabChange("team")} />
        </div>
      </div>

      {/* Agenda de hoje (módulo `scheduling` ligado e agenda >= view_own; sozinho, sem isso não desenha nada) */}
      <AgendaTodayCard organizationId={organizationId} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <PipelineByBoardWidget
          boards={pipeline.data}
          fetchedAt={pipeline.fetchedAt}
          loading={pipeline.loading}
          failed={pipeline.failed}
          onRefresh={() => void pipeline.refresh()}
        />
        <TasksCard organizationId={organizationId} memberId={currentMember._id} />
      </div>

      {can("agenda", "view_own") && <UpcomingEventsWidget organizationId={organizationId} />}

      <RecentActivityWidget organizationId={organizationId} />
    </div>
  );
}

// ============================================================================
// Atalho de Relatórios (módulo opcional)
// ============================================================================

function CentralShortcutCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center gap-4 rounded-card border border-brand-500/30 bg-brand-500/5 p-4 text-left transition-colors hover:bg-brand-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base md:p-5"
    >
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-500/15 text-brand-500">
        <BarChart3 size={22} aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-text-primary">{VOCAB.reports.title}</p>
        <p className="text-sm text-text-secondary">
          <Trans>Reservas, receita, conversão e ROAS de mídia paga por unidade, campanha e departamento, em tempo real.</Trans>
        </p>
      </div>
      <ChevronRight size={20} className="shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </button>
  );
}

// ============================================================================
// Tarefas (um cartão só: atrasadas, de hoje e as minhas)
// ============================================================================

const TASK_PRIORITY_BADGE: Record<string, { variant: "default" | "info" | "warning" | "error"; label: string }> = defineCopy(() => ({
  low: { variant: "default", label: t`Baixa` },
  medium: { variant: "info", label: t`Média` },
  high: { variant: "warning", label: t`Alta` },
  urgent: { variant: "error", label: t`Urgente` },
}));

function TasksCard({ organizationId, memberId }: { organizationId: Id<"organizations">; memberId: Id<"teamMembers"> }) {
  const now = useNow(); // só para exibição ("Hoje", "Ontem")
  // Args arredondados (15 min): a assinatura não muda a cada minuto.
  const queryNow = useRoundedNow();
  const { dayStart, dayEnd } = useMemo(() => localDayBounds(queryNow), [queryNow]);
  const overview = useQuery(api.dashboard.getTasksOverview, { organizationId, now: queryNow, dayStart, dayEnd });
  const completeTask = useMutation(api.tasks.completeTask);

  const handleComplete = async (taskId: Id<"tasks">) => {
    try {
      await completeTask({ taskId });
      track("task_completed");
      toast.success(t`Tarefa concluída`);
    } catch {
      toast.error(t`Não foi possível concluir a tarefa.`);
    }
  };

  const tasksRoute = TAB_ROUTES.tasks;
  const quantidadeAtrasadas = overview ? formatCappedCount(overview.overdue, overview.overdueCapped) : "";
  // Atalhos que NAVEGAM (links, não filtros com aria-pressed): 44 px, contador com "+" só quando
  // aquele número é "pelo menos" e maior que zero.
  const shortcuts = overview
    ? [
        { key: "overdue", label: t`Atrasadas`, to: `${tasksRoute}?smart=overdue`, count: overview.overdue, capped: overview.overdueCapped, alert: overview.overdue > 0 },
        { key: "today", label: t`Hoje`, to: `${tasksRoute}?smart=today`, count: overview.dueToday, capped: overview.dueTodayCapped, alert: false },
        { key: "mine", label: t`Minhas`, to: `${tasksRoute}?assignee=${memberId}`, count: overview.myCount, capped: overview.myCountCapped, alert: false },
      ]
    : [];

  return (
    <Card>
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-lg font-semibold text-text-primary">{VOCAB.tasks.title}</h2>
          {overview && overview.overdue > 0 && (
            // Um único texto: o Badge é inline-flex e engolia o espaço entre os nós.
            <Badge variant="error" className="tabular-nums">
              {overview.overdue > 1 ? t`${quantidadeAtrasadas} atrasadas` : t`${quantidadeAtrasadas} atrasada`}
            </Badge>
          )}
        </div>
        <Link
          to={tasksRoute}
          className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-sm font-medium text-brand-500 hover:text-brand-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
        >
          <Trans>Ver todas</Trans>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>

      {overview === undefined ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-11" />
          ))}
        </div>
      ) : (
        <>
          <nav aria-label={t`Abrir tarefas`}className="mb-3 flex gap-2 overflow-x-auto pb-1">
            {shortcuts.map((sc) => (
              <Link
                key={sc.key}
                to={sc.to}
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-surface-overlay px-3.5 text-sm font-medium text-text-secondary hover:text-text-primary transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
              >
                {sc.label}
                <span className={cn("tabular-nums font-semibold", sc.alert ? "text-semantic-error" : "text-text-primary")}>
                  {formatCappedCount(sc.count, sc.capped)}
                </span>
              </Link>
            ))}
          </nav>
          {overview.myTasks.length === 0 ? (
            <EmptyState
              size="sm"
              icon={ListChecks}
              title={t`Nenhuma tarefa sua em aberto`}
              description={VOCAB.tasks.empty.hint}
            />
          ) : (
            <ul className="divide-y divide-border">
              {overview.myTasks.map((task) => {
                const pb = TASK_PRIORITY_BADGE[task.priority] || TASK_PRIORITY_BADGE.medium;
                const isOverdue = task.dueDate !== undefined && task.dueDate < now;
                const tituloTarefa = task.title;
                return (
                  <li key={task._id} className="flex items-center gap-2 py-1">
                    <button
                      type="button"
                      onClick={() => handleComplete(task._id)}
                      className="group/check flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                      aria-label={t`Concluir tarefa: ${tituloTarefa}`}
                    >
                      <span className="h-5 w-5 rounded-full border-2 border-border-strong transition-colors group-hover/check:border-brand-500" />
                    </button>
                    <div className="flex-1 min-w-0">
                      <span className="text-sm text-text-primary truncate block">{task.title}</span>
                      {task.labels.length > 0 && (
                        <TaskLabelChips labels={task.labels} max={3} className="mt-0.5 flex-wrap" />
                      )}
                    </div>
                    <Badge variant={pb.variant} className="text-caption shrink-0 hidden sm:inline-flex">{pb.label}</Badge>
                    {task.dueDate !== undefined && (
                      <span
                        className={cn(
                          "text-xs font-medium tabular-nums shrink-0",
                          isOverdue ? "text-semantic-error" : "text-text-muted"
                        )}
                      >
                        {formatDueRelative(task.dueDate, now)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

// ============================================================================
// Resumo dos funis (foto, sem assinatura)
// ============================================================================

interface PipelineByBoardWidgetProps {
  boards: PipelineSnapshot | null;
  fetchedAt: number | null;
  loading: boolean;
  failed: boolean;
  onRefresh: () => void;
}

function PipelineByBoardWidget({ boards, fetchedAt, loading, failed, onRefresh }: PipelineByBoardWidgetProps) {
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const now = useNow();
  const quando = fetchedAt !== null ? formatRelative(fetchedAt, now) : "";

  const headerRow = (
    <div className="flex items-center justify-between gap-2 mb-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold text-text-primary"><Trans>Resumo dos funis</Trans></h2>
        {fetchedAt !== null && (
          <p className="text-caption text-text-muted"><Trans>Atualizado {quando}</Trans></p>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={t`Atualizar resumo dos funis`}
        onClick={onRefresh}
        disabled={loading}
      >
        <RefreshCw size={16} className={cn(loading && "motion-safe:animate-spin")} aria-hidden="true" />
      </Button>
    </div>
  );

  if (boards === null) {
    return (
      <Card>
        {headerRow}
        {failed ? (
          <p className="text-sm text-text-muted"><Trans>Não foi possível carregar o resumo dos funis.</Trans></p>
        ) : (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-8" />
            ))}
          </div>
        )}
      </Card>
    );
  }

  if (boards.length === 0) {
    return (
      <Card>
        {headerRow}
        <EmptyState size="sm" icon={Kanban} title={VOCAB.funnel.empty.title} description={VOCAB.funnel.empty.hint} />
      </Card>
    );
  }

  const selected = boards.find((b) => b.boardId === selectedBoardId) ?? boards[0];
  const valueBase = selected.stages.reduce((sum, s) => sum + s.totalValue, 0);
  const limiteFunil = formatCount(DASHBOARD_LEAD_CAP);
  const ativosTexto = formatCappedCount(selected.openLeads, selected.capped);
  const valorFunil = formatMoney(selected.openValue, "BRL");

  return (
    <Card>
      {headerRow}

      {boards.length > 1 && (
        <FilterChips
          className="mb-3"
          ariaLabel={t`Escolher funil`}
          onToggle={setSelectedBoardId}
          chips={boards.map((b) => ({
            id: b.boardId,
            label: b.boardName,
            pressed: b.boardId === selected.boardId,
            color: b.boardColor,
          }))}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mb-3 pb-3 border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: selected.boardColor }} />
          <span className="text-sm font-medium text-text-primary truncate">{selected.boardName}</span>
        </div>
        <span className="text-sm text-text-secondary tabular-nums">
          <Trans>{ativosTexto} ativos · {valorFunil}</Trans>
        </span>
      </div>

      {selected.capped && (
        <p className="text-caption text-text-muted mb-3">
          {t`Este funil tem mais de ${limiteFunil} leads; os números contam os ${limiteFunil} mais recentes.`}
        </p>
      )}

      <div className="space-y-3">
        {selected.stages.map((stage) => {
          const percentage = valueBase > 0 ? (stage.totalValue / valueBase) * 100 : 0;
          const quantidadeLeads = formatCount(stage.leadCount);
          const valorEtapa = formatMoney(stage.totalValue, "BRL");
          return (
            <div key={stage.stageId}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-sm font-medium text-text-primary truncate">{stage.stageName}</span>
                  {stage.isClosedWon && (
                    <Badge variant="success" className="text-caption px-1.5 py-0">
                      <Trans>Ganho</Trans>
                    </Badge>
                  )}
                  {stage.isClosedLost && (
                    <Badge variant="error" className="text-caption px-1.5 py-0">
                      <Trans>Perdido</Trans>
                    </Badge>
                  )}
                </div>
                <span className="text-sm text-text-secondary tabular-nums shrink-0">
                  {stage.leadCount === 1 ? <Trans>{quantidadeLeads} lead · {valorEtapa}</Trans> : <Trans>{quantidadeLeads} leads · {valorEtapa}</Trans>}
                </span>
              </div>
              <div className="w-full bg-surface-sunken rounded-full h-2">
                <div
                  className="h-2 rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(percentage, 2)}%`,
                    backgroundColor: stage.stageColor,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function AiActivationBanner({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full min-h-11 flex items-center gap-3 rounded-card border border-brand-500/30 bg-brand-500/5 px-4 py-3 text-left hover:bg-brand-500/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
    >
      <Sparkles size={18} className="shrink-0 text-brand-500" aria-hidden="true" />
      <span className="flex-1 min-w-0 text-sm text-text-primary">
        <Trans>Ative o atendente IA — responda clientes no WhatsApp com revisão humana</Trans>
      </span>
      <ChevronRight size={16} className="shrink-0 text-text-muted" aria-hidden="true" />
    </button>
  );
}

interface StatCardProps {
  icon: React.ElementType;
  label: string;
  /** `null` = carregando. */
  value: string | null;
  colorClass: string;
  /** Rota de destino: o cartão inteiro vira link. */
  to?: string;
  className?: string;
  /** Celular em grade de 2 colunas: ícone acima do texto (`statCardStacked`). */
  stacked?: boolean;
}

function StatCard({ icon: Icon, label, value, colorClass, to, className, stacked = false }: StatCardProps) {
  const card = (
    <Card variant={to ? "interactive" : "default"} className={cn(to && "h-full", !to && className)}>
      {/* Celular em 2 colunas (`stacked`): ícone acima do texto, para o rótulo e o valor caberem inteiros. */}
      <div className={stacked ? "flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3" : "flex items-start gap-3"}>
        <div className={cn("h-8 w-8 rounded-lg flex items-center justify-center shrink-0", colorClass)}>
          <Icon size={18} aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-text-secondary truncate">{label}</p>
          {value === null ? (
            <Skeleton className={cn("w-16 mt-0.5", stacked ? "h-7 sm:h-8" : "h-8")} />
          ) : (
            <p className={cn("font-bold tabular-nums text-text-primary", stacked ? "text-xl sm:text-2xl" : "text-2xl")}>{value}</p>
          )}
        </div>
      </div>
    </Card>
  );
  if (!to) return card;
  return (
    <Link
      to={to}
      className={cn("block min-w-0 rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base", className)}
    >
      {card}
    </Link>
  );
}

interface QuickActionCardProps {
  icon: React.ElementType;
  label: string;
  onClick: () => void;
}

function QuickActionCard({ icon: Icon, label, onClick }: QuickActionCardProps) {
  return (
    <Card
      variant="interactive"
      onClick={onClick}
      className="min-w-[140px] min-h-11 shrink-0 md:min-w-0 md:shrink !p-3 flex items-center gap-3"
    >
      <Icon size={20} className="text-brand-400 shrink-0" aria-hidden="true" />
      <span className="text-sm font-medium text-text-primary">{label}</span>
    </Card>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-6 md:space-y-8 max-w-7xl">
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72" />
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} variant="card" className="h-24" />
        ))}
      </div>
      <Skeleton variant="card" className="h-12" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Skeleton variant="card" className="h-48" />
        <Skeleton variant="card" className="h-48" />
      </div>
    </div>
  );
}
