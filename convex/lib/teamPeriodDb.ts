/**
 * Equipe no período: os carregadores (com `ctx`) de `lib/teamPeriod.ts`. Quem chama já conferiu o acesso.
 *
 * Conta por execução contra METADE dos tetos do Convex (16 mil docs, 8 MiB, 2.048 faixas), com o período anterior
 * junto. Tamanhos ASSUMIDOS: lead e número 2 KiB, membro 1 KiB, atribuição 0,33 KiB, linha do rollup 0,4 KiB.
 *  - atribuições 2 × 3.001 (1,9 MiB) + rollup 2 × 3.001 (2,3; 92 dias × 30 chaves) + membros e números 402 (0,6);
 *  - leads: `LEADS_BUDGET` = 1.500 ao todo (2,9 MiB).
 * Total: ~13.900 docs, ~7,8 MiB, até ~1.500 faixas com todos os tetos batidos. Todo corte aparece em `truncated`;
 * nas listas (sem o anterior nem o rollup) somam-se 200 leads e 200 contatos da página, os até 15 docs (15 faixas) de `loadMeasuredSince` e, só para o leitor restrito pela
 * carteira, até 10 conversas por lead da página que já não é dele. O tamanho real do lead sai de
 * `opsTeam:internalMeasureLeadSize` com `scope: "closed"`: acima de ~4 KiB, baixe `LEADS_BUDGET`.
 *
 * Ordem da cota de leads, a MESMA na linha e na lista (por isso linha = lista também com corte): fechados do período,
 * fechados de lá até hoje, os que podem estar esperando (por id, uma faixa cada) e os arquivados desde o início. O
 * período anterior vem por último e nunca muda o atual.
 *
 * O recebido que não aparece em nenhuma leitura está aberto e não arquivado. A garantia é de quem grava: a porta
 * (`lib/leadAssign.ts`) e o backfill (`opsTeamBackfill.ts`) não criam linha para lead já fechado ou arquivado, então o
 * fechamento ou arquivamento vem depois da atribuição, e portanto do início do período. Linha gravada antes de essa regra
 * valer para o arquivado (12/2026, só com a env ligada) contaria como em andamento. Evita ler cada recebido por id. Na ficha de quem recebeu até
 * `MEMBER_LEADS_BY_ID` leads faz-se o contrário, por id, e a coorte e a espera não sofrem corte de lead.
 *
 * ORÇAMENTO DE BYTES (`lib/readBudget.ts`), acima dos tetos de quantidade: cada leitura de atribuições ou de rollup para em
 * `PERIOD_ROWS_BYTES` e os leads, todos juntos e na ordem acima, em `PERIOD_LEADS_BYTES`. As partes são FIXAS (não dependem
 * do que mais a execução leu): por isso a linha e a lista continuam lendo os mesmos leads, também com corte. Lead gordo
 * acende `closures`/`cohort`/`waiting` mais cedo, inclusive na ficha lida por id; a consulta não cai por tamanho.
 * Cada parte é o teto de quantidade no tamanho suposto (`sharedBytes`): documento do tamanho suposto lê o de sempre.
 * Com tudo batido: 2 × 1,0 + 2 × 1,2 + 3,0 + membros e números (~0,6) = ~8 MiB, dentro do alvo de 9.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { assignmentLedgerEnabled } from "./leadAssign";
import { memberRollupEnabled } from "./memberMetrics";
import { getWithinBudget, mib, newReadBudget, sharedBytes, subBudget, takeWithinBudget, type ReadBudget } from "./readBudget";
import { localDayHour } from "./metricsRead";
import {
  PERIOD_SPECIAL_KEYS,
  isReceived,
  maybeWaiting,
  type MemberDaily,
  type PeriodInput,
  type PeriodKey,
  type PeriodRange,
  type PreviousPeriod,
} from "./teamPeriod";
import { loadPeople } from "./teamSnapshotDb";

type ReadCtx = { db: QueryCtx["db"] };
type OrgId = Id<"organizations">;

export const PERIOD_ASSIGNMENTS_CAP = 3000;
export const PERIOD_METRICS_CAP = 3000;
export const LEADS_BUDGET = 1500;
/** Da cota, 200 ficam reservados para o que se lê por id: quem ainda espera ou, na ficha, os recebidos. */
export const CLOSED_LEADS_CAP = 1300;
export const MEMBER_LEADS_BY_ID = 200;
/**
 * Alvo de bytes de uma execução de período: 9 MiB, e não 8, porque com todos os tetos batidos no tamanho suposto a
 * consulta com o período anterior já somava ~7,9 MiB e as partes abaixo têm 2% de folga cada.
 */
export const PERIOD_TARGET_BYTES = mib(9);
export const newPeriodBudget = () => newReadBudget(PERIOD_TARGET_BYTES);
/** Bytes de CADA leitura de atribuições (0,33 KiB supostos) e de rollup (0,4 KiB). */
export const PERIOD_ASSIGNMENTS_BYTES = sharedBytes(PERIOD_ASSIGNMENTS_CAP, 0.33);
export const PERIOD_METRICS_BYTES = sharedBytes(PERIOD_METRICS_CAP, 0.4);
/** Bytes de todos os leads de uma execução, o período anterior incluído (até 8 leituras, cada uma com o seu documento a mais). */
export const PERIOD_LEADS_BYTES = sharedBytes(LEADS_BUDGET + 8, 2);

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

type People = Awaited<ReturnType<typeof loadPeople>>;

/** Membros e números; `member` (a ficha) entra mesmo se ficou fora do teto. */
export async function loadPeriodPeople(
  ctx: ReadCtx,
  organizationId: OrgId,
  member?: Doc<"teamMembers">,
  budget: ReadBudget = newPeriodBudget(),
): Promise<People> {
  const people = await loadPeople(ctx, organizationId, budget);
  if (!member || people.members.some((m) => m._id === member._id)) return people;
  return { ...people, members: [...people.members, member] };
}

/** Atribuições e rollup de UM período, sem ler nenhum lead. `member` = só os dele. Corte: ficam os mais recentes. */
export async function loadPeriodRows(
  ctx: ReadCtx,
  args: {
    organizationId: OrgId;
    range: PeriodRange;
    people: People;
    member?: Doc<"teamMembers">;
    metrics?: boolean;
    assignments?: boolean;
    /** Só no período anterior: o rollup continua com dias inteiros. */
    previous?: PreviousPeriod;
  },
  budget: ReadBudget = newPeriodBudget(),
): Promise<LoadedPeriod> {
  const { organizationId, range, member, people, previous } = args;
  const entryEnd = previous?.entryEnd ?? range.end;
  const none = { rows: [], truncated: false };
  const [assignments, metrics] = await Promise.all([
    args.assignments === false
      ? { ...none, rows: [] as Doc<"leadAssignments">[] }
      : takeWithinBudget(
          subBudget(budget, PERIOD_ASSIGNMENTS_BYTES),
          (member
          ? ctx.db
              .query("leadAssignments")
              .withIndex("by_organization_and_member_and_assigned_at", (q) =>
                q.eq("organizationId", organizationId).eq("memberId", member._id).gte("assignedAt", range.start).lt("assignedAt", entryEnd),
              )
          : ctx.db
              .query("leadAssignments")
              .withIndex("by_organization_and_assigned_at", (q) =>
                q.eq("organizationId", organizationId).gte("assignedAt", range.start).lt("assignedAt", entryEnd),
              )
          ).order("desc"),
          PERIOD_ASSIGNMENTS_CAP,
        ),
    args.metrics === false
      ? { ...none, rows: [] as Doc<"metricsMemberDaily">[] }
      : takeWithinBudget(
          subBudget(budget, PERIOD_METRICS_BYTES),
          (member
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
          ).order("desc"),
          PERIOD_METRICS_CAP,
        ),
  ]);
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
      leads: new Map(),
      measuresWaiting: !previous,
      asOf: previous?.asOf ?? null,
      members: people.members,
      channelOwners: people.channelOwners,
    },
    truncated: {
      assignments: assignments.truncated,
      metrics: metrics.truncated,
      closures: false,
      cohort: assignments.truncated,
      waiting: !previous && assignments.truncated,
      people: people.truncated,
    },
  };
}

/** O que a consulta precisa: a lista de um balde dispensa o resto. `leads: "closures"` = só os fechados do período. */
export type PeriodParts = { metrics: boolean; assignments: boolean; leads: "all" | "closures" | "none" };
const ALL_PARTS: PeriodParts = { metrics: true, assignments: true, leads: "all" };

/** O período (e o anterior, para comparar), da equipe ou, com `member`, da ficha de uma pessoa. */
export async function loadPeriods(
  ctx: ReadCtx,
  args: { organizationId: OrgId; range: PeriodRange; previous?: PreviousPeriod | null; member?: Doc<"teamMembers"> },
  parts: PeriodParts = ALL_PARTS,
  budget: ReadBudget = newPeriodBudget(),
): Promise<{ current: LoadedPeriod; previous: LoadedPeriod | null }> {
  const { organizationId, range, member } = args;
  const people = await loadPeriodPeople(ctx, organizationId, member, budget);
  const rowParts = { organizationId, people, member, metrics: parts.metrics, assignments: parts.assignments };
  const [current, previous] = await Promise.all([
    loadPeriodRows(ctx, { ...rowParts, range }, budget),
    args.previous ? loadPeriodRows(ctx, { ...rowParts, range: args.previous.range, previous: args.previous }, budget) : null,
  ]);

  let left = LEADS_BUDGET;
  const leadBytes = subBudget(budget, PERIOD_LEADS_BYTES);
  const readRange = async (index: "closedAt" | "archivedAt", start: number, end: number | null, max: number) => {
    const cap = Math.max(0, Math.min(max, left));
    const leads = ctx.db.query("leads");
    const page = await takeWithinBudget(
      leadBytes,
      (index === "closedAt"
        ? leads.withIndex("by_organization_and_closed", (q) => {
            const from = q.eq("organizationId", organizationId).gte("closedAt", start);
            return end === null ? from : from.lt("closedAt", end);
          })
        : leads.withIndex("by_organization_and_archived", (q) => {
            const from = q.eq("organizationId", organizationId).gte("archivedAt", start);
            return end === null ? from : from.lt("archivedAt", end);
          })
      ).order("desc"),
      cap,
    );
    left -= page.rows.length;
    return page;
  };

  const fill = async ({ input, truncated }: LoadedPeriod, closedCap: number) => {
    const { start, end } = input.range;
    /** Fim (exclusivo) do que existe para este período; `null` = até hoje. */
    const until = input.asOf === null ? null : Math.max(start, input.asOf + 1);
    const known = new Map<string, Doc<"leads">>();
    const keep = (rows: Iterable<Doc<"leads">>) => {
      for (const lead of rows) known.set(lead._id, lead);
    };
    const inside = await readRange("closedAt", start, until === null ? end : Math.min(end, until), closedCap);
    keep(inside.rows);
    input.closures = inside.rows;
    input.leads = known;
    truncated.closures = inside.truncated;
    if (parts.leads === "closures") return;

    /** `false` = os bytes acabaram antes do último id. */
    const readById = async (ids: readonly string[]): Promise<boolean> => {
      const read = await getWithinBudget(leadBytes, ctx.db, ids.slice(0, left));
      const leads: Map<string, Doc<"leads">> = read.docs;
      left -= leads.size;
      keep(leads.values());
      return !read.truncated;
    };
    const received = new Set<string>(input.assignments.filter(isReceived).map((row) => row.leadId));
    if (member && received.size <= Math.min(MEMBER_LEADS_BY_ID, left)) {
      if (!(await readById([...received]))) {
        truncated.cohort = true;
        if (input.measuresWaiting) truncated.waiting = true;
      }
      return;
    }

    const after = until === null || until > end ? await readRange("closedAt", end, until, closedCap - inside.rows.length) : null;
    keep(after?.rows ?? []);
    if (input.measuresWaiting) {
      const waiting = [...new Set<string>(input.assignments.filter(maybeWaiting).map((row) => row.leadId))];
      if (waiting.length > left) truncated.waiting = true;
      if (!(await readById(waiting))) truncated.waiting = true;
    }
    const archived = await readRange("archivedAt", start, until, left);
    keep(archived.rows);
    if (inside.truncated || after?.truncated || archived.truncated) truncated.cohort = true;
  };
  if (parts.leads !== "none") {
    await fill(current, CLOSED_LEADS_CAP);
    if (previous) await fill(previous, left);
  }
  return { current, previous };
}

/** Toda `via` menos "backfill". Objeto, e não lista, para o tipo cobrar aqui uma `via` nova do schema. */
const LIVE_VIAS: Record<Exclude<Doc<"leadAssignments">["via"], "backfill">, true> = {
  app: true, rest: true, bulk: true, copilot: true, assume: true, handoff: true, handoff_reply: true, return_to_ai: true, undo: true,
  create: true, form: true, start: true, inbound: true,
};

/**
 * Primeiro dia (local) com dado na CONTA, por fonte; `null` = a coleta não gravou nada ou a env dela está desligada para a
 * conta (como `readMeasuredSince`; a fonte desligada nem é lida). A primeira linha ao vivo sai
 * de uma leitura por `via`: antes dela pode haver milhares de linhas do backfill. Ao todo, 15 faixas de no máximo 1 doc.
 */
export async function loadMeasuredSince(
  ctx: ReadCtx,
  organizationId: OrgId,
  timeZone: string,
): Promise<{ assignments: string | null; metrics: string | null; assignmentsLive?: string | null }> {
  const vias = Object.keys(LIVE_VIAS) as (keyof typeof LIVE_VIAS)[];
  const ledger = assignmentLedgerEnabled(organizationId);
  const [assignment, metric, live] = await Promise.all([
    ledger
      ? ctx.db
          .query("leadAssignments")
          .withIndex("by_organization_and_assigned_at", (q) => q.eq("organizationId", organizationId))
          .first()
      : null,
    memberRollupEnabled(organizationId)
      ? ctx.db
          .query("metricsMemberDaily")
          .withIndex("by_organization_and_day_and_member", (q) => q.eq("organizationId", organizationId))
          .first()
      : null,
    Promise.all(
      (ledger ? vias : []).map((via) =>
        ctx.db
          .query("leadAssignments")
          .withIndex("by_organization_and_via_and_assigned_at", (q) => q.eq("organizationId", organizationId).eq("via", via))
          .first(),
      ),
    ),
  ]);
  const dayOf = (at: number) => localDayHour(at, timeZone).day;
  const liveAt = live.flatMap((row) => (row ? [row.assignedAt] : []));
  return {
    assignments: assignment ? dayOf(assignment.assignedAt) : null,
    metrics: metric?.day ?? null,
    assignmentsLive: liveAt.length > 0 ? dayOf(Math.min(...liveAt)) : null,
  };
}
