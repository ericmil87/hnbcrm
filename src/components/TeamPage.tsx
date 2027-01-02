import { EmptyState } from "@/components/ui/EmptyState";
import { usePageTitle } from "@/hooks/usePageTitle";
import { VOCAB } from "@/lib/vocab";
import { useState, useMemo } from "react";
import { useOutletContext } from "react-router";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/SearchInput";
import { Badge } from "@/components/ui/Badge";
import { Avatar } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import { PermissionGate } from "@/components/guards/PermissionGate";
import { InviteMemberModal } from "@/components/team/InviteMemberModal";
import { MemberDetailSlideOver } from "@/components/team/MemberDetailSlideOver";
import { TeamNumbersLink } from "@/components/team/MemberReportLink";
import { usePermissions } from "@/hooks/usePermissions";
import { useReportsAccess } from "@/hooks/useReportsAccess";
import { useOpenEntityParam } from "@/hooks/useOpenEntityParam";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { stringParam } from "@/lib/searchParamState";
import { cn } from "@/lib/utils";
import { isPendingMember } from "@/lib/teamMembers";
import {
  UserPlus,
  Users,
  Bot,
  Shield,
  Filter,
} from "lucide-react";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

type RoleFilter = "all" | "admin" | "manager" | "agent" | "ai";
type TypeFilter = "all" | "human" | "ai";
type StatusFilter = "all" | "active" | "busy" | "pending" | "removed";

const ROLE_LABELS: Record<string, string> = defineCopy(() => ({
  admin: tr`Administrador`,
  manager: tr`Gerente`,
  agent: tr`Atendente`,
  ai: tr`IA`,
}));

const STATUS_LABELS: Record<string, string> = defineCopy(() => ({
  active: tr`Ativo`,
  busy: tr`Ocupado`,
  pending: tr`Convite antigo`,
  removed: tr`Removido`,
}));

/**
 * Vínculo com a org vem antes da presença: removido (`removed` do backend, ou
 * o `status: "inactive"` legado) não é "membro inativo", é ex-membro — e fica
 * fora da lista padrão e das contagens.
 */
function memberStatus(m: {
  status: string;
  type?: string;
  userId?: string | null;
  removed?: boolean;
  pending?: boolean;
}): "active" | "busy" | "pending" | "removed" {
  if (m.removed || m.status === "inactive") return "removed";
  // Convite antigo sem conta: ninguém entra com ele até alguém reenviar.
  if (isPendingMember(m)) return "pending";
  return m.status === "busy" ? "busy" : "active";
}

export function TeamPage() {
  usePageTitle(VOCAB.team.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { can, member: currentMember, isLoading: permissionsLoading } = usePermissions(organizationId);
  const canManage = can("team", "manage");
  const reportsAccess = useReportsAccess(organizationId);
  // Mesma regra do menu. Quem vê os números da equipe também entra: "Números da equipe" volta para cá.
  const canView = can("team", "view") || (!!reportsAccess?.enabled && reportsAccess.canSeeTeam);

  const [showInvite, setShowInvite] = useState(false);
  // Membro aberto (push: o "voltar" fecha) e busca (replace) moram na URL.
  const memberParam = useOpenEntityParam("member");
  const selectedMemberId = memberParam.id as Id<"teamMembers"> | null;
  const setSelectedMemberId = (id: Id<"teamMembers"> | null) =>
    id ? memberParam.open(id) : memberParam.close();
  const { value: searchParam, set: setSearchParam } = useSearchParamState("q", stringParam, {
    preventScrollReset: true,
  });
  const search = searchParam ?? "";
  const setSearch = (value: string) => setSearchParam(value);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [showFilters, setShowFilters] = useState(false);

  const teamMembers = useQuery(api.teamMembers.getTeamMembers, canView ? { organizationId } : "skip");

  const filteredMembers = useMemo(() => {
    if (!teamMembers) return [];

    return teamMembers.filter((m) => {
      // Search
      if (search) {
        const q = search.toLowerCase();
        const matchesName = m.name.toLowerCase().includes(q);
        const matchesEmail = m.email?.toLowerCase().includes(q);
        if (!matchesName && !matchesEmail) return false;
      }

      // Role
      if (roleFilter !== "all" && m.role !== roleFilter) return false;

      // Type
      if (typeFilter !== "all" && m.type !== typeFilter) return false;

      // Status — "Todos" = membros atuais; removidos só no filtro próprio
      const status = memberStatus(m);
      if (statusFilter === "all" ? status === "removed" : status !== statusFilter) return false;

      return true;
    });
  }, [teamMembers, search, roleFilter, typeFilter, statusFilter]);

  const selectedMember = useMemo(() => {
    if (!selectedMemberId || !teamMembers) return null;
    return teamMembers.find((m) => m._id === selectedMemberId) || null;
  }, [selectedMemberId, teamMembers]);

  // Stats
  const stats = useMemo(() => {
    if (!teamMembers) return { total: 0, humans: 0, ais: 0, active: 0 };
    const current = teamMembers.filter((m) => memberStatus(m) !== "removed");
    return {
      total: current.length,
      humans: current.filter((m) => m.type === "human").length,
      ais: current.filter((m) => m.type === "ai").length,
      active: current.filter((m) => memberStatus(m) === "active").length,
    };
  }, [teamMembers]);

  const hasActiveFilters = roleFilter !== "all" || typeFilter !== "all" || statusFilter !== "all";
  const totalMembros = stats.total;
  const ativos = stats.active;

  const clearFilters = () => {
    setRoleFilter("all");
    setTypeFilter("all");
    setStatusFilter("all");
    setSearch("");
  };

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case "admin": return "brand" as const;
      case "manager": return "info" as const;
      case "agent": return "success" as const;
      case "ai": return "warning" as const;
      default: return "default" as const;
    }
  };

  const getStatusBadgeVariant = (status: string) => {
    switch (status) {
      case "active": return "success" as const;
      case "busy": return "warning" as const;
      case "removed": return "error" as const;
      case "pending": return "default" as const;
      default: return "default" as const;
    }
  };

  if (!canView && !permissionsLoading && reportsAccess !== undefined) {
    return <EmptyState icon={Users} title={tr`Sem acesso`} description={tr`Você não tem permissão para ver a equipe. Peça a um administrador.`} />;
  }

  if (!teamMembers) {
    return (
      <div className="flex justify-center items-center h-64">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-text-primary"><Trans>Equipe</Trans></h2>
          <p className="text-sm text-text-secondary mt-1">
            <Trans>{totalMembros} membros &middot; {ativos} ativos</Trans>
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <TeamNumbersLink access={reportsAccess} />
          <PermissionGate
            organizationId={organizationId}
            category="team"
            level="manage"
          >
            <Button onClick={() => setShowInvite(true)}>
              <UserPlus size={18} />
              <Trans>Adicionar membro</Trans>
            </Button>
          </PermissionGate>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card className="flex items-center gap-3 !p-3">
          <div className="flex items-center justify-center h-10 w-10 rounded-lg bg-brand-500/10 shrink-0">
            <Users size={20} className="text-brand-500" />
          </div>
          <div>
            <p className="text-xl font-bold text-text-primary tabular-nums">{stats.total}</p>
            <p className="text-xs text-text-muted"><Trans>Total</Trans></p>
          </div>
        </Card>
        <Card className="flex items-center gap-3 !p-3">
          <div className="flex items-center justify-center h-10 w-10 rounded-lg bg-semantic-info/10 shrink-0">
            <Users size={20} className="text-semantic-info" />
          </div>
          <div>
            <p className="text-xl font-bold text-text-primary tabular-nums">{stats.humans}</p>
            <p className="text-xs text-text-muted"><Trans>Humanos</Trans></p>
          </div>
        </Card>
        <Card className="flex items-center gap-3 !p-3">
          <div className="flex items-center justify-center h-10 w-10 rounded-lg bg-semantic-warning/10 shrink-0">
            <Bot size={20} className="text-semantic-warning" />
          </div>
          <div>
            <p className="text-xl font-bold text-text-primary tabular-nums">{stats.ais}</p>
            <p className="text-xs text-text-muted"><Trans>Agentes de IA</Trans></p>
          </div>
        </Card>
        <Card className="flex items-center gap-3 !p-3">
          <div className="flex items-center justify-center h-10 w-10 rounded-lg bg-semantic-success/10 shrink-0">
            <Shield size={20} className="text-semantic-success" />
          </div>
          <div>
            <p className="text-xl font-bold text-text-primary tabular-nums">{stats.active}</p>
            <p className="text-xs text-text-muted"><Trans>Ativos</Trans></p>
          </div>
        </Card>
      </div>

      {/* Search & Filters */}
      <div className="space-y-3">
        <div className="flex gap-2">
          <div className="flex-1">
            <SearchInput
              value={search}
              onValueChange={setSearch}
              placeholder={tr`Buscar por nome ou e-mail…`}
              ariaLabel={tr`Buscar membros`}
            />
          </div>
          <Button
            variant={hasActiveFilters ? "primary" : "secondary"}
            size="md"
            onClick={() => setShowFilters(!showFilters)}
            aria-label={tr`Filtros`}
          >
            <Filter size={18} />
            <span className="hidden sm:inline"><Trans>Filtros</Trans></span>
          </Button>
        </div>

        {showFilters && (
          <div className="flex flex-wrap gap-3 p-3 bg-surface-raised border border-border rounded-lg animate-fade-in-up">
            {/* Role filter */}
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">
                <Trans>Função</Trans>
              </label>
              <div className="flex flex-wrap gap-1">
                {(["all", "admin", "manager", "agent", "ai"] as RoleFilter[]).map((r) => (
                  <button
                    key={r}
                    onClick={() => setRoleFilter(r)}
                    className={cn(
                      "px-2.5 py-1 rounded-full text-xs font-medium transition-colors min-h-[32px]",
                      roleFilter === r
                        ? "bg-brand-600 text-white"
                        : "bg-surface-overlay text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {r === "all" ? tr`Todos` : ROLE_LABELS[r]}
                  </button>
                ))}
              </div>
            </div>

            {/* Type filter */}
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">
                <Trans>Tipo</Trans>
              </label>
              <div className="flex gap-1">
                {(["all", "human", "ai"] as TypeFilter[]).map((t) => (
                  <button
                    key={t}
                    onClick={() => setTypeFilter(t)}
                    className={cn(
                      "px-2.5 py-1 rounded-full text-xs font-medium transition-colors min-h-[32px]",
                      typeFilter === t
                        ? "bg-brand-600 text-white"
                        : "bg-surface-overlay text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {t === "all" ? tr`Todos` : t === "human" ? tr`Humano` : tr`IA`}
                  </button>
                ))}
              </div>
            </div>

            {/* Status filter */}
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">
                <Trans>Status</Trans>
              </label>
              <div className="flex flex-wrap gap-1">
                {(["all", "active", "busy", "pending", "removed"] as StatusFilter[]).map((s) => (
                  <button
                    key={s}
                    onClick={() => setStatusFilter(s)}
                    className={cn(
                      "px-2.5 py-1 rounded-full text-xs font-medium transition-colors min-h-[32px]",
                      statusFilter === s
                        ? "bg-brand-600 text-white"
                        : "bg-surface-overlay text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {s === "all" ? tr`Todos` : STATUS_LABELS[s]}
                  </button>
                ))}
              </div>
            </div>

            {hasActiveFilters && (
              <div className="flex items-end">
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  <Trans>Limpar filtros</Trans>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Members grid */}
      {filteredMembers.length === 0 ? (
        <EmptyState
          icon={Users}
          title={search || hasActiveFilters ? tr`Nenhum membro encontrado` : VOCAB.team.empty.title}
          description={search || hasActiveFilters ? tr`Tente ajustar a busca ou os filtros.` : VOCAB.team.empty.hint}
          action={search || hasActiveFilters ? { label: tr`Limpar filtros`, onClick: clearFilters } : undefined}
        />
      ) : (
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
          {filteredMembers.map((member) => {
            const status = memberStatus(member);
            // Sem `team:view` o servidor não manda a data: a linha some em vez de mostrar data inválida.
            const desde = member.createdAt === undefined ? null : new Date(member.createdAt).toLocaleDateString("pt-BR");
            return (
            <Card
              key={member._id}
              variant="interactive"
              onClick={() => setSelectedMemberId(member._id)}
              className={cn(
                "relative",
                status === "removed" && "opacity-60"
              )}
            >
              <div className="flex items-center gap-3 mb-3">
                <Avatar
                  name={member.name}
                  type={member.type as "human" | "ai"}
                  size="lg"
                  status={status === "removed" || status === "pending" ? "inactive" : status}
                />
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-text-primary truncate">
                    {member.name}
                  </h3>
                  {member.email && (
                    <p className="text-sm text-text-secondary truncate">
                      {member.email}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant={getRoleBadgeVariant(member.role)}>
                  {ROLE_LABELS[member.role] || member.role}
                </Badge>
                <Badge variant={member.type === "ai" ? "warning" : "info"}>
                  {member.type === "ai" ? tr`IA` : tr`Humano`}
                </Badge>
                <Badge variant={getStatusBadgeVariant(status)}>
                  {STATUS_LABELS[status]}
                </Badge>
              </div>

              {desde && (
                <div className="text-xs text-text-muted mt-3">
                  <Trans>Desde {desde}</Trans>
                </div>
              )}
            </Card>
            );
          })}
        </div>
      )}

      {/* Invite modal */}
      <InviteMemberModal
        open={showInvite}
        onClose={() => setShowInvite(false)}
        organizationId={organizationId}
        canCreateKeysForOthers={currentMember?.role === "admin"}
      />

      {/* Member detail slide-over */}
      <MemberDetailSlideOver
        open={!!selectedMember}
        onClose={() => setSelectedMemberId(null)}
        member={selectedMember as any}
        organizationId={organizationId}
        canManage={canManage}
        currentMemberId={currentMember?._id as Id<"teamMembers">}
        canCreateKeysForOthers={currentMember?.role === "admin"}
      />
    </div>
  );
}
