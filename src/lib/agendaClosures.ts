/**
 * Agenda v2: lista de fechamentos e exceções (`getConfig.closures`) para o painel de Configurações, agrupada por
 * data, com o que a remoção precisa (`removeResourceClosure`). PURO. A escrita passa por `agendaExceptions.ts`.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { Doc } from "../../convex/_generated/dataModel";
import { EXCEPTIONS_COPY } from "./agendaExceptionsCopy";
import { fillVocab } from "./agendaCopy";
import { minutesLabel, shortDateLabel } from "./agendaZone";
import type { ResourceKind } from "./agendaTypes";

export const CLOSURE_MODE_LABELS: Record<Doc<"schedExceptions">["mode"], string> = {
  closed: EXCEPTIONS_COPY.kinds.closed.label,
  custom: EXCEPTIONS_COPY.kinds.custom.label,
  extra: EXCEPTIONS_COPY.kinds.extra.label,
  block: EXCEPTIONS_COPY.kinds.block.label,
};
export const CLOSURE_REASON_LABELS = defineCopy(() => ({
  no_staff: t`Sem equipe`,
  maintenance: t`Manutenção`,
  day_off: t`Folga`,
  holiday: t`Feriado`,
  other: t`Outro motivo`,
}) as const);

export interface ClosureRow {
  id: string;
  localDate: string;
  dateLabel: string;
  scope: string;
  /** Escopo da linha: um recurso, um tipo de recurso ou a agenda inteira (os dois últimos exigem `manage`). */
  scopeType: "resource" | "kind" | "org";
  resourceId?: string;
  resourceKind?: ResourceKind;
  /** Tipo da exceção (o `kind` de `removeResourceClosure`). */
  kind: Doc<"schedExceptions">["mode"];
  mode: string;
  /** "09:00–12:00" para horário especial, dia extra e bloqueio. */
  intervals: string;
  /** Código e texto livre, quando o servidor entregou. Vazio = nada gravado ou sem acesso. */
  reason: string;
  /** Quantas linhas do servidor esta linha reúne (irmãs manuais do mesmo dia, tipo e escopo). */
  count: number;
  /** Tipo do recurso da linha de recurso (sala, profissional...), para saber se o fechamento por tipo a cobre. */
  resourceType?: ResourceKind;
  /** Linha criada pelo sistema ou por agenda externa: `removeResourceClosure` só apaga as manuais. */
  source: Doc<"schedExceptions">["source"];
}

type ClosureInput = Pick<Doc<"schedExceptions">, "_id" | "localDate" | "resourceId" | "resourceKind" | "mode" | "intervals" | "reasonCode" | "reason"> &
  Partial<Pick<Doc<"schedExceptions">, "source">>;

export function closureRows(closures: ReadonlyArray<ClosureInput>, resources: ReadonlyArray<{ _id: string; name: string; kind?: ResourceKind }>): ClosureRow[] {
  const names = new Map(resources.map((r) => [r._id as string, r.name]));
  const types = new Map(resources.map((r) => [r._id as string, r.kind]));
  return [...closures]
    .sort((a, b) => (a.localDate < b.localDate ? -1 : a.localDate > b.localDate ? 1 : 0))
    .map((c) => ({
      id: c._id,
      localDate: c.localDate,
      dateLabel: shortDateLabel(c.localDate),
      scope: c.resourceId ? (names.get(c.resourceId) ?? EXCEPTIONS_COPY.scope.archived) : c.resourceKind ? EXCEPTIONS_COPY.scope.all[c.resourceKind] : EXCEPTIONS_COPY.scope.org,
      scopeType: c.resourceId ? ("resource" as const) : c.resourceKind ? ("kind" as const) : ("org" as const),
      ...(c.resourceId ? { resourceId: c.resourceId as string } : {}),
      ...(c.resourceKind ? { resourceKind: c.resourceKind } : {}),
      ...(c.resourceId && types.get(c.resourceId) ? { resourceType: types.get(c.resourceId) } : {}),
      count: 1,
      kind: c.mode,
      mode: CLOSURE_MODE_LABELS[c.mode],
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
      intervals: (c.intervals ?? []).map((i) => `${minutesLabel(i.startMin)}–${minutesLabel(i.endMin)}`).join(" e "),
      reason: [c.reasonCode ? CLOSURE_REASON_LABELS[c.reasonCode] : "", c.reason ?? ""].filter(Boolean).join(": "),
      source: c.source ?? "manual",
    }));
}

export interface ClosureDayGroup {
  localDate: string;
  /** "qui, 26/11" e, quando for hoje, "qui, 26/11 (hoje)". */
  dateLabel: string;
  isToday: boolean;
  rows: ClosureRow[];
}

const siblingKey = (r: ClosureRow) => `${r.kind}|${r.scopeType}|${r.resourceId ?? ""}|${r.resourceKind ?? ""}`;

/**
 * Reúne as linhas MANUAIS irmãs (mesmo dia, tipo e escopo) numa só, com todos os horários: `removeResourceClosure`
 * apaga todas as linhas desse tipo e escopo no dia, então a tela não pode oferecer remover uma só.
 */
function mergeSiblings(rows: readonly ClosureRow[]): ClosureRow[] {
  const out: ClosureRow[] = [];
  const at = new Map<string, ClosureRow>();
  for (const row of rows) {
    if (row.source !== "manual") {
      out.push(row);
      continue;
    }
    const key = siblingKey(row);
    const head = at.get(key);
    if (!head) {
      const copy = { ...row };
      at.set(key, copy);
      out.push(copy);
      continue;
    }
    head.count += 1;
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
    head.intervals = [head.intervals, row.intervals].filter(Boolean).join(" e ");
    if (row.reason && !head.reason.split(" / ").includes(row.reason)) head.reason = [head.reason, row.reason].filter(Boolean).join(" / ");
  }
  return out;
}

/** Agrupa por data (ordem crescente), reunindo as irmãs; `today` marca o dia de hoje na org. */
export function groupClosureRows(rows: readonly ClosureRow[], today: string): ClosureDayGroup[] {
  const groups: ClosureDayGroup[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.localDate === row.localDate) {
      last.rows.push(row);
      continue;
    }
    const isToday = row.localDate === today;
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (derivado de cópia)
    groups.push({ localDate: row.localDate, dateLabel: isToday ? `${row.dateLabel} (${EXCEPTIONS_COPY.today})` : row.dateLabel, isToday, rows: [row] });
  }
  for (const g of groups) g.rows = mergeSiblings(g.rows);
  return groups;
}

/** Quem pode remover a linha: org e tipo exigem `manage`; um recurso, `edit`; só linha manual (o servidor apaga só estas). */
export function canRemoveRow(row: Pick<ClosureRow, "scopeType" | "source">, access: { canEdit: boolean; canManage: boolean }): boolean {
  if (row.source !== "manual") return false;
  return row.scopeType === "resource" ? access.canEdit || access.canManage : access.canManage;
}

/** Rótulo de leitor de tela do botão remover. */
export function removeAriaLabel(row: Pick<ClosureRow, "mode" | "dateLabel" | "scope" | "count" | "kind">): string {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (derivado de cópia)
  const tipo = row.count > 1 ? `${row.count} ${EXCEPTIONS_COPY.plural[row.kind]}` : row.mode.toLowerCase();
  return fillVocab(EXCEPTIONS_COPY.removeAria, { tipo, data: row.dateLabel, escopo: row.scope });
}

/** O que a remoção leva embora: "Remove 2 bloqueios: 09:00–10:00 e 12:00–13:00" (uma linha só: sem número e sem horários). */
export function removalSummary(row: Pick<ClosureRow, "count" | "kind" | "intervals" | "mode">): string | null {
  if (row.count <= 1) return null;
  const head = fillVocab(EXCEPTIONS_COPY.removal.many, { n: row.count, tipo: EXCEPTIONS_COPY.plural[row.kind] });
  return row.intervals ? `${head}: ${row.intervals}` : head;
}

/** Origem não manual vira etiqueta ("Automático", "Externo"); manual não tem. */
export function sourceLabel(source: ClosureRow["source"]): string | null {
  if (source === "system") return EXCEPTIONS_COPY.automatic;
  if (source === "external") return EXCEPTIONS_COPY.external;
  return null;
}

type CoverRow = Pick<ClosureRow, "kind" | "scopeType" | "localDate" | "resourceKind" | "resourceType" | "scope">;

/**
 * Remover um fechamento não abre o dia se outro de nível acima continua valendo nele: a agenda inteira (para
 * recurso e tipo) ou o tipo do recurso (para recurso, ex. "Todas as salas").
 */
export function stillCoveredNote(row: CoverRow, rows: ReadonlyArray<CoverRow>): string | null {
  if (row.kind !== "closed" || row.scopeType === "org") return null;
  const same = (r: CoverRow) => r.localDate === row.localDate && r.kind === "closed";
  if (rows.some((r) => same(r) && r.scopeType === "org")) return EXCEPTIONS_COPY.removal.stillCovered;
  const byKind = row.scopeType === "resource" ? rows.find((r) => same(r) && r.scopeType === "kind" && r.resourceKind === row.resourceType) : undefined;
  return byKind ? fillVocab(EXCEPTIONS_COPY.removal.stillCoveredKind, { escopo: byKind.scope }) : null;
}

/** Só de hoje em diante: uma linha de "hoje" some assim que o relógio da org vira o dia (o servidor recusaria remover). */
export function upcomingClosures<T extends { localDate: string }>(closures: readonly T[], today: string): T[] {
  return closures.filter((c) => c.localDate >= today);
}
