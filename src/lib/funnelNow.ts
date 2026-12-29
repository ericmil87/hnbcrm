/** "Funil agora": as etapas da foto da equipe (ou da ficha) agrupadas por funil. Puro. */
import type { MoneyTotal } from "./reportNumbers";

interface SnapshotStage {
  stageId: string;
  name: string;
  color: string;
  boardId: string;
  boardName: string;
  /** Ausente = servidor que ainda não separa o valor por etapa. */
  openValue?: MoneyTotal[];
}

interface SnapshotCounts {
  open: number;
  openValue: MoneyTotal[];
  byStage: readonly { stageId: string; count: number }[];
}

export interface FunnelBoard {
  boardId: string;
  name: string;
  stages: (SnapshotStage & { count: number })[];
}

export interface Funnel {
  boards: FunnelBoard[];
  open: number;
  /** Por moeda, nunca somadas; vazio = nenhum valor anotado; ausente = não dá para saber. */
  value?: MoneyTotal[];
}

/** Soma por moeda; `undefined` quando alguma etapa não diz o valor. */
function sumByCurrency(stages: readonly SnapshotStage[]): MoneyTotal[] | undefined {
  const totals = new Map<string, number>();
  for (const { openValue } of stages) {
    if (!openValue) return undefined;
    for (const { currency, total } of openValue) totals.set(currency, (totals.get(currency) ?? 0) + total);
  }
  return [...totals].map(([currency, total]) => ({ currency, total })).sort((a, b) => b.total - a.total);
}

/** Sem `boardId`, o total é o da conta (o mesmo da lista que ele abre); com ele, o daquele funil. */
export function funnelOf(counts: SnapshotCounts, stages: readonly SnapshotStage[], boardId?: string): Funnel {
  const countOf = new Map(counts.byStage.map((s) => [s.stageId, s.count]));
  const boards = new Map<string, FunnelBoard>();
  for (const stage of stages) {
    if (boardId && stage.boardId !== boardId) continue;
    const board = boards.get(stage.boardId) ?? { boardId: stage.boardId, name: stage.boardName, stages: [] };
    board.stages.push({ ...stage, count: countOf.get(stage.stageId) ?? 0 });
    boards.set(stage.boardId, board);
  }
  const list = [...boards.values()];
  if (!boardId) return { boards: list, open: counts.open, value: counts.openValue };
  const own = list.flatMap((b) => b.stages);
  return { boards: list, open: own.reduce((n, s) => n + s.count, 0), value: sumByCurrency(own) };
}
