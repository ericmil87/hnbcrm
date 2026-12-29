import type { MemberPeriod, MemberPeriodResult, PeriodLeadItem, PeriodRow, TeamPeriod, TeamPeriodResult } from "@/lib/teamPeriodView";
import type { MemberFieldGroup, MemberFields } from "@/lib/memberFields";
import type { LeadItem, MemberSnapshot, SnapshotRow, TeamSnapshot } from "@/lib/teamSnapshotView";

/** Foto da equipe para testes, com nomes fictícios. Horário: minuto cheio, como o servidor exige. */
export const NOW = 1_800_000_000_000;
export const ago = (minutes: number) => NOW - minutes * 60_000;

/** Id com a forma de um id do Convex. */
export const fakeId = <T extends string>(seed: string) => seed.toLowerCase().padEnd(32, "0") as T;

type RowInput = Omit<Partial<SnapshotRow>, "waiting"> & { waitsMin?: number[]; olderThanWindow?: number };

export function row(key: SnapshotRow["key"], { waitsMin = [], olderThanWindow = 0, ...over }: RowInput = {}): SnapshotRow {
  const since = waitsMin.map(ago);
  return {
    key,
    kind: "person",
    memberId: null,
    name: null,
    role: null,
    open: 0,
    withAi: 0,
    viaNumber: 0,
    openValue: [],
    byStage: [],
    stalled: 0,
    noContact: 0,
    noFirstReply: 0,
    waiting: {
      count: since.length,
      under5min: 0,
      under30min: 0,
      under2h: 0,
      over2h: waitsMin.filter((m) => m >= 120).length,
      since,
      longestSince: since.length ? Math.min(...since) : null,
      olderThanWindow,
    },
    overdueTasks: 0,
    overdueTasksTruncated: false,
    ...over,
  };
}

export function person(name: string, over: RowInput = {}): SnapshotRow {
  const id = fakeId<NonNullable<SnapshotRow["memberId"]>>(name.split(" ")[0]);
  return row(id, { kind: "person", memberId: id, name, role: "agent", ...over });
}

export const NOTHING_CUT: TeamSnapshot["truncated"] = {
  leads: false,
  contacts: false,
  people: false,
  waiting: false,
  waitingOld: false,
  tasks: false,
};

const board = { boardId: fakeId<TeamSnapshot["stages"][number]["boardId"]>("vendas"), boardName: "Vendas" };
const stage = (seed: string, name: string, order: number) => ({
  stageId: fakeId<TeamSnapshot["stages"][number]["stageId"]>(seed),
  name,
  color: "#3B82F6",
  order,
  ...board,
});
export const STAGES: TeamSnapshot["stages"] = [stage("novo", "Novo contato", 0), stage("visita", "Visita agendada", 1)];

export function teamSnapshot(rows: SnapshotRow[], over: Partial<TeamSnapshot> = {}): TeamSnapshot {
  return {
    access: "team",
    now: NOW,
    activePeople: 3,
    rows,
    totals: row("none", { open: rows.reduce((sum, r) => sum + r.open, 0), openValue: rows.flatMap((r) => r.openValue) }),
    waitingMeasured: true,
    needsYou: {} as TeamSnapshot["needsYou"],
    median: null,
    stages: STAGES,
    truncated: NOTHING_CUT,
    ...over,
  } as TeamSnapshot;
}

export function memberSnapshot(member: SnapshotRow, over: Partial<MemberSnapshot> = {}): MemberSnapshot {
  return {
    access: "team",
    now: NOW,
    isSelf: false,
    member,
    waitingMeasured: true,
    stages: STAGES,
    truncated: NOTHING_CUT,
    ...over,
  } as MemberSnapshot;
}

/** `{ imovel: { "opt:Casa": 3, empty: 1 } }`; o nome do campo é a chave, se `names` não disser outro. */
export function memberFields(byField: Record<string, Record<string, number>>, over: Partial<MemberFields> = {}, names: Record<string, string> = {}): MemberFields {
  const fields = Object.entries(byField).map(([key, groups]) => ({
    key,
    name: names[key] ?? key,
    groups: Object.entries(groups).map(([group, count]): MemberFieldGroup => {
      const option = group.startsWith("opt:");
      return { key: group, kind: option ? "option" : (group as "other" | "empty"), label: option ? group.slice(4) : null, count };
    }),
  }));
  const total = fields.length === 0 ? null : fields[0].groups.reduce((sum, g) => sum + g.count, 0);
  return { access: "team", now: NOW, total, fields, moreFields: false, truncated: false, ...over };
}

export function leadItem(n: number, over: Partial<LeadItem> = {}): LeadItem {
  return {
    leadId: fakeId<LeadItem["leadId"]>(`lead${n}x`),
    title: `Apartamento ${n}`,
    contactName: `Cliente ${n}`,
    boardId: board.boardId,
    stageId: STAGES[0].stageId,
    value: 0,
    currency: "BRL",
    assignedTo: null,
    assigneeName: null,
    conversationId: null,
    since: ago(n),
    ...over,
  } as LeadItem;
}

// ── Período ─────────────────────────────────────────────────────────────────

const NO_TIMES = { count: 0, medianMs: null, meanMs: null, buckets: [0, 0, 0, 0, 0, 0, 0] };
export const times = (count: number, medianMs: number, buckets = [0, 0, count, 0, 0, 0, 0]) => ({ count, medianMs, meanMs: medianMs * 2, buckets });

export function periodRow(key: PeriodRow["key"], over: Partial<PeriodRow> = {}): PeriodRow {
  return {
    key,
    kind: "person",
    memberId: null,
    name: null,
    role: null,
    messages: { app: 0, device: 0 },
    reply: { count: 0, meanMs: null, buckets: NO_TIMES.buckets, medianBucket: null },
    received: 0,
    firstReply: NO_TIMES,
    answeredByOther: 0,
    answeredByDevice: 0,
    noReplyLeft: 0,
    closedNoReply: 0,
    stillWaiting: 0,
    selfStarted: 0,
    requestToReply: NO_TIMES,
    requestToAccept: NO_TIMES,
    won: 0,
    lost: 0,
    wonValue: [],
    wonListed: over.won ?? 0,
    lostListed: over.lost ?? 0,
    cohort: { total: 0, won: 0, lost: 0, open: 0 },
    ...over,
  };
}
export function periodPerson(name: string, over: Partial<PeriodRow> = {}): PeriodRow {
  const id = fakeId<NonNullable<PeriodRow["memberId"]>>(name.split(" ")[0]);
  return periodRow(id, { memberId: id, name, role: "agent", ...over });
}

export const NO_PERIOD_CUT: TeamPeriod["truncated"] = {
  assignments: false,
  metrics: false,
  closures: false,
  cohort: false,
  waiting: false,
  people: false,
};
const PERIOD_BASE = {
  fromDay: "2026-12-01",
  toDay: "2026-12-30",
  approx: { assignments: false, metrics: false },
  truncated: NO_PERIOD_CUT,
};
export const MEASURED = { assignments: "2026-01-01", metrics: "2026-01-01" };

export function teamPeriodResult(rows: PeriodRow[], period: Partial<TeamPeriod> = {}, over: Partial<TeamPeriodResult> = {}): TeamPeriodResult {
  return {
    access: "team",
    now: NOW,
    current: { ...PERIOD_BASE, rows, totals: periodRow("none"), median: null, ...period },
    previous: null,
    measuredSince: MEASURED,
    ...over,
  };
}

export function memberPeriodResult(member: PeriodRow, period: Partial<MemberPeriod> = {}, over: Partial<MemberPeriodResult> = {}): MemberPeriodResult {
  return {
    access: "team",
    now: NOW,
    isSelf: false,
    current: { ...PERIOD_BASE, member, weeks: [], loss: { reasons: [], others: 0, noReason: 0 }, ...period },
    previous: null,
    measuredSince: MEASURED,
    ...over,
  };
}
export function previousPeriod(member: PeriodRow, over: Partial<NonNullable<MemberPeriodResult["previous"]>> = {}): NonNullable<MemberPeriodResult["previous"]> {
  return {
    ...memberPeriodResult({ ...member, stillWaiting: null }).current,
    fromDay: "2026-11-01",
    toDay: "2026-11-30",
    asOf: NOW,
    wholeDays: false,
    ...over,
  };
}

export function periodLeadItem(n: number, over: Partial<PeriodLeadItem> = {}): PeriodLeadItem {
  const { conversationId: _none, ...item } = leadItem(n);
  return { ...item, closedType: null, closedAt: null, ...over };
}
