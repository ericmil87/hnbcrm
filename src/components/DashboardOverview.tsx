import { usePageTitle } from "@/hooks/usePageTitle";
import { useState } from "react";
import { useOutletContext, useNavigate } from "react-router";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Avatar } from "@/components/ui/Avatar";
import { Skeleton } from "@/components/ui/Skeleton";
import type { Tab } from "@/lib/routes";
import { TAB_ROUTES } from "@/lib/routes";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { OnboardingChecklist } from "@/components/onboarding/OnboardingChecklist";
import { usePermissions } from "@/hooks/usePermissions";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { RecentActivityWidget } from "@/components/RecentActivityWidget";
import { UpcomingTasksWidget } from "@/components/UpcomingTasksWidget";
import { UpcomingEventsWidget } from "@/components/UpcomingEventsWidget";
import { AgendaTodayCard } from "@/components/agenda/AgendaTodayCard";
import { TaskLabelChips } from "@/components/tasks/TaskKanbanBoard";
import { VOCAB } from "@/lib/vocab";
import { toast } from "sonner";
import {
  Handshake,
  DollarSign,
  Target,
  ArrowRightLeft,
  Users,
  Kanban,
  MessageSquare,
  Contact2,
  ScrollText,
  Globe,
  Webhook,
  Bookmark,
  Zap,
  Search,
  Sparkles,
  FileUp,
  CheckSquare,
  ChevronRight,
  BarChart3,
} from "lucide-react";
import { formatDueRelative, formatMoney } from "@/lib/format";

export function DashboardOverview() {
  usePageTitle(VOCAB.dashboard.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const navigate = useNavigate();
  const onTabChange = (tab: Tab) => navigate(TAB_ROUTES[tab]);
  const stats = useQuery(api.dashboard.getDashboardStats, { organizationId });
  const currentMember = useQuery(api.teamMembers.getCurrentTeamMember, { organizationId });
  // Banner discreto de ativação da IA — só aparece quando a IA ainda não está ativa.
  const aiStatus = useQuery(api.aiSettings.getAiStatus, { organizationId });
  // Banner da IA e checklist de configuração são tarefas de quem configura a
  // org (ativar IA, webhook, chave API exigem settings:manage) — para agente
  // seriam convites a telas que ele não pode usar.
  const { can } = usePermissions(organizationId);
  const canConfigure = can("settings", "manage");
  // Atalho de Relatórios — só com o módulo opcional ligado.
  const { modules } = useOrgModules(organizationId);
  const showCentral = modules.central && can("reports", "view");

  if (!stats || !currentMember) {
    return <LoadingSkeleton />;
  }

  const totalPipelineValue = stats.pipelineStats.reduce((sum, b) => sum + b.totalValue, 0);
  const totalLeads = stats.pipelineStats.reduce((sum, b) => sum + b.totalLeads, 0);
  const firstName = currentMember.name.split(" ")[0];

  return (
    <div className="space-y-8 max-w-7xl">
      {/* 1. Hero Section */}
      <div className="flex items-center gap-4">
        <div className="h-12 w-12 md:h-14 md:w-14 rounded-2xl bg-brand-500/10 flex items-center justify-center shrink-0">
          <Handshake size={28} className="text-brand-500" />
        </div>
        <div>
          <h1 className="text-2xl md:text-3xl font-bold text-text-primary">Olá, {firstName}!</h1>
          <p className="text-sm md:text-base text-text-secondary">
            {stats.organizationName} — Sua equipe e a IA, juntas no seu CRM.
          </p>
        </div>
      </div>

      {/* Banner discreto — ativação da IA (só quando ainda não está ativa) */}
      {canConfigure && aiStatus?.active === false && (
        <AiActivationBanner onClick={() => onTabChange("settings")} />
      )}

      {showCentral && <CentralShortcutCard onClick={() => onTabChange("central")} />}

      {/* Onboarding Checklist */}
      {canConfigure && <OnboardingChecklist organizationId={organizationId} />}

      {/* 2. Quick Stats Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        <StatCard
          icon={DollarSign}
          label="Valor do funil"
          value={formatMoney(totalPipelineValue, "BRL", { compact: true })}
          colorClass="bg-semantic-success/10 text-semantic-success"
        />
        <StatCard
          icon={Target}
          label="Leads ativos"
          value={totalLeads.toString()}
          colorClass="bg-brand-500/10 text-brand-500"
        />
        <StatCard
          icon={ArrowRightLeft}
          label={VOCAB.attention.title}
          value={stats.pendingHandoffs.toString()}
          colorClass="bg-semantic-warning/10 text-semantic-warning"
        />
        <StatCard
          icon={Users}
          label="Membros da equipe"
          value={stats.teamMemberCount.toString()}
          colorClass="bg-semantic-info/10 text-semantic-info"
        />
      </div>

      {/* 3. Quick Actions */}
      <div>
        <h2 className="text-lg font-semibold text-text-primary mb-3">Ações rápidas</h2>
        <div className="flex gap-3 overflow-x-auto pb-2 md:grid md:grid-cols-4 md:overflow-visible">
          <QuickActionCard icon={Kanban} label={`Ir ao ${VOCAB.funnel.one}`} onClick={() => onTabChange("board")} />
          <QuickActionCard icon={MessageSquare} label={VOCAB.conversations.nav} onClick={() => onTabChange("inbox")} />
          <QuickActionCard icon={ArrowRightLeft} label={VOCAB.attention.nav} onClick={() => onTabChange("handoffs")} />
          <QuickActionCard icon={Users} label="Gerenciar equipe" onClick={() => onTabChange("team")} />
        </div>
      </div>

      {/* 3b. Agenda de hoje (módulo `scheduling` ligado e agenda >= view_own; sozinho, sem isso não desenha nada) */}
      <AgendaTodayCard organizationId={organizationId} />

      {/* 4. Pipeline + Team Performance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Pipeline por Board */}
        <PipelineByBoardWidget pipelineStats={stats.pipelineStats} />

        {/* Desempenho da Equipe */}
        <Card>
          <h3 className="text-lg font-semibold text-text-primary mb-4">Desempenho da equipe</h3>
          {stats.teamPerformance.length === 0 ? (
            <p className="text-text-muted">Nenhum dado de equipe ainda.</p>
          ) : (
            <div className="space-y-2">
              {stats.teamPerformance.map((member, index) => (
                <div
                  key={index}
                  className="flex items-center justify-between p-2 bg-surface-sunken rounded-lg"
                >
                  <div className="flex items-center gap-2">
                    <Avatar
                      name={member.memberName}
                      type={member.memberType as "human" | "ai"}
                      size="sm"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-text-primary">{member.memberName}</span>
                      <Badge variant={member.memberType === "ai" ? "warning" : "info"}>
                        {member.memberType === "ai" ? "IA" : "Humano"}
                      </Badge>
                    </div>
                  </div>
                  <span className="text-sm font-semibold text-text-primary tabular-nums">
                    {member.leadCount} {member.leadCount === 1 ? "lead" : "leads"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* 4b. Minhas Tarefas */}
      <MyTasksWidget organizationId={organizationId} onTabChange={onTabChange} />

      {/* 4c. Upcoming Tasks + Events Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <UpcomingTasksWidget organizationId={organizationId} />
        {can("agenda", "view_own") && <UpcomingEventsWidget organizationId={organizationId} />}
      </div>

      {/* 5. Feature Overview Grid */}
      <div>
        <h2 className="text-lg font-semibold text-text-primary mb-4">Plataforma HNBCRM</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {existingFeatures(totalLeads, totalPipelineValue, stats, onTabChange).map((feature, idx) => (
            <FeatureCard key={idx} {...feature} />
          ))}
        </div>
      </div>

      {/* 6. Coming Soon Section */}
      <div>
        <div className="flex items-center gap-3 mb-4">
          <h2 className="text-lg font-semibold text-text-primary">Em breve</h2>
          <Badge variant="warning">Próximas funcionalidades</Badge>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {comingSoonFeatures(
            () => onTabChange("settings"),
            () => navigate(`${TAB_ROUTES.settings}?secao=data`)
          ).map((feature, idx) => (
            <ComingSoonCard key={idx} {...feature} />
          ))}
        </div>
      </div>

      {/* 7. Recent Activity */}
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
          Reservas, receita, conversão e ROAS de mídia paga por unidade, campanha e departamento, em tempo real.
        </p>
      </div>
      <ChevronRight size={20} className="shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </button>
  );
}

// ============================================================================
// My Tasks Widget
// ============================================================================

const TASK_PRIORITY_BADGE: Record<string, { variant: "default" | "info" | "warning" | "error"; label: string }> = {
  low: { variant: "default", label: "Baixa" },
  medium: { variant: "info", label: "Média" },
  high: { variant: "warning", label: "Alta" },
  urgent: { variant: "error", label: "Urgente" },
};

function MyTasksWidget({
  organizationId,
  onTabChange,
}: {
  organizationId: Id<"organizations">;
  onTabChange: (tab: Tab) => void;
}) {
  const [now] = useState(() => Date.now()); // só para exibição
  // Mesmo `now` arredondado do UpcomingTasksWidget: args idênticos = UMA
  // assinatura de getTaskCounts no painel (o cliente do Convex deduplica).
  const queryNow = useRoundedNow();
  const myTasks = useQuery(api.tasks.getMyTasks, { organizationId });
  const taskCounts = useQuery(api.tasks.getTaskCounts, { organizationId, now: queryNow });
  const completeTask = useMutation(api.tasks.completeTask);

  const handleComplete = async (taskId: Id<"tasks">) => {
    try {
      await completeTask({ taskId });
      toast.success("Tarefa concluída");
    } catch {
      toast.error("Não foi possível concluir a tarefa.");
    }
  };

  return (
    <Card>
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-semibold text-text-primary">Minhas tarefas</h3>
          {taskCounts && taskCounts.overdue > 0 && (
            <Badge variant="error">{taskCounts.overdue} atrasada{taskCounts.overdue > 1 ? "s" : ""}</Badge>
          )}
        </div>
        <button
          onClick={() => onTabChange("tasks")}
          className="flex items-center gap-1 text-sm text-brand-500 hover:text-brand-400 transition-colors font-medium"
        >
          Ver todas
          <ChevronRight size={16} />
        </button>
      </div>

      {myTasks === undefined ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : myTasks.length === 0 ? (
        <p className="text-sm text-text-muted py-4 text-center">Nenhuma tarefa pendente.</p>
      ) : (
        <div className="space-y-1">
          {myTasks.slice(0, 5).map((task) => {
            const pb = TASK_PRIORITY_BADGE[task.priority] || TASK_PRIORITY_BADGE.medium;
            const isOverdue = task.dueDate && task.dueDate < now && task.status !== "completed";
            return (
              <div
                key={task._id}
                className="flex items-center gap-2 px-2 py-2 rounded-lg hover:bg-surface-sunken transition-colors"
              >
                <button
                  onClick={() => handleComplete(task._id)}
                  className="shrink-0 w-5 h-5 rounded-full border-2 border-border-strong hover:border-brand-500 flex items-center justify-center transition-colors"
                  aria-label="Concluir tarefa"
                />
                <div className="flex-1 min-w-0">
                  <span className="text-sm text-text-primary truncate block">{task.title}</span>
                  {task.labels?.length > 0 && (
                    <TaskLabelChips labels={task.labels} max={3} className="mt-0.5 flex-wrap" />
                  )}
                </div>
                <Badge variant={pb.variant} className="text-caption shrink-0">{pb.label}</Badge>
                {task.dueDate && (
                  <span
                    className={cn(
                      "text-xs font-medium tabular-nums shrink-0",
                      isOverdue ? "text-semantic-error" : "text-text-muted"
                    )}
                  >
                    {formatDueRelative(task.dueDate, now)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ============================================================================
// Helper Components
// ============================================================================

interface BoardPipelineStats {
  boardId: string;
  boardName: string;
  boardColor: string;
  boardOrder: number;
  totalLeads: number;
  totalValue: number;
  stages: {
    stageId: string;
    stageName: string;
    stageColor: string;
    stageOrder: number;
    leadCount: number;
    totalValue: number;
    isClosedWon: boolean;
    isClosedLost: boolean;
  }[];
}

interface PipelineByBoardWidgetProps {
  pipelineStats: BoardPipelineStats[];
}

function PipelineByBoardWidget({ pipelineStats }: PipelineByBoardWidgetProps) {
  const [selectedBoardIdx, setSelectedBoardIdx] = useState(0);

  // Edge case: no boards
  if (pipelineStats.length === 0) {
    return (
      <Card>
        <h3 className="text-lg font-semibold text-text-primary mb-4">Resumo dos funis</h3>
        <p className="text-text-muted">Nenhum lead nos funis ainda.</p>
      </Card>
    );
  }

  // Ensure selectedBoardIdx is valid
  const safeIdx = selectedBoardIdx >= 0 && selectedBoardIdx < pipelineStats.length ? selectedBoardIdx : 0;
  const selectedBoard = pipelineStats[safeIdx];

  return (
    <Card>
      <h3 className="text-lg font-semibold text-text-primary mb-4">Resumo dos funis</h3>

      {/* Board tabs (only show if 2+ boards) */}
      {pipelineStats.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-3 mb-3">
          {pipelineStats.map((board, idx) => (
            <button
              key={board.boardId}
              onClick={() => setSelectedBoardIdx(idx)}
              className={cn(
                "flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors",
                idx === safeIdx
                  ? "bg-brand-600 text-white"
                  : "bg-surface-overlay text-text-secondary hover:bg-surface-raised"
              )}
            >
              <div
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: board.boardColor }}
              />
              {board.boardName}
            </button>
          ))}
        </div>
      )}

      {/* Board summary */}
      <div className="flex items-center justify-between mb-3 pb-3 border-b border-border">
        <div className="flex items-center gap-2">
          <div
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: selectedBoard.boardColor }}
          />
          <span className="text-sm font-medium text-text-primary">{selectedBoard.boardName}</span>
        </div>
        <span className="text-sm text-text-secondary tabular-nums">
          {selectedBoard.totalLeads} {selectedBoard.totalLeads === 1 ? "lead" : "leads"} · R$ {selectedBoard.totalValue.toLocaleString("pt-BR")}
        </span>
      </div>

      {/* Stage breakdown */}
      <div className="space-y-3">
        {selectedBoard.stages.map((stage) => {
          const percentage =
            selectedBoard.totalValue > 0 ? (stage.totalValue / selectedBoard.totalValue) * 100 : 0;
          return (
            <div key={stage.stageId}>
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-primary">{stage.stageName}</span>
                  {stage.isClosedWon && (
                    <Badge variant="success" className="text-caption px-1.5 py-0">
                      Ganho
                    </Badge>
                  )}
                  {stage.isClosedLost && (
                    <Badge variant="error" className="text-caption px-1.5 py-0">
                      Perdido
                    </Badge>
                  )}
                </div>
                <span className="text-sm text-text-secondary tabular-nums">
                  {stage.leadCount} {stage.leadCount === 1 ? "lead" : "leads"} · R$ {stage.totalValue.toLocaleString("pt-BR")}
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
      className="w-full flex items-center gap-3 rounded-card border border-brand-500/30 bg-brand-500/5 px-4 py-3 text-left hover:bg-brand-500/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
    >
      <Sparkles size={18} className="shrink-0 text-brand-500" />
      <span className="flex-1 min-w-0 text-sm text-text-primary">
        Ative o atendente IA — responda clientes no WhatsApp com revisão humana
      </span>
      <ChevronRight size={16} className="shrink-0 text-text-muted" />
    </button>
  );
}

interface StatCardProps {
  icon: React.ElementType;
  label: string;
  value: string;
  colorClass: string;
}

function StatCard({ icon: Icon, label, value, colorClass }: StatCardProps) {
  return (
    <Card>
      <div className="flex items-start gap-3">
        <div className={cn("h-8 w-8 rounded-lg flex items-center justify-center shrink-0", colorClass)}>
          <Icon size={18} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-text-secondary truncate">{label}</p>
          <p className="text-2xl font-bold tabular-nums text-text-primary">{value}</p>
        </div>
      </div>
    </Card>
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
      className="min-w-[140px] shrink-0 md:min-w-0 md:shrink !p-3 flex items-center gap-3"
    >
      <Icon size={20} className="text-brand-400 shrink-0" />
      <span className="text-sm font-medium text-text-primary">{label}</span>
    </Card>
  );
}

interface FeatureCardProps {
  icon: React.ElementType;
  title: string;
  description: string;
  dataBadge?: string;
  tab: Tab;
  onClick: () => void;
}

function FeatureCard({ icon: Icon, title, description, dataBadge, onClick }: FeatureCardProps) {
  return (
    <Card variant="interactive" onClick={onClick} className="flex flex-col gap-3">
      <div className="flex items-start justify-between">
        <div className="h-10 w-10 rounded-xl bg-brand-500/10 flex items-center justify-center shrink-0">
          <Icon size={20} className="text-brand-400" />
        </div>
        {dataBadge && (
          <Badge variant="brand" className="text-xs">
            {dataBadge}
          </Badge>
        )}
      </div>
      <div>
        <h4 className="text-sm font-semibold text-text-primary">{title}</h4>
        <p className="text-xs text-text-muted mt-1 line-clamp-2">{description}</p>
      </div>
    </Card>
  );
}

interface ComingSoonCardProps {
  icon: React.ElementType;
  title: string;
  description: string;
  /** Cards de features já disponíveis usam badge/estilo "novidade" em vez de "Em Breve". */
  available?: boolean;
  onClick?: () => void;
}

function ComingSoonCard({ icon: Icon, title, description, available, onClick }: ComingSoonCardProps) {
  return (
    <Card
      variant={available ? "interactive" : "default"}
      onClick={available ? onClick : undefined}
      className={cn("flex flex-col gap-3", !available && "opacity-60")}
    >
      <div className="flex items-start justify-between">
        <div
          className={cn(
            "h-10 w-10 rounded-xl flex items-center justify-center shrink-0",
            available ? "bg-brand-500/10" : "bg-surface-overlay"
          )}
        >
          <Icon size={20} className={available ? "text-brand-400" : "text-text-muted"} />
        </div>
        <Badge variant={available ? "success" : "warning"} className="text-xs">
          {available ? "Novidade" : "Em Breve"}
        </Badge>
      </div>
      <div>
        <h4 className={cn("text-sm font-semibold", available ? "text-text-primary" : "text-text-secondary")}>
          {title}
        </h4>
        <p className="text-xs text-text-muted mt-1 line-clamp-2">{description}</p>
      </div>
    </Card>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-8 max-w-7xl">
      <div className="flex items-center gap-4">
        <Skeleton variant="circle" className="h-14 w-14 rounded-2xl" />
        <div className="space-y-2 flex-1">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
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
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} variant="card" className="h-28" />
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// Data
// ============================================================================

function existingFeatures(
  totalLeads: number,
  totalPipelineValue: number,
  stats: {
    pendingHandoffs: number;
    teamMemberCount: number;
  },
  onTabChange: (tab: Tab) => void
) {
  return [
    {
      icon: Kanban,
      title: "Funil de vendas",
      description: "Gerencie leads com drag-and-drop entre etapas configuráveis",
      dataBadge: `${totalLeads} ${totalLeads === 1 ? "lead" : "leads"}`,
      tab: "board" as Tab,
      onClick: () => onTabChange("board"),
    },
    {
      icon: Target,
      title: "Gestão de leads",
      description: "Qualificação BANT, temperatura, prioridade e campos personalizados",
      dataBadge: formatMoney(totalPipelineValue, "BRL", { compact: true }),
      tab: "board" as Tab,
      onClick: () => onTabChange("board"),
    },
    {
      icon: Contact2,
      title: "Contatos",
      description: "Cadastro completo com busca por nome, e-mail e empresa",
      tab: "contacts" as Tab,
      onClick: () => onTabChange("contacts"),
    },
    {
      icon: MessageSquare,
      title: "Conversas de vários canais",
      description: "WhatsApp, Telegram, e-mail e chat do site em um só lugar",
      dataBadge: "Multicanal",
      tab: "inbox" as Tab,
      onClick: () => onTabChange("inbox"),
    },
    {
      icon: ArrowRightLeft,
      title: VOCAB.attention.title,
      description: "Quando a IA precisa de alguém da equipe, a conversa vai para você",
      dataBadge: stats.pendingHandoffs > 0 ? `${stats.pendingHandoffs} pendentes` : undefined,
      tab: "handoffs" as Tab,
      onClick: () => onTabChange("handoffs"),
    },
    {
      icon: Users,
      title: "Equipe e IA juntas",
      description: "Gerencie pessoas e agentes de IA como uma só equipe",
      dataBadge: `${stats.teamMemberCount} membros`,
      tab: "team" as Tab,
      onClick: () => onTabChange("team"),
    },
    {
      icon: ScrollText,
      title: VOCAB.audit.title,
      description: "Histórico detalhado de todas as ações com filtros e exportação",
      dataBadge: "Exportável",
      tab: "audit" as Tab,
      onClick: () => onTabChange("audit"),
    },
    {
      icon: Globe,
      title: "API REST",
      description: "113 endpoints autenticados para integrações externas via X-API-Key",
      dataBadge: "113 endpoints",
      tab: "settings" as Tab,
      onClick: () => onTabChange("settings"),
    },
    {
      icon: Webhook,
      title: "Avisos automáticos",
      description: "Avise outros sistemas em tempo real sobre o que acontece no CRM",
      dataBadge: "Tempo real",
      tab: "settings" as Tab,
      onClick: () => onTabChange("settings"),
    },
    {
      icon: Bookmark,
      title: VOCAB.viewMode.saved,
      description: "Filtros personalizados para leads e contatos com compartilhamento",
      tab: "board" as Tab,
      onClick: () => onTabChange("board"),
    },
  ];
}

function comingSoonFeatures(onOpenAiSettings: () => void, onOpenDataSettings: () => void) {
  return [
    {
      icon: Sparkles,
      title: "Copiloto e Atendente IA",
      description: "Já disponível. Ative em Configurações → IA",
      available: true,
      onClick: onOpenAiSettings,
    },
    {
      icon: Zap,
      title: "Automações",
      description: "Regras automáticas para mover leads, atribuir e notificar a equipe",
    },
    {
      icon: Search,
      title: "Busca rápida",
      description: "Atalho Cmd+K para acessar qualquer recurso do CRM",
    },
    {
      icon: FileUp,
      title: "Importar e exportar",
      description: "Já disponível. Abra Configurações → Dados",
      available: true,
      onClick: onOpenDataSettings,
    },
  ];
}

