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
 * Tetos e conta de leitura: cabeçalho de `convex/team.ts`. Além do teto de QUANTIDADE, toda leitura daqui passa pelo
 * orçamento de BYTES da execução (`lib/readBudget.ts`): cada uma tem a sua parte (`*_BYTES`) e para ao gastá-la, com o
 * mesmo `truncated` do teto de quantidade. Lead gordo corta mais cedo; nunca derruba a consulta.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { batchGet } from "./batchGet";
import { chargeDocs, fixedShare, getWithinBudget, mib, newReadBudget, remainingBytes, sharedBytes, subBudget, takeWithinBudget, type ReadBudget } from "./readBudget";
import { isOffBusiness } from "./contactRelation";
import { OFF_BUSINESS_RELATIONS } from "./contactRelationFilter";
import type { MemberScope } from "./memberScope";
import { filterVisibleLeads } from "./memberScopeDb";
import { effectiveChannelOwner, type ChannelOwners } from "./teamCredit";
import { waitingWindowStart, type SnapshotInput } from "./teamSnapshot";

type ReadCtx = { db: QueryCtx["db"] };
type OrgId = Id<"organizations">;

/** Teto de quantidade. O de bytes (`TEAM_LEADS_BYTES`) só corta antes dele com lead maior que os 2 KiB supostos. */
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

/**
 * Alvo de bytes de uma execução da foto (equipe, ficha e listas): 9 MiB, e não os 8 de `READ_TARGET_BYTES`, porque com
 * TODOS os tetos de quantidade batidos e documentos do tamanho suposto a foto já somava ~7,8 MiB, ou ~8,8 quando confere
 * contatos por id. Cada leitura tem a parte que o teto de quantidade dela pede no tamanho suposto (`sharedBytes`).
 *
 * As partes são FIXAS (`fixedShare`): cada leitura para só pela parte DELA, nunca pelo que as outras gastaram. É o que
 * mantém o número da foto igual ao tamanho da lista com corte: a lista lê menos partes (sem tarefas, ou sem esperas) e,
 * se o corte dependesse do total da execução, cortaria em outro ponto. Por isso a SOMA das partes tem de caber no alvo
 * (`TEAM_PARTS_BYTES` e `MEMBER_PARTS_BYTES`, conferidos em `contaGrande.test.ts`):
 *  - equipe: leads 4,98 + conversas esperando 1,00 + leads delas 0,40 + tarefas 0,50 + contatos pelo tipo 0,30 + contatos
 *    por id 1,00 + membros 0,20 + números 0,40 + etapas e funis 0,05 = 8,83 MiB;
 *  - ficha: atribuídos 1,99 + dos números 2,03 + conversas 1,00 + leads delas 1,00 + contatos por id 1,00 e pelo tipo
 *    0,30 + tarefas 0,50 + membros e números 0,60 + etapas e funis 0,05 = 8,47 MiB; a mediana usa o que sobrar.
 */
export const SNAPSHOT_TARGET_BYTES = mib(9);
export const newSnapshotBudget = () => newReadBudget(SNAPSHOT_TARGET_BYTES);
const LEAD_KIB = 2;
export const TEAM_LEADS_BYTES = sharedBytes(TEAM_LEADS_CAP, LEAD_KIB);
export const MEMBER_LEADS_BYTES = sharedBytes(MEMBER_LEADS_CAP, LEAD_KIB);
/** Um documento a mais por número além do primeiro: folga para 20 números. */
export const MEMBER_NUMBER_LEADS_BYTES = sharedBytes(MEMBER_NUMBER_LEADS_CAP + 20, LEAD_KIB);
/** Conversas esperando: recentes e antigas, cada leitura com o seu documento a mais. */
export const WAITING_BYTES = sharedBytes(WAITING_CAP + 1, 2);
export const waitingLeadsBytes = (leadReads: number) => sharedBytes(leadReads - 1, LEAD_KIB);
export const TASKS_BYTES = sharedBytes(TEAM_TASKS_READ - 1, 1);
/** Contatos por id (conferência dos contatos dos leads) e pelo índice de tipo (até `cap`; 1.000 nos Relatórios). */
export const CONTACTS_BYTES = sharedBytes(CONTACTS_BY_ID_CAP - 1, 1);
export const contactsByTypeBytes = (cap: number) => sharedBytes(cap, 1);
/** Membros (1 KiB supostos) e números (2 KiB), cada leitura com a sua parte. */
export const MEMBERS_BYTES = sharedBytes(MEMBERS_CAP, 1);
export const CHANNELS_BYTES = sharedBytes(CHANNELS_CAP, 2);
/** Etapas e funis dos leads lidos: poucos e pequenos, entram na soma sem corte. */
const FUNNELS_BYTES = mib(0.05);
/** O que a foto da equipe e a ficha leem com tudo batido: têm de caber no alvo, porque nenhuma parte olha o total. */
export const TEAM_PARTS_BYTES =
  TEAM_LEADS_BYTES + WAITING_BYTES + waitingLeadsBytes(TEAM_WAITING_LEADS_READ) + TASKS_BYTES + contactsByTypeBytes(OFF_BUSINESS_CAP) + CONTACTS_BYTES + MEMBERS_BYTES + CHANNELS_BYTES + FUNNELS_BYTES;
export const MEMBER_PARTS_BYTES =
  MEMBER_LEADS_BYTES + MEMBER_NUMBER_LEADS_BYTES + WAITING_BYTES + waitingLeadsBytes(WAITING_CAP) + TASKS_BYTES + contactsByTypeBytes(OFF_BUSINESS_CAP) + CONTACTS_BYTES + MEMBERS_BYTES + CHANNELS_BYTES + FUNNELS_BYTES;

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
/** Metade do teto de faixas do Convex por execução. */
const RANGES_BUDGET = 2048;
/** Na mediana, fora leads e contatos por id: tarefas 502, contatos por tipo 301, etapas e funis ~100. */
const MEDIAN_FIXED = { bytes: mib(0.9), ranges: 500 };

/** `take(cap + 1)`: só há corte quando o documento a mais volta. */
export function cut<T>(rows: T[], cap: number): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, cap), truncated: rows.length > cap };
}

export async function loadPeople(ctx: ReadCtx, organizationId: OrgId, budget: ReadBudget = newSnapshotBudget()) {
  const [m, c] = await Promise.all([
    takeWithinBudget(
      fixedShare(budget, MEMBERS_BYTES),
      ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)),
      MEMBERS_CAP,
    ),
    takeWithinBudget(
      fixedShare(budget, CHANNELS_BYTES),
      ctx.db.query("channelConfigs").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)),
      CHANNELS_CAP,
    ),
  ]);
  const channelOwners: ChannelOwners = new Map(c.rows.map((ch) => [ch._id, ch.ownerMemberIds ?? []]));
  return { members: m.rows, channelOwners, truncated: m.truncated || c.truncated };
}

async function loadFunnels(ctx: ReadCtx, organizationId: OrgId, leads: readonly Doc<"leads">[], budget: ReadBudget) {
  const [stages, boards] = await Promise.all([
    batchGet(ctx.db, leads.map((l) => l.stageId)) as Promise<Map<string, Doc<"stages">>>,
    batchGet(ctx.db, leads.map((l) => l.boardId)) as Promise<Map<string, Doc<"boards">>>,
  ]);
  // Poucos e pequenos: entram na soma, sem corte.
  chargeDocs(budget, stages.values(), stages.size);
  chargeDocs(budget, boards.values(), boards.size);
  for (const map of [stages, boards]) {
    for (const [id, doc] of map) if (doc.organizationId !== organizationId) map.delete(id);
  }
  return { stages, boards };
}

/** `truncated` = o orçamento de bytes acabou antes do último contato: algum lead "não é cliente" pode estar contado. */
async function offBusinessAmong(ctx: ReadCtx, contactIds: ReadonlySet<string>, budget: ReadBudget): Promise<{ ids: Set<string>; truncated: boolean }> {
  const read = await getWithinBudget(fixedShare(budget, CONTACTS_BYTES), ctx.db, [...contactIds]);
  const contacts: Map<string, Doc<"contacts">> = read.docs;
  return { ids: new Set([...contacts].filter(([, c]) => isOffBusiness(c.relation)).map(([id]) => id)), truncated: read.truncated };
}
const contactIdsOf = (leads: readonly Doc<"leads">[]) => new Set(leads.flatMap((l) => (l.contactId ? [l.contactId] : [])));

/**
 * Contatos fora do comercial da conta, pelo índice por tipo (ler o contato de cada lead dobraria a leitura).
 * Passou de `OFF_BUSINESS_CAP`: confere por id os contatos dos leads abertos, como a ficha faz. São mais de
 * `CONTACTS_BY_ID_CAP`: fica com os do índice e avisa.
 */
async function loadOffBusiness(ctx: ReadCtx, organizationId: OrgId, leads: readonly Doc<"leads">[], budget: ReadBudget, byIdCap = CONTACTS_BY_ID_CAP) {
  const known = await loadOffBusinessIds(ctx, organizationId, OFF_BUSINESS_CAP, budget);
  if (!known.truncated) return known;
  const contactIds = contactIdsOf(leads);
  if (contactIds.size > byIdCap) return known;
  const among = await offBusinessAmong(ctx, contactIds, budget);
  // Cortado por bytes: valem os dois conjuntos, com o aviso.
  return among.truncated ? { ids: new Set([...known.ids, ...among.ids]), truncated: true } : among;
}

/**
 * Até `cap` contatos fora do comercial, um tipo por vez e, em cada um, dos mais novos para os mais antigos. Lê no máximo
 * `cap + 1` e `truncated` só acende quando existe mesmo um a mais (o de campanhas e da Central,
 * `loadNonCustomerContacts`, lê dos mais antigos e pode avisar com exatamente o teto).
 */
export async function loadOffBusinessIds(
  ctx: ReadCtx,
  organizationId: OrgId,
  cap: number,
  budget: ReadBudget = newSnapshotBudget(),
): Promise<{ ids: Set<string>; truncated: boolean }> {
  const ids = new Set<string>();
  const share = fixedShare(budget, contactsByTypeBytes(cap));
  for (const relation of OFF_BUSINESS_RELATIONS) {
    const left = cap - ids.size;
    const page = await takeWithinBudget(
      share,
      ctx.db
        .query("contacts")
        .withIndex("by_organization_and_relation", (q) => q.eq("organizationId", organizationId).eq("relation", relation))
        .order("desc"),
      left,
    );
    for (const c of page.rows) ids.add(c._id);
    if (page.truncated) return { ids, truncated: true };
  }
  return { ids, truncated: false };
}

/** Os abertos da conta, dos mais novos para os mais antigos. */
async function loadOpenLeads(ctx: ReadCtx, organizationId: OrgId, cap: number, budget: ReadBudget) {
  return await takeWithinBudget(
    budget,
    ctx.db
      .query("leads")
      .withIndex("by_organization_and_archived_and_closed", (q) =>
        q.eq("organizationId", organizationId).eq("archivedAt", undefined).eq("closedAt", undefined),
      )
      .order("desc"),
    cap,
  );
}

/** Conversas esperando da conta e os leads delas. As antigas usam o que sobra do teto: não expulsam as recentes. */
async function loadWaiting(
  ctx: ReadCtx,
  args: { organizationId: OrgId; now: number; known: readonly Doc<"leads">[]; leadReads: number },
  budget: ReadBudget,
) {
  const start = waitingWindowStart(args.now);
  const share = fixedShare(budget, WAITING_BYTES);
  const recent = await takeWithinBudget(
    share,
    ctx.db
      .query("conversations")
      .withIndex("by_organization_and_awaiting_reply_since", (q) =>
        q.eq("organizationId", args.organizationId).gte("awaitingReplySince", start),
      ),
    WAITING_CAP,
  );
  const old = await takeWithinBudget(
    share,
    ctx.db
      .query("conversations")
      .withIndex("by_organization_and_awaiting_reply_since", (q) =>
        q.eq("organizationId", args.organizationId).gte("awaitingReplySince", 0).lt("awaitingReplySince", start),
      )
      .order("desc"),
    WAITING_CAP - recent.rows.length,
  );
  const waitingLeads = new Map<string, Doc<"leads">>(args.known.map((l) => [l._id, l]));
  const missingOf = (rows: Doc<"conversations">[]) =>
    rows.flatMap((c) => (c.leadId && !waitingLeads.has(c.leadId) ? [c.leadId] : []));
  // Recentes primeiro: se o teto de leads cortar, corta as antigas.
  const recentMissing = new Set(missingOf(recent.rows));
  const missing = [...new Set([...recentMissing, ...missingOf(old.rows)])];
  // Por quantidade ou por bytes, o que importa é até onde a leitura chegou na ordem (recentes, depois antigas).
  const read = await getWithinBudget(fixedShare(budget, waitingLeadsBytes(args.leadReads)), ctx.db, missing.slice(0, args.leadReads));
  const fetched: Map<string, Doc<"leads">> = read.docs;
  for (const [id, lead] of fetched) if (lead.organizationId === args.organizationId) waitingLeads.set(id, lead);
  return {
    conversations: [...recent.rows, ...old.rows],
    waitingLeads,
    waiting: recent.truncated || recentMissing.size > read.done,
    waitingOld: old.truncated || missing.length > read.done,
  };
}

/**
 * Tarefas abertas e vencidas por responsável, até `TASKS_PER_STATUS_CAP` por status e `budget` no total. Uma leitura por
 * vez, sempre na mesma ordem: todas gastam a mesma parte de bytes e, em paralelo, o corte de cada pessoa dependeria de
 * qual resposta chegasse antes (e a foto poderia discordar da lista).
 */
async function loadOverdueTasks(
  ctx: ReadCtx,
  args: { organizationId: OrgId; now: number; owners: readonly (Id<"teamMembers"> | "none")[]; budget: number },
  bytes: ReadBudget,
) {
  const share = fixedShare(bytes, TASKS_BYTES);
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
    for (const owner of batch) {
      for (const status of statuses) {
        const page = await takeWithinBudget(
          share,
          ctx.db
            .query("tasks")
            .withIndex("by_organization_and_assigned_and_status_and_due_date", (q) =>
              q
                .eq("organizationId", args.organizationId)
                .eq("assignedTo", owner === "none" ? undefined : owner)
                .eq("status", status)
                .gt("dueDate", undefined)
                .lt("dueDate", args.now),
            ),
          cap,
        );
        left -= page.rows.length + (page.truncated ? 1 : 0);
        if (page.truncated) capped.add(owner);
        tasks.push(...page.rows);
      }
    }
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
  budget: ReadBudget = newSnapshotBudget(),
): Promise<LoadedSnapshot> {
  const { organizationId, now } = args;
  const [people, leads] = await Promise.all([
    loadPeople(ctx, organizationId, budget),
    loadOpenLeads(ctx, organizationId, TEAM_LEADS_CAP, fixedShare(budget, TEAM_LEADS_BYTES)),
  ]);

  const [funnels, offBusiness, waiting, tasks] = await Promise.all([
    loadFunnels(ctx, organizationId, leads.rows, budget),
    loadOffBusiness(ctx, organizationId, leads.rows, budget),
    parts.waiting ? loadWaiting(ctx, { organizationId, now, known: leads.rows, leadReads: TEAM_WAITING_LEADS_READ }, budget) : NO_WAITING,
    parts.tasks
      ? loadOverdueTasks(ctx, { organizationId, now, owners: taskOwners(people.members), budget: TEAM_TASKS_READ }, budget)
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
  budget: ReadBudget = newSnapshotBudget(),
): Promise<LoadedSnapshot> {
  const { organizationId, member, now } = args;
  const people = await loadPeople(ctx, organizationId, budget);
  const members = people.members.some((m) => m._id === member._id) ? people.members : [...people.members, member];
  const numbers = [...people.channelOwners].filter(([, owners]) => effectiveChannelOwner(owners, members) === member._id);

  // Só abertos, já no índice: fechado e arquivado não gastam o teto.
  const assigned = await takeWithinBudget(
    fixedShare(budget, MEMBER_LEADS_BYTES),
    ctx.db
      .query("leads")
      .withIndex("by_organization_and_assigned_and_archived_and_closed", (q) =>
        q.eq("organizationId", organizationId).eq("assignedTo", member._id).eq("archivedAt", undefined).eq("closedAt", undefined),
      )
      .order("desc"),
    MEMBER_LEADS_CAP,
  );
  const byId = new Map(assigned.rows.map((l) => [l._id, l]));
  let leadsTruncated = assigned.truncated;
  let left = MEMBER_NUMBER_LEADS_CAP;
  const numberShare = fixedShare(budget, MEMBER_NUMBER_LEADS_BYTES);
  for (const [channelConfigId] of numbers) {
    const page = await takeWithinBudget(
      numberShare,
      ctx.db
        .query("leads")
        .withIndex("by_organization_and_channel_config_and_archived_and_closed", (q) =>
          q
            .eq("organizationId", organizationId)
            .eq("channelConfigId", channelConfigId)
            .eq("archivedAt", undefined)
            .eq("closedAt", undefined),
        )
        .order("desc"),
      left,
    );
    for (const l of page.rows) byId.set(l._id, l);
    left -= page.rows.length;
    if (page.truncated) leadsTruncated = true;
  }
  const leads = await filterVisibleLeads(ctx, args.scope, [...byId.values()]);

  // Por id enquanto couber; acima disso, pelo mesmo caminho da equipe (e com o mesmo aviso).
  const contactIds = contactIdsOf(leads);
  const [funnels, offBusiness, waiting, tasks] = await Promise.all([
    loadFunnels(ctx, organizationId, leads, budget),
    contactIds.size <= CONTACTS_BY_ID_CAP ? offBusinessAmong(ctx, contactIds, budget) : loadOffBusiness(ctx, organizationId, leads, budget),
    parts.waiting ? loadWaiting(ctx, { organizationId, now, known: leads, leadReads: WAITING_CAP }, budget) : NO_WAITING,
    parts.tasks ? loadOverdueTasks(ctx, { organizationId, now, owners: [member._id], budget: Infinity }, budget) : NO_TASKS,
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
  { input, truncated }: LoadedSnapshot,
  budget: ReadBudget,
): Promise<SnapshotInput | null> {
  const { organizationId, now } = args;
  if (truncated.people || truncated.waiting) return null;
  const contactsCap = Math.min(CONTACTS_BY_ID_CAP, RANGES_BUDGET - MEDIAN_FIXED.ranges - budget.ranges);
  // Os leads ficam com o que a ficha deixou, menos o que tarefas e contatos ainda vão ler (a conta de sempre, agora em bytes).
  const leadBytes = Math.min(TEAM_LEADS_BYTES, remainingBytes(budget) - MEDIAN_FIXED.bytes - Math.max(0, contactsCap) * 1024);
  if (contactsCap < 0 || leadBytes <= 0) return null;
  const leads = await loadOpenLeads(ctx, organizationId, TEAM_LEADS_CAP, subBudget(budget, leadBytes));
  if (leads.truncated) return null;
  const [funnels, offBusiness, tasks] = await Promise.all([
    loadFunnels(ctx, organizationId, leads.rows, budget),
    loadOffBusiness(ctx, organizationId, leads.rows, budget, contactsCap),
    loadOverdueTasks(ctx, { organizationId, now, owners: taskOwners(input.members), budget: TEAM_TASKS_READ }, budget),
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
  budget: ReadBudget = newSnapshotBudget(),
): Promise<{ input: SnapshotInput; truncated: boolean }> {
  const { organizationId, member, now } = args;
  const people = member ? null : await loadPeople(ctx, organizationId, budget);
  const members = people ? people.members : member ? [member] : [];
  const tasks = await loadOverdueTasks(
    ctx,
    { organizationId, now, owners: member ? [member._id] : taskOwners(members), budget: member ? Infinity : TEAM_TASKS_READ },
    budget,
  );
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
