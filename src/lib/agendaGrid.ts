/**
 * Agenda v2 (B3): modelo PURO da visão do dia por recurso. Recebe o que `listAgendaDay` devolve (mais os
 * compromissos internos) e devolve colunas, faixas por capacidade, janela de horas e a lista "Sem lugar".
 * Tudo no FUSO DA ORG (`agendaZone`), nunca o do navegador; `now` entra por argumento.
 *
 * Regras:
 *  - Só agendamentos que ocupam horário (`statusMeta.active`) entram na grade; cancelado e remarcado ficam
 *    de fora, "faltou" só aparece na lista.
 *  - Sala dupla: `colunas = max(faixas do cluster, capacidade)`, então um agendamento sozinho numa sala
 *    de capacidade 2 ocupa metade da largura. Acima da capacidade as faixas crescem e o indicador vira erro.
 *  - Agendamento sem recurso alocado do tipo agrupado e com recurso em conflito vai para "Sem lugar".
 *  - `view_own`: os blocos `busy` entram como "Ocupado", sem dado algum (o servidor já omite o resto).
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { gridHourRange, layoutOverlaps, MIN_EVENT_MINUTES } from "./agendaLayout";
import { isExpiredProposal, statusMeta } from "./agendaStatus";
import type { ResourceKind, SchedAppointmentView } from "./agendaTypes";
import { addLocalDays, diffLocalDays, zonedDayBounds, zonedMinutes, zonedToday } from "./agendaZone";

export type GroupBy = "room" | "person";

export interface MsInterval {
  start: number;
  end: number;
}

export interface DayResource {
  _id: string;
  kind: ResourceKind;
  name: string;
  capacity: number;
  /** Só pessoas do mesmo grupo dividem: com alguém dentro, não há vaga livre para outro cliente. */
  sharedOnlyWithinParty?: boolean;
  sortOrder: number;
  teamMemberId?: string;
  open: MsInterval[];
  closed: boolean;
  blocks: MsInterval[];
}

export interface BusyBlock {
  resourceIds: string[];
  start: number;
  end: number;
}

/**
 * Motivos do fechamento (cópia de `CLOSURE_REASON_LABELS` em `agendaClosures`, que o teste confere): importar
 * aquele módulo daqui o separava num chunk compartilhado com as Configurações (o pré-carregamento delas crescia).
 */
export const CLOSURE_REASON_TEXT = defineCopy(() => ({
  no_staff: t`Sem equipe`,
  maintenance: t`Manutenção`,
  day_off: t`Folga`,
  holiday: t`Feriado`,
  other: t`Outro motivo`,
}) as const);

export interface DayException {
  resourceId?: string;
  resourceKind?: ResourceKind;
  mode: "closed" | "custom" | "extra" | "block";
  reasonCode?: keyof typeof CLOSURE_REASON_TEXT;
  /** Ausente para quem só vê os próprios (o servidor omite). */
  reason?: string;
}

/** O que a grade lê de um agendamento (subconjunto de `SchedAppointmentView`). */
export type GridAppointment = Pick<
  SchedAppointmentView,
  "_id" | "serviceName" | "startTime" | "endTime" | "status" | "origin" | "resources" | "localDate"
> &
  Partial<Pick<SchedAppointmentView, "contactName" | "guestName" | "conversationId" | "needsAttention" | "kind" | "serviceId" | "depositPaid">>;

/** Compromisso interno ou tarefa (`calendar.getEvents`), já normalizado. */
export interface InternalItem {
  id: string;
  title: string;
  startTime: number;
  endTime: number;
  eventType: string;
  source: "event" | "task";
  allDay: boolean;
  assigneeName?: string;
  /** Responsável e participantes (ids de membro): decidem em que coluna de profissional o item aparece. */
  memberIds: string[];
  canEdit?: boolean;
  /** `scheduled`, `completed` ou `cancelled` (concluído e cancelado não se arrastam). */
  status?: string;
}

/** Resposta de `calendar.getEventsWithMeta`: itens + se a leitura bateu o teto (`truncated`). Resposta fora do formato = vazio. */
export function readInternalMeta(raw: unknown): { items: unknown[]; truncated: boolean } | undefined {
  if (raw === undefined) return undefined;
  const r = raw as { items?: unknown; truncated?: unknown } | null;
  return { items: Array.isArray(r?.items) ? r.items : [], truncated: r?.truncated === true };
}

/** `getEvents` devolve `any`: aceita só o que tem id, título e horário válidos. */
export function toInternalItems(raw: readonly unknown[] | undefined | null): InternalItem[] {
  const out: InternalItem[] = [];
  for (const r of raw ?? []) {
    const e = r as Record<string, unknown> | null;
    if (!e || typeof e._id !== "string" || typeof e.startTime !== "number") continue;
    const end = typeof e.endTime === "number" && e.endTime >= e.startTime ? e.endTime : e.startTime;
    const assignee = e.assignee as { name?: unknown } | null | undefined;
    const ids = new Set<string>();
    if (typeof e.assignedTo === "string") ids.add(e.assignedTo);
    for (const a of Array.isArray(e.attendees) ? e.attendees : []) {
      if (typeof a === "string") ids.add(a);
      else if (a && typeof (a as { _id?: unknown })._id === "string") ids.add((a as { _id: string })._id);
    }
    out.push({
      id: e._id,
      title: typeof e.title === "string" && e.title.trim() ? e.title : t`Sem título`,
      startTime: e.startTime,
      endTime: end,
      eventType: typeof e.eventType === "string" ? e.eventType : "other",
      source: e._source === "task" ? "task" : "event",
      allDay: e.allDay === true,
      assigneeName: typeof assignee?.name === "string" ? assignee.name : undefined,
      memberIds: [...ids],
      canEdit: typeof e.canEdit === "boolean" ? e.canEdit : undefined,
      status: typeof e.status === "string" ? e.status : undefined,
    });
  }
  return out.sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
}

/**
 * Itens internos que tocam o DIA local da org. A busca de `getEvents` recua um dia de propósito (para trazer o
 * que começou ontem e cruza a meia-noite), então o recorte por dia é feito UMA vez, aqui, e a mesma lista vai
 * para a grade, a lista e os chips "Dia inteiro". Com horário e dia inteiro vale a sobreposição com `[início, fim)`
 * do dia no fuso da org; item sem duração conta se começa dentro do dia.
 */
export function filterInternalForDay(items: readonly InternalItem[], localDate: string, tz: string): InternalItem[] {
  const b = zonedDayBounds(localDate, tz);
  return items.filter((e) =>
    e.endTime <= e.startTime ? e.startTime >= b.start && e.startTime < b.end : e.startTime < b.end && e.endTime > b.start
  );
}

/** Quantos itens internos tocam cada dia de `[from, to]` (indicador do mês). */
export function internalCountsByDay(items: readonly InternalItem[], from: string, to: string, tz: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (let d = from; diffLocalDays(d, to) >= 0; d = addLocalDays(d, 1)) {
    const n = filterInternalForDay(items, d, tz).length;
    if (n > 0) out[d] = n;
  }
  return out;
}

/** Hora cheia ou meia hora seguinte ao instante, no fuso da org (máx. 23:30): início sugerido de "Novo compromisso". */
export function nextHalfHour(now: number, tz: string): { hour: number; minute: number } {
  const m = zonedMinutes(now, tz);
  const next = Math.min(23 * 60 + 30, Math.ceil((m + 1) / 30) * 30);
  return { hour: Math.floor(next / 60), minute: next % 60 };
}

export interface DayInput {
  timezone: string;
  localDate: string;
  resources: readonly DayResource[];
  appointments: readonly GridAppointment[];
  busy: readonly BusyBlock[];
  exceptions: readonly DayException[];
}

// ---------------------------------------------------------------------------
// Minutos do dia no fuso da org
// ---------------------------------------------------------------------------

export interface MinuteSpan {
  startMin: number;
  endMin: number;
}

/** Trecho do instante `[startMs, endMs)` dentro do dia local, em minutos (0..1440), ou `null` se não toca o dia. */
export function daySpan(startMs: number, endMs: number, localDate: string, tz: string): MinuteSpan | null {
  const b = zonedDayBounds(localDate, tz);
  const zero = endMs <= startMs;
  if (zero ? startMs < b.start || startMs >= b.end : !(startMs < b.end && endMs > b.start)) return null;
  const startMin = startMs < b.start ? 0 : zonedMinutes(startMs, tz);
  const endMin = zero ? startMin : endMs >= b.end ? 1440 : zonedMinutes(endMs, tz);
  return { startMin, endMin: Math.max(endMin, startMin) };
}

// ---------------------------------------------------------------------------
// Itens da grade
// ---------------------------------------------------------------------------

export type GridItem =
  | { kind: "appointment"; id: string; startMin: number; endMin: number; appointment: GridAppointment; conflict: boolean; expired: boolean }
  | { kind: "busy"; id: string; startMin: number; endMin: number }
  | { kind: "internal"; id: string; startMin: number; endMin: number; internal: InternalItem };

export interface PlacedItem {
  item: GridItem;
  /** Faixa (0-based) e total de faixas do cluster, já com a capacidade. */
  column: number;
  columns: number;
  /** Mais agendamentos simultâneos que a capacidade neste trecho (compromisso interno não conta). */
  over: boolean;
}

export interface ColumnLoad {
  used: number;
  /** "now": ocupação do minuto atual (só hoje, dentro do dia); "peak": maior simultaneidade do dia. */
  basis: "now" | "peak";
}

export interface GridColumn {
  key: string;
  /** `null`: colunas sem recurso (compromissos internos, "sem sala"). */
  resource: DayResource | null;
  kind: "resource" | "unassigned" | "internal";
  label: string;
  capacity: number;
  closed: boolean;
  closedReason: string | null;
  placed: PlacedItem[];
  /** Fora do expediente (esmaecido), dentro da janela. */
  offHours: MinuteSpan[];
  /** Bloqueios de horário do recurso. */
  blocked: MinuteSpan[];
  /**
   * Compromissos de DIA INTEIRO de quem é o profissional da coluna (só no agrupamento por profissional): o dia
   * está tomado, então a grade os mostra como faixa cobrindo a coluna e a coluna não parece livre.
   */
  allDayBands: InternalItem[];
  load: ColumnLoad;
  /** Maior simultaneidade de agendamentos no dia; acima da capacidade o cabeçalho avisa sempre. */
  peak: number;
}

export interface DayGridModel {
  columns: GridColumn[];
  /** Agendamentos em conflito ou sem o recurso do tipo agrupado ("Sem lugar"). */
  noPlace: GridAppointment[];
  /** Compromissos de dia inteiro (chips acima da grade). */
  allDay: InternalItem[];
  window: { startHour: number; endHour: number };
  /** Expediente dos recursos mostrados (minutos), para a rolagem inicial; padrão 08:00–18:00. */
  openStartMin: number;
  openEndMin: number;
  /** Primeiro item do dia (minuto), ou `null` sem itens. */
  firstItemMin: number | null;
  /** Minuto atual no fuso da org quando o dia é hoje; senão `null`. */
  nowMin: number | null;
  /** Há agendamento ou compromisso no dia (para o estado vazio). */
  empty: boolean;
}

const DEFAULT_OPEN_START_HOUR = 8;
const DEFAULT_OPEN_END_HOUR = 18;

/** Agendamento que ocupa horário e aparece na grade. */
export function isOnGrid(status: string): boolean {
  return statusMeta(status).active;
}

/** Aparece na lista: tudo menos cancelado e remarcado. */
export function isOnList(status: string): boolean {
  return status !== "cancelled" && status !== "rescheduled";
}

export function appointmentLabel(a: Pick<GridAppointment, "contactName" | "guestName">): string {
  return a.contactName?.trim() || a.guestName?.trim() || t`Sem nome`;
}

/** Motivo do fechamento do dia: texto livre, depois o código; `null` se nada foi gravado (ou não pode ver). */
export function closedReasonOf(resource: Pick<DayResource, "_id" | "kind">, exceptions: readonly DayException[]): string | null {
  const match = exceptions.find(
    (e) =>
      e.mode === "closed" &&
      (e.resourceId === resource._id || (e.resourceId === undefined && (e.resourceKind === undefined || e.resourceKind === resource.kind)))
  );
  if (!match) return null;
  const free = match.reason?.trim();
  if (free) return free;
  return match.reasonCode ? CLOSURE_REASON_TEXT[match.reasonCode] : null;
}

/** Complemento de `spans` dentro de `[from, to]` (intervalos ordenados e unidos antes). */
export function complementSpans(spans: readonly MinuteSpan[], from: number, to: number): MinuteSpan[] {
  const sorted = spans
    .map((s) => ({ startMin: Math.max(from, s.startMin), endMin: Math.min(to, s.endMin) }))
    .filter((s) => s.endMin > s.startMin)
    .sort((a, b) => a.startMin - b.startMin);
  const out: MinuteSpan[] = [];
  let cursor = from;
  for (const s of sorted) {
    if (s.startMin > cursor) out.push({ startMin: cursor, endMin: s.startMin });
    cursor = Math.max(cursor, s.endMin);
  }
  if (cursor < to) out.push({ startMin: cursor, endMin: to });
  return out;
}

function spansOf(intervals: readonly MsInterval[], localDate: string, tz: string): MinuteSpan[] {
  const out: MinuteSpan[] = [];
  for (const i of intervals) {
    const s = daySpan(i.start, i.end, localDate, tz);
    if (s && s.endMin > s.startMin) out.push(s);
  }
  return out;
}

/** Simultâneos num minuto (`[start, end)`). */
export function concurrencyAt(items: readonly Pick<GridItem, "startMin" | "endMin">[], min: number): number {
  let n = 0;
  for (const i of items) if (i.startMin <= min && min < Math.max(i.endMin, i.startMin + 1)) n++;
  return n;
}

export function peakConcurrency(items: readonly Pick<GridItem, "startMin" | "endMin">[]): number {
  let peak = 0;
  for (const i of items) peak = Math.max(peak, concurrencyAt(items, i.startMin));
  return peak;
}

/** Ocupação mostrada no cabeçalho da coluna: agora (hoje, dentro do dia) ou o pico do dia. */
export function columnLoad(items: readonly Pick<GridItem, "startMin" | "endMin">[], nowMin: number | null): ColumnLoad {
  if (nowMin !== null) return { used: concurrencyAt(items, nowMin), basis: "now" };
  return { used: peakConcurrency(items), basis: "peak" };
}

/** Itens que ocupam a capacidade (compromisso interno não conta para "acima da capacidade"). */
const isReal = (i: Pick<GridItem, "kind">) => i.kind !== "internal";

/** Faixas de um recurso: sobreposição em clusters, mas nunca menos faixas que a capacidade. */
export function layoutLanes(items: readonly GridItem[], capacity: number): PlacedItem[] {
  const cap = Number.isFinite(capacity) && capacity >= 1 ? Math.floor(capacity) : 1;
  const byId = new Map(items.map((i) => [i.id, i]));
  const real = items.filter(isReal);
  const overOf = (i: GridItem): boolean => {
    if (!isReal(i)) return false;
    const points = [i.startMin, ...real.filter((o) => o.startMin > i.startMin && o.startMin < Math.max(i.endMin, i.startMin + 1)).map((o) => o.startMin)];
    return points.some((p) => concurrencyAt(real, p) > cap);
  };
  return layoutOverlaps(items.map((i) => ({ id: i.id, startMin: i.startMin, endMin: i.endMin }))).map((l) => {
    const item = byId.get(l.id)!;
    return { item, column: l.column, columns: Math.max(l.columns, cap), over: overOf(item) };
  });
}

/** Janelas de funcionamento (em minutos) dos recursos mostrados; vazio se nada abre. */
function openWindowHours(resources: readonly DayResource[], localDate: string, tz: string): { startHour: number; endHour: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of resources) {
    if (r.closed) continue;
    for (const s of spansOf(r.open, localDate, tz)) {
      lo = Math.min(lo, s.startMin);
      hi = Math.max(hi, s.endMin);
    }
  }
  if (!Number.isFinite(lo)) return { startHour: DEFAULT_OPEN_START_HOUR, endHour: DEFAULT_OPEN_END_HOUR };
  return { startHour: Math.floor(lo / 60), endHour: Math.ceil(hi / 60) };
}

function toAppointmentItem(a: GridAppointment, day: DayInput, conflict: boolean, now: number): GridItem | null {
  const span = daySpan(a.startTime, a.endTime, day.localDate, day.timezone);
  if (!span) return null;
  const expired = isExpiredProposal(a, now);
  // Proposta vencida já soltou a vaga (o horário passou): "Vencida" explica, "sem lugar" confundiria.
  return { kind: "appointment", id: `appt:${a._id}`, startMin: span.startMin, endMin: span.endMin, appointment: a, conflict: conflict && !expired, expired };
}

/** Sentinela da coluna "sem recurso deste tipo". */
export const UNASSIGNED_KEY = "unassigned";
export const INTERNAL_KEY = "internal";

export function kindLabel(groupBy: GroupBy): { one: string; unassigned: string } {
  return groupBy === "room" ? { one: t`sala`, unassigned: t`Sem sala` } : { one: t`profissional`, unassigned: t`Sem profissional` };
}

/** Constrói o modelo da grade do dia. */
export function buildDayGridModel(input: {
  day: DayInput;
  internal: readonly InternalItem[];
  groupBy: GroupBy;
  now: number;
  /** As 24 horas (a grade abre rolada no expediente); padrão: só o expediente, ampliado para caber qualquer item. */
  fullDay?: boolean;
}): DayGridModel {
  const { day, groupBy, now } = input;
  const tz = day.timezone;
  const kindOf = new Map(day.resources.map((r) => [r._id, r.kind]));
  const shown = day.resources.filter((r) => r.kind === groupBy);
  const nowMin = zonedToday(now, tz) === day.localDate ? zonedMinutes(now, tz) : null;

  const byColumn = new Map<string, GridItem[]>(shown.map((r) => [r._id, []]));
  const unassigned: GridItem[] = [];
  const noPlace: GridAppointment[] = [];

  for (const a of day.appointments) {
    if (!isOnGrid(a.status)) continue;
    const allocatedOfKind = a.resources.filter((r) => r.allocated && kindOf.get(r.resourceId) === groupBy);
    const conflict = a.resources.some((r) => !r.allocated);
    if (allocatedOfKind.length > 0) {
      for (const r of allocatedOfKind) {
        const item = toAppointmentItem(a, day, conflict, now);
        if (item) byColumn.get(r.resourceId)?.push({ ...item, id: `appt:${a._id}:${r.resourceId}` });
      }
    } else if (conflict || a.resources.length === 0) {
      noPlace.push(a);
    } else {
      const item = toAppointmentItem(a, day, false, now);
      if (item) unassigned.push(item);
    }
  }
  for (const [idx, b] of day.busy.entries()) {
    const span = daySpan(b.start, b.end, day.localDate, tz);
    if (!span) continue;
    for (const rid of b.resourceIds) {
      if (byColumn.has(rid)) byColumn.get(rid)!.push({ kind: "busy", id: `busy:${idx}:${rid}`, startMin: span.startMin, endMin: span.endMin });
    }
  }

  const allDay: InternalItem[] = [];
  const bandsByColumn = new Map<string, InternalItem[]>();
  const timedInternal: GridItem[] = [];
  const ownerColumns = new Map<string, string[]>();
  if (groupBy === "person") {
    for (const r of shown) if (r.teamMemberId) ownerColumns.set(r.teamMemberId, [...(ownerColumns.get(r.teamMemberId) ?? []), r._id]);
  }
  for (const e of input.internal) {
    if (e.allDay) {
      allDay.push(e);
      for (const rid of new Set(e.memberIds.flatMap((m) => ownerColumns.get(m) ?? []))) {
        bandsByColumn.set(rid, [...(bandsByColumn.get(rid) ?? []), e]);
      }
      continue;
    }
    const span = daySpan(e.startTime, e.endTime, day.localDate, tz);
    if (!span) continue;
    const base = { kind: "internal" as const, startMin: span.startMin, endMin: span.endMin, internal: e };
    // Por profissional, o compromisso vai para a coluna de quem é dono (responsável ou participante) e a coluna
    // não parece livre; o que não tem dono-recurso fica na coluna "Compromissos e tarefas".
    const owners = new Set(e.memberIds.flatMap((m) => ownerColumns.get(m) ?? []));
    if (owners.size > 0) {
      for (const rid of owners) byColumn.get(rid)?.push({ ...base, id: `${e.source}:${e.id}:${rid}` });
    } else timedInternal.push({ ...base, id: `${e.source}:${e.id}` });
  }

  // Janela de horas: a do expediente, ampliada para caber qualquer item.
  const segments: MinuteSpan[] = [];
  for (const items of byColumn.values()) segments.push(...items);
  segments.push(...unassigned, ...timedInternal);
  const base = openWindowHours(shown, day.localDate, tz);
  const window = input.fullDay ? { startHour: 0, endHour: 24 } : gridHourRange(segments, base);
  const fromMin = window.startHour * 60;
  const toMin = window.endHour * 60;

  const columns: GridColumn[] = shown.map((r) => {
    const items = byColumn.get(r._id) ?? [];
    const closed = r.closed;
    const openSpans = spansOf(r.open, day.localDate, tz);
    const blocked = spansOf(r.blocks, day.localDate, tz);
    return {
      key: `res:${r._id}`,
      resource: r,
      kind: "resource",
      label: r.name,
      capacity: r.capacity,
      closed,
      closedReason: closed ? closedReasonOf(r, day.exceptions) : null,
      placed: layoutLanes(items, r.capacity),
      offHours: closed ? [] : complementSpans([...openSpans, ...blocked], fromMin, toMin),
      blocked: closed ? [] : blocked,
      allDayBands: bandsByColumn.get(r._id) ?? [],
      load: columnLoad(items.filter(isReal), nowMin),
      peak: peakConcurrency(items.filter(isReal)),
    };
  });
  if (unassigned.length > 0) {
    columns.push({
      key: UNASSIGNED_KEY,
      resource: null,
      kind: "unassigned",
      label: kindLabel(groupBy).unassigned,
      capacity: 1,
      closed: false,
      closedReason: null,
      placed: layoutLanes(unassigned, 1),
      offHours: [],
      blocked: [],
      allDayBands: [],
      load: columnLoad(unassigned, nowMin),
      peak: peakConcurrency(unassigned),
    });
  }
  if (timedInternal.length > 0) {
    columns.push({
      key: INTERNAL_KEY,
      resource: null,
      kind: "internal",
      label: t`Compromissos e tarefas`,
      capacity: 1,
      closed: false,
      closedReason: null,
      placed: layoutLanes(timedInternal, 1),
      offHours: [],
      blocked: [],
      allDayBands: [],
      load: { used: 0, basis: "peak" },
      peak: 0,
    });
  }

  const empty =
    noPlace.length === 0 && allDay.length === 0 && columns.every((c) => c.placed.length === 0) && day.appointments.every((a) => !isOnGrid(a.status));
  const firstItemMin = segments.length > 0 ? Math.min(...segments.map((i) => i.startMin)) : null;
  return { columns, noPlace, allDay, window, openStartMin: base.startHour * 60, openEndMin: base.endHour * 60, firstItemMin, nowMin, empty };
}

// ---------------------------------------------------------------------------
// Geometria e cliques
// ---------------------------------------------------------------------------

export const HOUR_PX = 60;
const SNAP_MIN = 15;

/** Topo e altura (px) de um item; a altura mínima mostra ao menos uma linha de texto. */
export function blockGeometry(startMin: number, endMin: number, windowStartHour: number, hourPx = HOUR_PX): { top: number; height: number } {
  const top = ((startMin - windowStartHour * 60) / 60) * hourPx;
  const shown = Math.max(endMin - startMin, MIN_EVENT_MINUTES);
  return { top, height: (shown / 60) * hourPx };
}

/** Minuto do dia (arredondado para baixo, de 15 em 15) de um clique a `offsetY` px do topo da coluna. */
export function minuteFromOffset(offsetY: number, windowStartHour: number, windowEndHour: number, hourPx = HOUR_PX): number {
  const raw = windowStartHour * 60 + (Math.max(0, offsetY) / hourPx) * 60;
  const snapped = Math.floor(raw / SNAP_MIN) * SNAP_MIN;
  return Math.min(Math.max(snapped, windowStartHour * 60), windowEndHour * 60 - SNAP_MIN);
}

const TAP_SNAP_MIN = 30;

export interface TapBounds {
  /** Minutos em que a coluna (re)abre: abertura do expediente ou fim de um bloqueio. */
  openStarts?: readonly number[];
  /** O que ocupa a coluna; só vale junto de `seats` (coluna de um recurso só). */
  busy?: readonly { startMin: number; endMin: number }[];
  /** Vagas simultâneas da coluna. */
  seats?: number;
}

/**
 * Minuto do TOQUE ou clique num vazio da grade: a hora cheia na metade de cima do quadrado, a meia hora na de
 * baixo (o arrasto segue de 15 em 15, em `minuteFromOffset`). Se o começo dessa meia hora cai antes da abertura
 * da coluna ou dentro de um horário cheio que já acabou no ponto tocado, vale a abertura ou o fim dele.
 */
export function tapMinuteFromOffset(offsetY: number, windowStartHour: number, windowEndHour: number, hourPx = HOUR_PX, bounds: TapBounds = {}): number {
  const first = windowStartHour * 60;
  const raw = first + (Math.max(0, offsetY) / hourPx) * 60;
  const snapped = Math.min(Math.max(Math.floor(raw / TAP_SNAP_MIN) * TAP_SNAP_MIN, first), windowEndHour * 60 - TAP_SNAP_MIN);
  const reached = (m: number) => m > snapped && m <= raw;
  const minute = Math.max(snapped, ...(bounds.openStarts ?? []).filter(reached));
  const { busy = [], seats } = bounds;
  if (seats === undefined) return minute;
  const full = (m: number) => concurrencyAt(busy, m) >= seats;
  if (!full(minute)) return minute;
  const freed = busy.map((b) => b.endMin).filter((m) => m > minute && m <= raw && !full(m));
  return freed.length > 0 ? Math.min(...freed) : minute;
}

/** Linhas que o nome ocupa quebrando por palavra, com `perLine` letras por linha (palavra maior que a linha é partida). */
function linesFor(label: string, perLine: number): number {
  let lines = 1;
  let used = 0;
  for (const word of label.split(/\s+/)) {
    const next = used === 0 ? word.length : used + 1 + word.length;
    if (next <= perLine) used = next;
    else if (word.length <= perLine) {
      lines++;
      used = word.length;
    } else return Infinity;
  }
  return lines;
}

/**
 * Nomes do cabeçalho em coluna estreita: quando algum de um grupo que começa pela mesma palavra não cabe em duas
 * linhas, o grupo perde o começo comum ("Consultório Azul" vira "Azul"). Quem não tem grupo, ou ficaria igual a
 * outro, mantém o nome inteiro. A tela mantém o nome completo para o leitor de tela.
 */
export function shortColumnLabels(labels: readonly string[], perLine: number): string[] {
  const words = labels.map((l) => l.trim().split(/\s+/));
  const head = (w: string[]) => w[0].toLocaleLowerCase("pt-BR");
  const out = labels.map((label, i) => {
    const group = words.filter((w) => head(w) === head(words[i]));
    if (group.length < 2 || group.every((w) => linesFor(w.join(" "), perLine) <= 2)) return label;
    let common = 0;
    while (group.every((w) => w.length > common + 1 && w[common].toLocaleLowerCase("pt-BR") === group[0][common].toLocaleLowerCase("pt-BR"))) common++;
    return common === 0 ? label : words[i].slice(common).join(" ");
  });
  return out.map((s, i) => (out.some((o, j) => j !== i && o === s) ? labels[i] : s));
}

/** Altura total da grade (px). */
export function gridHeight(window: { startHour: number; endHour: number }, hourPx = HOUR_PX): number {
  return (window.endHour - window.startHour) * hourPx;
}

/** Posição (px) da linha do "agora", ou `null` fora da janela. */
export function nowLineTop(nowMin: number | null, window: { startHour: number; endHour: number }, hourPx = HOUR_PX): number | null {
  if (nowMin === null) return null;
  if (nowMin < window.startHour * 60 || nowMin > window.endHour * 60) return null;
  return ((nowMin - window.startHour * 60) / 60) * hourPx;
}

/** Rótulos do eixo: uma hora por linha ("08:00"). */
export function hourLabels(window: { startHour: number; endHour: number }): number[] {
  return Array.from({ length: Math.max(0, window.endHour - window.startHour) }, (_, i) => window.startHour + i);
}

// ---------------------------------------------------------------------------
// Vagas livres ("+ livre até 11:00")
// ---------------------------------------------------------------------------

export interface FreeGap {
  startMin: number;
  endMin: number;
}

/**
 * Trechos do expediente em que o recurso ainda tem vaga (ocupação < capacidade), a partir de `fromMin`
 * (padrão: o dia todo), com pelo menos `minLenMin` de duração. Coluna fechada = nenhum.
 */
export function freeGaps(
  column: Pick<GridColumn, "resource" | "closed" | "placed" | "capacity"> & Partial<Pick<GridColumn, "allDayBands">>,
  localDate: string,
  tz: string,
  { fromMin = 0, minLenMin = 30 }: { fromMin?: number; minLenMin?: number } = {}
): FreeGap[] {
  const r = column.resource;
  // Dia inteiro tomado por um compromisso: nada de "+ livre".
  if (!r || column.closed || (column.allDayBands?.length ?? 0) > 0) return [];
  const open = spansOf(r.open, localDate, tz);
  const items = column.placed.map((p) => p.item);
  const points = new Set<number>([fromMin]);
  for (const s of open) {
    points.add(s.startMin);
    points.add(s.endMin);
  }
  for (const i of items) {
    points.add(i.startMin);
    points.add(i.endMin);
  }
  const sorted = [...points].filter((p) => p >= fromMin).sort((a, b) => a - b);
  const seats = r.sharedOnlyWithinParty === true ? 1 : column.capacity;
  const gaps: FreeGap[] = [];
  for (let k = 0; k < sorted.length - 1; k++) {
    const a = sorted[k];
    const b = sorted[k + 1];
    const insideOpen = open.some((s) => s.startMin <= a && b <= s.endMin);
    if (!insideOpen || concurrencyAt(items, a) >= seats) continue;
    const last = gaps[gaps.length - 1];
    if (last && last.endMin === a) last.endMin = b;
    else gaps.push({ startMin: a, endMin: b });
  }
  return gaps.filter((g) => g.endMin - g.startMin >= minLenMin);
}
