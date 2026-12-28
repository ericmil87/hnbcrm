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
 */
import { ConvexError, v, type Infer } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAuth, requirePermission } from "./lib/auth";
import { isBusinessLead } from "./lib/contactRelation";
import { loadNonCustomerContacts } from "./lib/contactRelationGuard";
import { countsForMetric, isLeadMetric, matchesFilters, readsCreated, splitLeads, splitRollup, type RollupMetric, type SplitGroup } from "./lib/leadSplit";
import { loadMemberScope } from "./lib/memberScopeDb";
import type { MetricKey } from "./lib/metricsCatalog";
import { safeMetricsTimezone, utcDaysForLocalRange } from "./lib/metricsRead";
import { metricsRollupEnabled, readMeasuredSince, readMetricRows } from "./lib/metricsRollup";
import { assertReportsModule, reportsV2Enabled, resolveReportsAccess } from "./lib/reportsAccess";
import { MEMBER_REPORT_FORBIDDEN, assertCanSeeMember, teamReportAccess, type TeamReportAccess } from "./lib/teamCredit";
import { countsInReports, leadState, previousPeriod, resolvePeriod } from "./lib/teamPeriod";
import { currencyTotalValidator, replyBucketValidator } from "./lib/teamPeriodReturns";
import { SNAPSHOT_NOW_INVALID, isValidSnapshotNow } from "./lib/teamSnapshot";
import { cut, loadPeople } from "./lib/teamSnapshotDb";
import { CUSTOM_CARD_ID, cardViews, isValidCardConfig, widgetNeedsTeamAccess } from "./lib/widgetCatalog";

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

export const getAccess = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    enabled: v.boolean(),
    access: v.union(v.literal("team"), v.literal("self"), v.literal("none")),
    canSeeTeam: v.boolean(),
    reports: v.union(v.literal("on"), v.literal("can_enable"), v.literal("needs_plan"), v.literal("hidden")),
    upgradeTo: v.optional(v.string()),
    memberId: v.id("teamMembers"),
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
async function loadCreated(ctx: QueryCtx, organizationId: Id<"organizations">, { start, end }: { start: number; end: number }, cap: number) {
  const rows = await ctx.db
    .query("leads")
    .withIndex("by_organization_and_imported_and_created", (q) =>
      q.eq("organizationId", organizationId).eq("importedAt", undefined).gte("createdAt", start).lt("createdAt", end),
    )
    .order("desc")
    .take(cap + 1);
  return cut(rows, cap);
}

async function loadOffBusiness(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const { contacts, truncated } = await loadNonCustomerContacts(ctx.db, organizationId, OFF_BUSINESS_CONTACTS_CAP);
  return { ids: new Set<string>(contacts.map((c) => c._id)), truncated };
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

/** Uma medida do catálogo, dividida. `null` = membro restrito pela carteira. */
export const getLeadSplit = query({
  args: {
    ...PERIOD_ARGS,
    metric: metricValidator,
    splitBy: splitValidator,
    /** Obrigatório em `splitBy: "custom_field"`, proibido fora dele. */
    fieldKey: v.optional(v.string()),
    boardId: v.optional(v.id("boards")),
    /** O próprio, ou qualquer pessoa da conta para quem vê a equipe. */
    memberId: v.optional(v.id("teamMembers")),
    sourceId: v.optional(v.id("leadSources")),
    /**
     * "No mesmo ponto", em ms: contatos novos = criados até ali; conversão = criados até ali, e ganho só se fechou até ali;
     * vendas, valor e perdidos = fechados até ali. Os grupos por dia continuam no período inteiro, zerados depois dele. Nas
     * medidas de coleta não corta nada: veja `wholeDays`.
     */
    asOf: v.optional(v.number()),
  },
  returns: leadSplitReturns,
  // Tipo declarado: sem ele, os campos opcionais só existiriam num dos ramos e a tela não os enxergaria.
  handler: async (ctx, args): Promise<Infer<typeof leadSplitReturns>> => {
    const { organizationId, metric, splitBy, fieldKey, boardId, memberId, sourceId } = args;
    const { me, access } = await enterReports(ctx, args);
    if (args.asOf !== undefined && !Number.isFinite(args.asOf)) throw new ConvexError(AS_OF_INVALID);
    const asOf = args.asOf ?? null;
    const config = { metric, splitBy, period: "page", view: cardViews(metric, splitBy)[0], ...(fieldKey === undefined ? {} : { fieldKey }) };
    if (!isValidCardConfig(config)) throw new ConvexError("Combinação de medida e divisão inválida.");
    if (widgetNeedsTeamAccess(CUSTOM_CARD_ID, config) && access !== "team") throw new ConvexError(MEMBER_REPORT_FORBIDDEN);
    if (memberId) assertCanSeeMember(access, me, memberId);
    if (!(await loadMemberScope(ctx, me)).all) return null;

    const { range, timeZone } = await loadRange(ctx, args);
    const head = { metric, splitBy, fromDay: range.fromDay, toDay: range.toDay };

    if (!isLeadMetric(metric)) {
      if (boardId || memberId || sourceId) throw new ConvexError("Filtro ainda não disponível para esta medida.");
      const days = utcDaysForLocalRange(range.fromDay, range.toDay, timeZone);
      const source = ROLLUP_SOURCE[metric];
      const [read, measuredSince] = await Promise.all([
        readMetricRows(ctx, { organizationId, metric: source, fromDay: days[0], toDay: days[days.length - 1], limit: SPLIT_ROLLUP_ROWS + 1 }),
        readMeasuredSince(ctx, { organizationId, metrics: [source], timeZone }),
      ]);
      const rows = cut(read, SPLIT_ROLLUP_ROWS);
      const split = splitRollup(rows.rows, { metric, splitBy, range, timeZone });
      return {
        ...head,
        total: toGroup(split.total),
        groups: split.groups.map(toGroup),
        medianBucket: split.medianBucket,
        measured: metricsRollupEnabled(organizationId),
        measuredSince,
        ...(asOf === null ? {} : { wholeDays: range.end > asOf + 1 }),
        truncated: rows.truncated,
      };
    }

    await assertBoard(ctx, organizationId, boardId);
    if (sourceId && (await ctx.db.get(sourceId))?.organizationId !== organizationId) throw new ConvexError("Origem não encontrada.");
    if (memberId && (await ctx.db.get(memberId))?.organizationId !== organizationId) {
      throw new ConvexError("Pessoa não encontrada nesta organização.");
    }
    const field = splitBy === "custom_field" && fieldKey ? await loadSelectField(ctx, organizationId, fieldKey) : null;

    const { start } = range;
    const end = asOf === null ? range.end : Math.max(start, Math.min(range.end, asOf + 1));
    const [leads, people, sources, offBusiness] = await Promise.all([
      readsCreated(metric)
        ? loadCreated(ctx, organizationId, { start, end }, SPLIT_LEADS_CAP)
        : ctx.db
            .query("leads")
            .withIndex("by_organization_and_closed", (q) =>
              q.eq("organizationId", organizationId).gte("closedAt", start).lt("closedAt", end),
            )
            .order("desc")
            .take(SPLIT_LEADS_CAP + 1)
            .then((rows) => cut(rows, SPLIT_LEADS_CAP)),
      splitBy === "member" || memberId
        ? loadPeople(ctx, organizationId)
        : { members: [], channelOwners: new Map<Id<"channelConfigs">, readonly Id<"teamMembers">[]>(), truncated: false },
      splitBy === "source"
        ? ctx.db
            .query("leadSources")
            .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
            .take(SOURCES_CAP + 1)
            .then((rows) => cut(rows, SOURCES_CAP))
        : { rows: [], truncated: false },
      loadOffBusiness(ctx, organizationId),
    ]);
    const counted = { asOf, offBusiness: offBusiness.ids };
    const split = splitLeads(
      leads.rows.filter((lead) => countsForMetric(lead, metric, counted) && matchesFilters(lead, { boardId, sourceId, memberId }, people)),
      {
        metric,
        splitBy,
        range,
        asOf,
        timeZone,
        members: people.members,
        channelOwners: people.channelOwners,
        sources: new Map(sources.rows.map((s) => [s._id, s.name])),
        field,
      },
    );
    return {
      ...head,
      total: toGroup(split.total),
      groups: split.groups.map(toGroup),
      medianBucket: null,
      measured: true,
      truncated: leads.truncated || people.truncated || sources.truncated || offBusiness.truncated,
    };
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
    const offBusiness = await loadOffBusiness(ctx, organizationId);
    const outcome = async (period: { fromDay: string; toDay: string; start: number; end: number }, asOf: number | null) => {
      const { rows, truncated } = await loadCreated(ctx, organizationId, period, cap);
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
    const [current, before] = await Promise.all([
      outcome(range, null),
      previous && outcome({ ...previous.range, end: previous.entryEnd }, previous.asOf).then((o) => ({ ...o, asOf: previous.asOf })),
    ]);
    return { current, previous: before };
  },
});
