/**
 * Agenda v2 (E1): leituras da agenda extraídas de `scheduling.ts` para que a tela (query com sessão) e o Copiloto
 * (executor com o membro já autenticado pelo vínculo) usem EXATAMENTE o mesmo código. As queries de `scheduling.ts`
 * só resolvem o leitor (`resolveAgendaReader`) e chamam estas funções; o Copiloto monta o leitor do membro por
 * `agendaReaderOfMember` e chama as mesmas. Nada aqui usa `Date.now()` nem `.filter()`.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { computeDayAvailability, MAX_BLOCK_MIN, usableIntervals } from "./schedAvailability";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";
import { type AgendaReader, appointmentVisibility, hideUnseenConversations, memberResourcesOf, personResourceIdsOf, readInternalEventsOfMembers } from "./schedRead";
import { canSeeConversationId } from "./memberScopeDb";
import { SUGGESTION_TTL_MS } from "./schedInterpretPure";
import { ACTIVE_STATUSES } from "./schedStatus";
import { assertValidTimezone, dayBounds, isValidLocalDate, type LocalDate } from "./schedTime";
import { toAppointmentRow } from "./schedViews";

export const DAY_APPOINTMENTS_CAP = 200;
/** Documentos lidos da faixa que antecede o dia (agendamentos que podem cruzar a meia-noite). */
export const CROSSING_READ_CAP = 100;
export const DEFAULT_PENDING_CAP = 50;
export const PENDING_CAP = DEFAULT_PENDING_CAP;
/** Documentos lidos (no máximo) por seção quando o filtro de visibilidade é aplicado depois do índice. */
export const DEFAULT_VISIBLE_READ_CAP = 300;
export const VISIBLE_READ_CAP = DEFAULT_VISIBLE_READ_CAP;
export const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const ACTIVE = new Set<string>(ACTIVE_STATUSES);

/**
 * Ordem do GRUPO (acertos): no mesmo início e mesmo `partyKey`, a titular (quem tem contato) primeiro e depois a ordem de
 * criação (Acompanhante 1, 2…). Sem grupo, a ordem de criação desempata.
 */
export function compareParty(a: Doc<"schedAppointments">, b: Doc<"schedAppointments">): number {
  if (a.partyKey && a.partyKey === b.partyKey) {
    const ta = a.contactId !== undefined ? 0 : 1;
    const tb = b.contactId !== undefined ? 0 : 1;
    if (ta !== tb) return ta - tb;
  }
  return a._creationTime - b._creationTime;
}

/**
 * Fila de pedidos (acertos): por `startTime` crescente, os VENCIDOS (`proposal_expired` ou horário já passado) no fim (os
 * mais recentes primeiro entre eles), o grupo junto com a titular primeiro. Ordem só em memória sobre o que o índice leu.
 */
export function compareApprovalQueue(now: number): (a: Doc<"schedAppointments">, b: Doc<"schedAppointments">) => number {
  const expired = (x: Doc<"schedAppointments">) => (x.needsAttention?.code === "proposal_expired" || x.startTime < now ? 1 : 0);
  return (a, b) => {
    const ea = expired(a);
    const eb = expired(b);
    if (ea !== eb) return ea - eb;
    if (a.startTime !== b.startTime) return ea === 1 ? b.startTime - a.startTime : a.startTime - b.startTime;
    return compareParty(a, b);
  };
}

/** Leitor da agenda de um membro JÁ autenticado (sem sessão): mesma regra de `resolveAgendaReader`, ou `null`. */
export function agendaReaderOfMember(member: Doc<"teamMembers">, min: "view_own" | "view_all" | "edit" | "manage" = "view_own"): AgendaReader | null {
  if (member.status !== "active" || member.type !== "human") return null;
  const permissions = resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
  if (!hasPermission(permissions, "agenda", min)) return null;
  return {
    member,
    level: permissions.agenda,
    seesAll: hasPermission(permissions, "agenda", "view_all"),
    canEdit: hasPermission(permissions, "agenda", "edit"),
    canManage: hasPermission(permissions, "agenda", "manage"),
    permissions,
  };
}

export async function ownResourceIds(ctx: QueryCtx, reader: AgendaReader): Promise<Set<Id<"schedResources">>> {
  return reader.seesAll ? new Set() : await personResourceIdsOf(ctx, reader.member._id);
}

/**
 * Lê `rows` em ordem e junta até `limit` itens que passam em `accept`, parando em `readCap` documentos lidos
 * (o filtro de visibilidade vem DEPOIS do índice, então o teto de leitura é o que limita o custo).
 * `more` = há mais itens aceitos além do limite OU o teto de leitura cortou; `cursorRow` = última linha
 * entregue (se `more` por limite) ou última lida (se cortou pelo teto): de onde continuar.
 */
export async function scanVisible<T>(
  rows: AsyncIterable<T>,
  accept: (row: T) => boolean | Promise<boolean>,
  limit: number,
  readCap: number
): Promise<{ items: T[]; more: boolean; cursorRow: T | null }> {
  const items: T[] = [];
  let read = 0;
  let lastRead: T | null = null;
  for await (const row of rows) {
    read++;
    if (await accept(row)) {
      if (items.length >= limit) return { items, more: true, cursorRow: items[items.length - 1] };
      items.push(row);
    }
    lastRead = row;
    if (read >= readCap) return { items, more: true, cursorRow: lastRead };
  }
  return { items, more: false, cursorRow: null };
}

/**
 * Redação por PERMISSÃO (`agenda: view_all`+), nunca por `seesAll`: o restrito pela carteira tem `seesAll:false` na tela e
 * na REST (`withMemberScope`), mas preço e motivo de fechamento são da permissão, não do escopo de clientes; assim app e REST coincidem.
 */
const seesAllByPermission = (reader: Pick<AgendaReader, "permissions">) => hasPermission(reader.permissions, "agenda", "view_all");

/**
 * Regra ÚNICA de redação de fechamento/serviço para quem só tem `agenda: view_own` (usada por `listAgendaDay` e
 * `schedulingConfig.getConfig`). `view_all`+ (permissão, não `reader.seesAll`) vê tudo; `view_own` perde o motivo livre e o autor
 * do fechamento (`reason`, `createdBy`; o `reasonCode` estruturado fica) e o preço do serviço (`priceCents`).
 * Os campos são `v.optional` nos validators de retorno, então a ausência é válida.
 */
export function redactException<T extends { reason?: string; createdBy?: unknown }>(reader: Pick<AgendaReader, "permissions">, row: T) {
  if (seesAllByPermission(reader)) return row;
  const { reason: _reason, createdBy: _createdBy, ...rest } = row;
  void [_reason, _createdBy];
  return rest;
}

export function redactService<T extends { priceCents?: number }>(reader: Pick<AgendaReader, "permissions">, row: T) {
  if (seesAllByPermission(reader)) return row;
  const { priceCents: _price, ...rest } = row;
  void _price;
  return rest;
}

export function emptyAgendaDay(localDate: string) {
  return { enabled: false, timezone: "", localDate, resources: [], appointments: [], busy: [], exceptions: [], capped: false };
}

/** Grade do dia (a mesma da tela `listAgendaDay`). O leitor já foi resolvido e o módulo conferido pelo chamador. */
export async function readAgendaDay(ctx: QueryCtx, organizationId: Id<"organizations">, localDate: LocalDate, reader: AgendaReader) {
    const empty = emptyAgendaDay(localDate);
    if (!isValidLocalDate(localDate)) throw new ConvexError("Data inválida: use o formato AAAA-MM-DD.");
    const org = await ctx.db.get(organizationId);
    if (!org) return empty;
    const tz = assertValidTimezone(org.settings.timezone);
    const bounds = dayBounds(localDate, tz);

    const resourceRows = await ctx.db
      .query("schedResources")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .take(101);
    const resources = resourceRows.filter((r) => r.active).sort((a, b) => a.sortOrder - b.sortOrder);
    const exceptionRows = await ctx.db
      .query("schedExceptions")
      .withIndex("by_organization_and_date", (q) => q.eq("organizationId", organizationId).eq("localDate", localDate))
      .take(200);
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_start", (q) =>
        q.eq("organizationId", organizationId).gte("startTime", bounds.start).lt("startTime", bounds.end)
      )
      .take(DAY_APPOINTMENTS_CAP + 1);
    // Quem começou ANTES do dia e cruza a meia-noite: o bloco tem teto `MAX_BLOCK_MIN`, então só pode ter começado
    // nessa faixa (mesmo índice, sem `.filter()`). Lê do mais perto da meia-noite para trás (quem cruza é quem
    // começou mais tarde), com teto próprio; entra quem ainda não terminou à meia-noite.
    const windowStart = bounds.start - MAX_BLOCK_MIN * MINUTE_MS;
    const before = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_start", (q) => q.eq("organizationId", organizationId).gte("startTime", windowStart).lt("startTime", bounds.start))
      .order("desc")
      .take(CROSSING_READ_CAP);
    const crossing = before.filter((a) => a.endTime > bounds.start).reverse();
    const all = [...crossing, ...rows];
    const own = await ownResourceIds(ctx, reader);
    const page = all.slice(0, DAY_APPOINTMENTS_CAP);
    // Carteira: com escopo restrito a visibilidade inclui a carteira (lê lead/conversa/contato, com memória).
    const sees = appointmentVisibility(ctx, reader, own);
    const seen = await Promise.all(page.map(sees));
    const appointments = await hideUnseenConversations(
      ctx,
      reader,
      page
        .filter((_, i) => seen[i])
        .sort((a, b) => a.startTime - b.startTime || compareParty(a, b))
        .map(toAppointmentRow)
    );
    const busy = reader.seesAll
      ? []
      : page
          .filter((a, i) => !seen[i] && ACTIVE.has(a.status))
          .map((a) => ({ resourceIds: a.resources.filter((r) => r.allocated).map((r) => r.resourceId), start: a.blockStart, end: a.blockEnd }))
          .filter((b) => b.resourceIds.length > 0);
    const exceptions = exceptionRows.map((e) => redactException(reader, e));

    const day = computeDayAvailability({
      date: localDate,
      tz,
      resources,
      exceptions: exceptionRows,
      allocations: [],
      // Compromisso interno do profissional (inclusive dia inteiro) tira o horário dele, como na busca e na porta. Entra só
      // o intervalo (sem título); leitura extra só para os membros que são recurso do dia.
      internalEvents: (await readInternalEventsOfMembers(ctx, organizationId, bounds, memberResourcesOf(resources))).events,
    });
    return {
      enabled: true,
      timezone: tz,
      localDate: localDate,
      resources: resources.map((r) => {
        const d = day.get(r._id)!;
        return {
          _id: r._id,
          kind: r.kind,
          name: r.name,
          capacity: r.capacity,
          ...(r.sharedOnlyWithinParty === true ? { sharedOnlyWithinParty: true } : {}),
          sortOrder: r.sortOrder,
          ...(r.teamMemberId !== undefined ? { teamMemberId: r.teamMemberId } : {}),
          open: usableIntervals(d),
          closed: d.closed,
          blocks: d.blocks.map((b) => ({ start: b.start, end: b.end })),
        };
      }),
      appointments,
      busy,
      exceptions: exceptions as Doc<"schedExceptions">[],
      capped: all.length > DAY_APPOINTMENTS_CAP,
    };
}

/** Pendências da equipe (as mesmas de `listPending`). `nowArg` é arredondado à hora aqui. */
export async function readAgendaPending(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  nowArg: number,
  reader: AgendaReader,
  /** A REST passa tetos menores (plano Free); a tela e o Copiloto usam os padrões (`PENDING_CAP`/`VISIBLE_READ_CAP`). */
  limits?: { perSection: number; readCap: number }
) {
    const PENDING_CAP = limits?.perSection ?? DEFAULT_PENDING_CAP;
    const VISIBLE_READ_CAP = limits?.readCap ?? DEFAULT_VISIBLE_READ_CAP;
    const now = Math.floor(nowArg / HOUR_MS) * HOUR_MS;
    const own = await ownResourceIds(ctx, reader);
    const visible = appointmentVisibility(ctx, reader, own);
    // `view_all`+ aceita tudo: lê só `limit + 1`; `view_own` lê até VISIBLE_READ_CAP.
    const readCap = reader.seesAll ? PENDING_CAP + 1 : VISIBLE_READ_CAP;

    // Pedidos (acertos, revisão do #258): a fila mostra o MAIS URGENTE primeiro, então o teto tem de cortar pelo fim. Duas
    // leituras no mesmo índice: os de início futuro em ordem crescente a partir de `now`; com sobra, os de início já passado
    // (vencidos), do mais recente para trás. Ler `desc` e só depois ordenar devolvia os mais DISTANTES e escondia o próximo.
    const upcoming = await scanVisible(
      ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", organizationId).eq("status", "pending_approval").gte("startTime", now))
        .order("asc"),
      visible,
      PENDING_CAP,
      readCap
    );
    const pastRoom = PENDING_CAP - upcoming.items.length;
    const past =
      pastRoom > 0
        ? await scanVisible(
            ctx.db
              .query("schedAppointments")
              .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", organizationId).eq("status", "pending_approval").lt("startTime", now))
              .order("desc"),
            visible,
            pastRoom,
            reader.seesAll ? pastRoom + 1 : VISIBLE_READ_CAP
          )
        : null;
    // Fila cheia de futuros: os de início passado (no fim da ordem) ficaram de fora; um `first()` diz se existe algum (para o
    // restrito pela carteira é aproximado: o primeiro pode não ser visível, e "há mais" apenas mostra o aviso de teto).
    const pastLeftOut =
      past === null &&
      (await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", organizationId).eq("status", "pending_approval").lt("startTime", now))
        .first()) !== null;
    const approvals = { items: [...upcoming.items, ...(past?.items ?? [])], more: upcoming.more || (past?.more ?? false) || pastLeftOut };

    const conflictScan = await scanVisible(
      ctx.db
        .query("schedConflicts")
        .withIndex("by_organization_and_status_and_created", (q) => q.eq("organizationId", organizationId).eq("status", "open"))
        .order("desc"),
      async (c) => {
        const appt = await ctx.db.get(c.appointmentId);
        if (appt && appt.organizationId !== organizationId) return false;
        return appt ? visible(appt) : reader.seesAll;
      },
      PENDING_CAP,
      readCap
    );
    const conflicts = [];
    for (const c of conflictScan.items) {
      const appt = await ctx.db.get(c.appointmentId);
      const { organizationId: _o, status: _s, resolvedAt: _ra, resolvedBy: _rb, ...rest } = c;
      void [_o, _s, _ra, _rb];
      conflicts.push({ ...rest, appointment: appt ? (await hideUnseenConversations(ctx, reader, [toAppointmentRow(appt)]))[0] : null });
    }

    const open: Doc<"schedAppointments">[] = [];
    let noOutcomeCapped = false;
    for (const status of ["scheduled", "confirmed", "checked_in"] as const) {
      const part = await scanVisible(
        ctx.db
          .query("schedAppointments")
          .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", organizationId).eq("status", status).lt("startTime", now))
          .order("desc"),
        async (a) => a.endTime <= now && (await visible(a)),
        PENDING_CAP,
        // `view_all`: poucos em andamento ficam de fora do filtro; folga para eles.
        reader.seesAll ? PENDING_CAP + 20 : VISIBLE_READ_CAP
      );
      noOutcomeCapped = noOutcomeCapped || part.more;
      open.push(...part.items);
    }
    open.sort((a, b) => b.startTime - a.startTime);
    noOutcomeCapped = noOutcomeCapped || open.length > PENDING_CAP;

    let suggestions: Array<{
      _id: Id<"schedInterpretations">;
      conversationId: Id<"conversations">;
      act: string;
      parsed: { localDate?: string; timeMin?: number; serviceId?: Id<"schedServices"> };
      reason?: string;
      appointmentId?: Id<"schedAppointments">;
      createdAt: number;
    }> = [];
    let suggestionsCapped = false;
    // Carteira: o restrito com `agenda` ≥ `view_all` continua recebendo as sugestões, só as de conversa
    // da carteira (filtro sobre as 100 mais recentes; `capped` já sinaliza quando a janela bate o teto).
    const scope = reader.scope && !reader.scope.all ? reader.scope : null;
    if (reader.seesAll || (scope && hasPermission(reader.permissions, "agenda", "view_all"))) {
      const recent = await ctx.db
        .query("schedInterpretations")
        .withIndex("by_organization_and_status_and_created", (q) => q.eq("organizationId", organizationId).eq("status", "open"))
        .order("desc")
        .take(100);
      // Aberta e ainda dentro das 48 h (a validade é lida aqui: não há job que a feche; `now` já vem arredondado à hora).
      let matching = recent.filter((i) => i.status === "open" && i.decision === "proposed" && now - i.createdAt < SUGGESTION_TTL_MS);
      if (scope) {
        const verdicts = await Promise.all(matching.map((i) => canSeeConversationId(ctx, scope, i.conversationId)));
        matching = matching.filter((_, k) => verdicts[k]);
      }
      suggestionsCapped = matching.length > PENDING_CAP || recent.length >= 100;
      suggestions = matching.slice(0, PENDING_CAP).map((i) => ({
        _id: i._id,
        conversationId: i.conversationId,
        act: i.act,
        parsed: i.parsed,
        ...(i.reason ? { reason: i.reason } : {}),
        ...(i.appointmentId ? { appointmentId: i.appointmentId } : {}),
        createdAt: i.createdAt,
      }));
    }

    return {
      enabled: true,
      approvals: await hideUnseenConversations(ctx, reader, [...approvals.items].sort(compareApprovalQueue(now)).map(toAppointmentRow)),
      conflicts,
      noOutcome: await hideUnseenConversations(ctx, reader, open.slice(0, PENDING_CAP).map(toAppointmentRow)),
      suggestions,
      capped: { approvals: approvals.more, conflicts: conflictScan.more, noOutcome: noOutcomeCapped, suggestions: suggestionsCapped },
    };
}

/** Agendamentos ATIVOS aceitos (visíveis ao leitor) por status no cartão "Agenda de hoje"; acima disso `capped`. */
export const TODAY_PER_STATUS_CAP = 50;
/** Quem começou antes do dia e cruza a meia-noite: aceitos por status na faixa anterior (a faixa tem no máximo `MAX_BLOCK_MIN`). */
const TODAY_CROSSING_PER_STATUS_CAP = 50;

export function emptyTodayAppointments(localDate: string) {
  return { enabled: false, localDate, appointments: [], capped: false };
}

/**
 * Leitura LEVE do dia para o Painel: só agendamentos ATIVOS (por índice de status e início, sem recursos, exceções
 * nem disponibilidade), só os que o leitor pode ver (`appointmentVisibility`; `view_own` não recebe ocupação anônima).
 * O leitor já foi resolvido e o módulo conferido pelo chamador.
 *
 * - `fromTime` (UTC ms, já arredondado pelo cliente; a query não lê o relógio): a leitura do dia começa em
 *   `max(início do dia, fromTime - MAX_BLOCK_MIN)`, para o teto não ser gasto com o que já passou.
 * - O teto vale para os VISÍVEIS (`scanVisible`): o filtro de visibilidade corre durante a leitura, então o
 *   horário de um `view_own` depois do 50º da org não se perde. `view_own` lê até `VISIBLE_READ_CAP` documentos por
 *   status (índice por status e início; não há índice por criador ou profissional sem `undefined`).
 * - `capped` é calculado sobre o que o leitor vê (ou sobre o teto de leitura, que não diz quantos agendamentos a org tem).
 * - Fuso inválido da org: vazio, nunca erro (o Painel não pode cair por isso).
 */
export async function readTodayAppointments(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  localDate: LocalDate,
  reader: AgendaReader,
  fromTime?: number
) {
  if (!isValidLocalDate(localDate)) throw new ConvexError("Data inválida: use o formato AAAA-MM-DD.");
  const org = await ctx.db.get(organizationId);
  if (!org) return emptyTodayAppointments(localDate);
  let bounds: { start: number; end: number };
  try {
    bounds = dayBounds(localDate, assertValidTimezone(org.settings.timezone));
  } catch {
    return emptyTodayAppointments(localDate);
  }
  const lo = fromTime !== undefined && Number.isFinite(fromTime) ? Math.max(bounds.start, fromTime - MAX_BLOCK_MIN * MINUTE_MS) : bounds.start;
  const own = await ownResourceIds(ctx, reader);
  const visible = appointmentVisibility(ctx, reader, own);
  const readCap = reader.seesAll ? TODAY_PER_STATUS_CAP + 1 : VISIBLE_READ_CAP;
  const found: Doc<"schedAppointments">[] = [];
  let capped = false;
  for (const status of ACTIVE_STATUSES) {
    const day = await scanVisible(
      ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) =>
          q.eq("organizationId", organizationId).eq("status", status).gte("startTime", lo).lt("startTime", bounds.end)
        ),
      visible,
      TODAY_PER_STATUS_CAP,
      readCap
    );
    capped = capped || day.more;
    found.push(...day.items);
    // Quem cruza a meia-noite só interessa se a leitura começa no início do dia (senão já terminou antes de `fromTime`).
    if (lo === bounds.start) {
      const before = await scanVisible(
        ctx.db
          .query("schedAppointments")
          .withIndex("by_organization_and_status_and_start", (q) =>
            q.eq("organizationId", organizationId).eq("status", status).gte("startTime", bounds.start - MAX_BLOCK_MIN * MINUTE_MS).lt("startTime", bounds.start)
          )
          .order("desc"),
        async (a) => a.endTime > bounds.start && (await visible(a)),
        TODAY_CROSSING_PER_STATUS_CAP,
        reader.seesAll ? TODAY_CROSSING_PER_STATUS_CAP + 1 : VISIBLE_READ_CAP
      );
      capped = capped || before.more;
      found.push(...before.items);
    }
  }
  const appointments = await hideUnseenConversations(ctx, reader, found.sort((a, b) => a.startTime - b.startTime || compareParty(a, b)).map(toAppointmentRow));
  return { enabled: true, localDate, appointments, capped };
}
