/**
 * Equipe, Relatórios e Painel: ops do PASSADO do registro de atribuição e do rollup por pessoa. Por conta, `dryRun`
 * padrão TRUE, idempotentes; a saída tem só contagens, dias e ids.
 *
 * `internalBackfillAssignments`: reconstrói as atribuições a PESSOAS anteriores a `beforeTime` (obrigatório: o instante
 * em que `LEAD_ASSIGNMENT_LEDGER` foi ligada para a conta). Fontes, nesta ordem: auditoria `assign` do lead, repasses
 * aceitos, e o lead que nasceu atribuído (só com auditoria `create`; importação não a grava e fica de fora). Aceite da
 * op em massa de repasses não vira linha (`skippedOp`). Linhas `via: "backfill"`, `approx: true`, SEM primeira resposta.
 * Escrita pela porta `lib/leadAssign.backfillLeadAssignments`.
 * Custo por página (`pageSize` leads, padrão 25, máximo 50, dos criados antes do corte): por lead, até 501 auditorias,
 * 101 repasses (mais a auditoria de cada aceito sem `assign` correspondente) e 501 linhas do registro, mais os membros
 * distintos da página (na prática, poucas dezenas de documentos por lead). Lead com histórico ou registro acima do teto
 * é pulado inteiro (`skippedTooBig`).
 *
 * `internalBackfillMemberDaily`: refaz `metricsMemberDaily` dos dias LOCAIS da conta de `fromDay` até antes de
 * `beforeDay` (obrigatório: o dia em que `METRICS_MEMBER_ROLLUP` foi ligada), a partir de `messages` e dos leads
 * fechados no dia. Linhas `approx: true`; SUBSTITUI o dia pela porta `lib/memberMetrics.replaceMemberDay` (linha ao vivo
 * fica). `pageSize` = teto de documentos da origem por execução (padrão 4000, máximo 6000; até 31 dias); dia que sozinho
 * passa do teto é pulado inteiro (`skippedDays`). Dia que terminou há menos de 6 h também (mensagem do celular ainda pode
 * chegar): com `beforeDay` = hoje, rodar depois das 6h locais.
 *
 * As duas execuções reais exigem a env ligada para a conta e se reagendam pelo cursor (as contagens das páginas
 * seguintes saem no log da função). O dry run devolve `nextCursor` para a próxima chamada.
 *
 * `internalVerifyMemberDaily`: compara um dia do rollup com a recontagem da origem. Só leitura.
 *
 *   npx convex run opsTeamBackfill:internalBackfillAssignments '{"organizationId":"…","beforeTime":1797260400000}'
 *   npx convex run opsTeamBackfill:internalBackfillAssignments '{"organizationId":"…","beforeTime":1797260400000,"dryRun":false}'
 *   npx convex run opsTeamBackfill:internalBackfillMemberDaily '{"organizationId":"…","fromDay":"2026-10-15","beforeDay":"2026-12-14"}'
 *   npx convex run opsTeamBackfill:internalBackfillMemberDaily '{"organizationId":"…","fromDay":"2026-10-15","beforeDay":"2026-12-14","dryRun":false}'
 *   npx convex run opsTeamBackfill:internalVerifyMemberDaily '{"organizationId":"…","day":"2026-12-13"}'
 */
import { v, ConvexError } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { isOffBusiness } from "./lib/contactRelation";
import { assignmentLedgerEnabled, backfillLeadAssignments, type BackfillAssignment } from "./lib/leadAssign";
import {
  applyMemberEvents,
  countsAsMemberMessage,
  memberRollupEnabled,
  readMemberDay,
  replaceMemberDay,
  resolveClosingMember,
  resolveDeviceMemberKey,
  type MemberDailyEvent,
  type MemberDailyTotals,
  type MemberKey,
} from "./lib/memberMetrics";
import { REPLY_TIME_BUCKETS } from "./lib/metricsCatalog";
import { localDayHour, safeMetricsTimezone } from "./lib/metricsRead";
import { addUtcDays, countsForMetrics, isReplyDim, outboundDim, utcDayStart, utcDaySpan } from "./lib/metricsRules";
import { awaitingFromHistory, LATE_ARRIVAL_MS, LOOKBACK_MESSAGES } from "./lib/metricsSource";
import { dayBounds } from "./lib/schedTime";

type Reader = { db: QueryCtx["db"] };

function clampPageSize(pageSize: number | undefined, fallback: number, max: number): number {
  if (pageSize === undefined) return fallback;
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new ConvexError("pageSize inválido");
  return Math.min(pageSize, max);
}

async function requireOrg(ctx: Reader, organizationId: Id<"organizations">): Promise<Doc<"organizations">> {
  const org = await ctx.db.get(organizationId);
  if (!org) throw new ConvexError("Conta não encontrada");
  return org;
}

// ── Registro de atribuição ──────────────────────────────────────────────────

const DEFAULT_LEADS = 25;
const MAX_LEADS = 50;
const AUDITS_PER_LEAD = 500;
const HANDOFFS_PER_LEAD = 100;
const MAX_REPORTED_IDS = 20;
const AUDITS_PER_HANDOFF = 10;
/** A auditoria do aceite e o repasse são gravados na mesma transação. */
const SAME_ACT_MS = 1000;

type AssignEvent = {
  at: number;
  /** Destino; ausente = ficou sem responsável. */
  to?: string;
  by?: Id<"teamMembers">;
  handoffId?: Id<"handoffs">;
  requestedAt?: number;
  creditFallback?: "admin";
  /** Quem a auditoria diz que era o responsável ANTES deste ato; ausente = a fonte não diz (repasse). */
  before?: { to?: string };
  /** Feito por uma op em massa: a data é a da op, não a do ato. */
  op?: boolean;
};

type PersonLookup = (id: string) => Promise<"person" | "ai" | "missing">;

/** O aceite deste repasse foi de uma op em massa? (Antes da porta única, só a auditoria do repasse diz.) */
async function acceptedByOp(ctx: Reader, handoff: Doc<"handoffs">): Promise<boolean> {
  const audits = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "handoff").eq("entityId", handoff._id))
    .take(AUDITS_PER_HANDOFF);
  return audits.some((a) => a.organizationId === handoff.organizationId && a.metadata?.op !== undefined);
}

/** O histórico de atribuições do lead, do mais antigo para o mais novo; `null` = grande demais. */
async function assignmentHistory(ctx: Reader, lead: Doc<"leads">, kindOf: PersonLookup): Promise<AssignEvent[] | null> {
  const audits = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "lead").eq("entityId", lead._id))
    .take(AUDITS_PER_LEAD + 1);
  const handoffs = await ctx.db
    .query("handoffs")
    .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
    .take(HANDOFFS_PER_LEAD + 1);
  if (audits.length > AUDITS_PER_LEAD || handoffs.length > HANDOFFS_PER_LEAD) return null;

  const events: AssignEvent[] = [];
  let created: (typeof audits)[number] | undefined;
  for (const audit of audits) {
    if (audit.organizationId !== lead.organizationId) continue;
    if (audit.action === "create") created ??= audit;
    if (audit.action !== "assign" || !audit.changes?.after) continue;
    const to = audit.changes.after.assignedTo;
    const before = audit.changes.before;
    const actor = audit.actorId;
    const handoffId = typeof audit.metadata?.handoffId === "string" ? ctx.db.normalizeId("handoffs", audit.metadata.handoffId) : null;
    events.push({
      at: audit.createdAt,
      ...(typeof to === "string" ? { to } : {}),
      ...(before ? { before: typeof before.assignedTo === "string" ? { to: before.assignedTo } : {} } : {}),
      ...(actor ? { by: actor } : {}),
      ...(handoffId ? { handoffId } : {}),
      ...(audit.metadata?.creditFallback === "admin" ? { creditFallback: "admin" as const } : {}),
      ...(audit.metadata?.op !== undefined ? { op: true } : {}),
    });
  }
  // Em ordem de criação (índice): a primeira é a troca mais antiga com auditoria.
  const firstAudit = events[0];
  let handoffBeforeFirstAudit = false;

  for (const handoff of handoffs) {
    if (handoff.organizationId !== lead.organizationId) continue;
    if (handoff.status !== "accepted" || !handoff.acceptedBy || handoff.resolvedAt === undefined) continue;
    const same = events.find(
      (e) => e.handoffId === handoff._id || (e.to === handoff.acceptedBy && Math.abs(e.at - handoff.resolvedAt!) <= SAME_ACT_MS)
    );
    if (same) {
      same.handoffId = handoff._id;
      same.requestedAt = handoff.createdAt;
      continue;
    }
    if (firstAudit && handoff.resolvedAt < firstAudit.at) handoffBeforeFirstAudit = true;
    events.push({
      at: handoff.resolvedAt, to: handoff.acceptedBy, by: handoff.acceptedBy, handoffId: handoff._id, requestedAt: handoff.createdAt,
      ...((await acceptedByOp(ctx, handoff)) ? { op: true } : {}),
    });
  }

  // Nasceu atribuído (só com auditoria de criação). Sem nenhuma troca no histórico, o responsável de hoje é o da
  // criação; com troca auditada, é o "antes" da primeira, se era uma pessoa e nenhum repasse aceito veio antes dela.
  const bornClosed = lead.closedAt !== undefined && lead.closedAt <= lead.createdAt;
  if (created && !bornClosed) {
    let born: string | undefined;
    if (events.length === 0) born = lead.assignedTo;
    else if (!handoffBeforeFirstAudit && firstAudit?.before?.to && (await kindOf(firstAudit.before.to)) === "person") {
      born = firstAudit.before.to;
    }
    const by = created.actorType === "system" ? undefined : created.actorId;
    if (born) events.unshift({ at: lead.createdAt, to: born, ...(by ? { by } : {}) });
  }
  return events.sort((a, b) => a.at - b.at);
}

/** Histórico → linhas do registro (só pessoas; anteriores ao corte). */
async function reconstruct(ctx: Reader, lead: Doc<"leads">, events: readonly AssignEvent[], beforeTime: number, kindOf: PersonLookup) {
  const closedAt = lead.closedType !== undefined ? lead.closedAt : undefined;
  type EndReason = "reassigned" | "unassigned" | "returned_to_ai";
  type Span = { event: AssignEvent; memberId: Id<"teamMembers">; next?: { at: number; reason: EndReason } };
  const spans: Span[] = [];
  const skipped = { ai: 0, afterCut: 0, closed: 0, archived: 0, noMember: 0, op: 0, unknownEnd: 0 };
  let open: Span | undefined;
  const end = async (at: number, to: string | undefined) => {
    if (!open) return;
    const reason: EndReason = to === undefined ? "unassigned" : (await kindOf(to)) === "ai" ? "returned_to_ai" : "reassigned";
    open.next = { at, reason };
    open = undefined;
  };

  for (const event of events) {
    // A auditoria diz que antes deste ato o responsável já era outro: houve uma troca sem rastro no meio.
    if (open && event.before && event.before.to !== open.memberId) await end(event.at, event.before.to);
    const kind = event.to === undefined ? undefined : await kindOf(event.to);
    const beforeCut = event.at < beforeTime;
    if (event.op && beforeCut) skipped.op += 1;
    if (kind === "person" && open && open.memberId === event.to) continue; // mesma pessoa: não é atribuição nova
    await end(event.at, event.to);
    if (event.op) continue; // a troca aconteceu, mas não é atendimento recebido naquela hora
    if (kind === "ai" && beforeCut) skipped.ai += 1;
    if (kind === "missing" && beforeCut) skipped.noMember += 1;
    if (kind !== "person") continue;
    // Lead já fechado não é atendimento recebido (mesma regra da porta ao vivo).
    if (closedAt !== undefined && event.at >= closedAt) {
      if (beforeCut) skipped.closed += 1;
      continue;
    }
    // Idem arquivado. Só se conhece o arquivamento de HOJE (`archivedAt`): lead desarquivado não guarda o antigo.
    if (lead.archivedAt !== undefined && event.at >= lead.archivedAt) {
      if (beforeCut) skipped.archived += 1;
      continue;
    }
    open = { event, memberId: event.to as Id<"teamMembers"> };
    spans.push(open);
  }

  const rows: BackfillAssignment[] = [];
  let currentAssignedAt: number | undefined;
  for (const span of spans) {
    const { event, memberId, next } = span;
    if (event.at >= beforeTime) {
      skipped.afterCut += 1;
      continue;
    }
    const closedFirst = closedAt !== undefined && closedAt > event.at && (next === undefined || closedAt < next.at);
    // Ficaria aberta, mas o lead já não é dela e nada diz quando deixou de ser.
    if (!closedFirst && next === undefined && memberId !== lead.assignedTo) {
      skipped.unknownEnd += 1;
      continue;
    }
    rows.push({
      memberId,
      assignedAt: event.at,
      ...(event.by ? { assignedBy: event.by } : {}),
      ...(event.handoffId ? { handoffId: event.handoffId } : {}),
      ...(event.requestedAt !== undefined ? { requestedAt: event.requestedAt } : {}),
      ...(event.creditFallback ? { creditFallback: event.creditFallback } : {}),
      ...(closedFirst
        ? { endedAt: closedAt, endReason: "lead_closed" as const }
        : next
          ? { endedAt: next.at, endReason: next.reason }
          : {}),
    });
    if (next === undefined && memberId === lead.assignedTo) currentAssignedAt = event.at;
  }
  return { rows, currentAssignedAt, skipped };
}

export const internalBackfillAssignments = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    /** Instante (ms) em que `LEAD_ASSIGNMENT_LEDGER` foi ligada para a conta: nada daí em diante é criado. */
    beforeTime: v.number(),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    /** Leads por página (padrão 25, máximo 50). */
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    ledgerEnabled: v.boolean(),
    /** Leads lidos nesta página. */
    scanned: v.number(),
    wouldInsert: v.number(),
    inserted: v.number(),
    skippedExisting: v.number(),
    /** Atribuições à IA (sem linha). */
    skippedAi: v.number(),
    skippedAfterCut: v.number(),
    /** Atribuições feitas com o lead já fechado. */
    skippedClosed: v.number(),
    /** Atribuições feitas com o lead já arquivado. */
    skippedArchived: v.number(),
    /** Destino que não existe mais (purgado) ou não é da conta. */
    skippedNoMember: v.number(),
    /** Atos da op em massa de repasses (não são atendimento recebido). */
    skippedOp: v.number(),
    /** Último trecho de quem já não é o responsável, sem rastro de quando deixou de ser. */
    skippedUnknownEnd: v.number(),
    skippedTooBig: v.number(),
    tooBigLeadIds: v.array(v.id("leads")),
    /** `leads.assignedAt` preenchidos (no dry run: a preencher). */
    stampedAssignedAt: v.number(),
    isDone: v.boolean(),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const pageSize = clampPageSize(args.pageSize, DEFAULT_LEADS, MAX_LEADS);
    if (!Number.isFinite(args.beforeTime) || args.beforeTime <= 0) throw new ConvexError("beforeTime inválido (use o instante em ms)");
    if (args.beforeTime > Date.now()) throw new ConvexError("beforeTime não pode ser no futuro");
    await requireOrg(ctx, args.organizationId);
    const ledgerEnabled = assignmentLedgerEnabled(args.organizationId);
    if (!dryRun && !ledgerEnabled) {
      throw new ConvexError("LEAD_ASSIGNMENT_LEDGER desligada para esta conta: ligue a env antes do backfill real");
    }

    const page = await ctx.db
      .query("leads")
      .withIndex("by_organization_and_created", (q) => q.eq("organizationId", args.organizationId).lt("createdAt", args.beforeTime))
      .paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    const members = new Map<string, "person" | "ai" | "missing">();
    const kindOf: PersonLookup = async (raw) => {
      let kind = members.get(raw);
      if (!kind) {
        const id = ctx.db.normalizeId("teamMembers", raw);
        const member = id ? await ctx.db.get(id) : null;
        kind = !member || member.organizationId !== args.organizationId ? "missing" : member.type === "human" ? "person" : "ai";
        members.set(raw, kind);
      }
      return kind;
    };

    const totals = {
      wouldInsert: 0, inserted: 0, skippedExisting: 0, skippedAi: 0, skippedAfterCut: 0,
      skippedClosed: 0, skippedArchived: 0, skippedNoMember: 0, skippedOp: 0, skippedUnknownEnd: 0, skippedTooBig: 0, stampedAssignedAt: 0,
    };
    const tooBigLeadIds: Id<"leads">[] = [];
    const tooBig = (leadId: Id<"leads">) => {
      totals.skippedTooBig += 1;
      if (tooBigLeadIds.length < MAX_REPORTED_IDS) tooBigLeadIds.push(leadId);
    };
    for (const lead of page.page) {
      const events = await assignmentHistory(ctx, lead, kindOf);
      if (!events) {
        tooBig(lead._id);
        continue;
      }
      const { rows, currentAssignedAt, skipped } = await reconstruct(ctx, lead, events, args.beforeTime, kindOf);
      const written = await backfillLeadAssignments(ctx, { lead, rows, currentAssignedAt, dryRun });
      if (written.tooBig) {
        tooBig(lead._id);
        continue;
      }
      totals.wouldInsert += written.inserted;
      if (!dryRun) totals.inserted += written.inserted;
      totals.skippedExisting += written.skippedExisting;
      if (written.stamped) totals.stampedAssignedAt += 1;
      totals.skippedAi += skipped.ai;
      totals.skippedAfterCut += skipped.afterCut;
      totals.skippedClosed += skipped.closed;
      totals.skippedArchived += skipped.archived;
      totals.skippedNoMember += skipped.noMember;
      totals.skippedOp += skipped.op;
      totals.skippedUnknownEnd += skipped.unknownEnd;
    }

    const nextCursor = page.isDone ? null : page.continueCursor;
    if (!dryRun) {
      const log = {
        organizationId: args.organizationId, cursor: args.cursor ?? null, nextCursor, pageSize,
        scanned: page.page.length, ...totals, tooBigLeadIds, isDone: page.isDone,
      };
      console.log(`[opsTeamBackfill] assignments ${JSON.stringify(log)}`);
      if (nextCursor) {
        await ctx.scheduler.runAfter(0, internal.opsTeamBackfill.internalBackfillAssignments, {
          organizationId: args.organizationId,
          beforeTime: args.beforeTime,
          dryRun: false,
          cursor: nextCursor,
          pageSize,
        });
      }
    }
    return { dryRun, ledgerEnabled, scanned: page.page.length, ...totals, tooBigLeadIds, isDone: page.isDone, nextCursor };
  },
});

// ── Rollup por pessoa ───────────────────────────────────────────────────────

const DEFAULT_DOCS = 4000;
const MAX_DOCS = 6000;
const MAX_DAYS_PER_RUN = 31;
const MAX_RANGE_DAYS = 400;
const MAX_DIVERGENCES = 100;

type MemberDaySource = {
  entries: { memberKey: MemberKey; events: MemberDailyEvent[] }[];
  sourceDocs: number;
  /** A origem do dia passou de `maxDocs`: `entries` está vazio e NÃO deve ser gravado. */
  truncated: boolean;
};

/**
 * Recontagem de UM (conta, dia local) direto na origem. Só leitura; serve o backfill e a conferência.
 * Aproximações: dono do número e "contato fora do comercial" são os de HOJE; agente pela API com membro humano não se
 * distingue da pessoa (a chave não fica na mensagem); fechamento é o estado atual do lead (reaberto ou apagado some,
 * arquivado não entra); mensagem do aparelho gravada mais de 6 h depois do fim do dia não é achada.
 */
async function computeMemberDay(
  ctx: Reader,
  args: { organizationId: Id<"organizations">; day: string; timeZone: string; maxDocs: number }
): Promise<MemberDaySource> {
  const { organizationId, day, timeZone, maxDocs } = args;
  const { start, end } = dayBounds(day, timeZone);
  const byMember = new Map<MemberKey, MemberDailyEvent[]>();
  const add = (memberKey: MemberKey, event: MemberDailyEvent) => {
    const list = byMember.get(memberKey);
    if (list) list.push(event);
    else byMember.set(memberKey, [event]);
  };
  const truncated = (sourceDocs: number): MemberDaySource => ({ entries: [], sourceDocs, truncated: true });

  const scanned = await ctx.db
    .query("messages")
    .withIndex("by_organization", (q) =>
      q.eq("organizationId", organizationId).gte("_creationTime", start).lt("_creationTime", end + LATE_ARRIVAL_MS)
    )
    .take(maxDocs + 1);
  if (scanned.length > maxDocs) return truncated(scanned.length);
  let sourceDocs = scanned.length;

  const byConversation = new Map<Id<"conversations">, Doc<"messages">[]>();
  for (const message of scanned) {
    if (message.createdAt < start || message.createdAt >= end || !countsForMetrics(message)) continue;
    if (message.direction !== "inbound" && message.direction !== "outbound") continue;
    const list = byConversation.get(message.conversationId);
    if (list) list.push(message);
    else byConversation.set(message.conversationId, [message]);
  }

  const deviceKeys = new Map<string, MemberKey>();
  for (const [conversationId, messages] of byConversation) {
    // Conversa sem saída de gente no dia não credita nada: nem é lida.
    if (!messages.some((m) => m.direction === "outbound" && m.senderType === "human")) continue;
    if (sourceDocs >= maxDocs) return truncated(sourceDocs);
    const conversation = await ctx.db.get(conversationId);
    sourceDocs++;
    if (!conversation || conversation.organizationId !== organizationId || conversation.kind === "group") continue;
    const offBusiness = isOffBusiness(conversation.contactRelation);

    // Ordem de CHEGADA, como o ao vivo processou (mesma reconstrução de `reply_time` de `lib/metricsSource`).
    messages.sort((a, b) => a._creationTime - b._creationTime);
    let awaiting: number | undefined;
    if (!offBusiness) {
      const before = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).lt("createdAt", start))
        .order("desc")
        .take(LOOKBACK_MESSAGES);
      sourceDocs += before.length;
      awaiting = awaitingFromHistory([...before].sort((a, b) => b._creationTime - a._creationTime));
    }

    for (const message of messages) {
      const at = message.createdAt;
      if (message.direction === "inbound") {
        if (!offBusiness) awaiting ??= at;
        continue;
      }
      if (!isReplyDim(outboundDim(message.senderType, message.metadata))) continue;
      const replyMs = awaiting !== undefined && at >= awaiting ? at - awaiting : undefined;
      awaiting = undefined;
      const { senderId, metadata } = message;
      const device = !senderId && metadata?.via === "device";
      if (message.senderType !== "human" || (!senderId && !device)) continue;
      if (!countsAsMemberMessage({ contactRelation: conversation.contactRelation, senderId, metadata })) continue;
      let memberKey: MemberKey;
      if (senderId) {
        memberKey = senderId;
      } else {
        const configKey = conversation.channelConfigId ?? "";
        const cached = deviceKeys.get(configKey);
        memberKey = cached ?? (await resolveDeviceMemberKey(ctx, { organizationId, channelConfigId: conversation.channelConfigId }));
        deviceKeys.set(configKey, memberKey);
      }
      add(memberKey, { kind: "message", via: senderId ? "app" : "device", ...(replyMs !== undefined ? { replyMs } : {}) });
    }
  }

  if (sourceDocs >= maxDocs) return truncated(sourceDocs);
  const room = maxDocs - sourceDocs;
  const closed = await ctx.db
    .query("leads")
    .withIndex("by_organization_and_closed", (q) => q.eq("organizationId", organizationId).gte("closedAt", start).lt("closedAt", end))
    .take(room + 1);
  sourceDocs += closed.length;
  if (closed.length > room) return truncated(sourceDocs);
  const closingKeys = new Map<string, MemberKey>();
  for (const lead of closed) {
    if (!lead.closedType || lead.archivedAt !== undefined) continue;
    let memberKey: MemberKey | undefined = lead.closedOwnerId;
    if (memberKey === undefined) {
      const pair = `${lead.assignedTo ?? ""}|${lead.channelConfigId ?? ""}`;
      memberKey = closingKeys.get(pair) ?? (await resolveClosingMember(ctx, { organizationId, lead }));
      closingKeys.set(pair, memberKey);
    }
    add(memberKey, { kind: "closure", closedType: lead.closedType, value: lead.value, currency: lead.currency });
  }

  return { entries: [...byMember].map(([memberKey, events]) => ({ memberKey, events })), sourceDocs, truncated: false };
}

export const internalBackfillMemberDaily = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    /** Dia local (AAAA-MM-DD) em que `METRICS_MEMBER_ROLLUP` foi ligada: nada daí em diante é escrito. */
    beforeDay: v.string(),
    fromDay: v.string(),
    dryRun: v.optional(v.boolean()),
    /** Dia de onde continuar; ausente = `fromDay`. */
    cursor: v.optional(v.union(v.string(), v.null())),
    /** Teto de documentos lidos na origem por execução (padrão 4000, máximo 6000). */
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    rollupEnabled: v.boolean(),
    days: v.array(
      v.object({
        day: v.string(),
        status: v.union(v.literal("planned"), v.literal("replaced"), v.literal("skipped_too_big"), v.literal("skipped_incomplete")),
        sourceDocs: v.number(),
        /** Pessoas (e "device"/"shared"/"none") com algo no dia. */
        rows: v.number(),
        written: v.number(),
        deleted: v.number(),
        /** Linhas ao vivo (sem `approx`) que o dia já tem: nunca são tocadas. Acima de zero = confira o `beforeDay`. */
        liveRows: v.number(),
      })
    ),
    skippedDays: v.array(v.object({ day: v.string(), reason: v.string() })),
    sourceDocs: v.number(),
    isDone: v.boolean(),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const pageSize = clampPageSize(args.pageSize, DEFAULT_DOCS, MAX_DOCS);
    if (utcDayStart(args.fromDay) === null || utcDayStart(args.beforeDay) === null) {
      throw new ConvexError("Período inválido (use AAAA-MM-DD)");
    }
    if (args.fromDay >= args.beforeDay) throw new ConvexError("fromDay precisa ser anterior a beforeDay");
    if (utcDaySpan(args.fromDay, args.beforeDay) > MAX_RANGE_DAYS) throw new ConvexError(`Período máximo de ${MAX_RANGE_DAYS} dias`);
    const org = await requireOrg(ctx, args.organizationId);
    const timeZone = safeMetricsTimezone(org.settings.timezone);
    if (args.beforeDay > localDayHour(Date.now(), timeZone).day) throw new ConvexError("beforeDay não pode ser depois de hoje (fuso da conta)");
    const rollupEnabled = memberRollupEnabled(args.organizationId);
    if (!dryRun && !rollupEnabled) {
      throw new ConvexError("METRICS_MEMBER_ROLLUP desligada para esta conta: ligue a env antes do backfill real");
    }
    let day = args.cursor ?? args.fromDay;
    if (utcDayStart(day) === null || day < args.fromDay) throw new ConvexError("cursor inválido");

    const days: Array<{
      day: string; status: "planned" | "replaced" | "skipped_too_big" | "skipped_incomplete";
      sourceDocs: number; rows: number; written: number; deleted: number; liveRows: number;
    }> = [];
    const skippedDays: { day: string; reason: string }[] = [];
    let budget = pageSize;
    let sourceDocs = 0;
    const empty = { rows: 0, written: 0, deleted: 0 };
    const liveRowsOf = async (of: string) =>
      (await readMemberDay(ctx, { organizationId: args.organizationId, day: of })).filter((r) => r.approx !== true).length;

    while (day < args.beforeDay && days.length < MAX_DAYS_PER_RUN) {
      // Dia que acabou há pouco ainda pode receber mensagem do celular: gravá-lo agora deixaria a linha incompleta.
      if (dayBounds(day, timeZone).end + LATE_ARRIVAL_MS > Date.now()) {
        days.push({ day, status: "skipped_incomplete", sourceDocs: 0, ...empty, liveRows: await liveRowsOf(day) });
        skippedDays.push({ day, reason: "o dia terminou há menos de 6 h: rodar depois das 6h locais" });
        day = addUtcDays(day, 1);
        continue;
      }
      const source = await computeMemberDay(ctx, { organizationId: args.organizationId, day, timeZone, maxDocs: budget });
      if (source.truncated) {
        // Orçamento parcial: o dia fica para a próxima execução. Orçamento cheio: o dia não cabe, pula.
        if (budget < pageSize) break;
        days.push({ day, status: "skipped_too_big", sourceDocs: source.sourceDocs, ...empty, liveRows: await liveRowsOf(day) });
        skippedDays.push({ day, reason: `origem do dia passa de ${pageSize} documentos (pageSize máximo ${MAX_DOCS})` });
        sourceDocs += source.sourceDocs;
        day = addUtcDays(day, 1);
        break;
      }
      const liveRows = await liveRowsOf(day);
      const { written, deleted } = dryRun
        ? empty
        : await replaceMemberDay(ctx, { organizationId: args.organizationId, day, entries: source.entries });
      days.push({ day, status: dryRun ? "planned" : "replaced", sourceDocs: source.sourceDocs, rows: source.entries.length, written, deleted, liveRows });
      sourceDocs += source.sourceDocs;
      budget -= source.sourceDocs;
      day = addUtcDays(day, 1);
      if (budget <= 0) break;
    }

    const isDone = day >= args.beforeDay;
    const nextCursor = isDone ? null : day;
    if (!dryRun) {
      const log = {
        organizationId: args.organizationId, cursor: args.cursor ?? null, nextCursor, pageSize,
        days: days.length, daysWithLiveRows: days.filter((d) => d.liveRows > 0).map((d) => d.day), skippedDays, sourceDocs, isDone,
      };
      console.log(`[opsTeamBackfill] member_daily ${JSON.stringify(log)}`);
      if (nextCursor) {
        await ctx.scheduler.runAfter(0, internal.opsTeamBackfill.internalBackfillMemberDaily, {
          organizationId: args.organizationId,
          beforeDay: args.beforeDay,
          fromDay: args.fromDay,
          dryRun: false,
          cursor: nextCursor,
          pageSize,
        });
      }
    }
    return { dryRun, rollupEnabled, days, skippedDays, sourceDocs, isDone, nextCursor };
  },
});

/** Campos comparáveis de uma linha: contagens, faixas e valor por moeda. */
function fieldsOf(totals: MemberDailyTotals): Map<string, number> {
  const out = new Map<string, number>([
    ["msgsApp", totals.msgsApp],
    ["msgsDevice", totals.msgsDevice],
    ["replyCount", totals.replyCount],
    ["replySumMs", totals.replySumMs],
    ["won", totals.won],
    ["lost", totals.lost],
  ]);
  REPLY_TIME_BUCKETS.forEach((bucket, i) => out.set(`replyBuckets.${bucket.key}`, totals.replyBuckets[i] ?? 0));
  for (const [currency, value] of Object.entries(totals.wonValue ?? {})) out.set(`wonValue.${currency}`, value);
  return out;
}

export const internalVerifyMemberDaily = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    day: v.string(),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    day: v.string(),
    ok: v.boolean(),
    truncated: v.boolean(),
    sourceDocs: v.number(),
    /** Pessoas comparadas (dos dois lados). */
    compared: v.number(),
    divergences: v.array(v.object({ memberKey: v.string(), field: v.string(), rollup: v.number(), source: v.number() })),
    divergencesTruncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const pageSize = clampPageSize(args.pageSize, DEFAULT_DOCS, MAX_DOCS);
    if (utcDayStart(args.day) === null) throw new ConvexError("Dia inválido (use AAAA-MM-DD)");
    const org = await requireOrg(ctx, args.organizationId);
    const timeZone = safeMetricsTimezone(org.settings.timezone);
    const source = await computeMemberDay(ctx, { organizationId: args.organizationId, day: args.day, timeZone, maxDocs: pageSize });
    const report = { day: args.day, sourceDocs: source.sourceDocs };
    if (source.truncated) {
      return { ...report, ok: false, truncated: true, compared: 0, divergences: [], divergencesTruncated: false };
    }

    const zero = applyMemberEvents(null, []);
    const sourceRows = new Map<string, MemberDailyTotals>(source.entries.map((e) => [e.memberKey, applyMemberEvents(null, e.events)]));
    const rollupRows = new Map<string, MemberDailyTotals>(
      (await readMemberDay(ctx, { organizationId: args.organizationId, day: args.day })).map((r) => [r.memberKey, r])
    );
    const keys = [...new Set([...sourceRows.keys(), ...rollupRows.keys()])].sort();
    const divergences: { memberKey: string; field: string; rollup: number; source: number }[] = [];
    for (const memberKey of keys) {
      const rollup = fieldsOf(rollupRows.get(memberKey) ?? zero);
      const counted = fieldsOf(sourceRows.get(memberKey) ?? zero);
      for (const field of new Set([...rollup.keys(), ...counted.keys()])) {
        const a = rollup.get(field) ?? 0;
        const b = counted.get(field) ?? 0;
        if (Math.abs(a - b) > 1e-6) divergences.push({ memberKey, field, rollup: a, source: b });
      }
    }
    return {
      ...report,
      ok: divergences.length === 0,
      truncated: false,
      compared: keys.length,
      divergences: divergences.slice(0, MAX_DIVERGENCES),
      divergencesTruncated: divergences.length > MAX_DIVERGENCES,
    };
  },
});
