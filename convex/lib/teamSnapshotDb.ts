/**
 * Foto da equipe: os dois carregadores (com `ctx`) de `lib/teamSnapshot.ts`. Devolvem a MESMA forma de entrada;
 * a conta não sabe qual foi usado. Quem chama já conferiu o acesso.
 *
 *  - `loadTeamInput`: a conta inteira, pelos leads abertos (`by_organization_and_archived_and_closed`);
 *  - `loadMemberInput`: uma pessoa, pelos índices de responsável e de número. A entrada traz também leads e
 *    esperas de outros (o número dela pode ter lead atribuído a um colega): use só a linha/lista DELA.
 *
 * Tetos e conta de leitura: cabeçalho de `convex/team.ts`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { batchGet } from "./batchGet";
import { CONTACT_RELATIONS, isOffBusiness } from "./contactRelation";
import type { MemberScope } from "./memberScope";
import { filterVisibleLeads } from "./memberScopeDb";
import { effectiveChannelOwner, type ChannelOwners } from "./teamCredit";
import { waitingWindowStart, type SnapshotInput } from "./teamSnapshot";

type ReadCtx = { db: QueryCtx["db"] };
type OrgId = Id<"organizations">;

export const TEAM_LEADS_CAP = 2500;
export const MEMBER_LEADS_CAP = 1000;
export const WAITING_CAP = 500;
export const TASKS_PER_STATUS_CAP = 50;
const TEAM_TASKS_READ = 500;
const TEAM_WAITING_LEADS_READ = 200;
const OFF_BUSINESS_CAP = 300;
const MEMBERS_CAP = 200;
const CHANNELS_CAP = 200;

export type SnapshotTruncated = {
  /** Leads abertos (ou membros, números e contatos fora do comercial, que decidem o crédito) acima do teto. */
  leads: boolean;
  /** Esperas das últimas 48 h / mais antigas que isso. */
  waiting: boolean;
  waitingOld: boolean;
  tasks: boolean;
};
export type LoadedSnapshot = { input: SnapshotInput; truncated: SnapshotTruncated };

/** `take(cap + 1)`: só há corte quando o documento a mais volta. */
function cut<T>(rows: T[], cap: number): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, cap), truncated: rows.length > cap };
}

async function loadPeople(ctx: ReadCtx, organizationId: OrgId) {
  const [members, channels] = await Promise.all([
    ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .take(MEMBERS_CAP + 1),
    ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .take(CHANNELS_CAP + 1),
  ]);
  const m = cut(members, MEMBERS_CAP);
  const c = cut(channels, CHANNELS_CAP);
  const channelOwners: ChannelOwners = new Map(c.rows.map((ch) => [ch._id, ch.ownerMemberIds ?? []]));
  return { members: m.rows, channelOwners, truncated: m.truncated || c.truncated };
}

async function loadStages(ctx: ReadCtx, organizationId: OrgId, leads: readonly Doc<"leads">[]) {
  const stages: Map<string, Doc<"stages">> = await batchGet(ctx.db, leads.map((l) => l.stageId));
  for (const [id, stage] of stages) if (stage.organizationId !== organizationId) stages.delete(id);
  return stages;
}

/** Conversas esperando da conta e os leads delas. As antigas usam o que sobra do teto: não expulsam as recentes. */
async function loadWaiting(
  ctx: ReadCtx,
  args: { organizationId: OrgId; now: number; known: readonly Doc<"leads">[]; leadReads: number },
) {
  const start = waitingWindowStart(args.now);
  const recent = cut(
    await ctx.db
      .query("conversations")
      .withIndex("by_organization_and_awaiting_reply_since", (q) =>
        q.eq("organizationId", args.organizationId).gte("awaitingReplySince", start),
      )
      .take(WAITING_CAP + 1),
    WAITING_CAP,
  );
  const oldCap = WAITING_CAP - recent.rows.length;
  const old = cut(
    await ctx.db
      .query("conversations")
      .withIndex("by_organization_and_awaiting_reply_since", (q) =>
        q.eq("organizationId", args.organizationId).gte("awaitingReplySince", 0).lt("awaitingReplySince", start),
      )
      .order("desc")
      .take(oldCap + 1),
    oldCap,
  );
  const waitingLeads = new Map<string, Doc<"leads">>(args.known.map((l) => [l._id, l]));
  const missingOf = (rows: Doc<"conversations">[]) =>
    rows.flatMap((c) => (c.leadId && !waitingLeads.has(c.leadId) ? [c.leadId] : []));
  // Recentes primeiro: se o teto de leads cortar, corta as antigas.
  const recentMissing = new Set(missingOf(recent.rows));
  const missing = [...new Set([...recentMissing, ...missingOf(old.rows)])];
  const fetched: Map<string, Doc<"leads">> = await batchGet(ctx.db, missing.slice(0, args.leadReads));
  for (const [id, lead] of fetched) if (lead.organizationId === args.organizationId) waitingLeads.set(id, lead);
  return {
    conversations: [...recent.rows, ...old.rows],
    waitingLeads,
    waiting: recent.truncated || recentMissing.size > args.leadReads,
    waitingOld: old.truncated || missing.length > args.leadReads,
  };
}

/** Tarefas abertas e vencidas por responsável, até `TASKS_PER_STATUS_CAP` por status e `budget` no total. */
async function loadOverdueTasks(
  ctx: ReadCtx,
  args: { organizationId: OrgId; now: number; owners: readonly (Id<"teamMembers"> | "none")[]; budget: number },
) {
  // 4 responsáveis × 2 status × (teto + 1) cabe no orçamento: ninguém dos primeiros lotes lê menos que o teto.
  const BATCH = 4;
  const statuses = ["pending", "in_progress"] as const;
  const tasks: Doc<"tasks">[] = [];
  const capped = new Set<Id<"teamMembers"> | "none">();
  let left = args.budget;
  for (let i = 0; i < args.owners.length; i += BATCH) {
    const batch = args.owners.slice(i, i + BATCH);
    const cap = Math.min(TASKS_PER_STATUS_CAP, Math.floor(left / (batch.length * statuses.length)) - 1);
    if (cap < 1) {
      for (const owner of args.owners.slice(i)) capped.add(owner);
      break;
    }
    await Promise.all(
      batch.flatMap((owner) =>
        statuses.map(async (status) => {
          const rows = await ctx.db
            .query("tasks")
            .withIndex("by_organization_and_assigned_and_status_and_due_date", (q) =>
              q
                .eq("organizationId", args.organizationId)
                .eq("assignedTo", owner === "none" ? undefined : owner)
                .eq("status", status)
                .gt("dueDate", undefined)
                .lt("dueDate", args.now),
            )
            .take(cap + 1);
          left -= rows.length;
          if (rows.length > cap) capped.add(owner);
          tasks.push(...rows.slice(0, cap));
        }),
      ),
    );
  }
  return { tasks, capped };
}

export async function loadTeamInput(ctx: ReadCtx, args: { organizationId: OrgId; now: number }): Promise<LoadedSnapshot> {
  const { organizationId, now } = args;
  const [people, leadRows] = await Promise.all([
    loadPeople(ctx, organizationId),
    ctx.db
      .query("leads")
      .withIndex("by_organization_and_archived_and_closed", (q) =>
        q.eq("organizationId", organizationId).eq("archivedAt", undefined).eq("closedAt", undefined),
      )
      .order("desc")
      .take(TEAM_LEADS_CAP + 1),
  ]);
  const leads = cut(leadRows, TEAM_LEADS_CAP);

  // Contatos fora do comercial saem do índice por tipo: ler o contato de cada lead dobraria a leitura.
  const offBusiness = new Set<string>();
  let offTruncated = false;
  for (const relation of CONTACT_RELATIONS.filter((r) => isOffBusiness(r))) {
    const left = OFF_BUSINESS_CAP - offBusiness.size;
    const rows = await ctx.db
      .query("contacts")
      .withIndex("by_organization_and_relation", (q) => q.eq("organizationId", organizationId).eq("relation", relation))
      .order("desc")
      .take(left + 1);
    for (const c of rows.slice(0, left)) offBusiness.add(c._id);
    if (rows.length > left) offTruncated = true;
  }

  // Pessoas ativas primeiro: se o orçamento de tarefas acabar, falta o resto.
  const rank = (m: Doc<"teamMembers">) => (m.type === "human" && m.removedAt === undefined ? 0 : 1);
  const owners = [...people.members].sort((a, b) => rank(a) - rank(b)).map((m) => m._id);
  const [stages, waiting, tasks] = await Promise.all([
    loadStages(ctx, organizationId, leads.rows),
    loadWaiting(ctx, { organizationId, now, known: leads.rows, leadReads: TEAM_WAITING_LEADS_READ }),
    loadOverdueTasks(ctx, { organizationId, now, owners: [...owners, "none"], budget: TEAM_TASKS_READ }),
  ]);
  return {
    input: {
      now,
      leads: leads.rows,
      conversations: waiting.conversations,
      waitingLeads: waiting.waitingLeads,
      tasks: tasks.tasks,
      cappedTaskOwners: tasks.capped,
      members: people.members,
      channelOwners: people.channelOwners,
      stages,
      offBusinessContactIds: offBusiness,
    },
    truncated: {
      leads: leads.truncated || people.truncated || offTruncated,
      waiting: waiting.waiting,
      waitingOld: waiting.waitingOld,
      tasks: tasks.capped.size > 0,
    },
  };
}

/**
 * `scope` = carteira de quem LÊ. Lead creditado à própria pessoa é sempre visível pela regra direta da carteira
 * (atribuído a ela ou de número dela), então o filtro não esconde a própria ficha; ele só garante que nenhum
 * outro lead passe para um leitor restrito.
 */
export async function loadMemberInput(
  ctx: ReadCtx,
  args: { organizationId: OrgId; member: Doc<"teamMembers">; now: number; scope: MemberScope },
): Promise<LoadedSnapshot> {
  const { organizationId, member, now } = args;
  const people = await loadPeople(ctx, organizationId);
  const members = people.members.some((m) => m._id === member._id) ? people.members : [...people.members, member];
  const numbers = [...people.channelOwners].filter(([, owners]) => effectiveChannelOwner(owners, members) === member._id);

  // Do mais ativo para o menos: o índice de responsável traz também os fechados, que gastam o teto.
  const assigned = cut(
    await ctx.db
      .query("leads")
      .withIndex("by_organization_and_assigned_and_last_activity", (q) =>
        q.eq("organizationId", organizationId).eq("assignedTo", member._id),
      )
      .order("desc")
      .take(MEMBER_LEADS_CAP + 1),
    MEMBER_LEADS_CAP,
  );
  const byId = new Map(assigned.rows.map((l) => [l._id, l]));
  let leadsTruncated = assigned.truncated;
  let left = MEMBER_LEADS_CAP - assigned.rows.length;
  for (const [channelConfigId] of numbers) {
    const page = cut(
      await ctx.db
        .query("leads")
        .withIndex("by_organization_and_channel_config_and_archived", (q) =>
          q.eq("organizationId", organizationId).eq("channelConfigId", channelConfigId).eq("archivedAt", undefined),
        )
        .order("desc")
        .take(left + 1),
      left,
    );
    for (const l of page.rows) byId.set(l._id, l);
    left -= page.rows.length;
    if (page.truncated) leadsTruncated = true;
  }
  const candidates = [...byId.values()].filter((l) => l.archivedAt === undefined && l.closedAt === undefined);
  const leads = await filterVisibleLeads(ctx, args.scope, candidates);

  const [stages, contacts, waiting, tasks] = await Promise.all([
    loadStages(ctx, organizationId, leads),
    batchGet(ctx.db, leads.map((l) => l.contactId)) as Promise<Map<string, Doc<"contacts">>>,
    loadWaiting(ctx, { organizationId, now, known: leads, leadReads: WAITING_CAP }),
    loadOverdueTasks(ctx, { organizationId, now, owners: [member._id], budget: Infinity }),
  ]);
  return {
    input: {
      now,
      leads,
      conversations: waiting.conversations,
      waitingLeads: waiting.waitingLeads,
      tasks: tasks.tasks,
      cappedTaskOwners: tasks.capped,
      members,
      channelOwners: people.channelOwners,
      stages,
      offBusinessContactIds: new Set([...contacts].filter(([, c]) => isOffBusiness(c.relation)).map(([id]) => id)),
    },
    truncated: {
      leads: leadsTruncated || people.truncated,
      waiting: waiting.waiting,
      waitingOld: waiting.waitingOld,
      tasks: tasks.capped.size > 0,
    },
  };
}
