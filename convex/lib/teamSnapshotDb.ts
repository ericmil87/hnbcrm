/**
 * Foto da equipe: os carregadores (com `ctx`) de `lib/teamSnapshot.ts`. Devolvem a MESMA forma de entrada;
 * a conta não sabe qual foi usado. Quem chama já conferiu o acesso.
 *
 *  - `loadTeamInput`: a conta inteira, pelos leads abertos (`by_organization_and_archived_and_closed`);
 *  - `loadMemberInput`: uma pessoa, pelos abertos dos índices de responsável e de número. A entrada traz também leads e
 *    esperas de outros (o número dela pode ter lead atribuído a um colega): use só a linha/lista DELA;
 *  - `loadMedianInput`: a conta inteira para a mediana da ficha, com o que a ficha deixou do orçamento;
 *  - `loadTaskInput`: só as tarefas, com os mesmos tetos, para a lista de atrasadas.
 *
 * Tetos e conta de leitura: cabeçalho de `convex/team.ts`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { batchGet } from "./batchGet";
import { isOffBusiness } from "./contactRelation";
import { OFF_BUSINESS_RELATIONS } from "./contactRelationFilter";
import type { MemberScope } from "./memberScope";
import { filterVisibleLeads } from "./memberScopeDb";
import { effectiveChannelOwner, type ChannelOwners } from "./teamCredit";
import { waitingWindowStart, type SnapshotInput } from "./teamSnapshot";

type ReadCtx = { db: QueryCtx["db"] };
type OrgId = Id<"organizations">;

/** 2 KiB por lead (suposto) = 4,9 MiB. Baixe AQUI se `opsTeam:internalMeasureLeadSize` mostrar lead maior. */
export const TEAM_LEADS_CAP = 2500;
/** Ficha: abertos atribuídos à pessoa. */
export const MEMBER_LEADS_CAP = 1000;
/** Ficha: abertos dos números dela, somados. À parte do teto acima: os dois conjuntos costumam ser os mesmos leads. */
export const MEMBER_NUMBER_LEADS_CAP = 1000;
export const WAITING_CAP = 500;
export const TASKS_PER_STATUS_CAP = 50;
const TEAM_TASKS_READ = 500;
const TEAM_WAITING_LEADS_READ = 200;
export const OFF_BUSINESS_CAP = 300;
export const CONTACTS_BY_ID_CAP = 1000;
export const MEMBERS_CAP = 200;
const CHANNELS_CAP = 200;

export type SnapshotTruncated = {
  /** Leads abertos acima do teto: a contagem é parcial. */
  leads: boolean;
  /** Contatos "não é cliente" demais para conferir todos: algum lead deles pode estar contado. */
  contacts: boolean;
  /** Mais de `MEMBERS_CAP` membros ou `CHANNELS_CAP` números: o crédito por pessoa pode estar errado. */
  people: boolean;
  /** Esperas das últimas 48 h / mais antigas que isso. */
  waiting: boolean;
  waitingOld: boolean;
  tasks: boolean;
};
/** Partes que a lista de um balde dispensa. Os leads abertos são sempre lidos. */
export type SnapshotParts = { tasks: boolean; waiting: boolean };
const ALL_PARTS: SnapshotParts = { tasks: true, waiting: true };

export type LoadedSnapshot = { input: SnapshotInput; truncated: SnapshotTruncated };
/** O que a ficha leu, nos tamanhos supostos do cabeçalho de `convex/team.ts`. */
type Reads = { kib: number; ranges: number };
/** Metade dos tetos do Convex por execução. */
const BUDGET: Reads = { kib: 8 * 1024, ranges: 2048 };
/** Na mediana, fora leads e contatos por id: tarefas 502, contatos por tipo 301, etapas e funis ~100. */
const MEDIAN_FIXED: Reads = { kib: 900, ranges: 500 };

/** `take(cap + 1)`: só há corte quando o documento a mais volta. */
export function cut<T>(rows: T[], cap: number): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, cap), truncated: rows.length > cap };
}

export async function loadPeople(ctx: ReadCtx, organizationId: OrgId) {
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

async function loadFunnels(ctx: ReadCtx, organizationId: OrgId, leads: readonly Doc<"leads">[]) {
  const [stages, boards] = await Promise.all([
    batchGet(ctx.db, leads.map((l) => l.stageId)) as Promise<Map<string, Doc<"stages">>>,
    batchGet(ctx.db, leads.map((l) => l.boardId)) as Promise<Map<string, Doc<"boards">>>,
  ]);
  for (const map of [stages, boards]) {
    for (const [id, doc] of map) if (doc.organizationId !== organizationId) map.delete(id);
  }
  return { stages, boards };
}

async function offBusinessAmong(ctx: ReadCtx, contactIds: ReadonlySet<string>): Promise<Set<string>> {
  const contacts: Map<string, Doc<"contacts">> = await batchGet(ctx.db, [...contactIds]);
  return new Set([...contacts].filter(([, c]) => isOffBusiness(c.relation)).map(([id]) => id));
}
const contactIdsOf = (leads: readonly Doc<"leads">[]) => new Set(leads.flatMap((l) => (l.contactId ? [l.contactId] : [])));

/**
 * Contatos fora do comercial da conta, pelo índice por tipo (ler o contato de cada lead dobraria a leitura).
 * Passou de `OFF_BUSINESS_CAP`: confere por id os contatos dos leads abertos, como a ficha faz. São mais de
 * `CONTACTS_BY_ID_CAP`: fica com os do índice e avisa.
 */
async function loadOffBusiness(ctx: ReadCtx, organizationId: OrgId, leads: readonly Doc<"leads">[], byIdCap = CONTACTS_BY_ID_CAP) {
  const known = await loadOffBusinessIds(ctx, organizationId, OFF_BUSINESS_CAP);
  if (!known.truncated) return known;
  const contactIds = contactIdsOf(leads);
  if (contactIds.size > byIdCap) return known;
  return { ids: await offBusinessAmong(ctx, contactIds), truncated: false };
}

/**
 * Até `cap` contatos fora do comercial, um tipo por vez e, em cada um, dos mais novos para os mais antigos. Lê no máximo
 * `cap + 1` e `truncated` só acende quando existe mesmo um a mais (o de campanhas e da Central,
 * `loadNonCustomerContacts`, lê dos mais antigos e pode avisar com exatamente o teto).
 */
export async function loadOffBusinessIds(ctx: ReadCtx, organizationId: OrgId, cap: number): Promise<{ ids: Set<string>; truncated: boolean }> {
  const ids = new Set<string>();
  for (const relation of OFF_BUSINESS_RELATIONS) {
    const left = cap - ids.size;
    const rows = await ctx.db
      .query("contacts")
      .withIndex("by_organization_and_relation", (q) => q.eq("organizationId", organizationId).eq("relation", relation))
      .order("desc")
      .take(left + 1);
    for (const c of rows.slice(0, left)) ids.add(c._id);
    if (rows.length > left) return { ids, truncated: true };
  }
  return { ids, truncated: false };
}

/** Os abertos da conta, dos mais novos para os mais antigos. */
async function loadOpenLeads(ctx: ReadCtx, organizationId: OrgId, cap: number) {
  const rows = await ctx.db
    .query("leads")
    .withIndex("by_organization_and_archived_and_closed", (q) =>
      q.eq("organizationId", organizationId).eq("archivedAt", undefined).eq("closedAt", undefined),
    )
    .order("desc")
    .take(cap + 1);
  return cut(rows, cap);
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

type Owner = Id<"teamMembers"> | "none";
/** Todos os responsáveis possíveis, pessoas ativas primeiro: se o orçamento de tarefas acabar, falta o resto. */
function taskOwners(members: SnapshotInput["members"]): Owner[] {
  const rank = (m: SnapshotInput["members"][number]) => (m.type === "human" && m.removedAt === undefined ? 0 : 1);
  return [...[...members].sort((a, b) => rank(a) - rank(b)).map((m) => m._id), "none"];
}

const NO_WAITING = {
  conversations: [] as Doc<"conversations">[],
  waitingLeads: new Map<string, Doc<"leads">>(),
  waiting: false,
  waitingOld: false,
};
const NO_TASKS = { tasks: [] as Doc<"tasks">[], capped: new Set<Owner>() };

export async function loadTeamInput(
  ctx: ReadCtx,
  args: { organizationId: OrgId; now: number },
  parts: SnapshotParts = ALL_PARTS,
): Promise<LoadedSnapshot> {
  const { organizationId, now } = args;
  const [people, leads] = await Promise.all([loadPeople(ctx, organizationId), loadOpenLeads(ctx, organizationId, TEAM_LEADS_CAP)]);

  const [funnels, offBusiness, waiting, tasks] = await Promise.all([
    loadFunnels(ctx, organizationId, leads.rows),
    loadOffBusiness(ctx, organizationId, leads.rows),
    parts.waiting ? loadWaiting(ctx, { organizationId, now, known: leads.rows, leadReads: TEAM_WAITING_LEADS_READ }) : NO_WAITING,
    parts.tasks
      ? loadOverdueTasks(ctx, { organizationId, now, owners: taskOwners(people.members), budget: TEAM_TASKS_READ })
      : NO_TASKS,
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
      stages: funnels.stages,
      boards: funnels.boards,
      offBusinessContactIds: offBusiness.ids,
    },
    truncated: {
      leads: leads.truncated,
      contacts: offBusiness.truncated,
      people: people.truncated,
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
  parts: SnapshotParts = ALL_PARTS,
): Promise<LoadedSnapshot & { reads: Reads }> {
  const { organizationId, member, now } = args;
  const people = await loadPeople(ctx, organizationId);
  const members = people.members.some((m) => m._id === member._id) ? people.members : [...people.members, member];
  const numbers = [...people.channelOwners].filter(([, owners]) => effectiveChannelOwner(owners, members) === member._id);

  // Só abertos, já no índice: fechado e arquivado não gastam o teto.
  const assigned = cut(
    await ctx.db
      .query("leads")
      .withIndex("by_organization_and_assigned_and_archived_and_closed", (q) =>
        q.eq("organizationId", organizationId).eq("assignedTo", member._id).eq("archivedAt", undefined).eq("closedAt", undefined),
      )
      .order("desc")
      .take(MEMBER_LEADS_CAP + 1),
    MEMBER_LEADS_CAP,
  );
  const byId = new Map(assigned.rows.map((l) => [l._id, l]));
  let leadsTruncated = assigned.truncated;
  let left = MEMBER_NUMBER_LEADS_CAP;
  let leadReads = assigned.rows.length;
  for (const [channelConfigId] of numbers) {
    const page = cut(
      await ctx.db
        .query("leads")
        .withIndex("by_organization_and_channel_config_and_archived_and_closed", (q) =>
          q
            .eq("organizationId", organizationId)
            .eq("channelConfigId", channelConfigId)
            .eq("archivedAt", undefined)
            .eq("closedAt", undefined),
        )
        .order("desc")
        .take(left + 1),
      left,
    );
    for (const l of page.rows) byId.set(l._id, l);
    left -= page.rows.length;
    leadReads += page.rows.length;
    if (page.truncated) leadsTruncated = true;
  }
  const leads = await filterVisibleLeads(ctx, args.scope, [...byId.values()]);

  // Por id enquanto couber; acima disso, pelo mesmo caminho da equipe (e com o mesmo aviso).
  const contactIds = contactIdsOf(leads);
  const [funnels, offBusiness, waiting, tasks] = await Promise.all([
    loadFunnels(ctx, organizationId, leads),
    contactIds.size <= CONTACTS_BY_ID_CAP
      ? offBusinessAmong(ctx, contactIds).then((ids) => ({ ids, truncated: false }))
      : loadOffBusiness(ctx, organizationId, leads),
    parts.waiting ? loadWaiting(ctx, { organizationId, now, known: leads, leadReads: WAITING_CAP }) : NO_WAITING,
    parts.tasks ? loadOverdueTasks(ctx, { organizationId, now, owners: [member._id], budget: Infinity }) : NO_TASKS,
  ]);
  const waitingLeadReads = Math.max(0, waiting.waitingLeads.size - leads.length);
  return {
    reads: {
      kib:
        2 * (leadReads + waiting.conversations.length + waitingLeadReads + people.channelOwners.size) +
        members.length + contactIds.size + tasks.tasks.length,
      ranges: numbers.length + contactIds.size + waitingLeadReads + funnels.stages.size + funnels.boards.size + 10,
    },
    input: {
      now,
      leads,
      conversations: waiting.conversations,
      waitingLeads: waiting.waitingLeads,
      tasks: tasks.tasks,
      cappedTaskOwners: tasks.capped,
      members,
      channelOwners: people.channelOwners,
      stages: funnels.stages,
      boards: funnels.boards,
      offBusinessContactIds: offBusiness.ids,
    },
    truncated: {
      leads: leadsTruncated,
      contacts: offBusiness.truncated,
      people: people.truncated,
      waiting: waiting.waiting,
      waitingOld: waiting.waitingOld,
      tasks: tasks.capped.size > 0,
    },
  };
}

/**
 * A conta inteira para a mediana da ficha, na MESMA forma de `loadTeamInput`. Membros, números e esperas (que já são os
 * da conta) vêm da ficha; lê-se o que falta com o que ela deixou da metade dos tetos. `null` = não coube, ou a leitura
 * cortaria leads, contatos, pessoas ou esperas: a mediana sairia errada. Corte de tarefas não a derruba (como na equipe).
 */
export async function loadMedianInput(
  ctx: ReadCtx,
  args: { organizationId: OrgId; now: number },
  { input, truncated, reads }: LoadedSnapshot & { reads: Reads },
): Promise<SnapshotInput | null> {
  const { organizationId, now } = args;
  if (truncated.people || truncated.waiting) return null;
  const contactsCap = Math.min(CONTACTS_BY_ID_CAP, BUDGET.ranges - MEDIAN_FIXED.ranges - reads.ranges);
  const leadsCap = Math.min(TEAM_LEADS_CAP, Math.floor((BUDGET.kib - MEDIAN_FIXED.kib - reads.kib - Math.max(0, contactsCap)) / 2));
  if (contactsCap < 0 || leadsCap < 1) return null;
  const leads = await loadOpenLeads(ctx, organizationId, leadsCap);
  if (leads.truncated) return null;
  const [funnels, offBusiness, tasks] = await Promise.all([
    loadFunnels(ctx, organizationId, leads.rows),
    loadOffBusiness(ctx, organizationId, leads.rows, contactsCap),
    loadOverdueTasks(ctx, { organizationId, now, owners: taskOwners(input.members), budget: TEAM_TASKS_READ }),
  ]);
  if (offBusiness.truncated) return null;
  return {
    ...input,
    leads: leads.rows,
    tasks: tasks.tasks,
    cappedTaskOwners: tasks.capped,
    stages: funnels.stages,
    boards: funnels.boards,
    offBusinessContactIds: offBusiness.ids,
  };
}

/**
 * Só as tarefas vencidas, para a lista. `member` = uma pessoa (teto da ficha); `null` = a conta toda, com o MESMO
 * orçamento e a mesma ordem da equipe, para a lista ter o tamanho do número.
 */
export async function loadTaskInput(
  ctx: ReadCtx,
  args: { organizationId: OrgId; member: Doc<"teamMembers"> | null; now: number },
): Promise<{ input: SnapshotInput; truncated: boolean }> {
  const { organizationId, member, now } = args;
  const people = member ? null : await loadPeople(ctx, organizationId);
  const members = people ? people.members : member ? [member] : [];
  const tasks = await loadOverdueTasks(ctx, {
    organizationId,
    now,
    owners: member ? [member._id] : taskOwners(members),
    budget: member ? Infinity : TEAM_TASKS_READ,
  });
  return {
    input: {
      now,
      leads: [],
      conversations: [],
      waitingLeads: new Map(),
      tasks: tasks.tasks,
      cappedTaskOwners: tasks.capped,
      members,
      channelOwners: new Map(),
      stages: new Map(),
      boards: new Map(),
      offBusinessContactIds: new Set(),
    },
    truncated: tasks.capped.size > 0 || (people?.truncated ?? false),
  };
}
