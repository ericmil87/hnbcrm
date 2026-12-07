/**
 * Agenda v2: lista de fechamentos e exceções (`getConfig.closures`) para o painel de Configurações, agrupada por
 * data, com o que a remoção precisa (`removeResourceClosure`). PURO. A escrita passa por `agendaExceptions.ts`.
 */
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
export const CLOSURE_REASON_LABELS = {
  no_staff: "Sem equipe",
  maintenance: "Manutenção",
  day_off: "Folga",
  holiday: "Feriado",
  other: "Outro motivo",
} as const;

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
  /** Linha criada pelo sistema ou por agenda externa: `removeResourceClosure` só apaga as manuais. */
  source: Doc<"schedExceptions">["source"];
}

type ClosureInput = Pick<Doc<"schedExceptions">, "_id" | "localDate" | "resourceId" | "resourceKind" | "mode" | "intervals" | "reasonCode" | "reason"> &
  Partial<Pick<Doc<"schedExceptions">, "source">>;

export function closureRows(closures: ReadonlyArray<ClosureInput>, resources: ReadonlyArray<{ _id: string; name: string }>): ClosureRow[] {
  const names = new Map(resources.map((r) => [r._id as string, r.name]));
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
      kind: c.mode,
      mode: CLOSURE_MODE_LABELS[c.mode],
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

/** Agrupa por data (ordem crescente); `today` marca o dia de hoje na org. */
export function groupClosureRows(rows: readonly ClosureRow[], today: string): ClosureDayGroup[] {
  const groups: ClosureDayGroup[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.localDate === row.localDate) {
      last.rows.push(row);
      continue;
    }
    const isToday = row.localDate === today;
    groups.push({ localDate: row.localDate, dateLabel: isToday ? `${row.dateLabel} (${EXCEPTIONS_COPY.today})` : row.dateLabel, isToday, rows: [row] });
  }
  return groups;
}

/** Quem pode remover a linha: org e tipo exigem `manage`; um recurso, `edit`; só linha manual (o servidor apaga só estas). */
export function canRemoveRow(row: Pick<ClosureRow, "scopeType" | "source">, access: { canEdit: boolean; canManage: boolean }): boolean {
  if (row.source !== "manual") return false;
  return row.scopeType === "resource" ? access.canEdit || access.canManage : access.canManage;
}

/** Rótulo de leitor de tela do botão remover. */
export function removeAriaLabel(row: Pick<ClosureRow, "mode" | "dateLabel" | "scope">): string {
  return fillVocab(EXCEPTIONS_COPY.removeAria, { tipo: row.mode.toLowerCase(), data: row.dateLabel, escopo: row.scope });
}

/** Origem não manual vira etiqueta ("Automático", "Externo"); manual não tem. */
export function sourceLabel(source: ClosureRow["source"]): string | null {
  if (source === "system") return EXCEPTIONS_COPY.automatic;
  if (source === "external") return EXCEPTIONS_COPY.external;
  return null;
}

/** Remover o fechamento de um recurso não abre o dia se a agenda inteira também está fechada nele. */
export function stillCoveredNote(row: Pick<ClosureRow, "kind" | "scopeType" | "localDate">, rows: ReadonlyArray<Pick<ClosureRow, "kind" | "scopeType" | "localDate">>): string | null {
  if (row.kind !== "closed" || row.scopeType === "org") return null;
  const covered = rows.some((r) => r.localDate === row.localDate && r.kind === "closed" && r.scopeType === "org");
  return covered ? EXCEPTIONS_COPY.removal.stillCovered : null;
}
