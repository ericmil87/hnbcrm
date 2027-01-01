/**
 * Agenda v2 (A3b): PORTAS ÚNICAS de reserva. Tudo que cria, move ou libera vaga passa por aqui.
 *
 * QUEM ESCREVE: só este arquivo insere/altera/apaga `schedAppointments` e `schedAllocations`
 * (`schedulingPort.test.ts` falha o build com um insert fora daqui). Efeitos (audit, activity,
 * webhook, etapa do funil) ficam em `schedBookingEffects.ts`, que não toca nessas tabelas.
 *
 * COMO IMPEDE MARCAÇÃO DUPLA (relatório 08 §1): `assertCapacityAndAllocate` é a ÚNICA função que
 * lê a faixa de capacidade (`schedAllocations.by_resource_and_start`, `blockStart ∈ [bs − L, be)`,
 * `.collect()`) e a ÚNICA que insere linhas de alocação, na MESMA mutation. O Convex registra a
 * faixa lida no read set; duas reservas concorrentes do mesmo recurso se conflitam por OCC, a
 * segunda reexecuta, vê a primeira e recusa. `L = MAX_BLOCK_MIN` é um teto fixo de código
 * (`assertBlockWithinCap` recusa bloco maior antes de qualquer insert). A capacidade é lida do
 * documento do recurso DENTRO da mutation; nada que veio de query/argumento/oferta é confiável.
 * Trocar o padrão por doc-guarda = mudar só o corpo dessa função.
 *
 * REGRAS: capacidade é bloqueio duro para TODAS as origens (única exceção: `conflictToQueue`, só
 * `human_message`, que nasce SEM alocação no recurso em conflito + linha em `schedConflicts`).
 * `warn` só passa com `force` e só para classe `staff`; IA e link público nunca forçam.
 *
 * RELÓGIO: uma leitura de `Date.now()` por ato (`args.now ?? Date.now()`), passada adiante.
 * As mutations públicas leem uma vez e passam `now`.
 *
 * DOCUMENTOS LIDOS POR OPERAÇÃO (limite de leituras por transação do plano Free; N = alocações
 * na faixa de cada recurso, hoje dezenas no máximo; R = recursos do plano, ≤ 4):
 *  - `bookAppointmentCore` com recursos informados (caminho feliz): org 1 + settings 1 + serviço 1
 *    + contato/lead/conversa ≤ 3 + exceções do dia (ex.) + recursos R + faixa de capacidade
 *    R×N (regras) + R×N (porta; é a leitura autoritativa) + agendamentos do contato ≤ 50 + ≤ 11
 *    + compromissos internos ≤ 300 (só se há recurso-pessoa ligado a membro) + idempotência/
 *    duplicata ≤ 21 + webhooks da org (memo) + lead 1 + etapa 1. Típico da clínica: 15–40.
 *  - sem `resourceIds`: + `schedResources.by_organization` ≤ 100.
 *  - falha com fallback/alternativas: + até 12 recursos × (faixa do dia) + eventos internos do dia
 *    + exceções do dia reaproveitadas. Típico 40–120. Só no caminho de falha.
 *  - `rescheduleAppointmentCore`: o de reservar + agendamento antigo 1 + alocações do antigo ≤ 4.
 *  - `cancelAppointmentCore`: org 1 + serviço 1 + alocações ≤ 4 + conflitos ≤ 10 (+ ~3 de efeito).
 *  - `setAppointmentStatusCore`: org 1 + settings 1 + (aprovação com proposta: antigo 1 + alocações
 *    ≤ 4) + lead 1 + etapa 1 (+ ~3 de efeito).
 *  - `undoAppointmentStatusCore`: auditoria ≤ 20 + serviço 1 + recursos R + (recriar: faixa R×N×2).
 *  - `changeResourceCore`: o de reservar sem contato/idempotência + alocações do próprio ≤ 4.
 *  Plano de unificação: `lib/schedRead.loadWindow` (A3a) fará as leituras de faixa das QUERIES;
 *  as portas continuam com leitura própria dentro da transação (nunca confiam na query).
 *
 * NOTIFICAÇÕES: os pontos de chamada estão marcados com `NOTIFY:` (A3c conflito, A4 sem desfecho, D1 aprovação,
 * IA marcou sozinha / teto diário da IA).
 *
 * TETO DIÁRIO DA IA POR ORG (`ai.maxAiBookingsPerOrgPerDay`, padrão 20, 0 = sem teto): conta só o que a IA marcou
 * SOZINHA (carimbo de nascimento `aiAutoBooked`; pendente, aprovado depois ou aprovado por humano no rascunho não conta).
 * Só quando a IA pede `scheduled` sem aprovação humana e a política deixaria (`auto` + aceite, sem aviso, não é 1ª visita),
 * `aiDailyCapReached` percorre `schedAppointments.by_organization_and_origin_and_createdAt` (org, `ai`,
 * `createdAt ≥ início do dia local`) na MESMA mutation, parando ao achar `teto` carimbados ou ao ler
 * `AI_DAILY_CAP_SCAN_MAX` linhas (estouro sem conclusão = FAIL-CLOSED: teto atingido). Acima do teto nasce
 * `pending_approval` (nunca recusa); a conta só sobe (cancelar não reabre vaga). Corrida: a faixa percorrida entra no
 * read set; se a leitura chegou ao fim da faixa, outra marcação da IA da mesma org inserida ao mesmo tempo conflita por
 * OCC e reexecuta (teto exato entre concorrentes); se parou antes, já decidiu "acima do teto" e inserção nova não muda
 * isso. Custo de OCC: a faixa também conflita com patch concorrente em agendamento da IA criado hoje (aprovar, cancelar).
 * Aproximado: o "dia" é o do `now` de cada mutation. O aviso "teto atingido" sai uma vez por dia local por org
 * (carimbo `schedJobState.lastAiCapNoticeDate`).
 */
import { ConvexError, v as values, type Value } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isOffBusiness } from "./contactRelation";
import { sanitizeFollowUpNote } from "./followUpNote";
import { MODULE_LABELS, modulesOf } from "./orgModules";
import {
  assertBlockWithinCap,
  assertUnits,
  type AllocationLite,
  capacityCheck,
  capacityReadRange,
  computeDayAvailability,
  type ExceptionLite,
  type Interval,
  MAX_BLOCK_MIN,
  rowsForParty,
  rowsInCapacityWindow,
} from "./schedAvailability";
import {
  type Candidate,
  durationFor,
  generateCandidates,
  requirementMatches,
  type ServiceRequirementLite,
  unitsFor,
} from "./schedCandidates";
import { notifyAiBooked, notifyPendingApproval } from "./schedApprovalNotify";
import { notifyProfessionalsOfAct, notifyProfessionalsOfBooking } from "./schedProfessionalNotify";
import { claimAiCapNoticeDay } from "./schedOutcomeNotice";
import { AI_DAILY_CAP_SCAN_MAX, DEPOSIT_PAID_CENTS_MAX, MAX_RESOURCES_PER_ORG, UNDO_BOOKING_REASON, UNDO_BOOKING_WINDOW_MIN, UNDO_HUMAN_CONFIRM_WINDOW_MIN } from "./schedConstants";
import { isValidPartySize, MAX_PARTY_COMPANIONS, MAX_PARTY_SIZE, MIN_PARTY_SIZE, sharedResourceIds } from "./schedParty";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";
import {
  type AppointmentWebhookEvent,
  actorClassOf,
  actorMemberId,
  appointmentLabel,
  appointmentSnapshot,
  emitAppointmentWebhook,
  moveFunnelStage,
  recordAppointmentActivity,
  recordAppointmentAudit,
  restoreStageAfterUndo,
  type SchedActor,
} from "./schedBookingEffects";
import {
  applyForce,
  evaluateRules,
  originClass,
  RULE_MATRIX,
  type RuleCode,
  type SchedOrigin,
  type Violation,
} from "./schedRules";
import { resolveSchedSettings, type ResolvedSchedSettings } from "./schedSettingsDefaults";
import {
  allocationEffect,
  canUndo,
  checkTransition,
  AWAITING_OUTCOME_STATUSES,
  isActiveStatus,
  type SchedStatus,
} from "./schedStatus";
import {
  blockCovered,
  effectiveAllocationUnits,
  exceptionsUnverifiedOn,
  loadWindow,
  memberResourcesOf,
  readExceptionsRange,
  readInternalEventsOfMembers,
  type WindowData,
} from "./schedRead";
import { type Slot, toSlot } from "./schedViews";
import { assertValidTimezone, dayBounds, localDateOf, type LocalDate } from "./schedTime";

export type { SchedActor } from "./schedBookingEffects";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_EPOCH_MS = 4_102_444_800_000;
const MAX_ALTERNATIVES = 3;
const MAX_ALT_RESOURCES = 12;
const CONTACT_WINDOW_CAP = 50;
const CONTACT_FUTURE_CAP = 10;
const NOTES_MAX = 500;
const GUEST_NAME_MAX = 80;
const REASON_MAX = 200;
const UNDO_AUDIT_SCAN = 20;
const UNAVAILABLE = "Esse horário não está disponível.";
export const IDEMPOTENCY_REUSED_MESSAGE = "Esta chave de idempotência já foi usada com outros dados.";
const IDEMPOTENCY_REUSED = IDEMPOTENCY_REUSED_MESSAGE;

/**
 * Chave de idempotência: quando o pedido NOMEIA recursos, o conjunto (ordem não importa) tem de ser o do agendamento
 * existente. Pedido sem `resourceIds` (a porta escolheu) não restringe. Limite: se a 1ª chamada caiu no plano alternativo
 * (`allowResourceFallback`), repetir com os mesmos `resourceIds` pedidos dá `idempotency_key_reused`; repita sem eles.
 */
export function sameResourceSet(existing: ReadonlyArray<{ resourceId: string }>, requested: readonly string[] | undefined): boolean {
  if (requested === undefined || requested.length === 0) return true;
  const a = new Set(existing.map((r) => r.resourceId));
  const b = new Set(requested);
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** Códigos que dependem do RECURSO escolhido: trocar de recurso pode resolver. */
const RESOURCE_CODES: readonly RuleCode[] = [
  "CAPACITY_EXCEEDED",
  "BUFFER_OVERLAP",
  "RESOURCE_CLOSED",
  "OUTSIDE_HOURS",
  "RESOURCE_BLOCKED",
  "INTERNAL_EVENT_OVERLAP",
];
/** `needsAttention.code` que a troca de recurso resolve. */
const RESOURCE_ATTENTION_CODES: readonly string[] = ["capacity_conflict", "resource_closed", "resource_removed", "no_resource"];
/** "Trocar sala" só reavalia o que é do recurso; tempo e contato não mudam. */
const REASSIGN_CODES: readonly RuleCode[] = [...RESOURCE_CODES, "WRONG_ORG_OR_INACTIVE"];

// ---------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------

/** Alternativa de horário: MESMO formato `Slot` da busca (`lib/schedViews`), sanitizado pela audiência do ator. */
export type Alternative = Slot;
export type BookFailure = { ok: false; violations: Violation[]; alternatives: Alternative[] };
export type BookPlanItem = { role: string; resourceId: Id<"schedResources">; units: number; resourceName?: string };
export type BookResult =
  | {
      ok: true;
      appointmentId: Id<"schedAppointments">;
      status: SchedStatus;
      created: boolean;
      duplicate: boolean;
      inConflict: boolean;
      warnings: Violation[];
    }
  | { ok: true; preview: true; plan: BookPlanItem[]; warnings: Violation[]; duplicateOf?: Id<"schedAppointments"> }
  | BookFailure;

export type BookArgs = {
  organizationId: Id<"organizations">;
  actor: SchedActor;
  origin: SchedOrigin;
  mode?: "commit" | "preview";
  serviceId: Id<"schedServices">;
  variantKey?: string;
  startTime: number;
  contactId?: Id<"contacts">;
  leadId?: Id<"leads">;
  conversationId?: Id<"conversations">;
  guestName?: string;
  /** Sinal pago registrado por quem marca (só a equipe e a importação). Em grupo, fica na linha principal. */
  depositPaid?: { cents: number; at: number; by?: Id<"teamMembers"> };
  partyKey?: string;
  /** Só na PRÉVIA de quem vai marcar um grupo: a prévia segue sendo a da pessoa principal, mas as alternativas da recusa servem para as N. */
  partySize?: number;
  resourceIds?: Id<"schedResources">[];
  /**
   * `false` = o recurso PEDIDO em `resourceIds` nunca é trocado por outro (tela em que a pessoa escolheu a sala ou
   * viu o plano na revisão). Com a lista completa (um por requisito) não há plano alternativo: recurso cheio vira
   * recusa com alternativas. Com lista parcial (só a sala), só o que o servidor completou sozinho pode trocar.
   * Ausente/`true` = comportamento de sempre (plano alternativo do mesmo início quando o pedido está cheio).
   */
  allowResourceFallback?: boolean;
  initialStatus?: "pending_approval" | "scheduled";
  force?: string[];
  conflictToQueue?: boolean;
  rescheduleOfId?: Id<"schedAppointments">;
  notes?: string;
  idempotencyKey?: string;
  sourceMessageId?: Id<"messages">;
  /** Campos extras da auditoria de criação (D1: `conversationId`, `offer`, `agentRunId` da tool da IA). Sem texto de cliente. */
  auditMetadata?: Record<string, string | number | boolean>;
  /**
   * IA com aprovação HUMANA do ato (modo sugestão: a pessoa aprovou o rascunho que reserva; `approvedBy` da tool).
   * Não é "a IA marcou sozinha": pula o teto diário da IA, não ganha `aiAutoBooked` e não gera `appointment_ai_booked`.
   * Só vale para ator `ai` (nas outras classes é ignorado).
   */
  humanApproved?: boolean;
  /** Sinal exigido (só origem `ai`): nasce aguardando a equipe e, sem comprovante até `now + holdMs`, a vaga é solta (`schedulingDeposit`). */
  deposit?: { newPeople: number; holdMs: number; remindMs?: number; receipt?: { at: number; messageId: Id<"messages"> } };
  now?: number;
};

// ---------------------------------------------------------------------------
// Utilidades pequenas
// ---------------------------------------------------------------------------

function compact<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function fail(message: string): never {
  throw new ConvexError(message);
}

/** Erro de regra padrão: `{ code: "sched_rules", violations, alternatives }` (violações são dados simples). */
export function throwSchedRules(violations: Violation[], alternatives: Alternative[]): never {
  throw new ConvexError({
    code: "sched_rules",
    violations: violations as unknown as Value[],
    alternatives: alternatives as unknown as Value[],
  });
}

function cleanText(raw: string | undefined, max: number, strict: boolean): string | undefined {
  if (raw === undefined) return undefined;
  // eslint-disable-next-line no-control-regex
  let text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (strict) text = sanitizeFollowUpNote(text);
  text = text.slice(0, max).trim();
  return text.length > 0 ? text : undefined;
}

function contactDisplayName(c: Doc<"contacts"> | null): string | undefined {
  if (!c) return undefined;
  const name = `${c.firstName ?? ""} ${c.lastName ?? ""}`.replace(/\s+/g, " ").trim();
  return name.length > 0 ? name : undefined;
}

/** Violação com a mesma semântica de `evaluateRules`: severidade pela classe, mensagem genérica fora do staff. */
function violationFor(code: RuleCode, origin: SchedOrigin, staffMessage: string, detail?: Record<string, unknown>): Violation | null {
  const cls = originClass(origin);
  const severity = RULE_MATRIX[code][cls];
  if (severity === "na") return null;
  const v: Violation = { code, severity, message: cls === "staff" ? staffMessage : UNAVAILABLE };
  if (cls === "staff" && detail) v.detail = detail;
  return v;
}

function blockOrAlways(code: RuleCode, origin: SchedOrigin, message: string, detail?: Record<string, unknown>): Violation {
  return violationFor(code, origin, message, detail) ?? { code, severity: "block", message: UNAVAILABLE };
}

/** Lista FECHADA de origens por ator: o link público só nasce `public`, a IA só `ai`, etc. */
function assertActorOrigin(actor: SchedActor, origin: SchedOrigin): void {
  const allowed: SchedOrigin[] =
    actor.type === "human"
      ? ["staff", "api", "import"]
      : actor.type === "ai"
        ? ["ai"]
        : actor.via === "public_link"
          ? ["public"]
          : actor.via === "human_message"
            ? ["human_message"]
            : actor.via === "reminder_reply"
              ? [] // a resposta ao lembrete só CONFIRMA presença; nunca marca
              : ["waitlist", "import"];
  if (!allowed.includes(origin)) fail("Origem do agendamento incompatível com quem está marcando.");
}

function assertOrgModule(org: Doc<"organizations"> | null): Doc<"organizations"> {
  if (!org) fail("Organização não encontrada");
  if (!modulesOf(org).scheduling) fail(`Módulo não habilitado: ${MODULE_LABELS.scheduling}`);
  return org;
}

function orgTimezone(org: Doc<"organizations">): string {
  return assertValidTimezone(org.settings.timezone);
}

async function loadSettings(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<ResolvedSchedSettings> {
  const doc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
  return resolveSchedSettings(doc);
}

/**
 * Recarrega o agendamento (estado fresco). A IA só age em agendamento da PRÓPRIA conversa: contato (e
 * lead, quando há) do agendamento têm de ser os da conversa do ator; senão, "não encontrado".
 */
async function loadAppointment(
  ctx: MutationCtx,
  appointment: Doc<"schedAppointments">,
  actor?: SchedActor
): Promise<Doc<"schedAppointments">> {
  const fresh = await ctx.db.get(appointment._id);
  if (!fresh || fresh.organizationId !== appointment.organizationId) fail("Agendamento não encontrado");
  if (actor?.type === "ai" && !(await belongsToConversation(ctx, fresh, actor.conversationId))) fail("Agendamento não encontrado");
  return fresh;
}

async function belongsToConversation(
  ctx: MutationCtx,
  a: Doc<"schedAppointments">,
  conversationId: Id<"conversations">
): Promise<boolean> {
  const conv = await ctx.db.get(conversationId);
  if (!conv || conv.organizationId !== a.organizationId || !conv.leadId) return false;
  const lead = await ctx.db.get(conv.leadId);
  if (!lead || lead.organizationId !== a.organizationId || !lead.contactId) return false;
  if (a.contactId !== lead.contactId) return false;
  return a.leadId === undefined || a.leadId === lead._id;
}

// ---------------------------------------------------------------------------
// A PORTA DE CAPACIDADE (única que lê a faixa e insere alocações)
// ---------------------------------------------------------------------------

export type AllocPlanEntry = { role: string; resource: Doc<"schedResources">; units: number; exclusive?: boolean };

/** Linhas da faixa de capacidade do recurso (já normalizadas: `exclusive` e, em sala só do mesmo grupo, a linha de outro grupo = capacidade inteira). */
async function readCapacityRows(
  ctx: MutationCtx,
  resource: Pick<Doc<"schedResources">, "_id" | "capacity" | "sharedOnlyWithinParty">,
  blockStart: number,
  blockEnd: number,
  partyKey: string | undefined,
  ignoreAppointmentId?: Id<"schedAppointments">
): Promise<AllocationLite[]> {
  const range = capacityReadRange(blockStart, blockEnd);
  const rows = await ctx.db
    .query("schedAllocations")
    .withIndex("by_resource_and_start", (q) =>
      q.eq("resourceId", resource._id).gte("blockStart", range.from).lt("blockStart", range.to)
    )
    .collect();
  const normalized: AllocationLite[] = rows.map((r) => ({
    appointmentId: r.appointmentId,
    resourceId: r.resourceId,
    blockStart: r.blockStart,
    blockEnd: r.blockEnd,
    coreStart: r.coreStart,
    coreEnd: r.coreEnd,
    units: effectiveAllocationUnits(r, resource.capacity),
    partyKey: r.partyKey,
  }));
  const others = rowsInCapacityWindow(normalized, blockStart, blockEnd).filter(
    (r) => ignoreAppointmentId === undefined || r.appointmentId !== ignoreAppointmentId
  );
  return rowsForParty(others, resource, partyKey);
}

async function deleteAllocationRows(ctx: MutationCtx, appointmentId: Id<"schedAppointments">): Promise<void> {
  const rows = await ctx.db
    .query("schedAllocations")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId))
    .take(50);
  for (const row of rows) await ctx.db.delete(row._id);
}

/**
 * Capacidade reduzida com atendimento JÁ em andamento: quem começou antes da mudança não é mexido, e a linha ganha a
 * marca `capacityGrandfatheredAt` (a única escrita fora de `assertCapacityAndAllocate` nas alocações, só este campo)
 * para o excesso ser verificável, não uma heurística de relógio.
 */
export async function markCapacityGrandfatheredCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; allocationIds: Id<"schedAllocations">[]; now: number }
): Promise<number> {
  let marked = 0;
  for (const id of args.allocationIds) {
    const row = await ctx.db.get(id);
    if (!row || row.organizationId !== args.organizationId || row.coreStart >= args.now) continue;
    if (row.capacityGrandfatheredAt === undefined) {
      await ctx.db.patch(id, { capacityGrandfatheredAt: args.now });
      marked++;
    }
  }
  return marked;
}

export type AllocationSnapshot = { resourceId: string; role: string; units: number; exclusive: boolean };

/** Retrato das linhas de alocação (ids, papel, unidades, exclusividade): o desfazer recria EXATAMENTE isto. */
async function snapshotAllocations(ctx: MutationCtx, appointmentId: Id<"schedAppointments">): Promise<AllocationSnapshot[]> {
  const rows = await ctx.db
    .query("schedAllocations")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId))
    .take(50);
  return rows.map((r) => ({ resourceId: r.resourceId, role: r.role, units: r.units, exclusive: r.exclusive === true }));
}

/** Libera a vaga do agendamento (cancelar, falta, remarcar). */
async function releaseAllocations(ctx: MutationCtx, appointmentId: Id<"schedAppointments">): Promise<void> {
  await deleteAllocationRows(ctx, appointmentId);
}

/**
 * ÚNICA função que lê a faixa de capacidade e insere em `schedAllocations`.
 * 1. `assertBlockWithinCap` e `assertUnits` (bloco ≤ L; unidades inteiras ≥ 1);
 * 2. por recurso, soma as unidades do plano e lê a faixa `[bs − L, be)` com `.collect()`;
 * 3. checa pelo PICO no núcleo `[coreStart, coreEnd)`; `exclusive` ocupa a capacidade inteira;
 * 4. só com TODOS os recursos aprovados insere as linhas (tudo ou nada). `onCapacityFail: "skip"`
 *    (só `conflictToQueue`) aloca os que cabem e devolve os que não couberam em `skipped`.
 * `replaceExisting` apaga as linhas atuais do MESMO agendamento só depois da aprovação (trocar
 * sala, desfazer): as linhas dele não contam contra si mesmo.
 */
export async function assertCapacityAndAllocate(
  ctx: MutationCtx,
  input: {
    appointmentId: Id<"schedAppointments">;
    organizationId: Id<"organizations">;
    plan: AllocPlanEntry[];
    blockStart: number;
    blockEnd: number;
    coreStart: number;
    coreEnd: number;
    ignoreAppointmentId?: Id<"schedAppointments">;
    replaceExisting?: boolean;
    onCapacityFail?: "reject" | "skip";
  }
): Promise<{ ok: true; skipped: Id<"schedResources">[] } | { ok: false; resourceId: Id<"schedResources"> }> {
  assertBlockWithinCap(input.blockStart, input.blockEnd);
  if (!(input.coreStart >= input.blockStart && input.coreEnd <= input.blockEnd && input.coreEnd > input.coreStart)) {
    throw new Error("Núcleo do agendamento fora do bloco.");
  }
  const unitsByResource = new Map<Id<"schedResources">, number>();
  const resolved = input.plan.map((entry) => {
    const units = entry.exclusive ? entry.resource.capacity : entry.units;
    assertUnits(units);
    unitsByResource.set(entry.resource._id, (unitsByResource.get(entry.resource._id) ?? 0) + units);
    return { ...entry, units };
  });
  // O grupo vem do DOCUMENTO: nenhum chamador (trocar sala, desfazer, realocar) pode esquecê-lo.
  const partyKey = (await ctx.db.get(input.appointmentId))?.partyKey;
  const ignoreId = input.replaceExisting ? input.appointmentId : input.ignoreAppointmentId;
  const failedResources = new Set<Id<"schedResources">>();
  const seen = new Set<Id<"schedResources">>();
  for (const entry of resolved) {
    const resource = entry.resource;
    if (seen.has(resource._id)) continue;
    seen.add(resource._id);
    if (resource.organizationId !== input.organizationId || !resource.active) {
      failedResources.add(resource._id);
      continue;
    }
    const rows = await readCapacityRows(ctx, resource, input.blockStart, input.blockEnd, partyKey, ignoreId);
    const verdict = capacityCheck({
      rows,
      capacity: resource.capacity,
      units: unitsByResource.get(resource._id)!,
      start: input.coreStart,
      end: input.coreEnd,
      which: "core",
    });
    if (!verdict.ok) failedResources.add(resource._id);
  }
  if (failedResources.size > 0 && input.onCapacityFail !== "skip") {
    return { ok: false, resourceId: [...failedResources][0] };
  }
  if (input.replaceExisting) await deleteAllocationRows(ctx, input.appointmentId);
  for (const entry of resolved) {
    if (failedResources.has(entry.resource._id)) continue;
    await ctx.db.insert(
      "schedAllocations",
      compact({
        organizationId: input.organizationId,
        appointmentId: input.appointmentId,
        resourceId: entry.resource._id,
        role: entry.role,
        blockStart: input.blockStart,
        blockEnd: input.blockEnd,
        coreStart: input.coreStart,
        coreEnd: input.coreEnd,
        units: entry.units,
        exclusive: entry.exclusive ? true : undefined,
        partyKey,
      })
    );
  }
  return { ok: true, skipped: [...failedResources] };
}

// ---------------------------------------------------------------------------
// Carregador mínimo (tudo que decide é lido AQUI, dentro da mutation)
// ---------------------------------------------------------------------------

/** `service_archived`: o serviço existe na org mas foi arquivado (mensagem própria para a equipe; genérica para IA/link). */
type Problem = "service" | "service_archived" | "resource" | "contact" | "requirement";
type Resource = Doc<"schedResources">;

type BookingContext = {
  org: Doc<"organizations">;
  tz: string;
  settings: ResolvedSchedSettings;
  service: Doc<"schedServices">;
  contact: Doc<"contacts"> | null;
  contactId?: Id<"contacts">;
  leadId?: Id<"leads">;
  conversationId?: Id<"conversations">;
};

type ResourceBook = { orgId: Id<"organizations">; byId: Map<string, Resource | null>; all: Resource[] | null };

function newResourceBook(orgId: Id<"organizations">): ResourceBook {
  return { orgId, byId: new Map(), all: null };
}

/** Recurso do id, ou null (inexistente OU de outra org: indistinguíveis). */
async function getResource(ctx: MutationCtx, rb: ResourceBook, id: Id<"schedResources">): Promise<Resource | null> {
  if (rb.byId.has(id)) return rb.byId.get(id)!;
  const doc = await ctx.db.get(id);
  const own = doc && doc.organizationId === rb.orgId ? doc : null;
  rb.byId.set(id, own);
  return own;
}

async function loadPool(ctx: MutationCtx, rb: ResourceBook): Promise<Resource[]> {
  if (rb.all) return rb.all;
  const rows = await ctx.db
    .query("schedResources")
    .withIndex("by_organization", (q) => q.eq("organizationId", rb.orgId))
    .take(MAX_RESOURCES_PER_ORG);
  for (const r of rows) rb.byId.set(r._id, r);
  rb.all = rows;
  return rows;
}

function bySortOrder(a: Resource, b: Resource): number {
  return a.sortOrder - b.sortOrder || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0);
}

type PlanItem = { role: string; req: ServiceRequirementLite; resource: Resource; units: number; exclusive: boolean };

function toPlanItem(req: ServiceRequirementLite, resource: Resource): PlanItem {
  return { role: req.role, req, resource, units: unitsFor(req, resource), exclusive: req.exclusive === true };
}

/**
 * Serviço arquivado: MARCAR NOVO é recusado para todos. Ato sobre agendamento EXISTENTE (`existing`: remarcar, proposta
 * de remarcação, trocar recurso, fechamento/conflito) usa a definição atual do serviço arquivado (duração, folgas,
 * requisitos), mas só para a classe `staff`: IA e link recebem a resposta genérica (não remarcam serviço arquivado; a
 * equipe decide). Arquivar nunca pode prender os futuros do serviço só no "cancelar".
 */
function serviceUsable(service: Doc<"schedServices">, origin: SchedOrigin, existing: boolean): boolean {
  return service.active || (existing && originClass(origin) === "staff");
}

async function loadContext(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; serviceId: Id<"schedServices">; contactId?: Id<"contacts">; leadId?: Id<"leads">; conversationId?: Id<"conversations"> },
  org: Doc<"organizations">,
  origin: SchedOrigin,
  opts: { existing?: boolean } = {}
): Promise<{ ok: true; bc: BookingContext } | { ok: false; problems: Problem[] }> {
  const service = await ctx.db.get(args.serviceId);
  if (!service || service.organizationId !== args.organizationId) return { ok: false, problems: ["service"] };
  if (!serviceUsable(service, origin, opts.existing === true)) return { ok: false, problems: ["service_archived"] };
  const problems: Problem[] = [];
  let conversation: Doc<"conversations"> | null = null;
  if (args.conversationId) {
    conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) problems.push("contact");
  }
  let leadId = args.leadId ?? (conversation && problems.length === 0 ? conversation.leadId : undefined);
  let lead: Doc<"leads"> | null = null;
  if (leadId) {
    lead = await ctx.db.get(leadId);
    if (!lead || lead.organizationId !== args.organizationId) {
      if (args.leadId) problems.push("contact");
      lead = null;
      leadId = undefined;
    }
  }
  if (lead && conversation && conversation.leadId && conversation.leadId !== lead._id) problems.push("contact");
  const contactId = args.contactId ?? lead?.contactId;
  let contact: Doc<"contacts"> | null = null;
  if (contactId) {
    contact = await ctx.db.get(contactId);
    if (!contact || contact.organizationId !== args.organizationId) problems.push("contact");
    else if (originClass(origin) !== "staff" && isOffBusiness(contact.relation)) problems.push("contact");
    if (lead?.contactId && args.contactId && lead.contactId !== args.contactId) problems.push("contact");
  }
  if (problems.length > 0) return { ok: false, problems };
  const settings = await loadSettings(ctx, args.organizationId);
  return {
    ok: true,
    bc: {
      org,
      tz: orgTimezone(org),
      settings,
      service,
      contact,
      contactId: contact ? contact._id : undefined,
      leadId: lead ? lead._id : undefined,
      conversationId: conversation ? conversation._id : undefined,
    },
  };
}

/** Equipe tentando MARCAR NOVO com serviço arquivado (IA/link recebem a resposta genérica). */
export const SERVICE_ARCHIVED_MESSAGE =
  "Este serviço está arquivado: não dá para marcar horário novo com ele. Os horários já marcados podem ser remarcados ou trocar de sala/profissional; para marcar novos, reative o serviço nas configurações da agenda.";

function problemViolations(problems: Problem[], origin: SchedOrigin): Violation[] {
  const out: Violation[] = [];
  for (const p of new Set(problems)) {
    if (p === "service_archived") {
      out.push(blockOrAlways("WRONG_ORG_OR_INACTIVE", origin, SERVICE_ARCHIVED_MESSAGE, { entity: "service", archived: true }));
      continue;
    }
    const label = p === "service" ? "serviço" : p === "contact" ? "contato" : "recurso";
    out.push(
      blockOrAlways(
        "WRONG_ORG_OR_INACTIVE",
        origin,
        p === "requirement"
          ? "O recurso escolhido não atende ao que o serviço exige."
          : `O ${label} está inativo ou não pertence a esta organização.`,
        { entity: p }
      )
    );
  }
  return out;
}

/** Plano pedido: posicional quando há um recurso por requisito; senão casa pelo requisito e completa pelo `sortOrder`. */
async function resolveRequestedPlan(
  ctx: MutationCtx,
  rb: ResourceBook,
  service: Doc<"schedServices">,
  resourceIds: Id<"schedResources">[] | undefined
): Promise<{ ok: true; items: PlanItem[] } | { ok: false; problems: Problem[] }> {
  const reqs = service.requirements;
  if (reqs.length === 0) return { ok: false, problems: ["requirement"] };
  const explicit: Resource[] = [];
  for (const id of resourceIds ?? []) {
    const r = await getResource(ctx, rb, id);
    if (!r || !r.active) return { ok: false, problems: ["resource"] };
    explicit.push(r);
  }
  if (explicit.length === reqs.length && explicit.length > 0) {
    const items: PlanItem[] = [];
    for (let i = 0; i < reqs.length; i++) {
      if (!requirementMatches(explicit[i], reqs[i])) return { ok: false, problems: ["requirement"] };
      items.push(toPlanItem(reqs[i], explicit[i]));
    }
    return { ok: true, items };
  }
  const chosen: Array<Resource | undefined> = reqs.map(() => undefined);
  const used = new Set<string>();
  const unassigned = new Set(explicit.map((r) => r._id as string));
  for (const r of explicit) {
    const idx = reqs.findIndex((req, i) => chosen[i] === undefined && requirementMatches(r, req));
    if (idx < 0) return { ok: false, problems: ["requirement"] };
    chosen[idx] = r;
    used.add(r._id);
    unassigned.delete(r._id);
  }
  if (chosen.some((c) => c === undefined)) {
    const pool = (await loadPool(ctx, rb)).filter((r) => r.active).sort(bySortOrder);
    for (let i = 0; i < reqs.length; i++) {
      if (chosen[i]) continue;
      const pick = pool.find((r) => !used.has(r._id) && requirementMatches(r, reqs[i]));
      if (!pick) return { ok: false, problems: ["requirement"] };
      chosen[i] = pick;
      used.add(pick._id);
    }
  }
  return { ok: true, items: reqs.map((req, i) => toPlanItem(req, chosen[i]!)) };
}

// ---------------------------------------------------------------------------
// Leituras da janela (regras) — por tentativa de reserva
// ---------------------------------------------------------------------------

type InternalEvent = { teamMemberId: Id<"teamMembers">; start: number; end: number };
type InternalEventRead = { events: InternalEvent[]; unverified: Set<string> };

type WindowReads = {
  /** Exceções do dia (banco + hipotéticas da prévia de fechamento). */
  exceptions: ExceptionLite[];
  /** Exceções que ainda não existem (só a prévia de fechamento): entram também na visão do dia das alternativas. */
  hypothetical: ExceptionLite[];
  /** O dia não foi lido por inteiro (teto): FAIL-CLOSED, vira violação (IA/link bloqueiam; equipe pode forçar). */
  exceptionsUnverified: boolean;
  contactOverlaps: Interval[];
  contactActiveSameService: number;
  aiBookingsToday: number;
  /** Compromissos internos dos membros dos `resources` (mesmo leitor da busca, por índice de membro e tempo). */
  internalEvents: (resources: Resource[]) => Promise<InternalEventRead>;
};

/** Exceções do dia pelo leitor COMPARTILHADO com a busca (teto 500; acima disso o dia é "não verificável"). */
async function readExceptions(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  localDate: LocalDate,
  hypothetical: ExceptionLite[] = []
): Promise<Pick<WindowReads, "exceptions" | "hypothetical" | "exceptionsUnverified">> {
  const read = await readExceptionsRange(ctx, organizationId, localDate, localDate);
  return {
    exceptions: [...read.rows, ...hypothetical.filter((e) => e.localDate === localDate)],
    hypothetical,
    exceptionsUnverified: exceptionsUnverifiedOn(read.completeBefore, localDate),
  };
}

/** Leitor memoizado de compromissos internos do bloco (chave = membros consultados). */
function internalEventsReader(ctx: MutationCtx, organizationId: Id<"organizations">, from: number, to: number): WindowReads["internalEvents"] {
  const cache = new Map<string, Promise<InternalEventRead>>();
  return (resources) => {
    const members = memberResourcesOf(resources);
    if (members.size === 0) return Promise.resolve({ events: [], unverified: new Set<string>() });
    const key = [...members.keys()].sort().join("|");
    let hit = cache.get(key);
    if (!hit) {
      hit = readInternalEventsOfMembers(ctx, organizationId, { start: from, end: to }, members).then((r) => ({
        events: r.events,
        unverified: new Set<string>(r.unverified),
      }));
      cache.set(key, hit);
    }
    return hit;
  };
}

const NO_EVENTS: InternalEventRead = { events: [], unverified: new Set<string>() };

async function readContactReads(
  ctx: MutationCtx,
  bc: BookingContext,
  p: { origin: SchedOrigin; now: number; startTime: number; endTime: number; ignoreAppointmentId?: Id<"schedAppointments"> }
): Promise<Pick<WindowReads, "contactOverlaps" | "contactActiveSameService" | "aiBookingsToday">> {
  const empty = { contactOverlaps: [], contactActiveSameService: 0, aiBookingsToday: 0 };
  const contactId = bc.contactId;
  if (!contactId) return empty;
  const org = bc.org._id;
  // Pedido vencido (`proposal_expired`) não segura vaga nem conta contra o cliente (com o prazo o horário pode ser futuro).
  const overlapRows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_contact_and_start", (q) =>
      q.eq("contactId", contactId).gte("startTime", p.startTime - MAX_BLOCK_MIN * MINUTE_MS).lt("startTime", p.endTime)
    )
    .take(CONTACT_WINDOW_CAP);
  const contactOverlaps = overlapRows
    .filter((r) => r.organizationId === org && isActiveStatus(r.status) && !isExpiredProposalRow(r) && r._id !== p.ignoreAppointmentId && r.endTime > p.startTime)
    .map((r) => ({ start: r.startTime, end: r.endTime }));
  const futureRows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId).gte("startTime", p.now))
    .take(CONTACT_FUTURE_CAP + 1);
  const contactActiveSameService = futureRows.filter(
    (r) =>
      r.organizationId === org &&
      r.serviceId === bc.service._id &&
      r._id !== p.ignoreAppointmentId &&
      r.startTime !== p.startTime &&
      !isExpiredProposalRow(r) && // pedido vencido (prazo) já soltou a vaga: não conta como agendamento ativo do cliente
      (r.status === "pending_approval" || r.status === "scheduled" || r.status === "confirmed" || r.status === "checked_in")
  ).length;
  let aiBookingsToday = 0;
  if (originClass(p.origin) === "ai") {
    const dayStart = dayBounds(localDateOf(p.now, bc.tz), bc.tz).start;
    const recent = await ctx.db
      .query("schedAppointments")
      .withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId))
      .order("desc")
      .take(30);
    aiBookingsToday = recent.filter(
      (r) => r.organizationId === org && originClass(r.origin) === "ai" && r.createdAt >= dayStart && r.status !== "cancelled" && r.status !== "rescheduled"
    ).length;
  }
  return { contactOverlaps, contactActiveSameService, aiBookingsToday };
}

async function loadWindowReads(
  ctx: MutationCtx,
  bc: BookingContext,
  p: { origin: SchedOrigin; now: number; startTime: number; endTime: number; blockStart: number; blockEnd: number; ignoreAppointmentId?: Id<"schedAppointments">; hypothetical?: ExceptionLite[] }
): Promise<WindowReads> {
  const exceptions = await readExceptions(ctx, bc.org._id, localDateOf(p.startTime, bc.tz), p.hypothetical);
  const contact = await readContactReads(ctx, bc, p);
  return {
    ...exceptions,
    ...contact,
    internalEvents: internalEventsReader(ctx, bc.org._id, p.blockStart, p.blockEnd),
  };
}

// ---------------------------------------------------------------------------
// Avaliação das regras de um plano
// ---------------------------------------------------------------------------

type Timing = { startTime: number; endTime: number; blockStart: number; blockEnd: number };
type RowsCache = Map<Id<"schedResources">, AllocationLite[]>;

async function evaluatePlan(
  ctx: MutationCtx,
  p: {
    bc: BookingContext;
    reads: WindowReads;
    rowsCache: RowsCache;
    origin: SchedOrigin;
    action: "book" | "reschedule";
    now: number;
    timing: Timing;
    items: PlanItem[];
    /** Grupo de quem ocupa a vaga (obrigatório: `undefined` = sem grupo). Decide se divide sala só do mesmo grupo. */
    partyKey: string | undefined;
    ignoreAppointmentId?: Id<"schedAppointments">;
    existingStartTime?: number;
  }
): Promise<Violation[]> {
  const { bc, timing } = p;
  const resources = [...new Map(p.items.map((i) => [i.resource._id, i.resource])).values()];
  const allocations: AllocationLite[] = [];
  for (const r of resources) {
    let rows = p.rowsCache.get(r._id);
    if (!rows) {
      rows = await readCapacityRows(ctx, r, timing.blockStart, timing.blockEnd, p.partyKey, p.ignoreAppointmentId);
      p.rowsCache.set(r._id, rows);
    }
    allocations.push(...rows);
  }
  const eventRead = await p.reads.internalEvents(resources);
  const days = computeDayAvailability({
    date: localDateOf(timing.startTime, bc.tz),
    tz: bc.tz,
    resources,
    exceptions: p.reads.exceptions,
    allocations,
    internalEvents: eventRead.events,
    ignoreAppointmentId: p.ignoreAppointmentId,
    partyKey: p.partyKey,
  });
  const violations = evaluateRules({
    origin: p.origin,
    action: p.action,
    now: p.now,
    tz: bc.tz,
    startTime: timing.startTime,
    endTime: timing.endTime,
    blockStart: timing.blockStart,
    blockEnd: timing.blockEnd,
    plan: p.items.map((i) => ({ resourceId: i.resource._id, role: i.role, units: i.units, day: days.get(i.resource._id)! })),
    service: bc.service,
    settings: {
      gridMinutes: bc.settings.gridMinutes,
      minNoticeMin: bc.settings.minNoticeMin,
      maxAdvanceDays: bc.settings.maxAdvanceDays,
      maxAiBookingsPerContactPerDay: bc.settings.ai.maxAiBookingsPerContactPerDay,
    },
    contactAppointments: p.reads.contactOverlaps,
    contactActiveSameService: p.reads.contactActiveSameService,
    aiBookingsTodayForContact: p.reads.aiBookingsToday,
    existingStartTime: p.existingStartTime,
  });
  // FAIL-CLOSED (mesma política da busca): o que não foi lido por inteiro nunca vira "livre".
  if (resources.some((r) => eventRead.unverified.has(r._id)) && !violations.some((v) => v.code === "INTERNAL_EVENT_OVERLAP")) {
    const unverifiable = violationFor("INTERNAL_EVENT_OVERLAP", p.origin, "Não foi possível verificar os compromissos internos nesse horário (agenda interna muito cheia).");
    if (unverifiable) violations.push(unverifiable);
  }
  if (p.reads.exceptionsUnverified && !violations.some((v) => v.code === "RESOURCE_CLOSED")) {
    const unverifiable = violationFor("RESOURCE_CLOSED", p.origin, "Não foi possível verificar os fechamentos desse dia (exceções demais).");
    if (unverifiable) violations.push(unverifiable);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Fallback de recurso e alternativas (caminho de falha)
// ---------------------------------------------------------------------------

type DayView = {
  day: ReturnType<typeof computeDayAvailability>;
  pool: Resource[];
  /** Leitura FAIL-CLOSED (mesma da busca): candidato cujo bloco sai do que foi lido NÃO é oferecido. */
  coverage: Pick<WindowData, "coverage">;
  /** O dia das exceções não foi lido por inteiro: nenhum candidato. */
  dateUnverified: boolean;
  names: Map<string, string>;
};

/**
 * Dia dos recursos candidatos (≤ 12; grupo = todos) para plano alternativo e horários alternativos. Lê pelo MESMO
 * `loadWindow` da busca (mesmos tetos, `exclusive` normalizado, compromissos internos por membro e
 * fail-closed): só caminho de falha, e o resultado é dica, quem decide é `assertCapacityAndAllocate`.
 */
async function loadDayView(
  ctx: MutationCtx,
  rb: ResourceBook,
  bc: BookingContext,
  reads: Pick<WindowReads, "hypothetical">,
  p: {
    startTime: number;
    preferred: Id<"schedResources">[];
    partyKey: string | undefined;
    ignoreAppointmentId?: Id<"schedAppointments">;
    /** Plano de GRUPO: lê todos os recursos, como a busca (com o corte, a sala do acompanhante oferecida podia ficar de fora). */
    all?: boolean;
  }
): Promise<DayView> {
  const preferred = new Set<string>(p.preferred);
  const eligible = (await loadPool(ctx, rb))
    .filter((r) => r.active && bc.service.requirements.some((req) => requirementMatches(r, req)))
    .sort((a, b) => (preferred.has(a._id) ? 0 : 1) - (preferred.has(b._id) ? 0 : 1) || bySortOrder(a, b))
    .slice(0, p.all ? undefined : MAX_ALT_RESOURCES);
  const date = localDateOf(p.startTime, bc.tz);
  const data = await loadWindow(ctx, {
    organizationId: bc.org._id,
    fromLocalDate: date,
    toLocalDate: date,
    resourceIds: eligible.map((r) => r._id),
  });
  const bad = new Set<string>(data.unverifiedResourceIds);
  const usable = eligible.filter((r) => !bad.has(r._id));
  const day = computeDayAvailability({
    date,
    tz: bc.tz,
    resources: usable,
    exceptions: [...data.exceptions, ...reads.hypothetical.filter((e) => e.localDate === date)],
    allocations: data.allocations,
    internalEvents: data.internalEvents,
    ignoreAppointmentId: p.ignoreAppointmentId,
    partyKey: p.partyKey,
  });
  return {
    day,
    pool: usable,
    coverage: { coverage: data.coverage },
    dateUnverified: exceptionsUnverifiedOn(data.exceptionsCompleteBefore, date),
    names: new Map(eligible.map((r) => [r._id as string, r.name])),
  };
}

function candidatesOf(bc: BookingContext, view: DayView, p: { startTime: number; earliest: number; latest: number; basis: "core" | "block"; maxPerStart: number; variantKey?: string; preferred: Id<"schedResources">[]; partySize?: number; onlyStart?: number }): Candidate[] {
  if (view.dateUnverified) return [];
  return generateCandidates({
    date: localDateOf(p.startTime, bc.tz),
    tz: bc.tz,
    gridMinutes: bc.settings.gridMinutes,
    service: bc.service,
    variantKey: p.variantKey,
    day: view.day,
    earliest: p.earliest,
    latest: p.latest,
    preferredResourceIds: p.preferred,
    maxPerStart: p.maxPerStart,
    basis: p.basis,
    partySize: p.partySize,
    onlyStart: p.onlyStart,
  }).filter((c) => [...c.plan.map((x) => x.resourceId), ...(c.splitMembers ?? []).flat()].every((id) => blockCovered(view.coverage, id, c.blockStart, c.blockEnd)));
}

/**
 * Recursos que o plano alternativo tem de MANTER: `[]` = qualquer plano; `null` = não há plano alternativo.
 * Ver `BookArgs.allowResourceFallback`.
 */
function fallbackKeep(args: Pick<BookArgs, "allowResourceFallback" | "resourceIds">, planSize: number): Id<"schedResources">[] | null {
  if (args.allowResourceFallback !== false) return [];
  const asked = args.resourceIds ?? [];
  return asked.length > 0 && asked.length < planSize ? asked : null;
}

/** Outro plano para o MESMO início (primeiro que couber, por preferência e `sortOrder`), mantendo os recursos de `keep`. */
function fallbackPlan(bc: BookingContext, view: DayView, p: { startTime: number; variantKey?: string; current: Id<"schedResources">[]; keep?: Id<"schedResources">[] }): PlanItem[] | null {
  const keep = p.keep ?? [];
  const cands = candidatesOf(bc, view, {
    startTime: p.startTime,
    earliest: Number.NEGATIVE_INFINITY,
    latest: Number.POSITIVE_INFINITY,
    basis: "block",
    maxPerStart: 6,
    variantKey: p.variantKey,
    // Os mantidos vão na frente: os primeiros planos gerados já os contêm (quando cabem).
    preferred: keep,
  }).filter((c) => c.startTime === p.startTime && keep.every((id) => c.plan.some((x) => x.resourceId === id)));
  const currentKey = [...p.current].sort().join("|");
  const byId = new Map(view.pool.map((r) => [r._id as string, r]));
  for (const c of cands) {
    if ([...c.plan.map((x) => x.resourceId)].sort().join("|") === currentKey) continue;
    const items: PlanItem[] = [];
    for (const entry of c.plan) {
      const resource = byId.get(entry.resourceId);
      const req = bc.service.requirements.find((r) => r.role === entry.role);
      if (!resource || !req) break;
      items.push(toPlanItem(req, resource));
    }
    if (items.length === c.plan.length) return items;
  }
  return null;
}

/** Grupo que procura outro horário. `together`: quem marca prometeu a mesma sala (`requireTogether`). */
type PartySearch = { size: number; together: boolean };

/**
 * Horários alternativos do mesmo dia. Com `party`, cada início comporta as N pessoas pela MESMA regra da busca e da porta
 * (`generateCandidates` com `partySize`); a folga conta sempre (`block`), senão o grupo aceitaria a alternativa e seria recusado de novo.
 */
function computeAlternatives(
  bc: BookingContext,
  view: DayView,
  p: { origin: SchedOrigin; now: number; startTime: number; variantKey?: string; current: Id<"schedResources">[]; party?: PartySearch }
): Alternative[] {
  const staff = originClass(p.origin) === "staff";
  const party = p.party;
  const minNoticeMin = bc.service.minNoticeMin ?? bc.settings.minNoticeMin;
  const maxAdvanceDays = bc.service.maxAdvanceDays ?? bc.settings.maxAdvanceDays;
  const earliest = staff ? p.now : p.now + minNoticeMin * MINUTE_MS;
  const latest = p.now + maxAdvanceDays * DAY_MS;
  const find = (from: BookingContext) =>
    candidatesOf(from, view, {
      startTime: p.startTime,
      earliest,
      latest,
      basis: staff && !party ? "core" : "block",
      maxPerStart: 1,
      variantKey: p.variantKey,
      preferred: p.current,
      partySize: party?.size,
    }).filter((c) => c.startTime !== p.startTime && !(party?.together && c.separateRooms));
  let cands = find(bc);
  // Serviço sem `splitParty`: a porta ainda separa o grupo que a EQUIPE marca. Só quando o dia não tem nenhum horário com todos juntos.
  if (party && !party.together && staff && cands.length === 0 && bc.service.splitParty !== true) {
    cands = find({ ...bc, service: { ...bc.service, splitParty: true } });
  }
  const picked = cands
    .sort((a, b) => Math.abs(a.startTime - p.startTime) - Math.abs(b.startTime - p.startTime) || a.startTime - b.startTime)
    .slice(0, MAX_ALTERNATIVES)
    .sort((a, b) => a.startTime - b.startTime);
  const mayShareRoom = party !== undefined && bc.service.splitParty === true && bc.service.requirements.some((r) => r.kind === "room");
  // Formato ÚNICO `Slot` da busca; IA e link nunca recebem nome de recurso, motivo nem pontuação (`reveal:false`).
  return picked.map((c) => toSlot(c, { now: p.now, tz: bc.tz, resourceNames: view.names, reveal: staff, party: mayShareRoom || c.separateRooms === true }));
}

/**
 * Alternativas do GRUPO inteiro. Sem `view`, lê o dia de novo: quem chama já desfez as pessoas marcadas nesta tentativa (as alocações
 * provisórias delas esconderiam horários que cabem o grupo). Sem `partyKey`: o grupo ainda não ocupa nada.
 */
async function partyAlternatives(
  ctx: MutationCtx,
  bc: BookingContext,
  args: Pick<BookArgs, "origin" | "startTime" | "variantKey" | "resourceIds">,
  p: { now: number; party: PartySearch; view?: DayView }
): Promise<Alternative[]> {
  const preferred = args.resourceIds ?? [];
  const view = p.view ?? (await loadDayView(ctx, newResourceBook(bc.org._id), bc, { hypothetical: [] }, { startTime: args.startTime, preferred, partyKey: undefined, all: true }));
  return computeAlternatives(bc, view, { origin: args.origin, now: p.now, startTime: args.startTime, variantKey: args.variantKey, current: preferred, party: p.party });
}

// ---------------------------------------------------------------------------
// Reservar
// ---------------------------------------------------------------------------

function validateBookInputs(args: BookArgs, now: number): void {
  if (!Number.isFinite(args.startTime) || !Number.isInteger(args.startTime) || args.startTime <= 0 || args.startTime > MAX_EPOCH_MS) {
    fail("Horário inválido.");
  }
  if (args.startTime % MINUTE_MS !== 0) fail("O horário deve ser em minutos inteiros.");
  if (!Number.isFinite(now)) fail("Relógio inválido.");
  if (args.partySize !== undefined && !isValidPartySize(args.partySize)) fail(`O número de pessoas deve ser de ${MIN_PARTY_SIZE} a ${MAX_PARTY_SIZE}.`);
  if ((args.resourceIds?.length ?? 0) > 4) fail("Recursos demais para um agendamento.");
  if (args.idempotencyKey !== undefined && (args.idempotencyKey.length < 1 || args.idempotencyKey.length > 160)) {
    fail("Chave de idempotência inválida.");
  }
  if (args.conflictToQueue && !(args.actor.type === "system" && args.actor.via === "human_message")) {
    fail("A fila de conflitos só vale para a criação a partir da mensagem do humano.");
  }
  if (args.deposit && args.origin !== "ai") fail("O prazo do sinal só vale para pedido feito pela IA.");
  if (args.rescheduleOfId && args.initialStatus === "scheduled") {
    fail("Proposta de remarcação nasce aguardando aprovação.");
  }
}

/**
 * Cliente da casa: a marca do contato (`contacts.houseClient`) OU um atendimento concluído (índice por contato, com teto).
 * Regra única de "primeira visita" (IA) e de quem não paga sinal. `verifiedOnly`: a palavra do cliente (marca `ai`) não conta; é o que a
 * trava "primeira visita com aprovação" usa, senão bastaria dizer "já vim aí" para a IA marcar sozinha.
 */
export async function isHouseClient(ctx: { db: QueryCtx["db"] }, contact: Pick<Doc<"contacts">, "_id" | "organizationId" | "houseClient"> | null | undefined, opts: { verifiedOnly?: boolean } = {}): Promise<boolean> {
  if (!contact) return false;
  if (contact.houseClient && !(opts.verifiedOnly && contact.houseClient.source === "ai")) return true;
  const contactId = contact._id;
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId))
    .order("desc")
    .take(50);
  return rows.some((r) => r.organizationId === contact.organizationId && r.status === "completed");
}

/**
 * A IA já marcou SOZINHA `cap` ou mais hoje (dia LOCAL da org)? Percorre a faixa do dia por índice e conta
 * `aiAutoBooked` em memória, parando no `cap`-ésimo carimbado ou em `AI_DAILY_CAP_SCAN_MAX` linhas (estouro = `true`,
 * FAIL-CLOSED). Ver o cabeçalho: read set e corrida. Nunca chamada com `cap === 0` (sem teto).
 */
async function aiDailyCapReached(ctx: MutationCtx, bc: BookingContext, now: number, cap: number): Promise<boolean> {
  const dayStart = dayBounds(localDateOf(now, bc.tz), bc.tz).start;
  let marked = 0;
  let read = 0;
  for await (const row of ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_origin_and_createdAt", (q) =>
      q.eq("organizationId", bc.org._id).eq("origin", "ai").gte("createdAt", dayStart)
    )) {
    if (row.aiAutoBooked === true && ++marked >= cap) return true;
    if (++read >= AI_DAILY_CAP_SCAN_MAX) return true;
  }
  return false;
}

type InitialDecision = {
  status: "pending_approval" | "scheduled";
  /** A IA marcou sozinha (vai para `aiAutoBooked` e gera `appointment_ai_booked`). */
  aiAuto?: boolean;
  /** Rebaixado para `pending_approval` pelo teto diário da IA na org (valor do teto). */
  dailyCap?: number;
};

/**
 * Estado inicial. IA e link nunca se aprovam sozinhos: link = sempre `pending_approval`; IA só em
 * `auto` com aceite, e mesmo assim qualquer aviso, o teto diário da IA na org e a primeira visita
 * (`firstVisitNeedsApproval`) continuam `pending_approval`, qualquer que seja o `initialStatus` pedido.
 */
async function decideInitialStatus(
  ctx: MutationCtx,
  args: BookArgs,
  origin: SchedOrigin,
  bc: BookingContext,
  violations: Violation[],
  now: number
): Promise<InitialDecision> {
  const pending: InitialDecision = { status: "pending_approval" };
  if (args.rescheduleOfId || args.deposit) return pending;
  const cls = originClass(origin);
  if (cls === "staff") return { status: args.initialStatus ?? "scheduled" };
  if (cls === "public") return pending;
  const ai = bc.settings.ai;
  if (args.initialStatus !== "scheduled" || ai.book !== "auto" || ai.autoAck === undefined) return pending;
  if (violations.some((v) => v.severity === "warn")) return pending;
  if (ai.firstVisitNeedsApproval && !(await isHouseClient(ctx, bc.contact, { verifiedOnly: true }))) return pending;
  // Uma pessoa aprovou o ato (rascunho do modo sugestão): não é "sozinha", não passa pelo teto nem conta nele.
  if (args.humanApproved) return { status: "scheduled" };
  const cap = ai.maxAiBookingsPerOrgPerDay;
  if (cap > 0 && (await aiDailyCapReached(ctx, bc, now, cap))) return { status: "pending_approval", dailyCap: cap };
  return { status: "scheduled", aiAuto: true };
}

type Placed =
  | { kind: "existing"; appointment: Doc<"schedAppointments">; duplicate: boolean }
  | { kind: "preview"; plan: BookPlanItem[]; warnings: Violation[]; duplicateOf?: Id<"schedAppointments"> }
  | {
      kind: "placed";
      appointment: Doc<"schedAppointments">;
      bc: BookingContext;
      warnings: Violation[];
      inConflict: boolean;
      conflictResourceId?: Id<"schedResources">;
      suggestions: Alternative[];
      /** Ver `InitialDecision.dailyCap`. */
      dailyCap?: number;
    }
  /** `retryIn`: a recusa admite outro horário (ausente = problema do pedido: serviço, contato ou recurso inválido). */
  | { kind: "failed"; failure: BookFailure; retryIn?: BookingContext };

type PlaceOpts = {
  skipDedupe?: boolean;
  rescheduledFromId?: Id<"schedAppointments">;
  ignoreAppointmentId?: Id<"schedAppointments">;
  action?: "book" | "reschedule";
  existingStartTime?: number;
  /** Remarcar: o estado do novo vem do antigo, não da política de marcação. */
  forceStatus?: "pending_approval" | "scheduled";
  /** Uma pessoa de um grupo: as alternativas são do grupo inteiro e quem as calcula é `bookPartyCore`. */
  partyMember?: boolean;
};

async function findDuplicate(
  ctx: MutationCtx,
  bc: BookingContext,
  startTime: number
): Promise<Doc<"schedAppointments"> | null> {
  const orgId = bc.org._id;
  const matches = (r: Doc<"schedAppointments">) =>
    r.organizationId === orgId && r.serviceId === bc.service._id && isActiveStatus(r.status) && !isExpiredProposalRow(r);
  if (bc.contactId) {
    const contactId = bc.contactId;
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId).eq("startTime", startTime))
      .take(20);
    return rows.find(matches) ?? null;
  }
  if (bc.leadId) {
    const leadId = bc.leadId;
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_lead_and_start", (q) => q.eq("leadId", leadId).eq("startTime", startTime))
      .take(20);
    return rows.find(matches) ?? null;
  }
  return null;
}

/**
 * Proposta que já venceu (marca `proposal_expired`, sem alocação): não conta como pedido ativo para o dedupe. Com o prazo
 * (`approval.holdHours`) o horário pode estar no FUTURO, e o cliente que pede o mesmo horário de novo tem de reservar a vaga,
 * não receber de volta o pedido morto.
 */
export function isExpiredProposalRow(r: Pick<Doc<"schedAppointments">, "status" | "needsAttention">): boolean {
  return r.status === "pending_approval" && r.needsAttention?.code === PROPOSAL_EXPIRED_CODE;
}

async function discardAppointment(ctx: MutationCtx, appointmentId: Id<"schedAppointments">): Promise<void> {
  await deleteAllocationRows(ctx, appointmentId);
  await ctx.db.delete(appointmentId);
}

function shouldTryFallback(blocking: Violation[], origin: SchedOrigin, queue: boolean, capacityBlocked: boolean): boolean {
  if (queue && capacityBlocked) return true;
  if (blocking.length === 0) return false;
  if (!blocking.every((v) => RESOURCE_CODES.includes(v.code))) return false;
  return originClass(origin) !== "staff" || blocking.some((v) => v.code === "CAPACITY_EXCEEDED");
}

function planPreview(items: PlanItem[], origin: SchedOrigin): BookPlanItem[] {
  const staff = originClass(origin) === "staff";
  return items.map((i) => compact({ role: i.role, resourceId: i.resource._id, units: i.units, resourceName: staff ? i.resource.name : undefined }));
}

/** Estado de UMA tentativa de reserva (o plano pode trocar uma vez pelo fallback). */
type Attempt = {
  ctx: MutationCtx;
  args: BookArgs;
  opts: PlaceOpts;
  now: number;
  origin: SchedOrigin;
  bc: BookingContext;
  timing: Timing;
  ignoreAppointmentId?: Id<"schedAppointments">;
  rb: ResourceBook;
  reads: WindowReads;
  rowsCache: RowsCache;
  queue: boolean;
  items: PlanItem[];
  dayView: DayView | null;
};

const currentIds = (att: Attempt) => att.items.map((i) => i.resource._id);

async function dayViewOf(att: Attempt): Promise<DayView> {
  att.dayView ??= await loadDayView(att.ctx, att.rb, att.bc, att.reads, {
    startTime: att.args.startTime,
    preferred: currentIds(att),
    partyKey: att.args.partyKey,
    ignoreAppointmentId: att.ignoreAppointmentId,
  });
  return att.dayView;
}

async function evaluateItems(att: Attempt, list: PlanItem[]) {
  const violations = await evaluatePlan(att.ctx, {
    bc: att.bc, reads: att.reads, rowsCache: att.rowsCache, origin: att.origin, action: att.opts.action ?? "book", now: att.now,
    timing: att.timing, items: list, partyKey: att.args.partyKey, ignoreAppointmentId: att.ignoreAppointmentId, existingStartTime: att.opts.existingStartTime,
  });
  return { violations, resolution: applyForce(violations, att.args.force, att.origin) };
}

async function failWith(att: Attempt, violations: Violation[]): Promise<Placed> {
  if (att.opts.partyMember) return { kind: "failed", failure: { ok: false, violations, alternatives: [] }, retryIn: att.bc };
  const people = att.args.partySize ?? 1;
  if (people > 1) {
    const alternatives = await partyAlternatives(att.ctx, att.bc, att.args, { now: att.now, party: { size: people, together: false } });
    return { kind: "failed", failure: { ok: false, violations, alternatives } };
  }
  const view = await dayViewOf(att);
  const alternatives = computeAlternatives(att.bc, view, {
    origin: att.origin, now: att.now, startTime: att.args.startTime, variantKey: att.args.variantKey, current: currentIds(att),
  });
  return { kind: "failed", failure: { ok: false, violations, alternatives } };
}

/** Na fila de conflito a capacidade não barra: a porta aloca o que cabe e enfileira o resto. */
function withoutQueuedCapacity(att: Attempt, blocking: Violation[]): Violation[] {
  return att.queue ? blocking.filter((v) => v.code !== "CAPACITY_EXCEEDED") : blocking;
}

type Selection = { violations: Violation[]; resolution: ReturnType<typeof applyForce>; fallbackTried: boolean };

/** Avalia o plano pedido; se recusado por motivo de RECURSO, tenta o primeiro plano alternativo do mesmo início. */
async function selectPlan(att: Attempt): Promise<Selection> {
  let { violations, resolution } = await evaluateItems(att, att.items);
  const capacityBlocked = violations.some((v) => v.code === "CAPACITY_EXCEEDED");
  const keep = fallbackKeep(att.args, att.items.length);
  if (keep === null || !shouldTryFallback(resolution.blocking, att.origin, att.queue, capacityBlocked)) {
    return { violations, resolution, fallbackTried: false };
  }
  // Sem plano que mantenha o recurso PEDIDO: a recusa fala dele, não do que o servidor completou sozinho
  // (ex.: sala escolhida cheia + o primeiro profissional da ordem ocupado = "a sala está cheia").
  const refused = (): Selection => {
    const asked = new Set<string>(keep);
    const own = violations.filter((v) => v.code !== "CAPACITY_EXCEEDED" || asked.has(String(v.detail?.resourceId)));
    const narrowed = asked.size > 0 && own.some((v) => v.code === "CAPACITY_EXCEEDED") ? own : violations;
    return { violations: narrowed, resolution: narrowed === violations ? resolution : applyForce(narrowed, att.args.force, att.origin), fallbackTried: false };
  };
  const alt = fallbackPlan(att.bc, await dayViewOf(att), { startTime: att.args.startTime, variantKey: att.args.variantKey, current: currentIds(att), keep });
  if (!alt) return refused();
  const next = await evaluateItems(att, alt);
  if (withoutQueuedCapacity(att, next.resolution.blocking).length > 0) return refused();
  att.items = alt;
  ({ violations, resolution } = next);
  return { violations, resolution, fallbackTried: true };
}

function insertAppointmentDoc(att: Attempt, sel: Selection, status: "pending_approval" | "scheduled", aiAuto: boolean) {
  const { args, bc, timing } = att;
  const strict = originClass(att.origin) !== "staff";
  return att.ctx.db.insert(
    "schedAppointments",
    compact({
      organizationId: args.organizationId,
      serviceId: bc.service._id,
      serviceName: bc.service.name,
      variantKey: args.variantKey,
      kind: sel.resolution.kind,
      startTime: timing.startTime,
      endTime: timing.endTime,
      blockStart: timing.blockStart,
      blockEnd: timing.blockEnd,
      localDate: localDateOf(timing.startTime, bc.tz),
      status,
      origin: att.origin,
      contactId: bc.contactId,
      leadId: bc.leadId,
      conversationId: bc.conversationId,
      contactName: contactDisplayName(bc.contact),
      guestName: cleanText(args.guestName, GUEST_NAME_MAX, false),
      partyKey: args.partyKey,
      resources: att.items.map((i) => ({ resourceId: i.resource._id, role: i.role, name: i.resource.name, allocated: true })),
      notes: cleanText(args.notes, NOTES_MAX, strict),
      forcedRules: sel.resolution.forced.length > 0 ? [...sel.resolution.forced] : undefined,
      idempotencyKey: args.idempotencyKey,
      sourceMessageId: args.sourceMessageId,
      rescheduledFromId: att.opts.rescheduledFromId,
      rescheduleOfId: args.rescheduleOfId,
      createdBy: actorMemberId(args.actor),
      aiAutoBooked: aiAuto ? true : undefined,
      // B3: troca (novo da remarcação) ou pedido de troca feitos pela IA na conversa: lastro do guard e teto diário de mudanças.
      aiChange:
        args.actor.type === "ai" && (att.opts.rescheduledFromId !== undefined || args.rescheduleOfId !== undefined)
          ? { kind: att.opts.rescheduledFromId !== undefined ? ("rescheduled" as const) : ("proposed" as const), conversationId: args.actor.conversationId, at: att.now }
          : undefined,
      deposit: args.deposit
        ? compact({
            newPeople: args.deposit.newPeople,
            dueAt: att.now + args.deposit.holdMs,
            remindAt: args.deposit.remindMs !== undefined ? att.now + args.deposit.remindMs : undefined,
            receiptAt: args.deposit.receipt?.at,
            receiptMessageId: args.deposit.receipt?.messageId,
          })
        : undefined,
      depositPaid: args.depositPaid,
      statusChangedAt: att.now,
      createdAt: att.now,
      updatedAt: att.now,
    })
  );
}

function allocateAttempt(att: Attempt, appointmentId: Id<"schedAppointments">) {
  return assertCapacityAndAllocate(att.ctx, {
    appointmentId,
    organizationId: att.args.organizationId,
    plan: att.items.map((i) => ({ role: i.role, resource: i.resource, units: i.units, exclusive: i.exclusive })),
    blockStart: att.timing.blockStart,
    blockEnd: att.timing.blockEnd,
    coreStart: att.timing.startTime,
    coreEnd: att.timing.endTime,
    ignoreAppointmentId: att.ignoreAppointmentId,
    onCapacityFail: att.queue ? "skip" : "reject",
  });
}

type AllocOutcome = Awaited<ReturnType<typeof assertCapacityAndAllocate>>;

/**
 * Insere o agendamento e passa pela porta de capacidade. A porta (leitura autoritativa) pode recusar
 * mesmo depois das regras: apaga o insert e tenta o plano alternativo UMA vez.
 */
async function insertAndAllocate(
  att: Attempt,
  sel: Selection,
  status: "pending_approval" | "scheduled",
  aiAuto: boolean
): Promise<{ ok: true; appointmentId: Id<"schedAppointments">; skipped: Id<"schedResources">[] } | { ok: false; resourceId: Id<"schedResources"> }> {
  let appointmentId = await insertAppointmentDoc(att, sel, status, aiAuto);
  let alloc: AllocOutcome = await allocateAttempt(att, appointmentId);
  if (!alloc.ok) {
    await discardAppointment(att.ctx, appointmentId);
    const keep = fallbackKeep(att.args, att.items.length);
    const alt =
      keep !== null && !sel.fallbackTried
        ? fallbackPlan(att.bc, await dayViewOf(att), { startTime: att.args.startTime, variantKey: att.args.variantKey, current: currentIds(att), keep })
        : null;
    if (!alt) return alloc;
    att.items = alt;
    appointmentId = await insertAppointmentDoc(att, sel, status, aiAuto);
    alloc = await allocateAttempt(att, appointmentId);
    if (!alloc.ok) {
      await discardAppointment(att.ctx, appointmentId);
      return alloc;
    }
  }
  return { ok: true, appointmentId, skipped: alloc.skipped };
}

/** O agendamento que a proposta substitui: mesma org, ainda remarcável, MESMO contato (e lead) e MESMO serviço. */
async function isValidRescheduleTarget(
  ctx: MutationCtx,
  oldId: Id<"schedAppointments">,
  serviceId: Id<"schedServices">,
  bc: BookingContext
): Promise<boolean> {
  const old = await ctx.db.get(oldId);
  if (!old || old.organizationId !== bc.org._id) return false;
  if (old.status !== "pending_approval" && old.status !== "scheduled" && old.status !== "confirmed") return false;
  if (old.serviceId !== serviceId || old.rescheduleOfId !== undefined || isExpiredProposalRow(old)) return false;
  if (old.contactId === undefined || old.contactId !== bc.contactId) return false;
  return bc.leadId === undefined || old.leadId === undefined || old.leadId === bc.leadId;
}

/** Repetição com só PARTE dos recursos fixada (`allowResourceFallback: false`; o servidor completou o resto): vale se os fixados estão lá. */
function keepsPinned(have: Doc<"schedAppointments">["resources"], args: Pick<BookArgs, "allowResourceFallback" | "resourceIds">): boolean {
  const keep = fallbackKeep(args, have.length);
  return keep !== null && keep.length > 0 && keep.every((id) => have.some((r) => r.resourceId === id));
}

/** Passos 1–4 do §2.7: ator/origem, org e módulo, idempotência, contexto, duplicata, duração e plano pedido. */
async function prepareAttempt(
  ctx: MutationCtx,
  args: BookArgs,
  opts: PlaceOpts,
  now: number
): Promise<{ done: Placed } | { att: Attempt }> {
  assertActorOrigin(args.actor, args.origin);
  const origin = args.origin;
  validateBookInputs(args, now);
  const preview = args.mode === "preview";
  const org = assertOrgModule(await ctx.db.get(args.organizationId));
  if (args.idempotencyKey && !preview) {
    const key = args.idempotencyKey;
    const hit = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_idempotency", (q) => q.eq("organizationId", args.organizationId).eq("idempotencyKey", key))
      .first();
    if (hit) {
      const sameData =
        hit.serviceId === args.serviceId &&
        hit.startTime === args.startTime &&
        (args.contactId === undefined || hit.contactId === args.contactId) &&
        (args.leadId === undefined || hit.leadId === args.leadId) &&
        (args.conversationId === undefined || hit.conversationId === args.conversationId) &&
        hit.variantKey === args.variantKey &&
        (sameResourceSet(hit.resources, args.resourceIds) || keepsPinned(hit.resources, args));
      // `notes` diferente NÃO vira 409 (texto interno; a repetição devolve o agendamento já criado).
      if (!sameData) fail(IDEMPOTENCY_REUSED);
      return { done: { kind: "existing", appointment: hit, duplicate: false } };
    }
  }
  // Remarcar (porta ou proposta `rescheduleOfId`) é ato sobre agendamento EXISTENTE: serviço arquivado depois vale para a
  // equipe. A proposta só passa com o MESMO serviço do agendamento alvo (`isValidRescheduleTarget`, logo abaixo).
  const existing = opts.rescheduledFromId !== undefined || args.rescheduleOfId !== undefined;
  const loaded = await loadContext(ctx, args, org, origin, { existing });
  if (!loaded.ok) return { done: { kind: "failed", failure: { ok: false, violations: problemViolations(loaded.problems, origin), alternatives: [] } } };
  const bc = loaded.bc;
  if (originClass(origin) === "ai" && bc.settings.ai.book === "off") fail("A marcação pela IA está desligada nesta organização.");
  if (args.rescheduleOfId && !(await isValidRescheduleTarget(ctx, args.rescheduleOfId, args.serviceId, bc))) {
    // Mesma resposta de "não encontrado": o bloqueio é duro e não revela o agendamento alheio.
    return { done: { kind: "failed", failure: { ok: false, violations: problemViolations(["contact"], origin), alternatives: [] } } };
  }
  if (!opts.skipDedupe) {
    const dup = await findDuplicate(ctx, bc, args.startTime);
    if (dup) {
      return { done: preview ? { kind: "preview", plan: [], warnings: [], duplicateOf: dup._id } : { kind: "existing", appointment: dup, duplicate: true } };
    }
  }
  let durationMin: number;
  try {
    durationMin = durationFor(bc.service, args.variantKey);
  } catch {
    return fail("Variação de serviço desconhecida.");
  }
  const timing: Timing = {
    startTime: args.startTime,
    endTime: args.startTime + durationMin * MINUTE_MS,
    blockStart: args.startTime - bc.service.bufferBeforeMin * MINUTE_MS,
    blockEnd: args.startTime + (durationMin + bc.service.bufferAfterMin) * MINUTE_MS,
  };
  const ignoreAppointmentId = opts.ignoreAppointmentId ?? args.rescheduleOfId;
  const rb = newResourceBook(args.organizationId);
  const requested = await resolveRequestedPlan(ctx, rb, bc.service, args.resourceIds);
  if (!requested.ok) return { done: { kind: "failed", failure: { ok: false, violations: problemViolations(requested.problems, origin), alternatives: [] } } };
  const reads = await loadWindowReads(ctx, bc, { origin, now, ...timing, ignoreAppointmentId });
  return {
    att: { ctx, args, opts, now, origin, bc, timing, ignoreAppointmentId, rb, reads, rowsCache: new Map(), queue: args.conflictToQueue === true, items: requested.items, dayView: null },
  };
}

async function placeAppointment(ctx: MutationCtx, args: BookArgs, opts: PlaceOpts, now: number): Promise<Placed> {
  const prepared = await prepareAttempt(ctx, args, opts, now);
  if ("done" in prepared) return prepared.done;
  const att = prepared.att;
  const sel = await selectPlan(att);
  const blocking = withoutQueuedCapacity(att, sel.resolution.blocking);
  if (blocking.length > 0) return failWith(att, blocking);
  const warnings = sel.violations.filter((v) => sel.resolution.forced.includes(v.code));
  if (args.mode === "preview") return { kind: "preview", plan: planPreview(att.items, att.origin), warnings };

  const decision: InitialDecision = opts.forceStatus
    ? { status: opts.forceStatus }
    : await decideInitialStatus(ctx, args, att.origin, att.bc, sel.violations, now);
  const status = decision.status;
  const placed = await insertAndAllocate(att, sel, status, decision.aiAuto === true);
  if (!placed.ok) {
    return failWith(att, [blockOrAlways("CAPACITY_EXCEEDED", att.origin, "A capacidade do recurso já foi atingida nesse horário.", { resourceId: placed.resourceId })]);
  }
  const { appointmentId, skipped } = placed;
  const inConflict = skipped.length > 0;
  let suggestions: Alternative[] = [];
  if (inConflict) {
    suggestions = computeAlternatives(att.bc, await dayViewOf(att), {
      origin: att.origin, now, startTime: args.startTime, variantKey: args.variantKey, current: currentIds(att),
    });
    await ctx.db.patch(appointmentId, {
      resources: att.items.map((i) => ({ resourceId: i.resource._id, role: i.role, name: i.resource.name, allocated: !skipped.includes(i.resource._id) })),
      needsAttention: { code: "capacity_conflict", at: now },
    });
  }
  const appointment = (await ctx.db.get(appointmentId))!;
  return { kind: "placed", appointment, bc: att.bc, warnings, inConflict, conflictResourceId: skipped[0], suggestions, dailyCap: decision.dailyCap };
}

/** Efeitos do agendamento novo (audit, activity, webhook, conflito, etapa do funil). */
const RESERVED_AUDIT_KEYS = new Set(["via", "origin", "statusChange", "forcedRules", "messageId", "rescheduledFromId", "undo"]);

function safeAuditMetadata(extra: Record<string, string | number | boolean> | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(extra ?? {})) if (!RESERVED_AUDIT_KEYS.has(k)) out[k] = v;
  return out;
}

async function finalizeBooking(
  ctx: MutationCtx,
  placed: Extract<Placed, { kind: "placed" }>,
  p: {
    actor: SchedActor;
    now: number;
    reschedule?: { previous: Doc<"schedAppointments"> };
    auditMetadata?: Record<string, string | number | boolean>;
    /** Grupo: tamanho (só a pessoa principal avisa a equipe, uma vez). Acompanhante: `skipPendingNotice` (vale para os dois avisos da IA). */
    partySize?: number;
    skipPendingNotice?: boolean;
    /** `false` = cascata em massa: nenhum aviso ao profissional (`schedProfessionalNotify`). */
    professionalNotice?: boolean;
  }
): Promise<void> {
  const { appointment: a, bc } = placed;
  const label = appointmentLabel(a, bc.tz);
  await recordAppointmentAudit(ctx, {
    appointment: a,
    action: p.reschedule ? "update" : "create",
    actor: p.actor,
    severity: "medium",
    description: p.reschedule ? `Remarcou o agendamento para ${label}` : `Marcou o horário ${label}`,
    ...(p.reschedule ? { before: appointmentSnapshot(p.reschedule.previous), after: appointmentSnapshot(a) } : { after: appointmentSnapshot(a) }),
    // Metadados extras do chamador vêm ANTES dos campos fixos e sem as chaves reservadas: nunca sobrescrevem
    // `via`, `origin`, `statusChange`, `forcedRules` etc. (que o desfazer e a revisão leem).
    metadata: {
      ...safeAuditMetadata(p.auditMetadata),
      forcedRules: a.forcedRules ?? [],
      statusChange: false,
      // Por que nasceu pendente: todo agendamento rebaixado pelo teto diário da IA (não só o primeiro do dia).
      ...(placed.dailyCap !== undefined ? { pendingReason: "ai_daily_cap", dailyCap: placed.dailyCap } : {}),
      ...(a.sourceMessageId ? { messageId: a.sourceMessageId } : {}),
      ...(p.reschedule ? { rescheduledFromId: p.reschedule.previous._id } : {}),
    },
    now: p.now,
  });
  await recordAppointmentActivity(ctx, {
    appointment: a,
    type: p.reschedule ? "appointment_changed" : "appointment_booked",
    content: p.reschedule
      ? `Horário remarcado: ${appointmentLabel(p.reschedule.previous, bc.tz)} para ${label}`
      : `Horário marcado: ${label}`,
    actor: p.actor,
    now: p.now,
  });
  await emitAppointmentWebhook(ctx, {
    event: p.reschedule ? "appointment.rescheduled" : "appointment.created",
    appointment: a,
    tz: bc.tz,
    previousAppointmentId: p.reschedule?.previous._id,
  });
  // NOTIFY (D1): `appointment_pending_approval` quando status === "pending_approval" e origem IA/link (com o texto de
  // "teto atingido" no 1º pedido acima do teto diário da IA). `appointment_ai_booked` quando a IA marcou sozinha
  // (`scheduled`). (C1) `appointment_created` quando origem human_message (em `schedInterpretOps`).
  if (a.status === "pending_approval" && (a.origin === "ai" || a.origin === "public") && !p.skipPendingNotice) {
    // "Teto atingido" uma vez por dia local por org (carimbo em `schedJobState`); os demais rebaixados levam o aviso normal.
    const capNotice = placed.dailyCap !== undefined && (await claimAiCapNoticeDay(ctx, a.organizationId, localDateOf(p.now, bc.tz), p.now));
    await notifyPendingApproval(ctx, { appointment: a, tz: bc.tz, partySize: p.partySize, dailyCap: capNotice ? placed.dailyCap : undefined });
  }
  // Prazo do sinal: uma tarefa por pedido, no minuto certo; o job horário é a rede se ela se perder.
  if (a.deposit && a.deposit.receiptAt === undefined && a.status === "pending_approval") {
    if (a.deposit.remindAt !== undefined) await ctx.scheduler.runAt(a.deposit.remindAt, internal.schedulingDeposit.internalRemind, { appointmentId: a._id });
    await ctx.scheduler.runAt(a.deposit.dueAt, internal.schedulingDeposit.internalDue, { appointmentId: a._id });
  }
  if (a.aiAutoBooked === true && !p.reschedule && !p.skipPendingNotice) {
    await notifyAiBooked(ctx, { appointment: a, tz: bc.tz, partySize: p.partySize });
  }
  // NOTIFY: aviso ao profissional do horário quando OUTRA pessoa marca/remarca (`appointment_changed_by_other`).
  if (!p.skipPendingNotice && p.professionalNotice !== false) {
    await notifyProfessionalsOfBooking(ctx, { appointment: a, previous: p.reschedule?.previous, actor: p.actor, tz: bc.tz, now: p.now });
  }
  if (placed.inConflict) {
    await ctx.db.insert(
      "schedConflicts",
      compact({
        organizationId: a.organizationId,
        appointmentId: a._id,
        kind: "human_confirm" as const,
        status: "open" as const,
        resourceId: placed.conflictResourceId,
        localDate: a.localDate,
        suggestions: placed.suggestions.length > 0 ? placed.suggestions.map((x) => ({ startTime: x.startTime, resourceIds: x.resourceIds })) : undefined,
        createdAt: p.now,
      })
    );
    await emitAppointmentWebhook(ctx, { event: "appointment.needs_attention", appointment: a, tz: bc.tz });
    // NOTIFY (A3c): `appointment_conflict` (agrupada por dia).
  }
  if (a.status === "scheduled") await applyFunnel(ctx, a, bc.settings.funnel.onScheduledStageId, p.actor, p.now);
}

/** Etapa do funil: nunca derruba o ato. Falha vira `needsAttention: stage_move_failed`. */
async function applyFunnel(
  ctx: MutationCtx,
  appointment: Doc<"schedAppointments">,
  stageId: Id<"stages"> | undefined,
  actor: SchedActor,
  now: number
): Promise<void> {
  const outcome = await moveFunnelStage(ctx, { appointment, stageId, actor, now });
  if (outcome === "failed" && !appointment.needsAttention) {
    await ctx.db.patch(appointment._id, { needsAttention: { code: "stage_move_failed", at: now } });
  }
}

function resultOfPlaced(placed: Placed): BookResult {
  switch (placed.kind) {
    case "failed":
      return placed.failure;
    case "preview":
      return compact({ ok: true as const, preview: true as const, plan: placed.plan, warnings: placed.warnings, duplicateOf: placed.duplicateOf });
    case "existing":
      return {
        ok: true,
        appointmentId: placed.appointment._id,
        status: placed.appointment.status,
        created: false,
        duplicate: placed.duplicate,
        inConflict: placed.appointment.resources.some((r) => !r.allocated),
        warnings: [],
      };
    case "placed":
      return {
        ok: true,
        appointmentId: placed.appointment._id,
        status: placed.appointment.status,
        created: true,
        duplicate: false,
        inConflict: placed.inConflict,
        warnings: placed.warnings,
      };
  }
}

export async function bookAppointmentCore(ctx: MutationCtx, args: BookArgs): Promise<BookResult> {
  const now = args.now ?? Date.now();
  // Pedido de troca (`rescheduleOfId`): avaliado como REMARCAÇÃO do alvo (o serviço que não deixa o cliente remarcar e a antecedência
  // da remarcação valem para o pedido também). Alvo inválido: `prepareAttempt` recusa com a resposta de sempre.
  const of = args.rescheduleOfId ? await ctx.db.get(args.rescheduleOfId) : null;
  const opts: PlaceOpts = of && of.organizationId === args.organizationId ? { action: "reschedule", existingStartTime: of.startTime } : {};
  const placed = await placeAppointment(ctx, args, opts, now);
  if (placed.kind === "placed") await finalizeBooking(ctx, placed, { actor: args.actor, now, auditMetadata: args.auditMetadata });
  return resultOfPlaced(placed);
}

/**
 * Plano do acompanhante a partir dos CANDIDATOS válidos do horário (mesmo gerador da busca, que já tirou o
 * recurso fechado, bloqueado, ocupado ou fora do expediente), com a sala/equipamento da pessoa principal como
 * preferidos e os profissionais já usados no grupo excluídos (regra de `schedParty.ts`: um por pessoa). Devolve os
 * recursos na ordem dos requisitos do serviço, ou `null` (quem chama cai no plano posicional de sempre).
 */
async function planCompanion(
  ctx: MutationCtx,
  bc: BookingContext,
  p: { origin: SchedOrigin; startTime: number; variantKey?: string; partyKey: string; shared: Id<"schedResources">[]; usedPersons: Set<string> }
): Promise<Id<"schedResources">[] | null> {
  let durationMin: number;
  try {
    durationMin = durationFor(bc.service, p.variantKey);
  } catch {
    return null;
  }
  const blockStart = p.startTime - bc.service.bufferBeforeMin * MINUTE_MS;
  const blockEnd = p.startTime + (durationMin + bc.service.bufferAfterMin) * MINUTE_MS;
  const orgId = bc.org._id;
  const rb = newResourceBook(orgId);
  const reads: WindowReads = {
    ...(await readExceptions(ctx, orgId, localDateOf(p.startTime, bc.tz))),
    contactOverlaps: [],
    contactActiveSameService: 0,
    aiBookingsToday: 0,
    internalEvents: internalEventsReader(ctx, orgId, blockStart, blockEnd),
  };
  const view = await loadDayView(ctx, rb, bc, reads, { startTime: p.startTime, preferred: p.shared, partyKey: p.partyKey, all: true });
  const kindOf = new Map(view.pool.map((r) => [r._id as string, r.kind]));
  // Respeitando a folga primeiro, como a busca; a equipe ainda pode aceitar o aviso de folga (`core`). No empate vale a ordem.
  const bases = originClass(p.origin) === "staff" ? (["block", "core"] as const) : (["block"] as const);
  const cands = bases.flatMap((basis) =>
    candidatesOf(bc, view, {
      startTime: p.startTime,
      earliest: Number.NEGATIVE_INFINITY,
      latest: Number.POSITIVE_INFINITY,
      basis,
      maxPerStart: 40,
      variantKey: p.variantKey,
      preferred: p.shared,
    })
  ).filter((c) => c.startTime === p.startTime && c.plan.every((x) => kindOf.get(x.resourceId) !== "person" || !p.usedPersons.has(x.resourceId)));
  let best: Candidate | null = null;
  let bestScore = -1;
  for (const c of cands) {
    const score = c.plan.filter((x) => p.shared.includes(x.resourceId as Id<"schedResources">)).length;
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best ? best.plan.map((x) => x.resourceId as Id<"schedResources">) : null;
}

/** O grupo desta chave já existe (repetição do mesmo pedido)? */
async function partyAlreadyBooked(ctx: MutationCtx, organizationId: Id<"organizations">, partyKey: string): Promise<boolean> {
  const row = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_partyKey", (q) => q.eq("organizationId", organizationId).eq("partyKey", partyKey))
    .first();
  return row !== null;
}

/** Horário marcado fora do expediente ou em sala fechada (a equipe força o aviso): para escolher a sala, só a ocupação conta. */
function occupancyOnly(day: DayView["day"]): DayView["day"] {
  return new Map([...day].map(([id, d]) => [id, { ...d, closed: false, blocks: [], open: [{ start: Number.NEGATIVE_INFINITY, end: Number.POSITIVE_INFINITY }] }]));
}

type PartyPlan = { split: boolean; members: Id<"schedResources">[][] | null; main: Id<"schedResources">[] };

/**
 * Serviço com `splitParty`: decide o lugar do GRUPO INTEIRO antes de marcar a primeira pessoa (senão ela iria para a primeira sala livre e o
 * casal acabaria separado com a sala dupla vaga). Juntos primeiro; dividido só quando não cabe junto. Sem `plan` = sem lugar para todos: segue o
 * caminho de sempre, que recusa com as regras e as alternativas. `view` é o dia lido ANTES de marcar alguém: serve às alternativas.
 */
async function planWholeParty(
  ctx: MutationCtx,
  args: Pick<BookArgs, "organizationId" | "serviceId" | "variantKey" | "startTime" | "origin" | "resourceIds">,
  partySize: number
): Promise<{ bc: BookingContext; view: DayView; plan: PartyPlan | null } | null> {
  const service = await ctx.db.get(args.serviceId);
  if (!service || service.organizationId !== args.organizationId || service.splitParty !== true) return null;
  const loaded = await loadContext(ctx, { organizationId: args.organizationId, serviceId: args.serviceId }, assertOrgModule(await ctx.db.get(args.organizationId)), args.origin);
  if (!loaded.ok) return null;
  const bc = loaded.bc;
  let durationMin: number;
  try {
    durationMin = durationFor(bc.service, args.variantKey);
  } catch {
    return null;
  }
  const reads: WindowReads = {
    ...(await readExceptions(ctx, bc.org._id, localDateOf(args.startTime, bc.tz))),
    contactOverlaps: [],
    contactActiveSameService: 0,
    aiBookingsToday: 0,
    internalEvents: internalEventsReader(ctx, bc.org._id, args.startTime - bc.service.bufferBeforeMin * MINUTE_MS, args.startTime + (durationMin + bc.service.bufferAfterMin) * MINUTE_MS),
  };
  const preferred = args.resourceIds ?? [];
  // Grupo novo: ninguém dele ocupa nada ainda.
  const view = await loadDayView(ctx, newResourceBook(bc.org._id), bc, reads, { startTime: args.startTime, preferred, partyKey: undefined, all: true });
  const staff = originClass(args.origin) === "staff";
  const find = (v: DayView, basis: "core" | "block") =>
    candidatesOf(bc, v, {
      startTime: args.startTime,
      earliest: Number.NEGATIVE_INFINITY,
      latest: Number.POSITIVE_INFINITY,
      basis,
      maxPerStart: 1,
      variantKey: args.variantKey,
      preferred,
      partySize,
      onlyStart: args.startTime,
    })[0];
  // Primeiro o MESMO critério da busca (com a folga): o lugar marcado é o oferecido. Só a equipe aceita aviso de folga ou de expediente.
  const anytime = { ...view, day: occupancyOnly(view.day) };
  const found = find(view, "block") ?? (staff ? (find(view, "core") ?? find(anytime, "block") ?? find(anytime, "core")) : undefined);
  const plan = found
    ? {
        split: found.separateRooms === true,
        members: (found.splitMembers as Id<"schedResources">[][] | undefined) ?? null,
        main: found.plan.map((x) => x.resourceId as Id<"schedResources">),
      }
    : null;
  return { bc, view, plan };
}

/** Duas ou mais pessoas ao mesmo tempo (casal na sala dupla): TUDO OU NADA. */
export async function bookPartyCore(
  ctx: MutationCtx,
  args: Omit<BookArgs, "partyKey" | "partySize" | "conflictToQueue" | "rescheduleOfId"> & {
    companions: Array<{ guestName: string; resourceIds?: Id<"schedResources">[] }>;
    /** Quem marca prometeu o grupo JUNTO (oferta da IA): se agora só cabe dividido, recusa como horário tomado em vez de separar em silêncio. */
    requireTogether?: boolean;
  }
): Promise<{ ok: true; appointmentIds: Id<"schedAppointments">[]; duplicate: boolean } | BookFailure> {
  if (args.companions.length < 1 || args.companions.length > MAX_PARTY_COMPANIONS) {
    fail(`Informe de 1 a ${MAX_PARTY_COMPANIONS} acompanhantes.`);
  }
  if (args.mode === "preview") fail("A prévia de marcação em grupo ainda não existe; use a prévia de cada pessoa.");
  const now = args.now ?? Date.now();
  const { companions, requireTogether, ...base } = args;
  // Sem chave, contato nem lead (só nomes), cada pedido é um grupo NOVO: chave única. Com um valor fixo, dois grupos no mesmo horário virariam um
  // só (dividiriam a sala, seriam aprovados e venceriam juntos).
  const partyKey = args.idempotencyKey
    ? `party:${args.idempotencyKey}`
    : `party:${args.startTime}:${args.serviceId}:${args.contactId ?? args.leadId ?? `x${now.toString(36)}${Math.random().toString(36).slice(2, 10)}`}`;
  // Recurso escolhido por acompanhante manda: aí não há o que planejar.
  const perGuest = companions.some((c) => c.resourceIds !== undefined);
  const repeated = args.idempotencyKey ? await partyAlreadyBooked(ctx, args.organizationId, partyKey) : false;
  const size = companions.length + 1;
  const place = perGuest || repeated ? null : await planWholeParty(ctx, args, size);
  const planned = place?.plan ?? null;
  // Chamar só com as pessoas desta tentativa já desfeitas.
  const alternativesFor = (bc: BookingContext) => partyAlternatives(ctx, bc, args, { now, party: { size, together: requireTogether === true }, view: place?.view });
  const separated = async (bc: BookingContext): Promise<BookFailure> => ({
    ok: false,
    violations: [blockOrAlways("CAPACITY_EXCEEDED", args.origin, "Não há mais sala para o grupo ficar junto nesse horário.")],
    alternatives: await alternativesFor(bc),
  });
  if (place && planned?.split && requireTogether) return separated(place.bc);
  // Recurso FIXADO por quem marca (`allowResourceFallback: false`): o plano do grupo só vale se a pessoa principal ficar com ele.
  const pinned = args.allowResourceFallback === false ? (args.resourceIds ?? []) : [];
  const whole = planned && pinned.every((id) => planned.main.includes(id)) ? planned : null;
  const members: BookArgs[] = [
    { ...base, ...(whole ? { resourceIds: whole.main } : {}), partyKey, idempotencyKey: args.idempotencyKey ? `${args.idempotencyKey}#0` : undefined },
    ...companions.map((c, i) => ({
      ...base,
      contactId: undefined,
      leadId: undefined,
      conversationId: undefined,
      deposit: undefined,
      depositPaid: undefined,
      guestName: c.guestName,
      resourceIds: whole?.members?.[i + 1] ?? c.resourceIds,
      partyKey,
      idempotencyKey: args.idempotencyKey ? `${args.idempotencyKey}#${i + 1}` : undefined,
    })),
  ];
  const placedList: Array<Extract<Placed, { kind: "placed" }>> = [];
  const allIds: Id<"schedAppointments">[] = [];
  let anyExisting = false;
  let shared: Id<"schedResources">[] = [];
  const usedPersons = new Set<string>();
  let groupBc: BookingContext | null = null;
  for (const [index, member] of members.entries()) {
    // Regra de grupo (`schedParty.ts`): sala e equipamento são UM recurso para todas as pessoas (o acompanhante tenta
    // primeiro o da pessoa principal) e o profissional é um por pessoa. Sem recursos explícitos, o plano do
    // acompanhante sai dos candidatos válidos do horário (como na busca), não do primeiro recurso por `sortOrder`.
    let attempt = member;
    if (index > 0 && member.resourceIds === undefined && groupBc) {
      const plan = await planCompanion(ctx, groupBc, { origin: args.origin, startTime: args.startTime, variantKey: args.variantKey, partyKey, shared, usedPersons });
      if (plan) attempt = { ...member, resourceIds: plan };
      else if (shared.length > 0) attempt = { ...member, resourceIds: shared };
    }
    // Grupo da IA nunca nasce marcado (a tool pede `pending_approval`): não existe "a IA marcou sozinha" de grupo.
    const placed = await placeAppointment(ctx, attempt, { partyMember: true }, now);
    if (index === 0 && placed.kind === "existing" && placed.duplicate) {
      // A pessoa principal já tem esse horário: é o mesmo pedido de grupo repetido, sem acompanhantes duplicados.
      return { ok: true, appointmentIds: [placed.appointment._id], duplicate: true };
    }
    if (placed.kind === "placed") {
      placedList.push(placed);
      allIds.push(placed.appointment._id);
      groupBc = placed.bc;
      const reqs = placed.bc.service.requirements;
      const parts = placed.appointment.resources.flatMap((r) => {
        const req = reqs.find((x) => x.role === r.role);
        return req ? [{ req, resourceId: r.resourceId }] : [];
      });
      for (const part of parts) if (!sharedResourceIds([part]).length) usedPersons.add(part.resourceId);
      if (index === 0) shared = sharedResourceIds(parts) as Id<"schedResources">[];
    } else if (placed.kind === "existing") {
      anyExisting = true;
      allIds.push(placed.appointment._id);
    } else {
      for (const done of placedList) await discardAppointment(ctx, done.appointment._id);
      if (placed.kind !== "failed") return { ok: false, violations: [], alternatives: [] };
      return placed.retryIn ? { ...placed.failure, alternatives: await alternativesFor(placed.retryIn) } : placed.failure;
    }
  }
  // Confere o RESULTADO, não o plano: sem plano (opção desligada no meio) ou com recurso fixado, o caminho de sempre ainda separaria.
  const roomsOf = (x: Extract<Placed, { kind: "placed" }>) =>
    x.appointment.resources
      .filter((r) => x.bc.service.requirements.some((q) => q.role === r.role && q.kind === "room"))
      .map((r) => `${r.role}:${r.resourceId}`)
      .sort()
      .join("|");
  if (requireTogether && placedList.some((x) => roomsOf(x) !== roomsOf(placedList[0]))) {
    for (const done of placedList) await discardAppointment(ctx, done.appointment._id);
    return separated(placedList[0].bc);
  }
  for (const [i, placed] of placedList.entries()) {
    // O aviso de pendência do grupo sai UMA vez, pela pessoa principal (a primeira), com o tamanho do grupo.
    await finalizeBooking(ctx, placed, { actor: args.actor, now, auditMetadata: args.auditMetadata, partySize: placedList.length, skipPendingNotice: i > 0 });
  }
  return { ok: true, appointmentIds: allIds, duplicate: anyExisting };
}

// ---------------------------------------------------------------------------
// Remarcar
// ---------------------------------------------------------------------------

function originForActor(actor: SchedActor): SchedOrigin {
  if (actor.type === "ai") return "ai";
  if (actor.type === "human") return actor.via === "rest" || actor.via === "mcp" ? "api" : "staff";
  return actor.via === "human_message" ? "human_message" : actor.via === "public_link" ? "public" : "import";
}

function statusError(reason: "not_allowed" | "actor_not_allowed" | "no_show_before_start"): never {
  if (reason === "no_show_before_start") fail("A falta só pode ser registrada depois do horário de início.");
  if (reason === "actor_not_allowed") fail("Você não pode fazer essa mudança de status.");
  return fail("Mudança de status não permitida");
}

/** IA e link não encerram o horário antigo sem aprovação: só com `ai.reschedule: auto` + aceite (senão, proposta com `rescheduleOfId`). */
async function assertRescheduleAllowed(ctx: MutationCtx, organizationId: Id<"organizations">, actor: SchedActor): Promise<void> {
  if (originClass(originForActor(actor)) === "staff") return;
  const settings = await loadSettings(ctx, organizationId);
  const ok = actor.type === "ai" && settings.ai.reschedule === "auto" && settings.ai.autoAck !== undefined;
  if (!ok) fail("Essa remarcação precisa ser aprovada pela equipe: crie uma proposta de remarcação.");
}

export async function rescheduleAppointmentCore(
  ctx: MutationCtx,
  args: {
    appointment: Doc<"schedAppointments">;
    actor: SchedActor;
    startTime: number;
    resourceIds?: Id<"schedResources">[];
    /** Ver `BookArgs.allowResourceFallback`. Sem `resourceIds`, `false` fixa os recursos ATUAIS do agendamento (Copiloto executa o plano da prévia). */
    allowResourceFallback?: boolean;
    force?: string[];
    idempotencyKey?: string;
    /** `preview`: simula a remarcação (mesmas validações, MESMA leitura de capacidade com as alocações do antigo ignoradas) sem gravar nada. */
    mode?: "commit" | "preview";
    now?: number;
    /** `false` = cascata em massa: sem aviso ao profissional (`schedProfessionalNotify`). */
    professionalNotice?: boolean;
    /** Metadados extras da auditoria (ex.: `via`, `apiKeyId` da chave agente); chaves reservadas são ignoradas. */
    auditMetadata?: Record<string, string | number | boolean>;
  }
): Promise<BookResult> {
  const now = args.now ?? Date.now();
  const preview = args.mode === "preview";
  const old = await loadAppointment(ctx, args.appointment, args.actor);
  if (args.idempotencyKey && !preview) {
    // Repetir o pedido (mesma chave) devolve o novo agendamento, mesmo com o antigo já `rescheduled`.
    const key = args.idempotencyKey;
    const hit = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_idempotency", (q) => q.eq("organizationId", old.organizationId).eq("idempotencyKey", key))
      .first();
    if (hit) {
      if (hit.rescheduledFromId !== old._id) fail(IDEMPOTENCY_REUSED);
      return resultOfPlaced({ kind: "existing", appointment: hit, duplicate: false });
    }
  }
  if (old.rescheduleOfId) fail("Aprove ou recuse a proposta antes de mudar o horário.");
  const check = checkTransition(old.status, "rescheduled", actorClassOf(args.actor), now, old.startTime);
  if (!check.ok) return statusError(check.reason);
  if (args.startTime === old.startTime) fail("O novo horário é igual ao atual.");
  await assertRescheduleAllowed(ctx, old.organizationId, args.actor);
  const origin = originForActor(args.actor);
  const placed = await placeAppointment(
    ctx,
    {
      organizationId: old.organizationId,
      actor: args.actor,
      origin,
      serviceId: old.serviceId,
      variantKey: old.variantKey,
      startTime: args.startTime,
      contactId: old.contactId,
      leadId: old.leadId,
      // Marcado pela equipe (sem conversa) e trocado pela IA na conversa: o novo fica ligado à conversa onde a troca aconteceu.
      conversationId: old.conversationId ?? (args.actor.type === "ai" ? args.actor.conversationId : undefined),
      guestName: old.guestName,
      depositPaid: old.depositPaid,
      partyKey: old.partyKey,
      resourceIds: args.resourceIds ?? old.resources.map((r) => r.resourceId),
      ...(args.allowResourceFallback !== undefined ? { allowResourceFallback: args.allowResourceFallback } : {}),
      force: args.force,
      notes: old.notes,
      idempotencyKey: preview ? undefined : args.idempotencyKey,
      mode: preview ? "preview" : undefined,
      now,
    },
    {
      skipDedupe: true,
      rescheduledFromId: old._id,
      ignoreAppointmentId: old._id,
      action: "reschedule",
      existingStartTime: old.startTime,
      // Pedido pendente do contato trocado por quem age é da EQUIPE (aceite de "substituir?" por membro com `agenda: edit`,
      // tela, API): o novo nasce `scheduled` (avisos/`force` normais) e o antigo encerra na mesma transação. Ator IA/sistema
      // mantém o estado do antigo (proposta aguardando aprovação).
      forceStatus: old.status === "pending_approval" && actorClassOf(args.actor) !== "staff" ? "pending_approval" : "scheduled",
    },
    now
  );
  if (placed.kind !== "placed") return resultOfPlaced(placed);
  const nextSeq = (old.icalSequence ?? 0) + 1;
  await ctx.db.patch(placed.appointment._id, { icalUid: old.icalUid ?? `${old._id}@hnbcrm`, icalSequence: nextSeq, updatedAt: now });
  await ctx.db.patch(old._id, {
    status: "rescheduled",
    rescheduledToId: placed.appointment._id,
    statusChangedAt: now,
    outcomePendingSince: undefined,
    updatedAt: now,
  });
  await releaseAllocations(ctx, old._id);
  await closeConflictsIfResolved(ctx, old._id, now, { actor: args.actor, resolution: "rescheduled" });
  await recordAppointmentAudit(ctx, {
    appointment: { ...old, status: "rescheduled" },
    action: "update",
    actor: args.actor,
    severity: "medium",
    description: `Remarcou o horário ${appointmentLabel(old, placed.bc.tz)}`,
    before: { status: old.status },
    after: { status: "rescheduled" },
    metadata: {
      ...safeAuditMetadata(args.auditMetadata),
      statusChange: true,
      rescheduledToId: placed.appointment._id,
      // O desfazer da remarcação devolve a marca de "sem desfecho" que o antigo tinha.
      ...(old.outcomePendingSince !== undefined ? { outcomePendingSince: old.outcomePendingSince } : {}),
    },
    now,
  });
  const created = (await ctx.db.get(placed.appointment._id))!;
  await finalizeBooking(ctx, { ...placed, appointment: created }, { actor: args.actor, now, reschedule: { previous: old }, professionalNotice: args.professionalNotice, auditMetadata: args.auditMetadata });
  return resultOfPlaced({ ...placed, appointment: created });
}

// ---------------------------------------------------------------------------
// Cancelar
// ---------------------------------------------------------------------------

/**
 * ÚNICA função que encerra linhas ABERTAS de `schedConflicts` de um agendamento, e SÓ quando não há mais o que
 * resolver: o agendamento saiu da agenda (cancelado, falta, remarcado) ou todos os recursos dele estão alocados.
 * Mantém o invariante nos dois sentidos: ativo sem alocação ⇒ conflito aberto; conflito aberto ⇒ ainda há o que
 * resolver. Chamada no fim de remarcar, trocar recurso, cancelar, status (aprovar/falta) e desfazer; lê o
 * agendamento FRESCO (depois do patch do ato).
 */
async function closeConflictsIfResolved(
  ctx: MutationCtx,
  appointmentId: Id<"schedAppointments">,
  now: number,
  by: { actor: SchedActor; resolution: string }
): Promise<void> {
  const a = await ctx.db.get(appointmentId);
  if (!a) return;
  const resolved = !isActiveStatus(a.status) || a.resources.every((r) => r.allocated);
  if (!resolved) return;
  const rows = await ctx.db
    .query("schedConflicts")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId))
    .take(10);
  for (const row of rows) {
    if (row.status !== "open") continue;
    const memberId = actorMemberId(by.actor);
    // `resolvedBy` = quem resolveu (membro; ausente para sistema); `resolution` = como (rescheduled, cancelled, approved, ...).
    await ctx.db.patch(row._id, { status: "resolved", resolvedAt: now, resolution: by.resolution, ...(memberId ? { resolvedBy: memberId } : {}) });
  }
}

function assertCancelClass(actor: SchedActor, byClass: "staff" | "client" | "ai" | "system"): void {
  if (byClass === "staff" && actor.type !== "human") fail("Só a equipe cancela em nome da equipe.");
  if (byClass === "ai" && actor.type !== "ai") fail("Só a IA cancela em nome da IA.");
  if (byClass === "system" && actor.type !== "system") fail("Só o sistema cancela em nome do sistema.");
}

/**
 * Grupo (`partyKey`) em `pending_approval`: aprovar, recusar ou vencer UM membro vale para o grupo inteiro, na mesma transação (um irmão que
 * falha derruba tudo). Devolve os OUTROS membros ainda pendentes do mesmo início e grupo.
 */
async function pendingPartySiblings(ctx: MutationCtx, a: Doc<"schedAppointments">): Promise<Doc<"schedAppointments">[]> {
  if (!a.partyKey || a.status !== "pending_approval") return [];
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", a.organizationId).eq("status", "pending_approval").eq("startTime", a.startTime))
    .take(300);
  // Lê só os PENDENTES do mesmo instante: cancelados/atendidos no mesmo horário (a faixa por início tem de tudo) não escondem um irmão.
  return rows.filter((x) => x.partyKey === a.partyKey && x._id !== a._id);
}

/** Argumentos PÚBLICOS do cancelamento. A cascata do grupo (`viaParty`) não está aqui: só este módulo a liga (`CancelArgsInternal`). */
type CancelArgs = {
    appointment: Doc<"schedAppointments">;
    actor: SchedActor;
    byClass: "staff" | "client" | "ai" | "system";
    reason?: string;
    now?: number;
    /**
     * Interno: cancelamento de LIMPEZA pelo sistema (só `cancelAppointmentsOfDeletedContactCore`). Não exige o módulo
     * ligado (a exclusão do contato não pode travar com a agenda desligada) e não lança por fuso gravado inválido;
     * vai na auditoria como `metadata.reasonCode` e bloqueia o Desfazer desse cancelamento.
     */
    systemReason?: typeof CONTACT_DELETED_CODE;
    /** `false` = cascata em massa: sem aviso ao profissional (`schedProfessionalNotify`). */
    professionalNotice?: boolean;
    /** Metadados extras da auditoria (ex.: `via`, `apiKeyId` da chave agente); chaves reservadas são ignoradas. */
    auditMetadata?: Record<string, string | number | boolean>;
};

/**
 * Interno do módulo da porta: `viaParty` = chamada em cascata para os irmãos do grupo (não expande de novo e pula a conferência de conversa
 * do ator IA, que já valeu para o principal) ou limpeza do contato excluído. Re-revisão do PR #231: nenhum chamador externo liga isto.
 */
type CancelArgsInternal = CancelArgs & { viaParty?: boolean };

export async function cancelAppointmentCore(ctx: MutationCtx, args: CancelArgs): Promise<{ lateCancel: boolean }> {
  // O tipo público não tem `viaParty`; um chamador que o force (`as never`) também não o liga: o campo é descartado aqui.
  const { viaParty: _ignored, ...publicArgs } = args as CancelArgsInternal;
  const { lateCancel } = await cancelAppointmentCounted(ctx, publicArgs);
  return { lateCancel };
}

/** O cancelamento de fato; `cancelled` conta este + os irmãos do grupo cancelados em cascata (orçamento da cascata do contato). */
async function cancelAppointmentCounted(ctx: MutationCtx, args: CancelArgsInternal): Promise<{ lateCancel: boolean; cancelled: number }> {
  const now = args.now ?? Date.now();
  assertCancelClass(args.actor, args.byClass);
  if (args.systemReason !== undefined && args.byClass !== "system") fail("Só o sistema cancela por limpeza.");
  // Irmão do grupo em cascata: a conferência de conversa do ator IA já valeu para o principal (o acompanhante não tem contato próprio).
  const a = await loadAppointment(ctx, args.appointment, args.viaParty ? undefined : args.actor);
  const partySiblings = args.viaParty ? [] : await pendingPartySiblings(ctx, a);
  // "system" (Desfazer da criação automática) cancela como a equipe; o aviso fica por conta de quem chama.
  const machineClass = args.byClass === "system" ? "staff" : args.byClass;
  const check = checkTransition(a.status, "cancelled", machineClass, now, a.startTime);
  if (!check.ok) return statusError(check.reason);
  const orgDoc = await ctx.db.get(a.organizationId);
  const org = args.systemReason !== undefined ? (orgDoc ?? fail("Organização não encontrada")) : assertOrgModule(orgDoc);
  const tz = args.systemReason !== undefined ? cleanupTimezone(org) : orgTimezone(org);
  const service = await ctx.db.get(a.serviceId);
  // A equipe registrando "o cliente cancelou" é um fato, não um pedido: a política do serviço não a barra.
  if (args.actor.type !== "human" && (args.byClass === "client" || args.byClass === "ai")) {
    const cancelOrigin: SchedOrigin = args.byClass === "ai" ? "ai" : "public";
    const violations = service
      ? evaluateRules({
          origin: cancelOrigin, action: "cancel", now, tz, startTime: a.startTime, endTime: a.endTime, blockStart: a.blockStart, blockEnd: a.blockEnd,
          plan: [], service, settings: { gridMinutes: 0, minNoticeMin: 0, maxAdvanceDays: 0, maxAiBookingsPerContactPerDay: 0 },
        }).filter((v) => v.severity === "block")
      : [];
    if (violations.length > 0) throwSchedRules(violations, []);
  }
  const windowMin = service?.lateCancelWindowMin;
  const lateCancel = windowMin !== undefined && now < a.startTime && a.startTime - now < windowMin * MINUTE_MS;
  const strict = args.byClass !== "staff";
  await ctx.db.patch(a._id, {
    ...compact({
      status: "cancelled" as const,
      cancelledAt: now,
      cancelledByClass: args.byClass,
      // De onde o cancelamento saiu: `pending_approval` + equipe = pedido RECUSADO (a IA diz "não foi possível"); marcado e cancelado = cancelado.
      cancelledFromStatus: a.status,
      cancelReason: cleanText(args.reason, REASON_MAX, strict),
      lateCancel: lateCancel ? true : undefined,
      // B3: cancelamento/desistência pela IA na conversa (confirmado pelo cliente): o ÚNICO lastro do guard para "cancelei".
      aiChange: args.actor.type === "ai" ? { kind: "cancelled" as const, conversationId: args.actor.conversationId, at: now } : undefined,
      statusChangedAt: now,
      updatedAt: now,
    }),
    // `compact` descarta `undefined`: o campo só some do documento se for passado fora dele (A4).
    outcomePendingSince: undefined,
  });
  const allocations = await snapshotAllocations(ctx, a._id);
  await releaseAllocations(ctx, a._id);
  await closeConflictsIfResolved(ctx, a._id, now, { actor: args.actor, resolution: "cancelled" });
  // Lembrete (F1): desarmar `reminder` aqui.
  const after = (await ctx.db.get(a._id))!;
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor: args.actor,
    severity: "medium",
    description: `Cancelou o horário ${appointmentLabel(after, tz)}${args.systemReason === CONTACT_DELETED_CODE ? " (cliente excluído)" : ""}`,
    before: { ...appointmentSnapshot(a), allocations },
    after: { status: "cancelled" },
    metadata: { ...safeAuditMetadata(args.auditMetadata), statusChange: true, byClass: args.byClass, lateCancel, ...(args.systemReason !== undefined ? { reasonCode: args.systemReason } : {}) },
    now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Horário cancelado: ${appointmentLabel(after, tz)}`, actor: args.actor, now });
  // Limpeza do contato excluído: o webhook não leva o id do contato que está sendo apagado.
  await emitAppointmentWebhook(ctx, { event: "appointment.cancelled", appointment: args.systemReason !== undefined ? { ...after, contactId: undefined } : after, tz });
  // NOTIFY (D1b): `appointment_changed_by_client` quando byClass é client/ai.
  // Aviso ao profissional (`a` = como estava antes do patch). Irmão do grupo em cascata e limpeza do contato não avisam.
  if (!args.viaParty && args.systemReason === undefined && args.professionalNotice !== false) {
    await notifyProfessionalsOfAct(ctx, { act: { kind: "cancelled", before: [a, ...partySiblings] }, actor: args.actor, tz, now });
  }
  // Recusar um membro do grupo (inclusive a principal) libera os demais, na mesma transação.
  let cancelled = 1;
  for (const sib of partySiblings) cancelled += (await cancelAppointmentCounted(ctx, { ...args, appointment: sib, viaParty: true })).cancelled;
  return { lateCancel, cancelled };
}

// ---------------------------------------------------------------------------
// Contato excluído (cascata `lib/leadCascade.ts`, `cascadeContactRefs`)
// ---------------------------------------------------------------------------

/** Motivo de sistema do cancelamento por exclusão do contato (`auditLogs.metadata.reasonCode`). */
export const CONTACT_DELETED_CODE = "contact_deleted";

/** Fuso só para rótulo/webhook de uma LIMPEZA: fuso gravado inválido não pode travar a exclusão do contato (cai em UTC). */
function cleanupTimezone(org: Doc<"organizations">): string {
  try {
    return orgTimezone(org);
  } catch {
    return "UTC";
  }
}

/**
 * O que a exclusão do contato cancela: todo pedido ainda pendente (`pending_approval`, inclusive proposta de remarcação
 * `rescheduleOfId` e proposta vencida, que ninguém mais tem a quem responder) e todo marcado/confirmado que ainda NÃO
 * COMEÇOU. O que já começou (inclusive `checked_in`) e o passado ficam como histórico anônimo.
 */
export function cancelsOnContactDeletion(a: Pick<AppointmentDoc, "status" | "startTime">, now: number): boolean {
  return a.status === "pending_approval" || ((a.status === "scheduled" || a.status === "confirmed") && a.startTime > now);
}

/** Marca de atenção do agendamento cujo cancelamento pela exclusão do contato falhou (fica ativo e anônimo: vai para a fila). */
export const CONTACT_DELETED_CANCEL_FAILED_CODE = "contact_deleted_cancel_failed";

/** Validator do id de agendamento para a subtransação da cascata (`leads.ts` não cita a tabela: guard `schedulingPort.test.ts`). */
export const appointmentIdValidator = values.id("schedAppointments");

const PARTY_SCAN_MAX = 20;

/**
 * Acompanhantes do grupo (mesmo `partyKey`, sem contato próprio), em QUALQUER horário e status: remarcar um membro
 * sozinho muda o início dele, então o grupo é lido pelo índice `by_organization_and_partyKey` (nunca com `undefined`).
 */
async function partyCompanionsOf(ctx: MutationCtx, a: AppointmentDoc): Promise<AppointmentDoc[]> {
  const partyKey = a.partyKey;
  if (partyKey === undefined) return [];
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_partyKey", (q) => q.eq("organizationId", a.organizationId).eq("partyKey", partyKey))
    .take(PARTY_SCAN_MAX);
  return rows.filter((r) => r._id !== a._id && r.contactId === undefined);
}

/**
 * Contato EXCLUÍDO, um agendamento dele: cancela pela porta (`cancelAppointmentCore`, ator sistema `job`,
 * `byClass: "system"`, motivo `contact_deleted`) se ainda ocuparia a agenda (`cancelsOnContactDeletion`): solta a
 * alocação na mesma transação, fecha o conflito aberto, auditoria + `appointment.cancelled` (sem o id do contato).
 * Nenhuma mensagem ao cliente (ele não existe mais). Grupo: cada acompanhante (sem contato próprio, ninguém a avisar
 * nem a gerir) segue a MESMA regra pelo próprio horário (pode ter sido remarcado sozinho) e perde nome/nota/motivo
 * (dado pessoal informado pelo titular), também quando o titular é histórico e não é cancelado.
 * Quem chama zera os dados pessoais do titular DEPOIS. Idempotente: o que já saiu da agenda não é tocado de novo
 * (nenhum webhook repetido). Org inexistente (purga em andamento): não faz nada. Devolve quantos cancelou de fato
 * (inclusive irmãos pendentes cancelados em cascata pelo core).
 */
export async function cancelAppointmentsOfDeletedContactCore(
  ctx: MutationCtx,
  args: { appointmentId: AppointmentId; now: number }
): Promise<number> {
  const a = await ctx.db.get(args.appointmentId);
  if (!a || !(await ctx.db.get(a.organizationId))) return 0;
  const actor: SchedActor = { type: "system", via: "job" };
  const companions = await partyCompanionsOf(ctx, a);
  let cancelled = 0;
  if (cancelsOnContactDeletion(a, args.now)) {
    cancelled += (await cancelAppointmentCounted(ctx, { appointment: a, actor, byClass: "system", now: args.now, systemReason: CONTACT_DELETED_CODE })).cancelled;
  }
  for (const c of companions) {
    const fresh = await ctx.db.get(c._id);
    if (!fresh) continue;
    if (cancelsOnContactDeletion(fresh, args.now)) {
      cancelled += (await cancelAppointmentCounted(ctx, { appointment: fresh, actor, byClass: "system", now: args.now, viaParty: true, systemReason: CONTACT_DELETED_CODE })).cancelled;
    }
    if (fresh.guestName !== undefined || fresh.notes !== undefined || fresh.cancelReason !== undefined) {
      await ctx.db.patch(fresh._id, { guestName: undefined, notes: undefined, cancelReason: undefined });
    }
  }
  return cancelled;
}

/**
 * O cancelamento acima LANÇOU (subtransação desfeita): o agendamento ainda ativo ganha `needsAttention`
 * `contact_deleted_cancel_failed` para a equipe resolver pela fila (a cascata segue e o anonimiza). Idempotente.
 */
export async function markContactDeletedCancelFailedCore(ctx: MutationCtx, args: { appointmentId: AppointmentId; now: number }): Promise<boolean> {
  const a = await ctx.db.get(args.appointmentId);
  if (!a || !isActiveStatus(a.status) || a.needsAttention?.code === CONTACT_DELETED_CANCEL_FAILED_CODE) return false;
  await ctx.db.patch(a._id, { needsAttention: { code: CONTACT_DELETED_CANCEL_FAILED_CODE, at: args.now }, updatedAt: args.now });
  return true;
}

// ---------------------------------------------------------------------------
// Desfazer a marcação recém-feita (toast "Desfazer" depois de marcar/remarcar)
// ---------------------------------------------------------------------------

/** Status em que o agendamento nasce e do qual `undoBooking` ainda pode desfazer. */
function isFreshUndoable(a: Doc<"schedAppointments">, now: number): string | null {
  if (now - a.createdAt > UNDO_BOOKING_WINDOW_MIN * MINUTE_MS) {
    return `A marcação foi feita há mais de ${UNDO_BOOKING_WINDOW_MIN} minutos.`;
  }
  const untouched = a.statusChangedAt <= a.createdAt && a.approvedAt === undefined && a.clientConfirmedAt === undefined;
  if ((a.status !== "pending_approval" && a.status !== "scheduled") || !untouched) return "O horário já mudou de situação.";
  return null;
}

/**
 * Status (e marca "sem desfecho") que o agendamento antigo tinha antes de a remarcação o encerrar, lidos da
 * auditoria. Sem a linha: `null` (FAIL-CLOSED: o desfazer recusa, em vez de adivinhar e aprovar sem aprovação).
 */
async function stateBeforeReschedule(
  ctx: MutationCtx,
  old: Doc<"schedAppointments">,
  newId: Id<"schedAppointments">
): Promise<{ status: "pending_approval" | "scheduled" | "confirmed"; outcomePendingSince?: number } | null> {
  const logs = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", old._id))
    .order("desc")
    .take(UNDO_AUDIT_SCAN);
  for (const log of logs) {
    if (log.organizationId !== old.organizationId || log.metadata?.statusChange !== true || log.metadata?.rescheduledToId !== newId) continue;
    const before = log.changes?.before?.status;
    if (before !== "pending_approval" && before !== "scheduled" && before !== "confirmed") return null;
    const pending = log.metadata?.outcomePendingSince;
    return { status: before, ...(typeof pending === "number" ? { outcomePendingSince: pending } : {}) };
  }
  return null;
}

/**
 * Desfaz a marcação (ou remarcação) RECÉM-FEITA, tudo ou nada. Diferente de cancelar: classe `system`, janela curta
 * (`UNDO_BOOKING_WINDOW_MIN`), nunca é cancelamento tardio, não dispara `appointment.cancelled` (dispara
 * `appointment.undone`) e, numa remarcação, RESTAURA o agendamento antigo pela checagem de capacidade de sempre.
 *
 * Quem pode: quem marcou, ou quem tem `agenda: edit`. Só agendamento ainda em `pending_approval`/`scheduled` e sem
 * nenhuma mudança de status depois de criado. Grupo (`partyKey`): os ids têm de ser o grupo inteiro. Qualquer
 * recusa lança ANTES ou, no caso do lugar antigo tomado, derruba a transação: nada fica pela metade.
 * A auditoria leva `metadata.outcome: "undone"` e `undo: true` (o "Desfazer" genérico não reinstala o que foi desfeito).
 */
export async function undoBookingCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; appointmentIds: Id<"schedAppointments">[]; actor: SchedActor; now?: number }
): Promise<{ undoneIds: Id<"schedAppointments">[]; restoredIds: Id<"schedAppointments">[] }> {
  const now = args.now ?? Date.now();
  const { actor } = args;
  if (actor.type !== "human") fail("Só a equipe desfaz uma marcação.");
  const ids = [...new Set(args.appointmentIds)];
  if (ids.length < 1 || ids.length > MAX_PARTY_SIZE) fail(`Informe de 1 a ${MAX_PARTY_SIZE} agendamentos.`);
  const org = assertOrgModule(await ctx.db.get(args.organizationId));
  const tz = orgTimezone(org);
  const permissions = resolvePermissions(actor.member.role as Role, actor.member.permissions as Permissions | undefined);
  const canEdit = hasPermission(permissions, "agenda", "edit");

  const docs: Doc<"schedAppointments">[] = [];
  for (const id of ids) {
    const a = await ctx.db.get(id);
    if (!a || a.organizationId !== args.organizationId) fail("Agendamento não encontrado");
    const mine = a.createdBy !== undefined && a.createdBy === actor.member._id;
    if (!mine && !canEdit) fail("Agendamento não encontrado");
    // Pedido do cliente (IA, link, mensagem do humano) não some em silêncio: a ação certa é Recusar/Cancelar.
    // Marcação de OUTRO membro só se desfaz quando foi da equipe (app ou API).
    if (!mine && a.origin !== "staff" && a.origin !== "api") fail("Esse horário veio de um pedido do cliente ou da IA: use Recusar ou Cancelar.");
    docs.push(a);
  }
  const refusal = (reason: string): never => fail(reason);
  for (const a of docs) {
    const why = isFreshUndoable(a, now);
    if (why) refusal(why);
  }
  // Grupo: todos ou nenhum. Os irmãos ativos do mesmo início e grupo têm de ser exatamente os ids recebidos.
  const partyKeys = new Set(docs.map((a) => a.partyKey ?? ""));
  if (partyKeys.size > 1) refusal("Estes horários não são do mesmo grupo.");
  const [partyKey] = [...partyKeys];
  if (partyKey) {
    const siblings = await ctx.db
      .query("schedAppointments")
      .withIndex("by_organization_and_start", (q) => q.eq("organizationId", args.organizationId).eq("startTime", docs[0].startTime))
      .take(50);
    const group = siblings.filter((x) => x.partyKey === partyKey && isActiveStatus(x.status));
    if (group.length !== docs.length || group.some((x) => !ids.includes(x._id))) refusal("A marcação em grupo precisa ser desfeita inteira.");
  } else if (docs.length > 1) {
    refusal("Estes horários não são do mesmo grupo.");
  }
  // Remarcação: o antigo precisa continuar como ficou (encerrado por ESTA remarcação).
  const olds = new Map<Id<"schedAppointments">, { doc: Doc<"schedAppointments">; before: NonNullable<Awaited<ReturnType<typeof stateBeforeReschedule>>> }>();
  for (const a of docs) {
    if (!a.rescheduledFromId) continue;
    const old = await ctx.db.get(a.rescheduledFromId);
    if (!old || old.organizationId !== a.organizationId || old.status !== "rescheduled" || old.rescheduledToId !== a._id) {
      refusal("O horário anterior já não pode ser restaurado.");
    }
    const before = await stateBeforeReschedule(ctx, old!, a._id);
    if (!before) refusal("Não há registro do estado anterior do horário: recuse ou cancele pelo painel.");
    // A3e: proposta antiga VENCIDA não volta a `pending_approval` no passado (mesma recusa de `undoAppointmentStatusCore`).
    if (before!.status === "pending_approval" && old!.startTime < now) refusal("Esse horário já passou: a proposta anterior venceu e não pode voltar para a fila. Marque de novo.");
    olds.set(a._id, { doc: old!, before: before! });
  }

  // 1) Cancela as marcações novas e libera a vaga (antes de restaurar: o lugar antigo pode encostar no novo).
  for (const a of docs) {
    const snapshot = await snapshotAllocations(ctx, a._id);
    await ctx.db.patch(a._id, {
      status: "cancelled",
      cancelledAt: now,
      cancelledByClass: "system",
      cancelReason: UNDO_BOOKING_REASON,
      statusChangedAt: now,
      updatedAt: now,
      outcomePendingSince: undefined,
    });
    await releaseAllocations(ctx, a._id);
    await closeConflictsIfResolved(ctx, a._id, now, { actor, resolution: "undone" });
    const after = (await ctx.db.get(a._id))!;
    const label = appointmentLabel(after, tz);
    await recordAppointmentAudit(ctx, {
      appointment: after,
      action: "update",
      actor,
      severity: "medium",
      description: `Desfez a marcação ${label}`,
      before: { ...appointmentSnapshot(a), allocations: snapshot },
      after: { status: "cancelled" },
      metadata: { statusChange: true, outcome: "undone", undo: true, byClass: "system", lateCancel: false, ...(a.rescheduledFromId ? { restoredAppointmentId: a.rescheduledFromId } : {}) },
      now,
    });
    await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Marcação desfeita: ${label}`, actor, now });
    await emitAppointmentWebhook(ctx, { event: "appointment.undone", appointment: after, tz, previousAppointmentId: a.rescheduledFromId });
  }

  // 2) Restaura os antigos pela MESMA avaliação da troca de recurso (ativo, exceções, capacidade); impedimento =
  //    recusa e a transação inteira desfaz.
  const restoredIds: Id<"schedAppointments">[] = [];
  const restoredDocs: Doc<"schedAppointments">[] = [];
  for (const [newId, { doc: old, before }] of olds) {
    const undone = docs.find((d) => d._id === newId)!;
    const restored = await recreateAllocations(ctx, old, actor, now, undefined, "refuse");
    if (!restored.ok) {
      const code = restored.violations[0]?.code;
      refusal(
        code === "CAPACITY_EXCEEDED"
          ? "O horário anterior foi ocupado por outro agendamento."
          : code === "WRONG_ORG_OR_INACTIVE"
            ? "O horário anterior usa um recurso que não está mais disponível."
            : "O horário anterior não está mais livre (recurso fechado ou fora do expediente)."
      );
    }
    await ctx.db.patch(old._id, {
      status: before.status,
      rescheduledToId: undefined,
      resources: old.resources.map((r) => ({ ...r, allocated: true })),
      needsAttention: undefined,
      outcomePendingSince: before.outcomePendingSince,
      // O que a equipe registrou no horário novo antes de desfazer volta com o cliente: o sinal pago e a ligação com o contato.
      depositPaid: undone.depositPaid,
      ...(undone.contactId !== old.contactId ? { contactId: undone.contactId, contactName: undone.contactName } : {}),
      statusChangedAt: now,
      updatedAt: now,
    });
    const after = (await ctx.db.get(old._id))!;
    const label = appointmentLabel(after, tz);
    await recordAppointmentAudit(ctx, {
      appointment: after,
      action: "update",
      actor,
      severity: "medium",
      description: `Restaurou o horário ${label}`,
      before: { status: "rescheduled" },
      after: { status: before.status },
      metadata: { statusChange: true, outcome: "undone", undo: true, restoredFromId: newId },
      now,
    });
    await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Horário restaurado: ${label}`, actor, now });
    // O integrador recebe `appointment.undone` (o novo) e `appointment.restored` (o antigo voltou; `previousAppointmentId` = o desfeito).
    await emitAppointmentWebhook(ctx, { event: "appointment.restored", appointment: after, tz, previousAppointmentId: newId });
    restoredIds.push(old._id);
    restoredDocs.push(after);
  }
  // Reversão ao profissional: só a quem o ato original avisaria (ver `schedProfessionalNotify`).
  await notifyProfessionalsOfAct(ctx, { act: { kind: "undone", before: docs, after: restoredDocs }, actor, tz, now });
  return { undoneIds: docs.map((a) => a._id), restoredIds };
}

// ---------------------------------------------------------------------------
// Desfazer a criação automática pela mensagem do humano (C1)
// ---------------------------------------------------------------------------

const UNDO_HUMAN_CONFIRM_REASON = "Desfeito: não era uma confirmação";

/**
 * Desfaz o agendamento que o sistema criou sozinho a partir da confirmação do humano pelo WhatsApp. Via própria (não
 * é `undoBookingCore`: aqui a origem é `human_message` e a janela é de `UNDO_HUMAN_CONFIRM_WINDOW_MIN`, 24 h): quem
 * tem `agenda: edit`; só agendamento de origem `human_message` ainda `scheduled` e sem nenhuma mudança depois de
 * criado; cancela com classe `system` (nunca é cancelamento tardio), libera a vaga, fecha a linha de conflito (se a
 * criação foi para a fila), não manda nada ao cliente e emite `appointment.undone` (não `appointment.cancelled`: quem
 * integra já recebeu `created`). A auditoria leva `metadata.outcome:"undone"` e `undo:true` (o "Desfazer" genérico
 * não reinstala o que foi desfeito). Quem chama marca a interpretação como `undone`.
 */
export async function undoHumanConfirmBookingCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; appointmentId: Id<"schedAppointments">; actor: SchedActor; now?: number }
): Promise<{ appointmentId: Id<"schedAppointments">; kind: "created" | "approved"; sourceMessageId?: Id<"messages"> }> {
  const now = args.now ?? Date.now();
  const { actor } = args;
  // Só a equipe desfaz, com uma exceção: o próprio sistema desfaz a SUA criação quando o humano corrige a mensagem logo depois
  // ("Confirmado terça 10h", "ops, terça 14h"); ator `system`/`human_message` (as mesmas travas: criação desta via intocada, ou aprovação desta via).
  const selfCorrection = actor.type === "system" && actor.via === "human_message";
  if (actor.type === "human") {
    const permissions = resolvePermissions(actor.member.role as Role, actor.member.permissions as Permissions | undefined);
    if (!hasPermission(permissions, "agenda", "edit")) fail("Permissão insuficiente");
  } else if (!selfCorrection) {
    fail("Só a equipe desfaz uma marcação.");
  }
  const org = assertOrgModule(await ctx.db.get(args.organizationId));
  const tz = orgTimezone(org);
  const a = await ctx.db.get(args.appointmentId);
  if (!a || a.organizationId !== args.organizationId) fail("Agendamento não encontrado");
  const appt = a!;
  if (appt.origin !== "human_message") return await undoHumanApprovalCore(ctx, { appt, actor, tz, now });
  if (!appt.sourceMessageId) fail("Só o horário marcado ou aprovado a partir de uma confirmação no WhatsApp se desfaz aqui.");
  if (now - appt.createdAt > UNDO_HUMAN_CONFIRM_WINDOW_MIN * MINUTE_MS) fail("A marcação foi feita há mais de 24 horas: use Cancelar.");
  const untouched = appt.statusChangedAt <= appt.createdAt && appt.approvedAt === undefined && appt.clientConfirmedAt === undefined;
  if (appt.status !== "scheduled" || !untouched) fail("O horário já mudou de situação: use Cancelar.");
  // O sistema só desfaz o que NINGUÉM ajustou (troca de sala/profissional, serviço ou horário mexem em `updatedAt`).
  if (selfCorrection && appt.updatedAt > appt.createdAt) fail("A equipe já ajustou este horário: o sistema não o desfaz.");

  const snapshot = await snapshotAllocations(ctx, appt._id);
  await ctx.db.patch(appt._id, {
    status: "cancelled",
    cancelledAt: now,
    cancelledByClass: "system",
    cancelReason: UNDO_HUMAN_CONFIRM_REASON,
    statusChangedAt: now,
    updatedAt: now,
    outcomePendingSince: undefined,
  });
  await releaseAllocations(ctx, appt._id);
  await closeConflictsIfResolved(ctx, appt._id, now, { actor, resolution: "undone" });
  const after = (await ctx.db.get(appt._id))!;
  const label = appointmentLabel(after, tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor,
    severity: "medium",
    description: `Desfez a marcação feita por uma confirmação no WhatsApp ${label}`,
    before: { ...appointmentSnapshot(appt), allocations: snapshot },
    after: { status: "cancelled" },
    metadata: { statusChange: true, outcome: "undone", undo: true, byClass: "system", lateCancel: false, messageId: appt.sourceMessageId },
    now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Marcação desfeita: ${label}`, actor, now });
  await emitAppointmentWebhook(ctx, { event: "appointment.undone", appointment: after, tz });
  // A etapa do funil que ESTA marcação deu ao lead volta (só se o lead ainda está nela).
  await restoreStageAfterUndo(ctx, { appointment: after, actor, now });
  return { appointmentId: appt._id, kind: "created", sourceMessageId: appt.sourceMessageId };
}

/**
 * Desfaz a APROVAÇÃO feita pelo sistema a partir da confirmação do humano (pendente da IA ou do link que virou
 * `scheduled`): volta a `pending_approval`, sem cancelar nem avisar o cliente. Só vale se a última mudança de status
 * foi essa aprovação (auditoria com `metadata.via:"human_message"`), dentro de 24 h e sem outra mudança depois.
 * Webhook: `appointment.undone` (o agendamento volta a aguardar aprovação; não é cancelamento).
 */
async function undoHumanApprovalCore(
  ctx: MutationCtx,
  args: { appt: Doc<"schedAppointments">; actor: SchedActor; tz: string; now: number }
): Promise<{ appointmentId: Id<"schedAppointments">; kind: "approved" }> {
  const { appt, actor, tz, now } = args;
  if (appt.approvedAt === undefined) fail("Só o horário marcado ou aprovado a partir de uma confirmação no WhatsApp se desfaz aqui.");
  if (now - appt.approvedAt > UNDO_HUMAN_CONFIRM_WINDOW_MIN * MINUTE_MS) fail("A aprovação foi feita há mais de 24 horas: use Cancelar.");
  const untouched = appt.status === "scheduled" && appt.approvedAt !== undefined && appt.approvedBy === undefined && appt.statusChangedAt === appt.approvedAt && appt.clientConfirmedAt === undefined;
  if (!untouched) fail("Só o horário marcado ou aprovado a partir de uma confirmação no WhatsApp se desfaz aqui.");
  const logs = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", appt._id))
    .order("desc")
    .take(UNDO_AUDIT_SCAN);
  const last = logs.find((l) => l.organizationId === appt.organizationId && l.metadata?.statusChange === true);
  if (!last || last.metadata?.via !== "human_message" || last.metadata?.undo === true || last.changes?.after?.status !== "scheduled" || last.changes?.before?.status !== "pending_approval") {
    fail("Só o horário marcado ou aprovado a partir de uma confirmação no WhatsApp se desfaz aqui.");
  }
  await ctx.db.patch(appt._id, { status: "pending_approval", approvedAt: undefined, statusChangedAt: now, updatedAt: now });
  const after = (await ctx.db.get(appt._id))!;
  const label = appointmentLabel(after, tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor,
    severity: "medium",
    description: `Desfez a aprovação ${label}`,
    before: { status: "scheduled" },
    after: { status: "pending_approval" },
    metadata: { statusChange: true, outcome: "undone", undo: true, byClass: "system" },
    now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Aprovação desfeita: ${label}`, actor, now });
  await emitAppointmentWebhook(ctx, { event: "appointment.undone", appointment: after, tz });
  // O horário que o profissional via como marcado volta a aguardar a equipe: saiu da agenda dele.
  await notifyProfessionalsOfAct(ctx, { act: { kind: "unapproved", before: [appt] }, actor, tz, now });
  await restoreStageAfterUndo(ctx, { appointment: after, actor, now });
  return { appointmentId: appt._id, kind: "approved" };
}

// ---------------------------------------------------------------------------
// Status (aprovar, confirmar, check-in, concluir, falta)
// ---------------------------------------------------------------------------

type StatusTarget = "scheduled" | "confirmed" | "checked_in" | "completed" | "no_show";

const STATUS_EVENT: Partial<Record<StatusTarget, AppointmentWebhookEvent>> = {
  scheduled: "appointment.approved",
  confirmed: "appointment.confirmed",
  completed: "appointment.completed",
  no_show: "appointment.no_show",
};

const STATUS_WORD: Record<StatusTarget, string> = {
  scheduled: "Aprovou",
  confirmed: "Confirmou",
  checked_in: "Registrou a chegada de",
  completed: "Concluiu",
  no_show: "Registrou a falta de",
};

const PROPOSAL_STALE = "Esta proposta não vale mais: o horário original já mudou. Recuse a proposta e marque de novo.";
const PROPOSAL_EXPIRED = "Esta proposta venceu: o horário proposto já passou. Recuse a proposta e marque de novo.";
const PROPOSAL_HOLD_EXPIRED = "Esta proposta venceu sem resposta e o horário foi liberado. Recuse a proposta e marque de novo.";

/**
 * Antes de aprovar uma proposta de remarcação: o horário proposto ainda é futuro e o agendamento
 * original ainda pode ser encerrado (ativo, não iniciado). Senão RECUSA (a proposta segue pendente
 * para a equipe recusar) em vez de deixar dois agendamentos ativos sobrepostos.
 */
async function assertProposalApprovable(ctx: MutationCtx, proposal: Doc<"schedAppointments">, now: number): Promise<Doc<"schedAppointments">> {
  if (proposal.startTime < now) fail(PROPOSAL_EXPIRED);
  const old = proposal.rescheduleOfId ? await ctx.db.get(proposal.rescheduleOfId) : null;
  const endable = old && old.organizationId === proposal.organizationId && (old.status === "scheduled" || old.status === "confirmed" || old.status === "pending_approval");
  if (!old || !endable || old.startTime <= now) fail(PROPOSAL_STALE);
  return old;
}

/** Proposta de remarcação aprovada: o antigo termina como `rescheduled` na mesma mutation (com os efeitos do §3.8). */
async function endSupersededAppointment(
  ctx: MutationCtx,
  proposal: Doc<"schedAppointments">,
  old: Doc<"schedAppointments">,
  actor: SchedActor,
  tz: string,
  now: number
): Promise<void> {
  await ctx.db.patch(old._id, { status: "rescheduled", rescheduledToId: proposal._id, outcomePendingSince: undefined, statusChangedAt: now, updatedAt: now });
  await releaseAllocations(ctx, old._id);
  await closeConflictsIfResolved(ctx, old._id, now, { actor, resolution: "rescheduled" });
  await ctx.db.patch(proposal._id, { ...(old.depositPaid && !proposal.depositPaid ? { depositPaid: old.depositPaid } : {}), rescheduledFromId: old._id, icalUid: old.icalUid ?? `${old._id}@hnbcrm`, icalSequence: (old.icalSequence ?? 0) + 1 });
  await recordAppointmentAudit(ctx, {
    appointment: { ...old, status: "rescheduled" },
    action: "update",
    actor,
    severity: "medium",
    description: `Remarcou o horário ${appointmentLabel(old, tz)}`,
    before: { status: old.status },
    after: { status: "rescheduled" },
    metadata: { statusChange: true, rescheduledToId: proposal._id },
    now,
  });
  const next = (await ctx.db.get(proposal._id))!;
  await recordAppointmentActivity(ctx, {
    appointment: next,
    type: "appointment_changed",
    content: `Horário remarcado: ${appointmentLabel(old, tz)} para ${appointmentLabel(next, tz)}`,
    actor,
    now,
  });
  await emitAppointmentWebhook(ctx, { event: "appointment.rescheduled", appointment: next, tz, previousAppointmentId: old._id });
}

export async function setAppointmentStatusCore(
  ctx: MutationCtx,
  args: { appointment: Doc<"schedAppointments">; actor: SchedActor; to: StatusTarget; now?: number; /** Interno: cascata do grupo. */ viaParty?: boolean }
): Promise<void> {
  const now = args.now ?? Date.now();
  const a = await loadAppointment(ctx, args.appointment, args.actor);
  // Aprovar (`scheduled`) um membro de grupo pendente aprova o grupo todo; qualquer outro destino vale só para o membro.
  const partySiblings = args.viaParty || args.to !== "scheduled" ? [] : await pendingPartySiblings(ctx, a);
  const check = checkTransition(a.status, args.to, actorClassOf(args.actor), now, a.startTime);
  if (!check.ok) return statusError(check.reason);
  // A3e: proposta comum (não só a de remarcação) vencida não é aprovada: o horário já passou (a equipe recusa/cancela).
  if (args.to === "scheduled" && a.status === "pending_approval" && a.startTime < now) fail(PROPOSAL_EXPIRED);
  // Vencida pelo prazo (horário ainda no futuro): a vaga já foi solta e pode ter sido reaproveitada; aprovar não a recupera.
  if (args.to === "scheduled" && isExpiredProposalRow(a)) fail(PROPOSAL_HOLD_EXPIRED);
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const tz = orgTimezone(org);
  const memberId = actorMemberId(args.actor);
  // Invariante "ativo sem alocação => conflito aberto": quem está sem sala/profissional (fila de conflitos) não é aprovado
  // por cima do conflito; a equipe resolve primeiro (trocar recurso, remarcar, cancelar ou marcar como resolvido).
  // Exceção: o operador já resolveu "por fora" (marca `no_resource`): aprova e segue "sem sala/profissional definido".
  if (args.to === "scheduled" && a.resources.some((r) => !r.allocated) && a.needsAttention?.code !== "no_resource") {
    fail("Resolva o conflito de sala/profissional antes de aprovar este agendamento.");
  }
  const superseded = args.to === "scheduled" && a.rescheduleOfId ? await assertProposalApprovable(ctx, a, now) : null;
  const releasing = allocationEffect(a.status, args.to) === "delete";
  const allocations = releasing ? await snapshotAllocations(ctx, a._id) : undefined;
  const stamps: Record<string, unknown> = {};
  if (args.to === "scheduled") {
    stamps.approvedAt = now;
    if (memberId) stamps.approvedBy = memberId;
  }
  if (args.to === "confirmed") stamps.clientConfirmedAt = now;
  if (args.to === "checked_in") stamps.checkedInAt = now;
  if (args.to === "completed") stamps.completedAt = now;
  if (args.to === "no_show") stamps.noShowAt = now;
  await ctx.db.patch(a._id, {
    ...stamps,
    status: args.to,
    ...(args.to === "completed" || args.to === "no_show" ? { outcomePendingSince: undefined } : {}),
    statusChangedAt: now,
    updatedAt: now,
  });
  if (releasing) await releaseAllocations(ctx, a._id);
  if (args.to === "scheduled") {
    if (superseded) await endSupersededAppointment(ctx, a, superseded, args.actor, tz, now);
  }
  // Aprovar (com o recurso resolvido) e falta (sai da agenda) encerram a fila; confirmar/check-in não mexem nela.
  await closeConflictsIfResolved(ctx, a._id, now, { actor: args.actor, resolution: args.to === "scheduled" ? "approved" : args.to === "no_show" ? "no_show" : "status" });
  const after = (await ctx.db.get(a._id))!;
  const label = appointmentLabel(after, tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor: args.actor,
    severity: args.to === "no_show" ? "medium" : "low",
    description: `${STATUS_WORD[args.to]} ${label}`,
    before: { status: a.status, ...(allocations ? { allocations } : {}) },
    after: { status: args.to },
    metadata: { statusChange: true },
    now,
  });
  await recordAppointmentActivity(ctx, {
    appointment: after,
    type: args.to === "completed" ? "appointment_completed" : "appointment_changed",
    content: `${STATUS_WORD[args.to]} o horário: ${label}`,
    actor: args.actor,
    now,
  });
  const event = STATUS_EVENT[args.to];
  if (event) await emitAppointmentWebhook(ctx, { event, appointment: after, tz });
  const settings = await loadSettings(ctx, a.organizationId);
  const stageId =
    args.to === "scheduled" ? settings.funnel.onScheduledStageId : args.to === "completed" ? settings.funnel.onCompletedStageId : args.to === "no_show" ? settings.funnel.onNoShowStageId : undefined;
  await applyFunnel(ctx, after, stageId, args.actor, now);
  // Aprovar o pedido conta como "marcado" (ou "remarcado", se era proposta de remarcação) para o profissional.
  if (args.to === "scheduled" && a.status === "pending_approval" && !args.viaParty) {
    await notifyProfessionalsOfAct(ctx, {
      act: superseded
        ? { kind: "rescheduled", before: [superseded], after: [after] }
        : { kind: "booked", after: [after, ...partySiblings.map((x) => ({ ...x, status: "scheduled" as const }))] },
      actor: args.actor,
      tz,
      now,
    });
  }
  for (const sib of partySiblings) await setAppointmentStatusCore(ctx, { ...args, appointment: sib, viaParty: true });
}

// ---------------------------------------------------------------------------
// Pendência "sem desfecho" (job horário, A4)
// ---------------------------------------------------------------------------

/**
 * Marca `outcomePendingSince` num agendamento que já devia ter acontecido e segue sem desfecho. É a
 * ÚNICA escrita do job `schedulingJobs`: um patch de um campo. NUNCA muda `status`, não toca em
 * alocação, não escreve auditoria/atividade/webhook (é um derivado de leitura, não um ato) e não
 * avisa o cliente. Relê o documento (o job pode ter lido a linha numa página anterior) e confere
 * tudo de novo: org, status em espera de desfecho, `endTime` além da folga e ainda sem marca.
 * Idempotente: já marcado = `false`, sem regravar. Quem limpa a marca são os atos de desfecho
 * (concluir, falta, cancelar, remarcar) neste mesmo arquivo.
 */
export async function markOutcomePendingCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; appointmentId: Id<"schedAppointments">; graceMs: number; now: number }
): Promise<boolean> {
  const a = await ctx.db.get(args.appointmentId);
  if (!a || a.organizationId !== args.organizationId) return false;
  if (!(AWAITING_OUTCOME_STATUSES as readonly SchedStatus[]).includes(a.status)) return false;
  if (a.outcomePendingSince !== undefined) return false;
  if (a.endTime > args.now - Math.max(0, args.graceMs)) return false;
  await ctx.db.patch(a._id, { outcomePendingSince: args.now });
  return true;
}

/** Marca de atenção da proposta que venceu sem decisão (`needsAttention.code`); a fila mostra "vencida". */
export const PROPOSAL_EXPIRED_CODE = "proposal_expired";

/** Motivo do vencimento (auditoria `metadata.expiredReason`): o horário passou, ou o prazo `approval.holdHours` esgotou. */
export type ProposalExpiredReason = "start_passed" | "hold_expired" | "no_receipt";

/**
 * O prazo do sinal deste pedido esgotou sem comprovante? Só enquanto ninguém da equipe decidiu nada: recusar e desfazer devolve o pedido a
 * `pending_approval` (muda `statusChangedAt`) e daí em diante ele é da equipe, não do prazo.
 */
export function isDepositOverdue(a: Pick<Doc<"schedAppointments">, "status" | "deposit" | "depositPaid" | "createdAt" | "statusChangedAt" | "needsAttention">, now: number): boolean {
  return isDepositOpen(a) && a.deposit!.dueAt <= now;
}

/** Ainda aceita comprovante: pedido vivo sem nenhum. Mais largo que `isDepositOpen`: vale também depois de recusar e desfazer (a equipe é avisada). */
export function acceptsDepositReceipt(a: Pick<Doc<"schedAppointments">, "status" | "deposit" | "depositPaid" | "needsAttention">): boolean {
  return a.status === "pending_approval" && a.deposit !== undefined && a.deposit.receiptAt === undefined && a.depositPaid === undefined && a.needsAttention?.code !== PROPOSAL_EXPIRED_CODE;
}

/** O prazo GERAL (`approval.holdHours`) não solta pedido com comprovante a conferir nem dentro do prazo do sinal (em grupo, o da pessoa principal). */
async function depositKeepsHold(ctx: MutationCtx, a: Doc<"schedAppointments">, now: number): Promise<boolean> {
  const rows = a.deposit ? [a] : (await pendingPartySiblings(ctx, a)).filter((x) => x.deposit);
  return rows.some((x) => x.deposit!.receiptAt !== undefined || x.depositPaid !== undefined || (isDepositOpen(x) && x.deposit!.dueAt > now));
}

/** Pedido vivo que ainda espera o comprovante do sinal. */
export function isDepositOpen(a: Pick<Doc<"schedAppointments">, "status" | "deposit" | "depositPaid" | "createdAt" | "statusChangedAt" | "needsAttention">): boolean {
  return a.status === "pending_approval" && a.deposit !== undefined && a.deposit.receiptAt === undefined && a.depositPaid === undefined && a.statusChangedAt <= a.createdAt && a.needsAttention?.code !== PROPOSAL_EXPIRED_CODE;
}

/** Carimbos do sinal (lembrete enviado, comprovante recebido): a única escrita deles fora da criação e do vencimento. */
export async function patchDepositCore(
  ctx: MutationCtx,
  a: Doc<"schedAppointments">,
  fields: Partial<Pick<NonNullable<Doc<"schedAppointments">["deposit"]>, "remindedAt" | "receiptAt" | "receiptMessageId" | "lateReceiptAt" | "lateReceiptMessageId">>,
  now: number
): Promise<void> {
  if (!a.deposit) return;
  await ctx.db.patch(a._id, { deposit: { ...a.deposit, ...fields }, updatedAt: now });
}

/** Valida o valor do sinal pago; `undefined`/`null` = sem sinal. */
export function depositPaidOf(cents: number | null | undefined, by: Id<"teamMembers"> | undefined, now: number): NonNullable<Doc<"schedAppointments">["depositPaid"]> | undefined {
  if (cents === undefined || cents === null) return undefined;
  if (!Number.isInteger(cents) || cents < 1 || cents > DEPOSIT_PAID_CENTS_MAX) fail("O valor do sinal precisa ser maior que zero e de até R$ 100.000,00.");
  return compact({ cents, at: now, by });
}

/**
 * Pessoa PRINCIPAL do grupo a partir das linhas do `partyKey` em ordem de criação (a do índice): a primeira criada, seguindo as remarcações dela.
 * É só nela que o contato e o sinal moram: quem lê o grupo trata "tem contato" como titular (avisos, exclusão do contato).
 */
export function partyPrincipal(rows: readonly Doc<"schedAppointments">[]): Doc<"schedAppointments"> | undefined {
  let main: Doc<"schedAppointments"> | undefined = rows[0];
  for (let i = 0; main?.status === "rescheduled" && i < rows.length; i++) {
    const nextId: Id<"schedAppointments"> | undefined = main.rescheduledToId;
    const next: Doc<"schedAppointments"> | undefined = rows.find((r) => r._id === nextId);
    if (!next) break;
    main = next;
  }
  return main;
}

/** Linha do grupo que guarda o sinal pago: a do pedido com prazo, senão a principal (se ainda vale), senão a própria. */
export function depositRowOf(a: Doc<"schedAppointments">, rows: readonly Doc<"schedAppointments">[]): Doc<"schedAppointments"> {
  const live = (r: Doc<"schedAppointments"> | undefined) => r !== undefined && r.status !== "rescheduled" && r.status !== "cancelled";
  const main = partyPrincipal(rows);
  return rows.find((r) => r.deposit !== undefined && live(r)) ?? (main && live(main) ? main : a);
}

/** Linhas do grupo em ordem de criação; `[a]` sem grupo. */
export async function readPartyRows(ctx: { db: QueryCtx["db"] }, a: Doc<"schedAppointments">): Promise<Doc<"schedAppointments">[]> {
  const partyKey = a.partyKey;
  if (partyKey === undefined) return [a];
  return await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_partyKey", (q) => q.eq("organizationId", a.organizationId).eq("partyKey", partyKey))
    .take(PARTY_SCAN_MAX);
}

/** A equipe registra, corrige ou tira (`null`) o sinal pago (em grupo, um só, na linha de `depositRowOf`). Não muda status, vaga nem avisa ninguém. */
export async function setDepositPaidCore(ctx: MutationCtx, args: { appointment: Doc<"schedAppointments">; actor: SchedActor; cents: number | null; now: number }): Promise<void> {
  const { actor, now } = args;
  const a = depositRowOf(args.appointment, await readPartyRows(ctx, args.appointment));
  if (a.status === "rescheduled") fail("Esse horário foi remarcado: registre o sinal no horário novo.");
  const next = depositPaidOf(args.cents, actorMemberId(actor), now);
  if ((a.depositPaid?.cents ?? null) === (next?.cents ?? null)) return;
  await ctx.db.patch(a._id, { depositPaid: next, updatedAt: now });
  await recordAppointmentAudit(ctx, {
    appointment: a, action: "update", actor, severity: "medium",
    description: next ? "Registrou o sinal pago do agendamento" : "Tirou o sinal pago do agendamento",
    before: { depositPaidCents: a.depositPaid?.cents }, after: { depositPaidCents: next?.cents },
    metadata: { statusChange: false }, now,
  });
}

/**
 * Liga ao contato um horário marcado só pelo nome (ou desliga: `contact: null`, só o que foi ligado assim: `guestName` guarda o nome digitado).
 * Não muda status nem vaga e não avisa ninguém. Devolve se o contato já tinha outro horário que se cruza com este.
 */
export async function linkAppointmentContactCore(
  ctx: MutationCtx,
  args: { appointment: Doc<"schedAppointments">; contact: Doc<"contacts"> | null; actor: SchedActor; now: number }
): Promise<{ overlaps: boolean }> {
  const { appointment: a, contact, actor, now } = args;
  if (a.status === "rescheduled" || a.status === "cancelled") fail("Esse horário não vale mais.");
  if (contact === null) {
    if (a.contactId === undefined) return { overlaps: false };
    if (a.guestName === undefined || a.leadId !== undefined || a.conversationId !== undefined) fail("Esse horário foi marcado para o contato; não dá para desligar.");
    await ctx.db.patch(a._id, { contactId: undefined, contactName: undefined, updatedAt: now });
  } else {
    if (contact.organizationId !== a.organizationId) fail("Contato não encontrado");
    if (a.contactId === contact._id) return { overlaps: false };
    if (a.contactId !== undefined || a.leadId !== undefined) fail("Esse horário já está ligado a um contato.");
    if (a.partyKey !== undefined && partyPrincipal(await readPartyRows(ctx, a))?._id !== a._id) fail("Em grupo, só a pessoa principal pode ser ligada a um contato.");
    await ctx.db.patch(a._id, { contactId: contact._id, contactName: contactDisplayName(contact) ?? a.guestName, updatedAt: now });
  }
  await recordAppointmentAudit(ctx, {
    appointment: a, action: "update", actor, severity: "medium",
    description: contact ? "Ligou o agendamento ao contato" : "Desligou o agendamento do contato",
    before: { contactId: a.contactId }, after: { contactId: contact?._id },
    metadata: { statusChange: false }, now,
  });
  if (!contact) return { overlaps: false };
  const near = await ctx.db
    .query("schedAppointments")
    .withIndex("by_contact_and_start", (q) => q.eq("contactId", contact._id).gt("startTime", a.startTime - MAX_BLOCK_MIN * MINUTE_MS).lt("startTime", a.endTime))
    .take(50);
  return { overlaps: near.some((x) => x._id !== a._id && x.endTime > a.startTime && isActiveStatus(x.status) && !isExpiredProposalRow(x)) };
}

/**
 * Desde quando o prazo do pedido conta: a criação ou a última mudança de status (o Desfazer da aprovação a devolve a
 * `pending_approval` e reinicia o prazo; `statusChangedAt` nasce igual a `createdAt`), nunca antes de o prazo ser LIGADO
 * (`approval.holdFrom`): ligar o prazo não vence em massa os pedidos que já aguardavam. Conta ÚNICA, usada pelo job (pré-filtro)
 * e pelo núcleo `expireProposalCore`; as leituras (`isExpiredProposalRow`) só olham a marca que o núcleo grava.
 */
export function proposalHoldSince(a: Pick<Doc<"schedAppointments">, "createdAt" | "statusChangedAt">, holdFrom?: number): number {
  return Math.max(a.createdAt, a.statusChangedAt, holdFrom ?? 0);
}

/**
 * Job (diário e, com prazo, horário): proposta `pending_approval` cujo horário JÁ PASSOU vence; com `holdMs` (prazo
 * `approval.holdHours`) vence também a que esperou `holdMs` desde `proposalHoldSince`, mesmo com o horário no futuro. NÃO cancela e não muda o status (a equipe
 * recusa/cancela): grava a marca `needsAttention: proposal_expired`, solta a alocação (o horário passou: não segura
 * mais capacidade) e registra auditoria + atividade + webhook `appointment.needs_attention`. Sem alocação o
 * invariante se sustenta pela marca (o verificador aceita `proposal_expired` ao lado de conflito aberto e `no_resource`).
 * Idempotente: já marcada devolve `false`.
 */
export async function expireProposalCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; appointmentId: Id<"schedAppointments">; now: number; holdMs?: number; holdFrom?: number; /** Prazo do sinal esgotado (conferido aqui de novo). */ noReceipt?: boolean; /** Interno: cascata do grupo. */ viaParty?: boolean }
): Promise<boolean> {
  const a = await ctx.db.get(args.appointmentId);
  if (!a || a.organizationId !== args.organizationId) return false;
  if (a.status !== "pending_approval" || a.needsAttention?.code === PROPOSAL_EXPIRED_CODE) return false;
  const startPassed = a.startTime < args.now;
  // Tudo é relido aqui (o job pode ter lido a linha numa página anterior): sem prazo, ou prazo ainda não esgotado, nada vence antes do horário.
  const noReceipt = args.noReceipt === true && (args.viaParty === true || isDepositOverdue(a, args.now));
  if (!startPassed && !noReceipt && !(args.holdMs !== undefined && proposalHoldSince(a, args.holdFrom) + args.holdMs <= args.now)) return false;
  if (!startPassed && !noReceipt && args.viaParty !== true && (await depositKeepsHold(ctx, a, args.now))) return false;
  const reason: ProposalExpiredReason = startPassed ? "start_passed" : noReceipt ? "no_receipt" : "hold_expired";
  await releaseAllocations(ctx, a._id);
  await ctx.db.patch(a._id, {
    resources: a.resources.map((r) => ({ ...r, allocated: false })),
    needsAttention: { code: PROPOSAL_EXPIRED_CODE, at: args.now },
    // Qualquer que seja o motivo: comprovante que chegar depois ainda chama a equipe (`isLateCandidate`).
    ...(a.deposit && a.deposit.receiptAt === undefined ? { deposit: { ...a.deposit, expiredAt: args.now } } : {}),
    updatedAt: args.now,
  });
  const after = (await ctx.db.get(a._id))!;
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const tz = orgTimezone(org);
  const label = appointmentLabel(after, tz);
  const actor: SchedActor = { type: "system", via: "job" };
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor,
    severity: "low",
    description:
      reason === "no_receipt"
        ? `Proposta ${label} venceu sem o comprovante do sinal, vaga liberada (recuse ou marque de novo)`
        : reason === "hold_expired"
        ? `Proposta ${label} venceu sem decisão: prazo de resposta esgotado, vaga liberada (recuse ou cancele)`
        : `Proposta ${label} venceu sem decisão: horário passou, vaga liberada (recuse ou cancele)`,
    before: appointmentSnapshot(a),
    after: appointmentSnapshot(after),
    metadata: { statusChange: false, proposalExpired: true, expiredReason: reason, ...(reason === "hold_expired" && args.holdMs !== undefined ? { holdHours: Math.round(args.holdMs / 3_600_000) } : {}) },
    now: args.now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Proposta vencida: ${label}`, actor, now: args.now });
  await emitAppointmentWebhook(ctx, { event: "appointment.needs_attention", appointment: after, tz });
  // Grupo: a proposta vence para o grupo inteiro (os irmãos ainda não marcados; idempotente).
  // O irmão vence junto mesmo que o prazo dele (um instante depois) ainda não tenha esgotado: `holdMs: 0`.
  for (const sib of await pendingPartySiblings(ctx, a)) await expireProposalCore(ctx, { ...args, holdMs: 0, viaParty: true, appointmentId: sib._id });
  return true;
}

// ---------------------------------------------------------------------------
// Desfazer (pela auditoria)
// ---------------------------------------------------------------------------

const CLEAR_ON_UNDO: Record<string, Array<keyof Doc<"schedAppointments">>> = {
  confirmed: ["clientConfirmedAt"],
  checked_in: ["checkedInAt"],
  completed: ["completedAt"],
  no_show: ["noShowAt"],
  cancelled: ["cancelledAt", "cancelledByClass", "cancelledFromStatus", "cancelReason", "lateCancel"],
};
const RANK: Partial<Record<SchedStatus, number>> = { scheduled: 1, confirmed: 2, checked_in: 3, completed: 4 };

/** Último estado anterior gravado pela auditoria de status (ignora os próprios desfazeres), com o retrato das alocações. */
async function previousStatusFromAudit(
  ctx: MutationCtx,
  a: Doc<"schedAppointments">
): Promise<{ status: SchedStatus; allocations?: AllocationSnapshot[]; reasonCode?: string } | null> {
  const logs = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", a._id))
    .order("desc")
    .take(UNDO_AUDIT_SCAN);
  for (const log of logs) {
    if (log.organizationId !== a.organizationId || log.metadata?.statusChange !== true || log.metadata?.undo === true) continue;
    if (log.changes?.after?.status !== a.status) continue;
    const before = log.changes?.before;
    if (typeof before?.status !== "string") return null;
    const allocations = Array.isArray(before.allocations) ? (before.allocations as AllocationSnapshot[]) : undefined;
    const reasonCode = typeof log.metadata?.reasonCode === "string" ? log.metadata.reasonCode : undefined;
    return { status: before.status as SchedStatus, allocations, ...(reasonCode !== undefined ? { reasonCode } : {}) };
  }
  return null;
}

/**
 * Leitura PURA para a prévia do Desfazer (Copiloto, E1): para que situação o agendamento voltaria, ou `null` se não
 * há o que desfazer. Não grava nada; o desfazer de verdade é `undoAppointmentStatusCore` (que revalida tudo).
 */
export async function peekUndoTargetCore(
  ctx: MutationCtx,
  appointment: Doc<"schedAppointments">,
  actor: SchedActor
): Promise<SchedStatus | null> {
  const a = await loadAppointment(ctx, appointment, actor);
  const previous = await previousStatusFromAudit(ctx, a);
  if (!previous || previous.reasonCode === CONTACT_DELETED_CODE || !canUndo(a.status, previous.status, actorClassOf(actor))) return null;
  return previous.status;
}

/** A vaga voltou: o pedido deixa de estar "liberado sem comprovante", e o que tinha chegado atrasado passa a ser o comprovante dele. */
function revivedDeposit(d: NonNullable<Doc<"schedAppointments">["deposit"]>): NonNullable<Doc<"schedAppointments">["deposit"]> {
  const { expiredAt: _expired, lateReceiptAt, lateReceiptMessageId, ...rest } = d;
  return compact({ ...rest, receiptAt: rest.receiptAt ?? lateReceiptAt, receiptMessageId: rest.receiptMessageId ?? lateReceiptMessageId });
}

export async function undoAppointmentStatusCore(
  ctx: MutationCtx,
  args: { appointment: Doc<"schedAppointments">; actor: SchedActor; now?: number }
): Promise<{ ok: true; restoredTo: SchedStatus } | BookFailure> {
  const now = args.now ?? Date.now();
  const a = await loadAppointment(ctx, args.appointment, args.actor);
  const previous = await previousStatusFromAudit(ctx, a);
  const target = previous?.status;
  if (!previous || !target || !canUndo(a.status, target, actorClassOf(args.actor))) fail("Não há o que desfazer neste agendamento.");
  // O cliente foi excluído: reativar deixaria um horário ativo sem cliente segurando a vaga (o motivo do cancelamento).
  if (previous.reasonCode === CONTACT_DELETED_CODE) fail("Este horário foi cancelado porque o cliente foi excluído: não dá para desfazer. Marque um novo horário se precisar.");
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const tz = orgTimezone(org);
  let skipped: RestoreSkip[] = [];
  // A3e: recusa de proposta VENCIDA não se desfaz: voltaria `pending_approval` com a vaga segurada no passado.
  if (target === "pending_approval" && a.startTime < now) fail("Esse horário já passou: a proposta venceu e não pode voltar para a fila. Marque de novo.");
  if (allocationEffect(a.status, target) === "recreate") {
    const restored = await recreateAllocations(ctx, a, args.actor, now, previous.allocations, "conflict");
    if (!restored.ok) return restored;
    skipped = restored.skipped;
  }
  const clear: Record<string, undefined> = {};
  for (const f of CLEAR_ON_UNDO[a.status] ?? []) clear[f] = undefined;
  const targetRank = RANK[target];
  const currentRank = RANK[a.status];
  if (targetRank !== undefined && currentRank !== undefined) {
    // Estados intermediários que o desfazer atravessa também perdem o carimbo.
    for (const mid of ["confirmed", "checked_in"] as const) {
      const r = RANK[mid]!;
      if (r > targetRank && r < currentRank) for (const f of CLEAR_ON_UNDO[mid]) clear[f] = undefined;
    }
  }
  const recreated = allocationEffect(a.status, target) === "recreate";
  await ctx.db.patch(a._id, {
    ...clear,
    ...(recreated ? { resources: a.resources.map((r) => ({ ...r, allocated: true })), needsAttention: undefined, ...(a.deposit?.expiredAt !== undefined ? { deposit: revivedDeposit(a.deposit) } : {}) } : {}),
    status: target,
    statusChangedAt: now,
    updatedAt: now,
  });
  // Recurso que não pôde voltar (fechado, bloqueado, fora do expediente): fica sem alocação e COM conflito aberto.
  await markRestoreSkipped(ctx, a._id, skipped, now);
  if (recreated) await closeConflictsIfResolved(ctx, a._id, now, { actor: args.actor, resolution: "restored" });
  const after = (await ctx.db.get(a._id))!;
  if (skipped.length > 0) await emitAppointmentWebhook(ctx, { event: "appointment.needs_attention", appointment: after, tz });
  const label = appointmentLabel(after, tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor: args.actor,
    severity: "medium",
    description: `Desfez a mudança de status de ${label}`,
    before: { status: a.status },
    after: { status: target },
    metadata: { statusChange: true, undo: true },
    now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Mudança desfeita: ${label}`, actor: args.actor, now });
  // Cancelamento desfeito (vaga recriada, destino ativo) = o horário voltou.
  // (Ativo que volta a pendente não existe por aqui: `canUndo` recusa; a aprovação feita pelo sistema se desfaz em `undoHumanApprovalCore`.)
  if (a.status === "cancelled") await notifyProfessionalsOfAct(ctx, { act: { kind: "reinstated", after: [after] }, actor: args.actor, tz, now });
  return { ok: true, restoredTo: target };
}

/** Códigos de exceção/horário do recurso que impedem de devolver a vaga (capacidade é tratada à parte). */
const RESTORE_EXCEPTION_CODES: readonly RuleCode[] = ["RESOURCE_CLOSED", "OUTSIDE_HOURS", "RESOURCE_BLOCKED"];

type RestoreSkip = { resourceId: Id<"schedResources">; role: string };
type RestoreResult = { ok: true; skipped: RestoreSkip[] } | BookFailure;

/**
 * Devolve a vaga de um agendamento (desfazer falta/cancelamento, restaurar o antigo de uma remarcação desfeita) pela
 * MESMA avaliação de `changeResourceCore`: recurso ativo, exceções do dia (fechado, bloqueio, fora do expediente) e
 * capacidade. Aviso já aceito na marcação (`forcedRules`) continua valendo.
 *  - `policy: "refuse"` (ação imediata do operador, `undoBooking`): qualquer impedimento recusa e nada é alocado.
 *  - `policy: "conflict"` (desfazer status): recurso fechado/bloqueado/fora do expediente NÃO é alocado e vai em
 *    `skipped` (quem chama marca `allocated:false` e abre o conflito); recurso inativo e capacidade tomada recusam
 *    com alternativas (contrato do §2.4).
 * Unidades e exclusividade vêm do RETRATO gravado ao liberar a vaga; sem retrato, o requisito atual do serviço.
 */
async function recreateAllocations(
  ctx: MutationCtx,
  a: Doc<"schedAppointments">,
  actor: SchedActor,
  now: number,
  snapshot: AllocationSnapshot[] | undefined,
  policy: "refuse" | "conflict"
): Promise<RestoreResult> {
  const rb = newResourceBook(a.organizationId);
  const service = await ctx.db.get(a.serviceId);
  const origin = originForActor(actor);
  const items: PlanItem[] = [];
  let invalid = false;
  for (const r of a.resources) {
    const resource = await getResource(ctx, rb, r.resourceId);
    if (!resource || !resource.active) {
      invalid = true;
      continue;
    }
    const snap = snapshot?.find((x) => x.resourceId === r.resourceId && x.role === r.role);
    const base = service?.requirements.find((x) => x.role === r.role) ?? { role: r.role, kind: resource.kind };
    const req: ServiceRequirementLite = snap ? { ...base, units: snap.units, exclusive: snap.exclusive } : base;
    items.push(toPlanItem(req, resource));
  }
  if (invalid) {
    return {
      ok: false,
      violations: [blockOrAlways("WRONG_ORG_OR_INACTIVE", origin, "Um dos recursos deste agendamento foi desativado ou removido; não dá para desfazer. Marque um novo horário.", { entity: "resource" })],
      alternatives: [],
    };
  }
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const bc: BookingContext | null = service ? { org, tz: orgTimezone(org), settings: await loadSettings(ctx, a.organizationId), service, contact: null } : null;
  const reads: WindowReads | null = bc
    ? { ...(await readExceptions(ctx, a.organizationId, a.localDate)), contactOverlaps: [], contactActiveSameService: 0, aiBookingsToday: 0, internalEvents: async () => NO_EVENTS }
    : null;

  const forced = new Set(a.forcedRules ?? []);
  const taken = (): BookFailure => ({
    ok: false,
    violations: [blockOrAlways("CAPACITY_EXCEEDED", origin, "Esse horário já foi ocupado por outro agendamento; não dá para desfazer.")],
    alternatives: [],
  });
  const withAlternatives = async (failure: BookFailure): Promise<BookFailure> => {
    if (!bc || !reads) return failure;
    const view = await loadDayView(ctx, rb, bc, reads, { startTime: a.startTime, preferred: items.map((i) => i.resource._id), partyKey: a.partyKey, ignoreAppointmentId: a._id });
    failure.alternatives = computeAlternatives(bc, view, { origin, now, startTime: a.startTime, variantKey: a.variantKey, current: items.map((i) => i.resource._id) });
    return failure;
  };

  // Avalia o plano como a troca de recurso: fechamento, bloqueio, fora do expediente e capacidade.
  const skipIds = new Set<string>();
  if (bc && reads) {
    const timing: Timing = { startTime: a.startTime, endTime: a.endTime, blockStart: a.blockStart, blockEnd: a.blockEnd };
    const violations = (await evaluatePlan(ctx, { bc, reads, rowsCache: new Map(), origin, action: "book", now, timing, items, partyKey: a.partyKey, ignoreAppointmentId: a._id }))
      .filter((v) => (RESTORE_EXCEPTION_CODES.includes(v.code) || v.code === "CAPACITY_EXCEEDED") && !forced.has(v.code));
    if (violations.some((v) => v.code === "CAPACITY_EXCEEDED")) return await withAlternatives(taken());
    if (violations.length > 0) {
      if (policy === "refuse") {
        return await withAlternatives({
          ok: false,
          violations: violations.map((v) => ({ ...v, severity: "block" as const, message: `${v.message} Não dá para desfazer.` })),
          alternatives: [],
        });
      }
      for (const v of violations) {
        const rid = v.detail?.resourceId;
        if (typeof rid === "string") skipIds.add(rid);
        else for (const i of items) skipIds.add(i.resource._id);
      }
    }
  } else if (policy === "refuse") {
    return { ok: false, violations: [blockOrAlways("WRONG_ORG_OR_INACTIVE", origin, "O serviço deste agendamento não existe mais; não dá para desfazer.", { entity: "service" })], alternatives: [] };
  }
  const toAllocate = items.filter((i) => !skipIds.has(i.resource._id));
  const result =
    toAllocate.length === 0
      ? null
      : await assertCapacityAndAllocate(ctx, {
          appointmentId: a._id,
          organizationId: a.organizationId,
          plan: toAllocate.map((i) => ({ role: i.role, resource: i.resource, units: i.units, exclusive: i.exclusive })),
          blockStart: a.blockStart,
          blockEnd: a.blockEnd,
          coreStart: a.startTime,
          coreEnd: a.endTime,
          replaceExisting: true,
        });
  if (result && !result.ok) return await withAlternatives(taken());
  return { ok: true, skipped: items.filter((i) => skipIds.has(i.resource._id)).map((i) => ({ resourceId: i.resource._id, role: i.role })) };
}

/**
 * Depois de devolver a vaga com recursos que não puderam ser alocados: marca-os `allocated:false`, reabre a linha de
 * `schedConflicts` (uma linha aberta por tipo) e sinaliza o agendamento. NUNCA fica ativo sem alocação e sem conflito.
 */
async function markRestoreSkipped(
  ctx: MutationCtx,
  appointmentId: Id<"schedAppointments">,
  skipped: RestoreSkip[],
  now: number
): Promise<void> {
  if (skipped.length === 0) return;
  const a = (await ctx.db.get(appointmentId))!;
  const ids = new Set<string>(skipped.map((x) => x.resourceId));
  await ctx.db.patch(a._id, {
    resources: a.resources.map((r) => ({ ...r, allocated: !ids.has(r.resourceId) })),
    needsAttention: { code: "resource_closed", at: now },
    updatedAt: now,
  });
  const open = await ctx.db.query("schedConflicts").withIndex("by_appointment", (q) => q.eq("appointmentId", a._id)).take(10);
  if (!open.some((r) => r.status === "open" && r.kind === "resource_closed")) {
    await ctx.db.insert("schedConflicts", {
      organizationId: a.organizationId,
      appointmentId: a._id,
      kind: "resource_closed",
      status: "open",
      resourceId: skipped[0].resourceId,
      resourceIds: skipped.map((x) => x.resourceId),
      localDate: a.localDate,
      createdAt: now,
    });
  }
}

// ---------------------------------------------------------------------------
// Trocar sala
// ---------------------------------------------------------------------------

export async function changeResourceCore(
  ctx: MutationCtx,
  args: { appointment: Doc<"schedAppointments">; actor: SchedActor; resourceIds: Id<"schedResources">[]; force?: string[]; /** E1: `preview` avalia as MESMAS regras (capacidade incluída) e devolve o plano sem gravar. */ mode?: "commit" | "preview"; now?: number; /** `false` = cascata em massa: sem aviso ao profissional. */ professionalNotice?: boolean }
): Promise<BookResult> {
  const now = args.now ?? Date.now();
  const a = await loadAppointment(ctx, args.appointment, args.actor);
  if (a.status !== "pending_approval" && a.status !== "scheduled" && a.status !== "confirmed" && a.status !== "checked_in") {
    fail("Só dá para trocar o recurso de um agendamento em andamento.");
  }
  // Vencido (prazo ou horário): a vaga já foi solta e não volta por aqui (realocar prenderia a vaga de um pedido que não se aprova).
  if (isExpiredProposalRow(a)) fail(PROPOSAL_HOLD_EXPIRED);
  const origin = originForActor(args.actor);
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const loaded = await loadContext(ctx, { organizationId: a.organizationId, serviceId: a.serviceId }, org, origin, { existing: true });
  if (!loaded.ok) return { ok: false, violations: problemViolations(loaded.problems, origin), alternatives: [] };
  const bc = loaded.bc;
  const rb = newResourceBook(a.organizationId);
  const requested = await resolveRequestedPlan(ctx, rb, bc.service, args.resourceIds);
  if (!requested.ok) return { ok: false, violations: problemViolations(requested.problems, origin), alternatives: [] };
  const timing: Timing = { startTime: a.startTime, endTime: a.endTime, blockStart: a.blockStart, blockEnd: a.blockEnd };
  const reads: WindowReads = {
    ...(await readExceptions(ctx, a.organizationId, a.localDate)),
    contactOverlaps: [], contactActiveSameService: 0, aiBookingsToday: 0,
    internalEvents: internalEventsReader(ctx, a.organizationId, a.blockStart, a.blockEnd),
  };
  const violations = (
    await evaluatePlan(ctx, { bc, reads, rowsCache: new Map(), origin, action: "book", now, timing, items: requested.items, partyKey: a.partyKey, ignoreAppointmentId: a._id })
  ).filter((v) => REASSIGN_CODES.includes(v.code));
  const resolution = applyForce(violations, args.force, origin);
  const fitIn = resolution.kind === "fit_in";
  const done = (alts: Alternative[]): BookResult => ({ ok: false, violations: resolution.blocking, alternatives: alts });
  if (resolution.blocking.length > 0) {
    const view = await loadDayView(ctx, rb, bc, reads, { startTime: a.startTime, preferred: requested.items.map((i) => i.resource._id), partyKey: a.partyKey, ignoreAppointmentId: a._id });
    return done(computeAlternatives(bc, view, { origin, now, startTime: a.startTime, variantKey: a.variantKey, current: requested.items.map((i) => i.resource._id) }));
  }
  if (args.mode === "preview") {
    return {
      ok: true,
      preview: true,
      plan: requested.items.map((i) => ({ role: i.role, resourceId: i.resource._id, units: i.units, resourceName: i.resource.name })),
      warnings: violations.filter((v) => resolution.forced.includes(v.code)),
    };
  }
  const alloc = await assertCapacityAndAllocate(ctx, {
    appointmentId: a._id,
    organizationId: a.organizationId,
    plan: requested.items.map((i) => ({ role: i.role, resource: i.resource, units: i.units, exclusive: i.exclusive })),
    blockStart: a.blockStart,
    blockEnd: a.blockEnd,
    coreStart: a.startTime,
    coreEnd: a.endTime,
    replaceExisting: true,
  });
  if (!alloc.ok) {
    return {
      ok: false,
      violations: [blockOrAlways("CAPACITY_EXCEEDED", origin, "A capacidade do recurso já foi atingida nesse horário.", { resourceId: alloc.resourceId })],
      alternatives: [],
    };
  }
  const forced = [...new Set([...(a.forcedRules ?? []), ...resolution.forced])];
  await ctx.db.patch(a._id, {
    resources: requested.items.map((i) => ({ resourceId: i.resource._id, role: i.role, name: i.resource.name, allocated: true })),
    ...(forced.length > 0 ? { forcedRules: forced } : {}),
    ...(fitIn ? { kind: "fit_in" as const } : {}),
    ...(a.needsAttention && RESOURCE_ATTENTION_CODES.includes(a.needsAttention.code) ? { needsAttention: undefined } : {}),
    updatedAt: now,
  });
  await closeConflictsIfResolved(ctx, a._id, now, { actor: args.actor, resolution: "resource_changed" });
  const after = (await ctx.db.get(a._id))!;
  const label = appointmentLabel(after, bc.tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor: args.actor,
    severity: "medium",
    description: `Trocou o recurso de ${label}`,
    before: appointmentSnapshot(a),
    after: appointmentSnapshot(after),
    metadata: { statusChange: false, forcedRules: resolution.forced, changeResource: true },
    now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Recurso trocado: ${label}`, actor: args.actor, now });
  // Trocar o profissional sem mudar a hora: o que saiu recebe "tirou", o que entrou "passou para"; quem fica não é avisado.
  if (args.professionalNotice !== false) {
    await notifyProfessionalsOfAct(ctx, { act: { kind: "rescheduled", before: [a], after: [after], skipStaying: true }, actor: args.actor, tz: bc.tz, now });
  }
  return { ok: true, appointmentId: a._id, status: after.status, created: false, duplicate: false, inConflict: false, warnings: violations.filter((v) => resolution.forced.includes(v.code)) };
}

/** Nome do plano (§2.7). */
export const reassignAppointmentResourcesCore = changeResourceCore;

// ---------------------------------------------------------------------------
// A3c: fechar recurso no dia / recurso removido (realocação e fila de conflitos)
//
// Estas funções são a PORTA das escritas que o fechamento provoca em agendamento e alocação
// (`lib/schedExceptionOps.ts` não toca nessas tabelas: guard `schedulingPort.test.ts`).
//  - `planClosureRelocation`: SOMENTE LEITURA. Decide, com as mesmas regras e a mesma leitura de
//    `changeResourceCore`, se o GRUPO (casal/`partyKey` marcado junto, ou um agendamento só) cabe INTEIRO em
//    UM outro recurso equivalente no MESMO horário. `hypothetical` = exceções que a prévia ainda não gravou;
//    `overlay` = ocupação que as realocações anteriores da prévia teriam criado. No commit os dois vão vazios
//    (o banco já tem tudo): a prévia e o resultado real usam a MESMA função. Com `relocate:false` (recurso
//    PESSOA, org inteira ou tipo, recurso removido) nunca realoca; `wantEquivalents` devolve até 2 recursos
//    equivalentes livres no mesmo horário como SUGESTÃO para a equipe.
//  - `relocateAllocationCore`: troca só a alocação do recurso fechado, por `assertCapacityAndAllocate`.
//  - `releaseAllocationForConflictCore`: retira a alocação dos recursos e marca o agendamento (NADA é
//    cancelado, o status não muda, nenhuma mensagem sai; webhook `appointment.needs_attention`); quem chama
//    abre a linha em `schedConflicts`.
//  `checked_in` fica de fora de `MOVABLE_STATUSES` de propósito: quem já está em atendimento não é mexido.
// ---------------------------------------------------------------------------

export type AppointmentDoc = Doc<"schedAppointments">;
export type AppointmentId = Id<"schedAppointments">;
export type ClosureKind = "resource_closed" | "resource_removed" | "capacity";
/** Só estes estados seguram vaga e ainda podem ser movidos (em andamento/concluído/terminal ficam como estão). */
export const MOVABLE_STATUSES: readonly SchedStatus[] = ["pending_approval", "scheduled", "confirmed"];

export type ClosureMemberPlan = {
  appointment: AppointmentDoc;
  toResource: Resource;
  req: ServiceRequirementLite;
  units: number;
  exclusive: boolean;
  overlayRow: AllocationLite;
};
export type EquivalentSlot = { startTime: number; endTime: number; resourceIds: Id<"schedResources">[] };
export type ClosureGroupPlan =
  | { outcome: "reallocated"; toResource: Resource; members: ClosureMemberPlan[] }
  | { outcome: "conflict"; appointments: AppointmentDoc[]; equivalents: EquivalentSlot[] }
  | { outcome: "skip" };

export async function planClosureRelocation(
  ctx: MutationCtx,
  args: {
    appointmentIds: AppointmentId[];
    organizationId: Id<"organizations">;
    closedResourceId: Id<"schedResources">;
    relocate: boolean;
    wantEquivalents?: boolean;
    hypothetical?: ExceptionLite[];
    overlay?: AllocationLite[];
    rb?: ResourceBook;
    now: number;
  }
): Promise<ClosureGroupPlan> {
  const appointments: AppointmentDoc[] = [];
  for (const id of args.appointmentIds) {
    const a = await ctx.db.get(id);
    if (!a || a.organizationId !== args.organizationId || !MOVABLE_STATUSES.includes(a.status) || a.endTime <= args.now) continue;
    if (!a.resources.some((r) => r.resourceId === args.closedResourceId && r.allocated)) continue; // já processado (idempotência)
    appointments.push(a);
  }
  if (appointments.length === 0) return { outcome: "skip" };
  const first = appointments[0];
  const conflict = (equivalents: EquivalentSlot[] = []): ClosureGroupPlan => ({ outcome: "conflict", appointments, equivalents });
  if (!args.relocate && !args.wantEquivalents) return conflict();
  // todos do grupo no MESMO horário (quem difere já foi separado por quem chama)
  if (appointments.some((a) => a.startTime !== first.startTime || a.endTime !== first.endTime || a.blockStart !== first.blockStart || a.blockEnd !== first.blockEnd)) return conflict();
  const org = assertOrgModule(await ctx.db.get(first.organizationId));
  const rb = args.rb ?? newResourceBook(first.organizationId);
  const reqs: ServiceRequirementLite[] = [];
  let bc: BookingContext | null = null;
  for (const a of appointments) {
    const loaded = await loadContext(ctx, { organizationId: a.organizationId, serviceId: a.serviceId }, org, "staff", { existing: true });
    if (!loaded.ok) return conflict();
    bc ??= loaded.bc;
    const entry = a.resources.find((r) => r.resourceId === args.closedResourceId && r.allocated)!;
    const req = loaded.bc.service.requirements.find((r) => r.role === entry.role);
    if (!req) return conflict();
    reqs.push(req);
  }
  const bookingContext = bc!;
  const inPlan = new Set<string>(appointments.flatMap((a) => a.resources.map((r) => r.resourceId)));
  const pool = (await loadPool(ctx, rb)).filter((r) => r.active && !inPlan.has(r._id) && reqs.every((req) => requirementMatches(r, req))).sort(bySortOrder);
  const timing: Timing = { startTime: first.startTime, endTime: first.endTime, blockStart: first.blockStart, blockEnd: first.blockEnd };
  const reads: WindowReads = {
    ...(await readExceptions(ctx, first.organizationId, first.localDate, args.hypothetical)),
    contactOverlaps: [], contactActiveSameService: 0, aiBookingsToday: 0,
    internalEvents: internalEventsReader(ctx, first.organizationId, first.blockStart, first.blockEnd),
  };
  const overlay = args.overlay ?? [];
  // Unidade de grupo = mesma `partyKey` (quem chama agrupa por ela).
  const partyKey = first.partyKey;
  const ids = new Set<string>(appointments.map((a) => a._id));
  const equivalents: EquivalentSlot[] = [];
  for (const cand of pool) {
    const items = reqs.map((req) => toPlanItem(req, cand));
    const total = items.reduce((sum, i) => sum + i.units, 0);
    const rowsCache: RowsCache = new Map();
    const dbRows = await readCapacityRows(ctx, cand, first.blockStart, first.blockEnd, partyKey);
    rowsCache.set(cand._id, [
      ...dbRows.filter((r) => !ids.has(r.appointmentId)),
      ...overlay.filter((o) => o.resourceId === cand._id && !ids.has(o.appointmentId)),
    ]);
    const violations = (
      await evaluatePlan(ctx, {
        bc: bookingContext, reads, rowsCache, origin: "staff", action: "book", now: args.now, timing,
        items: [{ ...items[0], units: total }], partyKey, ignoreAppointmentId: first._id,
      })
    ).filter((v) => REASSIGN_CODES.includes(v.code));
    if (violations.length > 0) continue;
    if (!args.relocate) {
      equivalents.push({
        startTime: first.startTime,
        endTime: first.endTime,
        resourceIds: first.resources.map((r) => (r.resourceId === args.closedResourceId ? cand._id : r.resourceId)),
      });
      if (equivalents.length >= 2) break;
      continue;
    }
    return {
      outcome: "reallocated",
      toResource: cand,
      members: appointments.map((a, i) => ({
        appointment: a,
        toResource: cand,
        req: reqs[i],
        units: items[i].units,
        exclusive: items[i].exclusive,
        overlayRow: {
          appointmentId: a._id, resourceId: cand._id, blockStart: a.blockStart, blockEnd: a.blockEnd, coreStart: a.startTime, coreEnd: a.endTime,
          units: items[i].exclusive ? cand.capacity : items[i].units,
          partyKey: a.partyKey,
        },
      })),
    };
  }
  return conflict(equivalents);
}

async function deleteAllocationRowsOfResources(ctx: MutationCtx, appointmentId: AppointmentId, resourceIds: readonly Id<"schedResources">[]): Promise<void> {
  const rows = await ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId)).take(50);
  for (const row of rows) if (resourceIds.includes(row.resourceId)) await ctx.db.delete(row._id);
}

/** Troca SÓ a alocação do recurso fechado pelo equivalente decidido por `planClosureRelocation`. `false` = a capacidade mudou no meio (vira conflito). */
export async function relocateAllocationCore(
  ctx: MutationCtx,
  args: { plan: ClosureMemberPlan; closedResourceId: Id<"schedResources">; actor: SchedActor; reason: string; now: number }
): Promise<boolean> {
  const a = args.plan.appointment;
  const alloc = await assertCapacityAndAllocate(ctx, {
    appointmentId: a._id,
    organizationId: a.organizationId,
    plan: [{ role: args.plan.req.role, resource: args.plan.toResource, units: args.plan.units, exclusive: args.plan.exclusive }],
    blockStart: a.blockStart,
    blockEnd: a.blockEnd,
    coreStart: a.startTime,
    coreEnd: a.endTime,
  });
  if (!alloc.ok) return false;
  await deleteAllocationRowsOfResources(ctx, a._id, [args.closedResourceId]);
  const resources = a.resources.map((r) =>
    r.resourceId === args.closedResourceId && r.allocated
      ? { resourceId: args.plan.toResource._id, role: r.role, name: args.plan.toResource.name, allocated: true }
      : r
  );
  await ctx.db.patch(a._id, { resources, updatedAt: args.now });
  const after = (await ctx.db.get(a._id))!;
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const tz = orgTimezone(org);
  const label = appointmentLabel(after, tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor: args.actor,
    severity: "medium",
    description: `Realocou ${label} para outro recurso (${args.reason})`,
    before: appointmentSnapshot(a),
    after: appointmentSnapshot(after),
    metadata: { statusChange: false, closure: true, fromResourceId: args.closedResourceId, toResourceId: args.plan.toResource._id },
    now: args.now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Recurso realocado: ${label}`, actor: args.actor, now: args.now });
  return true;
}

/** Retira a alocação dos recursos e marca o agendamento em conflito. NADA é cancelado; status e mensagens ao cliente não mudam. */
export async function releaseAllocationForConflictCore(
  ctx: MutationCtx,
  args: { appointment: AppointmentDoc; resourceIds: Id<"schedResources">[]; kind: ClosureKind; actor: SchedActor; now: number; error?: string }
): Promise<{ released: boolean }> {
  const a = await ctx.db.get(args.appointment._id);
  if (!a || a.organizationId !== args.appointment.organizationId) return { released: false };
  const closed = new Set<string>(args.resourceIds);
  if (!a.resources.some((r) => closed.has(r.resourceId) && r.allocated)) return { released: false };
  await deleteAllocationRowsOfResources(ctx, a._id, args.resourceIds);
  await ctx.db.patch(a._id, {
    resources: a.resources.map((r) => (closed.has(r.resourceId) ? { ...r, allocated: false } : r)),
    needsAttention: { code: args.kind === "capacity" ? "capacity_conflict" : args.kind, at: args.now },
    updatedAt: args.now,
  });
  const after = (await ctx.db.get(a._id))!;
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const tz = orgTimezone(org);
  const label = appointmentLabel(after, tz);
  await recordAppointmentAudit(ctx, {
    appointment: after,
    action: "update",
    actor: args.actor,
    severity: "medium",
    description: `Agendamento ${label} ficou sem recurso (${args.kind === "resource_closed" ? "recurso fechado" : args.kind === "capacity" ? "capacidade reduzida" : "recurso removido"}): na fila de conflitos`,
    before: appointmentSnapshot(a),
    after: appointmentSnapshot(after),
    metadata: { statusChange: false, closure: true, conflict: args.kind, resourceIds: args.resourceIds, ...(args.error ? { error: args.error.slice(0, 200) } : {}) },
    now: args.now,
  });
  await recordAppointmentActivity(ctx, { appointment: after, type: "appointment_changed", content: `Precisa de novo recurso: ${label}`, actor: args.actor, now: args.now });
  // Webhook `appointment.needs_attention`: o agendamento perdeu o recurso (ver docs/architecture/agenda.md).
  await emitAppointmentWebhook(ctx, { event: "appointment.needs_attention", appointment: after, tz });
  return { released: true };
}

/** O lugar original (mesmo recurso, mesmo horário) voltou a caber? Só leitura; alimenta a oferta de resolver depois de reabrir. */
export async function canRestoreOriginalPlacement(
  ctx: MutationCtx,
  args: { appointmentId: AppointmentId; organizationId: Id<"organizations">; resourceId: Id<"schedResources">; now: number }
): Promise<{ ok: boolean; resourceIds: Id<"schedResources">[]; startTime: number } | null> {
  const a = await ctx.db.get(args.appointmentId);
  if (!a || a.organizationId !== args.organizationId || !MOVABLE_STATUSES.includes(a.status) || a.endTime <= args.now) return null;
  const entry = a.resources.find((r) => r.resourceId === args.resourceId && !r.allocated);
  if (!entry) return null;
  const org = assertOrgModule(await ctx.db.get(a.organizationId));
  const loaded = await loadContext(ctx, { organizationId: a.organizationId, serviceId: a.serviceId }, org, "staff", { existing: true });
  if (!loaded.ok) return null;
  const bc = loaded.bc;
  const req = bc.service.requirements.find((r) => r.role === entry.role);
  const rb = newResourceBook(a.organizationId);
  const resource = await getResource(ctx, rb, args.resourceId);
  if (!req || !resource || !resource.active || !requirementMatches(resource, req)) return null;
  const timing: Timing = { startTime: a.startTime, endTime: a.endTime, blockStart: a.blockStart, blockEnd: a.blockEnd };
  const reads: WindowReads = {
    ...(await readExceptions(ctx, a.organizationId, a.localDate)),
    contactOverlaps: [], contactActiveSameService: 0, aiBookingsToday: 0,
    internalEvents: internalEventsReader(ctx, a.organizationId, a.blockStart, a.blockEnd),
  };
  const violations = (
    await evaluatePlan(ctx, { bc, reads, rowsCache: new Map(), origin: "staff", action: "book", now: args.now, timing, items: [toPlanItem(req, resource)], partyKey: a.partyKey, ignoreAppointmentId: a._id })
  ).filter((v) => REASSIGN_CODES.includes(v.code));
  return { ok: violations.length === 0, resourceIds: a.resources.map((r) => r.resourceId), startTime: a.startTime };
}

/** Limpa o aviso de atenção (resolução manual de conflito) e, se ainda há recurso sem alocação, marca `no_resource` para a grade. */
export async function settleManualConflictCore(ctx: MutationCtx, args: { appointmentId: AppointmentId; organizationId: Id<"organizations">; now: number }): Promise<void> {
  const a = await ctx.db.get(args.appointmentId);
  if (!a || a.organizationId !== args.organizationId) return;
  if (a.resources.some((r) => !r.allocated)) {
    // Decisão do operador: o agendamento segue ATIVO sem alocação (não ocupa capacidade); a grade mostra "sem sala/profissional definido".
    await ctx.db.patch(a._id, { needsAttention: { code: "no_resource", at: args.now }, updatedAt: args.now });
  } else if (a.needsAttention && RESOURCE_ATTENTION_CODES.includes(a.needsAttention.code)) {
    await ctx.db.patch(a._id, { needsAttention: undefined, updatedAt: args.now });
  }
}

/** Carrega o agendamento da org (resposta única para inexistente e de outra org). */
export async function loadAppointmentOfOrg(ctx: MutationCtx, organizationId: Id<"organizations">, appointmentId: AppointmentId): Promise<AppointmentDoc | null> {
  const a = await ctx.db.get(appointmentId);
  return a && a.organizationId === organizationId ? a : null;
}

export function newClosureResourceBook(orgId: Id<"organizations">): ResourceBook {
  return newResourceBook(orgId);
}
export type { ResourceBook };
