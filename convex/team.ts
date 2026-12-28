/**
 * Equipe. A foto de AGORA (linha da equipe, ficha da pessoa e listas): regra em `lib/teamSnapshot.ts` (pura) e
 * leitura em `lib/teamSnapshotDb.ts`. Os números de um PERÍODO (segunda metade do arquivo): regra em
 * `lib/teamPeriod.ts`, leitura e tetos em `lib/teamPeriodDb.ts`, retorno em `lib/teamPeriodReturns.ts`.
 *
 * Acesso (`teamReportAccess`, resolvido no servidor): "team" vê a equipe e qualquer ficha da mesma conta;
 * "self" vê só a própria, com ou sem carteira; pedir a de outro é ERRO, nunca vazio. Com a env `REPORTS_V2`
 * desligada para a conta, todas recusam antes de qualquer leitura. Não exigem o módulo `central`.
 *
 * A REST (`GET /api/v1/reports/team`), o MCP e o Copiloto leem as mesmas estruturas por `readTeamReport` (fim do
 * arquivo); neles o `now` é o relógio de quem chama.
 *
 * `now` vem do cliente, minuto cheio (query não lê o relógio). Não assine estas consultas: leem muito e
 * reexecutariam a cada mensagem da conta. Leia ao abrir e no botão Atualizar.
 *
 * O que o módulo Relatórios protege nos números de período é a FICHA fora de 7 ou 30 dias até hoje, com `weeks` e
 * `loss` (que só ela tem). Equipe, listas e comparação são livres. "Hoje" sai do `now` do cliente, aceito como vem:
 * quem forja o `now` abre a janela livre em outra data, sempre dentro do que o papel dele já vê.
 *
 * Conta por execução DA FOTO contra METADE dos tetos do Convex (16 mil docs, 8 MiB, 2.048 faixas). Tamanhos ASSUMIDOS,
 * não medidos: lead, conversa e número 2 KiB; contato, tarefa e membro 1 KiB; etapa e quadro 0,2 KiB.
 *  - equipe: leads abertos 2.501 (4,9 MiB) + esperas 502 (1,0) + leads das esperas fora dos abertos 200 (0,4)
 *    + tarefas 500 (0,5) + contatos fora do comercial 301 (0,3) + membros 201 (0,2) + números 201 (0,4)
 *    + etapas e funis (0,1) = ~4.500 docs, ~7,8 MiB com todos os tetos batidos ao mesmo tempo.
 *    Faixas: ~402 de tarefas + 200 leads + etapas e funis. Mais de 300 contatos fora do comercial: até 1.000
 *    contatos por id (+1,0 MiB e +1.000 faixas), só quando os leads abertos têm no máximo 1.000 contatos;
 *  - ficha: abertos atribuídos 1.001 (2,0) + abertos dos números dela 1.001, mais 1 por número além do primeiro
 *    (2,0; o mesmo lead nas duas leituras conta duas vezes) + contatos 1.000 (1,0) + esperas 502 (1,0) + leads
 *    delas 500 (1,0) + membros e números (0,6) + tarefas 102 (0,1) + etapas e funis (0,1) = ~4.500 docs, ~7,8 MiB;
 *    A mediana da ficha (`loadMedianInput`) relê a CONTA: abertos + tarefas de todos 502 (0,5) + contatos 301 a 1.301
 *    (0,3 a 1,3) + etapas e funis, reaproveitando membros, números e esperas. Cabe na mesma metade porque o teto de
 *    leads é o que a ficha deixou: ficha leve, até 2.500 (~7,8 MiB ao todo, ~4.500 docs); ficha pesada, menos. Não coube:
 *    `median: null` com `medianTruncated: true`;
 *  - lista de leads: a carga da ficha (ou a da equipe, para "all", "none", "shared" e "ai") sem as tarefas e,
 *    nos baldes de lead, sem as esperas, mais até 200 contatos. Cada página refaz a carga: por isso são 200;
 *  - campos da ficha (`getMemberFields`): a mesma carga da lista de leads da pessoa, mais 201 campos (0,2);
 *  - lista de tarefas: 500 tarefas + membros + lead e contato de até 50.
 * TAMANHO DO LEAD: o Convex interrompe a consulta com ERRO acima de 16 MiB, não corta. Com 2.500 leads isso
 * acontece a partir de ~6 KiB por lead (~5 KiB com os outros tetos batidos). Meça antes de ligar a env, com
 * `opsTeam:internalMeasureLeadSize`, e baixe `TEAM_LEADS_CAP` se preciso. Vale também para a FICHA, que lê a conta para a
 * mediana: o teto de leads dela supõe 2 KiB por lead, então a partir de ~5 KiB a ficha falha em vez de cortar.
 * Fora da conta de `reads` da ficha: a carteira do leitor restrito (`loadMemberScope`: a conta e os números dela).
 * Todo corte aparece em `truncated`.
 * ORÇAMENTO DE BYTES (`lib/readBudget.ts`), que vale ACIMA das contas deste cabeçalho: cada execução soma o tamanho estimado
 * do que lê, com alvo de 9 MiB na foto e no período (os tetos batidos no tamanho suposto já somam ~7,8, ou ~8,8 com os
 * contatos por id). A parte de cada leitura é o teto de quantidade dela no tamanho suposto (`sharedBytes`): documento do
 * tamanho suposto lê exatamente o que lia; só o maior que o suposto corta mais cedo, com o mesmo `truncated`. A consulta
 * não cai mais por tamanho. A mediana da ficha só é lida com `withMedian: true` (a REST sempre a pede) e, se a conta não couber no que a
 * ficha deixou, sai `median: null` com `medianTruncated: true`. Não há índice de conversa esperando POR PESSOA (o crédito
 * vem do lead, não da conversa): a ficha lê as esperas da conta, uma vez, e devolve os primeiros itens das duas filas.
 *
 * NÚMEROS QUE ABREM LISTA (total da lista = número), por linha, na ficha e, com `memberKey: "all"`, em `totals`:
 *  - `getMemberLeads`: `open` → "open"; `byStage[].count` → "stage" + `stageId`; `stalled` → "stalled";
 *    `noContact` → "no_contact"; `noFirstReply` → "no_first_reply"; `waiting.count` → "waiting";
 *    `waiting.over2h` → "waiting_over_2h"; `waiting.olderThanWindow` → "waiting_old";
 *  - `getMemberFields`: `groups[].count` → `getMemberLeads` "field" + `fieldKey` + `fieldGroup` (a chave do grupo);
 *  - `getMemberTasks`: `overdueTasks`;
 *  - `needsYou`: os mesmos baldes com "all", menos `unassigned`, que é "open" com `memberKey: "none"`.
 * NÃO ABREM LISTA (não ponha link): `withAi`, `viaNumber`, `openValue`, `waiting.under5min`, `waiting.under30min`,
 * `waiting.under2h`, `median` e `activePeople`. Para um deles virar link, crie antes o balde em `lib/teamSnapshot.ts`.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isMembershipRevoked, requireAuth } from "./lib/auth";
import { batchGet } from "./lib/batchGet";
import { contactDisplayName } from "./lib/campaignAudience";
import { loadSelectField, loadSelectFields } from "./lib/fieldSplit";
import { assignmentLedgerEnabled } from "./lib/leadAssign";
import { canSeeContactDoc, canSeeLeadDoc, loadMemberScope } from "./lib/memberScopeDb";
import type { MemberScope } from "./lib/memberScope";
import { metricsRollupEnabled } from "./lib/metricsRollup";
import { safeMetricsTimezone } from "./lib/metricsRead";
import { MODULE_DISABLED_PREFIX } from "./lib/orgModules";
import { assertReportsModule, reportsV2Enabled } from "./lib/reportsAccess";
import { assertCanSeeMember, teamReportAccess, MEMBER_REPORT_FORBIDDEN, type TeamReportAccess } from "./lib/teamCredit";
import {
  MIN_PEOPLE_FOR_MEDIAN,
  MIN_PEOPLE_FOR_SELF_MEDIAN,
  SNAPSHOT_NOW_INVALID,
  SPECIAL_KEYS,
  bucketEntries,
  buildMemberRow,
  buildTeamSnapshot,
  classifyTeam,
  coarseSnapshotMedian,
  isValidSnapshotNow,
  openByField,
  overdueEntries,
  pageOfEntries,
  type BucketEntry,
  type MoneyByCurrency,
  type SnapshotBoard,
  type SnapshotCounts,
  type SnapshotMedian,
  type SnapshotRow,
  type SnapshotStage,
} from "./lib/teamSnapshot";
import {
  PERIOD_SPECIAL_KEYS,
  MIN_COMPARISON_DAYS,
  PERIOD_INVALID,
  PERIOD_REVERSED,
  PERIOD_TOO_LONG,
  buildPeriodRows,
  classifyPeriod,
  coarseMedian,
  isFreeWindow,
  periodEntries,
  periodMedian,
  previousPeriod,
  resolvePeriod,
  type PeriodRange,
} from "./lib/teamPeriod";
import { loadMeasuredSince, loadPeriodPeople, loadPeriodRows, loadPeriods, newPeriodBudget, type PeriodTruncated } from "./lib/teamPeriodDb";
import {
  memberPeriodReturns,
  myComparisonReturns,
  periodLeadsReturns,
  teamPeriodReturns,
  toMeasuredMedian,
  toMemberPeriod,
  toPrevious,
  toTeamPeriod,
} from "./lib/teamPeriodReturns";
import { chargeDocs, type ReadBudget } from "./lib/readBudget";
import { measuredSources, notMeasuredFields } from "./lib/teamNotMeasured";
import { loadMedianInput, loadMemberInput, loadTaskInput, loadTeamInput, newSnapshotBudget, type SnapshotTruncated } from "./lib/teamSnapshotDb";

export const TEAM_DISABLED = "Os relatórios da equipe ainda não estão ligados nesta conta.";
export const TEAM_FORBIDDEN = "Só a gestão pode ver a equipe.";
export const TEAM_MEMBER_NOT_FOUND = "Pessoa não encontrada nesta organização.";
export const TEAM_MEMBER_IS_AI = "A ficha existe só para pessoas, não para a IA.";
const INVALID_PAGE = "Página inválida: recarregue a lista.";
export const MEMBER_LEADS_PAGE = 200;
/** Menor que a de leads: para o membro restrito, conferir o contato de cada tarefa pode ler vários leads. */
export const MEMBER_TASKS_PAGE = 50;
/** Primeiros itens de "esperando" e "novos para chamar" que a ficha já devolve (o Painel mostra 5). */
export const MEMBER_PREVIEW_ITEMS = 5;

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
  /** Valor dos leads de `byStage` nesta etapa (na equipe, os da conta), por moeda. Vazio = nenhum valor anotado. */
  openValue: v.optional(v.array(v.object({ currency: v.string(), total: v.number() }))),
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

const memberMedianValidator = medianValidator.omit("people").extend({ people: v.optional(v.number()) });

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
  /** `false` = o registro de atribuição está desligado para a conta: `noFirstReply` é "não medido", não 0. */
  noFirstReplyMeasured: v.optional(v.boolean()),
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
export const memberSnapshotReturns = v.object({
  access: accessValidator,
  now: v.number(),
  isSelf: v.boolean(),
  member: rowValidator,
  waitingMeasured: v.boolean(),
  /** Como em `getTeamSnapshot`. */
  noFirstReplyMeasured: v.optional(v.boolean()),
  /** A de `getTeamSnapshot`. `null` = poucas pessoas (menos de 5 para `self`, de 3 para a gestão) ou
   * `medianTruncated`. Para `self`: inteiros e sem `people`. */
  median: v.optional(v.union(memberMedianValidator, v.null())),
  /** A conta não coube na leitura: mostre "não calculado", não "poucas pessoas". */
  medianTruncated: v.optional(v.boolean()),
  /**
   * Só na consulta da tela: os `MEMBER_PREVIEW_ITEMS` primeiros de `getMemberLeads` nos baldes "waiting" e
   * "no_first_reply", na mesma ordem. O total continua em `member.waiting.count` e `member.noFirstReply`.
   */
  waitingItems: v.optional(v.array(leadItemValidator)),
  noFirstReplyItems: v.optional(v.array(leadItemValidator)),
  stages: v.array(stageValidator),
  truncated: truncatedValidator,
});
export const memberLeadsReturns = v.object({
  access: accessValidator,
  items: v.array(leadItemValidator),
  total: v.number(),
  nextCursor: v.union(v.string(), v.null()),
  truncated: v.boolean(),
  waitingMeasured: v.boolean(),
  /** Como em `getTeamSnapshot`: `false` no balde `no_first_reply` = "não medido", não 0. */
  noFirstReplyMeasured: v.optional(v.boolean()),
  /** Só no balde `field`: o nome do campo, para o título. */
  fieldName: v.optional(v.string()),
});
/** Os abertos de uma pessoa pelos campos de seleção da conta. */
export const memberFieldsReturns = v.object({
  access: accessValidator,
  now: v.number(),
  /** Em atendimento; é a soma dos grupos de cada campo. `null` = conta sem campo de seleção (nenhum lead foi lido). */
  total: v.union(v.number(), v.null()),
  /** Na ordem do cadastro. */
  fields: v.array(
    v.object({
      key: v.string(),
      name: v.string(),
      /** Só os que têm alguém. `label: null` = texto da tela ("outros valores", "não preenchido"). */
      groups: v.array(
        v.object({
          key: v.string(),
          kind: v.union(v.literal("option"), v.literal("other"), v.literal("empty")),
          label: v.union(v.string(), v.null()),
          count: v.number(),
        }),
      ),
    }),
  ),
  /** A conta tem mais campos de seleção do que os devolvidos. */
  moreFields: v.boolean(),
  truncated: v.boolean(),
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

const toSnapshotMedian = (m: SnapshotMedian): Infer<typeof medianValidator> => ({
  people: m.people, open: m.open, stalled: m.stalled, noContact: m.noContact, noFirstReply: m.noFirstReply, waiting: m.waiting, overdueTasks: m.overdueTasks,
});

/** Só as etapas que aparecem em `byStage`, na ordem do funil. */
function describeStages(
  counts: SnapshotCounts,
  { stages, boards }: { stages: ReadonlyMap<string, SnapshotStage>; boards: ReadonlyMap<string, SnapshotBoard> },
): Infer<typeof stageValidator>[] {
  const used = counts.byStage.flatMap((s) => stages.get(s.stageId) ?? []);
  const values = new Map<string, MoneyByCurrency>(counts.byStage.map((s) => [s.stageId, s.openValue]));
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
      openValue: (values.get(s._id) ?? []).map((o) => ({ currency: o.currency, total: o.total })),
    }));
}

// ── Entrada ─────────────────────────────────────────────────────────────────

type Viewer = { me: Doc<"teamMembers">; access: Exclude<TeamReportAccess, "none"> };

/** Env, relógio, vínculo e nível de acesso, nesta ordem: com a env desligada nada é lido. */
async function enterTeam(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; now: number },
): Promise<Viewer> {
  if (!reportsV2Enabled(args.organizationId)) throw new ConvexError(TEAM_DISABLED);
  if (!isValidSnapshotNow(args.now)) throw new ConvexError(SNAPSHOT_NOW_INVALID);
  const me = await requireAuth(ctx, args.organizationId);
  const access = teamReportAccess(me);
  if (access === "none") throw new ConvexError(TEAM_FORBIDDEN);
  return { me, access };
}

const minPeopleForMedian = (access: TeamReportAccess) => (access === "team" ? MIN_PEOPLE_FOR_MEDIAN : MIN_PEOPLE_FOR_SELF_MEDIAN);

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

/** Os itens de lista de `getMemberLeads` e da prévia da ficha, com o nome do contato. */
async function toLeadItems(
  ctx: QueryCtx,
  entries: readonly BucketEntry[],
  members: readonly { _id: Id<"teamMembers">; name: string }[],
  budget: ReadBudget,
): Promise<Infer<typeof leadItemValidator>[]> {
  const contacts: Map<string, Doc<"contacts">> = await batchGet(ctx.db, entries.map((e) => e.lead.contactId));
  chargeDocs(budget, contacts.values(), contacts.size);
  const names = new Map(members.map((m) => [m._id, m.name]));
  return entries.map(({ lead, conversationId, since }) => {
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
  });
}

// ── Consultas ───────────────────────────────────────────────────────────────

/** Corpo de `getTeamSnapshot`, também da REST e do Copiloto (`readTeamReport`). O leitor já vem resolvido. */
async function teamSnapshotFor(
  ctx: QueryCtx,
  { access }: Viewer,
  scope: MemberScope,
  args: { organizationId: Id<"organizations">; now: number },
): Promise<Infer<typeof teamSnapshotReturns>> {
  // Quem vê a equipe vê a conta toda também na carteira; a segunda condição só fecha se isso mudar um dia.
  if (access !== "team" || !scope.all) throw new ConvexError(TEAM_FORBIDDEN);

  const { input, truncated } = await loadTeamInput(ctx, args, undefined, newSnapshotBudget());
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
    median: snapshot.median && toSnapshotMedian(snapshot.median),
    noFirstReplyMeasured: assignmentLedgerEnabled(args.organizationId),
    stages: describeStages(snapshot.totals, input),
    truncated: toTruncated(truncated),
  };
}

export const getTeamSnapshot = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: teamSnapshotReturns,
  handler: async (ctx, args) => {
    const viewer = await enterTeam(ctx, args);
    return await teamSnapshotFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), args);
  },
});

async function memberSnapshotFor(
  ctx: QueryCtx,
  viewer: Viewer,
  scope: MemberScope,
  args: { organizationId: Id<"organizations">; memberId: Id<"teamMembers">; now: number },
  /** REST, MCP e Copiloto: a mediana como sempre e nenhum item (nome de cliente não sai por ali). */
  want: { median: boolean; items: boolean } = { median: true, items: false },
): Promise<Infer<typeof memberSnapshotReturns>> {
  const member = await loadTarget(ctx, viewer, args.memberId);

  const budget = newSnapshotBudget();
  const loaded = await loadMemberInput(ctx, { organizationId: args.organizationId, member, now: args.now, scope }, undefined, budget);
  const { input, truncated } = loaded;
  const classified = classifyTeam(input);
  const row = buildMemberRow(classified, member._id, input.members);
  const preview = (bucket: "waiting" | "no_first_reply") =>
    toLeadItems(ctx, bucketEntries(classified, { key: member._id, bucket }).slice(0, MEMBER_PREVIEW_ITEMS), input.members, budget);
  const items = want.items ? { waitingItems: await preview("waiting"), noFirstReplyItems: await preview("no_first_reply") } : {};
  const base = {
    access: viewer.access,
    now: args.now,
    isSelf: member._id === viewer.me._id,
    member: toRow(row),
    waitingMeasured: metricsRollupEnabled(args.organizationId),
    noFirstReplyMeasured: assignmentLedgerEnabled(args.organizationId),
    ...items,
    stages: describeStages(row, input),
    truncated: toTruncated(truncated),
  };
  if (!want.median) return base;
  // Só o valor do meio sai daqui: nenhum dado de colega, então a carteira não a recorta.
  const people = input.members.filter((m) => m.type === "human" && !isMembershipRevoked(m)).length;
  const minPeople = minPeopleForMedian(viewer.access);
  const accountInput = people < minPeople ? undefined : await loadMedianInput(ctx, args, loaded, budget);
  const teamMedian = accountInput ? buildTeamSnapshot(accountInput).median : null;
  const median = teamMedian && teamMedian.people >= minPeople ? teamMedian : null;
  return {
    ...base,
    median: median && (viewer.access === "team" ? toSnapshotMedian(median) : coarseSnapshotMedian(median)),
    medianTruncated: accountInput === null,
  };
}

export const getMemberSnapshot = query({
  args: {
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    now: v.number(),
    /** Só quem mostra a mediana da equipe pede: ela relê os leads abertos da conta. Sem isto, `median` não vem. */
    withMedian: v.optional(v.boolean()),
  },
  returns: memberSnapshotReturns,
  handler: async (ctx, args) => {
    const viewer = await enterTeam(ctx, args);
    const { organizationId, memberId, now } = args;
    return await memberSnapshotFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), { organizationId, memberId, now }, {
      median: args.withMedian === true,
      items: true,
    });
  },
});

const ACCOUNT_KEYS = ["all", ...SPECIAL_KEYS] as const;
/** De quem é a lista: uma pessoa (com a permissão conferida) ou a conta/uma chave especial, só para a gestão. */
async function resolveListKey<K extends string>(
  ctx: QueryCtx,
  viewer: { me: Doc<"teamMembers">; access: TeamReportAccess },
  scope: MemberScope,
  memberKey: string,
  accountKeys: readonly K[],
): Promise<{ key: Id<"teamMembers"> | K; member: Doc<"teamMembers"> | null }> {
  const accountKey = accountKeys.find((k) => k === memberKey);
  if (accountKey) {
    if (viewer.access !== "team" || !scope.all) throw new ConvexError(MEMBER_REPORT_FORBIDDEN);
    return { key: accountKey, member: null };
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
      v.literal("field"),
    ),
    /** Obrigatório em `bucket: "stage"`. */
    stageId: v.optional(v.id("stages")),
    /** Obrigatórios em `bucket: "field"`: o campo de seleção e a chave do grupo de `getMemberFields`. */
    fieldKey: v.optional(v.string()),
    fieldGroup: v.optional(v.string()),
    /** `nextCursor` da página anterior, com o MESMO `now`. */
    cursor: v.optional(v.union(v.string(), v.null())),
    now: v.number(),
  },
  returns: memberLeadsReturns,
  handler: async (ctx, args) => {
    const { organizationId, memberKey, now, bucket, stageId, fieldKey, fieldGroup } = args;
    const viewer = await enterTeam(ctx, args);
    if (bucket === "stage" && !stageId) throw new ConvexError("Informe a etapa.");
    if (bucket === "field" && (!fieldKey || !fieldGroup)) throw new ConvexError("Informe o campo e a opção.");
    const scope = await loadMemberScope(ctx, viewer.me);

    const { key, member } = await resolveListKey(ctx, viewer, scope, memberKey, ACCOUNT_KEYS);
    const field = bucket === "field" && fieldKey ? await loadSelectField(ctx, organizationId, fieldKey) : undefined;

    const isWaiting = bucket === "waiting" || bucket === "waiting_over_2h" || bucket === "waiting_old";
    const parts = { tasks: false, waiting: isWaiting };
    const budget = newSnapshotBudget();
    const { input, truncated } = member
      ? await loadMemberInput(ctx, { organizationId, member, now, scope }, parts, budget)
      : await loadTeamInput(ctx, { organizationId, now }, parts, budget);
    const entries = bucketEntries(classifyTeam(input), { key, bucket, stageId, field, fieldGroup });
    const page = pageOfEntries(entries, args.cursor ?? null, MEMBER_LEADS_PAGE);
    if (!page) throw new ConvexError(INVALID_PAGE);

    return {
      access: viewer.access,
      items: await toLeadItems(ctx, page.items, input.members, budget),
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
      noFirstReplyMeasured: assignmentLedgerEnabled(organizationId),
      ...(field && { fieldName: field.name }),
    };
  },
});

/**
 * "Pelos seus campos", na ficha: os leads EM ATENDIMENTO da pessoa divididos por cada campo de seleção simples da conta.
 * Mesma carga e mesma classificação do balde "field" de `getMemberLeads`: o número é o tamanho da lista, mesmo com corte.
 */
export const getMemberFields = query({
  args: { organizationId: v.id("organizations"), memberId: v.id("teamMembers"), now: v.number() },
  returns: memberFieldsReturns,
  handler: async (ctx, args): Promise<Infer<typeof memberFieldsReturns>> => {
    const { organizationId, now } = args;
    const viewer = await enterTeam(ctx, args);
    const member = await loadTarget(ctx, viewer, args.memberId);
    const head = { access: viewer.access, now };
    const budget = newSnapshotBudget();
    const { fields, truncated: moreFields } = await loadSelectFields(ctx, organizationId, budget);
    if (fields.length === 0) return { ...head, total: null, fields: [], moreFields, truncated: false };

    // orçamento: `loadMemberInput` sem tarefas e esperas: até 1.001 leads atribuídos + 1.001 dos números dela (4,0 MiB a
    // 2 KiB) + 1.000 contatos (1,0) + membros e números (0,6) + 201 campos (0,2) = ~5,8 MiB, menos que a lista e a ficha.
    // Os tetos são os de `teamSnapshotDb.ts`: baixar lá baixa aqui. Lead maior que o suposto corta pelo orçamento de bytes.
    const scope = await loadMemberScope(ctx, viewer.me);
    const { input, truncated } = await loadMemberInput(ctx, { organizationId, member, now, scope }, { tasks: false, waiting: false }, budget);
    const { total, groups } = openByField(classifyTeam(input), member._id, fields);
    return {
      ...head,
      total,
      fields: fields.map(({ key, name }, i) => ({
        key,
        name,
        groups: groups[i].map((g) => ({ key: g.key, kind: g.kind, label: g.label, count: g.count })),
      })),
      moreFields,
      truncated: truncated.people || truncated.leads || truncated.contacts,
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
    const { key, member } = await resolveListKey(ctx, viewer, scope, args.memberKey, ACCOUNT_KEYS);

    const { input, truncated } = await loadTaskInput(ctx, { organizationId, member, now }, newSnapshotBudget());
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

// ── Período ─────────────────────────────────────────────────────────────────

const PERIOD_ARGS = {
  organizationId: v.id("organizations"),
  /** Dias LOCAIS da conta (AAAA-MM-DD), inclusive; no máximo 92. */
  fromDay: v.string(),
  toDay: v.string(),
  now: v.number(),
};

async function enterPeriod(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; fromDay: string; toDay: string },
): Promise<{ range: PeriodRange; timeZone: string }> {
  const org = await ctx.db.get(args.organizationId);
  const timeZone = safeMetricsTimezone(org?.settings.timezone);
  return { range: resolvePeriod(args.fromDay, args.toDay, timeZone), timeZone };
}

type PeriodArgs = { organizationId: Id<"organizations">; fromDay: string; toDay: string; now: number; compare?: boolean };

async function teamPeriodFor(
  ctx: QueryCtx,
  { access }: Viewer,
  scope: MemberScope,
  args: PeriodArgs,
): Promise<Infer<typeof teamPeriodReturns>> {
  if (access !== "team" || !scope.all) throw new ConvexError(TEAM_FORBIDDEN);
  const { organizationId, now } = args;
  const { range, timeZone } = await enterPeriod(ctx, args);
  const before = args.compare ? previousPeriod(range, now, timeZone) : null;

  const [{ current, previous }, measuredSince] = await Promise.all([
    loadPeriods(ctx, { organizationId, range, previous: before }, undefined, newPeriodBudget()),
    loadMeasuredSince(ctx, organizationId, timeZone),
  ]);
  return {
    access,
    now,
    current: toTeamPeriod(current),
    previous: before && previous && toPrevious(toTeamPeriod(previous), before),
    measuredSince,
  };
}

/** A equipe num período, por pessoa. `compare` traz o período anterior de mesmo tamanho, a coorte no mesmo ponto. */
export const getTeamPeriod = query({
  args: { ...PERIOD_ARGS, compare: v.optional(v.boolean()) },
  returns: teamPeriodReturns,
  handler: async (ctx, args) => {
    const viewer = await enterTeam(ctx, args);
    return await teamPeriodFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), args);
  },
});

async function memberPeriodFor(
  ctx: QueryCtx,
  viewer: Viewer,
  scope: MemberScope,
  args: PeriodArgs & { memberId: Id<"teamMembers">; withholdFreeText?: boolean },
): Promise<Infer<typeof memberPeriodReturns>> {
  const member = await loadTarget(ctx, viewer, args.memberId);
  // Só saem contagens da própria pessoa (nenhum lead): a carteira não as recorta; aqui ela só fecha a ficha alheia.
  if (member._id !== viewer.me._id && !scope.all) throw new ConvexError(MEMBER_REPORT_FORBIDDEN);
  const { organizationId, now } = args;
  const { range, timeZone } = await enterPeriod(ctx, args);
  if (!isFreeWindow(range, now, timeZone)) await assertReportsModule(ctx, organizationId);
  const before = args.compare ? previousPeriod(range, now, timeZone) : null;
  // Motivo escrito à mão pode citar o cliente: por extenso, só para a gestão.
  const view = { key: member._id, timeZone, freeText: viewer.access === "team" && args.withholdFreeText !== true };

  const [{ current, previous }, measuredSince] = await Promise.all([
    loadPeriods(ctx, { organizationId, member, range, previous: before }, undefined, newPeriodBudget()),
    loadMeasuredSince(ctx, organizationId, timeZone),
  ]);
  return {
    access: viewer.access,
    now,
    isSelf: member._id === viewer.me._id,
    current: toMemberPeriod(current, view),
    previous: before && previous && toPrevious(toMemberPeriod(previous, view), before),
    measuredSince,
  };
}

/**
 * A ficha num período. Janela de 7 ou 30 dias terminando hoje é livre em qualquer plano; qualquer outra exige o
 * módulo Relatórios ligado.
 */
export const getMemberPeriod = query({
  args: { ...PERIOD_ARGS, memberId: v.id("teamMembers"), compare: v.optional(v.boolean()) },
  returns: memberPeriodReturns,
  handler: async (ctx, args) => {
    const viewer = await enterTeam(ctx, args);
    return await memberPeriodFor(ctx, viewer, await loadMemberScope(ctx, viewer.me), args);
  },
});

/**
 * A mediana da equipe, para a pessoa se comparar. Só o valor do meio: nunca lista, posição, nome nem quantas pessoas
 * são. Não lê nenhum lead (só o registro de atribuição e o rollup). O valor do meio pode ser o de alguém: por
 * isso, para `self`, o mínimo de `MIN_PEOPLE_FOR_SELF_MEDIAN` pessoas; e, para todos, a janela mínima de
 * `MIN_COMPARISON_DAYS` dias (abaixo dela, `enough: false` sem ler) e os números arredondados.
 */
export const getMyComparison = query({
  args: PERIOD_ARGS,
  returns: myComparisonReturns,
  handler: async (ctx, args) => {
    const { me, access } = await enterTeam(ctx, args);
    if (me.type !== "human") throw new ConvexError(TEAM_FORBIDDEN);
    const { organizationId } = args;
    const { range, timeZone } = await enterPeriod(ctx, args);
    if (range.days < MIN_COMPARISON_DAYS) return { enough: false, median: null, truncated: false };
    const budget = newPeriodBudget();
    const people = await loadPeriodPeople(ctx, organizationId, undefined, budget);
    const [{ input, truncated }, measuredSince] = await Promise.all([
      loadPeriodRows(ctx, { organizationId, range, people }, budget),
      loadMeasuredSince(ctx, organizationId, timeZone),
    ]);
    const median = periodMedian(buildPeriodRows(classifyPeriod(input)), minPeopleForMedian(access));
    return {
      enough: median !== null,
      median: median && toMeasuredMedian(coarseMedian(median), measuredSources(measuredSince, range.toDay)),
      truncated: truncated.assignments || truncated.metrics || truncated.people,
    };
  },
});

const PERIOD_ACCOUNT_KEYS = ["all", ...PERIOD_SPECIAL_KEYS] as const;

function pageByOffset<E>(entries: readonly E[], cursor: string | null): { items: E[]; nextCursor: string | null } | null {
  if (cursor !== null && !/^\d{1,6}$/.test(cursor)) return null;
  const from = Number(cursor ?? 0);
  const to = from + MEMBER_LEADS_PAGE;
  return { items: entries.slice(from, to), nextCursor: entries.length > to ? String(to) : null };
}

/** Os leads por trás de um número do período (`won`/`lost` listam `wonListed`/`lostListed`). */
export const getPeriodLeads = query({
  args: {
    ...PERIOD_ARGS,
    /** Id da pessoa, "shared", "none", "device" ou "all" (`totals`). */
    memberKey: v.string(),
    bucket: v.union(
      v.literal("received"),
      v.literal("no_reply_left"),
      v.literal("closed_no_reply"),
      v.literal("still_waiting"),
      v.literal("won"),
      v.literal("lost"),
      v.literal("cohort_won"),
      v.literal("cohort_lost"),
      v.literal("cohort_open"),
    ),
    /**
     * De qual número a lista de uma PESSOA abre: "member" (padrão), a ficha; "team", a linha dela na equipe, só para a
     * gestão. As duas leem com cotas diferentes: com corte, só a origem certa devolve os itens daquele número.
     */
    from: v.optional(v.union(v.literal("team"), v.literal("member"))),
    /** `nextCursor` da página anterior, com os MESMOS argumentos. */
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: periodLeadsReturns,
  handler: async (ctx, args) => {
    const { organizationId, bucket } = args;
    const viewer = await enterTeam(ctx, args);
    const scope = await loadMemberScope(ctx, viewer.me);
    if (args.from === "team" && (viewer.access !== "team" || !scope.all)) throw new ConvexError(TEAM_FORBIDDEN);
    const { key, member } = await resolveListKey(ctx, viewer, scope, args.memberKey, PERIOD_ACCOUNT_KEYS);
    const { range, timeZone } = await enterPeriod(ctx, args);

    const closures = bucket === "won" || bucket === "lost";
    const cohort = bucket === "cohort_won" || bucket === "cohort_lost" || bucket === "cohort_open";
    const waiting = bucket === "still_waiting";
    const budget = newPeriodBudget();
    const [{ current }, measuredSince] = await Promise.all([
      loadPeriods(
        ctx,
        { organizationId, range, member: args.from === "team" ? undefined : (member ?? undefined) },
        { metrics: false, assignments: !closures, leads: closures ? "closures" : cohort || waiting ? "all" : "none" },
        budget,
      ),
      loadMeasuredSince(ctx, organizationId, timeZone),
    ]);
    const entries = periodEntries(classifyPeriod(current.input), key)[bucket];
    // O cursor comum traz o id do último item, que para o restrito pode ser um lead oculto: o dele é só a posição.
    const page = scope.all ? pageOfEntries(entries, args.cursor ?? null, MEMBER_LEADS_PAGE) : pageByOffset(entries, args.cursor ?? null);
    if (!page) throw new ConvexError(INVALID_PAGE);

    const leads: Map<string, Doc<"leads">> = await batchGet(ctx.db, page.items.map((e) => e.leadId));
    chargeDocs(budget, leads.values(), leads.size);
    // O lead que a pessoa recebeu pode estar hoje com um colega: ele conta em `total` e em `hidden`, sem item.
    const visible = new Map<string, Doc<"leads">>();
    await Promise.all(
      [...leads.values()].map(async (lead) => {
        if (lead.organizationId === organizationId && (await canSeeLeadDoc(ctx, scope, lead))) visible.set(lead._id, lead);
      }),
    );
    const contacts: Map<string, Doc<"contacts">> = await batchGet(ctx.db, [...visible.values()].map((l) => l.contactId));
    chargeDocs(budget, contacts.values(), contacts.size);
    const names = new Map(current.input.members.map((m) => [m._id, m.name]));
    const cut: (keyof PeriodTruncated)[] = closures ? ["closures", "people"] : cohort ? ["cohort"] : waiting ? ["waiting"] : ["assignments"];
    return {
      access: viewer.access,
      items: page.items.flatMap(({ leadId, since }) => {
        const lead = visible.get(leadId);
        if (!lead) return [];
        const contact = lead.contactId && contacts.get(lead.contactId);
        return [
          {
            leadId: lead._id,
            title: lead.title,
            contactName: (contact && contactDisplayName(contact)) || null,
            boardId: lead.boardId,
            stageId: lead.stageId,
            value: lead.value,
            currency: lead.currency,
            assignedTo: lead.assignedTo ?? null,
            assigneeName: (lead.assignedTo && names.get(lead.assignedTo)) || null,
            closedType: lead.closedType ?? null,
            closedAt: lead.closedAt ?? null,
            since,
          },
        ];
      }),
      total: entries.length,
      hidden: page.items.filter((e) => !visible.has(e.leadId)).length,
      nextCursor: page.nextCursor,
      truncated: cut.some((k) => current.truncated[k]),
      measuredSince,
    };
  },
});

// ── Leitura fora da tela (REST, MCP e Copiloto) ─────────────────────────────

export type TeamReportRequest = {
  organizationId: Id<"organizations">;
  /** O membro da chave de API ou o dono da conversa com o Copiloto. */
  actorMemberId: Id<"teamMembers">;
  /** A chave ou sessão tem `reports:full`: agente sem isso não vê a equipe, mesmo que o membro tenha. */
  keyReportsFull: boolean;
  /** A chave age como agente (`lib/agentActor.isAgentActor`). Membro IA é sempre agente, com ou sem isto. */
  agentActor?: boolean;
  /** A chave ou sessão lê leads. Sem isso, o motivo de perda escrito à mão não sai por extenso (soma em "outros"). */
  keyReadsLeads: boolean;
  view: "now" | "period";
  /** Minuto cheio, do relógio de quem chama (query não lê o relógio). */
  now: number;
  fromDay?: string;
  toDay?: string;
  /** Uma pessoa em vez da equipe. Texto livre: id que não é de membro = "não encontrada". */
  memberId?: string;
};

/**
 * O que `getTeamSnapshot`, `getMemberSnapshot`, `getTeamPeriod` e `getMemberPeriod` devolvem (sem `compare`), com o
 * mesmo acesso e mais `notMeasured`, para um ator sem JWT. Env, relógio, ator e acesso nesta ordem: com a env desligada nada é lido.
 */
export async function readTeamReport(ctx: QueryCtx, args: TeamReportRequest) {
  const { organizationId, actorMemberId, now } = args;
  if (!reportsV2Enabled(organizationId)) throw new ConvexError(TEAM_DISABLED);
  if (!isValidSnapshotNow(now)) throw new ConvexError(SNAPSHOT_NOW_INVALID);
  const me = await ctx.db.get(actorMemberId);
  if (!me || me.organizationId !== organizationId || isMembershipRevoked(me)) throw new ConvexError(TEAM_FORBIDDEN);
  const granted = teamReportAccess(me);
  if (granted === "none") throw new ConvexError(TEAM_FORBIDDEN);
  // Agente só vê a equipe com `reports:full` na CHAVE. Sem isso, o que um vendedor veria de si; membro IA não tem ficha.
  const narrowed = !args.keyReportsFull && (me.type === "ai" || args.agentActor === true);
  if (narrowed && me.type === "ai") throw new ConvexError(TEAM_FORBIDDEN);
  const access = narrowed ? ("self" as const) : granted;
  const viewer: Viewer = { me, access };
  const scope = await loadMemberScope(ctx, me);

  const period = { organizationId, now, fromDay: args.fromDay ?? "", toDay: args.toDay ?? "" };
  if (args.memberId === undefined) {
    return args.view === "now"
      ? withNotMeasured(await teamSnapshotFor(ctx, viewer, scope, { organizationId, now }))
      : withNotMeasured(await teamPeriodFor(ctx, viewer, scope, period));
  }
  const memberId = ctx.db.normalizeId("teamMembers", args.memberId);
  // Para "self", id alheio, inexistente ou malformado recebem a mesma recusa.
  if (!memberId) throw new ConvexError(access === "self" ? MEMBER_REPORT_FORBIDDEN : TEAM_MEMBER_NOT_FOUND);
  return args.view === "now"
    ? withNotMeasured(await memberSnapshotFor(ctx, viewer, scope, { organizationId, now, memberId }))
    : withNotMeasured(await memberPeriodFor(ctx, viewer, scope, { ...period, memberId, withholdFreeText: !args.keyReadsLeads }));
}

/** Quem lê sem a tela não precisa deduzir o que não foi medido. */
function withNotMeasured<R extends Parameters<typeof notMeasuredFields>[0]>(report: R): R & { notMeasured: string[] } {
  return { ...report, notMeasured: notMeasuredFields(report) };
}
/** Campos do relatório sem medição (no período inteiro, em `view: "period"`): o valor deles não vale, nem quando é 0. */
const NOT_MEASURED = { notMeasured: v.array(v.string()) };
/** Exportado para o teste de paridade, na ordem: equipe agora, ficha agora, equipe no período, ficha no período. */
export const teamReportReturns = [
  teamSnapshotReturns.extend(NOT_MEASURED),
  memberSnapshotReturns.extend(NOT_MEASURED),
  teamPeriodReturns.extend(NOT_MEASURED),
  memberPeriodReturns.extend(NOT_MEASURED),
] as const;

export const internalGetTeamReport = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    keyReportsFull: v.boolean(),
    agentActor: v.optional(v.boolean()),
    keyReadsLeads: v.boolean(),
    view: v.union(v.literal("now"), v.literal("period")),
    now: v.number(),
    fromDay: v.optional(v.string()),
    toDay: v.optional(v.string()),
    memberId: v.optional(v.string()),
  },
  returns: v.union(...teamReportReturns),
  handler: async (ctx, args) => readTeamReport(ctx, args),
});

/** Status REST da recusa. O que não é daqui sai 500 e segue a regra geral de `lib/restErrors.ts`. */
export function teamReportErrorStatus(raw: string): number {
  const has = (...messages: string[]) => messages.some((m) => raw.includes(m));
  // Agente de IA não tem ficha: para quem chama, é um `memberId` que não leva a nada.
  if (has(TEAM_MEMBER_NOT_FOUND, TEAM_MEMBER_IS_AI)) return 404;
  // Módulo desligado: ficha num período fora de 7 ou 30 dias até hoje sem o módulo Relatórios.
  if (has(TEAM_DISABLED, TEAM_FORBIDDEN, MEMBER_REPORT_FORBIDDEN, MODULE_DISABLED_PREFIX)) return 403;
  if (has(PERIOD_INVALID, PERIOD_REVERSED, PERIOD_TOO_LONG)) return 400;
  return 500;
}

