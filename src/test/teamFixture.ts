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
