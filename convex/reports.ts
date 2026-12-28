/**
 * Relatórios: superfície pública. `getAccess` diz às telas o que mostrar; a regra mora em `lib/reportsAccess.ts`.
 *
 * `getLeadSplit` (cartão criado, por origem, pessoa e campo; contas em `lib/leadSplit.ts`) e `getLeadOutcome` ("de cada
 * lead que entrou, o que aconteceu") exigem, nesta ordem: env `REPORTS_V2`, `reports:view`, ser gente (a IA tem esse
 * nível por padrão e é recusada), e o módulo Relatórios ligado. Membro restrito pela carteira recebe `null`, como em
 * `convex/metrics.ts`. Não assine: leem os leads do período. Leia ao abrir e no Atualizar.
 *
 * Conta por execução contra METADE dos tetos do Convex (16 mil docs, 8 MiB), com lead e número de 2 KiB SUPOSTOS:
 *  - divisão: 3.001 leads (5,9 MiB) + membros e números 402 (0,6) + origens 201 + contatos fora do comercial 1.001 (1,0,
 *    a 1 KiB) = ~4.600 docs, ~7,6 MiB; acima de ~2,1 KiB por lead passa da metade, e de ~5 KiB o Convex recusa: meça com
 *    `opsTeam:internalMeasureLeadSize` (`scope: "all"`) e baixe `SPLIT_LEADS_CAP`;
 *  - divisão por `metricsDaily`: até 3.001 linhas (~1 MiB) + 17 de `readMeasuredSince`;
 *  - desfecho: 2.001 leads (3,9 MiB); com `compare`, 2 × 1.501 (5,9 MiB); mais os mesmos 1.001 contatos.
 * Só conta contato comercial (`isBusinessLead`, a regra da Central): fora hóspede, fornecedor, agência e lead de contato "não
 * é cliente". Mais de `OFF_BUSINESS_CONTACTS_CAP` contatos desses acende `truncated`.
 * Corte: ficam os leads mais recentes do período e `truncated` avisa. Nas medidas de leads CRIADOS os importados nem são
 * lidos. Nas de leads FECHADOS (vendas, valor, perdidos) o importado direto numa etapa final sai DEPOIS da leitura e
 * gasta o teto, como o arquivado sem fechamento em todas.
 *
 * ORÇAMENTO DE BYTES (`lib/readBudget.ts`), acima dos tetos de quantidade: cada execução soma o tamanho estimado do que lê e
 * para em 8 MiB. Membros, números, origens, contatos e contadores vêm primeiro; os leads ficam com o resto, dividido pelas
 * leituras de lead que faltam. Lead gordo corta mais cedo, com o mesmo `truncated`; a consulta não cai por tamanho.
 *
 * `getLeadSplits` é a leitura EM LOTE dos cartões: os leads criados e os fechados de cada período são lidos uma vez e os N
 * recortes saem em memória, pelo MESMO código de `getLeadSplit` (`runSplits`); o número de cada um é o da consulta
 * individual (`reportsBatch.test.ts`). Recusa de um pedido (combinação inválida, sem acesso à equipe) volta só nele.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { chargeDocs, newReadBudget, remainingBytes, subBudget, takeWithinBudget, type ReadBudget } from "./lib/readBudget";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAuth, requirePermission } from "./lib/auth";
import { isBusinessLead } from "./lib/contactRelation";
import { countsForMetric, isLeadMetric, matchesFilters, readsCreated, splitLeads, splitRollup, type LeadMetric, type RollupMetric, type SplitGroup } from "./lib/leadSplit";
import { loadMemberScope } from "./lib/memberScopeDb";
import type { MetricKey } from "./lib/metricsCatalog";
import { safeMetricsTimezone, utcDaysForLocalRange } from "./lib/metricsRead";
import { metricsRollupEnabled, readMeasuredSince, readMetricRows } from "./lib/metricsRollup";
import { assertReportsModule, reportsV2Enabled, resolveReportsAccess } from "./lib/reportsAccess";
import { MEMBER_REPORT_FORBIDDEN, assertCanSeeMember, teamReportAccess, type TeamReportAccess } from "./lib/teamCredit";
import { countsInReports, leadState, previousPeriod, resolvePeriod, type PeriodRange } from "./lib/teamPeriod";
import { currencyTotalValidator, replyBucketValidator } from "./lib/teamPeriodReturns";
import { SNAPSHOT_NOW_INVALID, isValidSnapshotNow } from "./lib/teamSnapshot";
import { cut, loadOffBusinessIds, loadPeople } from "./lib/teamSnapshotDb";
import { CUSTOM_CARD_ID, cardViews, isValidCardConfig, widgetNeedsTeamAccess, type CardMetric, type CardSplit } from "./lib/widgetCatalog";

export const REPORTS_DISABLED = "Os relatórios ainda não estão ligados nesta conta.";
export const REPORTS_FORBIDDEN = "Você não tem acesso aos relatórios.";
export const AS_OF_INVALID = "Instante de comparação inválido.";
export const SPLIT_LEADS_CAP = 3000;
export const OUTCOME_LEADS_CAP = 2000;
/** Por período, com `compare` (os dois na mesma execução). */
export const OUTCOME_COMPARE_LEADS_CAP = 1500;
const SPLIT_ROLLUP_ROWS = 3000;
export const SOURCES_CAP = 200;
export const OFF_BUSINESS_CONTACTS_CAP = 1000;
/** Recortes por chamada de `getLeadSplits`. */
export const SPLIT_BATCH_MAX = 24;
export const SPLIT_BATCH_TOO_BIG = "Recortes demais numa leitura só.";
/** Tamanho suposto de uma linha de `metricsDaily`, só para limitar a leitura pelo que resta do orçamento. */
const ROLLUP_ROW_BYTES = 512;

export const getAccess = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    enabled: v.boolean(),
    access: v.union(v.literal("team"), v.literal("self"), v.literal("none")),
    canSeeTeam: v.boolean(),
    reports: v.union(v.literal("on"), v.literal("can_enable"), v.literal("needs_plan"), v.literal("hidden")),
    upgradeTo: v.optional(v.string()),
    memberId: v.id("teamMembers"),
    cohortNote: v.optional(v.boolean()),
  }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    return await resolveReportsAccess(ctx, { organizationId: args.organizationId, actorMemberId: member._id, member });
  },
});

// ── Entrada ─────────────────────────────────────────────────────────────────

const PERIOD_ARGS = {
  organizationId: v.id("organizations"),
  /** Dias LOCAIS da conta (AAAA-MM-DD), inclusive; no máximo 92. */
  fromDay: v.string(),
  toDay: v.string(),
  /** Horário atual do cliente, minuto cheio. */
  now: v.number(),
};

async function enterReports(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; now: number },
): Promise<{ me: Doc<"teamMembers">; access: Exclude<TeamReportAccess, "none"> }> {
  if (!reportsV2Enabled(args.organizationId)) throw new ConvexError(REPORTS_DISABLED);
  if (!isValidSnapshotNow(args.now)) throw new ConvexError(SNAPSHOT_NOW_INVALID);
  const me = await requirePermission(ctx, args.organizationId, "reports", "view");
  const access = teamReportAccess(me);
  if (access === "none") throw new ConvexError(REPORTS_FORBIDDEN);
  await assertReportsModule(ctx, args.organizationId);
  return { me, access };
}

async function loadRange(ctx: QueryCtx, args: { organizationId: Id<"organizations">; fromDay: string; toDay: string }) {
  const org = await ctx.db.get(args.organizationId);
  const timeZone = safeMetricsTimezone(org?.settings.timezone);
  return { range: resolvePeriod(args.fromDay, args.toDay, timeZone), timeZone };
}

async function assertBoard(ctx: QueryCtx, organizationId: Id<"organizations">, boardId: Id<"boards"> | undefined) {
  if (boardId && (await ctx.db.get(boardId))?.organizationId !== organizationId) throw new ConvexError("Funil não encontrado.");
}

/** Criados no período, sem os importados (nem lidos: uma importação grande não gasta o teto). */
async function loadCreated(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  { start, end }: { start: number; end: number },
  cap: number,
  budget: ReadBudget,
) {
  return await takeWithinBudget(
    budget,
    ctx.db
      .query("leads")
      .withIndex("by_organization_and_imported_and_created", (q) =>
        q.eq("organizationId", organizationId).eq("importedAt", undefined).gte("createdAt", start).lt("createdAt", end),
      )
      .order("desc"),
    cap,
  );
}

/** Fechados no período, dos mais recentes para os mais antigos. */
async function loadClosed(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  { start, end }: { start: number; end: number },
  cap: number,
  budget: ReadBudget,
) {
  return await takeWithinBudget(
    budget,
    ctx.db
      .query("leads")
      .withIndex("by_organization_and_closed", (q) => q.eq("organizationId", organizationId).gte("closedAt", start).lt("closedAt", end))
      .order("desc"),
    cap,
  );
}

// ── Divisão ─────────────────────────────────────────────────────────────────

const metricValidator = v.union(
  v.literal("new_leads"),
  v.literal("sales"),
  v.literal("sales_value"),
  v.literal("sales_conversion"),
  v.literal("lost_leads"),
  v.literal("response_time"),
  v.literal("inbound_messages"),
  v.literal("ai_help_requests"),
);
const splitValidator = v.union(v.literal("total"), v.literal("day"), v.literal("member"), v.literal("source"), v.literal("custom_field"));

/** Exportados para o teste de paridade (o `convex-test` não valida `returns`). */
const groupValidator = v.object({
  key: v.string(),
  kind: v.union(
    v.literal("total"),
    v.literal("day"),
    v.literal("person"),
    v.literal("removed"),
    v.literal("shared"),
    v.literal("none"),
    v.literal("source"),
    v.literal("option"),
    v.literal("other"),
    v.literal("empty"),
    v.literal("band"),
  ),
  label: v.union(v.string(), v.null()),
  count: v.number(),
  base: v.union(v.number(), v.null()),
  values: v.array(currencyTotalValidator),
});
export const leadSplitReturns = v.union(
  v.null(),
  v.object({
    metric: metricValidator,
    splitBy: splitValidator,
    fromDay: v.string(),
    toDay: v.string(),
    total: groupValidator,
    /** Vazio com `splitBy: "total"`, menos no tempo de resposta, que traz as 7 faixas. */
    groups: v.array(groupValidator),
    /** Só em `response_time`: a faixa do caso do meio. */
    medianBucket: v.union(replyBucketValidator, v.null()),
    /** `false` = a coleta de mensagens e repasses está desligada para a conta: mostre "não medido", não 0. */
    measured: v.boolean(),
    /**
     * Só nas medidas que dependem de coleta (tempo de resposta, mensagens, pedidos da IA): dia LOCAL desde o qual a conta as
     * mede. `null` = coleta desligada ou sem dado ainda. Período que começa antes dele não tem zero, tem falta de medida.
     */
    measuredSince: v.optional(v.union(v.string(), v.null())),
    /** Só nas mesmas medidas e com `asOf`: `true` = o número tem dias inteiros e vai além de `asOf`. */
    wholeDays: v.optional(v.boolean()),
    truncated: v.boolean(),
  }),
);
const toGroup = (g: SplitGroup) => ({
  key: g.key, kind: g.kind, label: g.label, count: g.count, base: g.base,
  values: g.values.map((x) => ({ currency: x.currency, total: x.total })),
});

const ROLLUP_SOURCE: Record<RollupMetric, MetricKey> = {
  response_time: "reply_time",
  inbound_messages: "messages_in",
  ai_help_requests: "handoffs",
};

/** Campo de SELEÇÃO de lead cadastrado na conta. Contato e lead podem ter a mesma chave; sem entidade = lead. */
async function loadSelectField(ctx: QueryCtx, organizationId: Id<"organizations">, fieldKey: string) {
  const defs = await ctx.db
    .query("fieldDefinitions")
    .withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", fieldKey))
    .take(20);
  const def = defs.find((d) => d.entityType !== "contact");
  if (!def) throw new ConvexError("Campo personalizado não encontrado.");
  if (def.type !== "select") throw new ConvexError("Só dá para dividir por campo de seleção.");
  return { key: def.key, options: def.options ?? [] };
}

const FILTER_ARGS = {
  boardId: v.optional(v.id("boards")),
  /** O próprio, ou qualquer pessoa da conta para quem vê a equipe. */
  memberId: v.optional(v.id("teamMembers")),
  sourceId: v.optional(v.id("leadSources")),
};
const SPLIT_ARGS = {
  metric: metricValidator,
  splitBy: splitValidator,
  /** Obrigatório em `splitBy: "custom_field"`, proibido fora dele. */
  fieldKey: v.optional(v.string()),
  /**
   * "No mesmo ponto", em ms: contatos novos = criados até ali; conversão = criados até ali, e ganho só se fechou até ali;
   * vendas, valor e perdidos = fechados até ali. Os grupos por dia continuam no período inteiro, zerados depois dele. Nas
   * medidas de coleta não corta nada: veja `wholeDays`.
   */
  asOf: v.optional(v.number()),
};

type SplitResult = Infer<typeof leadSplitReturns>;
type SplitRequest = { fromDay: string; toDay: string; metric: CardMetric; splitBy: CardSplit; fieldKey?: string; asOf?: number };
type SplitFilters = { boardId?: Id<"boards">; memberId?: Id<"teamMembers">; sourceId?: Id<"leadSources"> };
type SplitOutcome = { ok: true; data: SplitResult } | { ok: false; error: string };
type SplitHead = { metric: CardMetric; splitBy: CardSplit; fromDay: string; toDay: string };
type SelectField = { key: string; options: readonly string[] };
type RollupPlan = { kind: "rollup"; head: SplitHead; metric: RollupMetric; splitBy: CardSplit; range: PeriodRange; asOf: number | null; fromDay: string; toDay: string };
type LeadPlan = {
  kind: "leads";
  head: SplitHead;
  metric: LeadMetric;
  splitBy: CardSplit;
  range: PeriodRange;
  asOf: number | null;
  /** Fim (exclusivo) do que este recorte lê: o do período ou o `asOf`. */
  end: number;
  field: SelectField | null;
};
type LeadRead = { rows: Doc<"leads">[]; truncated: boolean };

/** Uma vez por execução, também quando falha: quem pedir de novo recebe a mesma recusa. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load());
}

/** A recusa de UM recorte (texto para a pessoa) não derruba os outros do lote. */
async function attempt<T>(run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") return { ok: false, error: error.data };
    throw error;
  }
}

const NO_PEOPLE = { members: [], channelOwners: new Map<Id<"channelConfigs">, readonly Id<"teamMembers">[]>(), truncated: false };
const leadReadKey = (plan: LeadPlan) => `${readsCreated(plan.metric) ? "created" : "closed"}:${plan.range.start}`;

/**
 * Os recortes pedidos, na ordem. Cada leitura acontece UMA vez por execução: membros e números, origens, contatos fora
 * do comercial, as linhas de cada contador e, por período, os leads criados e os fechados (até o maior fim pedido; cada
 * recorte fica com os de antes do SEU fim). Quem chama já passou por `enterReports`.
 */
async function runSplits(
  ctx: QueryCtx,
  { me, access }: { me: Doc<"teamMembers">; access: Exclude<TeamReportAccess, "none"> },
  /** `seesAll` = a carteira de quem lê (`loadMemberScope`, lida pela consulta) alcança a conta toda. */
  args: { organizationId: Id<"organizations">; seesAll: boolean } & SplitFilters,
  requests: readonly SplitRequest[],
): Promise<SplitOutcome[]> {
  const { organizationId, boardId, memberId, sourceId } = args;
  const budget = newReadBudget();
  const timeZoneOf = once(async () => safeMetricsTimezone((await ctx.db.get(organizationId))?.settings.timezone));
  const checkFilters = once(async () => {
    await assertBoard(ctx, organizationId, boardId);
    if (sourceId && (await ctx.db.get(sourceId))?.organizationId !== organizationId) throw new ConvexError("Origem não encontrada.");
    if (memberId && (await ctx.db.get(memberId))?.organizationId !== organizationId) {
      throw new ConvexError("Pessoa não encontrada nesta organização.");
    }
  });
  const fields = new Map<string, () => Promise<SelectField>>();
  const fieldOf = (key: string) => {
    if (!fields.has(key)) fields.set(key, once(() => loadSelectField(ctx, organizationId, key)));
    return fields.get(key)!();
  };

  const plan = async (request: SplitRequest): Promise<RollupPlan | LeadPlan | SplitOutcome> => {
    const { metric, splitBy, fieldKey } = request;
    if (request.asOf !== undefined && !Number.isFinite(request.asOf)) throw new ConvexError(AS_OF_INVALID);
    const asOf = request.asOf ?? null;
    const config = { metric, splitBy, period: "page", view: cardViews(metric, splitBy)[0], ...(fieldKey === undefined ? {} : { fieldKey }) };
    if (!isValidCardConfig(config)) throw new ConvexError("Combinação de medida e divisão inválida.");
    if (widgetNeedsTeamAccess(CUSTOM_CARD_ID, config) && access !== "team") throw new ConvexError(MEMBER_REPORT_FORBIDDEN);
    if (memberId) assertCanSeeMember(access, me, memberId);
    if (!args.seesAll) return { ok: true, data: null };

    const range = resolvePeriod(request.fromDay, request.toDay, await timeZoneOf());
    const head = { metric, splitBy, fromDay: range.fromDay, toDay: range.toDay };
    if (!isLeadMetric(metric)) {
      if (boardId || memberId || sourceId) throw new ConvexError("Filtro ainda não disponível para esta medida.");
      return { kind: "rollup", head, metric, splitBy, range, asOf, fromDay: request.fromDay, toDay: request.toDay };
    }
    await checkFilters();
    const field = splitBy === "custom_field" && fieldKey ? await fieldOf(fieldKey) : null;
    const end = asOf === null ? range.end : Math.max(range.start, Math.min(range.end, asOf + 1));
    return { kind: "leads", head, metric, splitBy, range, asOf, end, field };
  };
  const plans: (RollupPlan | LeadPlan | SplitOutcome)[] = [];
  for (const request of requests) plans.push(await attempt(() => plan(request)));
  const leadPlans = plans.flatMap((p) => ("kind" in p && p.kind === "leads" ? [p] : []));
  const rollupPlans = plans.flatMap((p) => ("kind" in p && p.kind === "rollup" ? [p] : []));
  const timeZone = leadPlans.length + rollupPlans.length > 0 ? await timeZoneOf() : "UTC";

  // Leituras pequenas primeiro: os leads ficam com o que sobrar.
  const needsPeople = (p: LeadPlan) => p.splitBy === "member" || !!memberId;
  const [people, sources, offBusiness] = await Promise.all([
    leadPlans.some(needsPeople) ? loadPeople(ctx, organizationId, budget) : NO_PEOPLE,
    leadPlans.some((p) => p.splitBy === "source")
      ? takeWithinBudget(budget, ctx.db.query("leadSources").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)), SOURCES_CAP)
      : { rows: [], truncated: false },
    leadPlans.length > 0 ? loadOffBusinessIds(ctx, organizationId, OFF_BUSINESS_CONTACTS_CAP, budget) : { ids: new Set<string>(), truncated: false },
  ]);

  const rollups = new Map<string, { rows: Doc<"metricsDaily">[]; truncated: boolean }>();
  const measured = new Map<MetricKey, string | null>();
  for (const p of rollupPlans) {
    const source = ROLLUP_SOURCE[p.metric];
    const days = utcDaysForLocalRange(p.range.fromDay, p.range.toDay, timeZone);
    const key = `${source}:${days[0]}:${days[days.length - 1]}`;
    if (!rollups.has(key)) {
      const cap = Math.max(0, Math.min(SPLIT_ROLLUP_ROWS, Math.floor(remainingBytes(budget) / ROLLUP_ROW_BYTES) - 1));
      const read = await readMetricRows(ctx, { organizationId, metric: source, fromDay: days[0], toDay: days[days.length - 1], limit: cap + 1 });
      chargeDocs(budget, read);
      rollups.set(key, cut(read, cap));
    }
    if (!measured.has(source)) measured.set(source, await readMeasuredSince(ctx, { organizationId, metrics: [source], timeZone }));
  }

  // Um intervalo por (criados ou fechados, início do período), até o maior fim pedido.
  const spans = new Map<string, { created: boolean; start: number; end: number }>();
  for (const p of leadPlans) {
    const span = spans.get(leadReadKey(p));
    if (span) span.end = Math.max(span.end, p.end);
    else spans.set(leadReadKey(p), { created: readsCreated(p.metric), start: p.range.start, end: p.end });
  }
  const leadReads = new Map<string, LeadRead>();
  let left = spans.size;
  for (const [key, span] of spans) {
    const share = subBudget(budget, Math.floor(remainingBytes(budget) / left--));
    leadReads.set(key, await (span.created ? loadCreated : loadClosed)(ctx, organizationId, span, SPLIT_LEADS_CAP, share));
  }

  const sourceNames = new Map(sources.rows.map((s) => [s._id as string, s.name]));
  return plans.map((p): SplitOutcome => {
    if (!("kind" in p)) return p;
    if (p.kind === "rollup") {
      const source = ROLLUP_SOURCE[p.metric];
      const days = utcDaysForLocalRange(p.range.fromDay, p.range.toDay, timeZone);
      const rows = rollups.get(`${source}:${days[0]}:${days[days.length - 1]}`)!;
      const split = splitRollup(rows.rows, { metric: p.metric, splitBy: p.splitBy, range: p.range, timeZone });
      return {
        ok: true,
        data: {
          ...p.head,
          total: toGroup(split.total),
          groups: split.groups.map(toGroup),
          medianBucket: split.medianBucket,
          measured: metricsRollupEnabled(organizationId),
          measuredSince: measured.get(source) ?? null,
          ...(p.asOf === null ? {} : { wholeDays: p.range.end > p.asOf + 1 }),
          truncated: rows.truncated,
        },
      };
    }
    const read = leadReads.get(leadReadKey(p))!;
    const at = readsCreated(p.metric) ? (lead: Doc<"leads">) => lead.createdAt : (lead: Doc<"leads">) => lead.closedAt ?? Infinity;
    const who = needsPeople(p) ? people : NO_PEOPLE;
    const counted = { asOf: p.asOf, offBusiness: offBusiness.ids };
    const split = splitLeads(
      read.rows.filter(
        (lead) => at(lead) < p.end && countsForMetric(lead, p.metric, counted) && matchesFilters(lead, { boardId, sourceId, memberId }, who),
      ),
      {
        metric: p.metric,
        splitBy: p.splitBy,
        range: p.range,
        asOf: p.asOf,
        timeZone,
        members: who.members,
        channelOwners: who.channelOwners,
        sources: p.splitBy === "source" ? sourceNames : new Map<string, string>(),
        field: p.field,
      },
    );
    return {
      ok: true,
      data: {
        ...p.head,
        total: toGroup(split.total),
        groups: split.groups.map(toGroup),
        medianBucket: null,
        measured: true,
        truncated: read.truncated || who.truncated || (p.splitBy === "source" && sources.truncated) || offBusiness.truncated,
      },
    };
  });
}

/** Uma medida do catálogo, dividida. `null` = membro restrito pela carteira. */
export const getLeadSplit = query({
  args: { ...PERIOD_ARGS, ...SPLIT_ARGS, ...FILTER_ARGS },
  returns: leadSplitReturns,
  handler: async (ctx, args): Promise<SplitResult> => {
    const entry = await enterReports(ctx, args);
    const { fromDay, toDay, metric, splitBy, fieldKey, asOf } = args;
    const seesAll = (await loadMemberScope(ctx, entry.me)).all;
    const [outcome] = await runSplits(ctx, entry, { ...args, seesAll }, [{ fromDay, toDay, metric, splitBy, fieldKey, asOf }]);
    if (!outcome.ok) throw new ConvexError(outcome.error);
    return outcome.data;
  },
});

export const leadSplitsReturns = v.array(
  v.union(v.object({ ok: v.literal(true), data: leadSplitReturns }), v.object({ ok: v.literal(false), error: v.string() })),
);

/**
 * Vários recortes de `getLeadSplit` numa execução só, com os mesmos filtros: os cartões de uma página pedem juntos e os
 * leads do período são lidos uma vez. Um item por pedido, na ordem: `data` é o que `getLeadSplit` devolveria; `error`, a
 * recusa que ele lançaria. Env, permissão e módulo valem para o lote inteiro, antes de qualquer leitura.
 */
export const getLeadSplits = query({
  args: {
    organizationId: v.id("organizations"),
    /** Horário atual do cliente, minuto cheio. */
    now: v.number(),
    ...FILTER_ARGS,
    requests: v.array(v.object({ fromDay: v.string(), toDay: v.string(), ...SPLIT_ARGS })),
  },
  returns: leadSplitsReturns,
  handler: async (ctx, args): Promise<SplitOutcome[]> => {
    const entry = await enterReports(ctx, args);
    if (args.requests.length > SPLIT_BATCH_MAX) throw new ConvexError(SPLIT_BATCH_TOO_BIG);
    const seesAll = (await loadMemberScope(ctx, entry.me)).all;
    return await runSplits(ctx, entry, { ...args, seesAll }, args.requests);
  },
});

// ── Desfecho ────────────────────────────────────────────────────────────────

const outcomeValidator = v.object({
  fromDay: v.string(),
  toDay: v.string(),
  /** `won` + `lost` + `open`. */
  total: v.number(),
  won: v.number(),
  lost: v.number(),
  open: v.number(),
  truncated: v.boolean(),
});
export const leadOutcomeReturns = v.union(
  v.null(),
  v.object({
    current: outcomeValidator,
    /** No mesmo ponto: só vale quem entrou e o que fechou até `asOf`. `null` sem `compare: true`. */
    previous: v.union(outcomeValidator.extend({ asOf: v.number() }), v.null()),
  }),
);

/** De cada lead CRIADO no período (sem os importados e sem contato não comercial), o que aconteceu. `null` = membro restrito pela carteira. */
export const getLeadOutcome = query({
  args: { ...PERIOD_ARGS, boardId: v.optional(v.id("boards")), compare: v.optional(v.boolean()) },
  returns: leadOutcomeReturns,
  handler: async (ctx, args) => {
    const { organizationId, boardId } = args;
    const { me } = await enterReports(ctx, args);
    if (!(await loadMemberScope(ctx, me)).all) return null;
    const { range, timeZone } = await loadRange(ctx, args);
    await assertBoard(ctx, organizationId, boardId);

    const cap = args.compare ? OUTCOME_COMPARE_LEADS_CAP : OUTCOME_LEADS_CAP;
    const budget = newReadBudget();
    const offBusiness = await loadOffBusinessIds(ctx, organizationId, OFF_BUSINESS_CONTACTS_CAP, budget);
    // Um período por vez: cada um fica com a sua parte dos bytes que restam.
    let periodsLeft = args.compare ? 2 : 1;
    const outcome = async (period: { fromDay: string; toDay: string; start: number; end: number }, asOf: number | null) => {
      const share = subBudget(budget, Math.floor(remainingBytes(budget) / periodsLeft--));
      const { rows, truncated } = await loadCreated(ctx, organizationId, period, cap, share);
      const count = { won: 0, lost: 0, open: 0 };
      for (const lead of rows) {
        if ((boardId && lead.boardId !== boardId) || lead.importedAt !== undefined || !countsInReports(lead, asOf)) continue;
        if (!isBusinessLead(lead, offBusiness.ids)) continue;
        count[leadState(lead, asOf)]++;
      }
      const { won, lost, open } = count;
      return { fromDay: period.fromDay, toDay: period.toDay, total: won + lost + open, won, lost, open, truncated: truncated || offBusiness.truncated };
    };
    const previous = args.compare ? previousPeriod(range, args.now, timeZone) : null;
    const current = await outcome(range, null);
    const before = previous && { ...(await outcome({ ...previous.range, end: previous.entryEnd }, previous.asOf)), asOf: previous.asOf };
    return { current, previous: before };
  },
});
