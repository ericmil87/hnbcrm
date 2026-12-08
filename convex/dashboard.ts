import { v } from "convex/values";
import { query, internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAuth } from "./lib/auth";
import { batchGet } from "./lib/batchGet";
import { loadMemberScope, listScopedLeads } from "./lib/memberScopeDb";
import type { MemberScope } from "./lib/memberScope";

// ── Carteira por responsável: o painel do membro RESTRITO ────────────────────
// Todo agregado sai SÓ dos leads da carteira dele (`listScopedLeads`, ativos); nada é lido da org
// inteira para depois filtrar. Mesmo formato de retorno; quem vê tudo segue no caminho de sempre.

type RestrictedScope = Extract<MemberScope, { all: false }>;

/** Leads por funil (mesmo teto do caminho da org). */
const SCOPED_BOARD_LEAD_CAP = 500;
/** Leads ativos da carteira para origem/equipe/repasses (por fonte do índice). */
const SCOPED_LEAD_CAP = 2000;
/** Leads com repasse em aberto conferidos na tabela de repasses. */
const SCOPED_HANDOFF_LEAD_CAP = 100;
/** Atividades recentes: os N leads mais recentes × M atividades cada. */
const SCOPED_ACTIVITY_LEADS = 20;
const SCOPED_ACTIVITIES_PER_LEAD = 3;

async function scopedActiveLeads(ctx: QueryCtx, scope: RestrictedScope, organizationId: Id<"organizations">) {
  return await listScopedLeads(ctx, scope, { organizationId, archived: false, limit: SCOPED_LEAD_CAP });
}

async function activeBoards(ctx: QueryCtx, organizationId: Id<"organizations">) {
  return (
    await ctx.db
      .query("boards")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .collect()
  ).filter((b) => b.archivedAt === undefined);
}

/** Pipeline por funil/etapa a partir de um conjunto de leads do funil (mesmo formato do caminho da org). */
function boardStats(board: Doc<"boards">, sortedStages: Doc<"stages">[], boardLeads: Doc<"leads">[]) {
  let boardTotalLeads = 0;
  let boardTotalValue = 0;
  const stages = sortedStages.map((stage) => {
    let leadCount = 0;
    let totalValue = 0;
    for (const lead of boardLeads) {
      if (lead.stageId === stage._id) {
        leadCount += 1;
        totalValue += lead.value;
      }
    }
    boardTotalLeads += leadCount;
    boardTotalValue += totalValue;
    return {
      stageId: stage._id,
      stageName: stage.name,
      stageColor: stage.color,
      stageOrder: stage.order,
      leadCount,
      totalValue,
      isClosedWon: stage.isClosedWon,
      isClosedLost: stage.isClosedLost,
    };
  });
  return {
    boardId: board._id,
    boardName: board.name,
    boardColor: board.color,
    boardOrder: board.order,
    totalLeads: boardTotalLeads,
    totalValue: boardTotalValue,
    stages,
  };
}

async function scopedPipelineStats(ctx: QueryCtx, scope: RestrictedScope, organizationId: Id<"organizations">) {
  const boards = await activeBoards(ctx, organizationId);
  return await Promise.all(
    boards.sort((a, b) => a.order - b.order).map(async (board) => {
      const [boardStages, boardLeads] = await Promise.all([
        ctx.db.query("stages").withIndex("by_board", (q) => q.eq("boardId", board._id)).collect(),
        listScopedLeads(ctx, scope, { organizationId, boardId: board._id, archived: false, limit: SCOPED_BOARD_LEAD_CAP }),
      ]);
      return boardStats(board, [...boardStages].sort((a, b) => a.order - b.order), boardLeads);
    })
  );
}

async function leadsBySourceFrom(ctx: QueryCtx, organizationId: Id<"organizations">, leads: Doc<"leads">[]) {
  const leadSources = await ctx.db
    .query("leadSources")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .collect();
  const sourceMap = new Map(leadSources.map((s) => [s._id, s.name]));
  const sourceCountMap = new Map<string, number>();
  for (const lead of leads) {
    const sourceName = lead.sourceId ? (sourceMap.get(lead.sourceId) || "Unknown") : "No Source";
    sourceCountMap.set(sourceName, (sourceCountMap.get(sourceName) || 0) + 1);
  }
  return Array.from(sourceCountMap.entries()).map(([sourceName, count]) => ({ sourceName, count }));
}

/** Desempenho da equipe do restrito: só ele (leads da carteira atribuídos a ele). */
async function scopedTeamPerformance(ctx: QueryCtx, scope: RestrictedScope, leads: Doc<"leads">[]) {
  const mine = leads.filter((l) => l.assignedTo === scope.memberId).length;
  if (mine === 0) return [];
  const me = await ctx.db.get(scope.memberId);
  if (!me) return [];
  return [{ memberName: me.name, memberType: me.type, leadCount: mine }];
}

/**
 * Repasses pendentes dos leads da carteira: só os leads com `handoffState` em aberto (todo repasse
 * com lead nasce com ele, `createHandoffCore`) são conferidos na tabela, por `by_lead`.
 * Repasse sem lead (grupo) ou de lead fora da carteira não entra.
 */
async function scopedPendingHandoffs(ctx: QueryCtx, organizationId: Id<"organizations">, leads: Doc<"leads">[], cap: number) {
  const flagged = leads
    .filter((l) => l.handoffState && l.handoffState.status !== "completed")
    .sort((a, b) => b._creationTime - a._creationTime)
    .slice(0, SCOPED_HANDOFF_LEAD_CAP);
  const perLead = await Promise.all(
    flagged.map((l) =>
      ctx.db
        .query("handoffs")
        .withIndex("by_lead", (q) => q.eq("leadId", l._id))
        .order("desc")
        .take(10)
    )
  );
  const pending = perLead.flat().filter((h) => h.organizationId === organizationId && h.status === "pending");
  return Math.min(pending.length, cap);
}

/** Tarefas do restrito: só as atribuídas a ele (índice por responsável). */
async function scopedTaskStats(ctx: QueryCtx, scope: RestrictedScope, organizationId: Id<"organizations">) {
  const tasks = await ctx.db
    .query("tasks")
    .withIndex("by_organization_and_assigned", (q) =>
      q.eq("organizationId", organizationId).eq("assignedTo", scope.memberId)
    )
    .take(2000);
  const byStatus: Record<string, number> = { pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
  for (const task of tasks) {
    if (task.status) byStatus[task.status] = (byStatus[task.status] || 0) + 1;
  }
  return { total: tasks.length, byStatus };
}

/** Atividades recentes dos leads da carteira: os mais recentes × poucas cada, ordenadas, top 10. */
async function scopedRecentActivities(ctx: QueryCtx, leads: Doc<"leads">[]) {
  const recentLeads = [...leads]
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .slice(0, SCOPED_ACTIVITY_LEADS);
  const perLead = await Promise.all(
    recentLeads.map((l) =>
      ctx.db
        .query("activities")
        .withIndex("by_lead_and_created", (q) => q.eq("leadId", l._id))
        .order("desc")
        .take(SCOPED_ACTIVITIES_PER_LEAD)
    )
  );
  return perLead
    .flat()
    .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
    .slice(0, 10);
}

async function withActorNames(ctx: QueryCtx, activities: Doc<"activities">[]) {
  const actorMap = await batchGet(ctx.db, activities.map(a => a.actorId));
  return activities.map(activity => {
    const actor = activity.actorId ? actorMap.get(activity.actorId) ?? null : null;
    return {
      ...activity,
      actorName: actor?.name || (activity.actorType === "system" ? "System" : "Unknown"),
    };
  });
}

/** Painel inteiro do membro RESTRITO (app e REST usam o MESMO corpo). */
async function scopedDashboardStats(
  ctx: QueryCtx,
  scope: RestrictedScope,
  organizationId: Id<"organizations">,
  org: Pick<Doc<"organizations">, "name"> | null,
) {
  const leads = await scopedActiveLeads(ctx, scope, organizationId);
  const [pipelineStats, leadsBySource, teamPerformance, pendingHandoffs, tasks, teamMembers] = await Promise.all([
    scopedPipelineStats(ctx, scope, organizationId),
    leadsBySourceFrom(ctx, organizationId, leads),
    scopedTeamPerformance(ctx, scope, leads),
    scopedPendingHandoffs(ctx, organizationId, leads, 100),
    scopedTaskStats(ctx, scope, organizationId),
    ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .collect(),
  ]);
  return {
    organizationName: org?.name ?? "",
    teamMemberCount: teamMembers.length,
    pipelineStats,
    leadsBySource,
    teamPerformance,
    pendingHandoffs,
    tasks,
  };
}

// Get dashboard stats for organization (kept for backward compatibility)
export const getDashboardStats = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);

    const org = await ctx.db.get(args.organizationId);
    const scope = await loadMemberScope(ctx, me, org);
    if (!scope.all) return await scopedDashboardStats(ctx, scope, args.organizationId, org);

    // Get boards for the organization
    const boards = (
      await ctx.db
        .query("boards")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .collect()
    ).filter((b) => b.archivedAt === undefined);

    // Pipeline stats: grouped by board, leads queried per-board with cap
    const pipelineStats = await Promise.all(
      boards.sort((a, b) => a.order - b.order).map(async (board) => {
        const boardStages = await ctx.db
          .query("stages")
          .withIndex("by_board", (q) => q.eq("boardId", board._id))
          .collect();
        const sortedStages = [...boardStages].sort((a, b) => a.order - b.order);

        const boardLeads = (await ctx.db
          .query("leads")
          .withIndex("by_organization_and_board", (q) =>
            q.eq("organizationId", args.organizationId).eq("boardId", board._id)
          )
          .take(500)).filter((l) => l.archivedAt === undefined);

        let boardTotalLeads = 0;
        let boardTotalValue = 0;

        const stages = sortedStages.map((stage) => {
          let leadCount = 0;
          let totalValue = 0;
          for (const lead of boardLeads) {
            if (lead.stageId === stage._id) {
              leadCount += 1;
              totalValue += lead.value;
            }
          }
          boardTotalLeads += leadCount;
          boardTotalValue += totalValue;
          return {
            stageId: stage._id,
            stageName: stage.name,
            stageColor: stage.color,
            stageOrder: stage.order,
            leadCount,
            totalValue,
            isClosedWon: stage.isClosedWon,
            isClosedLost: stage.isClosedLost,
          };
        });

        return {
          boardId: board._id,
          boardName: board.name,
          boardColor: board.color,
          boardOrder: board.order,
          totalLeads: boardTotalLeads,
          totalValue: boardTotalValue,
          stages,
        };
      })
    );

    // Capped leads fetch for source + team stats
    const leads = (await ctx.db
      .query("leads")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(2000)).filter((l) => l.archivedAt === undefined);

    // Leads by source
    const leadSources = await ctx.db
      .query("leadSources")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const sourceMap = new Map(leadSources.map((s) => [s._id, s.name]));
    const sourceCountMap = new Map<string, number>();

    for (const lead of leads) {
      const sourceName = lead.sourceId ? (sourceMap.get(lead.sourceId) || "Unknown") : "No Source";
      sourceCountMap.set(sourceName, (sourceCountMap.get(sourceName) || 0) + 1);
    }

    const leadsBySource = Array.from(sourceCountMap.entries()).map(([sourceName, count]) => ({
      sourceName,
      count,
    }));

    // Team performance
    const teamMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const memberMap = new Map(teamMembers.map((m) => [m._id, m]));
    const memberLeadCountMap = new Map<string, { memberName: string; memberType: string; leadCount: number }>();

    for (const lead of leads) {
      if (lead.assignedTo) {
        const member = memberMap.get(lead.assignedTo);
        if (member) {
          const existing = memberLeadCountMap.get(lead.assignedTo);
          if (existing) {
            existing.leadCount += 1;
          } else {
            memberLeadCountMap.set(lead.assignedTo, {
              memberName: member.name,
              memberType: member.type,
              leadCount: 1,
            });
          }
        }
      }
    }

    const teamPerformance = Array.from(memberLeadCountMap.values());

    // Pending handoffs (capped)
    const handoffs = await ctx.db
      .query("handoffs")
      .withIndex("by_organization_and_status", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "pending")
      )
      .take(100);

    const pendingHandoffs = handoffs.length;

    // Task stats (no Date.now() — counts only, time-based filtering done client-side)
    const allTasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(2000);

    const statusCounts: Record<string, number> = { pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
    for (const task of allTasks) {
      if (task.status) statusCounts[task.status] = (statusCounts[task.status] || 0) + 1;
    }

    const tasks = {
      total: allTasks.length,
      byStatus: statusCounts,
    };

    return {
      organizationName: org?.name ?? "",
      teamMemberCount: teamMembers.length,
      pipelineStats,
      leadsBySource,
      teamPerformance,
      pendingHandoffs,
      tasks,
    };
  },
});

// Pipeline stats: leads count and value per stage, grouped by board
export const getPipelineStats = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) return await scopedPipelineStats(ctx, scope, args.organizationId);

    const boards = (
      await ctx.db
        .query("boards")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .collect()
    ).filter((b) => b.archivedAt === undefined);

    return Promise.all(
      boards.sort((a, b) => a.order - b.order).map(async (board) => {
        const boardStages = await ctx.db
          .query("stages")
          .withIndex("by_board", (q) => q.eq("boardId", board._id))
          .collect();
        const sortedStages = [...boardStages].sort((a, b) => a.order - b.order);

        const boardLeads = (await ctx.db
          .query("leads")
          .withIndex("by_organization_and_board", (q) =>
            q.eq("organizationId", args.organizationId).eq("boardId", board._id)
          )
          .take(500)).filter((l) => l.archivedAt === undefined);

        let boardTotalLeads = 0;
        let boardTotalValue = 0;

        const stages = sortedStages.map((stage) => {
          let leadCount = 0;
          let totalValue = 0;
          for (const lead of boardLeads) {
            if (lead.stageId === stage._id) {
              leadCount += 1;
              totalValue += lead.value;
            }
          }
          boardTotalLeads += leadCount;
          boardTotalValue += totalValue;
          return {
            stageId: stage._id,
            stageName: stage.name,
            stageColor: stage.color,
            stageOrder: stage.order,
            leadCount,
            totalValue,
            isClosedWon: stage.isClosedWon,
            isClosedLost: stage.isClosedLost,
          };
        });

        return {
          boardId: board._id,
          boardName: board.name,
          boardColor: board.color,
          boardOrder: board.order,
          totalLeads: boardTotalLeads,
          totalValue: boardTotalValue,
          stages,
        };
      })
    );
  },
});

// Leads by source
export const getLeadsBySource = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) {
      return await leadsBySourceFrom(ctx, args.organizationId, await scopedActiveLeads(ctx, scope, args.organizationId));
    }

    const leads = (await ctx.db
      .query("leads")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(2000)).filter((l) => l.archivedAt === undefined);

    const leadSources = await ctx.db
      .query("leadSources")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const sourceMap = new Map(leadSources.map((s) => [s._id, s.name]));
    const sourceCountMap = new Map<string, number>();
    for (const lead of leads) {
      const sourceName = lead.sourceId ? (sourceMap.get(lead.sourceId) || "Unknown") : "No Source";
      sourceCountMap.set(sourceName, (sourceCountMap.get(sourceName) || 0) + 1);
    }

    return Array.from(sourceCountMap.entries()).map(([sourceName, count]) => ({
      sourceName,
      count,
    }));
  },
});

// Team performance
export const getTeamPerformance = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) {
      return await scopedTeamPerformance(ctx, scope, await scopedActiveLeads(ctx, scope, args.organizationId));
    }

    const leads = (await ctx.db
      .query("leads")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(2000)).filter((l) => l.archivedAt === undefined);

    const teamMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const memberMap = new Map(teamMembers.map((m) => [m._id, m]));
    const memberLeadCountMap = new Map<string, { memberName: string; memberType: string; leadCount: number }>();

    for (const lead of leads) {
      if (lead.assignedTo) {
        const member = memberMap.get(lead.assignedTo);
        if (member) {
          const existing = memberLeadCountMap.get(lead.assignedTo);
          if (existing) {
            existing.leadCount += 1;
          } else {
            memberLeadCountMap.set(lead.assignedTo, {
              memberName: member.name,
              memberType: member.type,
              leadCount: 1,
            });
          }
        }
      }
    }

    return Array.from(memberLeadCountMap.values());
  },
});

// Dashboard summary (pending handoffs + recent activities)
export const getDashboardSummary = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) {
      const leads = await scopedActiveLeads(ctx, scope, args.organizationId);
      const [pendingHandoffs, activities] = await Promise.all([
        scopedPendingHandoffs(ctx, args.organizationId, leads, 200),
        scopedRecentActivities(ctx, leads),
      ]);
      return { pendingHandoffs, recentActivities: await withActorNames(ctx, activities) };
    }

    const handoffs = await ctx.db
      .query("handoffs")
      .withIndex("by_organization_and_status", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "pending")
      )
      .take(200);

    const activities = await ctx.db
      .query("activities")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(10);

    const recentActivities = await withActorNames(ctx, activities);

    return {
      pendingHandoffs: handoffs.length,
      recentActivities,
    };
  },
});

// Internal query for HTTP API — same logic as getDashboardStats but no auth check
export const internalGetDashboardStats = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    // Carteira por responsável: o membro da chave de API. Ausente = sem escopo (uso do sistema).
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);

    if (args.actorMemberId) {
      const actor = await ctx.db.get(args.actorMemberId);
      // Ator inexistente/de outra org: nada de dado da org (fail-closed), mesmo formato vazio.
      if (!actor || actor.organizationId !== args.organizationId) {
        return {
          organizationName: org?.name ?? "",
          teamMemberCount: 0,
          pipelineStats: [],
          leadsBySource: [],
          teamPerformance: [],
          pendingHandoffs: 0,
          tasks: { total: 0, byStatus: { pending: 0, in_progress: 0, completed: 0, cancelled: 0 } },
        };
      }
      const scope = await loadMemberScope(ctx, actor, org);
      if (!scope.all) return await scopedDashboardStats(ctx, scope, args.organizationId, org);
    }

    const boards = (
      await ctx.db
        .query("boards")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .collect()
    ).filter((b) => b.archivedAt === undefined);

    const pipelineStats = await Promise.all(
      boards.sort((a, b) => a.order - b.order).map(async (board) => {
        const boardStages = await ctx.db
          .query("stages")
          .withIndex("by_board", (q) => q.eq("boardId", board._id))
          .collect();
        const sortedStages = [...boardStages].sort((a, b) => a.order - b.order);

        const boardLeads = (await ctx.db
          .query("leads")
          .withIndex("by_organization_and_board", (q) =>
            q.eq("organizationId", args.organizationId).eq("boardId", board._id)
          )
          .take(500)).filter((l) => l.archivedAt === undefined);

        let boardTotalLeads = 0;
        let boardTotalValue = 0;

        const stages = sortedStages.map((stage) => {
          let leadCount = 0;
          let totalValue = 0;
          for (const lead of boardLeads) {
            if (lead.stageId === stage._id) {
              leadCount += 1;
              totalValue += lead.value;
            }
          }
          boardTotalLeads += leadCount;
          boardTotalValue += totalValue;
          return {
            stageId: stage._id,
            stageName: stage.name,
            stageColor: stage.color,
            stageOrder: stage.order,
            leadCount,
            totalValue,
            isClosedWon: stage.isClosedWon,
            isClosedLost: stage.isClosedLost,
          };
        });

        return {
          boardId: board._id,
          boardName: board.name,
          boardColor: board.color,
          boardOrder: board.order,
          totalLeads: boardTotalLeads,
          totalValue: boardTotalValue,
          stages,
        };
      })
    );

    const leads = (await ctx.db
      .query("leads")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(2000)).filter((l) => l.archivedAt === undefined);

    const leadSources = await ctx.db
      .query("leadSources")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const sourceMap = new Map(leadSources.map((s) => [s._id, s.name]));
    const sourceCountMap = new Map<string, number>();
    for (const lead of leads) {
      const sourceName = lead.sourceId ? (sourceMap.get(lead.sourceId) || "Unknown") : "No Source";
      sourceCountMap.set(sourceName, (sourceCountMap.get(sourceName) || 0) + 1);
    }

    const leadsBySource = Array.from(sourceCountMap.entries()).map(([sourceName, count]) => ({
      sourceName,
      count,
    }));

    const teamMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    const memberMap = new Map(teamMembers.map((m) => [m._id, m]));
    const memberLeadCountMap = new Map<string, { memberName: string; memberType: string; leadCount: number }>();
    for (const lead of leads) {
      if (lead.assignedTo) {
        const member = memberMap.get(lead.assignedTo);
        if (member) {
          const existing = memberLeadCountMap.get(lead.assignedTo);
          if (existing) {
            existing.leadCount += 1;
          } else {
            memberLeadCountMap.set(lead.assignedTo, {
              memberName: member.name,
              memberType: member.type,
              leadCount: 1,
            });
          }
        }
      }
    }

    const teamPerformance = Array.from(memberLeadCountMap.values());

    const handoffs = await ctx.db
      .query("handoffs")
      .withIndex("by_organization_and_status", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "pending")
      )
      .take(100);

    // Task stats (no Date.now() — counts only)
    const allTasks = await ctx.db
      .query("tasks")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(2000);

    const intStatusCounts: Record<string, number> = { pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
    for (const task of allTasks) {
      if (task.status) intStatusCounts[task.status] = (intStatusCounts[task.status] || 0) + 1;
    }

    const tasks = {
      total: allTasks.length,
      byStatus: intStatusCounts,
    };

    return {
      organizationName: org?.name ?? "",
      teamMemberCount: teamMembers.length,
      pipelineStats,
      leadsBySource,
      teamPerformance,
      pendingHandoffs: handoffs.length,
      tasks,
    };
  },
});
