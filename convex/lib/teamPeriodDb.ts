/**
 * Equipe no período: os carregadores (com `ctx`) de `lib/teamPeriod.ts`. Quem chama já conferiu o acesso.
 *
 * Conta por execução contra METADE dos tetos do Convex (16 mil docs, 8 MiB, 2.048 faixas), com o período anterior
 * junto. Tamanhos ASSUMIDOS: lead e número 2 KiB, membro 1 KiB, atribuição 0,33 KiB, linha do rollup 0,4 KiB.
 *  - atribuições 2 × 3.001 (1,9 MiB) + rollup 2 × 2.001 (1,6) + membros e números 402 (0,6);
 *  - leads: `LEADS_BUDGET` = 2.000 ao todo (3,9 MiB), na ordem: fechados do período, fechados de lá até hoje,
 *    os que podem estar esperando (por id, uma faixa cada) e os fechados do período anterior.
 * Total: ~12.400 docs, ~8 MiB, até ~2.000 faixas com todos os tetos batidos. Todo corte aparece em `truncated`;
 * nas listas (sem o anterior nem o rollup) somam-se 200 leads e 200 contatos da página e, só para o leitor restrito pela
 * carteira, até 10 conversas por lead da página que já não é dele.
 *
 * Fechados saem de `by_organization_and_closed`: o recebido que não aparece ali está aberto (o registro só abre linha
 * para lead aberto, então o fechamento dele é posterior ao início do período). Evita ler cada lead recebido por id.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { batchGet } from "./batchGet";
import { localDayHour } from "./metricsRead";
import {
  PERIOD_SPECIAL_KEYS,
  maybeWaiting,
  type ClosedLead,
  type MemberDaily,
  type PeriodInput,
  type PeriodKey,
  type PeriodRange,
} from "./teamPeriod";
import { cut, loadPeople } from "./teamSnapshotDb";

type ReadCtx = { db: QueryCtx["db"] };
type OrgId = Id<"organizations">;

export const PERIOD_ASSIGNMENTS_CAP = 3000;
export const PERIOD_METRICS_CAP = 2000;
const LEADS_BUDGET = 2000;
/** Dos 2.000, 200 ficam reservados para conferir quem ainda espera. */
export const CLOSED_LEADS_CAP = 1800;

export type PeriodTruncated = {
  assignments: boolean;
  /** Rollup por pessoa: mensagens, tempo de resposta, ganhos e perdidos. */
  metrics: boolean;
  /** Fechados do período: `wonListed`, `lostListed` e motivos de perda. */
  closures: boolean;
  /** Ganhos/perdidos/em andamento dos recebidos. */
  cohort: boolean;
  waiting: boolean;
  /** Mais membros ou números que o teto: o crédito por pessoa pode estar errado. */
  people: boolean;
};
export type LoadedPeriod = { input: PeriodInput; truncated: PeriodTruncated };
type Closed = { rows: ClosedLead[]; truncated: boolean };
const NONE: Closed = { rows: [], truncated: false };

type People = Awaited<ReturnType<typeof loadPeople>>;

/** Membros e números; `member` (a ficha) entra mesmo se ficou fora do teto. */
export async function loadPeriodPeople(ctx: ReadCtx, organizationId: OrgId, member?: Doc<"teamMembers">): Promise<People> {
  const people = await loadPeople(ctx, organizationId);
  if (!member || people.members.some((m) => m._id === member._id)) return people;
  return { ...people, members: [...people.members, member] };
}

/** Atribuições e rollup de UM período, sem ler nenhum lead. `member` = só os dele. Corte: ficam os mais recentes. */
export async function loadPeriodRows(
  ctx: ReadCtx,
  args: { organizationId: OrgId; range: PeriodRange; people: People; member?: Doc<"teamMembers">; metrics?: boolean; assignments?: boolean },
): Promise<LoadedPeriod> {
  const { organizationId, range, member, people } = args;
  const [assignmentRows, metricRows] = await Promise.all([
    args.assignments === false
      ? []
      : (member
          ? ctx.db
              .query("leadAssignments")
              .withIndex("by_organization_and_member_and_assigned_at", (q) =>
                q.eq("organizationId", organizationId).eq("memberId", member._id).gte("assignedAt", range.start).lt("assignedAt", range.end),
              )
          : ctx.db
              .query("leadAssignments")
              .withIndex("by_organization_and_assigned_at", (q) =>
                q.eq("organizationId", organizationId).gte("assignedAt", range.start).lt("assignedAt", range.end),
              )
        )
          .order("desc")
          .take(PERIOD_ASSIGNMENTS_CAP + 1),
    args.metrics === false
      ? []
      : (member
          ? ctx.db
              .query("metricsMemberDaily")
              .withIndex("by_organization_and_member_and_day", (q) =>
                q.eq("organizationId", organizationId).eq("memberKey", member._id).gte("day", range.fromDay).lte("day", range.toDay),
              )
          : ctx.db
              .query("metricsMemberDaily")
              .withIndex("by_organization_and_day_and_member", (q) =>
                q.eq("organizationId", organizationId).gte("day", range.fromDay).lte("day", range.toDay),
              )
        )
          .order("desc")
          .take(PERIOD_METRICS_CAP + 1),
  ]);
  const assignments = cut(assignmentRows, PERIOD_ASSIGNMENTS_CAP);
  const metrics = cut(metricRows, PERIOD_METRICS_CAP);
  const keyOf = (raw: string): PeriodKey | null =>
    PERIOD_SPECIAL_KEYS.find((k) => k === raw) ?? ctx.db.normalizeId("teamMembers", raw);
  return {
    input: {
      range,
      assignments: assignments.rows,
      metrics: metrics.rows.flatMap((row): MemberDaily[] => {
        const memberKey = keyOf(row.memberKey);
        return memberKey ? [{ ...row, memberKey }] : [];
      }),
      closures: [],
      closedLeads: new Map(),
      pending: null,
      asOf: null,
      members: people.members,
      channelOwners: people.channelOwners,
    },
    truncated: {
      assignments: assignments.truncated,
      metrics: metrics.truncated,
      closures: false,
      cohort: assignments.truncated,
      waiting: assignments.truncated,
      people: people.truncated,
    },
  };
}

async function loadClosed(ctx: ReadCtx, organizationId: OrgId, start: number, end: number | null, budget: number): Promise<Closed> {
  const cap = Math.max(0, budget);
  const rows = await ctx.db
    .query("leads")
    .withIndex("by_organization_and_closed", (q) => {
      const from = q.eq("organizationId", organizationId).gte("closedAt", start);
      return end === null ? from : from.lt("closedAt", end);
    })
    .order("desc")
    .take(cap + 1);
  return cut(rows, cap);
}

/** O que a consulta precisa: a lista de um balde dispensa o resto. */
export type PeriodParts = { metrics: boolean; assignments: boolean; closures: boolean; cohort: boolean; waiting: boolean };
const ALL_PARTS: PeriodParts = { metrics: true, assignments: true, closures: true, cohort: true, waiting: true };

/** O período (e o anterior, para comparar), da equipe ou de uma pessoa. */
export async function loadPeriods(
  ctx: ReadCtx,
  args: {
    organizationId: OrgId;
    range: PeriodRange;
    previous?: { range: PeriodRange; asOf: number } | null;
    member?: Doc<"teamMembers">;
  },
  parts: PeriodParts = ALL_PARTS,
): Promise<{ current: LoadedPeriod; previous: LoadedPeriod | null }> {
  const { organizationId, range, member } = args;
  const people = await loadPeriodPeople(ctx, organizationId, member);
  const rowParts = { organizationId, people, member, metrics: parts.metrics, assignments: parts.assignments };
  const [current, previous] = await Promise.all([
    loadPeriodRows(ctx, { ...rowParts, range }),
    args.previous ? loadPeriodRows(ctx, { ...rowParts, range: args.previous.range }) : null,
  ]);

  let left = LEADS_BUDGET;
  let closedLeft = CLOSED_LEADS_CAP;
  const readClosed = async (start: number, end: number | null) => {
    const page = await loadClosed(ctx, organizationId, start, end, Math.min(closedLeft, left));
    closedLeft -= page.rows.length;
    left -= page.rows.length;
    return page;
  };
  const inside = parts.closures || parts.cohort ? await readClosed(range.start, range.end) : NONE;
  const after = parts.cohort ? await readClosed(range.end, null) : NONE;

  if (parts.waiting) {
    const candidates = current.input.assignments.filter(maybeWaiting);
    const leadIds = [...new Set(candidates.map((row) => row.leadId))];
    const leads: Map<string, Doc<"leads">> = await batchGet(ctx.db, leadIds.slice(0, left));
    if (leadIds.length > left) current.truncated.waiting = true;
    left -= leads.size;
    current.input.pending = new Set([...leads.values()].flatMap((l) => l.pendingAssignmentId ?? []));
  }
  const byId = (...pages: Closed[]) => new Map(pages.flatMap((p) => p.rows.map((l) => [l._id as string, l] as const)));
  current.input.closures = inside.rows;
  current.input.closedLeads = byId(inside, after);
  current.truncated.closures = inside.truncated;
  current.truncated.cohort ||= inside.truncated || after.truncated;

  if (previous && args.previous) {
    const before = await readClosed(args.previous.range.start, args.previous.range.end);
    previous.input.closures = before.rows;
    previous.input.closedLeads = byId(before, inside, after);
    previous.input.asOf = args.previous.asOf;
    previous.truncated.closures = before.truncated;
    previous.truncated.cohort ||= before.truncated || inside.truncated || after.truncated;
    previous.truncated.waiting = false;
  }
  return { current, previous };
}

/** Primeiro dia (local) com dado na CONTA, por fonte; `null` = a coleta ainda não gravou nada. */
export async function loadMeasuredSince(
  ctx: ReadCtx,
  organizationId: OrgId,
  timeZone: string,
): Promise<{ assignments: string | null; metrics: string | null }> {
  const [assignment, metric] = await Promise.all([
    ctx.db
      .query("leadAssignments")
      .withIndex("by_organization_and_assigned_at", (q) => q.eq("organizationId", organizationId))
      .first(),
    ctx.db
      .query("metricsMemberDaily")
      .withIndex("by_organization_and_day_and_member", (q) => q.eq("organizationId", organizationId))
      .first(),
  ]);
  return { assignments: assignment ? localDayHour(assignment.assignedAt, timeZone).day : null, metrics: metric?.day ?? null };
}
