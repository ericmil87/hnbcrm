/**
 * Agenda v2: regras PURAS da folha "Nova exceção" (fechar, horário especial, dia extra, bloquear intervalo) e
 * da remoção. Espelha as validações de `convex/lib/schedExceptionOps.ts` (`runChange`/`validateRange`): o
 * servidor continua sendo a barreira e a mensagem dele vence; aqui só se evita pedir o que vai falhar.
 * Limites (60 dias, 6 intervalos) vêm de `convex/lib/schedConstants.ts`, a mesma fonte do servidor.
 */
import { t as tr } from "@lingui/core/macro";
import { ConvexError } from "convex/values";
import { validateIntervals } from "../../convex/lib/schedAvailability";
import { MAX_CLOSURE_DAYS, MAX_EXCEPTION_INTERVALS } from "../../convex/lib/schedConstants";
import { fillVocab } from "./agendaCopy";
import { EXCEPTIONS_COPY, type ExceptionKindKey } from "./agendaExceptionsCopy";
import { diffLocalDays, isValidLocalDate, minutesLabel, parseMinutes, shortDateLabel } from "./agendaZone";
import type { ClosureRow } from "./agendaClosures";
import type { ClosureScope } from "@/components/agenda/views/useResourceClosure";
import type { ResourceKind } from "./agendaTypes";
import type { ClosureReasonCode } from "./agendaClosure";

const t = EXCEPTIONS_COPY;

export const MAX_EXCEPTION_DAYS = MAX_CLOSURE_DAYS;
export { MAX_EXCEPTION_INTERVALS };

export type ExceptionKind = ExceptionKindKey;
export const EXCEPTION_KINDS = ["closed", "custom", "extra", "block"] as const satisfies readonly ExceptionKind[];
export type ExceptionTarget = "resource" | "kind" | "org";

export interface ExceptionAccess {
  /** `agenda:edit`: fecha, abre e bloqueia UM recurso. */
  canEdit: boolean;
  /** `agenda:manage`: também a agenda inteira e um tipo de recurso. */
  canManage: boolean;
}

/** Horários só existem em `custom`, `extra` e `block`; `closed` é o dia inteiro. */
export function kindNeedsRanges(kind: ExceptionKind | null): boolean {
  return kind === "custom" || kind === "extra" || kind === "block";
}

/**
 * Alvos que a pessoa pode escolher: recurso com `edit`; tipo e agenda inteira só com `manage` (o servidor exige
 * `manage` sem `resourceId`). Bloquear intervalo nunca vale para a agenda inteira (o servidor recusa).
 */
/** O servidor recusou porque o período já passou (o dia virou enquanto a folha estava aberta). */
export function isPeriodPast(error: unknown): boolean {
  return error instanceof ConvexError && error.data === "Esse período já passou.";
}

export function allowedTargets(access: ExceptionAccess, kind: ExceptionKind | null): ExceptionTarget[] {
  const out: ExceptionTarget[] = [];
  if (access.canEdit || access.canManage) out.push("resource");
  if (access.canManage) {
    out.push("kind");
    if (kind !== "block") out.push("org");
  }
  return out;
}

export interface RangeDraft {
  start: string;
  end: string;
}

export interface ExceptionDraft {
  kind: ExceptionKind | null;
  target: ExceptionTarget;
  resourceId: string;
  resourceKind: ResourceKind | "";
  from: string;
  to: string;
  ranges: RangeDraft[];
  reasonCode: ClosureReasonCode | "";
  note: string;
}

export function initialDraft(date: string): ExceptionDraft {
  return { kind: null, target: "resource", resourceId: "", resourceKind: "", from: date, to: date, ranges: [], reasonCode: "", note: "" };
}

const DEFAULT_RANGE: RangeDraft = { start: "09:00", end: "12:00" };

/** Troca o tipo: garante um horário inicial onde há horários e um alvo permitido. */
export function withKind(draft: ExceptionDraft, kind: ExceptionKind, access: ExceptionAccess): ExceptionDraft {
  const targets = allowedTargets(access, kind);
  return {
    ...draft,
    kind,
    target: targets.includes(draft.target) ? draft.target : (targets[0] ?? "resource"),
    ranges: kindNeedsRanges(kind) ? (draft.ranges.length > 0 ? draft.ranges : [{ ...DEFAULT_RANGE }]) : [],
  };
}

export type DraftErrors = Partial<Record<"kind" | "target" | "dates" | "ranges", string>>;

/** Converte "HH:MM" em minutos; `null` se algum campo estiver vazio ou inválido. */
export function rangesToIntervals(ranges: readonly RangeDraft[]): Array<{ startMin: number; endMin: number }> | null {
  const out: Array<{ startMin: number; endMin: number }> = [];
  for (const r of ranges) {
    const startMin = parseMinutes(r.start);
    const endMin = parseMinutes(r.end);
    if (startMin === null || endMin === null) return null;
    out.push({ startMin, endMin });
  }
  return out;
}

/** Erros do formulário, na ordem da tela; objeto vazio = pode pedir a prévia. `today` = data de hoje na org. */
export function validateDraft(draft: ExceptionDraft, today: string, access: ExceptionAccess): DraftErrors {
  const errors: DraftErrors = {};
  if (draft.kind === null) {
    errors.kind = t.errors.kind;
    return errors;
  }
  const targets = allowedTargets(access, draft.kind);
  if (!targets.includes(draft.target)) {
    errors.target = draft.kind === "block" && draft.target === "org" ? t.errors.blockNeedsResource : t.errors.target;
  } else if (draft.target === "resource" && !draft.resourceId) {
    errors.target = t.errors.resource;
  } else if (draft.target === "kind" && !draft.resourceKind) {
    errors.target = t.errors.resourceKind;
  }
  if (!isValidLocalDate(draft.from) || !isValidLocalDate(draft.to)) {
    errors.dates = t.errors.dates;
  } else {
    const span = diffLocalDays(draft.from, draft.to) + 1;
    if (span < 1) errors.dates = t.errors.order;
    else if (span > MAX_EXCEPTION_DAYS) errors.dates = fillVocab(t.errors.span, { n: MAX_EXCEPTION_DAYS });
    else if (diffLocalDays(today, draft.to) < 0) errors.dates = t.errors.past;
  }
  if (kindNeedsRanges(draft.kind)) {
    if (draft.ranges.length < 1 || draft.ranges.length > MAX_EXCEPTION_INTERVALS) {
      errors.ranges = fillVocab(t.errors.ranges, { n: MAX_EXCEPTION_INTERVALS });
    } else {
      const intervals = rangesToIntervals(draft.ranges);
      if (intervals === null) errors.ranges = t.errors.time;
      else {
        const ok = validateIntervals(intervals);
        if (!ok.ok) errors.ranges = ok.error;
      }
    }
  }
  return errors;
}

/** Argumentos da prévia e do commit; `null` com erro de formulário. */
export function draftScope(draft: ExceptionDraft, today: string, access: ExceptionAccess): ClosureScope | null {
  if (draft.kind === null || Object.keys(validateDraft(draft, today, access)).length > 0) return null;
  const intervals = kindNeedsRanges(draft.kind) ? rangesToIntervals(draft.ranges) : null;
  return {
    ...(draft.target === "resource" ? { resourceId: draft.resourceId } : {}),
    ...(draft.target === "kind" && draft.resourceKind ? { resourceKind: draft.resourceKind } : {}),
    fromLocalDate: draft.from,
    toLocalDate: draft.to,
    kind: draft.kind,
    ...(intervals ? { intervals } : {}),
  };
}

/** Chave estável do escopo: a prévia só vale para o escopo em que foi pedida. */
export function scopeKey(scope: ClosureScope): string {
  return JSON.stringify([
    scope.resourceId ?? null,
    scope.resourceKind ?? null,
    scope.fromLocalDate,
    scope.toLocalDate ?? scope.fromLocalDate,
    scope.kind ?? "closed",
    (scope.intervals ?? []).map((i) => [i.startMin, i.endMin]),
  ]);
}

/** "09:00–12:00 e 14:00–18:00". */
export function intervalsText(intervals: ReadonlyArray<{ startMin: number; endMin: number }> | undefined): string {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (lista de tamanho variável)
  return (intervals ?? []).map((i) => `${minutesLabel(i.startMin)}–${minutesLabel(i.endMin)}`).join(" e ");
}

/** "qui, 26/11" ou "qui, 26/11 a sex, 27/11". */
export function rangeText(from: string, to: string): string {
  if (from === to) return shortDateLabel(from);
  const start = shortDateLabel(from);
  const end = shortDateLabel(to);
  return tr`${start} a ${end}`;
}

/** Escopo escolhido em palavras ("Sala 1", "Todas as salas", "Toda a agenda"). */
export function targetName(draft: Pick<ExceptionDraft, "target" | "resourceId" | "resourceKind">, resources: ReadonlyArray<{ _id: string; name: string }>): string {
  if (draft.target === "org") return t.scope.org;
  if (draft.target === "kind") return draft.resourceKind ? t.scope.all[draft.resourceKind] : "";
  return resources.find((r) => r._id === draft.resourceId)?.name ?? "";
}

/** Tipo do recurso do alvo, para a prévia (só sala e equipamento realocam sozinhos); `null` = tipo ou agenda inteira. */
export function targetResourceKind(
  draft: Pick<ExceptionDraft, "target" | "resourceId">,
  resources: ReadonlyArray<{ _id: string; kind: ResourceKind }>
): ResourceKind | null {
  if (draft.target !== "resource") return null;
  return resources.find((r) => r._id === draft.resourceId)?.kind ?? null;
}

/** Nome na frase de abertura da prévia: "em Sala 1", "em todas as salas". */
export function impactName(name: string, target: ExceptionTarget): string {
  return target === "kind" ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

/** Rótulo do botão de gravar, pela contagem da prévia (`confirmLabel` é de fechar, o verbo aqui é "Gravar"). */
export function commitLabel(s: { total: number; moved: number; unplaced: number }): string {
  if (s.total === 0) return t.review.confirm.plain;
  if (s.moved > 0 && s.unplaced === 0) return fillVocab(t.review.confirm.move, { n: s.moved });
  return t.review.confirm.anyway;
}

/** Linha de resumo da revisão: "Horário especial · Sala 1 · sáb, 12/12 · 09:00–12:00". */
export function reviewSummary(draft: ExceptionDraft, resources: ReadonlyArray<{ _id: string; name: string }>): string {
  if (draft.kind === null) return "";
  const base = fillVocab(t.review.summaryLine, {
    tipo: t.kinds[draft.kind].label,
    escopo: targetName(draft, resources),
    periodo: rangeText(draft.from, draft.to),
  });
  const ranges = kindNeedsRanges(draft.kind) ? intervalsText(rangesToIntervals(draft.ranges) ?? []) : "";
  return ranges ? `${base} · ${ranges}` : base;
}

type WarnRow = Pick<ClosureRow, "localDate" | "kind" | "scopeType" | "resourceId" | "resourceKind">;

/**
 * A linha `r` fica no MESMO nível de `draft` em `applyLevel` (`schedAvailability`)? O nível de cima reúne a agenda
 * inteira e o tipo de recurso (uma linha de tipo só pesa sobre recursos desse tipo); o do recurso é por recurso.
 */
function sameLevel(draft: ExceptionDraft, r: WarnRow): boolean {
  if (draft.target === "resource") return r.scopeType === "resource" && r.resourceId === draft.resourceId;
  if (r.scopeType === "resource") return false;
  if (draft.target === "org" || r.scopeType === "org") return true;
  return r.resourceKind === draft.resourceKind;
}

const listDates = (dates: readonly string[]) => {
  const labels = [...new Set(dates)].sort().map(shortDateLabel);
  if (labels.length <= 1) return labels[0] ?? "";
  const head = labels.slice(0, -1).join(", ");
  const last = labels[labels.length - 1];
  return tr`${head} e ${last}`;
};

/**
 * Avisos de quem já tem exceção na mesma data e no mesmo nível (não bloqueiam): `custom` onde já há `custom` ou
 * `extra` SOMA os horários, e `custom`/`extra` em dia FECHADO no mesmo nível não muda nada. Com período de vários
 * dias, o aviso cita as datas afetadas.
 */
export function exceptionWarnings(draft: ExceptionDraft, rows: ReadonlyArray<WarnRow>, resources: ReadonlyArray<{ _id: string; name: string }>): string[] {
  if ((draft.kind !== "custom" && draft.kind !== "extra") || !isValidLocalDate(draft.from) || !isValidLocalDate(draft.to)) return [];
  if (diffLocalDays(draft.from, draft.to) < 0) return [];
  if (draft.target === "resource" && !draft.resourceId) return [];
  if (draft.target === "kind" && !draft.resourceKind) return [];
  const inRange = rows.filter((r) => r.localDate >= draft.from && r.localDate <= draft.to && sameLevel(draft, r));
  const many = draft.from !== draft.to;
  const withDates = (text: string, hit: readonly WarnRow[]) => {
    if (!many) return text;
    const days = listDates(hit.map((r) => r.localDate));
    return tr`${text} Dias: ${days}.`;
  };
  const out: string[] = [];
  if (draft.kind === "custom") {
    const customs = inRange.filter((r) => r.kind === "custom");
    if (customs.length > 0) out.push(withDates(t.warnings.customExists, customs));
    const extras = inRange.filter((r) => r.kind === "extra");
    if (extras.length > 0) out.push(withDates(t.warnings.extraExists, extras));
  }
  const closed = inRange.filter((r) => r.kind === "closed");
  if (closed.length > 0) out.push(withDates(fillVocab(t.warnings.closedFor, { alvo: targetName(draft, resources) }), closed));
  return out;
}
