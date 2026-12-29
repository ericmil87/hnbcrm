import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { LAYOUT_TEMPLATES, templateSegmentFor, type TemplateRole } from "../../convex/lib/widgetCatalog";
import { addLocalDays } from "../../convex/lib/schedTime";
import { localDayHour } from "../../convex/lib/metricsRead";
import { NO_PERIOD_CUT, NOTHING_CUT } from "./teamFixture";
import type { FakeAnswers } from "./fakeConvexClient";

/** Dados FICTÍCIOS do Painel em três camadas, nos formatos do servidor (testes e prévia local). */

type TeamSnapshot = FunctionReturnType<typeof api.team.getTeamSnapshot>;
type SnapshotRow = TeamSnapshot["rows"][number];
type MemberSnapshot = FunctionReturnType<typeof api.team.getMemberSnapshot>;
type MemberLeads = FunctionReturnType<typeof api.team.getMemberLeads>;
type TeamPeriod = FunctionReturnType<typeof api.team.getTeamPeriod>;
type PeriodRow = TeamPeriod["current"]["rows"][number];
type MemberPeriod = FunctionReturnType<typeof api.team.getMemberPeriod>;

export const ORG = "org1" as Id<"organizations">;
const MIN = 60_000;
const memberId = (i: number) => `m${i}` as Id<"teamMembers">;

export interface FakePerson {
  name: string;
  /** Leads por etapa. */
  stages: number[];
  value: number;
  /** Minutos de cada espera. */
  waits: number[];
  noFirstReply: number;
  stalled: number;
  noContact: number;
  overdue: number;
  /** Primeira mensagem e resposta, por faixa (7). */
  first: number[];
  reply: number[];
  won: number;
  lost: number;
}

export interface FakeAccount {
  name: string;
  industry: string;
  boss: string;
  stages: [string, string][];
  people: FakePerson[];
  unassigned: { open: number; waits: number[] };
  gone?: { name: string; open: number };
  requests: number;
  /** Conversas, leads, com IA e fechados de hoje. */
  today: [number, number, number, number];
}

const p = (
  name: string, stages: number[], value: number, waits: number[], noFirstReply: number, stalled: number, noContact: number, overdue: number,
  first: number[], reply: number[], won: number, lost: number,
): FakePerson => ({ name, stages, value, waits, noFirstReply, stalled, noContact, overdue, first, reply, won, lost });

const REAL_ESTATE: [string, string][] = [
  ["Novo contato", "#3B82F6"], ["Qualificado", "#8B5CF6"], ["Visita agendada", "#F59E0B"], ["Proposta", "#EC4899"], ["Documentação", "#06B6D4"],
];

export const REAL_ESTATE_12: FakeAccount = {
  name: "Imobiliária Porto Sereno",
  industry: "imobiliaria",
  boss: "Helena Prates",
  stages: REAL_ESTATE,
  unassigned: { open: 6, waits: [52, 12, 3] },
  gone: { name: "Wagner Pires", open: 14 },
  requests: 2,
  today: [34, 9, 22, 1],
  people: [
    p("Renata Falcão", [9, 12, 8, 7, 5], 18_400_000, [190, 74, 22], 2, 9, 6, 3, [1, 3, 4, 5, 3, 1, 0], [8, 23, 30, 22, 14, 6, 2], 3, 5),
    p("Otávio Brandão", [68, 41, 34, 21, 6], 92_000_000, [145, 18], 0, 82, 60, 1, [2, 4, 6, 6, 3, 1, 0], [12, 32, 28, 21, 15, 5, 1], 1, 4),
    p("Juliana Prado", [7, 9, 6, 4, 2], 11_200_000, [96], 1, 5, 3, 0, [2, 3, 5, 4, 1, 0, 0], [9, 20, 24, 12, 6, 1, 0], 2, 3),
    p("Bianca Serpa", [5, 8, 6, 3, 2], 9_800_000, [41, 6], 0, 2, 1, 0, [4, 5, 5, 2, 0, 0, 0], [22, 30, 18, 8, 5, 0, 0], 3, 2),
    p("Igor Cavalcante", [11, 7, 3, 2, 0], 6_900_000, [28, 4], 1, 6, 5, 2, [1, 2, 4, 4, 3, 0, 0], [6, 12, 18, 14, 9, 2, 0], 0, 6),
    p("Lívia Quintela", [6, 5, 4, 2, 1], 7_600_000, [11], 0, 1, 0, 0, [3, 5, 3, 2, 0, 0, 0], [18, 22, 14, 6, 2, 0, 0], 1, 2),
    p("Heitor Vilela", [8, 9, 4, 3, 1], 10_100_000, [2], 0, 4, 2, 1, [2, 4, 6, 3, 1, 0, 0], [13, 20, 24, 11, 6, 0, 0], 2, 4),
    p("Tomás Arruda", [5, 7, 5, 2, 1], 8_300_000, [], 0, 3, 2, 0, [2, 3, 4, 3, 0, 0, 0], [10, 17, 19, 9, 3, 0, 0], 1, 3),
    p("Sílvia Nogueira", [4, 6, 5, 4, 3], 12_700_000, [], 0, 1, 1, 0, [3, 4, 3, 1, 0, 0, 0], [20, 25, 14, 5, 1, 0, 0], 3, 1),
    p("Patrícia Lemos", [7, 6, 2, 1, 0], 4_800_000, [], 0, 2, 3, 1, [1, 3, 5, 3, 1, 0, 0], [8, 12, 17, 10, 2, 0, 0], 0, 4),
    p("Murilo Tavares", [3, 4, 3, 1, 1], 5_100_000, [], 0, 0, 0, 0, [2, 3, 4, 0, 0, 0, 0], [10, 13, 12, 2, 0, 0, 0], 1, 1),
    p("Edson Barreto", [4, 2, 0, 0, 0], 1_900_000, [], 0, 0, 0, 0, [1, 1, 1, 0, 0, 0, 0], [3, 3, 3, 1, 0, 0, 0], 0, 0),
  ],
};

export const CLINIC: FakeAccount = {
  name: "Clínica Vila Serena",
  industry: "saude",
  boss: "Regina Campos",
  stages: [["Contato", "#3B82F6"], ["Triagem", "#8B5CF6"], ["Consulta agendada", "#F59E0B"], ["Compareceu", "#06B6D4"]],
  unassigned: { open: 3, waits: [33] },
  requests: 1,
  today: [19, 6, 15, 1],
  people: [
    p("Aline Rocha", [5, 4, 7, 3], 0, [64, 9], 1, 3, 2, 1, [2, 4, 5, 5, 2, 1, 0], [9, 12, 20, 13, 5, 2, 0], 6, 5),
    p("Rafael Moura", [3, 5, 4, 2], 0, [21], 0, 1, 1, 0, [4, 5, 4, 2, 0, 0, 0], [15, 18, 14, 6, 1, 0, 0], 5, 3),
    p("Cecília Duarte", [4, 3, 6, 4], 0, [], 0, 0, 0, 0, [5, 5, 3, 1, 0, 0, 0], [18, 20, 10, 4, 0, 0, 0], 6, 2),
    p("Bruno Sampaio", [2, 3, 2, 1], 0, [], 0, 2, 1, 0, [2, 2, 4, 3, 0, 0, 0], [6, 9, 12, 7, 1, 0, 0], 2, 3),
  ],
};

export const SOLO: FakeAccount = {
  name: "Ateliê Sônia Vidal",
  industry: "servicos",
  boss: "Sônia Vidal",
  stages: [["Novo", "#3B82F6"], ["Orçamento", "#F59E0B"]],
  unassigned: { open: 0, waits: [] },
  requests: 1,
  today: [23, 5, 18, 1],
  people: [p("Sônia Vidal", [9, 6], 12_400, [52, 8], 0, 7, 3, 0, [2, 3, 2, 1, 0, 0, 0], [8, 9, 6, 2, 0, 0, 0], 4, 2)],
};

/** Conta nova: duas pessoas, nenhum lead, nada medido no período. */
export const EMPTY_ACCOUNT: FakeAccount = {
  name: "Prado Imóveis",
  industry: "imobiliaria",
  boss: "Marta Prado",
  stages: REAL_ESTATE,
  unassigned: { open: 0, waits: [] },
  requests: 0,
  today: [0, 0, 0, 0],
  people: ["Edson Barreto", "Lívia Quintela"].map((name) => p(name, [0, 0, 0, 0, 0], 0, [], 0, 0, 0, 0, [], [], 0, 0)),
};

const total = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const stageId = (i: number) => `s${i}` as Id<"stages">;

type Counts = Omit<SnapshotRow, "key" | "kind" | "memberId" | "name" | "role">;
function counts(x: Partial<FakePerson> & { stages: number[]; waits: number[] }, now: number): Counts {
  const waits = [...x.waits].sort((a, b) => b - a);
  const between = (lo: number, hi: number) => waits.filter((w) => w >= lo && w < hi).length;
  return {
    open: total(x.stages),
    withAi: 0,
    viaNumber: 0,
    openValue: x.value ? [{ currency: "BRL", total: x.value }] : [],
    byStage: x.stages.flatMap((count, i) => (count ? [{ stageId: stageId(i), count }] : [])),
    stalled: x.stalled ?? 0,
    noContact: x.noContact ?? 0,
    noFirstReply: x.noFirstReply ?? 0,
    waiting: {
      count: waits.length,
      under5min: between(0, 5),
      under30min: between(5, 30),
      under2h: between(30, 120),
      over2h: between(120, Infinity),
      since: waits.map((w) => now - w * MIN),
      longestSince: waits.length ? now - waits[0] * MIN : null,
      olderThanWindow: 0,
    },
    overdueTasks: x.overdue ?? 0,
    overdueTasksTruncated: false,
  };
}

/** O valor todo na última etapa com lead: a soma das etapas é a da conta. */
const stagesOf = (account: FakeAccount, used: number[], value: number): TeamSnapshot["stages"] => {
  const last = used.reduce((at, count, i) => (count ? i : at), -1);
  return account.stages.flatMap(([name, color], i) =>
    used[i] ? [{ openValue: i === last && value ? [{ currency: "BRL", total: value }] : [], stageId: stageId(i), name, color, order: i, boardId: "b1" as Id<"boards">, boardName: "Vendas" }] : [],
  );
};
const personRow = (account: FakeAccount, i: number, now: number): SnapshotRow => ({
  key: memberId(i),
  kind: "person",
  memberId: memberId(i),
  name: account.people[i].name,
  role: "agent",
  ...counts(account.people[i], now),
});

export function teamSnapshot(account: FakeAccount, now: number, patch: Partial<TeamSnapshot> = {}): TeamSnapshot {
  const { people, unassigned, gone } = account;
  const rows: SnapshotRow[] = people
    .map((_, i) => personRow(account, i, now))
    .sort((a, b) => (a.waiting.longestSince ?? Infinity) - (b.waiting.longestSince ?? Infinity) || b.open - a.open);
  const extra = (key: "none" | Id<"teamMembers">, kind: SnapshotRow["kind"], name: string | null, open: number, waits: number[]): SnapshotRow => ({
    key, kind, memberId: kind === "removed" ? (key as Id<"teamMembers">) : null, name, role: null, ...counts({ stages: [open], waits }, now),
  });
  if (gone) rows.push(extra(memberId(99), "removed", gone.name, gone.open, []));
  if (unassigned.open) rows.push(extra("none", "none", null, unassigned.open, unassigned.waits));
  const sum = (pick: (x: FakePerson) => number) => total(people.map(pick));
  const byStage = account.stages.map((_, i) => sum((x) => x.stages[i] ?? 0) + (i === 0 ? unassigned.open + (gone?.open ?? 0) : 0));
  const totals = counts(
    {
      stages: byStage,
      waits: [...people.flatMap((x) => x.waits), ...unassigned.waits],
      value: sum((x) => x.value),
      stalled: sum((x) => x.stalled),
      noContact: sum((x) => x.noContact),
      noFirstReply: sum((x) => x.noFirstReply),
      overdue: sum((x) => x.overdue),
    },
    now,
  );
  return {
    access: "team",
    now,
    activePeople: account === SOLO ? 1 : people.length + 1,
    rows,
    totals,
    waitingMeasured: true,
    noFirstReplyMeasured: true,
    needsYou: {
      unassigned: unassigned.open,
      waitingOver2h: totals.waiting.over2h,
      noFirstReply: totals.noFirstReply,
      stalled: totals.stalled,
      overdueTasks: totals.overdueTasks,
    },
    median: null,
    stages: stagesOf(account, byStage, sum((x) => x.value)),
    truncated: NOTHING_CUT,
    ...patch,
  };
}

export function memberSnapshot(account: FakeAccount, i: number, now: number, patch: Partial<MemberSnapshot> = {}): MemberSnapshot {
  return {
    access: "self",
    now,
    isSelf: true,
    member: personRow(account, i, now),
    waitingMeasured: true,
    noFirstReplyMeasured: true,
    median:
      account.people.length >= 5 ? { open: 23, stalled: 3, noContact: 2, noFirstReply: 0, waiting: 1, overdueTasks: 0 } : null,
    medianTruncated: false,
    stages: stagesOf(account, account.people[i].stages, account.people[i].value),
    truncated: NOTHING_CUT,
    ...patch,
  };
}

const CLIENTS = ["Jonas Freitas", "Família Andrade", "Eliane Couto", "Paulo Menezes", "Tânia Ribas", "Sandra Meireles", "Nelson Brito"];
export function memberLeads(account: FakeAccount, i: number, bucket: string, now: number): MemberLeads {
  const person = account.people[i];
  const waiting = bucket === "waiting";
  const ages = waiting ? [...person.waits].sort((a, b) => b - a) : Array.from({ length: person.noFirstReply }, (_, n) => 300 * (n + 1));
  const items = ages.map((age, n) => ({
    leadId: `l-${bucket}-${n}` as Id<"leads">,
    title: "Interesse pelo site",
    contactName: CLIENTS[(waiting ? n : n + 3) % CLIENTS.length],
    boardId: "b1" as Id<"boards">,
    stageId: stageId(waiting ? (n + 2) % account.stages.length : 0),
    value: 0,
    currency: "BRL",
    assignedTo: memberId(i),
    assigneeName: person.name,
    conversationId: waiting ? (`c-${n}` as Id<"conversations">) : null,
    since: now - age * MIN,
  }));
  return { access: "self", items, total: items.length, nextCursor: null, truncated: false, waitingMeasured: true, noFirstReplyMeasured: true };
}

const BUCKETS = ["lt1m", "lt5m", "lt15m", "lt1h", "lt4h", "lt24h", "gte24h"] as const;
const MIDDLE_MS = [30_000, 3 * MIN, 9 * MIN, 28 * MIN, 130 * MIN, 600 * MIN, 1500 * MIN];
function middle(buckets: number[]): number | null {
  const all = total(buckets);
  if (all === 0) return null;
  let seen = 0;
  return buckets.findIndex((n) => (seen += n) >= all / 2);
}
const seven = (buckets: number[]) => BUCKETS.map((_, i) => buckets[i] ?? 0);
function timeStats(raw: number[]) {
  const buckets = seven(raw);
  const mid = middle(buckets);
  const count = total(buckets);
  const mean = count ? Math.round(total(buckets.map((n, i) => n * MIDDLE_MS[i])) / count) : null;
  return { count, medianMs: mid === null ? null : MIDDLE_MS[mid] + (count % 7) * MIN, meanMs: mean, buckets };
}
type PeriodCounts = Omit<PeriodRow, "key" | "kind" | "memberId" | "name" | "role">;
export function periodCounts({ first, reply, won, lost }: Pick<FakePerson, "first" | "reply" | "won" | "lost">, pending = 0): PeriodCounts {
  const received = total(first) + pending;
  const buckets = seven(reply);
  const mid = middle(buckets);
  const stats = timeStats(first);
  const none = timeStats([]);
  return {
    messages: { app: total(reply) * 3, device: 0 },
    reply: { count: total(buckets), meanMs: timeStats(reply).meanMs, buckets, medianBucket: mid === null ? null : BUCKETS[mid] },
    received,
    firstReply: stats,
    answeredByOther: 0,
    answeredByDevice: 0,
    noReplyLeft: 0,
    closedNoReply: 0,
    stillWaiting: 0,
    selfStarted: 0,
    requestToReply: none,
    requestToAccept: none,
    won,
    lost,
    wonValue: [],
    wonListed: won,
    lostListed: lost,
    cohort: { total: received, won: Math.min(won, received), lost: 0, open: received - Math.min(won, received) },
  };
}

const shifted = (from: string, to: string) => {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  return { fromDay: addLocalDays(from, -days), toDay: addLocalDays(from, -1) };
};
const less = (buckets: number[]) => buckets.map((n) => Math.max(0, n - 1));

function periodOf(account: FakeAccount, fromDay: string, toDay: string, before: boolean): TeamPeriod["current"] {
  const people = account.people.map((x) => (before ? { ...x, first: less(x.first), won: Math.max(0, x.won - 1) } : x));
  const all = (pick: (x: FakePerson) => number[]) => BUCKETS.map((_, i) => total(people.map((x) => pick(x)[i] ?? 0)));
  const empty = total(all((x) => x.first)) === 0;
  return {
    fromDay,
    toDay,
    approx: { assignments: false, metrics: false },
    truncated: NO_PERIOD_CUT,
    rows: people.map((x, i) => ({ key: memberId(i), kind: "person", memberId: memberId(i), name: x.name, role: "agent", ...periodCounts(x) })),
    totals: periodCounts({ first: all((x) => x.first), reply: all((x) => x.reply), won: total(people.map((x) => x.won)), lost: 0 }),
    median: empty ? null : { received: 15, messages: 180, won: 1, firstReplyMs: (before ? 11 : 8) * MIN, replyBucket: "lt15m" },
  };
}

export function teamPeriod(account: FakeAccount, from: string, to: string, now: number, patch: Partial<TeamPeriod> = {}): TeamPeriod {
  const previous = shifted(from, to);
  const measured = account === EMPTY_ACCOUNT ? null : "2026-01-05";
  return {
    access: "team",
    now,
    current: periodOf(account, from, to, false),
    previous: { ...periodOf(account, previous.fromDay, previous.toDay, true), asOf: now, wholeDays: true },
    measuredSince: { assignments: measured, metrics: measured },
    ...patch,
  };
}

export function memberPeriod(account: FakeAccount, i: number, from: string, to: string, now: number, patch: Partial<MemberPeriod> = {}): MemberPeriod {
  const team = teamPeriod(account, from, to, now);
  const only = ({ rows, totals: _totals, median: _median, ...rest }: TeamPeriod["current"]) => ({
    ...rest,
    member: rows[i],
    weeks: [],
    loss: { reasons: [], others: 0, noReason: 0 },
  });
  return {
    access: "self",
    now,
    isSelf: true,
    current: only(team.current),
    previous: team.previous && { ...only(team.previous), asOf: now, wholeDays: true },
    measuredSince: team.measuredSince,
    ...patch,
  };
}

/** Linhas de `metricsDaily` com um dia comum (fuso UTC-3). */
export function metricRows(account: FakeAccount, metrics: readonly string[], days: readonly string[], now: number) {
  const { day: today, hour: nowHour } = localDayHour(now, "America/Sao_Paulo");
  const hour = Math.min(nowHour, 20); // de 21h em diante o UTC já é o dia seguinte
  if (account === EMPTY_ACCOUNT) return [];
  const [conversations, leads, ai, won] = account.today;
  const size: Record<string, number> = { conv_active: conversations, leads_created: leads, conv_ai: ai, leads_won: won };
  const shape = [0, 0, 0, 0, 0, 0, 0, 2, 5, 9, 10, 9, 6, 8, 10, 9, 8, 6, 3, 1, 0, 0, 0, 0];
  return days.flatMap((day) =>
    metrics.flatMap((metric) => {
      const past = day !== today;
      const soFar = total(shape.slice(0, hour + 1)) || 1;
      let left = size[metric] ?? 0;
      const local = shape.map((weight, h) => {
        if (past) return Math.round((weight * (conversations * (0.75 + (Number(day.slice(8)) % 4) * 0.12))) / soFar);
        if (h > hour) return 0;
        const n = h === hour ? left : Math.min(left, Math.round((weight * (size[metric] ?? 0)) / soFar));
        left -= n;
        return n;
      });
      return [{ day, metric, dim: "", hours: [0, 0, 0, ...local.slice(0, 21)], total: total(local) }];
    }),
  );
}

export interface FakeViewer {
  account: FakeAccount;
  /** Índice de quem olha; ausente = a gestão. */
  self?: number;
}

/** Respostas de todas as leituras do Painel. `over` troca a de uma função (um `Error` faz a leitura falhar). */
const NO_TASKS = { open: 0, overdue: 0, dueToday: 0, noDueDate: 0 };
const NO_TASKS_PERIOD = {
  view: "period",
  days: [],
  created: 0,
  completed: 0,
  onTime: 0,
  late: 0,
  noDueDate: 0,
  medianMs: null,
  byKind: null,
  truncated: { created: false, completed: false },
};

export function dashboardAnswers({ account, self }: FakeViewer, over: Record<string, unknown> = {}): FakeAnswers {
  const team = self === undefined;
  const role: TemplateRole = team ? "gestor" : "atendente";
  const viewer = { _id: team ? memberId(50) : memberId(self), name: team ? account.boss : account.people[self].name };
  return (name, args) => {
    if (name in over) return over[name];
    const now = Number(args.now);
    const [from, to] = [String(args.fromDay), String(args.toDay)];
    switch (name) {
      case "reports:getAccess":
        return { enabled: true, access: team ? "team" : "self", canSeeTeam: team, reports: "hidden", memberId: viewer._id };
      case "organizations:getUserOrganizations":
        return [{ _id: ORG, name: account.name, settings: { timezone: "America/Sao_Paulo" }, onboardingMeta: { industry: account.industry } }];
      case "teamMembers:getCurrentTeamMember":
        return { ...viewer, role: team ? "admin" : "agent", type: "human", status: "active" };
      case "dashboardLayouts:get": {
        const itemsOf = (r: TemplateRole) => LAYOUT_TEMPLATES[templateSegmentFor(account.industry)][r].painel.map((item) => ({ ...item, key: item.widgetId }));
        const items = itemsOf(role);
        const asked = args.role as TemplateRole | undefined;
        return {
          surface: "painel",
          canSeeTeam: team,
          canSaveOrgDefault: team,
          canSaveOrgDefaultByRole: { gestor: team, atendente: team },
          pages: [{ kind: "builtin", source: "template", items, templateItems: items, ...(asked ? { orgTemplateItems: itemsOf(asked) } : {}) }],
        };
      }
      case "team:getTeamSnapshot":
        return teamSnapshot(account, now);
      case "team:getMemberSnapshot":
        return memberSnapshot(account, self ?? 0, now);
      case "team:getMemberLeads":
        return memberLeads(account, self ?? 0, String(args.bucket), now);
      case "team:getTeamPeriod":
        return teamPeriod(account, from, to, now);
      case "team:getMemberPeriod":
        return memberPeriod(account, self ?? 0, from, to, now);
      case "team:getMyComparison": {
        const { median } = teamPeriod(account, from, to, now).current;
        const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
        const enough = median !== null && account.people.length >= 5 && days >= 7;
        return { enough, median: enough ? median : null, truncated: false };
      }
      case "metrics:getToday":
        return { rows: metricRows(account, args.metrics as string[], args.days as string[], Date.now()) };
      case "metrics:getSeries": {
        const days: string[] = [];
        for (let day = from; day <= to; day = addLocalDays(day, 1)) days.push(day);
        return { rows: metricRows(account, args.metrics as string[], days, Date.now()), truncated: false };
      }
      case "aiSettings:getAiStatus":
        return { active: true };
      case "orgModules:getOrgModules":
        return { units: false, departments: false, attribution: false, central: false, scheduling: false, memberScope: false, catalog: false };
      case "leadSources:getLeadSources":
        return [{ _id: "s0", name: "Site" }, { _id: "s1", name: "Indicação" }];
      case "fieldDefinitions:getFieldDefinitions":
        return [];
      case "calendar:getEventsWithMeta":
        return { items: [], truncated: false };
      case "scheduling:listTodayAppointments":
        return { enabled: true, localDate: args.localDate, appointments: [], capped: false };
      case "scheduling:listPending":
        return { enabled: true, approvals: [], conflicts: [], noOutcome: [], suggestions: [], capped: { approvals: false, conflicts: false, noOutcome: false, suggestions: false } };
      case "auditLogs:getAuditLogs":
        return { logs: [], nextCursor: null, hasMore: false };
      case "handoffs:getPendingHandoffCount":
        return account.requests;
      // Tarefas: conta sem tarefa aberta (os cartões mostram o vazio); o teste que precisa de números passa `over`.
      case "taskReports:getMine":
        return { view: "mine", access: team ? "team" : "self", now, today: "2026-06-02", memberId: viewer._id, counts: NO_TASKS, items: [], truncated: false };
      case "taskReports:getTeam":
        return { view: "team", access: "team", now, today: "2026-06-02", rows: [], unassigned: NO_TASKS, totals: NO_TASKS, median: null, truncated: { due: false, open: false, people: false } };
      case "taskReports:getPeriod":
        return { ...NO_TASKS_PERIOD, access: team ? "team" : "self", fromDay: from, toDay: to };
      default:
        return undefined;
    }
  };
}
