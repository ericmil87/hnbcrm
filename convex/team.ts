/**
 * Equipe: a foto de AGORA (linha da equipe, ficha da pessoa e listas). A regra mora em `lib/teamSnapshot.ts`
 * (pura) e a leitura em `lib/teamSnapshotDb.ts`. Período é outro módulo.
 *
 * Acesso (`teamReportAccess`, resolvido no servidor): "team" vê a equipe e qualquer ficha da mesma conta;
 * "self" vê só a própria, com ou sem carteira; pedir a de outro é ERRO, nunca vazio. Com a env `REPORTS_V2`
 * desligada para a conta, todas recusam antes de qualquer leitura. Não exigem o módulo `central`.
 *
 * `now` vem do cliente, minuto cheio (query não lê o relógio). Não assine estas consultas: leem muito e
 * reexecutariam a cada mensagem da conta. Leia ao abrir e no botão Atualizar.
 *
 * Conta por execução contra METADE dos tetos do Convex (16 mil docs, 8 MiB, 2.048 faixas). Tamanhos ASSUMIDOS,
 * não medidos: lead, conversa e número 2 KiB; contato, tarefa e membro 1 KiB; etapa e quadro 0,2 KiB.
 *  - equipe: leads abertos 2.501 (4,9 MiB) + esperas 502 (1,0) + leads das esperas fora dos abertos 200 (0,4)
 *    + tarefas 500 (0,5) + contatos fora do comercial 301 (0,3) + membros 201 (0,2) + números 201 (0,4)
 *    + etapas e funis (0,1) = ~4.500 docs, ~7,8 MiB com todos os tetos batidos ao mesmo tempo.
 *    Faixas: ~402 de tarefas + 200 leads + etapas e funis. Mais de 300 contatos fora do comercial: até 1.000
 *    contatos por id (+1,0 MiB e +1.000 faixas), só quando os leads abertos têm no máximo 1.000 contatos;
 *  - ficha: leads abertos 1.000 a 1.100 (2,0) + contatos 1.000 (1,0) + esperas 502 (1,0) + leads delas 500 (1,0)
 *    + membros e números (0,6) + tarefas 102 (0,1) = ~3.400 docs, ~5,7 MiB;
 *  - lista de leads: a carga da ficha (ou a da equipe, para "all", "none", "shared" e "ai") sem as tarefas e,
 *    nos baldes de lead, sem as esperas, mais até 200 contatos. Cada página refaz a carga: por isso são 200;
 *  - lista de tarefas: 500 tarefas + membros + lead e contato de até 50.
 * TAMANHO DO LEAD: o Convex interrompe a consulta com ERRO acima de 16 MiB, não corta. Com 2.500 leads isso
 * acontece a partir de ~6 KiB por lead (~5 KiB com os outros tetos batidos). Meça antes de ligar a env, com
 * `opsTeam:internalMeasureLeadSize`, e baixe `TEAM_LEADS_CAP` se preciso.
 * Todo corte aparece em `truncated`.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAuth } from "./lib/auth";
import { batchGet } from "./lib/batchGet";
import { contactDisplayName } from "./lib/campaignAudience";
import { canSeeContactDoc, canSeeLeadDoc, loadMemberScope } from "./lib/memberScopeDb";
import type { MemberScope } from "./lib/memberScope";
import { metricsRollupEnabled } from "./lib/metricsRollup";
import { reportsV2Enabled } from "./lib/reportsAccess";
import { assertCanSeeMember, teamReportAccess, MEMBER_REPORT_FORBIDDEN, type TeamReportAccess } from "./lib/teamCredit";
import {
  SNAPSHOT_NOW_INVALID,
  SPECIAL_KEYS,
  bucketEntries,
  buildMemberRow,
  buildTeamSnapshot,
  classifyTeam,
  isValidSnapshotNow,
  overdueEntries,
  pageOfEntries,
  type SnapshotBoard,
  type SnapshotCounts,
  type SnapshotKey,
  type SnapshotRow,
  type SnapshotStage,
} from "./lib/teamSnapshot";
import { loadMemberInput, loadTaskInput, loadTeamInput, type SnapshotTruncated } from "./lib/teamSnapshotDb";

export const TEAM_DISABLED = "Os relatórios da equipe ainda não estão ligados nesta conta.";
export const TEAM_FORBIDDEN = "Só a gestão pode ver a equipe.";
export const TEAM_MEMBER_NOT_FOUND = "Pessoa não encontrada nesta organização.";
export const TEAM_MEMBER_IS_AI = "A ficha existe só para pessoas, não para a IA.";
const INVALID_PAGE = "Página inválida: recarregue a lista.";
export const MEMBER_LEADS_PAGE = 200;
/** Menor que a de leads: para o membro restrito, conferir o contato de cada tarefa pode ler vários leads. */
export const MEMBER_TASKS_PAGE = 50;

// ── Retorno ─────────────────────────────────────────────────────────────────

const accessValidator = v.union(v.literal("team"), v.literal("self"));
const keyValidator = v.union(v.id("teamMembers"), v.literal("none"), v.literal("shared"), v.literal("ai"));
const truncatedValidator = v.object({
  leads: v.boolean(),
  contacts: v.boolean(),
  people: v.boolean(),
  waiting: v.boolean(),
  waitingOld: v.boolean(),
  tasks: v.boolean(),
});
const COUNT_FIELDS = {
  open: v.number(),
  withAi: v.number(),
  viaNumber: v.number(),
  openValue: v.array(v.object({ currency: v.string(), total: v.number() })),
  byStage: v.array(v.object({ stageId: v.id("stages"), count: v.number() })),
  stalled: v.number(),
  noContact: v.number(),
  noFirstReply: v.number(),
  waiting: v.object({
    count: v.number(),
    under5min: v.number(),
    under30min: v.number(),
    under2h: v.number(),
    over2h: v.number(),
    since: v.array(v.number()),
    longestSince: v.union(v.number(), v.null()),
    olderThanWindow: v.number(),
  }),
  overdueTasks: v.number(),
  overdueTasksTruncated: v.boolean(),
};
const countsValidator = v.object(COUNT_FIELDS);
const rowValidator = v.object({
  key: keyValidator,
  kind: v.union(
    v.literal("person"),
    v.literal("removed"),
    v.literal("none"),
    v.literal("shared"),
    v.literal("ai"),
  ),
  memberId: v.union(v.id("teamMembers"), v.null()),
  name: v.union(v.string(), v.null()),
  role: v.union(v.literal("admin"), v.literal("manager"), v.literal("agent"), v.literal("ai"), v.null()),
  ...COUNT_FIELDS,
});
const stageValidator = v.object({
  stageId: v.id("stages"),
  name: v.string(),
  color: v.string(),
  order: v.number(),
  boardId: v.id("boards"),
  boardName: v.string(),
});
const medianValidator = v.object({
  people: v.number(),
  open: v.number(),
  stalled: v.number(),
  noContact: v.number(),
  noFirstReply: v.number(),
  waiting: v.number(),
  overdueTasks: v.number(),
});

/** Exportados para o teste de paridade: o `convex-test` não valida `returns` e o runtime recusa campo a mais. */
export const teamSnapshotReturns = v.object({
  access: accessValidator,
  now: v.number(),
  activePeople: v.number(),
  rows: v.array(rowValidator),
  totals: countsValidator,
  waitingMeasured: v.boolean(),
  needsYou: v.object({
    unassigned: v.number(),
    waitingOver2h: v.number(),
    noFirstReply: v.number(),
    stalled: v.number(),
    overdueTasks: v.number(),
  }),
  median: v.union(medianValidator, v.null()),
  stages: v.array(stageValidator),
  truncated: truncatedValidator,
});
export const memberSnapshotReturns = v.object({
  access: accessValidator,
  now: v.number(),
  isSelf: v.boolean(),
  member: rowValidator,
  waitingMeasured: v.boolean(),
  stages: v.array(stageValidator),
  truncated: truncatedValidator,
});
const leadItemValidator = v.object({
  leadId: v.id("leads"),
  title: v.string(),
  contactName: v.union(v.string(), v.null()),
  boardId: v.id("boards"),
  stageId: v.id("stages"),
  value: v.number(),
  currency: v.string(),
  assignedTo: v.union(v.id("teamMembers"), v.null()),
  assigneeName: v.union(v.string(), v.null()),
  conversationId: v.union(v.id("conversations"), v.null()),
  since: v.number(),
});
export const memberLeadsReturns = v.object({
  access: accessValidator,
  items: v.array(leadItemValidator),
  total: v.number(),
  nextCursor: v.union(v.string(), v.null()),
  truncated: v.boolean(),
  waitingMeasured: v.boolean(),
});
const taskItemValidator = v.object({
  taskId: v.id("tasks"),
  title: v.string(),
  dueDate: v.number(),
  assignedTo: v.union(v.id("teamMembers"), v.null()),
  assigneeName: v.union(v.string(), v.null()),
  leadId: v.union(v.id("leads"), v.null()),
  leadTitle: v.union(v.string(), v.null()),
  contactId: v.union(v.id("contacts"), v.null()),
  contactName: v.union(v.string(), v.null()),
});
export const memberTasksReturns = v.object({
  access: accessValidator,
  items: v.array(taskItemValidator),
  total: v.number(),
  nextCursor: v.union(v.string(), v.null()),
  truncated: v.boolean(),
});

function toCounts(c: SnapshotCounts): Infer<typeof countsValidator> {
  return {
    open: c.open,
    withAi: c.withAi,
    viaNumber: c.viaNumber,
    openValue: c.openValue.map((o) => ({ currency: o.currency, total: o.total })),
    byStage: c.byStage.map((s) => ({ stageId: s.stageId, count: s.count })),
    stalled: c.stalled,
    noContact: c.noContact,
    noFirstReply: c.noFirstReply,
    waiting: {
      count: c.waiting.count,
      under5min: c.waiting.under5min,
      under30min: c.waiting.under30min,
      under2h: c.waiting.under2h,
      over2h: c.waiting.over2h,
      since: c.waiting.since,
      longestSince: c.waiting.longestSince,
      olderThanWindow: c.waiting.olderThanWindow,
    },
    overdueTasks: c.overdueTasks,
    overdueTasksTruncated: c.overdueTasksTruncated,
  };
}
function toRow(r: SnapshotRow): Infer<typeof rowValidator> {
  return { key: r.key, kind: r.kind, memberId: r.memberId, name: r.name, role: r.role, ...toCounts(r) };
}
function toTruncated(t: SnapshotTruncated): Infer<typeof truncatedValidator> {
  return { leads: t.leads, contacts: t.contacts, people: t.people, waiting: t.waiting, waitingOld: t.waitingOld, tasks: t.tasks };
}

/** Só as etapas que aparecem em `byStage`, na ordem do funil. */
function describeStages(
  counts: SnapshotCounts,
  { stages, boards }: { stages: ReadonlyMap<string, SnapshotStage>; boards: ReadonlyMap<string, SnapshotBoard> },
): Infer<typeof stageValidator>[] {
  const used = counts.byStage.flatMap((s) => stages.get(s.stageId) ?? []);
  const boardOrder = (s: SnapshotStage) => boards.get(s.boardId)?.order ?? Infinity;
  return used
    .sort((a, b) => {
      if (a.boardId !== b.boardId) {
        const [x, y] = [boardOrder(a), boardOrder(b)];
        return x !== y ? x - y : a.boardId < b.boardId ? -1 : 1;
      }
      return a.order - b.order;
    })
    .map((s) => ({
      stageId: s._id,
      name: s.name,
      color: s.color,
      order: s.order,
      boardId: s.boardId,
      boardName: boards.get(s.boardId)?.name ?? "",
    }));
}

// ── Entrada ─────────────────────────────────────────────────────────────────

/** Env, relógio, vínculo e nível de acesso, nesta ordem: com a env desligada nada é lido. */
async function enterTeam(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; now: number },
): Promise<{ me: Doc<"teamMembers">; access: Exclude<TeamReportAccess, "none"> }> {
  if (!reportsV2Enabled(args.organizationId)) throw new ConvexError(TEAM_DISABLED);
  if (!isValidSnapshotNow(args.now)) throw new ConvexError(SNAPSHOT_NOW_INVALID);
  const me = await requireAuth(ctx, args.organizationId);
  const access = teamReportAccess(me);
  if (access === "none") throw new ConvexError(TEAM_FORBIDDEN);
  return { me, access };
}

/** O alvo da ficha: a permissão vem antes da leitura, e a conta do alvo é conferida. Quem saiu da equipe tem ficha. */
async function loadTarget(
  ctx: QueryCtx,
  viewer: { me: Doc<"teamMembers">; access: TeamReportAccess },
  memberId: Id<"teamMembers">,
): Promise<Doc<"teamMembers">> {
  assertCanSeeMember(viewer.access, viewer.me, memberId);
  const target = memberId === viewer.me._id ? viewer.me : await ctx.db.get(memberId);
  if (!target || target.organizationId !== viewer.me.organizationId) throw new ConvexError(TEAM_MEMBER_NOT_FOUND);
  if (target.type === "ai") throw new ConvexError(TEAM_MEMBER_IS_AI);
  return target;
}

// ── Consultas ───────────────────────────────────────────────────────────────

export const getTeamSnapshot = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: teamSnapshotReturns,
  handler: async (ctx, args) => {
    const { me, access } = await enterTeam(ctx, args);
    // Quem vê a equipe vê a conta toda também na carteira; a segunda condição só fecha se isso mudar um dia.
    if (access !== "team" || !(await loadMemberScope(ctx, me)).all) throw new ConvexError(TEAM_FORBIDDEN);

    const { input, truncated } = await loadTeamInput(ctx, args);
    const snapshot = buildTeamSnapshot(input);
    return {
      access,
      now: args.now,
      activePeople: snapshot.activePeople,
      rows: snapshot.rows.map(toRow),
      totals: toCounts(snapshot.totals),
      waitingMeasured: metricsRollupEnabled(args.organizationId),
      needsYou: {
        unassigned: snapshot.needsYou.unassigned,
        waitingOver2h: snapshot.needsYou.waitingOver2h,
        noFirstReply: snapshot.needsYou.noFirstReply,
        stalled: snapshot.needsYou.stalled,
        overdueTasks: snapshot.needsYou.overdueTasks,
      },
      median: snapshot.median && {
        people: snapshot.median.people,
        open: snapshot.median.open,
        stalled: snapshot.median.stalled,
        noContact: snapshot.median.noContact,
        noFirstReply: snapshot.median.noFirstReply,
        waiting: snapshot.median.waiting,
        overdueTasks: snapshot.median.overdueTasks,
      },
      stages: describeStages(snapshot.totals, input),
      truncated: toTruncated(truncated),
    };
  },
});

export const getMemberSnapshot = query({
  args: { organizationId: v.id("organizations"), memberId: v.id("teamMembers"), now: v.number() },
  returns: memberSnapshotReturns,
  handler: async (ctx, args) => {
    const viewer = await enterTeam(ctx, args);
    const member = await loadTarget(ctx, viewer, args.memberId);
    const scope = await loadMemberScope(ctx, viewer.me);

    const { input, truncated } = await loadMemberInput(ctx, {
      organizationId: args.organizationId,
      member,
      now: args.now,
      scope,
    });
    const row = buildMemberRow(classifyTeam(input), member._id, input.members);
    return {
      access: viewer.access,
      now: args.now,
      isSelf: member._id === viewer.me._id,
      member: toRow(row),
      waitingMeasured: metricsRollupEnabled(args.organizationId),
      stages: describeStages(row, input),
      truncated: toTruncated(truncated),
    };
  },
});

const isAccountKey = (key: string): key is "all" | (typeof SPECIAL_KEYS)[number] =>
  key === "all" || (SPECIAL_KEYS as readonly string[]).includes(key);

/** De quem é a lista: uma pessoa (com a permissão conferida) ou a conta/uma chave especial, só para a gestão. */
async function resolveListKey(
  ctx: QueryCtx,
  viewer: { me: Doc<"teamMembers">; access: TeamReportAccess },
  scope: MemberScope,
  memberKey: string,
): Promise<{ key: SnapshotKey | "all"; member: Doc<"teamMembers"> | null }> {
  if (isAccountKey(memberKey)) {
    if (viewer.access !== "team" || !scope.all) throw new ConvexError(MEMBER_REPORT_FORBIDDEN);
    return { key: memberKey, member: null };
  }
  const memberId = ctx.db.normalizeId("teamMembers", memberKey);
  if (!memberId) throw new ConvexError(TEAM_MEMBER_NOT_FOUND);
  const member = await loadTarget(ctx, viewer, memberId);
  return { key: member._id, member };
}

/** Os leads (nos baldes de espera, as conversas) por trás de um número da foto. */
export const getMemberLeads = query({
  args: {
    organizationId: v.id("organizations"),
    /** Id da pessoa, "none", "shared", "ai" ou "all" (a conta inteira, para "Precisa de você"). */
    memberKey: v.string(),
    bucket: v.union(
      v.literal("open"),
      v.literal("stage"),
      v.literal("stalled"),
      v.literal("no_contact"),
      v.literal("no_first_reply"),
      v.literal("waiting"),
      v.literal("waiting_over_2h"),
      v.literal("waiting_old"),
    ),
    /** Obrigatório em `bucket: "stage"`. */
    stageId: v.optional(v.id("stages")),
    /** `nextCursor` da página anterior, com o MESMO `now`. */
    cursor: v.optional(v.union(v.string(), v.null())),
    now: v.number(),
  },
  returns: memberLeadsReturns,
  handler: async (ctx, args) => {
    const { organizationId, memberKey, now, bucket, stageId } = args;
    const viewer = await enterTeam(ctx, args);
    if (bucket === "stage" && !stageId) throw new ConvexError("Informe a etapa.");
    const scope = await loadMemberScope(ctx, viewer.me);

    const { key, member } = await resolveListKey(ctx, viewer, scope, memberKey);

    const isWaiting = bucket === "waiting" || bucket === "waiting_over_2h" || bucket === "waiting_old";
    const parts = { tasks: false, waiting: isWaiting };
    const { input, truncated } = member
      ? await loadMemberInput(ctx, { organizationId, member, now, scope }, parts)
      : await loadTeamInput(ctx, { organizationId, now }, parts);
    const entries = bucketEntries(classifyTeam(input), { key, bucket, stageId });
    const page = pageOfEntries(entries, args.cursor ?? null, MEMBER_LEADS_PAGE);
    if (!page) throw new ConvexError(INVALID_PAGE);

    const contacts: Map<string, Doc<"contacts">> = await batchGet(ctx.db, page.items.map((e) => e.lead.contactId));
    const names = new Map(input.members.map((m) => [m._id, m.name]));
    return {
      access: viewer.access,
      items: page.items.map(({ lead, conversationId, since }) => {
        const contact = lead.contactId && contacts.get(lead.contactId);
        return {
          leadId: lead._id,
          title: lead.title,
          contactName: (contact && contactDisplayName(contact)) || null,
          boardId: lead.boardId,
          stageId: lead.stageId,
          value: lead.value,
          currency: lead.currency,
          assignedTo: lead.assignedTo ?? null,
          assigneeName: (lead.assignedTo && names.get(lead.assignedTo)) || null,
          conversationId,
          since,
        };
      }),
      total: entries.length,
      nextCursor: page.nextCursor,
      truncated:
        truncated.people ||
        (bucket === "waiting_old"
          ? truncated.waitingOld
          : isWaiting
            ? truncated.waiting
            : truncated.leads || truncated.contacts),
      waitingMeasured: metricsRollupEnabled(organizationId),
    };
  },
});

/** As tarefas por trás de `overdueTasks`. Lead e contato fora da carteira de quem lê saem `null`. */
export const getMemberTasks = query({
  args: {
    organizationId: v.id("organizations"),
    /** Como em `getMemberLeads`. */
    memberKey: v.string(),
    cursor: v.optional(v.union(v.string(), v.null())),
    now: v.number(),
  },
  returns: memberTasksReturns,
  handler: async (ctx, args) => {
    const { organizationId, now } = args;
    const viewer = await enterTeam(ctx, args);
    const scope = await loadMemberScope(ctx, viewer.me);
    const { key, member } = await resolveListKey(ctx, viewer, scope, args.memberKey);

    const { input, truncated } = await loadTaskInput(ctx, { organizationId, member, now });
    const entries = overdueEntries(classifyTeam(input), key);
    const page = pageOfEntries(entries, args.cursor ?? null, MEMBER_TASKS_PAGE);
    if (!page) throw new ConvexError(INVALID_PAGE);

    const names = new Map(input.members.map((m) => [m._id, m.name]));
    const items = await Promise.all(
      page.items.map(async ({ task, since }) => {
        const [leadDoc, contactDoc] = await Promise.all([
          task.leadId ? ctx.db.get(task.leadId) : null,
          task.contactId ? ctx.db.get(task.contactId) : null,
        ]);
        const lead =
          leadDoc?.organizationId === organizationId && (await canSeeLeadDoc(ctx, scope, leadDoc)) ? leadDoc : null;
        const contact =
          contactDoc?.organizationId === organizationId && (await canSeeContactDoc(ctx, scope, contactDoc)) ? contactDoc : null;
        return {
          taskId: task._id,
          title: task.title,
          dueDate: since,
          assignedTo: task.assignedTo ?? null,
          assigneeName: (task.assignedTo && names.get(task.assignedTo)) || null,
          leadId: lead?._id ?? null,
          leadTitle: lead?.title ?? null,
          contactId: contact?._id ?? null,
          contactName: (contact && contactDisplayName(contact)) || null,
        };
      }),
    );
    return { access: viewer.access, items, total: entries.length, nextCursor: page.nextCursor, truncated };
  },
});
