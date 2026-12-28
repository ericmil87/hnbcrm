/**
 * Agenda v2 — QUERIES (A3a). As mutations de marcação vêm do A3b (`schedulingMutations.ts`); a
 * configuração está em `schedulingConfig.ts`. Todas as funções daqui:
 *  - exigem `agenda` (`view_own` ou mais) SEM lançar: sem permissão, de outra org, sem login ou com o
 *    módulo `scheduling` desligado devolvem vazio/`null` (a tela decide o que mostrar);
 *  - `view_own` só enxerga agendamento em que o membro é o recurso-pessoa (retrato `resources[]`) ou o
 *    criador; `view_all` ou mais vê tudo;
 *  - nunca usam `Date.now()` nem `.filter()`: o relógio entra por `now`, tudo é por índice com teto;
 *  - nunca fazem `db.get` de lead/contato/membro por linha (a grade lê só `schedAppointments`, que
 *    carrega `contactName` e `resources` denormalizados).
 * Docs: docs/architecture/agenda.md.
 */
import { canAccessConversation, canSeeContactId, canSeeLeadId } from "./lib/memberScopeDb";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { contactDisplayName } from "./lib/campaignAudience";
import { hasPermission } from "./lib/permissions";
import { unambiguousContactByName } from "./lib/schedContactLink";
import { formatPhoneForDisplay } from "./lib/phone";
import { computeDayAvailability, MAX_BLOCK_MIN, usableIntervals } from "./lib/schedAvailability";
import {
  type AgendaReader,
  appointmentVisibility,
  hideUnseenConversations,
  isSchedulingOn,
  personResourceIdsOf,
  resolveAgendaReader,
  withMemberScope,
} from "./lib/schedRead";
import { acceptsDepositReceipt, depositRowOf, isDepositOpen, partyPrincipal, readPartyRows } from "./lib/schedBookingOps";
import { depositApplies } from "./lib/schedDepositOps";
import { searchSlots } from "./lib/schedSearch";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { ACTIVE_STATUSES } from "./lib/schedStatus";
import { addLocalDays, assertValidTimezone, dayBounds, diffLocalDays, isValidLocalDate, type LocalDate, localDateOf } from "./lib/schedTime";
import {
  appointmentDetailValidator,
  appointmentRowValidator,
  exceptionDocValidator,
  actorLabel,
  creatorLabelFromOrigin,
  type Slot,
  slotValidator,
  statusActorValidator,
  toAppointmentDetail,
  toAppointmentRow,
  type AppointmentRow,
} from "./lib/schedViews";
import { getLeadRef } from "./lib/leadRef";
import schema from "./schema";
import {
  compareParty,
  emptyAgendaDay,
  emptyTodayAppointments,
  ownResourceIds,
  readAgendaDay,
  readAgendaPending,
  readTodayAppointments,
  scanVisible,
} from "./lib/schedAgendaReads";

const MAX_RANGE_DAYS = 35;
const DAY_APPOINTMENTS_CAP = 200;
/** Documentos lidos da faixa que antecede o dia (agendamentos que podem cruzar a meia-noite); na grade da semana, por status ativo. */
const CROSSING_READ_CAP = 50;
const RANGE_STATUS_CAP = 800;
const RANGE_EXCEPTIONS_CAP = 1000;
const CLOSED_DAYS_MAX = 42;
const PENDING_CAP = 50;
/** Documentos lidos (no máximo) por seção quando o filtro de visibilidade é aplicado depois do índice. */
const VISIBLE_READ_CAP = 300;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const ACTIVE = new Set<string>(ACTIVE_STATUSES);

type Kind = "person" | "room" | "equipment";

function assertRange(from: LocalDate, to: LocalDate, max: number): void {
  if (!isValidLocalDate(from) || !isValidLocalDate(to)) throw new ConvexError("Data inválida: use o formato AAAA-MM-DD.");
  const span = diffLocalDays(from, to) + 1;
  if (span < 1) throw new ConvexError("A data final precisa ser igual ou depois da inicial.");
  if (span > max) throw new ConvexError(`O período aceita no máximo ${max} dias.`);
}

/**
 * Leitor + módulo ligado, ou `null` (resposta vazia). Com a Carteira por responsável aplicada
 * (`withMemberScope`): o membro restrito nunca pega o ramo `view_all` e vê, além dos próprios, os
 * agendamentos de lead/conversa/contato da carteira; o resto vira a ocupação anônima de sempre.
 */
async function readerIfOn(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<AgendaReader | null> {
  const reader = await resolveAgendaReader(ctx, organizationId, "view_own");
  if (!reader) return null;
  if (!(await isSchedulingOn(ctx, organizationId))) return null;
  return await withMemberScope(ctx, reader);
}


/**
 * Junta fluxos JÁ ordenados por `(startTime, _creationTime)` (um por status, cada um pelo índice) numa ordem só, lendo
 * um documento por vez de cada fluxo (custo = documentos entregues + no máximo um adiantado por fluxo).
 */
async function* mergeByStart(streams: AsyncIterable<Doc<"schedAppointments">>[]): AsyncGenerator<Doc<"schedAppointments">> {
  const its = streams.map((s) => s[Symbol.asyncIterator]());
  const heads = await Promise.all(its.map((it) => it.next()));
  for (;;) {
    let best = -1;
    for (let i = 0; i < heads.length; i++) {
      const h = heads[i];
      if (h.done) continue;
      if (best < 0) {
        best = i;
        continue;
      }
      const b = heads[best].value as Doc<"schedAppointments">;
      const c = h.value as Doc<"schedAppointments">;
      if (c.startTime < b.startTime || (c.startTime === b.startTime && c._creationTime < b._creationTime)) best = i;
    }
    if (best < 0) return;
    yield heads[best].value as Doc<"schedAppointments">;
    heads[best] = await its[best].next();
  }
}

/**
 * Contato do agendamento -> telefone formatado pela porta de telefones (`whatsappNumber ?? phone`), ou `undefined`.
 * UMA leitura (`db.get`), só no detalhe e no cartão rápido; nunca por linha de grade ou intervalo. O contato precisa
 * ser da MESMA org do agendamento.
 */
async function contactPhoneOf(ctx: QueryCtx, appt: Doc<"schedAppointments">): Promise<string | undefined> {
  if (appt.contactId === undefined) return undefined;
  const contact = await ctx.db.get(appt.contactId);
  if (!contact || contact.organizationId !== appt.organizationId) return undefined;
  const raw = contact.whatsappNumber ?? contact.phone;
  const formatted = raw ? formatPhoneForDisplay(raw) : "";
  return formatted === "" ? undefined : formatted;
}

// ---------------------------------------------------------------------------
// Grade do dia
// ---------------------------------------------------------------------------

const intervalValidator = v.object({ start: v.number(), end: v.number() });

const dayResourceValidator = v.object({
  _id: v.id("schedResources"),
  kind: v.union(v.literal("person"), v.literal("room"), v.literal("equipment")),
  name: v.string(),
  capacity: v.number(),
  /** Só pessoas do mesmo grupo dividem: ocupada por um grupo, não há vaga para outro. */
  sharedOnlyWithinParty: v.optional(v.boolean()),
  sortOrder: v.number(),
  teamMemberId: v.optional(v.id("teamMembers")),
  /** Intervalos abertos (UTC ms) já com exceções aplicadas e bloqueios descontados. */
  open: v.array(intervalValidator),
  closed: v.boolean(),
  /** Bloqueios de horário (`mode:"block"`) do dia, UTC ms. */
  blocks: v.array(intervalValidator),
});

/** Ocupação ANÔNIMA: só recursos e horário (sem cliente, serviço, criador nem estado). */
const busyValidator = v.object({
  resourceIds: v.array(v.id("schedResources")),
  start: v.number(),
  end: v.number(),
});

/**
 * Leitura LEVE do dia para o cartão "Agenda de hoje" do Painel: só agendamentos ATIVOS que o leitor pode ver
 * (por status e início, teto por status; `capped`), sem recursos, exceções, ocupação anônima nem disponibilidade.
 * Sem permissão, de outra org ou com o módulo desligado: vazio.
 */
export const listTodayAppointments = query({
  args: {
    organizationId: v.id("organizations"),
    localDate: v.string(),
    /** UTC ms já arredondado pelo cliente (hora cheia): a leitura pula o que já passou, para o teto não ser gasto com ele. */
    fromTime: v.optional(v.number()),
  },
  returns: v.object({
    enabled: v.boolean(),
    localDate: v.string(),
    appointments: v.array(appointmentRowValidator),
    capped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const reader = await readerIfOn(ctx, args.organizationId);
    if (!reader) return emptyTodayAppointments(args.localDate);
    return await readTodayAppointments(ctx, args.organizationId, args.localDate, reader, args.fromTime);
  },
});

export const listAgendaDay = query({
  args: { organizationId: v.id("organizations"), localDate: v.string() },
  returns: v.object({
    enabled: v.boolean(),
    timezone: v.string(),
    localDate: v.string(),
    resources: v.array(dayResourceValidator),
    /** Os que o leitor pode ver (`view_own`: só os seus). */
    appointments: v.array(appointmentRowValidator),
    /**
     * Só para quem NÃO vê tudo (`view_own`): ocupação anônima dos agendamentos ativos que ele não pode ver,
     * para a coluna da sala/profissional não parecer livre. Vazio para `view_all`+.
     */
    busy: v.array(busyValidator),
    /** Para quem não vê tudo, sem `reason` nem `createdBy`. */
    exceptions: v.array(exceptionDocValidator),
    capped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const reader = await readerIfOn(ctx, args.organizationId);
    if (!reader) return emptyAgendaDay(args.localDate);
    return await readAgendaDay(ctx, args.organizationId, args.localDate, reader);
  },
});

// ---------------------------------------------------------------------------
// Mês / período
// ---------------------------------------------------------------------------

export const listAgendaRange = query({
  args: { organizationId: v.id("organizations"), fromLocalDate: v.string(), toLocalDate: v.string() },
  returns: v.object({
    enabled: v.boolean(),
    timezone: v.string(),
    days: v.array(
      v.object({
        localDate: v.string(),
        /** Agendamentos ativos (aguardando aprovação inclusive) com início no dia. */
        active: v.number(),
        pending: v.number(),
        closedResources: v.number(),
        /**
         * Por tipo de recurso: minutos marcados e minutos abertos (× capacidade). Aproximação: cada
         * recurso alocado conta como 1 unidade (a unidade real mora na tabela de ocupação, fora desta query).
         */
        occupancy: v.array(
          v.object({
            kind: v.union(v.literal("person"), v.literal("room"), v.literal("equipment")),
            bookedMinutes: v.number(),
            openMinutes: v.number(),
          })
        ),
      })
    ),
    /** Algum teto de leitura cortou os dados. */
    capped: v.boolean(),
    /** Último dia com dados COMPLETOS quando `capped`; os dias depois dele podem estar com contagem parcial. `null` = tudo completo. */
    completeThrough: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const empty = { enabled: false, timezone: "", days: [], capped: false, completeThrough: null };
    const reader = await readerIfOn(ctx, args.organizationId);
    if (!reader) return empty;
    assertRange(args.fromLocalDate, args.toLocalDate, MAX_RANGE_DAYS);
    const org = await ctx.db.get(args.organizationId);
    if (!org) return empty;
    const tz = assertValidTimezone(org.settings.timezone);
    const from = dayBounds(args.fromLocalDate, tz).start;
    const to = dayBounds(args.toLocalDate, tz).end;

    const resourceRows = await ctx.db
      .query("schedResources")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(101);
    const resources = resourceRows.filter((r) => r.active);
    const kindOf = new Map<string, Kind>(resources.map((r) => [r._id, r.kind]));
    const exceptions = await ctx.db
      .query("schedExceptions")
      .withIndex("by_organization_and_date", (q) =>
        q.eq("organizationId", args.organizationId).gte("localDate", args.fromLocalDate).lte("localDate", args.toLocalDate)
      )
      .take(RANGE_EXCEPTIONS_CAP + 1);

    // Só status ATIVOS, pelo índice de status (cancelados não entram na contagem nem gastam o teto).
    let completeBefore: LocalDate | null = null; // dias >= este podem estar incompletos
    const note = (date: LocalDate) => {
      if (completeBefore === null || date < completeBefore) completeBefore = date;
    };
    if (exceptions.length > RANGE_EXCEPTIONS_CAP) note(exceptions[RANGE_EXCEPTIONS_CAP - 1].localDate);
    const rows: Doc<"schedAppointments">[] = [];
    for (const status of ACTIVE_STATUSES) {
      const part = await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) =>
          q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", from).lt("startTime", to)
        )
        .take(RANGE_STATUS_CAP + 1);
      if (part.length > RANGE_STATUS_CAP) note(localDateOf(part[RANGE_STATUS_CAP - 1].startTime, tz));
      rows.push(...part.slice(0, RANGE_STATUS_CAP));
    }
    const own = await ownResourceIds(ctx, reader);
    const sees = appointmentVisibility(ctx, reader, own);
    const seen = await Promise.all(rows.map(sees));
    const byDate = new Map<string, Doc<"schedAppointments">[]>();
    for (const [i, a] of rows.entries()) {
      if (!seen[i]) continue;
      const list = byDate.get(a.localDate);
      if (list) list.push(a);
      else byDate.set(a.localDate, [a]);
    }

    const days = [];
    for (let d = args.fromLocalDate; diffLocalDays(d, args.toLocalDate) >= 0; d = addLocalDays(d, 1)) {
      const avail = computeDayAvailability({ date: d, tz, resources, exceptions: exceptions.slice(0, RANGE_EXCEPTIONS_CAP), allocations: [], internalEvents: [] });
      const open = new Map<Kind, number>();
      let closedResources = 0;
      for (const rd of avail.values()) {
        if (rd.closed) closedResources++;
        const minutes = usableIntervals(rd).reduce((s, iv) => s + (iv.end - iv.start) / MINUTE_MS, 0);
        open.set(rd.resource.kind, (open.get(rd.resource.kind) ?? 0) + minutes * rd.resource.capacity);
      }
      const booked = new Map<Kind, number>();
      let active = 0;
      let pending = 0;
      for (const a of byDate.get(d) ?? []) {
        active++;
        if (a.status === "pending_approval") pending++;
        const minutes = (a.endTime - a.startTime) / MINUTE_MS;
        for (const r of a.resources) {
          const kind = r.allocated ? kindOf.get(r.resourceId) : undefined;
          if (kind) booked.set(kind, (booked.get(kind) ?? 0) + minutes);
        }
      }
      const kinds = (["person", "room", "equipment"] as const).filter((k) => (open.get(k) ?? 0) > 0 || (booked.get(k) ?? 0) > 0);
      days.push({
        localDate: d,
        active,
        pending,
        closedResources,
        occupancy: kinds.map((kind) => ({
          kind,
          bookedMinutes: Math.round(booked.get(kind) ?? 0),
          openMinutes: Math.round(open.get(kind) ?? 0),
        })),
      });
    }
    const cb = completeBefore as LocalDate | null;
    const completeThrough = cb === null ? null : addLocalDays(cb, -1);
    return { enabled: true, timezone: tz, days, capped: cb !== null, completeThrough };
  },
});

const cursorValidator = v.object({ startTime: v.number(), creationTime: v.number() });

/**
 * Visão Lista: agendamentos do período em ordem cronológica. Cursor COMPOSTO `(startTime, _creationTime)` (a
 * ordem do índice): continua certo mesmo com vários agendamentos no mesmo início.
 */
export const listAgendaAppointments = query({
  args: {
    organizationId: v.id("organizations"),
    fromLocalDate: v.string(),
    toLocalDate: v.string(),
    status: v.optional(
      v.union(
        v.literal("pending_approval"), v.literal("scheduled"), v.literal("confirmed"), v.literal("checked_in"),
        v.literal("completed"), v.literal("no_show"), v.literal("cancelled"), v.literal("rescheduled")
      )
    ),
    limit: v.optional(v.number()),
    /** `next` da página anterior. */
    after: v.optional(cursorValidator),
    /**
     * `"grid"` = modo da Semana e do Mês: só os status que a grade mostra (`ACTIVE_STATUSES`, um índice por status; cancelado
     * e remarcado não gastam leitura) e, na primeira página, também os que começaram até `MAX_BLOCK_MIN` antes do período
     * e ainda não terminaram no primeiro instante dele. Ausente = comportamento de sempre (a Lista).
     */
    mode: v.optional(v.literal("grid")),
  },
  returns: v.object({
    enabled: v.boolean(),
    appointments: v.array(appointmentRowValidator),
    /** Cursor da próxima página; `null` = acabou. Pode vir com página curta (`view_own`, teto de leitura). */
    next: v.union(cursorValidator, v.null()),
    /** Modo `grid`: a faixa de 8 h antes do período estourou o teto de leitura (pode faltar quem cruza o início). */
    crossingCapped: v.optional(v.boolean()),
  }),
  handler: async (ctx, args) => {
    const { timezone: _tz, ...page } = await listAppointmentsFor(ctx, await readerIfOn(ctx, args.organizationId), args);
    void _tz;
    return page;
  },
});

/** Núcleo da lista (sessão do app ou chave REST): o leitor já vem resolvido (módulo ligado e `agenda` ≥ `view_own`) ou `null`. */
export async function listAppointmentsFor(
  ctx: QueryCtx,
  reader: AgendaReader | null,
  args: {
    organizationId: Id<"organizations">;
    fromLocalDate: string;
    toLocalDate: string;
    status?: Doc<"schedAppointments">["status"];
    limit?: number;
    after?: { startTime: number; creationTime: number };
    mode?: "grid";
  }
) {
  const empty = { enabled: false, timezone: "", appointments: [] as AppointmentRow[], next: null as { startTime: number; creationTime: number } | null };
  if (!reader) return empty;
  assertRange(args.fromLocalDate, args.toLocalDate, 366);
  const org = await ctx.db.get(args.organizationId);
  if (!org) return empty;
  const tz = assertValidTimezone(org.settings.timezone);
  const limit = Math.max(1, Math.min(100, Math.trunc(args.limit ?? 50)));
  const after = args.after;
  const lo = Math.max(dayBounds(args.fromLocalDate, tz).start, after?.startTime ?? -Infinity);
  const hi = dayBounds(args.toLocalDate, tz).end;
  const status = args.status;
  const gridMode = args.mode === "grid" && status === undefined;
  const rows: AsyncIterable<Doc<"schedAppointments">> = gridMode
    ? mergeByStart(
        ACTIVE_STATUSES.map((st) =>
          ctx.db
            .query("schedAppointments")
            .withIndex("by_organization_and_status_and_start", (q) =>
              q.eq("organizationId", args.organizationId).eq("status", st).gte("startTime", lo).lt("startTime", hi)
            )
        )
      )
    : status !== undefined
      ? ctx.db
          .query("schedAppointments")
          .withIndex("by_organization_and_status_and_start", (q) =>
            q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", lo).lt("startTime", hi)
          )
      : ctx.db
          .query("schedAppointments")
          .withIndex("by_organization_and_start", (q) => q.eq("organizationId", args.organizationId).gte("startTime", lo).lt("startTime", hi));
  const own = await ownResourceIds(ctx, reader);
  const sees = appointmentVisibility(ctx, reader, own);
  const afterCursor = (a: Doc<"schedAppointments">) =>
    after === undefined || a.startTime > after.startTime || (a.startTime === after.startTime && a._creationTime > after.creationTime);
  const res = await scanVisible(rows, async (a) => afterCursor(a) && (await sees(a)), limit, 500);
  // Quem começou antes do período e cruza o primeiro instante (só na primeira página: nas seguintes `lo` já é depois e
  // o cursor não repete). O bloco tem teto `MAX_BLOCK_MIN`, então só pode ter começado nessa faixa do mesmo índice.
  let crossing: Doc<"schedAppointments">[] = [];
  let crossingCapped = false;
  if (gridMode && after === undefined) {
    const periodStart = dayBounds(args.fromLocalDate, tz).start;
    // Um índice por status ATIVO (como o fluxo principal): cancelado e remarcado não consomem o teto da faixa.
    for (const st of ACTIVE_STATUSES) {
      const before = await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) =>
          q.eq("organizationId", args.organizationId).eq("status", st).gte("startTime", periodStart - MAX_BLOCK_MIN * MINUTE_MS).lt("startTime", periodStart)
        )
        .order("desc")
        .take(CROSSING_READ_CAP + 1);
      if (before.length > CROSSING_READ_CAP) crossingCapped = true;
      const candidates = before.slice(0, CROSSING_READ_CAP).filter((a) => a.endTime > periodStart);
      const ok = await Promise.all(candidates.map(sees));
      crossing.push(...candidates.filter((_, i) => ok[i]));
    }
    crossing.sort((a, b) => a.startTime - b.startTime || a._creationTime - b._creationTime);
  }
  return {
    enabled: true,
    timezone: tz,
    appointments: await hideUnseenConversations(ctx, reader, [...crossing, ...res.items].map(toAppointmentRow)),
    ...(crossingCapped ? { crossingCapped: true } : {}),
    next: res.more && res.cursorRow ? { startTime: res.cursorRow.startTime, creationTime: res.cursorRow._creationTime } : null,
  };
}

/**
 * Dias com recurso fechado em um período (até 42 dias: o Mês com os dias vizinhos), passado inclusive. Lê só os recursos e
 * as exceções do intervalo (índice por data) e aplica a MESMA regra da grade do dia (`computeDayAvailability`): `closed`
 * da agenda toda, de um tipo ou de um recurso, com a reabertura parcial (`custom`/`extra`) de um recurso já descontada.
 * Só devolve dias com algum recurso fechado. Sem agendamentos, sem nome de motivo.
 */
export const listClosedDays = query({
  args: { organizationId: v.id("organizations"), fromLocalDate: v.string(), toLocalDate: v.string() },
  returns: v.object({
    enabled: v.boolean(),
    days: v.array(v.object({ localDate: v.string(), closedResources: v.number() })),
    /** Recursos ativos considerados (para saber se o dia está fechado por inteiro). */
    totalResources: v.number(),
    /** O teto de exceções cortou o fim do período. */
    capped: v.boolean(),
    /** Só com `capped`: último dia avaliado por inteiro; os dias depois dele não foram avaliados. */
    completeThrough: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const empty = { enabled: false, days: [], totalResources: 0, capped: false };
    const reader = await readerIfOn(ctx, args.organizationId);
    if (!reader) return empty;
    assertRange(args.fromLocalDate, args.toLocalDate, CLOSED_DAYS_MAX);
    const org = await ctx.db.get(args.organizationId);
    if (!org) return empty;
    const tz = assertValidTimezone(org.settings.timezone);
    const resourceRows = await ctx.db
      .query("schedResources")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(101);
    const resources = resourceRows.filter((r) => r.active);
    const exceptions = await ctx.db
      .query("schedExceptions")
      .withIndex("by_organization_and_date", (q) =>
        q.eq("organizationId", args.organizationId).gte("localDate", args.fromLocalDate).lte("localDate", args.toLocalDate)
      )
      .take(RANGE_EXCEPTIONS_CAP + 1);
    const capped = exceptions.length > RANGE_EXCEPTIONS_CAP;
    const used = exceptions.slice(0, RANGE_EXCEPTIONS_CAP);
    // Cortou: o último dia lido pode estar incompleto (inclusive), então só se avalia até o dia anterior a ele.
    const completeThrough = capped ? addLocalDays(used[RANGE_EXCEPTIONS_CAP - 1].localDate, -1) : null;
    const byDate = new Map<string, Doc<"schedExceptions">[]>();
    for (const e of used) {
      const list = byDate.get(e.localDate);
      if (list) list.push(e);
      else byDate.set(e.localDate, [e]);
    }
    const days: Array<{ localDate: string; closedResources: number }> = [];
    if (resources.length > 0) {
      for (let d = args.fromLocalDate; diffLocalDays(d, args.toLocalDate) >= 0; d = addLocalDays(d, 1)) {
        if (completeThrough !== null && d > completeThrough) break;
        const ofDay = byDate.get(d);
        if (!ofDay) continue;
        const avail = computeDayAvailability({ date: d, tz, resources, exceptions: ofDay, allocations: [], internalEvents: [] });
        let closed = 0;
        for (const rd of avail.values()) if (rd.closed) closed++;
        if (closed > 0) days.push({ localDate: d, closedResources: closed });
      }
    }
    return { enabled: true, days, totalResources: resources.length, capped, ...(completeThrough !== null ? { completeThrough } : {}) };
  },
});

// ---------------------------------------------------------------------------
// Detalhe e vínculos
// ---------------------------------------------------------------------------

export const appointmentDetailFields = {
  appointment: appointmentDetailValidator,
  openConflicts: v.array(
    v.object({
      _id: v.id("schedConflicts"),
      kind: v.union(v.literal("resource_closed"), v.literal("capacity"), v.literal("human_confirm"), v.literal("resource_removed")),
      resourceId: v.optional(v.id("schedResources")),
      localDate: v.optional(v.string()),
      createdAt: v.number(),
    })
  ),
  canEdit: v.boolean(),
  /** Quem marcou: nome do membro, ou "IA", "Link público", "Sistema". */
  createdByName: v.string(),
  /** Mudanças de status com o ator (auditoria; só as que a auditoria registrou), do mais antigo ao mais novo. */
  statusActors: v.array(statusActorValidator),
};

/**
 * Estado do GRUPO no detalhe (`includePartyState`): o app e, desde a rodada do MCP, o REST/MCP (`schedulingRest.internalGetAppointment`).
 */
export const partyDetailFields = {
  /**
   * Pedido de grupo (mesmo `partyKey`): algum IRMÃO pendente está sem sala/profissional e sem a marca `no_resource`.
   * A porta recusa aprovar o grupo inteiro nesse caso ("Resolva o conflito..."); ausente = não é pedido de grupo pendente.
   */
  partyNeedsResolve: v.optional(v.boolean()),
  /**
   * Acertos: o GRUPO deste agendamento (mesmo `partyKey`). `size` = membros ATIVOS do grupo (este incluso), contados no
   * servidor mesmo os que o leitor não vê; `siblings` = os OUTROS ativos que o leitor vê (carteira e `view_own`), titular
   * primeiro e depois a ordem de criação, com o primeiro nome e o horário de cada um (remarcar um membro sozinho muda só o
   * dele: "os outros 2 do grupo continuam às 18:00"). Ausente = não é grupo.
   */
  party: v.optional(
    v.object({
      size: v.number(),
      siblings: v.array(
        v.object({
          _id: v.id("schedAppointments"),
          /** Primeiro nome da titular, ou o nome do acompanhante ("Acompanhante 2"). */
          shortName: v.optional(v.string()),
          startTime: v.number(),
          status: v.string(),
          isTitular: v.boolean(),
        })
      ),
    })
  ),
};

/** Detalhe no app: o mesmo, mais o telefone do contato (só com `contacts: view`) e o estado do grupo. */
const appointmentDetailAppValidator = v.union(
  v.null(),
  v.object({
    ...appointmentDetailFields,
    /** Telefone do contato, formatado (`lib/phone.ts`); ausente sem contato, sem número ou sem permissão. */
    contactPhone: v.optional(v.string()),
    /** Sinal do pedido (em grupo, o da pessoa principal, de qualquer membro aberto). `amount` = valor lido na imagem, só para mostrar. */
    depositInfo: v.optional(
      v.object({
        newPeople: v.number(),
        dueAt: v.number(),
        receiptAt: v.optional(v.number()),
        expiredAt: v.optional(v.number()),
        lateReceiptAt: v.optional(v.number()),
        /** Sem comprovante, mas a vaga NÃO cai mais pelo prazo (a equipe já mexeu no pedido, ou a opção foi desligada). */
        noDeadline: v.optional(v.boolean()),
        amount: v.optional(v.string()),
      })
    ),
    /** Acompanhante de um grupo: não se liga a contato (só a pessoa principal). */
    companion: v.optional(v.boolean()),
    ...partyDetailFields,
  })
);

export const getAppointment = query({
  args: { appointmentId: v.id("schedAppointments") },
  returns: appointmentDetailAppValidator,
  handler: async (ctx, args) => {
    const appt = await ctx.db.get(args.appointmentId);
    if (!appt) return null;
    return await appointmentDetailFor(ctx, await readerIfOn(ctx, appt.organizationId), appt, { includeContactPhone: true, includePartyState: true });
  },
});

const PARTY_DETAIL_SCAN = 50;
const PARTY_ACTIVE = new Set<string>(["scheduled", "confirmed", "checked_in", "pending_approval"]);
const firstNameOf = (name: string | undefined) => {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first ? first.slice(0, 40) : undefined;
};

async function depositSettingsOf(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const doc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();
  return resolveSchedSettings(doc).deposit;
}

/** O sinal para a tela; o valor lido na imagem só vai a quem vê a conversa (`conversationId` já filtrado). */
async function depositInfoOf(ctx: QueryCtx, row: Doc<"schedAppointments">, conversationId: Id<"conversations"> | undefined) {
  const d = row.deposit!;
  const noDeadline = acceptsDepositReceipt(row) && !(isDepositOpen(row) && depositApplies(row, await depositSettingsOf(ctx, row.organizationId)));
  const messageId = d.lateReceiptMessageId ?? d.receiptMessageId;
  const m = messageId && conversationId ? await ctx.db.get(messageId) : null;
  const vision = m && m.conversationId === conversationId ? (m.metadata?.vision as { tipo?: unknown; fields?: { valor?: unknown } } | undefined) : undefined;
  const amount = vision?.tipo === "comprovante" && typeof vision.fields?.valor === "string" ? vision.fields.valor.trim().slice(0, 40) : "";
  return {
    newPeople: d.newPeople,
    dueAt: d.dueAt,
    ...(d.receiptAt !== undefined ? { receiptAt: d.receiptAt } : {}),
    ...(d.expiredAt !== undefined ? { expiredAt: d.expiredAt } : {}),
    ...(d.lateReceiptAt !== undefined ? { lateReceiptAt: d.lateReceiptAt } : {}),
    ...(noDeadline ? { noDeadline } : {}),
    ...(amount ? { amount } : {}),
  };
}

/** Detalhe (sessão ou chave REST): `null` sem leitor ou quando o leitor não pode ver este agendamento. */
export async function appointmentDetailFor(
  ctx: QueryCtx,
  reader: AgendaReader | null,
  appt: Doc<"schedAppointments">,
  opts?: { includeContactPhone?: boolean; includePartyState?: boolean }
) {
  if (!reader) return null;
  const own = await ownResourceIds(ctx, reader);
  if (!(await appointmentVisibility(ctx, reader, own)(appt))) return null;
  const conflicts = await ctx.db
    .query("schedConflicts")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appt._id))
    .take(20);
  const { createdByName, statusActors } = await resolveAppointmentActors(ctx, appt);
  // Só o app (`getAppointment`): o REST não declara `contactPhone` e não o devolve.
  const contactPhone =
    opts?.includeContactPhone === true && hasPermission(reader.permissions, "contacts", "view") ? await contactPhoneOf(ctx, appt) : undefined;
  // Mesma regra da porta (`setAppointmentStatusCore`): aprovar um membro aprova os irmãos PENDENTES do mesmo instante, e
  // cada um precisa de lugar (ou da marca `no_resource`). App e REST/MCP pedem (`includePartyState`).
  let partyNeedsResolve: boolean | undefined;
  if (opts?.includePartyState === true && appt.partyKey && appt.status === "pending_approval") {
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", appt.organizationId).eq("status", "pending_approval").eq("startTime", appt.startTime))
      .take(300);
    partyNeedsResolve = rows.some((x) => x.partyKey === appt.partyKey && x._id !== appt._id && x.resources.some((r) => !r.allocated) && x.needsAttention?.code !== "no_resource");
  }
  // Grupo (app e REST/MCP, `includePartyState`): tamanho e irmãos visíveis. Índice `by_organization_and_partyKey` (nunca com `undefined`), teto 50.
  let depositOf: Doc<"schedAppointments"> | undefined = appt.deposit ? appt : undefined;
  let paidRow = appt;
  let companion = false;
  let party: { size: number; siblings: Array<{ _id: Id<"schedAppointments">; shortName?: string; startTime: number; status: string; isTitular: boolean }> } | undefined;
  if (opts?.includePartyState === true && appt.partyKey) {
    const partyKey = appt.partyKey;
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_partyKey", (q) => q.eq("organizationId", appt.organizationId).eq("partyKey", partyKey))
      .take(PARTY_DETAIL_SCAN);
    depositOf ??= rows.find((r) => r.deposit !== undefined);
    paidRow = depositRowOf(appt, rows);
    companion = partyPrincipal(rows)?._id !== appt._id;
    const active = rows.filter((r) => PARTY_ACTIVE.has(r.status) && r.needsAttention?.code !== "proposal_expired").sort(compareParty);
    const sees = appointmentVisibility(ctx, reader, own);
    const others = active.filter((r) => r._id !== appt._id);
    const visible = await Promise.all(others.map(sees));
    party = {
      size: active.some((r) => r._id === appt._id) ? active.length : active.length + 1,
      siblings: others
        .filter((_, i) => visible[i])
        .map((r) => {
          const shortName = r.contactId !== undefined ? firstNameOf(r.contactName) : r.guestName?.trim().slice(0, 40) || undefined;
          return { _id: r._id, ...(shortName ? { shortName } : {}), startTime: r.startTime, status: r.status, isTitular: r.contactId !== undefined };
        }),
    };
  }
  // "Abrir conversa": sem a conversa visível ao leitor, o detalhe sai SEM `conversationId` (revisão do #258).
  // Sinal pago do grupo é um só: qualquer membro aberto mostra o da linha que o guarda.
  const [appointment] = await hideUnseenConversations(ctx, reader, [toAppointmentDetail({ ...appt, depositPaid: paidRow.depositPaid })]);
  return {
    appointment,
    ...(contactPhone !== undefined ? { contactPhone } : {}),
    ...(opts?.includeContactPhone === true && companion ? { companion } : {}),
    ...(opts?.includeContactPhone === true && depositOf?.deposit
      ? { depositInfo: await depositInfoOf(ctx, depositOf, appointment.conversationId !== undefined || depositOf._id !== appt._id ? (await hideUnseenConversations(ctx, reader, [depositOf]))[0].conversationId : undefined) }
      : {}),
    ...(partyNeedsResolve !== undefined ? { partyNeedsResolve } : {}),
    ...(party !== undefined ? { party } : {}),
    openConflicts: conflicts
      .filter((c) => c.status === "open")
      .map((c) => ({
        _id: c._id,
        kind: c.kind,
        ...(c.resourceId !== undefined ? { resourceId: c.resourceId } : {}),
        ...(c.localDate !== undefined ? { localDate: c.localDate } : {}),
        createdAt: c.createdAt,
      })),
    canEdit: reader.canEdit,
    createdByName,
    statusActors,
  };
}

/**
 * Telefone formatado do contato de UM agendamento, para o cartão rápido da grade (só ao passar o mouse; a grade não lê
 * contato por linha). `null` = sem permissão para ver o agendamento, sem contato ou sem número. 2 leituras + permissão.
 */
export const getAppointmentContactPhone = query({
  args: { appointmentId: v.id("schedAppointments") },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args) => {
    const appt = await ctx.db.get(args.appointmentId);
    if (!appt) return null;
    const reader = await readerIfOn(ctx, appt.organizationId);
    if (!reader) return null;
    const own = await ownResourceIds(ctx, reader);
    if (!(await appointmentVisibility(ctx, reader, own)(appt))) return null;
    if (!hasPermission(reader.permissions, "contacts", "view")) return null;
    return (await contactPhoneOf(ctx, appt)) ?? null;
  },
});

const ACTOR_AUDIT_SCAN = 40;
const ACTOR_MEMBER_CAP = 12;

/**
 * Nomes de quem marcou e de quem mudou o status, SÓ no detalhe (uma leitura: as últimas ações da auditoria da
 * entidade e no máximo `ACTOR_MEMBER_CAP` membros distintos, cada um da MESMA org). Listas e grade não resolvem
 * nome (leriam membro por linha): a grade só lê `schedAppointments`.
 */
async function resolveAppointmentActors(ctx: QueryCtx, appt: Doc<"schedAppointments">) {
  const logs = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", appt._id))
    .order("desc")
    .take(ACTOR_AUDIT_SCAN);
  const mine = logs.filter((l) => l.organizationId === appt.organizationId).reverse();
  const members = new Map<string, { name?: string; type?: string } | null>();
  const memberOf = async (id: Id<"teamMembers"> | undefined) => {
    if (!id) return null;
    if (members.has(id)) return members.get(id) ?? null;
    if (members.size >= ACTOR_MEMBER_CAP) return null;
    const m = await ctx.db.get(id);
    const ok = m && m.organizationId === appt.organizationId ? { name: m.name, type: m.type } : null;
    members.set(id, ok);
    return ok;
  };
  const statusActors: Array<{ status: string; at: number; actorName?: string; undo?: boolean }> = [];
  for (const log of mine) {
    if (log.metadata?.statusChange !== true) continue;
    const status = log.changes?.after?.status;
    if (typeof status !== "string") continue;
    const via = typeof log.metadata?.via === "string" ? log.metadata.via : undefined;
    const actorType = log.actorType === "human" || log.actorType === "ai" || log.actorType === "system" || log.actorType === "api" ? log.actorType : undefined;
    const hasActor = actorType !== undefined || log.actorId !== undefined;
    statusActors.push({
      status,
      at: log.createdAt,
      ...(log.metadata?.undo === true ? { undo: true } : {}),
      ...(hasActor ? { actorName: actorLabel({ actorType, via, member: await memberOf(log.actorId) }) } : {}),
    });
  }
  const creator = await memberOf(appt.createdBy);
  const createdByName = creator ? actorLabel({ actorType: creator.type === "ai" ? "ai" : "human", member: creator }) : creatorLabelFromOrigin(appt.origin);
  return { createdByName, statusActors };
}

const relatedValidator = v.object({
  upcoming: v.array(appointmentRowValidator),
  recent: v.array(appointmentRowValidator),
});
const EMPTY_RELATED = { upcoming: [] as AppointmentRow[], recent: [] as AppointmentRow[] };

/**
 * Próximos (ativos, até 50 examinados por índice) + últimos (qualquer estado) de um contato e/ou lead.
 * Cada índice é lido só com valor DEFINIDO (valor `undefined` leria documentos de outras orgs).
 */
async function relatedAppointments(
  ctx: QueryCtx,
  reader: AgendaReader,
  input: { contactId?: Id<"contacts">; leadId?: Id<"leads">; now: number; limit: number }
) {
  const own = await ownResourceIds(ctx, reader);
  const sees = appointmentVisibility(ctx, reader, own);
  const orgId = reader.member.organizationId;
  const sources: Array<(dir: "up" | "down", take: number) => Promise<Doc<"schedAppointments">[]>> = [];
  const { contactId, leadId, now } = input;
  if (contactId !== undefined) {
    sources.push((dir, take) =>
      dir === "up"
        ? ctx.db.query("schedAppointments").withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId).gte("startTime", now)).take(take)
        : ctx.db.query("schedAppointments").withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId).lt("startTime", now)).order("desc").take(take)
    );
  }
  if (leadId !== undefined) {
    sources.push((dir, take) =>
      dir === "up"
        ? ctx.db.query("schedAppointments").withIndex("by_lead_and_start", (q) => q.eq("leadId", leadId).gte("startTime", now)).take(take)
        : ctx.db.query("schedAppointments").withIndex("by_lead_and_start", (q) => q.eq("leadId", leadId).lt("startTime", now)).order("desc").take(take)
    );
  }
  const collect = async (dir: "up" | "down", take: number) => {
    const seen = new Map<string, Doc<"schedAppointments">>();
    for (const s of sources) for (const a of await s(dir, take)) seen.set(a._id, a);
    const inOrg = [...seen.values()].filter((a) => a.organizationId === orgId);
    const ok = await Promise.all(inOrg.map(sees));
    return inOrg.filter((_, i) => ok[i]);
  };
  const upcoming = (await collect("up", 50))
    .filter((a) => ACTIVE.has(a.status))
    .sort((a, b) => a.startTime - b.startTime)
    .slice(0, input.limit);
  const recent = (await collect("down", input.limit * 3)).sort((a, b) => b.startTime - a.startTime).slice(0, input.limit);
  return { upcoming: await hideUnseenConversations(ctx, reader, upcoming.map(toAppointmentRow)), recent: await hideUnseenConversations(ctx, reader, recent.map(toAppointmentRow)) };
}

const limitArg = v.optional(v.number());
const clampLimit = (n: number | undefined) => Math.max(1, Math.min(20, Math.trunc(n ?? 10)));

export const listForContact = query({
  args: { contactId: v.id("contacts"), now: v.number(), limit: limitArg },
  returns: relatedValidator,
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return EMPTY_RELATED;
    const reader = await readerIfOn(ctx, contact.organizationId);
    if (!reader || !hasPermission(reader.permissions, "contacts", "view")) return EMPTY_RELATED;
    // Carteira: contato fora da carteira = vazio.
    if (reader.scope && !(await canSeeContactId(ctx, reader.scope, contact._id))) return EMPTY_RELATED;
    return await relatedAppointments(ctx, reader, { contactId: contact._id, now: args.now, limit: clampLimit(args.limit) });
  },
});

export const listForLead = query({
  args: { leadId: v.id("leads"), now: v.number(), limit: limitArg },
  returns: relatedValidator,
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) return EMPTY_RELATED;
    const reader = await readerIfOn(ctx, lead.organizationId);
    if (!reader || !hasPermission(reader.permissions, "leads", "view_own")) return EMPTY_RELATED;
    // `leads:view_own` só vê o lead que é seu.
    if (!hasPermission(reader.permissions, "leads", "view_all") && lead.assignedTo !== reader.member._id) return EMPTY_RELATED;
    // Carteira: vale ALÉM da regra acima (lead fora da carteira = vazio).
    if (reader.scope && !(await canSeeLeadId(ctx, reader.scope, lead._id))) return EMPTY_RELATED;
    return await relatedAppointments(ctx, reader, {
      leadId: lead._id,
      contactId: lead.contactId,
      now: args.now,
      limit: clampLimit(args.limit),
    });
  },
});

/** Da conversa: os agendamentos do lead e do contato dela (não há índice por conversa). Grupo = vazio. */
export const listForConversation = query({
  args: { conversationId: v.id("conversations"), now: v.number(), limit: limitArg },
  returns: relatedValidator,
  handler: async (ctx, args) => {
    const conv = await ctx.db.get(args.conversationId);
    if (!conv || conv.kind === "group") return EMPTY_RELATED;
    const reader = await readerIfOn(ctx, conv.organizationId);
    if (!reader || !hasPermission(reader.permissions, "inbox", "view_own")) return EMPTY_RELATED;
    if (!hasPermission(reader.permissions, "inbox", "view_all") && conv.assignedTo !== reader.member._id) return EMPTY_RELATED;
    // Carteira por responsável: vale ALÉM da regra acima (as duas precisam passar).
    if (!(await canAccessConversation(ctx, reader.member, conv))) return EMPTY_RELATED;
    const lead = await getLeadRef(ctx.db, conv.leadId);
    if (!lead || lead.organizationId !== conv.organizationId) return EMPTY_RELATED;
    return await relatedAppointments(ctx, reader, {
      leadId: lead._id,
      contactId: lead.contactId,
      now: args.now,
      limit: clampLimit(args.limit),
    });
  },
});

// ---------------------------------------------------------------------------
// Pendências
// ---------------------------------------------------------------------------

const { organizationId: _co, status: _cs, resolvedAt: _cra, resolvedBy: _crb, ...conflictFields } =
  schema.tables.schedConflicts.validator.fields;
void [_co, _cs, _cra, _crb];

/**
 * Pendências da equipe. Cada seção vem em ordem DECRESCENTE (os mais recentes primeiro; os esquecidos de meses
 * atrás não escondem os de ontem), teto 50, e `capped.<seção>` diz que há mais. Para `view_own` o filtro de
 * visibilidade vem depois do índice: lê até 300 documentos por seção parando ao juntar 50.
 *
 * `now`: passe ARREDONDADO À HORA (a assinatura reativa não deve ser refeita a cada minuto); o servidor também
 * arredonda para baixo à hora, então o resultado é o mesmo. `now` não finito = erro.
 */
export const pendingResultValidator = v.object({
  enabled: v.boolean(),
  approvals: v.array(appointmentRowValidator),
  conflicts: v.array(
    v.object({
      _id: v.id("schedConflicts"),
      _creationTime: v.number(),
      ...conflictFields,
      appointment: v.union(v.null(), appointmentRowValidator),
    })
  ),
  /** Ativos (marcado/confirmado/chegou) cujo fim já passou e ninguém registrou o desfecho. */
  noOutcome: v.array(appointmentRowValidator),
  /** Sugestões de 1 toque (interpretação da confirmação do humano, PR C1). Só `view_all` ou mais. */
  suggestions: v.array(
    v.object({
      _id: v.id("schedInterpretations"),
      conversationId: v.id("conversations"),
      act: v.string(),
      parsed: v.object({ localDate: v.optional(v.string()), timeMin: v.optional(v.number()), serviceId: v.optional(v.id("schedServices")) }),
      /** Por que não marcou sozinho (código curto: `sem_ia`, `servico_ambiguo`, `regra:OUTSIDE_HOURS`…). */
      reason: v.optional(v.string()),
      /** Remarcar/cancelar: o agendamento-alvo, quando único. */
      appointmentId: v.optional(v.id("schedAppointments")),
      createdAt: v.number(),
    })
  ),
  capped: v.object({ approvals: v.boolean(), conflicts: v.boolean(), noOutcome: v.boolean(), suggestions: v.boolean() }),
});

export const listPending = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: pendingResultValidator,
  handler: async (ctx, args) => listPendingFor(ctx, await readerIfOn(ctx, args.organizationId), args),
});

/** Núcleo das pendências (sessão ou chave REST); o leitor já vem resolvido ou `null`. */
export async function listPendingFor(ctx: QueryCtx, reader: AgendaReader | null, args: { organizationId: Id<"organizations">; now: number; limits?: { perSection: number; readCap: number } }) {
  const noCap = { approvals: false, conflicts: false, noOutcome: false, suggestions: false };
  const empty = { enabled: false, approvals: [], conflicts: [], noOutcome: [], suggestions: [], capped: noCap };
  if (!Number.isFinite(args.now)) throw new ConvexError("Horário de referência inválido.");
  if (!reader) return empty;
  // A REST passa tetos menores (plano Free); a tela e o Copiloto usam os padrões. O corpo mora em `lib/schedAgendaReads`.
  return await readAgendaPending(ctx, args.organizationId, args.now, reader, args.limits);
}

const UNLINKED_READ_CAP = 300;
const UNLINKED_CAP = 50;
const UNLINKED_SUGGESTIONS = 20;

/**
 * Horários ativos daqui em diante marcados só pelo nome (sem contato nem lead). Grupo aparece uma vez, e só se ninguém dele tem contato.
 * `suggestion`: o contato de nome completo inequívoco. `now` arredondado à hora, como em `listPending`. Vazio sem `agenda: edit`.
 */
export const listUnlinked = query({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.object({
    items: v.array(v.object({ _id: v.id("schedAppointments"), name: v.string(), serviceName: v.string(), startTime: v.number(), suggestion: v.optional(v.object({ contactId: v.id("contacts"), name: v.string() })) })),
    capped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const reader = await readerIfOn(ctx, args.organizationId);
    if (!Number.isFinite(args.now)) throw new ConvexError("Horário de referência inválido.");
    if (!reader || !reader.canEdit) return { items: [], capped: false };
    const from = Math.floor(args.now / HOUR_MS) * HOUR_MS;
    let capped = false;
    const rows: Doc<"schedAppointments">[] = [];
    for (const status of ACTIVE_STATUSES) {
      const part = await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", args.organizationId).eq("status", status).gte("startTime", from))
        .take(UNLINKED_READ_CAP + 1);
      if (part.length > UNLINKED_READ_CAP) capped = true;
      rows.push(...part.slice(0, UNLINKED_READ_CAP));
    }
    const isLinked = (a: Doc<"schedAppointments">) => a.contactId !== undefined || a.leadId !== undefined;
    const linkedParties = new Set(rows.filter((a) => a.partyKey && isLinked(a)).map((a) => a.partyKey));
    const sees = appointmentVisibility(ctx, reader, await ownResourceIds(ctx, reader));
    const seenParty = new Set<string>();
    const picked: Doc<"schedAppointments">[] = [];
    for (const a of rows.sort((x, y) => x.startTime - y.startTime || x._creationTime - y._creationTime)) {
      if (isLinked(a) || a.needsAttention?.code === "proposal_expired") continue;
      if (a.partyKey && (linkedParties.has(a.partyKey) || seenParty.has(a.partyKey))) continue;
      if (!(await sees(a))) continue;
      if (a.partyKey && partyPrincipal(await readPartyRows(ctx, a))?._id !== a._id) continue; // só a pessoa principal se liga a um contato
      if (a.partyKey) seenParty.add(a.partyKey);
      if (picked.length >= UNLINKED_CAP) {
        capped = true;
        break;
      }
      picked.push(a);
    }
    const seesContacts = hasPermission(reader.permissions, "contacts", "view");
    const items = [];
    for (const [i, a] of picked.entries()) {
      const c = seesContacts && i < UNLINKED_SUGGESTIONS ? await unambiguousContactByName(ctx, args.organizationId, a.guestName, reader.scope ?? null) : null;
      items.push({ _id: a._id, name: a.guestName ?? "", serviceName: a.serviceName, startTime: a.startTime, ...(c ? { suggestion: { contactId: c._id, name: contactDisplayName(c) ?? "" } } : {}) });
    }
    return { items, capped };
  },
});

// ---------------------------------------------------------------------------
// Busca de horários
// ---------------------------------------------------------------------------

export const findSlotsReason = v.union(
  v.literal("ok"),
  v.literal("service_unavailable"),
  v.literal("no_matching_resource"),
  v.literal("unverifiable"),
  v.literal("module_off"),
  v.literal("no_access"),
  v.literal("appointment_unavailable")
);

/** Redundância: o wrapper também corta (a própria `searchSlots` já sanitiza por construção). */
export function redact(slot: Slot, audience: "staff" | "ai" | "public"): Slot {
  return audience === "staff" ? slot : { ...slot, resourceNames: [], reasons: [], reasonCodes: [], score: 0 };
}

/**
 * Candidatos → pontuação → modo inteligente → até `limit` horários (default 3; só a equipe pede mais).
 * `now` entra por argumento (o chamador arredonda ao minuto): a query não usa `Date.now()`.
 * Audiência `ai`/`public`: antecedência mínima aplicada, e a resposta NUNCA traz nome de recurso,
 * motivo nem pontuação. `rescheduleAppointmentId`: as alocações desse agendamento não contam.
 * FAIL-CLOSED: se um teto de leitura impediu de verificar o horário, ele NÃO é oferecido; sem nenhum
 * horário por isso, `reason:"unverifiable"`.
 */
export const findSlots = query({
  args: {
    organizationId: v.id("organizations"),
    serviceId: v.id("schedServices"),
    variantKey: v.optional(v.string()),
    fromLocalDate: v.string(),
    toLocalDate: v.optional(v.string()),
    period: v.optional(v.union(v.literal("manha"), v.literal("tarde"), v.literal("noite"), v.literal("qualquer"))),
    resourceIds: v.optional(v.array(v.id("schedResources"))),
    rescheduleAppointmentId: v.optional(v.id("schedAppointments")),
    /** Pessoas no mesmo horário (1–4): só horários em que a mesma sala comporta todas e há um profissional por pessoa. */
    partySize: v.optional(v.number()),
    audience: v.optional(v.union(v.literal("staff"), v.literal("ai"), v.literal("public"))),
    limit: v.optional(v.number()),
    now: v.number(),
  },
  returns: v.object({
    slots: v.array(slotValidator),
    hasMore: v.boolean(),
    relaxed: v.boolean(),
    relaxedDays: v.array(v.string()),
    mode: v.union(v.literal("off"), v.literal("rank"), v.literal("restrict")),
    firstPossible: v.optional(slotValidator),
    earliestBookableAt: v.number(),
    truncated: v.boolean(),
    reason: findSlotsReason,
  }),
  handler: async (ctx, args): Promise<FindSlotsResult> => {
    const reader = await resolveAgendaReader(ctx, args.organizationId, "view_own");
    // Carteira: `rescheduleAppointmentId` de agendamento fora da carteira = `appointment_unavailable`.
    return await findSlotsFor(ctx, reader ? await withMemberScope(ctx, reader) : null, args);
  },
});

type FindSlotsArgs = {
  organizationId: Id<"organizations">;
  serviceId: Id<"schedServices">;
  variantKey?: string;
  fromLocalDate: string;
  toLocalDate?: string;
  period?: "manha" | "tarde" | "noite" | "qualquer";
  resourceIds?: Id<"schedResources">[];
  rescheduleAppointmentId?: Id<"schedAppointments">;
  partySize?: number;
  audience?: "staff" | "ai" | "public";
  limit?: number;
  now: number;
};

/** Núcleo da busca (sessão ou chave REST): `reader` já resolvido por quem chama (`null` = sem acesso). */
export async function findSlotsFor(ctx: QueryCtx, reader: AgendaReader | null, args: FindSlotsArgs): Promise<FindSlotsResult> {
  const emptyWith = (reason: "module_off" | "no_access" | "appointment_unavailable"): FindSlotsResult => ({
    slots: [],
    hasMore: false,
    relaxed: false,
    relaxedDays: [],
    mode: "rank",
    firstPossible: undefined,
    earliestBookableAt: args.now,
    truncated: false,
    reason,
  });
  if (!reader) return emptyWith("no_access");
  if (!(await isSchedulingOn(ctx, args.organizationId))) return emptyWith("module_off");
  const audience = args.audience ?? "staff";

  let ignoreAppointmentId: Id<"schedAppointments"> | undefined;
  let allowArchivedService = false;
  if (args.rescheduleAppointmentId !== undefined) {
    const appt = await ctx.db.get(args.rescheduleAppointmentId);
    if (!appt || !(await appointmentVisibility(ctx, reader, await ownResourceIds(ctx, reader))(appt)) || !ACTIVE.has(appt.status)) {
      return emptyWith("appointment_unavailable");
    }
    ignoreAppointmentId = appt._id;
    // Remarcar agendamento de serviço arquivado depois: a equipe ainda acha horário (mesma regra da porta de reserva).
    allowArchivedService = audience === "staff" && appt.organizationId === args.organizationId && appt.serviceId === args.serviceId;
  }
  const res = await searchSlots(ctx, {
    organizationId: args.organizationId,
    serviceId: args.serviceId,
    variantKey: args.variantKey,
    fromLocalDate: args.fromLocalDate,
    toLocalDate: args.toLocalDate,
    period: args.period,
    resourceIds: args.resourceIds,
    ignoreAppointmentId,
    ...(allowArchivedService ? { allowArchivedService: true } : {}),
    partySize: args.partySize,
    audience,
    now: args.now,
    limit: args.limit,
  });
  return {
    slots: res.slots.map((s) => redact(s, audience)),
    hasMore: res.hasMore,
    relaxed: res.relaxed,
    relaxedDays: res.relaxedDays,
    mode: res.mode,
    firstPossible: res.firstPossible ? redact(res.firstPossible, audience) : undefined,
    earliestBookableAt: res.earliestBookableAt,
    truncated: res.truncated,
    reason: res.reason,
  };
}

export type FindSlotsResult = {
  slots: Slot[];
  hasMore: boolean;
  relaxed: boolean;
  relaxedDays: string[];
  mode: "off" | "rank" | "restrict";
  firstPossible: Slot | undefined;
  earliestBookableAt: number;
  truncated: boolean;
  reason: "ok" | "service_unavailable" | "no_matching_resource" | "unverifiable" | "module_off" | "no_access" | "appointment_unavailable";
};
